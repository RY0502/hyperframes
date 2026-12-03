import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assetNames, assetTimingPrompt, assetTimingScenes, createTimingAssets, timingVideo } from "../examples/asset-timing.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { readJson, writeAtomicJson } from "../src/filesystem.js";
import { requirementsSchema, type Requirements } from "../src/requirements-schema.js";
import { agentRequestSchema } from "../src/schema.js";
import { fileHash } from "../src/analysis.js";
import { runCommand } from "../src/process.js";
import type { OfficeAction } from "../src/scene-schema.js";
import { originalSoundtrack, phoneLine } from "./OfficeComedyVideo.js";

export function officeRequirements(music: string, voice: string, voiceDuration: number): Requirements {
  const actions: OfficeAction[] = [
    { type: "work", actor: "maya", start: 0, duration: 9 },
    { type: "work", actor: "ben", start: 0, duration: 18.5 },
    { type: "work", actor: "dev", start: 0, duration: 26.4 },
    { type: "work", actor: "sam", start: 0, duration: 31.5 },
    { type: "idea", actor: "maya", start: 9.2, duration: 1.5 },
    { type: "move", actor: "maya", to: "B", seat: 0, start: 11, duration: 2.4 },
    { type: "work", actor: "maya", start: 13.5, duration: 1 },
    { type: "move", actor: "maya", to: "A", seat: 0, start: 14.8, duration: 2.4 },
    { type: "escort", actor: "maya", companion: "ben", to: "B", seat: 0, companionSeat: 1, start: 18.5, duration: 2.8 },
    { type: "work", actor: "ben", start: 21.3, duration: 28.7 },
    { type: "work", actor: "maya", start: 21.3, duration: 1 },
    { type: "move", actor: "maya", to: "A", seat: 0, start: 22.5, duration: 2.4 },
    { type: "escort", actor: "maya", companion: "dev", to: "B", seat: 0, companionSeat: 2, start: 26.4, duration: 2.8 },
    { type: "work", actor: "dev", start: 29.2, duration: 20.8 },
    { type: "work", actor: "maya", start: 29.3, duration: 9.4 },
    { type: "stand", actor: "sam", start: 31.7, duration: 0.45 },
    { type: "look", actor: "sam", target: "behind", start: 32.3, duration: 1.1 },
    { type: "surprise", actor: "sam", start: 33.7, duration: 2 },
    { type: "look", actor: "sam", target: "B", start: 36.3, duration: 0.5 },
    { type: "phone", actor: "maya", start: 39, duration: 7, text: phoneLine, audioClipId: "hr-line" },
  ];
  return requirementsSchema.parse({
    version: 1, kind: "office", width: 1280, height: 720, fps: 24, duration: 50,
    scene: { template: "office-v1", actions },
    checks: [
      { time: 1, locations: { maya: "A", ben: "A", dev: "A", sam: "A" } },
      { time: 13.7, locations: { maya: "B", ben: "A", dev: "A", sam: "A" } },
      { time: 21.7, locations: { maya: "B", ben: "B", dev: "A", sam: "A" } },
      { time: 29.7, locations: { maya: "B", ben: "B", dev: "B", sam: "A" } },
      { time: 35.9, locations: { maya: "B", ben: "B", dev: "B", sam: "A" }, standing: ["sam"], surprised: ["sam"] },
      { time: 40, locations: { maya: "B", ben: "B", dev: "B", sam: "A" }, standing: ["sam"], surprised: ["sam"] },
    ],
    audio: [
      { assetId: music, start: 0, sourceStart: 0, duration: 38, volume: 0.28, fadeIn: 0.6, fadeOut: 0.25 },
      { assetId: music, start: 38, sourceStart: 38, duration: 8, volume: 0.055, fadeIn: 0.15, fadeOut: 0.15 },
      { assetId: music, start: 46, sourceStart: 46, duration: 4, volume: 0.28, fadeIn: 0.2, fadeOut: 0.8 },
      { assetId: voice, start: 39, sourceStart: 0, duration: voiceDuration, volume: 1, fadeIn: 0.035, fadeOut: 0.06 },
    ],
  });
}
const stateSchema = z.object({
  assetIds: z.record(z.string(), z.uuid()).default({}),
  jobs: z.record(z.string(), z.uuid()).default({}),
  extractionId: z.uuid().optional(),
});
export class VerifiedExamples {
  async run() {
    const config = loadConfig({
      ...process.env, HOST: "127.0.0.1", API_KEY: "", DATA_DIR: "./data/verified-examples", RENDER_WORKERS: "1",
    });
    const { app, store, jobs, verifier, config: actual } = await createApp({ config, logger: false, startJobs: false });
    const statePath = join(actual.DATA_DIR, "run.json");
    const state = existsSync(statePath) ? stateSchema.parse(readJson(statePath)) : stateSchema.parse({});
    const save = () => writeAtomicJson(statePath, state);
    const inputs = join(actual.DATA_DIR, "inputs");
    await mkdir(inputs, { recursive: true });
    try {
      const upload = async (name: string, path: string) => {
        if (state.assetIds[name]) return state.assetIds[name];
        assert.ok(!process.argv.includes("--verify-only"), "--verify-only requires previously uploaded inputs");
        const boundary = "VerifiedExamplesUpload";
        const response = await app.inject({
          method: "POST", url: "/v1/assets", headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          payload: Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
            await readFile(path), Buffer.from(`\r\n--${boundary}--\r\n`),
          ]),
        });
        assert.equal(response.statusCode, 201, response.body);
        const id = z.object({ id: z.uuid() }).parse(response.json()).id;
        state.assetIds[name] = id; save(); return id;
      };
      const run = async (name: string, request: z.infer<typeof agentRequestSchema>) => {
        const requestPath = join(actual.DATA_DIR, `${name}-request.json`);
        await writeFile(join(actual.DATA_DIR, `${name}-prompt.txt`), request.prompt + "\n");
        let id = state.jobs[name];
        if (!id || process.argv.includes("--new-plan")) {
          assert.ok(!process.argv.includes("--verify-only"), "--verify-only requires an existing example job");
          const submitted = await app.inject({ method: "POST", url: "/v1/agent/videos", payload: request });
          assert.equal(submitted.statusCode, 202, submitted.body);
          id = z.object({ id: z.uuid() }).parse(submitted.json()).id;
          state.jobs[name] = id; save(); writeAtomicJson(requestPath, request);
        }
        let job = store.getJob(id);
        const saved = store.getInput(id);
        assert.equal(saved.kind, "agent");
        if (saved.kind === "agent") assert.deepEqual(saved.request, request, "Saved request differs; use --new-plan rather than reusing a stale result");
        if (job.status === "failed" && !process.argv.includes("--verify-only")) job = jobs.retry(id);
        if (process.argv.includes("--verify-only")) assert.equal(job.status, "succeeded", job.error ?? "Example job not successful");
        else jobs.start();
        const deadline = Date.now() + actual.RENDER_TIMEOUT_MS + actual.AI_CALL_TIMEOUT_MS * 3;
        let phase = "";
        while (job.status === "running" || job.status === "queued") {
          if (job.phase !== phase) { phase = job.phase; console.log(`${name}: ${phase}`); }
          assert.ok(Date.now() < deadline, `${name} exceeded its deadline`);
          await delay(500); job = store.getJob(id);
        }
        assert.equal(job.status, "succeeded", job.error ?? `${name} failed`);
        assert.ok(job.outputPath);
        const verification = await app.inject({ url: `/v1/jobs/${id}/verification` });
        assert.equal(verification.statusCode, 200, verification.body);
        const storedVerification = z.object({ passed: z.boolean(), outputSha256: z.string() }).passthrough().parse(verification.json());
        assert.equal(storedVerification.passed, true);
        assert.equal(await fileHash(job.outputPath), storedVerification.outputSha256, "The verified artifact changed on disk");
        if (process.argv.includes("--verify-only")) {
          assert.ok(request.requirements);
          const recheck = join(actual.DATA_DIR, "rechecks", `${name}-${Date.now()}`);
          await mkdir(recheck, { recursive: true });
          const decoded = await verifier.verify(job.outputPath, store.getPlan(id), request.requirements, recheck, new AbortController().signal);
          writeAtomicJson(join(actual.DATA_DIR, "jobs", id, "verification.json"), {
            ...storedVerification, ...decoded, recheckedAt: new Date().toISOString(),
          });
        }
        const output = join(actual.DATA_DIR, `${name}.mp4`);
        await copyFile(job.outputPath, output);
        await copyFile(join(actual.DATA_DIR, "jobs", id, "verification.json"), join(actual.DATA_DIR, `${name}-verification.json`));
        const review = join(actual.DATA_DIR, "review");
        await mkdir(review, { recursive: true });
        await runCommand(actual.FFMPEG_PATH, [
          "-v", "error", "-nostdin", "-y", "-i", output, "-vf",
          `fps=1/${name === "office" ? 4 : 2.5},scale=320:180,tile=${name === "office" ? "4x3" : "3x2"}`,
          "-frames:v", "1", join(review, `${name}-contact-sheet.png`),
        ]);
        console.log(`${name}: completed and production-verified: ${output}`);
        return { jobId: id, output };
      };
      const results: Record<string, { jobId: string; output: string }> = {};
      if (!process.argv.includes("--office-only")) {
        const paths = await createTimingAssets(inputs, actual);
        const ids = await Promise.all(assetNames.map((name) => upload(`${name}.${name === "soundtrack" ? "mp3" : "png"}`, paths[name])));
        const [mountains, ocean, city, soundtrack] = ids;
        assert.ok(mountains && ocean && city && soundtrack);
        const images = { mountains, ocean, city };
        const requirements = requirementsSchema.parse({
          version: 1, kind: "slideshow", width: timingVideo.width, height: timingVideo.height, fps: timingVideo.fps, duration: timingVideo.duration,
          images: assetTimingScenes.map((scene) => ({ assetId: images[scene.image], start: scene.start, duration: scene.duration })),
          audio: assetTimingScenes.map((scene) => ({
            assetId: soundtrack, start: scene.audioStart, duration: scene.audioDuration, sourceStart: scene.sourceStart, volume: timingVideo.volume,
          })),
        });
        const request = agentRequestSchema.parse({
          prompt: assetTimingPrompt(), assetIds: ids,
          width: 640, height: 360, fps: 24, duration: 15,
          requirements, analyzeAssets: true, reviewVisuals: true, output: { format: "mp4", quality: "high" },
        });
        if (!state.extractionId && !process.argv.includes("--verify-only")) {
          const extracted = await app.inject({
            method: "POST", url: "/v1/requirements", payload: { ...request, requirements: undefined },
          });
          assert.equal(extracted.statusCode, 201, extracted.body);
          const draft = z.object({ id: z.uuid(), hash: z.string() }).parse(extracted.json());
          writeAtomicJson(join(actual.DATA_DIR, "extracted-requirements.json"), extracted.json());
          const confirmed = await app.inject({
            method: "POST", url: `/v1/requirements/${draft.id}/confirm`, payload: { expectedHash: draft.hash, requirements },
          });
          assert.equal(confirmed.statusCode, 200, confirmed.body);
          writeAtomicJson(join(actual.DATA_DIR, "confirmed-requirements.json"), confirmed.json());
          state.extractionId = draft.id; save();
        }
        results.assets = await run("assets", request);
        if (!process.argv.includes("--verify-only")) {
          const analyzed = await app.inject({ method: "POST", url: `/v1/assets/${mountains}/analyze` });
          assert.equal(analyzed.statusCode, 200, analyzed.body);
          const cached = await app.inject({ method: "POST", url: `/v1/assets/${mountains}/analyze` });
          assert.equal(cached.statusCode, 200, cached.body); assert.equal(cached.json().cacheHit, true);
        }
      }
      if (!process.argv.includes("--assets-only")) {
        const voicePath = join(inputs, "hr-dialogue.wav"), musicPath = join(inputs, "office-music.wav");
        const voiceArgument = process.argv.indexOf("--voice-file");
        if (voiceArgument >= 0) {
          const supplied = process.argv[voiceArgument + 1]; assert.ok(supplied, "--voice-file requires a WAV/MP3 path");
          await copyFile(resolve(supplied), voicePath);
          assert.ok(!state.jobs.office || process.argv.includes("--new-plan"), "Changing supplied voice requires --new-plan");
          delete state.assetIds["hr-dialogue.wav"]; save();
        } else if (!existsSync(voicePath)) {
          const previous = z.object({ audio: z.array(z.object({ assetId: z.uuid() })).length(1) })
            .parse(readJson(resolve("data/office-comedy/storyboard.json")));
          await copyFile(resolve("data/office-comedy/assets", previous.audio[0]!.assetId, "audio.wav"), voicePath);
        }
        await writeFile(musicPath, originalSoundtrack(50));
        const voice = await upload("hr-dialogue.wav", voicePath), music = await upload("office-music.wav", musicPath);
        const voiceDuration = store.getAsset(voice).duration;
        assert.ok(voiceDuration !== null);
        const requirements = officeRequirements(music, voice, voiceDuration);
        const request = agentRequestSchema.parse({
          prompt: `Create the corporate office comedy using office-v1. Initially Maya, Ben, Dev and Sam work at laptops in Project A.
Maya has an idea, goes to Project B, returns to A to escort Ben to B, returns again to escort Dev to B.
Sam keeps working alone, stands, looks behind, is amazed and looks at B. Maya phones HR saying exactly "${phoneLine}".
Use the confirmed actions and music/voice schedule without changing them. The HR voice is an explicitly supplied recording
from the previous local Samantha run; do not generate or transcribe speech. Use audio clip ID hr-line for that recording.
Add concise funny captions in clip IDs starting caption-, using the action times. Do not describe Sam as typing after 31.5.
Give it a funny title. Copy the full confirmed scene action list into composition.scene; the compiler executes your submitted actions.
No generated images or narration. Keep the final phone caption and bubble exactly equal to the quote.
Use normal readable captions, one at a time, lasting 2-8 seconds; do not add full-screen shapes or footage.
Combine Sam's rapid stand/look/surprise beats into ONE caption spanning 31.7-36 seconds, not overlapping captions per action.
The supplied HR recording's composition.audio entry MUST use id="hr-line", not audio-04 or a generic ID.`,
          assetIds: [music, voice], width: 1280, height: 720, fps: 24, duration: 50,
          requirements, analyzeAssets: true, reviewVisuals: true, output: { format: "mp4", quality: "high" },
        });
        results.office = await run("office", request);
      }
      const resultsPath = join(actual.DATA_DIR, "results.json");
      const previousResults = existsSync(resultsPath) ? z.object({
        assets: z.object({ jobId: z.uuid(), output: z.string() }).optional(),
        office: z.object({ jobId: z.uuid(), output: z.string() }).optional(),
      }).parse(readJson(resultsPath)) : {};
      writeAtomicJson(resultsPath, {
        ...previousResults, ...results, planning: "freetier-deepagent-framework",
        speech: "supplied recording; no new speech/transcription/lip sync",
      });
    } finally { await app.close(); }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await new VerifiedExamples().run();
}
