import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bandwidthOfficeHtml } from "../examples/bandwidth-office.js";
import { originalSoundtrack } from "./OfficeComedyVideo.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { agentRequestSchema, type Composition } from "../src/schema.js";

test("office face artwork contains no detached cheek strokes and clips facial details", () => {
  const html = bandwidthOfficeHtml("", 1.9);
  assert.doesNotMatch(html, /M323 376Q314 404 330 421|M398 373Q406 399 392 416/);
  assert.match(html, /id="dev-face-details" clip-path="url\(#dev-face-crop\)"/);
  assert.match(html, /<clipPath id="dev-face-crop"><ellipse cx="361" cy="366" rx="47" ry="57"\/><\/clipPath>/);
  for (const id of ["dev-face", "dev-hair", "dev-nose"]) assert.match(html, new RegExp(`id="${id}"`));
});

test("legacy soundtrack bytes remain unchanged when no variation seed is supplied", () => {
  assert.equal(createHash("sha256").update(originalSoundtrack(50)).digest("hex"),
    "26caf6d37db1d8786183bf49d0b29ed5efbf4563462b1ea84841986516b569c0");
});

test("soundtrack variations are reproducible, distinct, non-silent and valid stereo WAV", () => {
  const first = originalSoundtrack(3, 42);
  assert.deepEqual(first, originalSoundtrack(3, 42));
  const hashes = [0, 1, 42, 43, 0xffffffff].map((seed) => createHash("sha256").update(originalSoundtrack(3, seed)).digest("hex"));
  assert.equal(new Set(hashes).size, hashes.length);
  assert.notEqual(createHash("sha256").update(originalSoundtrack(3)).digest("hex"), hashes[2]);
  assert.equal(first.toString("ascii", 0, 4), "RIFF");
  assert.equal(first.readUInt16LE(22), 2);
  assert.equal(first.readUInt32LE(24), 48000);
  assert.equal(first.length, 44 + 3 * 48000 * 4);
  let peak = 0;
  for (let i = 44; i < first.length; i += 4) {
    peak = Math.max(peak, Math.abs(first.readInt16LE(i)));
    assert.equal(first.readInt16LE(i), first.readInt16LE(i + 2));
  }
  assert.ok(peak > 1000 && peak < 32767);
  for (const seed of [-1, 0.5, NaN, 0x100000000]) assert.throws(() => originalSoundtrack(1, seed));
});

test("trusted authoring validation uses bounded agent repair and also checks cached plans", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bandwidth-blueprint-"));
  let calls = 0;
  const { app, agent } = await createApp({
    config: loadConfig({ DATA_DIR: directory }), logger: false, startJobs: false,
    provider: {
      async complete(_system, user) {
        calls++;
        if (calls === 2) assert.match(user, /caption must be Approved/);
        return JSON.stringify({ composition: {
          width: 320, height: 180, duration: 4, fps: 24,
          clips: [{ id: "caption", type: "text", start: 0, duration: 4, text: calls === 1 ? "Unapproved" : "Approved" }],
        }, generatedImages: [] });
      },
      async image() { throw new Error("No generated images"); },
      async speech() { throw new Error("No generated speech"); },
    },
  });
  try {
    const request = agentRequestSchema.parse({ prompt: "Use only the approved caption", width: 320, height: 180, duration: 4, fps: 24 });
    const runId = randomUUID();
    const validator = (plan: Composition) => plan.clips[0]?.type === "text" && plan.clips[0].text === "Approved" ? [] : ["caption must be Approved"];
    const result = await agent.create(request, new AbortController().signal, () => {}, runId, validator);
    assert.deepEqual(validator(result), []);
    assert.equal(calls, 2);
    await agent.create(request, new AbortController().signal, () => {}, runId, validator);
    assert.equal(calls, 2, "A valid checkpoint should reuse its existing plan");
    await assert.rejects(agent.create(request, new AbortController().signal, () => {}, runId, () => ["Changed blueprint"]), /authoring blueprint/);
    assert.equal(calls, 2, "An incompatible completed checkpoint must not silently bypass the validator");
    await assert.rejects(agent.create(request, new AbortController().signal, () => {}, randomUUID(), () => ["Unsatisfiable blueprint"]), /invalid plan after 3 attempts/);
    assert.equal(calls, 5, "Authoring validation must stop after the standard three attempts");
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
