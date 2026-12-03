import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { launch, type Browser, type Page } from "puppeteer-core";
import { z } from "zod";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Hyperframes } from "../src/hyperframes.js";
import { childEnvironment } from "../src/platform.js";
import { compositionSchema, type Composition } from "../src/schema.js";
import { motionPresets, overlayPresets } from "../src/effects-schema.js";
import { runCommand } from "../src/process.js";

declare global {
  interface Window {
    __timelines: Record<string, { seek(time: number, suppressEvents?: boolean): void }>;
  }
}

const config = loadConfig({ DATA_DIR: "./data/effects-test", HOST: "127.0.0.1", RENDER_WORKERS: "1" });
let agentComposition: Composition | undefined;
const { app, store, media } = await createApp({
  config, logger: false,
  provider: {
    async complete(system) {
      assert.match(system, /"lightning"/);
      assert.ok(agentComposition);
      return JSON.stringify({ composition: agentComposition, generatedImages: [] });
    },
    async image() { throw new Error("No generated media in this test"); },
    async speech() { throw new Error("No speech generation in this test"); },
  },
});
const inputs = join(config.DATA_DIR, "inputs");
await mkdir(inputs, { recursive: true });
const ffmpeg = (args: string[]) => runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", ...args]);
let browser: Browser | undefined;
try {
  const imagePath = join(inputs, "photo.png"), videoPath = join(inputs, "footage.mp4"), audioPath = join(inputs, "audio.mp3");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=160x90:rate=8", "-frames:v", "1", imagePath]);
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=160x90:rate=8:duration=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", videoPath]);
  await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=880:duration=3", "-c:a", "libmp3lame", audioPath]);
  const image = await media.uploadFile(imagePath), video = await media.uploadFile(videoPath), audio = await media.uploadFile(audioPath);
  const hyperframes = new Hyperframes(config);
  const executablePath = (await hyperframes.command(["browser", "path"])).trim();
  browser = await launch({
    executablePath, headless: true, env: childEnvironment(),
    args: ["--disable-gpu", "--allow-file-access-from-files"],
  });
  const outputs: string[] = [];
  const rasterErrors: number[] = [];
  const sameRaster = async (a: Buffer, b: Buffer, message: string) => {
    if (a.equals(b)) return;
    const first = join(inputs, "compare-first.png"), second = join(inputs, "compare-second.png"), raw = join(inputs, "compare.rgb");
    await writeFile(first, a); await writeFile(second, b);
    await ffmpeg(["-i", first, "-i", second, "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0,format=rgb24[out]", "-map", "[out]", "-f", "rawvideo", raw]);
    const pixels = await readFile(raw), length = 320 * 180 * 3;
    assert.equal(pixels.length, length * 2);
    let sum = 0, maximum = 0;
    for (let i = 0; i < length; i++) {
      const difference = Math.abs(pixels[i]! - pixels[length + i]!);
      sum += difference ** 2; maximum = Math.max(maximum, difference);
    }
    // Chrome can re-rasterize identical rounded SVG strokes with slightly different edge antialiasing.
    assert.ok(Math.sqrt(sum / length) < 0.5 && maximum <= 8, `${message}; RMSE=${Math.sqrt(sum / length)}, max=${maximum}`);
  };
  const submit = async (composition: Composition, throughAgent = false) => {
    agentComposition = composition;
    const response = await app.inject({
      method: "POST", url: throughAgent ? "/v1/agent/videos" : "/v1/renders",
      payload: throughAgent ? {
        prompt: "Explicit deterministic fixture: render the requested custom effects at their exact supplied times.",
        duration: composition.duration, width: composition.width, height: composition.height, fps: composition.fps,
        assetIds: [image.id, audio.id], enableCustomEffects: true, output: { format: "mp4", quality: "high" },
      } : { composition, output: { format: "mp4", quality: "high" } },
    });
    assert.equal(response.statusCode, 202, response.body);
    const id = z.object({ id: z.uuid() }).parse(response.json()).id;
    let job = store.getJob(id);
    const deadline = Date.now() + 240_000;
    while (job.status === "queued" || job.status === "running") {
      assert.ok(Date.now() < deadline, "Effects render timed out");
      await delay(250);
      job = store.getJob(id);
    }
    assert.equal(job.status, "succeeded", job.error ?? "Effects render failed");
    assert.ok(job.outputPath);
    return { id, output: job.outputPath, directory: join(store.root, "jobs", id, "composition") };
  };
  const presets = [...overlayPresets, ...motionPresets];
  for (let group = 0; group < 2; group++) {
    const composition = compositionSchema.parse({
      title: `Opt-in custom effects ${group + 1}`, width: 320, height: 180, fps: 8, duration: 16,
      background: "#18243b",
      clips: [{ id: "photo", type: "image", assetId: image.id, start: 0, duration: 16, x: 80, y: 45, width: 160, height: 90 }],
      audio: [{ id: "music", assetId: audio.id, start: 0.25, duration: 1, sourceStart: 1, volume: 0.5 }],
      effects: presets.slice(group * 20, group * 20 + 20).map((preset, i) => ({
        id: `effect-${i}`, preset, start: 0.5 + i * 0.75, duration: 0.5, seed: 42, intensity: 0.8,
        ...(overlayPresets.some((name) => name === preset) ? { count: 8 } : {}),
        ...(motionPresets.some((name) => name === preset) && !["zoom", "pan", "shake", "whip-pan", "track-region", "push-in", "pull-out"].includes(preset) ? { target: "photo" } : {}),
        ...(preset === "pan" ? { to: { x: 60, y: -15 } } : {}),
        ...(preset === "track-region" ? { region: { x: 80, y: 45, width: 160, height: 90 } } : {}),
      })),
    });
    const rendered = await submit(composition, group === 0);
    const output = join(config.DATA_DIR, `effects-${group + 1}.mp4`);
    await copyFile(rendered.output, output);
    outputs.push(output);
    const page: Page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport({ width: 320, height: 180, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(join(rendered.directory, "index.html")).href);
    await page.evaluate(async () => { await Promise.all(Array.from(document.images, (image) => image.decode())); });
    const snapshot = async (time: number): Promise<Buffer> => {
      await page.evaluate((time: number) => { window.__timelines.main!.seek(time, true); }, time);
      return Buffer.from(await page.screenshot());
    };
    const effectState = () => page.evaluate(() => Array.from(document.querySelectorAll("[id^='hf-fx:']"), (element) => {
      const style = getComputedStyle(element);
      return {
        attributes: Object.fromEntries(Array.from(element.attributes).filter((attribute) => attribute.name !== "style")
          .sort((a, b) => a.name.localeCompare(b.name)).map((attribute) => [attribute.name, attribute.value])),
        transform: style.transform, opacity: style.opacity, visibility: style.visibility,
      };
    }));
    const baseline = await snapshot(0);
    const references = join(inputs, `references-${group}`);
    await mkdir(references, { recursive: true });
    for (const [index, effect] of (composition.effects ?? []).entries()) {
      assert.ok((await snapshot(effect.start - 0.125)).equals(baseline), `${effect.preset} leaked outside its time window`);
      const time = effect.start + effect.duration * 0.25;
      const first = await snapshot(time);
      const firstState = await effectState();
      await writeFile(join(references, `${String(index).padStart(2, "0")}.png`), first);
      if (effect.preset !== "freeze-frame") assert.ok(!first.equals(baseline), `${effect.preset} produced no visible effect`);
      await snapshot(effect.start + effect.duration * 0.85);
      const rewound = await snapshot(time);
      assert.deepEqual(await effectState(), firstState, `${effect.preset}: DOM state changed after backwards seeking`);
      await sameRaster(rewound, first, `${effect.preset} changed after backwards seeking with suppressed callbacks`);
      assert.ok((await snapshot(effect.start + effect.duration + 0.125)).equals(baseline), `${effect.preset} did not reset`);
    }
    assert.deepEqual(errors, [], "Composition threw in the browser");
    await page.close();
    const expectedPath = join(inputs, `expected-${group}.rgb`), actualPath = join(inputs, `actual-${group}.rgb`), pixelBytes = 96 * 54 * 3;
    await ffmpeg(["-framerate", "8", "-i", join(references, "%02d.png"), "-vf", "format=rgb24,scale=96:54", "-pix_fmt", "rgb24", "-f", "rawvideo", expectedPath]);
    await ffmpeg(["-i", output, "-map", "0:v:0", "-vf", "format=rgb24,scale=96:54", "-pix_fmt", "rgb24", "-f", "rawvideo", actualPath]);
    const expected = await readFile(expectedPath), actual = await readFile(actualPath);
    for (const [index, effect] of (composition.effects ?? []).entries()) {
      const frameIndex = Math.round((effect.start + effect.duration * 0.25) * composition.fps);
      let sum = 0;
      for (let i = 0; i < pixelBytes; i++) sum += (expected[index * pixelBytes + i]! - actual[frameIndex * pixelBytes + i]!) ** 2;
      const error = Math.sqrt(sum / pixelBytes);
      rasterErrors.push(error);
      assert.ok(error < 12, `${effect.preset}: encoded frame differs from the independently sought browser frame (RMSE ${error})`);
    }
    const pcm = join(inputs, `gallery-${group}.pcm`);
    await ffmpeg(["-i", output, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", pcm]);
    const bytes = await readFile(pcm);
    const rms = (start: number, end: number) => {
      let sum = 0;
      for (let i = Math.floor(start * 48000); i < Math.floor(end * 48000); i++) sum += bytes.readFloatLE(i * 4) ** 2;
      return Math.sqrt(sum / ((end - start) * 48000));
    };
    assert.ok(rms(0.05, 0.2) < 0.003, "Effects moved audio before its requested start");
    assert.ok(rms(0.5, 1) > 0.02, "Effects lost supplied audio");
    assert.ok(rms(1.5, 1.8) < 0.003, "Effects extended the audio excerpt");
  }
  const freeze = compositionSchema.parse({
    width: 160, height: 90, fps: 8, duration: 3,
    clips: [{ id: "footage", type: "video", assetId: video.id, start: 0, duration: 3, sourceStart: 0.5, playbackRate: 1.5 }],
    effects: [{ id: "hold", preset: "freeze-frame", target: "footage", start: 1, duration: 1 }],
  });
  const frozen = await submit(freeze);
  const path = join(config.DATA_DIR, "freeze-frame.mp4");
  await copyFile(frozen.output, path);
  outputs.push(path);
  const pixels = join(inputs, "freeze.rgb"), frameBytes = 160 * 90 * 3;
  await ffmpeg(["-i", path, "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", pixels]);
  const frames = await readFile(pixels);
  const frame = (i: number) => frames.subarray(i * frameBytes, (i + 1) * frameBytes);
  const error = (a: Buffer, b: Buffer) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;
  const expectedFreeze = join(inputs, "expected-freeze.rgb");
  await ffmpeg(["-ss", "2", "-i", video.path, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", expectedFreeze]);
  assert.ok(error(frame(8), await readFile(expectedFreeze)) < 4, "freeze-frame ignored the source trim or playback rate");
  for (let i = 9; i < 16; i++) assert.ok(error(frame(8), frame(i)) < 1.2, `Frozen source changed at frame ${i}`);
  assert.ok(error(frame(8), frame(18)) > 3, "Video did not resume after freeze-frame");
  const graded = await submit(compositionSchema.parse({
    width: 320, height: 180, fps: 8, duration: 2,
    clips: [{ id: "photo", type: "image", assetId: image.id, start: 0, duration: 2, treatment: { adjust: { saturation: -1 } } }],
    effects: [
      { id: "push", preset: "zoom", target: "photo", start: 0.5, duration: 1, to: { scale: 1.2 } },
      { id: "bolt", preset: "lightning", start: 1.25, duration: 0.5 },
    ],
  }));
  const gradedOutput = join(config.DATA_DIR, "treatments-and-effects.mp4"), gradedPixels = join(inputs, "graded.rgb");
  await copyFile(graded.output, gradedOutput); outputs.push(gradedOutput);
  await ffmpeg(["-i", gradedOutput, "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", gradedPixels]);
  const gradedFrames = await readFile(gradedPixels), gradedBytes = 320 * 180 * 3;
  const chroma = (index: number) => {
    let total = 0, colored = 0;
    for (let i = index * gradedBytes; i < (index + 1) * gradedBytes; i += 3) {
      const difference = Math.max(gradedFrames[i]!, gradedFrames[i + 1]!, gradedFrames[i + 2]!) - Math.min(gradedFrames[i]!, gradedFrames[i + 1]!, gradedFrames[i + 2]!);
      total += difference;
      if (difference > 15) colored++;
    }
    return { mean: total / (320 * 180), colored };
  };
  assert.ok(chroma(6).mean < 8, "Custom zoom interfered with native HyperFrames image grading");
  assert.ok(chroma(11).colored > 20, "Native image grading incorrectly removed the separate lightning overlay's color");
  const office = await submit(compositionSchema.parse({
    width: 1280, height: 720, fps: 8, duration: 2, clips: [],
    scene: { template: "office-v1", actions: [{ type: "work", actor: "maya", start: 0, duration: 2 }] },
    effects: [
      { id: "bolt", preset: "lightning", start: 1, duration: 0.5 },
      { id: "impact", preset: "shake", start: 1, duration: 0.25 },
    ],
  }));
  const officeOutput = join(config.DATA_DIR, "office-effects.mp4");
  await copyFile(office.output, officeOutput); outputs.push(officeOutput);
  await writeFile(join(config.DATA_DIR, "results.json"), JSON.stringify({
    presets: 40, outputs, deterministicSeeks: true, maxRasterRmse: Math.max(...rasterErrors),
    freezeVerified: true, nativeTreatmentsVerified: true, officeRendered: true,
  }, null, 2));
  console.log(`Rendered all 40 presets; timing, backwards seeks, audio and actual video freezing passed.\n${outputs.join("\n")}`);
} finally {
  await browser?.close();
  await app.close();
}
