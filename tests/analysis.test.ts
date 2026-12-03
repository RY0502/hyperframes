import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FrameworkProvider } from "../src/framework-provider.js";
import { runCommand } from "../src/process.js";
import { agentRequestSchema } from "../src/schema.js";

test("vision uses framework providers, explicit provider selection and actual image bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-vision-")), server = Fastify();
  let calls = 0;
  server.post("/chat/completions", async (request) => {
    calls++;
    const body = request.body as { model: string; messages: { content: unknown }[] };
    assert.equal(body.model, "fixture-vision");
    assert.match(JSON.stringify(body.messages), /data:image\/png;base64,cGl4ZWxz/);
    return { choices: [{ message: { content: "Visible test image" } }] };
  });
  const address = await server.listen({ host: "127.0.0.1", port: 0 });
  try {
    const provider = new FrameworkProvider(loadConfig({
      DATA_DIR: root, AI_VISION_PROVIDER: "nvidia", NVIDIA_API_KEY: "fixture-key",
      NVIDIA_API_URL: `${address}/chat/completions`, NVIDIA_VISION_MODEL: "fixture-vision",
      CLOUDFLARE_API_TOKEN: "must-not-use", CLOUDFLARE_ACCOUNT_ID: "must-not-use",
    }));
    assert.equal(await provider.vision("Describe this", Buffer.from("pixels")), "Visible test image");
    assert.equal(calls, 1);
  } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
});

test("visual analysis is cached by file content and configuration, not filename; failures stay explicit", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-analysis-cache-"));
  let calls = 0, identity = "fixture-model-v1", mode: "valid" | "repair" | "fail" = "valid";
  const config = loadConfig({ DATA_DIR: root });
  const { app, media, analyzer, agent } = await createApp({
    config, logger: false, startJobs: false,
    provider: {
      async complete() { throw new Error("unused"); }, async image() { throw new Error("unused"); }, async speech() { throw new Error("unused"); },
      analysisIdentity: () => identity,
      async vision(_prompt, image) {
        calls++;
        assert.ok(image.length > 10);
        if (mode === "fail") return "not JSON";
        if (mode === "repair") { mode = "valid"; return "{} trailing text"; }
        return JSON.stringify({ description: "A blue square", objects: ["square"], text: [], uncertainties: [] });
      },
    },
  });
  try {
    const path = join(root, "square.png");
    await runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64", "-frames:v", "1", path]);
    const a = await media.uploadFile(path), b = await media.uploadFile(path);
    const first = await analyzer.analyze(a.id), second = await analyzer.analyze(b.id);
    assert.equal(first.cacheHit, false); assert.equal(second.cacheHit, true); assert.equal(calls, 1);
    assert.equal(first.contentHash, second.contentHash);
    assert.match(first.frames[0]!.observation.description, /blue/);
    const unsupported = await app.inject({ method: "POST", url: `/v1/assets/${a.id}/analyze` });
    assert.equal(unsupported.statusCode, 200);
    identity = "fixture-model-v2"; mode = "repair";
    assert.equal((await analyzer.analyze(a.id)).cacheHit, false);
    assert.equal(calls, 3, "Changed model identity invalidates the cache; invalid vision output gets repaired");
    identity = "fixture-model-v3"; mode = "fail";
    const runId = randomUUID();
    await assert.rejects(() => agent.create(agentRequestSchema.parse({
      prompt: "Describe the supplied image", assetIds: [a.id], analyzeAssets: true,
    }), new AbortController().signal, () => {}, runId), /invalid observation after 3 attempts/);
    const checkpoint = JSON.parse(await readFile(join(root, "jobs", runId, "agent-state.json"), "utf8")) as { status: string; error: string };
    assert.equal(checkpoint.status, "failed"); assert.match(checkpoint.error, /invalid observation/);
    assert.equal(calls, 6);
    mode = "valid";
    assert.equal((await analyzer.analyze(a.id)).cacheHit, false, "Failed observations are never cached");
    const snapshot = await readFile(path);
    await analyzer.describe(snapshot);
    const beforeRepeat = calls;
    await analyzer.describe(snapshot);
    assert.equal(calls, beforeRepeat, "Repeated rendered snapshots reuse content-addressed observations");
    const videoPath = join(root, "video.mp4"), audioPath = join(root, "tone.wav");
    await runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", "-loop", "1", "-i", path, "-t", "2", "-r", "12", "-pix_fmt", "yuv420p", videoPath]);
    await runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", audioPath]);
    const video = await media.uploadFile(videoPath), audio = await media.uploadFile(audioPath);
    const sampled = await analyzer.analyze(video.id);
    assert.deepEqual(sampled.frames.map((frame) => frame.time), [0.2, 1, 1.8]);
    const beforeAudio = calls, activity = await analyzer.analyze(audio.id);
    assert.equal(calls, beforeAudio, "Audio energy analysis must not pretend to use vision/transcription");
    assert.equal(activity.audioActivity.length, 4);
    assert.ok(activity.audioActivity.every((window) => window.rms > 0.01));
    assert.match(activity.limitations[0]!, /no transcription/);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
