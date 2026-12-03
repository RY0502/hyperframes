import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AiProvider } from "../src/ai.js";
import { loadConfig } from "../src/config.js";
import { VideoAgent } from "../src/agent.js";
import { Media } from "../src/media.js";
import { Store } from "../src/store.js";
import { agentRequestSchema } from "../src/schema.js";
import { runCommand } from "../src/process.js";

test("filesystem checkpoints resume partially generated media without repeating text/image calls", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-resume-test-"));
  let store = new Store(root);
  try {
    const config = loadConfig({ DATA_DIR: root });
    const imagePath = join(root, "fixture.png"), speechPath = join(root, "fixture.wav");
    await runCommand(config.FFMPEG_PATH, [
      "-v", "error", "-nostdin", "-y",
      "-f", "lavfi", "-i", "color=c=red:size=64x64",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
      "-map", "0:v", "-frames:v", "1", imagePath,
      "-map", "1:a", "-t", "0.5", "-c:a", "pcm_s16le", speechPath,
    ]);
    const imageId = randomUUID(), narrationId = randomUUID(), runId = randomUUID();
    let textCalls = 0, imageCalls = 0, speechCalls = 0;
    const provider: AiProvider = {
      async complete() {
        textCalls++;
        return JSON.stringify({
          composition: {
            width: 320, height: 180, fps: 12, duration: 2,
            clips: [{ id: "image", type: "image", assetId: imageId, start: 0, duration: 2 }],
            audio: [{ id: "voice", assetId: narrationId, start: 0, duration: 2 }],
          },
          generatedImages: [{ assetId: imageId, prompt: "A red image" }],
          narration: { assetId: narrationId, text: "Hello" },
        });
      },
      async image() { imageCalls++; return readFile(imagePath); },
      async speech() {
        speechCalls++;
        if (speechCalls === 1) throw new Error("Interrupted speech service");
        return readFile(speechPath);
      },
    };
    const request = agentRequestSchema.parse({
      prompt: "A narrated red scene", width: 320, height: 180, fps: 12, duration: 2,
      generateImages: true, narrate: true,
    });
    const signal = new AbortController().signal;
    await assert.rejects(new VideoAgent(provider, store, new Media(config, store)).create(request, signal, () => {}, runId), /Interrupted speech/);
    const checkpoint = JSON.parse(await readFile(join(root, "jobs", runId, "agent-state.json"), "utf8"));
    assert.equal(checkpoint.status, "failed");
    assert.ok(checkpoint.generatedAssets[imageId]);
    store.close();
    store = new Store(root);
    const agent = new VideoAgent(provider, store, new Media(config, store));
    const plan = await agent.create(request, signal, () => {}, runId);
    assert.equal(textCalls, 1);
    assert.equal(imageCalls, 1);
    assert.equal(speechCalls, 2);
    assert.deepEqual(await agent.create(request, signal, () => {}, runId), plan);
    assert.equal(speechCalls, 2);
    await assert.rejects(agent.create({ ...request, prompt: "A different request" }, signal, () => {}, runId), /different video request/);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
