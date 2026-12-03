import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compositionSchema, agentRequestSchema } from "../src/schema.js";
import { compositionHtml } from "../src/composition.js";
import { effectGroups, motionPresets, overlayPresets } from "../src/effects-schema.js";
import { seededRandom } from "../src/effects.js";
import { contractIssues } from "../src/requirements.js";
import { requirementsSchema } from "../src/requirements-schema.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const imageId = randomUUID();
const basic = {
  width: 320, height: 180, duration: 4, fps: 12,
  clips: [{ type: "image", id: "photo", assetId: imageId, start: 0, duration: 4 }],
};

test("custom effects are absent by default and an empty array preserves existing composition HTML", () => {
  const composition = compositionSchema.parse(basic);
  assert.equal(composition.effects, undefined);
  assert.equal(agentRequestSchema.parse({ prompt: "Unchanged request" }).enableCustomEffects, false);
  const names = new Map([[imageId, "photo.png"]]);
  const original = compositionHtml(composition, names);
  assert.equal(compositionHtml({ ...composition, effects: [] }, names), original);
  assert.equal(compositionHtml(compositionSchema.parse({
    ...basic, effects: [{ id: "off", preset: "rain", start: 0, duration: 1, intensity: 0 }],
  }), names), original);
  assert.doesNotMatch(original, /data-custom-effect|hf-fx:/);
});

test("all 40 presets compile to deterministic bounded SVG/GSAP without random clocks or callbacks", () => {
  const presets = [...overlayPresets, ...motionPresets];
  assert.equal(new Set(presets).size, 40);
  assert.equal(Object.values(effectGroups).flat().length, 40);
  const names = new Map([[imageId, "photo.png"]]);
  for (const preset of presets) {
    const composition = compositionSchema.parse({
      ...basic, effects: [{
        id: "demo", preset, target: "photo", start: 1, duration: 2, seed: 77,
        ...(preset === "pan" ? { to: { x: 25, y: -10 } } : {}),
        ...(preset === "track-region" ? { region: { x: 80, y: 45, width: 160, height: 90 } } : {}),
      }],
    });
    const html = compositionHtml(composition, names);
    assert.equal(compositionHtml(composition, names), html, preset);
    assert.ok(html.includes(`data-custom-effect="${preset}"`), preset);
    assert.doesNotMatch(html, /Math\.random|Date\.now|requestAnimationFrame|setInterval|onUpdate|NaN|undefined/, preset);
    const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
    assert.doesNotThrow(() => new Function(script), preset);
  }
  const a = seededRandom(42), b = seededRandom(42), c = seededRandom(43);
  const first = Array.from({ length: 10 }, a);
  assert.deepEqual(first, Array.from({ length: 10 }, b));
  assert.notDeepEqual(first, Array.from({ length: 10 }, c));
});

test("effect validation rejects unsupported targets, parameters, timing, identities and resource budgets", () => {
  const valid = { id: "effect", preset: "rain", start: 1, duration: 1 };
  const invalid = [
    { ...valid, preset: "invented" },
    { ...valid, target: "missing" },
    { ...valid, target: imageId },
    { ...valid, id: "photo" },
    { ...valid, id: "hf-internal" },
    { ...valid, id: "main" },
    { ...valid, start: 3.5 },
    { ...valid, duration: 0.01 },
    { ...valid, count: 49 },
    { ...valid, intensity: 1.1 },
    { ...valid, seed: -1 },
    { ...valid, color: '"><script>' },
    { ...valid, randomOption: true },
    { ...valid, from: { scale: 2 } },
    { ...valid, preset: "float" },
    { ...valid, preset: "pan" },
    { ...valid, preset: "zoom", region: { x: 0, y: 0, width: 160, height: 90 } },
    { ...valid, preset: "shake", to: { x: 10 } },
    { ...valid, preset: "track-region" },
    { ...valid, preset: "track-region", region: { x: 250, y: 0, width: 160, height: 90 } },
    { ...valid, preset: "track-region", region: { x: 0, y: 0, width: 1, height: 1 } },
  ];
  for (const effect of invalid) assert.equal(compositionSchema.safeParse({ ...basic, effects: [effect] }).success, false, JSON.stringify(effect));
  assert.equal(compositionSchema.safeParse({ ...basic, effects: [valid, valid] }).success, false);
  assert.equal(compositionSchema.safeParse({
    ...basic, effects: Array.from({ length: 7 }, (_, i) => ({ ...valid, id: `effect-${i}`, count: 48 })),
  }).success, false);
  assert.equal(compositionSchema.safeParse({
    ...basic, effects: Array.from({ length: 25 }, (_, i) => ({ ...valid, id: `effect-${i}`, count: 1 })),
  }).success, false);
  assert.equal(compositionSchema.safeParse({
    ...basic, clips: [{ ...basic.clips[0], start: 1, duration: 2 }], effects: [{ ...valid, start: 0, target: "photo" }],
  }).success, false);
  for (const preset of ["photo-stack", "page-turn", "freeze-frame"]) assert.equal(compositionSchema.safeParse({
    duration: 4, clips: [{ id: "shape", type: "shape", start: 0, duration: 4 }],
    effects: [{ ...valid, preset, target: "shape" }],
  }).success, false);
});

