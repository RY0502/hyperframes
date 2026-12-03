import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { createTimingAssets } from "../examples/asset-timing.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { requirementsSchema, type Requirements } from "../src/requirements-schema.js";
import { compositionSchema } from "../src/schema.js";
import { runCommand } from "../src/process.js";

const config = loadConfig({ DATA_DIR: "./data/production-test", HOST: "127.0.0.1" });
const { app, store, media, verifier } = await createApp({
  config, logger: false,
  provider: {
    async complete(_system, input) {
      const { requirements } = z.object({ requirements: requirementsSchema }).parse(JSON.parse(input));
      return JSON.stringify({
        composition: { ...requirements, version: undefined, kind: undefined, images: undefined, checks: undefined,
          clips: requirements.kind === "slideshow" ? requirements.images.map((image, index) => ({ ...image, id: `image-${index}`, type: "image" })) : [],
          audio: requirements.audio.map((audio, index) => ({ ...audio, id: `audio-${index}` })),
        },
        generatedImages: [],
      });
    },
    async image() { throw new Error("No AI media in this credential-free test"); },
    async speech() { throw new Error("No speech generation in this test"); },
  },
});
try {
  const inputs = join(config.DATA_DIR, "inputs");
  await mkdir(inputs, { recursive: true });
  const paths = await createTimingAssets(inputs, config);
  const mountain = await media.uploadFile(paths.mountains), ocean = await media.uploadFile(paths.ocean), music = await media.uploadFile(paths.soundtrack);
  const submit = async (requirements: Requirements) => {
    const response = await app.inject({
      method: "POST", url: "/v1/agent/videos", payload: {
        prompt: "Credential-free production render regression; use this explicit confirmed contract",
        width: requirements.width, height: requirements.height, fps: requirements.fps, duration: requirements.duration,
        requirements, assetIds: [mountain.id, ocean.id, music.id], output: { format: "mp4", quality: "high" },
      },
    });
    assert.equal(response.statusCode, 202, response.body);
    const id = z.object({ id: z.uuid() }).parse(response.json()).id;
    let job = store.getJob(id);
    const deadline = Date.now() + 180_000;
    while (job.status === "running" || job.status === "queued") {
      assert.ok(Date.now() < deadline, "Production regression timed out");
      await delay(250); job = store.getJob(id);
    }
    assert.equal(job.status, "succeeded", job.error ?? "Render failed");
    assert.ok(job.outputPath);
    const report = await app.inject({ url: `/v1/jobs/${id}/verification` });
    assert.equal(report.statusCode, 200); assert.equal(report.json().passed, true);
    return { id, output: job.outputPath, composition: compositionSchema.parse(store.getPlan(id)) };
  };
  const slideshow = requirementsSchema.parse({
    version: 1, kind: "slideshow", width: 640, height: 360, duration: 2, fps: 12,
    images: [{ assetId: mountain.id, start: 0, duration: 1 }, { assetId: ocean.id, start: 1, duration: 1 }],
    audio: [{ assetId: music.id, start: 0.25, duration: 1, sourceStart: 6.25, volume: 0.65, fadeIn: 0.05, fadeOut: 0.05 }],
  });
  const rendered = await submit(slideshow);
  const negative = async (name: string, filter: string, video = false, reference = rendered, contract = slideshow) => {
    const directory = join(config.DATA_DIR, "negative", reference.id, name);
    await mkdir(directory, { recursive: true });
    const path = join(directory, "altered.mp4");
    await runCommand(config.FFMPEG_PATH, [
      "-v", "error", "-nostdin", "-y", "-i", reference.output,
      ...(video ? ["-vf", filter, "-c:a", "copy"] : ["-af", filter, "-ac", "2", "-c:v", "copy"]), path,
    ]);
    await assert.rejects(() => verifier.verify(path, reference.composition, contract, directory, new AbortController().signal));
    const report = JSON.parse(await readFile(join(directory, "verification.json"), "utf8")) as { passed: boolean };
    assert.equal(report.passed, false);
  };
  await negative("wrong-image", "negate", true);
  await negative("wrong-gain", "volume=0.2");
  await negative("delayed-audio", "adelay=100|100,atrim=duration=2");
  await negative("wrong-source", "areverse");
  await negative("sound-in-silent-gap", "aeval=val(0)+0.1");
  const office = requirementsSchema.parse({
    version: 1, kind: "office", width: 1280, height: 720, duration: 8, fps: 12,
    audio: [{ assetId: music.id, start: 5, duration: 1, sourceStart: 6.25, volume: 0.3 }],
    scene: { template: "office-v1", actions: [
      { type: "work", actor: "maya", start: 0, duration: 1 },
      { type: "work", actor: "ben", start: 0, duration: 8 },
      { type: "work", actor: "dev", start: 0, duration: 8 },
      { type: "work", actor: "sam", start: 0, duration: 4 },
      { type: "move", actor: "maya", start: 1, duration: 2, to: "B", seat: 0 },
      { type: "work", actor: "maya", start: 3, duration: 2 },
      { type: "phone", actor: "maya", start: 5, duration: 2, audioClipId: "audio-0", text: "Phone gesture fixture; no speech recognition" },
      { type: "stand", actor: "sam", start: 4, duration: 0.5 },
      { type: "look", actor: "sam", start: 4.75, duration: 0.75, target: "behind" },
      { type: "surprise", actor: "sam", start: 5.75, duration: 1 },
    ] },
    checks: [
      { time: 0.5, locations: { maya: "A", ben: "A", dev: "A", sam: "A" } },
      { time: 3.5, locations: { maya: "B", ben: "A", dev: "A", sam: "A" } },
      { time: 5.5, locations: { maya: "B", ben: "A", dev: "A", sam: "A" }, standing: ["sam"] },
      { time: 7.5, locations: { maya: "B", ben: "A", dev: "A", sam: "A" }, standing: ["sam"], surprised: ["sam"] },
    ],
  });
  const scene = await submit(office);
  await negative("wrong-office-positions", "hflip", true, scene, office);
  await negative("missing-surprised-mouth", "drawbox=x=543:y=374:w=14:h=19:color=0xedbc9a:t=fill", true, scene, office);
  console.log(`Production contracts passed real slideshow/audio and office/action renders; seven altered videos were rejected.\n${rendered.output}\n${scene.output}`);
} finally { await app.close(); }
