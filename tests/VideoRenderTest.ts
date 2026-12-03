import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { runCommand } from "../src/process.js";
import { probeMedia } from "../src/media.js";

/** Exercises the HTTP API through uploads, a real render and decoded output. */
export class VideoRenderTest {
  async run() {
    const config = loadConfig({
      ...process.env, HOST: "127.0.0.1", API_KEY: "", DATA_DIR: "./data/video-test", RENDER_WORKERS: "1",
    });
    const inputs = join(config.DATA_DIR, "test-inputs");
    await mkdir(inputs, { recursive: true });
    const image = join(inputs, "test-image.png");
    const audio = join(inputs, "test-audio.mp3");
    const video = join(inputs, "test-video.mp4");
    const ffmpeg = (args: string[]) => runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", ...args]);
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=12", "-frames:v", "1", image]);
    await ffmpeg([
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=880:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=1320:duration=3",
      "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[out]",
      "-map", "[out]", "-c:a", "libmp3lame", audio,
    ]);
    await ffmpeg(["-f", "lavfi", "-i", "color=c=blue:size=100x60:rate=12:duration=1", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
    const { app, store } = await createApp({ config, logger: false });
    try {
      const upload = async (path: string, name: string) => {
        const boundary = "HyperframesTestBoundary";
        const response = await app.inject({
          method: "POST", url: "/v1/assets",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          payload: Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
            await readFile(path), Buffer.from(`\r\n--${boundary}--\r\n`),
          ]),
        });
        assert.equal(response.statusCode, 201, response.body);
        return response.json<{ id: string }>().id;
      };
      const imageId = await upload(image, "image.png");
      const audioId = await upload(audio, "music.mp3");
      const videoId = await upload(video, "footage.mp4");
      const effects = await app.inject({ url: "/v1/effects" });
      assert.equal(effects.statusCode, 200, effects.body);
      assert.ok(effects.json().effects.some((effect: { key: string }) => effect.key === "kuwahara"));
      const request = {
        composition: {
          title: "Real HyperFrames integration test", width: 320, height: 180, fps: 12, duration: 4,
          clips: [
            { id: "image", type: "image", assetId: imageId, start: 0, duration: 4, motion: "ken-burns", treatment: { adjust: { saturation: -1 }, effects: { pixelate: 0.2 }, details: { vignette: 0.1 } } },
            { id: "video", type: "video", assetId: videoId, start: 2, duration: 1, width: 100, height: 60, x: 200, y: 10, track: 1 },
            { id: "title", type: "text", text: "HyperFrames + audio", start: 0, duration: 4, width: 280, height: 40, x: 20, y: 130, fontSize: 22, track: 2, fadeIn: 0.25, fadeOut: 0.25 },
          ],
          audio: [
            { id: "excerpt-one", assetId: audioId, sourceStart: 2.1, sourceEnd: 4.1, playbackRate: 2, start: 0.5, duration: 1, volume: 0.7, fadeIn: 0.1, fadeOut: 0.1 },
            { id: "excerpt-two", assetId: audioId, sourceStart: 5.1, sourceEnd: 6.1, start: 2.5, duration: 1, volume: 0.7 },
          ],
        },
        output: { format: "mp4", quality: "draft" },
      };
      const submit = await app.inject({ method: "POST", url: "/v1/renders", payload: request });
      assert.equal(submit.statusCode, 202, submit.body);
      const id = submit.json<{ id: string }>().id;
      const deadline = Date.now() + 180_000;
      let job = store.getJob(id);
      while (job.status === "queued" || job.status === "running") {
        if (Date.now() > deadline) throw new Error("Video test exceeded 180 seconds");
        await delay(250);
        job = store.getJob(id);
      }
      assert.equal(job.status, "succeeded", job.error ?? "Render did not succeed");
      assert.ok(job.outputPath);
      const metadata = await probeMedia(job.outputPath, config);
      assert.ok(metadata.streams.some((stream) => stream.codec_name === "h264"));
      assert.ok(metadata.streams.some((stream) => stream.codec_type === "audio"));
      assert.ok(Math.abs(Number(metadata.format.duration) - 4) < 0.15);
      const download = await app.inject({ url: `/v1/jobs/${id}/download` });
      assert.equal(download.statusCode, 200, download.body.slice(0, 200));
      assert.ok(download.rawPayload.length > 1000);
      const pcm = join(inputs, "decoded.pcm");
      await ffmpeg(["-i", job.outputPath, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", pcm]);
      const bytes = await readFile(pcm);
      const sample = (i: number) => i * 4 + 4 <= bytes.length ? bytes.readFloatLE(i * 4) : 0;
      const rms = (start: number, end: number) => {
        let sum = 0;
        const a = Math.floor(start * 48000), b = Math.floor(end * 48000);
        for (let i = a; i < b; i++) sum += sample(i) ** 2;
        return Math.sqrt(sum / (b - a));
      };
      const frequency = (start: number, end: number) => {
        let crossings = 0;
        for (let i = Math.floor(start * 48000) + 1; i < Math.floor(end * 48000); i++) {
          if (sample(i - 1) <= 0 && sample(i) > 0) crossings++;
        }
        return crossings / (end - start);
      };
      assert.ok(rms(0.1, 0.35) < 0.002, "Audio starts before its requested timeline position");
      assert.ok(rms(1.8, 2.2) < 0.002, "Audio should be silent between excerpts");
      assert.ok(rms(3.7, 3.9) < 0.002, "Audio extends beyond its selected duration");
      assert.ok(rms(0.7, 1.3) > 0.025, "First audio excerpt is missing");
      assert.ok(Math.abs(frequency(0.7, 1.3) - 880) < 20, "First excerpt was not trimmed from the selected source time");
      assert.ok(Math.abs(frequency(2.7, 3.3) - 1320) < 20, "Second excerpt was not trimmed from the selected source time");
      const frame = join(inputs, "frame.rgb");
      await ffmpeg(["-ss", "1", "-i", job.outputPath, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", frame]);
      const pixels = await readFile(frame);
      let chroma = 0, brightness = 0;
      for (let y = 10; y < 100; y++) for (let x = 10; x < 190; x++) {
        const offset = (y * 320 + x) * 3;
        const r = pixels[offset]!, g = pixels[offset + 1]!, b = pixels[offset + 2]!;
        chroma += Math.max(r, g, b) - Math.min(r, g, b);
        brightness += (r + g + b) / 3;
      }
      const count = 90 * 180;
      assert.ok(chroma / count < 15, "Native saturation treatment was not applied");
      assert.ok(brightness / count > 30, "Rendered image is blank");
      await ffmpeg(["-ss", "2.5", "-i", job.outputPath, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", frame]);
      const videoPixels = await readFile(frame);
      const videoOffset = (35 * 320 + 250) * 3;
      assert.ok(videoPixels[videoOffset + 2]! > videoPixels[videoOffset]! + 100, "The uploaded video clip is missing or incorrectly placed");
      console.log(`Created and verified real video: ${job.outputPath}`);
      return job.outputPath;
    } finally {
      await app.close();
      await rm(inputs, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await new VideoRenderTest().run();
}
