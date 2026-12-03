import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { assetNames, assetTimingPrompt, assetTimingScenes, createTimingAssets, timingVideo } from "../examples/asset-timing.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { readJson, writeAtomicJson } from "../src/filesystem.js";
import { probeMedia } from "../src/media.js";
import { runCommand } from "../src/process.js";
import { agentRequestSchema, compositionSchema } from "../src/schema.js";
import { pcmFloats, verifyAudioExcerpts, verifyImageFrames } from "./asset-timing-verification.js";

const stateSchema = z.object({
  assetIds: z.record(z.enum(assetNames), z.uuid()),
  jobId: z.uuid().optional(),
  configuredNvidiaTextModel: z.string().optional(),
});

/** Live prompt -> uploaded PNG/MP3 assets -> normal agent API -> decoded frame/sample assertions. */
export class AssetTimingVideoTest {
  async run() {
    assert.ok(!(process.argv.includes("--verify-only") && process.argv.includes("--new-plan")), "--verify-only and --new-plan cannot be combined");
    const config = loadConfig({
      ...process.env, HOST: "127.0.0.1", API_KEY: "", DATA_DIR: "./data/asset-timing-test", RENDER_WORKERS: "1",
    });
    if (process.argv.includes("--nvidia-text")) {
      config.providerEnv = Object.fromEntries(Object.entries(config.providerEnv).filter(([name]) => name.startsWith("NVIDIA_")));
      console.log("Live text planning: NVIDIA through freetier-deepagent-framework (explicit run-only selection)");
    }
    const statePath = join(config.DATA_DIR, "run.json");
    const { app, store, jobs } = await createApp({ config, logger: false, startJobs: false });
    try {
      let state = existsSync(statePath) ? stateSchema.parse(readJson(statePath)) : undefined;
      assert.ok(!process.argv.includes("--verify-only") || state?.jobId, "--verify-only requires an existing completed test");
      const inputs = join(config.DATA_DIR, "inputs");
      const review = join(config.DATA_DIR, "review");
      await mkdir(review, { recursive: true });
      if (!state) {
        const paths = await createTimingAssets(inputs, config);
        const entries = await Promise.all(assetNames.map(async (name) => {
          const boundary = "HyperframesAssetTimingBoundary";
          const filename = name === "soundtrack" ? "soundtrack.mp3" : `${name}.png`;
          const response = await app.inject({
            method: "POST", url: "/v1/assets",
            headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
            payload: Buffer.concat([
              Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
              await readFile(paths[name]), Buffer.from(`\r\n--${boundary}--\r\n`),
            ]),
          });
          assert.equal(response.statusCode, 201, response.body);
          const asset = z.object({ id: z.uuid(), kind: z.string() }).parse(response.json());
          assert.equal(asset.kind, name === "soundtrack" ? "audio" : "image");
          return [name, asset.id];
        }));
        state = stateSchema.parse({ assetIds: Object.fromEntries(entries) });
        writeAtomicJson(statePath, state);
      }
      const ids = state.assetIds;
      const hashes: Record<string, string> = {};
      for (const name of assetNames) {
        const asset = store.getAsset(ids[name]);
        const original = join(inputs, asset.name);
        const bytes = await readFile(original);
        const uploaded = await readFile(name === "soundtrack" ? join(store.root, "assets", asset.id, "source.mp3") : asset.path);
        assert.ok(bytes.equals(uploaded), `${name}: uploaded bytes must match the supplied input`);
        hashes[asset.name] = createHash("sha256").update(bytes).digest("hex");
      }
      const request = agentRequestSchema.parse({
        prompt: assetTimingPrompt(), assetIds: assetNames.map((name) => ids[name]),
        width: timingVideo.width, height: timingVideo.height, fps: timingVideo.fps, duration: timingVideo.duration,
        generateImages: false, narrate: false, output: { format: "mp4", quality: "high" },
      });
      await writeFile(join(config.DATA_DIR, "prompt.txt"), request.prompt + "\n");
      writeAtomicJson(join(config.DATA_DIR, "request.json"), request);
      if (!state.jobId || process.argv.includes("--new-plan")) {
        assert.ok(!process.argv.includes("--verify-only"));
        const submitted = await app.inject({ method: "POST", url: "/v1/agent/videos", payload: request });
        assert.equal(submitted.statusCode, 202, submitted.body);
        state.jobId = z.object({ id: z.uuid() }).parse(submitted.json()).id;
        state.configuredNvidiaTextModel = config.providerEnv.NVIDIA_TEXT_MODEL;
        writeAtomicJson(statePath, state);
      }
      const jobId = state.jobId;
      assert.ok(jobId);
      const queued = await app.inject({ url: `/v1/jobs/${jobId}` });
      assert.equal(queued.statusCode, 200, queued.body);
      const jobRunner = store.getJob(jobId);
      if (process.argv.includes("--verify-only")) assert.equal(jobRunner.status, "succeeded", "--verify-only does not run queued or interrupted jobs");
      if (jobRunner.status === "failed" || jobRunner.status === "cancelled") {
        throw new Error(`Previous test job ${jobId} failed: ${jobRunner.error}. Use --new-plan for a fresh model attempt.`);
      }
      if (jobRunner.status !== "succeeded") jobs.start();
      const deadline = Date.now() + config.RENDER_TIMEOUT_MS + config.AI_CALL_TIMEOUT_MS * 3;
      let job = store.getJob(jobId);
      while (job.status === "queued" || job.status === "running") {
        assert.ok(Date.now() < deadline, `Asset timing test exceeded its deadline at ${job.phase}`);
        await delay(500);
        job = store.getJob(jobId);
      }
      assert.equal(job.status, "succeeded", job.error ?? "Agent/render failed");
      assert.ok(job.outputPath);
      const planResponse = await app.inject({ url: `/v1/jobs/${jobId}/plan` });
      assert.equal(planResponse.statusCode, 200, planResponse.body);
      const plan = compositionSchema.parse(planResponse.json());
      const checkpoint = z.object({ status: z.literal("completed"), attempts: z.number().int().positive(), generatedAssets: z.record(z.string(), z.string()) })
        .parse(readJson(join(config.DATA_DIR, "jobs", jobId, "agent-state.json")));
      assert.deepEqual(checkpoint.generatedAssets, {}, "Supplied-media test must not generate replacement assets");
      assert.equal(plan.clips.length, 4, "Prompt requires exactly four unchanged full-screen images");
      assert.equal(plan.audio.length, 4, "Prompt requires exactly four audio excerpts");
      for (const scene of assetTimingScenes) {
        const image = plan.clips.find((clip) => clip.start === scene.start);
        assert.ok(image?.type === "image", `Missing image at ${scene.start}s`);
        assert.equal(image.assetId, ids[scene.image]); assert.equal(image.duration, scene.duration);
        assert.equal(image.motion, "none"); assert.equal(image.fadeIn, 0); assert.equal(image.fadeOut, 0);
        assert.equal(image.x, 0); assert.equal(image.y, 0); assert.equal(image.opacity, 1); assert.equal(image.rotation, 0);
        assert.equal(image.width ?? plan.width, timingVideo.width); assert.equal(image.height ?? plan.height, timingVideo.height);
        assert.equal(image.treatment, undefined);
        const audio = plan.audio.find((clip) => clip.start === scene.audioStart);
        assert.ok(audio, `Missing audio at video time ${scene.audioStart}s`);
        assert.equal(audio.assetId, ids.soundtrack); assert.equal(audio.duration, scene.audioDuration);
        assert.equal(audio.sourceStart, scene.sourceStart);
        assert.equal(audio.sourceEnd ?? audio.sourceStart + audio.duration, scene.sourceStart + scene.audioDuration);
        assert.equal(audio.playbackRate, 1); assert.equal(audio.volume, timingVideo.volume);
        assert.equal(audio.fadeIn, 0); assert.equal(audio.fadeOut, 0);
      }
      const download = await app.inject({ url: `/v1/jobs/${jobId}/download` });
      assert.equal(download.statusCode, 200);
      assert.ok(download.rawPayload.length > 1000);
      const output = join(config.DATA_DIR, "supplied-assets-timing.mp4");
      await copyFile(job.outputPath, output);
      assert.ok(download.rawPayload.equals(await readFile(output)), "Final file must equal the downloaded agent output");
      const probe = await probeMedia(output, config);
      const stream = probe.streams.find((item) => item.codec_type === "video");
      assert.equal(stream?.width, timingVideo.width); assert.equal(stream?.height, timingVideo.height);
      assert.ok(probe.streams.some((item) => item.codec_type === "audio"));
      assert.ok(Math.abs(Number(probe.format.duration) - timingVideo.duration) < 1 / timingVideo.fps);
      const timestamps = z.object({ frames: z.array(z.object({ best_effort_timestamp_time: z.string() })) }).parse(JSON.parse(
        await runCommand(config.FFPROBE_PATH, [
          "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", output,
        ]),
      ));
      assert.equal(timestamps.frames.length, timingVideo.duration * timingVideo.fps);
      timestamps.frames.forEach((frame, index) => assert.ok(
        Math.abs(Number(frame.best_effort_timestamp_time) - index / timingVideo.fps) < 0.00001,
        `Frame ${index} has an incorrect actual timestamp`,
      ));
      const ffmpeg = (args: string[]) => runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", ...args]);
      const framesPath = join(review, "frames.rgb"), sourcePath = join(review, "source.pcm"), outputPath = join(review, "output.pcm");
      const referenceEntries = await Promise.all(assetNames.filter((name) => name !== "soundtrack").map(async (name) => {
        const path = join(review, `${name}.rgb`);
        await ffmpeg(["-i", join(inputs, `${name}.png`), "-vf", "scale=96:54", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", path]);
        return [name, await readFile(path)] as const;
      }));
      await Promise.all([
        ffmpeg(["-i", output, "-map", "0:v:0", "-vf", "scale=96:54", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", framesPath]),
        ffmpeg(["-i", join(inputs, "soundtrack.mp3"), "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", sourcePath]),
        ffmpeg(["-i", output, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", outputPath]),
      ]);
      const frames = verifyImageFrames(await readFile(framesPath), new Map(referenceEntries), assetTimingScenes, 96 * 54 * 3, timingVideo.fps, timingVideo.duration);
      const audio = verifyAudioExcerpts(
        pcmFloats(await readFile(outputPath)), pcmFloats(await readFile(sourcePath)),
        assetTimingScenes.map((scene) => ({ start: scene.audioStart, duration: scene.audioDuration, sourceStart: scene.sourceStart, volume: timingVideo.volume })),
        48000, timingVideo.duration,
      );
      await ffmpeg(["-i", output, "-vf", "select='eq(n,24)+eq(n,96)+eq(n,192)+eq(n,312)',scale=320:180,tile=2x2", "-frames:v", "1", join(review, "contact-sheet.png")]);
      writeAtomicJson(join(config.DATA_DIR, "verification.json"), {
        passed: true, jobId, output, inputSha256: hashes, outputSha256: createHash("sha256").update(download.rawPayload).digest("hex"),
        bytes: (await stat(output)).size, video: timingVideo, frames: { ...frames, actualTimestampsMatched: true }, audio,
        textProvider: "freetier-deepagent-framework", configuredNvidiaTextModel: state.configuredNvidiaTextModel,
        agentPlanAttempts: checkpoint.attempts,
        mediaSource: "Original locally-created fixtures uploaded through /v1/assets; no generated media or patched plan",
      });
      await Promise.all([framesPath, sourcePath, outputPath, ...referenceEntries.map(([name]) => join(review, `${name}.rgb`))]
        .map((path) => rm(path)));
      console.log(`Verified ${frames.frameCount} frames, all four MP3 source excerpts, their volumes and every silent gap.`);
      console.log(`Finished video: ${output}`);
      return output;
    } finally { await app.close(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await new AssetTimingVideoTest().run();
}
