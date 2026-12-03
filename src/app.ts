import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { z, ZodError } from "zod";
import { VideoAgent } from "./agent.js";
import { CompositionBuilder } from "./composition.js";
import { loadConfig, type Config } from "./config.js";
import { AppError } from "./errors.js";
import { Hyperframes } from "./hyperframes.js";
import { Jobs, listFiles } from "./jobs.js";
import { Media } from "./media.js";
import type { AiProvider } from "./ai.js";
import { FrameworkProvider } from "./framework-provider.js";
import { agentRequestSchema, nativeRequestSchema, renderRequestSchema } from "./schema.js";
import { type Job, Store } from "./store.js";
import { AssetAnalyzer } from "./analysis.js";
import { RequirementService } from "./requirements.js";
import { requirementsSchema } from "./requirements-schema.js";
import { OutputVerifier } from "./verification.js";
import { customEffectCatalog, customEffectSchema } from "./effects-schema.js";

function publicJob(job: Job) {
  const { outputPath, ...rest } = job;
  return {
    ...rest, statusUrl: `/v1/jobs/${job.id}`,
    ...(job.status === "succeeded" && outputPath ? {
      artifactsUrl: `/v1/jobs/${job.id}/artifacts`,
      downloadUrl: `/v1/jobs/${job.id}/download`,
    } : {}),
  };
}
const idParams = z.object({ id: z.uuid() });
const contentTypes: Record<string, string> = {
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".gif": "image/gif",
  ".png": "image/png", ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".json": "application/json",
};

