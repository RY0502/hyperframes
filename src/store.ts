import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError } from "./errors.js";
import { acquireStoreLock, readJson, writeAtomicJson } from "./filesystem.js";
import {
  agentRequestSchema, compositionSchema, nativeRequestSchema, renderRequestSchema,
  type AgentRequest, type Composition, type NativeRequest, type RenderRequest,
} from "./schema.js";

export const assetSchema = z.object({
  id: z.uuid(), name: z.string(), path: z.string(),
  kind: z.enum(["image", "video", "audio", "lut", "resource"]),
  duration: z.number().nonnegative().nullable(),
  width: z.number().nullable(), height: z.number().nullable(),
});
export type Asset = z.infer<typeof assetSchema>;

export const jobSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["render", "native", "agent"]),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  phase: z.string(),
  createdAt: z.string(), updatedAt: z.string(),
  error: z.string().nullable(),
  outputPath: z.string().nullable(),
});
export type Job = z.infer<typeof jobSchema>;
export type JobInput =
  | { kind: "render"; request: RenderRequest }
  | { kind: "native"; request: NativeRequest }
  | { kind: "agent"; request: AgentRequest };

const documentSchema = jobSchema.extend({ request: z.unknown(), order: z.number().int().nonnegative() });
type JobDocument = z.infer<typeof documentSchema>;

function parseInput(kind: Job["kind"], request: unknown): JobInput {
  switch (kind) {
    case "render": return { kind, request: renderRequestSchema.parse(request) };
    case "native": return { kind, request: nativeRequestSchema.parse(request) };
    case "agent": return { kind, request: agentRequestSchema.parse(request) };
  }
}

export class Store {
  private readonly assets = new Map<string, Asset>();
  private readonly jobs = new Map<string, JobDocument>();
  private readonly releaseLock: () => void;
  private closed = false;
  private nextOrder = 0;
  constructor(public readonly root: string) {
    mkdirSync(join(root, "assets"), { recursive: true });
    mkdirSync(join(root, "jobs"), { recursive: true });
    this.releaseLock = acquireStoreLock(join(root, ".store.lock"));
    try {
      this.migrateLegacy();
      for (const kind of ["assets", "jobs"] as const) {
        for (const entry of readdirSync(join(root, kind), { withFileTypes: true })) {
          if (!entry.isDirectory() || !z.uuid().safeParse(entry.name).success) continue;
          const path = join(root, kind, entry.name, kind === "assets" ? "asset.json" : "job.json");
          if (!existsSync(path)) continue;
          if (kind === "assets") {
            const asset = assetSchema.parse(readJson(path));
            if (asset.id !== entry.name) throw new Error(`Asset ID does not match its directory: ${path}`);
            this.assets.set(asset.id, asset);
          } else {
            const job = documentSchema.parse(readJson(path));
            if (job.id !== entry.name) throw new Error(`Job ID does not match its directory: ${path}`);
            parseInput(job.kind, job.request);
            this.jobs.set(job.id, job);
            this.nextOrder = Math.max(this.nextOrder, job.order + 1);
          }
        }
      }
    } catch (error) {
      this.releaseLock();
      throw error;
    }
  }
  close() {
    if (!this.closed) { this.releaseLock(); this.closed = true; }
  }
  private persistJob(job: JobDocument) {
    writeAtomicJson(join(this.root, "jobs", job.id, "job.json"), job);
    this.jobs.set(job.id, job);
  }
  addAsset(asset: Asset): Asset {
    const parsed = assetSchema.parse(asset);
    if (this.assets.has(parsed.id)) throw new AppError(409, `Asset ${parsed.id} already exists`);
    writeAtomicJson(join(this.root, "assets", parsed.id, "asset.json"), parsed);
    this.assets.set(parsed.id, parsed);
    return assetSchema.parse(parsed);
  }
  getAsset(id: string): Asset {
    const asset = this.assets.get(id);
    if (!asset) throw new AppError(404, `Asset ${id} not found`);
    return assetSchema.parse(asset);
  }
  createJob(input: JobInput): Job {
    const id = randomUUID();
    const now = new Date().toISOString();
    const validated = parseInput(input.kind, input.request);
    this.persistJob({
      id, kind: validated.kind, request: validated.request, order: this.nextOrder++,
      status: "queued", phase: "queued", createdAt: now, updatedAt: now, error: null, outputPath: null,
    });
    return this.getJob(id);
  }
  getJob(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new AppError(404, `Job ${id} not found`);
    return jobSchema.parse(job);
  }
  listJobs(limit = 20, offset = 0): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.order - a.order)
      .slice(offset, offset + limit).map((job) => jobSchema.parse(job));
  }
  pendingCount(): number {
    return [...this.jobs.values()].filter((job) => job.status === "queued" || job.status === "running").length;
  }
  nextQueued(): Job | undefined {
    const job = [...this.jobs.values()].filter((job) => job.status === "queued").sort((a, b) => a.order - b.order)[0];
    return job ? jobSchema.parse(job) : undefined;
  }
  getInput(id: string): JobInput {
    this.getJob(id);
    const job = this.jobs.get(id)!;
    return parseInput(job.kind, job.request);
  }
  updateJob(id: string, status: Job["status"], phase: string, error: string | null = null, outputPath: string | null = null) {
    this.getJob(id);
    this.persistJob(documentSchema.parse({ ...this.jobs.get(id)!, status, phase, error, outputPath, updatedAt: new Date().toISOString() }));
  }
  savePlan(id: string, plan: Composition) {
    this.getJob(id);
    writeAtomicJson(join(this.root, "jobs", id, "plan.json"), compositionSchema.parse(plan));
  }
  getPlan(id: string): Composition {
    this.getJob(id);
    const path = join(this.root, "jobs", id, "plan.json");
    if (!existsSync(path)) throw new AppError(409, "The video plan is not available yet");
    return compositionSchema.parse(readJson(path));
  }
  recover() {
    for (const job of this.jobs.values()) {
      if (job.status === "running") this.updateJob(job.id, "queued", "recovered");
    }
  }
  private migrateLegacy() {
    const path = join(this.root, "jobs.sqlite");
    const marker = join(this.root, ".filesystem-migration.json");
    if (!existsSync(path) || existsSync(marker)) return;
    // SQLite is opened read-only solely to preserve projects created by the previous version.
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      for (const row of db.prepare("SELECT * FROM assets").all()) {
        const asset = assetSchema.parse(row);
        const target = join(this.root, "assets", asset.id, "asset.json");
        if (!existsSync(target)) writeAtomicJson(target, asset);
      }
      for (const row of db.prepare("SELECT *, rowid AS jobOrder FROM jobs ORDER BY rowid").all()) {
        const legacy = jobSchema.extend({ request: z.string(), plan: z.string().nullable(), jobOrder: z.number() }).parse(row);
        const input = parseInput(legacy.kind, JSON.parse(legacy.request));
        const target = join(this.root, "jobs", legacy.id, "job.json");
        if (!existsSync(target)) writeAtomicJson(target, documentSchema.parse({ ...legacy, request: input.request, order: legacy.jobOrder }));
        const planPath = join(this.root, "jobs", legacy.id, "plan.json");
        if (legacy.plan && !existsSync(planPath)) writeAtomicJson(planPath, compositionSchema.parse(JSON.parse(legacy.plan)));
      }
      writeAtomicJson(marker, { version: 1, completedAt: new Date().toISOString() });
    } finally { db.close(); }
  }
}
