import assert from "node:assert/strict";
import Fastify from "fastify";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const llm = Fastify();
let calls = 0;
llm.post("/chat/completions", async () => {
  calls++;
  return {
    choices: [{
      message: {
        content: JSON.stringify({
          composition: {
            title: "Framework-powered video", width: 320, height: 180, fps: 12, duration: 2,
            clips: [{ id: "title", type: "text", text: "Framework + HyperFrames", start: 0, duration: 2, fontSize: 22, motion: "fade" }],
          },
          generatedImages: [],
        }),
      },
    }],
  };
});
const address = await llm.listen({ host: "127.0.0.1", port: 0 });
const config = loadConfig({
  HOST: "127.0.0.1", DATA_DIR: "./data/framework-test/paths with spaces",
  NVIDIA_API_KEY: "framework-test-key", NVIDIA_TEXT_MODEL: "fixture-model", NVIDIA_API_URL: `${address}/chat/completions`,
});
const { app, store } = await createApp({ config, logger: false });
try {
  const submitted = await app.inject({
    method: "POST", url: "/v1/agent/videos",
    payload: { prompt: "Create a short title video", width: 320, height: 180, fps: 12, duration: 2, output: { format: "mp4", quality: "draft" } },
  });
  assert.equal(submitted.statusCode, 202, submitted.body);
  const id = submitted.json<{ id: string }>().id;
  const deadline = Date.now() + 180_000;
  let job = store.getJob(id);
  while (job.status === "running" || job.status === "queued") {
    assert.ok(Date.now() < deadline, "Framework video render timed out");
    await delay(250);
    job = store.getJob(id);
  }
  assert.equal(job.status, "succeeded", job.error ?? "Render did not succeed");
  assert.equal(calls, 1);
  assert.equal(existsSync(join(config.DATA_DIR, "jobs.sqlite")), false);
  const state = await app.inject({ url: `/v1/jobs/${id}/agent-state` });
  assert.equal(state.statusCode, 200);
  assert.equal(state.json().status, "completed");
  assert.equal(JSON.parse(await readFile(join(config.DATA_DIR, "jobs", id, "job.json"), "utf8")).status, "succeeded");
  const download = await app.inject({ url: `/v1/jobs/${id}/download` });
  assert.equal(download.statusCode, 200);
  assert.ok(download.rawPayload.length > 1000);
  console.log(`Framework planned and HyperFrames rendered a real video: ${job.outputPath}`);
} finally {
  await app.close();
  await llm.close();
}
