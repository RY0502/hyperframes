import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import { CompositionBuilder, validateOutput } from "./composition.js";
import type { Config } from "./config.js";
import { AppError, errorMessage } from "./errors.js";
import { Hyperframes } from "./hyperframes.js";
import { probeMedia, validateMedia, writeJson } from "./media.js";
import type { Composition, Output } from "./schema.js";
import { type Job, type JobInput, Store } from "./store.js";
import { VideoAgent } from "./agent.js";
import { contractIssues, validateRequirements, validateRequestContract } from "./requirements.js";
import type { OutputVerifier } from "./verification.js";
import { writeAtomicJson } from "./filesystem.js";

export async function listFiles(directory: string): Promise<string[]> {
  const result: string[] = [];
  async function walk(path: string) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) result.push(relative(directory, child).split("\\").join("/"));
    }
  }
  await walk(directory);
  return result.sort();
}

export class Jobs {
  private active?: { id: string; controller: AbortController };
  private draining?: Promise<void>;
  private stopped = false;
  private started = false;
  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly hyperframes: Hyperframes,
    private readonly builder: CompositionBuilder,
    private readonly agent: VideoAgent,
    private readonly logger: Pick<FastifyBaseLogger, "error" | "info">,
    private readonly verifier: OutputVerifier,
  ) {}
  start() {
    if (this.started) return;
    this.started = true;
    this.store.recover();
    this.wake();
  }
  submit(input: JobInput): Job {
    this.validateInput(input);
    const job = this.store.createJob(input);
    this.wake();
    return job;
  }
  retry(id: string): Job {
    const job = this.store.getJob(id);
    if (job.status !== "failed" && job.status !== "cancelled") throw new AppError(409, `Cannot retry a ${job.status} job`);
    this.validateInput(this.store.getInput(id));
    this.store.updateJob(id, "queued", "retrying");
    this.wake();
    return this.store.getJob(id);
  }
  private validateInput(input: JobInput) {
    if (this.stopped) throw new AppError(503, "Server is shutting down");
    if (this.store.pendingCount() >= this.config.MAX_QUEUED_JOBS) throw new AppError(429, "Render queue is full");
    if (input.kind === "native") {
      if (!this.config.ENABLE_NATIVE_HTML) throw new AppError(403, "Trusted native rendering requires ENABLE_NATIVE_HTML=true");
      input.request.assets.forEach((asset) => this.store.getAsset(asset.assetId));
    } else if (input.kind === "render") {
      if (input.request.composition.duration > this.config.MAX_DURATION_SECONDS) throw new AppError(422, "Composition exceeds MAX_DURATION_SECONDS");
      validateOutput(input.request.output, input.request.composition.duration);
      validateMedia(input.request.composition, this.store);
      if (input.request.requirements) {
        validateRequirements(input.request.requirements, this.store);
        const issues = contractIssues(input.request.composition, input.request.requirements);
        if (issues.length) throw new AppError(422, issues.join("; "));
        if (input.request.output.format !== "mp4" || input.request.output.start !== undefined || input.request.output.end !== undefined) throw new AppError(422, "Strict verification requires full-range MP4");
      }
    } else {
      if (input.request.duration > this.config.MAX_DURATION_SECONDS) throw new AppError(422, "Agent duration exceeds MAX_DURATION_SECONDS");
      validateOutput(input.request.output, input.request.duration);
      input.request.assetIds.forEach((id) => this.store.getAsset(id));
      validateRequestContract(input.request, this.store);
      if (input.request.reviewVisuals && !input.request.requirements) throw new AppError(422, "Visual review requires a confirmed requirements contract");
      this.agent.check({ images: input.request.generateImages, speech: input.request.narrate });
    }
  }
  cancel(id: string): Job {
    const job = this.store.getJob(id);
    if (job.status !== "queued" && job.status !== "running") throw new AppError(409, `Cannot cancel a ${job.status} job`);
    this.store.updateJob(id, "cancelled", "cancelled");
    if (this.active?.id === id) this.active.controller.abort(new Error("Job cancelled"));
    return this.store.getJob(id);
  }
  async stop() {
    this.stopped = true;
    this.active?.controller.abort(new Error("Server shutting down; job will resume on restart"));
    await this.draining;
  }
  private wake() {
    if (this.draining || this.stopped || !this.started) return;
    this.draining = this.drain().catch((error: unknown) => {
      this.logger.error({ err: error }, "Render queue failed");
    }).finally(() => {
      this.draining = undefined;
      if (!this.stopped && this.store.nextQueued()) this.wake();
    });
  }
  private async drain() {
    while (!this.stopped) {
      const job = this.store.nextQueued();
      if (!job) break;
      const controller = new AbortController();
      this.active = { id: job.id, controller };
      this.store.updateJob(job.id, "running", "preparing");
      try {
        const path = await this.execute(job.id, controller.signal);
        controller.signal.throwIfAborted();
        this.store.updateJob(job.id, "succeeded", "completed", null, path);
        this.logger.info({ jobId: job.id }, "Video render completed");
      } catch (error) {
        if (this.store.getJob(job.id).status === "cancelled") {
          this.logger.info({ jobId: job.id }, "Job cancelled");
        } else if (this.stopped) {
          this.store.updateJob(job.id, "queued", "interrupted", errorMessage(error));
        } else {
          this.store.updateJob(job.id, "failed", "failed", errorMessage(error));
          this.logger.error({ err: error, jobId: job.id }, "Video job failed");
        }
      } finally {
        this.active = undefined;
      }
    }
  }
  private phase(id: string, phase: string, signal: AbortSignal) {
    signal.throwIfAborted();
    this.store.updateJob(id, "running", phase);
  }
  private async execute(id: string, signal: AbortSignal): Promise<string> {
    const input = this.store.getInput(id);
    const jobDir = join(this.store.root, "jobs", id);
    const directory = join(jobDir, "composition");
    const artifacts = join(jobDir, "artifacts");
    await mkdir(jobDir, { recursive: true });
    await rm(directory, { recursive: true, force: true });
    await rm(artifacts, { recursive: true, force: true });
    await mkdir(artifacts);
    const logPath = join(jobDir, "render.log");
    let composition: Composition | undefined;
    if (input.kind === "native") {
      await this.builder.native(input.request, directory, signal, logPath);
    } else {
      composition = input.kind === "agent"
        ? await this.agent.create(input.request, signal, (phase) => this.phase(id, phase, signal), id)
        : input.request.composition;
      this.store.savePlan(id, composition);
      this.phase(id, "building-composition", signal);
      await this.builder.build(composition, directory, signal, logPath);
    }
    this.phase(id, "checking-composition", signal);
    await this.hyperframes.command(["lint", "--json"], { cwd: directory, signal, logPath });
    const output = input.request.output;
    const multiFile = output.format === "png-sequence" || output.format === "hls";
    const outputPath = join(artifacts, multiFile ? output.format : `video.${output.format}`);
    const args = [
      "render", directory, "--output", outputPath, "--format", output.format,
      "--quality", output.quality, "--workers", String(this.config.RENDER_WORKERS),
      "--strict", "--no-best-effort", "--no-browser-gpu", "--quiet",
      "--refuse-outside-files",
    ];
    if (composition?.scene || composition?.effects?.length) args.push("--low-memory-mode", "--experimental-fast-capture=false");
    if (composition) args.push("--fps", String(composition.fps));
    if (output.gpu) args.push("--gpu");
    if (output.start !== undefined) args.push("--start", String(output.start));
    if (output.end !== undefined) args.push("--end", String(output.end));
    if (input.kind === "native" && Object.keys(input.request.variables).length) args.push("--variables", JSON.stringify(input.request.variables));
    this.phase(id, "rendering", signal);
    await this.hyperframes.command(args, { cwd: directory, signal, logPath });
    this.phase(id, "verifying-output", signal);
    await this.verify(outputPath, output, composition, signal);
    if (input.kind !== "native" && composition && input.request.requirements) {
      this.phase(id, "verifying-contract-output", signal);
      await this.verifier.verify(outputPath, composition, input.request.requirements, jobDir, signal,
        input.kind === "agent" && input.request.reviewVisuals);
    } else writeAtomicJson(join(jobDir, "verification.json"), {
      version: 1, passed: true, artifactChecksPassed: true, semanticVerification: "not-requested",
      limitations: ["No confirmed requirements supplied; artifact integrity does not prove prompt compliance."],
    });
    await writeJson(join(jobDir, "artifacts.json"), { files: await listFiles(artifacts) });
    return outputPath;
  }
  private async verify(path: string, output: Output, composition: Composition | undefined, signal: AbortSignal) {
    const metadata = await stat(path);
    if (metadata.isDirectory()) {
      const files = await listFiles(path);
      if (!files.length) throw new Error("HyperFrames produced an empty output directory");
      if (output.format === "png-sequence" && composition) {
        const duration = (output.end ?? composition.duration) - (output.start ?? 0);
        const count = files.filter((name) => name.endsWith(".png")).length;
        if (Math.abs(count - Math.ceil(duration * composition.fps)) > 1) throw new Error(`Expected ${Math.ceil(duration * composition.fps)} frames, received ${count}`);
      }
      if (output.format === "hls" && !files.some((name) => name.endsWith(".m3u8"))) throw new Error("HLS output is missing its playlist");
      return;
    }
    if (metadata.size < 100) throw new Error("HyperFrames output is empty or truncated");
    const probe = await probeMedia(path, this.config, signal);
    const video = probe.streams.find((stream) => stream.codec_type === "video");
    if (!video) throw new Error("Rendered output contains no video stream");
    if (composition) {
      if (video.width !== composition.width || video.height !== composition.height) throw new Error("Rendered output has incorrect dimensions");
      const expected = (output.end ?? composition.duration) - (output.start ?? 0);
      const actual = Number(probe.format.duration ?? video.duration);
      if (!Number.isFinite(actual) || Math.abs(actual - expected) > Math.max(0.15, 1 / composition.fps)) {
        throw new Error(`Rendered duration ${actual}s does not match ${expected}s`);
      }
      const rangeStart = output.start ?? 0;
      const rangeEnd = output.end ?? composition.duration;
      const sound = [...composition.audio, ...composition.clips.filter((clip) => clip.type === "video" && clip.includeAudio)]
        .some((clip) => clip.start < rangeEnd && clip.start + clip.duration > rangeStart && "volume" in clip && clip.volume > 0);
      if (output.format !== "gif" && sound && !probe.streams.some((stream) => stream.codec_type === "audio")) {
        throw new Error("Requested audio is missing from the rendered video");
      }
    }
  }
}
