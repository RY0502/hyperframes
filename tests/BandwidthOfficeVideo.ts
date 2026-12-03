import assert from "node:assert/strict";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, type Browser } from "puppeteer-core";
import { z } from "zod";
import { createApp } from "../src/app.js";
import { CompositionBuilder } from "../src/composition.js";
import { loadConfig } from "../src/config.js";
import { errorMessage } from "../src/errors.js";
import { FrameworkProvider } from "../src/framework-provider.js";
import { Hyperframes } from "../src/hyperframes.js";
import { readJson, writeAtomicJson } from "../src/filesystem.js";
import { probeMedia } from "../src/media.js";
import { childEnvironment } from "../src/platform.js";
import { runCommand } from "../src/process.js";
import { agentRequestSchema, nativeRequestSchema, type Composition } from "../src/schema.js";
import { correlation, measureAudioLag, pcmFloats } from "../src/verification-math.js";
import { originalSoundtrack } from "./OfficeComedyVideo.js";
import { bandwidthOfficeHtml, bandwidthDuration, bossLine, thoughtLine } from "../examples/bandwidth-office.js";

const config = loadConfig({
  ...process.env, DATA_DIR: "./data/bandwidth-office", HOST: "127.0.0.1", API_KEY: "",
  ENABLE_NATIVE_HTML: "true", RENDER_WORKERS: "1", AI_TEXT_PROVIDER: "nvidia", AI_MAX_TOKENS: "16384",
});
const root = config.DATA_DIR, inputs = join(root, "production-media");
await mkdir(inputs, { recursive: true });
const framework = new FrameworkProvider(config);
const hf = new Hyperframes(config);
const { app, store, media, agent } = await createApp({ config, provider: framework, logger: false, startJobs: false });
const ffmpeg = (args: string[]) => runCommand(config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", ...args]);
const stateSchema = z.object({
  agentRunId: z.uuid(), assets: z.record(z.string(), z.uuid()).default({}),
  renderJobId: z.uuid().optional(), renderHash: z.string().optional(),
  agentRequestHash: z.string().optional(),
  musicSeed: z.number().int().min(0).max(0xffffffff).optional(),
});
const statePath = join(root, "run.json");
const state = existsSync(statePath) ? stateSchema.parse(readJson(statePath)) : stateSchema.parse({ agentRunId: randomUUID() });
const save = () => writeAtomicJson(statePath, state);
if (process.argv.includes("--new-music")) state.musicSeed = randomInt(0x100000000);
state.musicSeed ??= randomInt(0x100000000);
save();
const reviewVideo = async (output: string, directory: string, composition: Composition) => {
  const review = join(root, "review");
  await mkdir(review, { recursive: true });
  const temporary = await mkdtemp(join(review, "decode-"));
  const report: Record<string, unknown> = {
    passed: false, limitations: ["Raster/mix checks are not general semantic understanding, transcription or lip sync."],
  };
  let browser: Browser | undefined;
  try {
    const timestamps = z.object({ frames: z.array(z.object({ best_effort_timestamp_time: z.string() })) }).parse(JSON.parse(
      await runCommand(config.FFPROBE_PATH, [
        "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", output,
      ]),
    ));
    assert.equal(timestamps.frames.length, bandwidthDuration * 24);
    for (const [index, frame] of timestamps.frames.entries()) {
      assert.ok(Math.abs(Number(frame.best_effort_timestamp_time) - index / 24) < 0.00002, `Wrong timestamp at frame ${index}`);
    }
    report.frameCount = timestamps.frames.length;
    report.actualTimestampsMatched = true;
    const decodedVideo = join(temporary, "video.rgb"), decodedAudio = join(temporary, "audio.pcm");
    const assetIds = [...new Set(composition.audio.map((clip) => clip.assetId))];
    await Promise.all([
      ffmpeg(["-i", output, "-map", "0:v:0", "-vf", "format=rgb24,scale=96:54", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", decodedVideo]),
      ffmpeg(["-i", output, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", decodedAudio]),
      ...assetIds.map((id) => ffmpeg(["-i", store.getAsset(id).path, "-ac", "1", "-ar", "48000", "-f", "f32le", join(temporary, `${id}.pcm`)])),
    ]);
    const sources = new Map(await Promise.all(assetIds.map(async (id) => [id, pcmFloats(await readFile(join(temporary, `${id}.pcm`)))] as const)));
    const rate = 48000, expected = new Float32Array(bandwidthDuration * rate);
    for (const clip of composition.audio) {
      assert.equal(clip.playbackRate, 1);
      const source = sources.get(clip.assetId)!;
      const count = Math.round(clip.duration * rate), sourceStart = Math.round(clip.sourceStart * rate), start = Math.round(clip.start * rate);
      assert.ok(sourceStart + count <= source.length);
      for (let i = 0; i < count; i++) {
        const fade = Math.max(0, Math.min(1, clip.fadeIn ? i / rate / clip.fadeIn : 1, clip.fadeOut ? (clip.duration - i / rate) / clip.fadeOut : 1));
        expected[start + i] = expected[start + i]! + source[sourceStart + i]! * clip.volume * fade;
      }
    }
    const actual = pcmFloats(await readFile(decodedAudio)), audioChecks = [];
    assert.ok(actual.length >= expected.length);
    for (let start = 0; start < expected.length; start += rate / 4) {
      const count = Math.min(rate / 4, expected.length - start);
      let energy = 0, error = 0, actualEnergy = 0;
      for (let i = 0; i < count; i++) {
        energy += expected[start + i]! ** 2;
        actualEnergy += actual[start + i]! ** 2;
        error += (actual[start + i]! - expected[start + i]!) ** 2;
      }
      const rmsError = Math.sqrt(error / count);
      assert.ok(rmsError < 0.015, `Audio mix differs at ${start / rate}s`);
      if (energy / count < 1e-8) {
        assert.ok(Math.sqrt(actualEnergy / count) < 0.003);
        continue;
      }
      const measured = correlation(actual, expected, start, start, count);
      assert.ok(measured.correlation > 0.95, `Wrong or missing sound at ${start / rate}s: ${measured.correlation}`);
      assert.ok(Math.abs(measured.gain - 1) < 0.06, `Wrong audio gain at ${start / rate}s`);
      const pad = Math.round(0.025 * rate);
      const lag = measureAudioLag(actual, expected, start + pad, start + pad, count - 2 * pad, rate);
      assert.ok(Math.abs(lag) / rate <= 0.002, `Audio shifted at ${start / rate}s: ${lag / rate}`);
      audioChecks.push({ time: start / rate, ...measured, rmsError, timelineLagSeconds: -lag / rate });
    }
    const laughter = composition.audio.filter((clip) => clip.assetId === state.assets["laugh-once-v2"]);
    assert.equal(laughter.length, 1, "Laughter must play once, not be looped or repeated");
    assert.ok(laughter[0]!.duration <= 1 && laughter[0]!.start + laughter[0]!.duration <= 27);
    report.audio = { matchesOriginalMix: true, windows: audioChecks, laughter: {
      occurrences: 1, start: laughter[0]!.start, duration: laughter[0]!.duration,
      end: laughter[0]!.start + laughter[0]!.duration, onlyMusicAfterLaugh: true,
    } };
    const executablePath = (await hf.command(["browser", "path"])).trim();
    browser = await launch({ executablePath, headless: true, env: childEnvironment(), args: ["--disable-gpu", "--allow-file-access-from-files"] });
    const page = await browser.newPage(), errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(join(directory, "index.html")).href);
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.images, (image) => image.decode()));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const faceArtwork = await page.evaluate(() => ({
      paths: Array.from(document.querySelectorAll("#dev-face-details path"), (path) => path.id).sort(),
      outerPaths: Array.from(document.querySelectorAll("#dev-head > path"), (path) => path.id).sort(),
      clipping: document.querySelector("#dev-face-details")!.getAttribute("clip-path"),
    }));
    assert.deepEqual(faceArtwork.paths, ["dev-awkward", "dev-brows", "dev-nose", "dev-smile"]);
    assert.deepEqual(faceArtwork.outerPaths, ["dev-hair", "sweat"], "Unexpected detached facial strokes");
    assert.equal(faceArtwork.clipping, "url(#dev-face-crop)");
    const frames = [0, 24, 132, 216, 252, 300, 336, 384, 408, 432, 441, 442, 456, 480, 506, 511, 516, 527, 553, 578, 580, 600, 612, 624, 672, 707, 708, 744, 792, 804];
    const checks = [];
    for (const [index, frame] of frames.entries()) {
      const time = frame / 24;
      const text = await page.evaluate((time) => {
        window.__timelines.main!.seek(time, true);
        for (const clip of Array.from(document.querySelectorAll<HTMLElement>(".clip[data-start]"))) {
          clip.style.visibility = time >= Number(clip.dataset.start) && time < Number(clip.dataset.start) + Number(clip.dataset.duration) ? "visible" : "hidden";
        }
        return Array.from(document.querySelectorAll<HTMLElement>(".dialogue span"))
          .filter((span) => getComputedStyle(span).visibility === "visible" && Number(getComputedStyle(span).opacity) > 0)
          .map((span) => span.textContent);
      }, time);
      const expectedText = time >= 18.4 && time < 21.4 ? [bossLine] : time >= 24.2 && time < 29.5 ? [thoughtLine] : [];
      assert.deepEqual(text, expectedText, `Unexpected visible text at ${time}s`);
      assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll("svg path,svg ellipse,svg circle,svg rect"))
        .filter((element): element is SVGGraphicsElement => element instanceof SVGGraphicsElement)
        .filter((element) => {
          const bounds = element.getBBox(), matrix = element.getCTM();
          return ![bounds.x, bounds.y, bounds.width, bounds.height, ...(matrix ? [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f] : [])].every(Number.isFinite);
        }).map((element) => element.id || element.tagName)), [], `Invalid SVG geometry at ${time}s`);
      await page.screenshot({ path: join(review, `reference-${String(index).padStart(2, "0")}.png`) });
      checks.push({ frame, time, visibleText: text });
    }
    await page.evaluate(() => { window.__timelines.main!.seek(10.5, true); });
    const sipping = await page.evaluate(() => {
      const cup = document.querySelector('#coffee > ellipse[cy="-18"]')!.getBoundingClientRect();
      const mouth = document.querySelector("#dev-smile")!.getBoundingClientRect();
      return Math.hypot(cup.x + cup.width / 2 - mouth.x - mouth.width / 2, cup.y + cup.height / 2 - mouth.y - mouth.height / 2);
    });
    assert.ok(sipping < 100, `Coffee missed the mouth: ${sipping}px`);
    await page.evaluate(() => { window.__timelines.main!.seek(14, true); });
    const bossPose = await page.evaluate(() => {
      const head = document.querySelector("#boss-head")!.getBoundingClientRect();
      const neck = document.querySelector("#boss > rect")!.getBoundingClientRect();
      return neck.y + neck.height / 2 - head.y - head.height / 2;
    });
    assert.ok(bossPose > 75, `Boss head shifted below the neck: ${bossPose}px`);
    const phones = [];
    for (const [time, phoneId, handId] of [[19, "#boss-phone", "#boss-hand"], [17.8, "#dev-receiver", "#dev-left-hand"]] as const) {
      await page.evaluate((time) => { window.__timelines.main!.seek(time, true); }, time);
      const distance = await page.evaluate((phoneId, handId) => {
        const phone = document.querySelector(phoneId)!.getBoundingClientRect();
        const hand = document.querySelector(handId)!.getBoundingClientRect();
        return Math.hypot(phone.x + phone.width / 2 - hand.x - hand.width / 2, phone.y + phone.height / 2 - hand.y - hand.height / 2);
      }, phoneId, handId);
      assert.ok(distance < 35, `Phone missed its hand at ${time}s: ${distance}px`);
      phones.push({ time, phoneId, phoneToHandPixels: distance });
    }
    assert.equal(await page.evaluate(() => document.querySelectorAll("svg text").length), 0);
    assert.deepEqual(errors, [], "Native composition threw in Chrome");
    const referencesPath = join(temporary, "references.rgb");
    await ffmpeg(["-framerate", "24", "-i", join(review, "reference-%02d.png"), "-frames:v", String(frames.length), "-vf", "format=rgb24,scale=96:54", "-pix_fmt", "rgb24", "-f", "rawvideo", referencesPath]);
    const references = await readFile(referencesPath), pixels = await readFile(decodedVideo), bytes = 96 * 54 * 3;
    assert.equal(pixels.length, bandwidthDuration * 24 * bytes);
    assert.equal(references.length, frames.length * bytes);
    const raster = checks.map((check, index) => {
      let error = 0;
      for (let i = 0; i < bytes; i++) error += (pixels[check.frame * bytes + i]! - references[index * bytes + i]!) ** 2;
      const rmse = Math.sqrt(error / bytes);
      assert.ok(rmse < 12, `Encoded frame differs from the seekable scene at ${check.time}s: RMSE=${rmse}`);
      return { ...check, rmse };
    });
    await ffmpeg(["-i", output, "-vf", "select='eq(n,24)+eq(n,132)+eq(n,252)+eq(n,336)+eq(n,456)+eq(n,516)+eq(n,612)+eq(n,744)',scale=640:360,tile=4x2", "-frames:v", "1", join(root, "contact-sheet.png")]);
    report.visual = { decodedSamples: raster, faceArtwork, finiteSvgGeometry: true, cupToMouthPixels: sipping, headAboveNeckPixels: bossPose, phones, onlyDialogueText: true };
    report.outputSha256 = createHash("sha256").update(await readFile(output)).digest("hex");
    report.passed = true;
    return report;
  } catch (error) {
    report.error = errorMessage(error);
    throw error;
  } finally {
    writeAtomicJson(join(root, "verification.json"), report);
    await browser?.close();
    await rm(temporary, { recursive: true, force: true });
  }
};
let activeJob: string | undefined;
try {
  const storyPath = join(root, "framework-story-raw.json");
  if (!existsSync(storyPath)) await writeFile(storyPath, await framework.complete(
    "Return only JSON with bossLine, thoughtLine and shots (five brief descriptions). No new dialogue.",
    `Cinematic comic corporate office: happy developer gaming on laptop and drinking coffee; woman boss watches from her area and calls his desk saying "${bossLine}". Developer is shocked, thinking "${thoughtLine}". Only those two dialogue captions; original funny music and laughter.`,
  ));
  const story = z.object({ bossLine: z.literal(bossLine), thoughtLine: z.literal(thoughtLine), shots: z.array(z.string()) }).parse(readJson(storyPath));
  writeAtomicJson(join(root, "story.json"), story);
  const localVoice = async (name: string, text: string, voice: string, rate: number) => {
    const wav = join(inputs, `${name}.wav`);
    if (!existsSync(wav)) {
      if (process.platform !== "darwin") throw new Error("This live example uses macOS voices after the configured Groq key returned 401; supply its cached WAV files on Windows.");
      const aiff = join(inputs, `${name}.aiff`);
      try {
        await runCommand("/usr/bin/say", ["-v", voice, "-r", String(rate), "-o", aiff, text]);
        await ffmpeg(["-i", aiff, "-af", "loudnorm=I=-17:TP=-2:LRA=7", "-ar", "48000", "-ac", "2", wav]);
      } finally {
        await rm(aiff, { force: true });
      }
    }
    return wav;
  };
  const upload = async (name: string, path: string) => {
    if (!state.assets[name]) { state.assets[name] = (await media.uploadFile(path)).id; save(); }
    return store.getAsset(state.assets[name]!);
  };
  const bossPath = existsSync(join(root, "boss-framework.wav")) ? join(root, "boss-framework.wav")
    : await localVoice("boss", bossLine, "Samantha", 166);
  const thoughtPath = await localVoice("thought", thoughtLine, "Daniel", 172);
  const musicName = `music-v2-${state.musicSeed}`;
  const musicPath = join(inputs, `${musicName}.wav`);
  if (!existsSync(musicPath)) await writeFile(musicPath, originalSoundtrack(bandwidthDuration, state.musicSeed));
  const laughPath = join(inputs, "laugh-once.wav");
  if (!existsSync(laughPath)) {
    const voice = await localVoice("laugh-once-voice", "Ha ha!", "Daniel", 230);
    await ffmpeg([
      "-i", voice, "-af", "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-45dB,apad,atrim=duration=0.9,afade=t=in:d=0.02,afade=t=out:st=0.75:d=0.15",
      "-ar", "48000", "-ac", "2", laughPath,
    ]);
  }
  const cuePath = join(inputs, "cues.wav");
  if (!existsSync(cuePath)) {
    await ffmpeg([
      "-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,1.3)\\,(sin(2*PI*820*t)+.4*sin(2*PI*1230*t))*pow(max(0\\,sin(2*PI*3*t))\\,6)*.19\\,.23*sin(2*PI*(360*(t-1.3)-155*pow(t-1.3\\,2)))*pow(sin(PI*(t-1.3)/.8)\\,2)):s=48000:d=2.1",
      "-ac", "2", cuePath,
    ]);
  }
  const burstPath = join(inputs, "burst.png");
  if (!existsSync(burstPath)) await hf.imageBurst(burstPath);
  const boss = await upload("boss", bossPath), thought = await upload("thought", thoughtPath);
  const music = await upload(musicName, musicPath), laugh = await upload("laugh-once-v2", laughPath);
  const cues = await upload("cues", cuePath), burst = await upload("burst", burstPath);
  assert.ok(boss.duration && boss.duration < 2.8, "Boss dialogue must fit the phone shot");
  assert.ok(thought.duration && thought.duration < 4, "Thought dialogue must fit the reaction shot");
  assert.ok(laugh.duration && Math.abs(laugh.duration - 0.9) < 0.002, "One laugh burst must last 0.9 seconds");
  const audio = [
    { id: "music-intro", assetId: music.id, start: 0, duration: 16, sourceStart: 0, volume: 0.19, fadeIn: 0.5, fadeOut: 0.15 },
    { id: "music-ring", assetId: music.id, start: 16, duration: 2.4, sourceStart: 16, volume: 0.10 },
    { id: "music-dialogue", assetId: music.id, start: 18.4, duration: 11.1, sourceStart: 18.4, volume: 0.045 },
    { id: "music-ending", assetId: music.id, start: 29.5, duration: 4.5, sourceStart: 29.5, volume: 0.17, fadeIn: 0.25, fadeOut: 0.8 },
    { id: "ring", assetId: cues.id, start: 16, duration: 1.3, sourceStart: 0, volume: 0.60 },
    { id: "boss-voice", assetId: boss.id, start: 18.5, duration: boss.duration, sourceStart: 0, volume: 0.94 },
    { id: "shock-sound", assetId: cues.id, start: 21.3, duration: 0.8, sourceStart: 1.3, volume: 0.5 },
    { id: "thought-voice", assetId: thought.id, start: 24.4, duration: thought.duration, sourceStart: 0, volume: 0.94 },
    { id: "laugh", assetId: laugh.id, start: 25.8, duration: laugh.duration, sourceStart: 0, volume: 0.38, fadeIn: 0.02, fadeOut: 0.10 },
  ];
  const blueprint = {
    composition: { title: "Bandwidth", width: 1280, height: 720, fps: 24, duration: bandwidthDuration,
      clips: [
        { id: "boss-caption", type: "text", text: bossLine, start: 18.4, duration: 3 },
        { id: "thought-caption", type: "text", text: thoughtLine, start: 24.2, duration: 5.3 },
      ], audio },
    generatedImages: [],
  };
  const blueprintIssues = (plan: Composition) => {
    const issues: string[] = [];
    if (plan.clips.length !== 2) issues.push("Use exactly the two approved dialogue clips");
    for (const [index, expected] of blueprint.composition.clips.entries()) {
      const actual = plan.clips[index];
      if (!actual || actual.type !== "text") { issues.push(`Missing text clip ${expected.id}`); continue; }
      for (const key of ["id", "text", "start", "duration"] as const) {
        if (actual[key] !== expected[key]) issues.push(`${expected.id}.${key} MUST be ${JSON.stringify(expected[key])}, not ${JSON.stringify(actual[key])}`);
      }
    }
    if (plan.audio.length !== audio.length) issues.push(`Use exactly ${audio.length} approved audio clips`);
    for (const expected of audio) {
      const actual = plan.audio.find((clip) => clip.id === expected.id);
      if (!actual) { issues.push(`Missing audio clip ${expected.id}`); continue; }
      for (const [key, value] of Object.entries(expected)) {
        if (actual[key as keyof typeof actual] !== value) issues.push(`${expected.id}.${key} MUST be ${JSON.stringify(value)}, not ${JSON.stringify(actual[key as keyof typeof actual])}`);
      }
      if (actual.playbackRate !== 1) issues.push(`${expected.id}.playbackRate MUST be 1`);
    }
    if (plan.scene || plan.effects?.length) issues.push("Do not add scene or custom effects; native authoring supplies the visuals");
    return issues;
  };
  const request = agentRequestSchema.parse({
    prompt: `Create the corporate-office gaming/coffee comedy in this approved native storyboard:
${JSON.stringify(story)}
The trusted native harness supplies consistent characters, gaming, coffee sipping, the boss's separate glass office,
desk telephone, cinematic camera shots, surprise reaction and native HyperFrames effects.
ONLY the two provided dialogue captions are permitted. No title cards, labels, banners or extra text.
Copy this fully resolved blueprint EXACTLY, including all uploaded asset UUIDs, times, gains and fades:
${JSON.stringify(blueprint)}
Do not omit music-ending.sourceStart: it MUST be 29.5, not the schema default 0.
The four music sourceStart values MUST be 0, 16, 18.4 and 29.5 respectively; never restart the music.
The trusted harness validates every supplied field before rendering; repair any reported blueprint mismatch.
Return only the blueprint JSON. Do not add narration, images, scene or custom effects: the native authoring harness
already implements the visuals. Every supplied sound is an original/local asset.`,
    width: 1280, height: 720, duration: bandwidthDuration, fps: 24,
    assetIds: [boss.id, thought.id, music.id, laugh.id, cues.id],
    output: { format: "mp4", quality: "high" },
  });
  const requestPath = join(root, "request.json");
  const requestHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  if (!state.agentRequestHash && existsSync(requestPath)) state.agentRequestHash = requestHash(agentRequestSchema.parse(readJson(requestPath)));
  if (state.agentRequestHash && state.agentRequestHash !== requestHash(request)) {
    const previousRun = join(root, "jobs", state.agentRunId);
    await mkdir(previousRun, { recursive: true });
    if (existsSync(requestPath)) await copyFile(requestPath, join(previousRun, "request.json"));
    state.agentRunId = randomUUID();
  }
  state.agentRequestHash = requestHash(request);
  save();
  writeAtomicJson(requestPath, request);
  const plan = await agent.create(request, new AbortController().signal, (phase) => console.log(`Agent: ${phase}`), state.agentRunId, blueprintIssues);
  assert.deepEqual(blueprintIssues(plan), []);
  writeAtomicJson(join(root, "storyboard.json"), plan);
  writeAtomicJson(join(root, "provenance.json"), {
    text: "Actual framework NVIDIA helper plus filesystem LangGraph planning",
    bossSpeech: bossPath.endsWith("boss-framework.wav") ? "framework-groq" : "macOS Samantha; configured Groq API returned 401",
    thoughtSpeech: "macOS Daniel",
    laughter: "One 0.9-second local laugh burst at 25.8s; no chorus, repetition or looping",
    music: { source: "Original seeded comic jazz arrangement", seed: state.musicSeed },
    visuals: "Original trusted SVG/GSAP authoring harness, not generated live-action footage",
    lipSync: "Not implemented",
  });
  const assetNames = new Map([[music.id, "music.wav"], [boss.id, "boss.wav"], [thought.id, "thought.wav"], [laugh.id, "laugh.wav"], [cues.id, "cues.wav"]]);
  const audioHtml = plan.audio.map((clip) =>
    `<audio id="${clip.id}" class="clip" data-start="${clip.start}" data-duration="${clip.duration}" data-track-index="${230 + [...assetNames.keys()].indexOf(clip.assetId)}" src="assets/${assetNames.get(clip.assetId)}" data-media-start="${clip.sourceStart}" data-volume="${clip.volume}" data-fade-in="${clip.fadeIn}" data-fade-out="${clip.fadeOut}"></audio>`,
  ).join("\n");
  const authoring = join(root, "authoring");
  await mkdir(authoring, { recursive: true });
  await writeFile(join(authoring, "index.html"), bandwidthOfficeHtml(audioHtml, boss.duration));
  await hf.command([
    "media-treatment", "--file", "index.html", "--selector", "#comic-impact",
    "--grading", JSON.stringify({ effects: { halftone: 0.45, halftoneSize: 0.25, bloom: 0.13 } }), "--apply", "--json",
  ], { cwd: authoring });
  const native = nativeRequestSchema.parse({
    files: { "index.html": await readFile(join(authoring, "index.html"), "utf8") },
    assets: [...assetNames].map(([assetId, name]) => ({ assetId, name })).concat([{ assetId: burst.id, name: "burst.png" }]),
    output: { format: "mp4", quality: "high" },
  });
  writeAtomicJson(join(root, "native-request.json"), native);
  const hash = createHash("sha256").update(JSON.stringify(native)).digest("hex");
  if (!state.renderJobId || state.renderHash !== hash) {
    state.renderJobId = store.createJob({ kind: "native", request: native }).id;
    state.renderHash = hash; save();
  }
  const jobId = state.renderJobId;
  const jobDir = join(root, "jobs", jobId), directory = join(jobDir, "composition"), artifacts = join(jobDir, "artifacts");
  const output = join(artifacts, "video.mp4");
  const previous = store.getJob(jobId);
  if (previous.status !== "succeeded" || !existsSync(output)) {
    activeJob = jobId;
    store.updateJob(jobId, "running", "building-composition");
    const builder = new CompositionBuilder(store, hf);
    await builder.native(native, directory);
    await mkdir(artifacts, { recursive: true });
    console.log("Render: linting native composition");
    await hf.command(["lint", "--json"], { cwd: directory, logPath: join(jobDir, "render.log") });
    store.updateJob(jobId, "running", "rendering");
    console.log("Render: actual HyperFrames, cinematic safe capture profile");
    await hf.command([
      "render", directory, "--output", output, "--format", "mp4", "--quality", "high", "--fps", "24", "--workers", "1",
      "--strict", "--no-best-effort", "--no-browser-gpu", "--quiet", "--refuse-outside-files",
      "--low-memory-mode", "--experimental-fast-capture=false",
    ], { cwd: directory, logPath: join(jobDir, "render.log") });
    store.updateJob(jobId, "running", "verifying-output");
  }
  const metadata = await probeMedia(output, config);
  assert.equal(metadata.streams.find((stream) => stream.codec_type === "video")?.width, 1280);
  assert.equal(metadata.streams.find((stream) => stream.codec_type === "video")?.height, 720);
  assert.ok(metadata.streams.some((stream) => stream.codec_type === "audio"));
  assert.ok(Math.abs(Number(metadata.format.duration) - bandwidthDuration) < 0.05);
  activeJob = jobId;
  store.updateJob(jobId, "running", "verifying-output");
  const verification = await reviewVideo(output, directory, plan);
  writeAtomicJson(join(jobDir, "verification.json"), verification);
  await copyFile(output, join(root, "bandwidth.mp4"));
  writeAtomicJson(join(root, "results.json"), {
    jobId, output: join(root, "bandwidth.mp4"), duration: bandwidthDuration, width: 1280, height: 720, fps: 24,
    bossVoiceDuration: boss.duration, thoughtVoiceDuration: thought.duration,
    musicSeed: state.musicSeed, laughStart: 25.8, laughEnd: 25.8 + laugh.duration,
    dialogues: [bossLine, thoughtLine], review: "Decoded scene samples, caption windows, frame timestamps and original audio mix passed",
  });
  store.updateJob(jobId, "succeeded", "completed", null, output);
  activeJob = undefined;
  console.log(`Created: ${join(root, "bandwidth.mp4")}`);
} catch (error) {
  if (activeJob) store.updateJob(activeJob, "failed", "failed", errorMessage(error));
  throw error;
} finally {
  await app.close();
}
