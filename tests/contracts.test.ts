import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { contractIssues } from "../src/requirements.js";
import { requirementsSchema } from "../src/requirements-schema.js";
import { agentRequestSchema, compositionSchema } from "../src/schema.js";
import { sceneIssues, officeState } from "../src/scenes.js";
import { officeSceneSchema } from "../src/scene-schema.js";
import { compositionHtml } from "../src/composition.js";

test("confirmed requirements reject semantically wrong timing and drive bounded agent repair", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-contract-"));
  const imageId = randomUUID(), audioId = randomUUID();
  const requirements = requirementsSchema.parse({
    version: 1, kind: "slideshow", width: 320, height: 180, fps: 12, duration: 2,
    images: [{ assetId: imageId, start: 0, duration: 2 }],
    audio: [{ assetId: audioId, start: 0.25, duration: 1, sourceStart: 2, volume: 0.65 }],
  });
  let calls = 0, alwaysWrong = false;
  const { app, store, agent } = await createApp({
    config: loadConfig({ DATA_DIR: root }), logger: false, startJobs: false,
    provider: {
      async complete(_system, input) {
        calls++;
        if (calls === 2) assert.match(input, /Missing exact required audio/);
        return JSON.stringify({
          composition: { width: 320, height: 180, fps: 12, duration: 2,
            clips: [{ id: "image", type: "image", assetId: imageId, start: 0, duration: 2 }],
            audio: [{ id: "music", ...requirements.audio[0], sourceStart: calls === 1 || alwaysWrong ? 1 : 2 }] },
          generatedImages: [],
        });
      },
      async image() { throw new Error("Image generation must not run"); },
      async speech() { throw new Error("Speech generation must not run"); },
    },
  });
  try {
    store.addAsset({ id: imageId, name: "image.png", path: join(root, "image.png"), kind: "image", duration: null, width: 320, height: 180 });
    store.addAsset({ id: audioId, name: "music.mp3", path: join(root, "music.wav"), kind: "audio", duration: 5, width: null, height: null });
    const request = agentRequestSchema.parse({
      prompt: "Use the supplied image and exact music window", width: 320, height: 180, fps: 12, duration: 2,
      assetIds: [imageId, audioId], requirements,
    });
    const plan = await agent.create(request, new AbortController().signal, () => {});
    assert.equal(calls, 2);
    assert.deepEqual(contractIssues(plan, requirements), []);
    const wrong = structuredClone(plan);
    wrong.clips[0]!.motion = "ken-burns";
    assert.ok(contractIssues(wrong, requirements).some((issue) => /unchanged/.test(issue)));
    const invalidRequest = await app.inject({
      method: "POST", url: "/v1/agent/videos", payload: { ...request, duration: 3 },
    });
    assert.equal(invalidRequest.statusCode, 422);
    const invalidRange = await app.inject({
      method: "POST", url: "/v1/agent/videos", payload: { ...request, output: { format: "gif" } },
    });
    assert.equal(invalidRange.statusCode, 422);
    alwaysWrong = true;
    const failedId = randomUUID();
    await assert.rejects(() => agent.create(request, new AbortController().signal, () => {}, failedId), /after 3 attempts/);
    assert.equal(calls, 5);
    await assert.rejects(() => agent.create(request, new AbortController().signal, () => {}, failedId), /after 3 attempts/);
    assert.equal(calls, 5, "Retries must preserve the exhausted planner budget");
    const failed = JSON.parse(await readFile(join(root, "jobs", failedId, "agent-state.json"), "utf8")) as { status: string };
    assert.equal(failed.status, "failed");
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test("requirements drafts require explicit confirmation and protect against stale confirmation", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-requirements-api-"));
  const assetId = randomUUID();
  const requirements = {
    version: 1, kind: "slideshow", duration: 2, width: 320, height: 180, fps: 12,
    images: [{ assetId, start: 0, duration: 2 }], audio: [],
  };
  const { app, store } = await createApp({
    config: loadConfig({ DATA_DIR: root }), logger: false, startJobs: false,
    provider: { async complete() { return JSON.stringify({ requirements, ambiguities: ["Confirm that no audio is intended."] }); },
      async image() { throw new Error("unused"); }, async speech() { throw new Error("unused"); } },
  });
  try {
    const path = join(root, "asset.png"); await writeFile(path, "fixture");
    store.addAsset({ id: assetId, name: "asset.png", path, kind: "image", duration: null, width: 320, height: 180 });
    const extracted = await app.inject({
      method: "POST", url: "/v1/requirements", payload: { prompt: "Show my image for two seconds.", assetIds: [assetId], width: 320, height: 180, fps: 12, duration: 2 },
    });
    assert.equal(extracted.statusCode, 201, extracted.body);
    const draft = extracted.json();
    assert.equal(draft.status, "draft"); assert.equal(draft.ambiguities.length, 1);
    const stale = await app.inject({
      method: "POST", url: `/v1/requirements/${draft.id}/confirm`, payload: { requirements, expectedHash: "0".repeat(64) },
    });
    assert.equal(stale.statusCode, 409);
    const confirmed = await app.inject({
      method: "POST", url: `/v1/requirements/${draft.id}/confirm`, payload: { requirements, expectedHash: draft.hash },
    });
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    assert.equal(confirmed.json().status, "confirmed");
    assert.deepEqual(confirmed.json().ambiguities, []);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

test("office action compilation follows input actions and rejects invalid actor state transitions", () => {
  const scene = officeSceneSchema.parse({ template: "office-v1", actions: [
    { type: "move", actor: "maya", to: "B", seat: 0, start: 2, duration: 2 },
    { type: "move", actor: "maya", to: "A", seat: 0, start: 5, duration: 2 },
    { type: "escort", actor: "maya", companion: "ben", to: "B", seat: 0, companionSeat: 1, start: 8, duration: 2 },
    { type: "stand", actor: "sam", start: 11, duration: 0.5 },
    { type: "look", actor: "sam", target: "behind", start: 12, duration: 1 },
  ] });
  assert.deepEqual(sceneIssues(scene, 15), []);
  assert.equal(officeState(scene, 4.5).locations.maya, "B");
  assert.equal(officeState(scene, 7.5).locations.maya, "A");
  assert.equal(officeState(scene, 10.5).locations.ben, "B");
  const bad = structuredClone(scene);
  bad.actions.splice(1, 1);
  assert.ok(sceneIssues(bad, 15).some((issue) => /same bay/.test(issue)));
  const overlapping = structuredClone(scene);
  overlapping.actions.push({ type: "work", actor: "maya", start: 2, duration: 2 });
  assert.ok(sceneIssues(overlapping, 15).some((issue) => /Overlapping/.test(issue)));
  const noStand = structuredClone(scene);
  noStand.actions = noStand.actions.filter((action) => action.type !== "stand");
  assert.ok(sceneIssues(noStand, 15).some((issue) => /must stand/.test(issue)));
  assert.ok(sceneIssues(officeSceneSchema.parse({ template: "office-v1", actions: [
    { type: "move", actor: "maya", to: "A", seat: 1, start: 1, duration: 2 },
  ] }), 15).some((issue) => /occupied/.test(issue)));
  assert.ok(sceneIssues(officeSceneSchema.parse({ template: "office-v1", actions: [
    { type: "move", actor: "maya", to: "B", seat: 0, start: 1, duration: 2 },
    { type: "move", actor: "ben", to: "B", seat: 0, start: 1, duration: 2 },
  ] }), 15).some((issue) => /reserve/.test(issue)));
  const plan = compositionSchema.parse({ duration: 15, width: 1280, height: 720, fps: 24, clips: [], scene });
  const html = compositionHtml(plan, new Map());
  assert.match(html, /walk\("maya",800,2,2\)/);
  assert.match(html, /walk\("ben",970,8\.2,1\.8\)/);
  assert.doesNotMatch(html, /walk\("maya",800,11,2\.4\)/);
  assert.match(html, /data-duration="15"/);
});

test("office planner repairs exact phone/audio IDs and fixed-area caption overlap without altering actions", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-phone-contract-")), voice = randomUUID();
  const requirements = requirementsSchema.parse({
    version: 1, kind: "office", width: 1280, height: 720, fps: 12, duration: 6,
    scene: { template: "office-v1", actions: [
      { type: "move", actor: "maya", to: "B", seat: 0, start: 0, duration: 2 },
      { type: "phone", actor: "maya", start: 3, duration: 2, audioClipId: "hr-line", text: "Hello HR" },
    ] },
    checks: [{ time: 5.5, locations: { maya: "B", ben: "A", dev: "A", sam: "A" } }],
    audio: [{ assetId: voice, start: 3, duration: 2, sourceStart: 0 }],
  });
  let calls = 0;
  const { app, store, agent } = await createApp({
    config: loadConfig({ DATA_DIR: root }), logger: false, startJobs: false,
    provider: {
      async complete(_system, input) {
        calls++;
        if (calls === 2) {
          assert.match(input, /share one fixed caption area/);
          assert.match(input, /rename the voice audio clip ID/);
        }
        return JSON.stringify({
          composition: { width: 1280, height: 720, fps: 12, duration: 6,
            scene: requirements.kind === "office" ? requirements.scene : undefined,
            clips: [
              { type: "text", id: "caption-first", text: "Maya moves", start: 0, duration: 4 },
              { type: "text", id: "caption-second", text: "Hello HR", start: calls === 1 ? 3 : 4, duration: 2 },
            ],
            audio: [{ ...requirements.audio[0], id: calls === 1 ? "audio-04" : "hr-line" }],
          }, generatedImages: [],
        });
      },
      async image() { throw new Error("unused"); }, async speech() { throw new Error("unused"); },
    },
  });
  try {
    store.addAsset({ id: voice, name: "voice.wav", path: join(root, "voice.wav"), kind: "audio", duration: 2, width: null, height: null });
    const composition = await agent.create(agentRequestSchema.parse({
      prompt: "Follow the confirmed office actions", assetIds: [voice], requirements, width: 1280, height: 720, fps: 12, duration: 6,
    }), new AbortController().signal, () => {});
    assert.equal(calls, 2);
    assert.equal(composition.audio[0]!.id, "hr-line");
    assert.deepEqual(contractIssues(composition, requirements), []);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
