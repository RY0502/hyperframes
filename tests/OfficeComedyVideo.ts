import assert from "node:assert/strict";
import { randomUUID, randomInt, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { createApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { FrameworkProvider } from "../src/framework-provider.js";
import type { AiProvider } from "../src/ai.js";
import { readJson, writeAtomicJson } from "../src/filesystem.js";
import { Hyperframes } from "../src/hyperframes.js";
import { probeMedia } from "../src/media.js";
import { runCommand } from "../src/process.js";
import { agentRequestSchema, nativeRequestSchema } from "../src/schema.js";
import { seededRandom } from "../src/effects.js";

export const officeBeats = [
  { id: "intro", start: 0, duration: 4 },
  { id: "setup", start: 4, duration: 5 },
  { id: "idea", start: 9, duration: 5 },
  { id: "recruit-one", start: 14, duration: 8 },
  { id: "recruit-two", start: 22, duration: 8 },
  { id: "lonely", start: 30, duration: 6 },
  { id: "reveal", start: 36, duration: 3 },
  { id: "phone", start: 39, duration: 7 },
  { id: "ending", start: 46, duration: 4 },
] as const;
export const phoneLine = "Hi, HR department, how can I get more resources?";

const runSchema = z.object({
  agentRunId: z.uuid(),
  musicAssetId: z.uuid().optional(),
  musicSeed: z.number().int().min(0).max(0xffffffff).optional(),
  burstAssetId: z.uuid().optional(),
  nativeJobId: z.uuid().optional(),
  renderHash: z.string().optional(),
  speechSource: z.enum(["macos-samantha", "framework-groq"]).optional(),
  textModel: z.string().optional(),
});

async function localSpeech(text: string, config: Config): Promise<Uint8Array> {
  if (process.platform !== "darwin") throw new Error("--local-speech requires macOS; omit it to use the framework's Groq TTS");
  const directory = join(config.DATA_DIR, "production-media");
  await mkdir(directory, { recursive: true });
  const source = join(directory, "hr-dialogue.aiff");
  const output = join(directory, "hr-dialogue.wav");
  await runCommand("/usr/bin/say", ["-v", "Samantha", "-r", "174", "-o", source, text]);
  await runCommand(config.FFMPEG_PATH, [
    "-v", "error", "-nostdin", "-y", "-i", source,
    "-af", "loudnorm=I=-16:TP=-1.5:LRA=7", "-ar", "48000", "-ac", "2", output,
  ]);
  return readFile(output);
}

export function originalSoundtrack(seconds: number, seed?: number): Buffer {
  if (seed !== undefined) assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, "Music seed must be an unsigned 32-bit integer");
  const random = seededRandom(seed ?? 0);
  const varied = seed !== undefined;
  const transpose = varied ? [-5, -2, 2, 5][Math.floor(random() * 4)]! : 0;
  const tempo = varied ? [96, 104, 112, 124, 132][Math.floor(random() * 5)]! : 116;
  const swing = varied ? 0.56 + random() * 0.09 : 0.5;
  const lead = varied && random() > 0.5 ? "pluck" : "reed";
  const rate = 48000;
  const samples = new Float32Array(seconds * rate);
  const beat = 60 / tempo;
  const note = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
  const tone = (start: number, duration: number, midi: number, volume: number, kind: "bass" | "pluck" | "reed") => {
    const frequency = note(midi + transpose);
    for (let i = 0; i < duration * rate && Math.floor(start * rate) + i < samples.length; i++) {
      const t = i / rate;
      const phase = 2 * Math.PI * frequency * t;
      const attack = Math.min(1, t / 0.008);
      const envelope = attack * Math.exp(-t * (kind === "bass" ? 9 : kind === "pluck" ? 15 : 5)) *
        Math.min(1, (duration - t) / 0.03);
      const wave = kind === "pluck" ? Math.sin(phase) + 0.3 * Math.sin(phase * 2.76)
        : Math.sin(phase) + (kind === "reed" ? 0.24 : 0.13) * Math.sin(phase * 3);
      const index = Math.floor(start * rate) + i;
      samples[index] = samples[index]! + wave * envelope * volume;
    }
  };
  let melody = [72, 0, 76, 79, 74, 0, 77, 76, 69, 72, 0, 76, 74, 71, 0, 67,
    74, 0, 77, 81, 76, 74, 0, 72, 71, 74, 79, 0, 77, 74, 71, 0];
  const chords = [[48, 60, 64, 67], [45, 57, 60, 64], [50, 62, 65, 69], [43, 59, 62, 65]];
  const order = varied ? [[0, 2, 3, 1], [0, 3, 1, 2], [1, 2, 3, 0]][Math.floor(random() * 3)]! : [0, 1, 2, 3];
  const harmony = order.map((index) => chords[index]!);
  if (varied) melody = Array.from({ length: 32 }, (_, index) => {
    const chord = harmony[Math.floor(index / 8)]!;
    return random() < 0.23 ? 0 : chord[1 + Math.floor(random() * 3)]! + 12;
  });
  for (let b = 0; b * beat < seconds; b++) {
    const chord = harmony[Math.floor(b / 4) % harmony.length]!;
    tone(b * beat, beat * 0.65, chord[0]!, 0.28, "bass");
    for (const pitch of chord.slice(1)) tone((b + 0.5) * beat, beat * 0.32, pitch, 0.075, "pluck");
    for (let half = 0; half < 2; half++) {
      const pitch = melody[(b * 2 + half) % melody.length]!;
      if (pitch) tone((b + (half ? swing : 0)) * beat, beat * 0.42, pitch, 0.12, lead);
    }
    if (varied && b % 2 === 1) tone((b + 0.75) * beat, 0.07, 88, 0.045, "pluck");
  }
  const slide = (start: number, duration: number, from: number, to: number, gain: number) => {
    let phase = 0;
    for (let i = 0; i < duration * rate; i++) {
      const index = Math.floor(start * rate) + i;
      if (index >= samples.length) break;
      const fraction = i / (duration * rate);
      phase += 2 * Math.PI * (from + (to - from) * fraction) / rate;
      samples[index] = samples[index]! + gain * Math.sin(phase) * Math.sin(Math.PI * fraction) ** 2;
    }
  };
  if (!varied) {
    slide(9.3, 0.4, 500, 1400, 0.28);
    for (const time of [11, 15, 19, 23, 27]) slide(time, 0.28, 180, 700, 0.16);
    slide(33, 0.7, 450, 90, 0.3);
    for (const [i, pitch] of [74, 73, 70, 67].entries()) tone(34.1 + i * 0.2, 0.42, pitch, 0.18, "reed");
    for (const time of [38.1, 38.3, 38.5]) tone(time, 0.12, 88, 0.12, "pluck");
  }
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  const output = Buffer.alloc(44 + samples.length * 4);
  output.write("RIFF"); output.writeUInt32LE(output.length - 8, 4); output.write("WAVE", 8);
  output.write("fmt ", 12); output.writeUInt32LE(16, 16); output.writeUInt16LE(1, 20);
  output.writeUInt16LE(2, 22); output.writeUInt32LE(rate, 24); output.writeUInt32LE(rate * 4, 28);
  output.writeUInt16LE(4, 32); output.writeUInt16LE(16, 34); output.write("data", 36);
  output.writeUInt32LE(samples.length * 4, 40);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const envelope = Math.min(1, t / 0.4, (seconds - t) / 0.8);
    const value = Math.round(samples[i]! / peak * 22000 * Math.max(0, envelope));
    output.writeInt16LE(value, 44 + i * 4);
    output.writeInt16LE(value, 46 + i * 4);
  }
  return output;
}

