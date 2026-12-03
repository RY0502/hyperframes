import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { nativeRequestSchema } from "../src/schema.js";

const config = loadConfig({
  ...process.env, HOST: "127.0.0.1", API_KEY: "", DATA_DIR: "./data/export-test",
  ENABLE_NATIVE_HTML: "true", RENDER_WORKERS: "1",
});
const { app, store } = await createApp({ config, logger: false });
try {
  const native = nativeRequestSchema.parse(JSON.parse(await readFile(new URL("../examples/native.json", import.meta.url), "utf8")));
  for (const format of ["mp4", "webm", "mov", "gif", "png-sequence", "hls"] as const) {
    const submitted = await app.inject({
      method: "POST", url: "/v1/native-renders",
      payload: { ...native, output: { format, quality: "draft" } },
    });
    assert.equal(submitted.statusCode, 202, submitted.body);
    const id = submitted.json<{ id: string }>().id;
    const deadline = Date.now() + 180_000;
    let job = store.getJob(id);
    while (job.status === "queued" || job.status === "running") {
      assert.ok(Date.now() < deadline, `Timed out rendering ${format}`);
      await delay(250);
      job = store.getJob(id);
    }
    assert.equal(job.status, "succeeded", `${format}: ${job.error}`);
    const manifest = await app.inject({ url: `/v1/jobs/${id}/artifacts` });
    assert.equal(manifest.statusCode, 200);
    const files = manifest.json<{ files: { name: string; url: string }[] }>().files;
    assert.ok(files.length);
    for (const file of files) {
      const response = await app.inject({ url: file.url });
      assert.equal(response.statusCode, 200, file.name);
      assert.ok(response.rawPayload.length);
    }
    if (format === "png-sequence") assert.equal(files.filter((file) => file.name.endsWith(".png")).length, 48);
    if (format === "hls") assert.ok(files.some((file) => file.name.endsWith(".m3u8")));
    console.log(`${format}: ${job.outputPath}`);
  }
} finally {
  await app.close();
}
