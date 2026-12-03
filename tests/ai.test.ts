import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import type { AiProvider } from "../src/ai.js";
import { FrameworkProvider } from "../src/framework-provider.js";
import { executeFrameworkCall } from "../src/framework-call.js";
import { VideoAgent } from "../src/agent.js";
import { Media } from "../src/media.js";
import { Store } from "../src/store.js";
import { agentRequestSchema } from "../src/schema.js";
import { runCommand } from "../src/process.js";

function wav(duration = 0.5): Buffer {
  const samples = Math.round(duration * 48000);
  const result = Buffer.alloc(44 + samples * 2);
  result.write("RIFF", 0); result.writeUInt32LE(result.length - 8, 4); result.write("WAVE", 8);
  result.write("fmt ", 12); result.writeUInt32LE(16, 16); result.writeUInt16LE(1, 20);
  result.writeUInt16LE(1, 22); result.writeUInt32LE(48000, 24); result.writeUInt32LE(96000, 28);
  result.writeUInt16LE(2, 32); result.writeUInt16LE(16, 34);
  result.write("data", 36); result.writeUInt32LE(samples * 2, 40);
  return result;
}
test("framework text calls use its provider rotation and stop cleanly on cancellation", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-framework-test-"));
  const server = Fastify();
  let calls = 0;
  let notifyStarted: () => void = () => {};
  server.post("/v1/chat/completions", async (request, reply) => {
    calls++;
    assert.equal((request.body as { model: string }).model, "test-model");
    const body = JSON.stringify(request.body);
    if (body.includes("wait-for-cancel")) {
      notifyStarted();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (request.headers.authorization === "Bearer quota-test-key") {
      return reply.code(429).send({ error: "quota exhausted" });
    }
    return { choices: [{ message: { content: '{"ok":true}' } }] };
  });
  const address = await server.listen({ host: "127.0.0.1", port: 0 });
  try {
    const config = loadConfig({
      DATA_DIR: root, NVIDIA_API_KEY_1: "quota-test-key", NVIDIA_API_KEY_2: "working-test-key",
      NVIDIA_TEXT_MODEL: "test-model", NVIDIA_API_URL: `${address}/v1/chat/completions`, AI_REQUEST_TIMEOUT_MS: "5000",
    });
    const provider = new FrameworkProvider(config);
    assert.equal(await provider.complete("system", "user"), '{"ok":true}');
    assert.equal(calls, 2);
    const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
    const controller = new AbortController();
    const pending = provider.complete("system", "wait-for-cancel", controller.signal);
    await Promise.race([started, pending.then(() => { throw new Error("Call completed before cancellation could be exercised"); })]);
    controller.abort(new Error("Call cancelled"));
    await assert.rejects(pending, /cancelled/);
    assert.deepEqual(await readdir(join(root, "ai-calls")), []);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("framework image/audio tools return real files and error strings become failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-framework-media-"));
  const fetch = globalThis.fetch;
  const key = process.env.GROQ_API_KEY_1;
  process.env.GROQ_API_KEY_1 = "test-key";
  let failImage = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://image.pollinations.ai/prompt/")) {
      assert.equal(new URL(url).searchParams.get("model"), "flux");
      return failImage ? new Response("invalid prompt", { status: 400 }) : new Response("image-bytes");
    }
    assert.equal(url, "https://api.groq.com/openai/v1/audio/speech");
    assert.equal(JSON.parse(String(init?.body)).input, "Hello");
    return new Response(new Uint8Array(wav()));
  };
  try {
    const imagePath = join(root, "image.png"), speechPath = join(root, "speech.wav");
    await executeFrameworkCall({ kind: "image", prompt: "A landscape", model: "flux", outputPath: imagePath, width: 64, height: 64, requestTimeoutMs: 1000 });
    assert.equal((await readFile(imagePath)).toString(), "image-bytes");
    await executeFrameworkCall({ kind: "speech", text: "Hello", model: "canopylabs/orpheus-v1-english", voice: "hannah", outputPath: speechPath, requestTimeoutMs: 1000 });
    assert.equal((await readFile(speechPath)).subarray(0, 4).toString(), "RIFF");
    failImage = true;
    await assert.rejects(executeFrameworkCall({
      kind: "image", prompt: "bad", model: "flux", outputPath: join(root, "bad.png"), width: 64, height: 64, requestTimeoutMs: 1000,
    }), /Framework image generation failed/);
  } finally {
    globalThis.fetch = fetch;
    if (key === undefined) delete process.env.GROQ_API_KEY_1;
    else process.env.GROQ_API_KEY_1 = key;
    await rm(root, { recursive: true, force: true });
  }
});
test("LangGraph repairs an invalid plan, generates media and resolves the real narration duration", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-agent-test-"));
  const store = new Store(root);
  try {
    const config = loadConfig({ DATA_DIR: root });
    const imagePath = join(root, "fixture.png");
    await runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=blue:size=64x64", "-frames:v", "1", imagePath]);
    const imageId = randomUUID(), narrationId = randomUUID();
    let attempts = 0, imageCalls = 0, speechCalls = 0;
    const provider: AiProvider = {
      async complete() {
        if (++attempts === 1) return "not JSON";
        return JSON.stringify({
          composition: {
            width: 320, height: 180, fps: 12, duration: 2,
            clips: [{ id: "image", type: "image", assetId: imageId, start: 0, duration: 2 }],
            audio: [{ id: "voice", assetId: narrationId, start: 0, duration: 2 }],
          },
          generatedImages: [{ assetId: imageId, prompt: "A blue image" }],
          narration: { assetId: narrationId, text: "Hello" },
        });
      },
      async image() { imageCalls++; return readFile(imagePath); },
      async speech() { speechCalls++; return wav(); },
    };
    const phases: string[] = [];
    const agent = new VideoAgent(provider, store, new Media(config, store));
    const plan = await agent.create(agentRequestSchema.parse({
      prompt: "Create a narrated blue scene", width: 320, height: 180, fps: 12, duration: 2,
      narrate: true, generateImages: true,
    }), new AbortController().signal, (phase) => phases.push(phase));
    assert.equal(attempts, 2);
    assert.equal(imageCalls, 1);
    assert.equal(speechCalls, 1);
    assert.ok(phases.includes("replanning-1"));
    assert.equal(plan.audio[0]!.duration, 0.5);
    assert.notEqual(plan.audio[0]!.assetId, narrationId);
    const image = plan.clips[0]!;
    assert.ok("assetId" in image);
    assert.equal(store.getAsset(image.assetId).kind, "image");
    assert.equal(store.getAsset(plan.audio[0]!.assetId).kind, "audio");
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
