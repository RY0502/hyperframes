import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { AssetAnalyzer } from "./analysis.js";
import { fileHash } from "./analysis.js";
import type { Config } from "./config.js";
import { writeAtomicJson } from "./filesystem.js";
import { contractIssues, requirementsHash } from "./requirements.js";
import type { Requirements } from "./requirements-schema.js";
import { runCommand } from "./process.js";
import type { Composition } from "./schema.js";
import { actors, officeState, sceneRenderIssues, seats } from "./scenes.js";
import type { Store } from "./store.js";
import { correlation, measureAudioLag, pcmFloats, verifyImageFrames } from "./verification-math.js";

const rate = 48000;
function tempoFilters(rate: number) {
  const stages: string[] = [];
  while (rate > 2) { stages.push("atempo=2"); rate /= 2; }
  while (rate < 0.5) { stages.push("atempo=0.5"); rate *= 2; }
  if (rate !== 1) stages.push(`atempo=${rate}`);
  return stages;
}
export class OutputVerifier {
  constructor(private readonly config: Config, private readonly store: Store, private readonly analyzer: AssetAnalyzer) {}
  private ffmpeg(args: string[], signal: AbortSignal) {
    return runCommand(this.config.FFMPEG_PATH, ["-v", "error", "-nostdin", "-y", ...args], { signal, timeoutMs: this.config.RENDER_TIMEOUT_MS });
  }
  async verify(output: string, composition: Composition, requirements: Requirements, jobDirectory: string, signal: AbortSignal, reviewVisuals = false) {
    const reportPath = join(jobDirectory, "verification.json");
    const report: Record<string, unknown> = {
      version: 1, passed: false, requirementsHash: requirementsHash(requirements),
      checks: {}, limitations: ["Frame verification is raster/timing verification, not general proof of natural-language understanding.",
        "No transcription or phoneme-level lip sync is performed."],
    };
    const directory = await mkdtemp(join(jobDirectory, "verify-"));
    const review = join(jobDirectory, "review");
    await mkdir(review, { recursive: true });
    try {
      assert.deepEqual(contractIssues(composition, requirements), [], "Rendered composition must satisfy the confirmed contract");
      assert.deepEqual(sceneRenderIssues(composition), [], "Rendered scene layout and audio linkage must be valid");
      const timestamps = z.object({ frames: z.array(z.object({ best_effort_timestamp_time: z.string() })) }).parse(JSON.parse(
        await runCommand(this.config.FFPROBE_PATH, [
          "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", output,
        ], { signal }),
      ));
      assert.equal(timestamps.frames.length, Math.ceil(requirements.duration * requirements.fps));
      for (const [index, frame] of timestamps.frames.entries()) assert.ok(
        Math.abs(Number(frame.best_effort_timestamp_time) - index / requirements.fps) < 0.00002, `Incorrect output timestamp at frame ${index}`,
      );
      report.frameCount = timestamps.frames.length;
      report.actualTimestampsMatched = true;
      report.visual = requirements.kind === "slideshow"
        ? await this.slideshow(output, requirements, directory, signal)
        : await this.office(output, composition, requirements, review, signal);
      report.audio = await this.audio(output, requirements, directory, signal);
      if (reviewVisuals) {
        const times = requirements.kind === "slideshow" ? requirements.images.map((image) => image.start + image.duration / 2)
          : requirements.checks.map((check) => check.time);
        const observations = [];
        for (const [index, time] of times.entries()) {
          const path = join(review, `vision-${index}.png`);
          await this.ffmpeg(["-ss", String(time), "-i", output, "-frames:v", "1", "-vf", "scale=768:-2", path], signal);
          observations.push({ time, observation: await this.analyzer.describe(await readFile(path), signal) });
        }
        report.visualObservations = observations;
        report.visualReviewRole = "Supplementary probabilistic observations; deterministic checks are the acceptance gate.";
      }
      report.outputSha256 = await fileHash(output);
      report.passed = true;
      writeAtomicJson(reportPath, report);
      return report;
    } catch (error) {
      report.error = error instanceof Error ? error.message : String(error);
      writeAtomicJson(reportPath, report);
      throw error;
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  private async slideshow(output: string, requirements: Extract<Requirements, { kind: "slideshow" }>, directory: string, signal: AbortSignal) {
    const references = new Map<string, Uint8Array>();
    for (const image of requirements.images) {
      if (references.has(image.assetId)) continue;
      const path = join(directory, `${image.assetId}.rgb`);
      await this.ffmpeg(["-i", this.store.getAsset(image.assetId).path, "-vf", "scale=96:54", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", path], signal);
      references.set(image.assetId, await readFile(path));
    }
    const path = join(directory, "frames.rgb"), bytes = 96 * 54 * 3;
    await this.ffmpeg(["-i", output, "-map", "0:v:0", "-vf", "scale=96:54", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", path], signal);
    const handle = await open(path, "r");
    const observations = requirements.images.map((image) => ({ ...image, frames: 0, maxRmse: 0 }));
    try {
      const frame = Buffer.alloc(bytes);
      for (let index = 0; index < Math.round(requirements.duration * requirements.fps); index++) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(frame, 0, bytes, index * bytes);
        assert.equal(bytesRead, bytes, "Rendered frame is truncated");
        const time = index / requirements.fps;
        const window = observations.find((image) => time + 1e-8 >= image.start && time < image.start + image.duration - 1e-8);
        assert.ok(window);
        const result = verifyImageFrames(frame, references, [{ image: window.assetId, start: 0, duration: 1 / requirements.fps }], bytes, requirements.fps, 1 / requirements.fps);
        window.frames++; window.maxRmse = Math.max(window.maxRmse, result.windows[0]!.maxRmse);
      }
      for (const window of observations) assert.equal(window.frames, Math.round(window.duration * requirements.fps));
      return { allFramesMatched: true, windows: observations };
    } finally { await handle.close(); }
  }
  private async audio(output: string, requirements: Requirements, directory: string, signal: AbortSignal) {
    if (!requirements.audio.length) {
      const decoded = join(directory, "silent.pcm");
      const probe = JSON.parse(await runCommand(this.config.FFPROBE_PATH, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "json", output], { signal })) as { streams: unknown[] };
      if (!probe.streams.length) return { silent: true, audioStream: false };
      await this.ffmpeg(["-i", output, "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", decoded], signal);
      const samples = pcmFloats(await readFile(decoded));
      assert.ok(samples.every((value) => Math.abs(value) < 0.002), "Contract requires silence");
      return { silent: true, audioStream: true };
    }
    const expected = new Float32Array(Math.round(requirements.duration * rate));
    for (const [index, clip] of requirements.audio.entries()) {
      const path = join(directory, `source-${index}.pcm`);
      await this.ffmpeg([
        "-ss", String(clip.sourceStart), "-i", this.store.getAsset(clip.assetId).path,
        "-af", [...tempoFilters(clip.playbackRate), `apad,atrim=duration=${clip.duration}`].join(","),
        "-t", String(clip.duration), "-ac", "1", "-ar", String(rate), "-f", "f32le", path,
      ], signal);
      const source = pcmFloats(await readFile(path));
      const start = Math.round(clip.start * rate), count = Math.round(clip.duration * rate);
      assert.ok(source.length >= count, "Expected source trim is too short");
      for (let i = 0; i < count; i++) {
        const fade = Math.min(1, clip.fadeIn ? i / rate / clip.fadeIn : 1, clip.fadeOut ? (clip.duration - i / rate) / clip.fadeOut : 1);
        expected[start + i] = expected[start + i]! + source[i]! * clip.volume * Math.max(0, fade);
      }
    }
    const pcm = join(directory, "output.pcm");
    await this.ffmpeg(["-i", output, "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", pcm], signal);
    const actual = pcmFloats(await readFile(pcm));
    assert.ok(actual.length >= expected.length, "Output audio ends too early");
    const windows = [], silence = [];
    for (let start = 0; start < expected.length; start += rate / 4) {
      const count = Math.min(rate / 4, expected.length - start);
      let energy = 0, error = 0, outputEnergy = 0;
      for (let i = 0; i < count; i++) {
        energy += expected[start + i]! ** 2; outputEnergy += actual[start + i]! ** 2;
        error += (actual[start + i]! - expected[start + i]!) ** 2;
      }
      if (energy / count < 1e-8) {
        const rms = Math.sqrt(outputEnergy / count);
        assert.ok(rms < 0.003, `Unexpected audio near ${start / rate}s: RMS=${rms}`);
        silence.push({ start: start / rate, rms });
      } else {
        const measured = correlation(actual, expected, start, start, count);
        assert.ok(measured.correlation > 0.95, `Wrong/missing audio near ${start / rate}s: correlation=${measured.correlation}`);
        assert.ok(Math.abs(measured.gain - 1) < 0.06, `Wrong mixed gain near ${start / rate}s: ${measured.gain}`);
        const rmsError = Math.sqrt(error / count);
        assert.ok(rmsError < 0.015, `Audio timing or mix differs near ${start / rate}s`);
        const pad = Math.round(0.025 * rate);
        const lag = count > 2 * pad ? measureAudioLag(actual, expected, start + pad, start + pad, count - 2 * pad, rate) : null;
        if (lag !== null) assert.ok(Math.abs(lag) / rate <= 0.002, `Audio is shifted near ${start / rate}s by ${lag / rate}s`);
        windows.push({ start: start / rate, ...measured, rmsError, timelineLagSeconds: lag === null ? null : -lag / rate });
      }
    }
    const boundaries = [...new Set(requirements.audio.flatMap((clip) => [clip.start, clip.start + clip.duration]))].map((time) => {
      const first = Math.max(0, Math.round((time - 0.01) * rate)), last = Math.min(expected.length, Math.round((time + 0.01) * rate));
      let squaredError = 0;
      for (let i = first; i < last; i++) squaredError += (actual[i]! - expected[i]!) ** 2;
      const rmsError = Math.sqrt(squaredError / (last - first));
      assert.ok(rmsError < 0.012, `Audio cut differs at ${time}s: RMS error ${rmsError}`);
      return { time, rmsError };
    });
    return { matchesConfirmedMix: true, windows, silence, boundaries };
  }
  private async office(output: string, composition: Composition, requirements: Extract<Requirements, { kind: "office" }>, review: string, signal: AbortSignal) {
    assert.ok(composition.scene);
    const colors = { maya: [141, 98, 197], ben: [50, 136, 187], dev: [232, 132, 96], sam: [233, 179, 72] };
    const checks = [];
    for (const [index, check] of requirements.checks.entries()) {
      const state = officeState(composition.scene, check.time);
      const rgb = join(review, `state-${index}.rgb`), png = join(review, `state-${index}.png`);
      await this.ffmpeg(["-ss", String(check.time), "-i", output, "-frames:v", "1", png, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", rgb], signal);
      const pixels = await readFile(rgb);
      assert.equal(pixels.length, 1280 * 720 * 3);
      const measured = [];
      for (const actor of actors) {
        const target = colors[actor], expectedX = state.positions[actor];
        let count = 0, xSum = 0, ySum = 0, torsoCount = 0, torsoYSum = 0;
        for (let y = 390; y < 490; y++) for (let x = 70; x < 1240; x++) {
          const offset = (y * 1280 + x) * 3;
          const distance = target.reduce((sum, value, channel) => sum + (pixels[offset + channel]! - value) ** 2, 0);
          if (distance < 28 ** 2) {
            count++; xSum += x; ySum += y;
            if (Math.abs(x - expectedX) <= 16) { torsoCount++; torsoYSum += y; }
          }
        }
        assert.ok(count > 120, `${actor} is missing from decoded scene at ${check.time}s`);
        const x = xSum / count, y = ySum / count;
        assert.ok(Math.abs(x - expectedX) < 38, `${actor} is in the wrong decoded position at ${check.time}s: ${x} instead of ${expectedX}`);
        assert.ok(torsoCount > 120, `${actor}'s torso is missing at ${check.time}s`);
        const poseY = torsoYSum / torsoCount;
        if (state.standing.includes(actor)) assert.ok(poseY < 437, `${actor} did not visibly stand at ${check.time}s: torso y=${poseY}`);
        else assert.ok(poseY > 437, `${actor} is not visibly seated at ${check.time}s: torso y=${poseY}`);
        if (check.surprised.includes(actor)) {
          const mouthY = 535 - 26 - 127;
          let dark = 0;
          for (let py = mouthY - 5; py <= mouthY + 5; py++) for (let px = expectedX - 4; px <= expectedX + 4; px++) {
            const offset = (py * 1280 + px) * 3;
            if (pixels[offset]! < 150 && pixels[offset + 1]! < 100 && pixels[offset + 2]! < 110) dark++;
          }
          assert.ok(dark > 40, `${actor}'s surprised mouth is not visible at ${check.time}s`);
        }
        measured.push({ actor, expectedBay: check.locations[actor], x, y, poseY, matchingShirtPixels: count, torsoPixels: torsoCount });
      }
      checks.push({ time: check.time, state, decodedActors: measured, image: png });
      await rm(rgb);
    }
    const movement = [];
    for (const [actionIndex, action] of composition.scene.actions.entries()) {
      if (action.type !== "move" && action.type !== "escort") continue;
      const before = officeState(composition.scene, action.start);
      const transfers = [{ actor: action.actor, start: action.start, duration: action.duration, seat: action.seat },
        ...(action.type === "escort" ? [{ actor: action.companion, start: action.start + 0.2, duration: action.duration - 0.2, seat: action.companionSeat }] : [])];
      for (const fraction of [0.25, 0.5, 0.75]) {
        const time = Math.ceil((action.start + action.duration * fraction) * requirements.fps) / requirements.fps;
        const png = join(review, `movement-${actionIndex}-${fraction}.png`), rgb = png.replace(/\.png$/, ".rgb");
        await this.ffmpeg(["-ss", String(time), "-i", output, "-frames:v", "1", png, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", rgb], signal);
        const pixels = await readFile(rgb), positions = [];
        for (const transfer of transfers) {
          const progress = Math.max(0, Math.min(1, (time - transfer.start - 0.3) / (transfer.duration - 0.65)));
          const eased = progress < 0.5 ? 2 * progress ** 2 : 1 - (-2 * progress + 2) ** 2 / 2;
          const destination = seats[action.to][transfer.seat];
          const expectedX = before.positions[transfer.actor] + (destination - before.positions[transfer.actor]) * eased;
          const target = colors[transfer.actor];
          let count = 0, xSum = 0;
          for (let y = 390; y < 555; y++) for (let x = 70; x < 1240; x++) {
            const offset = (y * 1280 + x) * 3;
            if (target.reduce((sum, value, channel) => sum + (pixels[offset + channel]! - value) ** 2, 0) < 28 ** 2) {
              count++; xSum += x;
            }
          }
          assert.ok(count > 120, `${transfer.actor} disappears during transfer at ${time}s`);
          const x = xSum / count;
          assert.ok(Math.abs(x - expectedX) < 38, `${transfer.actor} follows the wrong path at ${time}s: ${x} instead of ${expectedX}`);
          positions.push({ actor: transfer.actor, expectedX, x });
        }
        movement.push({ actionIndex, time, positions, image: png });
        await rm(rgb);
      }
    }
    return { sceneStateChecksPassed: true, decodedCharacterPositionsPassed: true, checks, movement };
  }
}