test("internal effect nodes cannot collide with user IDs, other effect children, or legacy motion wrappers", () => {
  const composition = compositionSchema.parse({
    ...basic, clips: [{ ...basic.clips[0], id: "fx-rain" }],
    effects: [
      { id: "rain", preset: "rain", start: 0, duration: 1, count: 1 },
      { id: "rain-particle-0", preset: "snow", start: 1, duration: 1, count: 1 },
      { id: "rain-motion", preset: "lightning", start: 2, duration: 1, count: 1 },
    ],
  });
  const html = compositionHtml(composition, new Map([[imageId, "photo.png"]]));
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(html.indexOf('id="hf-background"') < html.indexOf('data-custom-effect='));
});

test("confirmed contracts prohibit custom effects instead of weakening existing verification", () => {
  const requirements = requirementsSchema.parse({
    version: 1, kind: "slideshow", width: 320, height: 180, fps: 12, duration: 4,
    images: [{ assetId: imageId, start: 0, duration: 4 }], audio: [],
  });
  const plain = compositionSchema.parse(basic);
  assert.deepEqual(contractIssues(plain, requirements), []);
  const creative = compositionSchema.parse({ ...basic, effects: [{ id: "rain", preset: "rain", start: 1, duration: 1 }] });
  assert.ok(contractIssues(creative, requirements).some((issue) => /prohibit custom effects/.test(issue)));
});

test("office scenes support frame-wide overlays and camera wrappers without exposing arbitrary actor selectors", () => {
  const scene = {
    template: "office-v1",
    actions: [{ type: "work", actor: "maya", start: 0, duration: 4 }],
  };
  const composition = compositionSchema.parse({
    duration: 4, width: 1280, height: 720, fps: 12, clips: [], scene,
    effects: [
      { id: "storm", preset: "lightning", start: 1, duration: 1 },
      { id: "impact", preset: "shake", start: 1, duration: 0.25 },
    ],
  });
  const html = compositionHtml(composition, new Map());
  assert.match(html, /data-custom-effect="lightning"/);
  assert.match(html, /data-custom-effect="shake"/);
  assert.match(html, /typing\("maya",0,4\)/);
  assert.ok(html.indexOf('id="hf-fx:impact"') < html.indexOf('id="camera"'));
  assert.equal(compositionSchema.safeParse({
    ...composition, effects: [{ id: "actor", preset: "float", target: "maya", start: 1, duration: 1 }],
  }).success, false);
});

test("agent effects need explicit opt-in, repair unauthorized plans, persist and expose their catalog", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-custom-effects-"));
  let calls = 0;
  const { app, store, agent } = await createApp({
    config: loadConfig({ DATA_DIR: root }), logger: false, startJobs: false,
    provider: {
      async complete(system, input) {
        calls++;
        const request = agentRequestSchema.strip().parse(JSON.parse(input));
        if (request.enableCustomEffects) assert.match(system, /"lightning"/);
        else assert.doesNotMatch(system, /"lightning"/);
        return JSON.stringify({
          composition: { ...basic, effects: request.enableCustomEffects || calls === 1
            ? [{ id: "bolt", preset: "lightning", start: 1, duration: 1, target: "photo" }] : undefined },
          generatedImages: [],
        });
      },
      async image() { throw new Error("No generation expected"); },
      async speech() { throw new Error("No speech expected"); },
    },
  });
  try {
    store.addAsset({ id: imageId, name: "photo.png", path: join(root, "photo.png"), kind: "image", duration: null, width: 320, height: 180 });
    const request = agentRequestSchema.parse({
      prompt: "Show my supplied photograph", width: 320, height: 180, fps: 12, duration: 4, assetIds: [imageId],
    });
    const runId = randomUUID();
    const result = await agent.create(request, new AbortController().signal, () => {}, runId);
    assert.equal(calls, 2);
    assert.equal(result.effects, undefined);
    const { analyzeAssets: _a, reviewVisuals: _r, enableCustomEffects: _e, ...legacy } = request;
    const checkpoint = JSON.parse(await readFile(join(root, "jobs", runId, "agent-state.json"), "utf8")) as { requestHash: string };
    assert.equal(checkpoint.requestHash, createHash("sha256").update(JSON.stringify(legacy)).digest("hex"), "Existing request hashes must not change");
    const enabled = agentRequestSchema.parse({ ...request, prompt: "Add lightning at second one", enableCustomEffects: true });
    const enabledId = randomUUID();
    const plan = await agent.create(enabled, new AbortController().signal, () => {}, enabledId);
    assert.equal(plan.effects?.[0]?.preset, "lightning");
    assert.deepEqual(await agent.create(enabled, new AbortController().signal, () => {}, enabledId), plan);
    assert.equal(calls, 3, "Completed effect plans must resume without new LLM calls");
    const catalog = await app.inject({ url: "/v1/custom-effects" });
    assert.equal(catalog.statusCode, 200);
    assert.equal(catalog.json().groups.lightning[0], "lightning");
    assert.equal(catalog.json().limits.effects, 24);
    const capabilities = await app.inject({ url: "/v1/capabilities" });
    assert.equal(capabilities.json().customEffectsUrl, "/v1/custom-effects");
    const invalid = await app.inject({
      method: "POST", url: "/v1/renders",
      payload: { composition: { ...basic, effects: [{ id: "bad", preset: "rain", start: 0, duration: 5 }] } },
    });
    assert.equal(invalid.statusCode, 422);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