export class OfficeComedyVideo {
  async run() {
    const config = loadConfig({
      ...process.env, HOST: "127.0.0.1", API_KEY: "", DATA_DIR: "./data/office-comedy",
      ENABLE_NATIVE_HTML: "true", RENDER_WORKERS: "1",
      AI_REQUEST_TIMEOUT_MS: "120000", AI_CALL_TIMEOUT_MS: "360000",
    });
    if (process.argv.includes("--nvidia-text")) {
      config.providerEnv = Object.fromEntries(Object.entries(config.providerEnv).filter(([name]) => name.startsWith("NVIDIA_")));
      console.log("Text: NVIDIA through freetier-deepagent-framework (explicit run-only selection)");
    }
    const framework = new FrameworkProvider(config);
    const nativeSpeech = process.argv.includes("--local-speech");
    const provider: AiProvider = nativeSpeech ? {
      complete: framework.complete.bind(framework),
      image: framework.image.bind(framework),
      speech: (text) => localSpeech(text, config),
      check: () => framework.check({ images: false, speech: false }),
    } : framework;
    if (nativeSpeech) console.log("Speech: macOS Samantha (explicit local fallback; not a hosted AI voice)");
    const { app, store, media, agent, jobs } = await createApp({ config, provider, logger: false, startJobs: false });
    const statePath = join(config.DATA_DIR, "run.json");
    const state: z.infer<typeof runSchema> = existsSync(statePath) ? runSchema.parse(readJson(statePath)) : { agentRunId: randomUUID() };
    if (process.argv.includes("--new-plan")) {
      const previousRequest = join(config.DATA_DIR, "request.json");
      if (existsSync(previousRequest)) {
        const previousRun = join(config.DATA_DIR, "jobs", state.agentRunId);
        await mkdir(previousRun, { recursive: true });
        await copyFile(previousRequest, join(previousRun, "request.json"));
      }
      state.agentRunId = randomUUID();
      state.nativeJobId = undefined;
      state.renderHash = undefined;
      state.speechSource = undefined;
      state.textModel = undefined;
      state.musicAssetId = undefined;
      state.musicSeed = randomInt(0x100000000);
    }
    const save = () => writeAtomicJson(statePath, state);
    save();
    try {
      const requestPath = join(config.DATA_DIR, "request.json");
      const narrationId = randomUUID();
      const suggestedCaptions = [
        "Two projects. One very creative staffing strategy.",
        "Four people, four laptops, zero drama. For now.",
        "Maya has an idea. Project B suddenly looks promising.",
        "A quick chat... and Project B gets its first recruit.",
        "Same invitation. Another laptop changes address.",
        "Sam is still typing. The team has quietly left the chat.",
        "Oh. So THAT is where the team went.",
        phoneLine,
        "More resources? Maybe check Project A first.",
      ];
      const blueprint = {
        composition: {
          title: "The Resource Shuffle", width: 1280, height: 720, fps: 24, duration: 50,
          clips: officeBeats.map((beat, index) => ({
            type: "text", id: `beat-${beat.id}`, start: beat.start, duration: beat.duration,
            text: suggestedCaptions[index],
          })),
          audio: [{ id: "hr-call", assetId: narrationId, start: 39, duration: 7, sourceStart: 0, playbackRate: 1 }],
        },
        generatedImages: [],
        narration: { assetId: narrationId, text: phoneLine },
      };
      const request = existsSync(requestPath) && !process.argv.includes("--new-plan") ? agentRequestSchema.parse(readJson(requestPath)) : agentRequestSchema.parse({
        prompt: `Create a funny office video. Two cubicle bays, Project A and Project B.
Initially four people work on laptops in A: one woman, Maya, and three men, Ben, Dev and Sam.
Maya has an idea, moves to B, returns and escorts Ben to B, then returns and escorts Dev to B.
Sam keeps working alone in A, then stands up, looks behind him, is amazed no one is there,
and looks across to B where the other three are. Maya is on the phone saying: ${phoneLine}
The harness adds original animated SVG characters, the office set, native HyperFrames image
treatments, squash/stretch, camera effects and original funny background music.
Your plan supplies the authoritative title, scene captions, and exact spoken dialogue.
Here is a COMPLETE valid machine-readable blueprint:
${JSON.stringify(blueprint)}
Keep its structure, timing, dimensions, IDs and all audio/narration fields EXACTLY unchanged.
The harness has allocated narration UUID ${narrationId}; copy that EXACT SAME UUID into
both narration.assetId and composition.audio[0].assetId. Never use a different audio UUID.
Only improve the composition.title and the eight non-phone text captions, keeping them
short, funny and readable. Keep beat-phone text and narration.text exactly as supplied.
Return the blueprint JSON only, no explanation, no markdown, no extra root keys.`,
        width: 1280, height: 720, fps: 24, duration: 50, narrate: true, generateImages: false,
        output: { format: "mp4", quality: "high" },
      });
      writeAtomicJson(requestPath, request);
      const plan = await agent.create(request, new AbortController().signal, (phase) => console.log(`Agent: ${phase}`), state.agentRunId);
      state.speechSource ??= nativeSpeech ? "macos-samantha" : "framework-groq";
      state.textModel ??= config.providerEnv.NVIDIA_TEXT_MODEL;
      save();
      writeAtomicJson(join(config.DATA_DIR, "storyboard.json"), plan);
      const checkpoint = z.object({ plan: z.object({ narration: z.object({ text: z.string() }) }) })
        .parse(readJson(join(config.DATA_DIR, "jobs", state.agentRunId, "agent-state.json")));
      assert.equal(checkpoint.plan.narration.text, phoneLine, "The spoken dialogue must match the requested punchline exactly");
      const captions: Record<string, string> = {};
      for (const beat of officeBeats) {
        const clip = plan.clips.find((clip) => clip.id === `beat-${beat.id}`);
        assert.ok(clip?.type === "text", `Missing scene caption: ${beat.id}`);
        assert.equal(clip.start, beat.start);
        assert.equal(clip.duration, beat.duration);
        captions[beat.id] = clip.text;
      }
      assert.equal(plan.audio.length, 1);
      const voice = plan.audio[0]!;
      assert.equal(voice.start, 39);
      assert.ok(voice.duration <= 7, "The phone line must fit its seven-second scene");
      console.log(`Storyboard: ${plan.title}; dialogue: ${voice.duration.toFixed(2)} seconds`);
      if (process.argv.includes("--prepare")) return;
      if (!state.musicAssetId) {
        state.musicSeed ??= randomInt(0x100000000);
        save();
        state.musicAssetId = (await media.uploadBuffer(originalSoundtrack(50, state.musicSeed), "original-office-comedy.wav")).id;
        save();
      }
      if (!state.burstAssetId) {
        const directory = join(config.DATA_DIR, "production-media");
        await mkdir(directory, { recursive: true });
        const burst = join(directory, "comic-burst.png");
        await runCommand(config.FFMPEG_PATH, [
          "-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=yellow:s=512x512,format=rgba",
          "-vf", "geq=r=255:g=192:b=38:a='if(lte(hypot(X-W/2,Y-H/2),185+45*cos(14*atan2(Y-H/2,X-W/2))),255,0)'",
          "-frames:v", "1", burst,
        ]);
        state.burstAssetId = (await media.uploadFile(burst)).id;
        save();
      }
      const { officeComedyHtml } = await import("../examples/office-comedy.js");
      const html = officeComedyHtml({ title: plan.title, captions, voiceDuration: voice.duration });
      const authoring = join(config.DATA_DIR, "authoring");
      await mkdir(authoring, { recursive: true });
      await writeFile(join(authoring, "index.html"), html);
      const hf = new Hyperframes(config);
      await hf.command([
        "media-treatment", "--file", "index.html", "--selector", "#comic-burst",
        "--grading", JSON.stringify({ effects: { halftone: 0.7, halftoneSize: 0.28, bloom: 0.12 } }),
        "--apply", "--json",
      ], { cwd: authoring });
      const treatedHtml = await readFile(join(authoring, "index.html"), "utf8");
      const nativeRequest = nativeRequestSchema.parse({
        files: { "index.html": treatedHtml },
        assets: [
          { assetId: voice.assetId, name: "voice.wav" },
          { assetId: state.musicAssetId, name: "music.wav" },
          { assetId: state.burstAssetId, name: "burst.png" },
        ],
        output: { format: "mp4", quality: "high" },
      });
      const hash = createHash("sha256").update(JSON.stringify(nativeRequest)).digest("hex");
      if (state.renderHash !== hash || !state.nativeJobId) {
        state.nativeJobId = jobs.submit({ kind: "native", request: nativeRequest }).id;
        state.renderHash = hash;
        save();
      } else {
        const previous = store.getJob(state.nativeJobId);
        if (previous.status === "failed" || previous.status === "cancelled") jobs.retry(previous.id);
      }
      jobs.start();
      let job = store.getJob(state.nativeJobId);
      let previousPhase = "";
      const deadline = Date.now() + config.RENDER_TIMEOUT_MS;
      while (job.status === "queued" || job.status === "running") {
        if (job.phase !== previousPhase) { console.log(`Render: ${job.phase}`); previousPhase = job.phase; }
        assert.ok(Date.now() < deadline, "Office render exceeded the configured time budget");
        await delay(500);
        job = store.getJob(job.id);
      }
      assert.equal(job.status, "succeeded", job.error ?? "Render failed");
      assert.ok(job.outputPath);
      const metadata = await probeMedia(job.outputPath, config);
      assert.ok(metadata.streams.some((stream) => stream.codec_type === "audio"));
      assert.ok(metadata.streams.some((stream) => stream.width === 1280 && stream.height === 720));
      assert.ok(Math.abs(Number(metadata.format.duration) - 50) < 0.15);
      const output = join(config.DATA_DIR, "project-a-project-b.mp4");
      await copyFile(job.outputPath, output);
      writeAtomicJson(join(config.DATA_DIR, "result.json"), {
        title: plan.title, agentRunId: state.agentRunId, renderJobId: job.id, output,
        duration: metadata.format.duration, bytes: (await stat(output)).size,
        style: "original animated office cartoon", planning: "freetier-deepagent-framework",
        textModel: state.textModel,
        speech: state.speechSource === "macos-samantha" ? "macOS Samantha (explicit local fallback)" : "framework Groq TTS",
        music: "original synthesized comic score and effects, no sampled copyrighted music",
        nativeEffects: ["halftone", "bloom", "GSAP camera zoom", "squash and stretch", "reaction shake"],
      });
      console.log(`Completed office video: ${output}`);
    } finally {
      await app.close();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await new OfficeComedyVideo().run(); }
  catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    const { providerEnv } = loadConfig();
    for (const [key, value] of Object.entries(providerEnv)) {
      if (value && /(KEY|TOKEN|ACCOUNT_ID)/.test(key)) message = message.split(value).join("[REDACTED]");
    }
    console.error(message);
    process.exitCode = 1;
  }
}
