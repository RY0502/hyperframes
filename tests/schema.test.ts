import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { compositionSchema, nativeRequestSchema, renderRequestSchema } from "../src/schema.js";
import { compositionHtml, escapeHtml, validateOutput } from "../src/composition.js";
import { loadConfig } from "../src/config.js";

const basic = {
  duration: 4,
  clips: [{ id: "title", type: "text", text: "Hello", start: 0, duration: 4 }],
};
test("composition defaults and native audio trim attributes preserve exact timing", () => {
  const assetId = randomUUID();
  const composition = compositionSchema.parse({
    ...basic,
    audio: [{ id: "music", assetId, start: 1, duration: 2, sourceStart: 10, sourceEnd: 14, playbackRate: 2 }],
  });
  assert.equal(composition.width, 1920);
  const html = compositionHtml(composition, new Map([[assetId, "music.wav"]]));
  assert.match(html, /data-start="1" data-duration="2"/);
  assert.match(html, /data-media-start="10" data-playback-rate="2"/);
  assert.match(html, /window.__timelines.main = tl/);
});
test("invalid timing, duplicate IDs, uneven dimensions and contradictory excerpts are rejected", () => {
  const bad = [
    { ...basic, width: 321 },
    { ...basic, clips: [{ ...basic.clips[0], start: 3 }] },
    { ...basic, clips: [basic.clips[0], basic.clips[0]] },
    { ...basic, clips: [{ ...basic.clips[0], fadeIn: 3, fadeOut: 2 }] },
    { ...basic, audio: [{ id: "music", assetId: randomUUID(), start: 0, duration: 1, sourceStart: 2, sourceEnd: 5 }] },
  ];
  for (const value of bad) assert.equal(compositionSchema.safeParse(value).success, false);
});
test("HTML text cannot inject scripts and motion selectors stay deterministic", () => {
  const composition = compositionSchema.parse({
    ...basic, clips: [{ ...basic.clips[0], text: "<script>alert('x')</script>", motion: "slide-left" }],
  });
  const html = compositionHtml(composition, new Map());
  assert.ok(!html.includes("<script>alert"));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /hf-title-motion/);
  assert.equal(escapeHtml('"&'), "&quot;&amp;");
});
test("native composition paths cannot escape the work directory or overwrite reserved assets", () => {
  for (const name of ["../index.html", "/index.html", "assets/evil.js", "lib/evil.js", "a/../b.html"]) {
    assert.equal(nativeRequestSchema.safeParse({ files: { "index.html": "<html></html>", [name]: "x" } }).success, false);
  }
  assert.equal(nativeRequestSchema.safeParse({ files: { "index.html": "<html></html>", "compositions/intro.html": "<template></template>" } }).success, true);
});
test("render ranges and public bindings are validated", () => {
  const { output } = renderRequestSchema.parse({ composition: basic });
  validateOutput(output, 4);
  assert.throws(() => validateOutput({ ...output, start: 2, end: 1 }, 4));
  assert.throws(() => loadConfig({ HOST: "0.0.0.0" }), /API_KEY/);
  assert.equal(loadConfig({ HOST: "0.0.0.0", API_KEY: "test-key" }).PORT, 3000);
});
test("native requests reject Windows device names and case-insensitive collisions on every OS", () => {
  for (const name of ["CON.html", "nul/data.js", "LPT1.css", "com2.js", "AUX.config.json", "Assets/evil.js", "LIB/evil.js"]) {
    assert.equal(nativeRequestSchema.safeParse({ files: { "index.html": "<html></html>", [name]: "x" } }).success, false, name);
  }
  assert.equal(nativeRequestSchema.safeParse({
    files: { "index.html": "<html></html>", "INDEX.html": "<html></html>" },
  }).success, false);
  for (const assets of [
    [{ assetId: randomUUID(), name: "NUL.png" }],
    [{ assetId: randomUUID(), name: "Photo.png" }, { assetId: randomUUID(), name: "photo.png" }],
  ]) {
    assert.equal(nativeRequestSchema.safeParse({ files: { "index.html": "<html></html>" }, assets }).success, false);
  }
});
