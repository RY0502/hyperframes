import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Store } from "../src/store.js";
import { renderRequestSchema } from "../src/schema.js";

test("API supports schema, persisted jobs, explicit failures, cancellation and authentication", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-api-test-"));
  const { app } = await createApp({ config: loadConfig({ DATA_DIR: root, API_KEY: "test-key" }), logger: false, startJobs: false });
  const headers = { authorization: "Bearer test-key" };
  try {
    assert.equal((await app.inject({ url: "/health" })).statusCode, 200);
    assert.equal((await app.inject({ url: "/v1/jobs" })).statusCode, 401);
    const schema = await app.inject({ url: "/v1/schema", headers });
    assert.equal(schema.statusCode, 200);
    assert.ok(schema.json().render.properties.composition);
    const missing = await app.inject({ url: `/v1/assets/${randomUUID()}`, headers });
    assert.equal(missing.statusCode, 404);
    const invalid = await app.inject({ method: "POST", url: "/v1/renders", headers, payload: { composition: { duration: -1 } } });
    assert.equal(invalid.statusCode, 422);
    const submit = await app.inject({
      method: "POST", url: "/v1/renders", headers,
      payload: { composition: { duration: 1, clips: [{ id: "hello", type: "text", text: "Hello", start: 0, duration: 1 }] } },
    });
    assert.equal(submit.statusCode, 202);
    const id: string = submit.json().id;
    const cancelled = await app.inject({ method: "POST", url: `/v1/jobs/${id}/cancel`, headers });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.json().status, "cancelled");
    assert.equal((await app.inject({ url: `/v1/jobs/${id}/download`, headers })).statusCode, 409);
    const retried = await app.inject({ method: "POST", url: `/v1/jobs/${id}/retry`, headers });
    assert.equal(retried.statusCode, 202);
    assert.equal(retried.json().id, id);
    assert.equal(retried.json().status, "queued");
    assert.equal((await app.inject({ method: "POST", url: `/v1/jobs/${id}/retry`, headers })).statusCode, 409);
    const native = await app.inject({ method: "POST", url: "/v1/native-renders", headers, payload: { files: { "index.html": "<html></html>" } } });
    assert.equal(native.statusCode, 403);
    const ai = await app.inject({ method: "POST", url: "/v1/agent/videos", headers, payload: { prompt: "Make a video" } });
    assert.equal(ai.statusCode, 503);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("running jobs recover after restart and requests persist intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-store-test-"));
  let store = new Store(root);
  try {
    const request = renderRequestSchema.parse({
      composition: { duration: 1, clips: [{ id: "hello", type: "text", text: "Hello", start: 0, duration: 1 }] },
    });
    const job = store.createJob({ kind: "render", request });
    store.updateJob(job.id, "running", "rendering");
    store.close();
    store = new Store(root);
    store.recover();
    assert.equal(store.getJob(job.id).status, "queued");
    assert.deepEqual(store.getInput(job.id), { kind: "render", request });
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