export async function createApp(options: { config?: Config; provider?: AiProvider; logger?: boolean; startJobs?: boolean } = {}) {
  const config = options.config ?? loadConfig();
  const app = Fastify({
    logger: options.logger === false ? false : { redact: ["req.headers.authorization", "req.headers.x-api-key"] },
    bodyLimit: 10 * 1024 * 1024,
  });
  const store = new Store(config.DATA_DIR);
  const media = new Media(config, store);
  const hyperframes = new Hyperframes(config);
  const provider = options.provider ?? new FrameworkProvider(config);
  const analyzer = new AssetAnalyzer(config, store, provider);
  const requirementService = new RequirementService(provider, store);
  const verifier = new OutputVerifier(config, store, analyzer);
  const agent = new VideoAgent(provider, store, media, analyzer);
  const builder = new CompositionBuilder(store, hyperframes);
  const jobs = new Jobs(config, store, hyperframes, builder, agent, app.log, verifier);
  await app.register(multipart, { limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 0 } });
  app.addHook("onRequest", async (request) => {
    if (!config.API_KEY || request.url.split("?")[0] === "/health") return;
    const header = request.headers.authorization;
    const supplied = header?.startsWith("Bearer ") ? header.slice(7) : "";
    const expected = Buffer.from(config.API_KEY);
    const actual = Buffer.from(supplied);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new AppError(401, "A valid Bearer API key is required");
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(422).send({ error: "Invalid request", issues: error.issues });
    }
    if (error instanceof AppError) return reply.code(error.statusCode).send({ error: error.message });
    request.log.error({ err: error }, "Request failed");
    const known = z.object({ statusCode: z.number().optional(), message: z.string() }).safeParse(error);
    const status = known.success && known.data.statusCode && known.data.statusCode >= 400 && known.data.statusCode < 500
      ? known.data.statusCode : 500;
    return reply.code(status).send({ error: status < 500 && known.success ? known.data.message : "Internal server error; inspect server logs" });
  });
  app.get("/health", async () => ({ status: "ok", service: "hyperframes-video-api" }));
  app.get("/v1/capabilities", async () => ({
    renderer: "HyperFrames 0.10.2",
    formats: ["mp4", "webm", "mov", "gif", "png-sequence", "hls"],
    effectsUrl: "/v1/effects", catalogUrl: "/v1/catalog",
    customEffectsUrl: "/v1/custom-effects",
    motion: ["none", "fade", "slide-left", "slide-right", "slide-up", "slide-down", "zoom-in", "zoom-out", "ken-burns", "rotate"],
    nativeHtmlEnabled: config.ENABLE_NATIVE_HTML,
    ai: provider.capabilities?.() ?? { provider: "custom", planner: true, images: true, narration: true },
    stateStorage: "filesystem",
    strictContracts: ["slideshow", "office"],
    sceneTemplates: ["office-v1"],
    visualAnalysis: Boolean(provider.vision),
    audioAnalysis: "signal-energy-only; no transcription",
    providerSelection: { text: config.AI_TEXT_PROVIDER, vision: config.AI_VISION_PROVIDER },
    limits: { maxDuration: config.MAX_DURATION_SECONDS, maxUploadMb: config.MAX_UPLOAD_MB },
  }));
  app.get("/v1/schema", async () => ({
    render: z.toJSONSchema(renderRequestSchema, { io: "input" }),
    native: z.toJSONSchema(nativeRequestSchema, { io: "input" }),
    agent: z.toJSONSchema(agentRequestSchema, { io: "input" }),
    requirements: z.toJSONSchema(requirementsSchema, { io: "input" }),
  }));
  let effects: Record<string, unknown> | undefined;
  app.get("/v1/effects", async () => effects ??= await hyperframes.effects());
  app.get("/v1/effects/:name", async (request) => {
    const { name } = z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]+$/) }).parse(request.params);
    return hyperframes.effectDetail(name);
  });
  app.get("/v1/custom-effects", async () => ({
    ...customEffectCatalog, schema: z.toJSONSchema(customEffectSchema, { io: "input" }),
  }));
  app.get("/v1/catalog", async (request) => {
    const { query } = z.object({ query: z.string().max(200).optional() }).parse(request.query);
    return hyperframes.catalog(query);
  });
  app.post("/v1/assets", async (request, reply) => {
    const file = await request.file();
    if (!file) throw new AppError(400, "Provide a multipart file");
    const asset = await media.upload(file.file, file.filename);
    const { path: _path, ...result } = asset;
    return reply.code(201).send(result);
  });
  app.get("/v1/assets/:id", async (request) => {
    const { id } = idParams.parse(request.params);
    const { path: _path, ...asset } = store.getAsset(id);
    return asset;
  });
  app.post("/v1/assets/:id/analyze", async (request) => analyzer.analyze(idParams.parse(request.params).id));
  app.post("/v1/requirements", async (request, reply) => {
    const input = agentRequestSchema.parse(request.body);
    if (input.requirements) throw new AppError(422, "Extraction expects a prompt without an existing requirements contract");
    const draft = await requirementService.extract(input);
    return reply.code(201).send(draft);
  });
  app.get("/v1/requirements/:id", async (request) => requirementService.get(idParams.parse(request.params).id));
  app.post("/v1/requirements/:id/confirm", async (request) => {
    const input = z.object({ requirements: requirementsSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(request.body);
    return requirementService.confirm(idParams.parse(request.params).id, input.requirements, input.expectedHash);
  });
  app.post("/v1/renders", async (request, reply) => {
    const job = jobs.submit({ kind: "render", request: renderRequestSchema.parse(request.body) });
    return reply.code(202).header("Location", `/v1/jobs/${job.id}`).send(publicJob(job));
  });
  app.post("/v1/native-renders", async (request, reply) => {
    const job = jobs.submit({ kind: "native", request: nativeRequestSchema.parse(request.body) });
    return reply.code(202).header("Location", `/v1/jobs/${job.id}`).send(publicJob(job));
  });
  app.post("/v1/agent/videos", async (request, reply) => {
    const job = jobs.submit({ kind: "agent", request: agentRequestSchema.parse(request.body) });
    return reply.code(202).header("Location", `/v1/jobs/${job.id}`).send(publicJob(job));
  });
  app.get("/v1/jobs", async (request) => {
    const { limit, offset } = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(20),
      offset: z.coerce.number().int().nonnegative().default(0),
    }).parse(request.query);
    return { jobs: store.listJobs(limit, offset).map(publicJob) };
  });
  app.get("/v1/jobs/:id", async (request) => publicJob(store.getJob(idParams.parse(request.params).id)));
  app.post("/v1/jobs/:id/cancel", async (request) => publicJob(jobs.cancel(idParams.parse(request.params).id)));
  app.post("/v1/jobs/:id/retry", async (request, reply) => {
    const job = jobs.retry(idParams.parse(request.params).id);
    return reply.code(202).header("Location", `/v1/jobs/${job.id}`).send(publicJob(job));
  });
  app.get("/v1/jobs/:id/plan", async (request) => store.getPlan(idParams.parse(request.params).id));
  app.get("/v1/jobs/:id/verification", async (request) => {
    const { id } = idParams.parse(request.params);
    store.getJob(id);
    try { return JSON.parse(await readFile(join(store.root, "jobs", id, "verification.json"), "utf8")) as unknown; }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new AppError(409, "Output verification is not available yet");
      throw error;
    }
  });
  app.get("/v1/jobs/:id/agent-state", async (request) => {
    const { id } = idParams.parse(request.params);
    const job = store.getJob(id);
    if (job.kind !== "agent") throw new AppError(409, "This is not an agent job");
    const path = join(store.root, "jobs", id, "agent-state.json");
    try { return JSON.parse(await readFile(path, "utf8")) as unknown; }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new AppError(409, "Agent checkpoint is not available yet");
      throw error;
    }
  });
  app.get("/v1/jobs/:id/log", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    store.getJob(id);
    const path = join(store.root, "jobs", id, "render.log");
    try { return reply.type("text/plain").send(await readFile(path, "utf8")); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new AppError(409, "Render log is not available yet");
      throw error;
    }
  });
  const outputJob = (id: string) => {
    const job = store.getJob(id);
    if (job.status !== "succeeded" || !job.outputPath) throw new AppError(409, "Output is only available for successful jobs");
    return job;
  };
  app.get("/v1/jobs/:id/artifacts", async (request) => {
    const { id } = idParams.parse(request.params);
    outputJob(id);
    const files = await listFiles(join(store.root, "jobs", id, "artifacts"));
    return { files: files.map((name) => ({ name, url: `/v1/jobs/${id}/artifacts/${name}` })) };
  });
  app.get("/v1/jobs/:id/artifacts/*", async (request, reply) => {
    const params = z.object({ id: z.uuid(), "*": z.string().min(1) }).parse(request.params);
    outputJob(params.id);
    const root = join(store.root, "jobs", params.id, "artifacts");
    const path = resolve(root, params["*"]);
    if (!path.startsWith(`${root}${sep}`)) throw new AppError(403, "Invalid artifact path");
    try {
      if (!(await stat(path)).isFile()) throw new AppError(404, "Artifact not found");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new AppError(404, "Artifact not found");
      throw error;
    }
    return reply.type(contentTypes[extname(path)] ?? "application/octet-stream").send(createReadStream(path));
  });
  app.get("/v1/jobs/:id/download", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const job = outputJob(id);
    const path = job.outputPath!;
    if ((await stat(path)).isDirectory()) throw new AppError(409, "This output is multi-file; download the files from artifactsUrl");
    return reply.header("Content-Disposition", `attachment; filename="video-${id}${extname(path)}"`)
      .type(contentTypes[extname(path)] ?? "application/octet-stream").send(createReadStream(path));
  });
  app.addHook("onClose", async () => { await jobs.stop(); store.close(); });
  if (options.startJobs !== false) jobs.start();
  return { app, store, media, jobs, agent, config, analyzer, requirementService, verifier };
}
