import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AiProvider } from "./ai.js";
import { AppError } from "./errors.js";
import { readJson, writeAtomicJson } from "./filesystem.js";
import { requirementsSchema, type Requirements } from "./requirements-schema.js";
import { type AgentRequest, type Composition } from "./schema.js";
import { sceneIssues } from "./scenes.js";
import type { Store } from "./store.js";

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6;
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return JSON.stringify(value.map(canonical).sort());
  if (value && typeof value === "object") return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])));
  return JSON.stringify(value);
};
export function requirementsHash(requirements: Requirements) {
  return createHash("sha256").update(canonical(requirements)).digest("hex");
}
export function validateRequirements(requirements: Requirements, store: Store): void {
  const errors: string[] = [];
  for (const clip of requirements.audio) {
    const asset = store.getAsset(clip.assetId);
    if (clip.start + clip.duration > requirements.duration + 1e-6) errors.push("Required clip extends past video duration");
    if (asset.kind !== "audio" && asset.kind !== "video") errors.push("Required audio references a non-audio asset");
    if (asset.duration === null || clip.sourceStart + clip.duration * clip.playbackRate > asset.duration + 0.025) errors.push("Required audio exceeds source duration");
    if (clip.fadeIn + clip.fadeOut > clip.duration) errors.push("Required audio fades exceed its duration");
  }
  if (requirements.kind === "slideshow") {
    let end = 0;
    for (const image of [...requirements.images].sort((a, b) => a.start - b.start)) {
      if (!close(image.start, end)) errors.push("Strict slideshow images must cover the timeline without gaps or overlaps");
      if (!close(image.start * requirements.fps, Math.round(image.start * requirements.fps)) ||
          !close(image.duration * requirements.fps, Math.round(image.duration * requirements.fps))) errors.push("Strict image cuts must fall on frame boundaries");
      const asset = store.getAsset(image.assetId);
      if (asset.kind !== "image") errors.push("Required image references a non-image asset");
      if (asset.width !== requirements.width || asset.height !== requirements.height) errors.push("Unchanged slideshow images must match output dimensions; resize inputs explicitly");
      end = image.start + image.duration;
    }
    if (!close(end, requirements.duration)) errors.push("Strict slideshow must cover the full duration");
  } else {
    if (requirements.width !== 1280 || requirements.height !== 720) errors.push("office-v1 requires 1280x720");
    errors.push(...sceneIssues(requirements.scene, requirements.duration, requirements.checks));
    for (const action of requirements.scene.actions) if (action.type === "phone") {
      if (!requirements.audio.some((clip) => close(clip.start, action.start) && clip.duration <= action.duration)) {
        errors.push("Phone action requires supplied audio starting at the same time and fitting its duration");
      }
    }
  }
  if (errors.length) throw new AppError(422, errors.join("; "));
}
export function contractIssues(composition: Composition, requirements: Requirements): string[] {
  const issues: string[] = [];
  if (composition.effects?.length) issues.push("Confirmed contracts prohibit custom effects; use an uncontracted render for creative effects");
  for (const key of ["width", "height", "fps", "duration"] as const) {
    if (!close(composition[key], requirements[key])) issues.push(`Contract ${key} must equal ${requirements[key]}`);
  }
  const remaining = [...composition.audio];
  for (const expected of requirements.audio) {
    const index = remaining.findIndex((actual) => Object.entries(expected).every(([key, value]) => {
      const field = actual[key as keyof typeof actual];
      return typeof value === "number" && typeof field === "number" ? close(value, field) : value === field;
    }));
    if (index < 0) issues.push(`Missing exact required audio ${expected.assetId} at video ${expected.start}s from source ${expected.sourceStart}s for ${expected.duration}s, gain ${expected.volume}`);
    else remaining.splice(index, 1);
  }
  if (remaining.length) issues.push("Contract prohibits extra or mismatched audio clips");
  if (requirements.kind === "slideshow") {
    if (composition.scene) issues.push("Slideshow contract prohibits native scenes");
    if (composition.clips.length !== requirements.images.length) issues.push("Contract requires exactly the supplied image clips and no other visuals");
    for (const expected of requirements.images) {
      const actual = composition.clips.find((clip) => close(clip.start, expected.start));
      if (actual?.type !== "image" || actual.assetId !== expected.assetId || !close(actual.duration, expected.duration)) {
        issues.push(`Required image ${expected.assetId} at ${expected.start}s for ${expected.duration}s`);
      } else if (actual.motion !== "none" || actual.fadeIn || actual.fadeOut || actual.x || actual.y || actual.rotation ||
          actual.opacity !== 1 || actual.treatment || (actual.width ?? composition.width) !== requirements.width ||
          (actual.height ?? composition.height) !== requirements.height) issues.push("Contract requires unchanged full-screen images without effects, motion or fades");
    }
  } else {
    if (!composition.scene || canonical(composition.scene) !== canonical(requirements.scene)) issues.push("Scene actions must exactly match the confirmed action contract");
    if (composition.clips.some((clip) => clip.type !== "text")) issues.push("office-v1 permits additional captions only");
  }
  return issues;
}
export function validateRequestContract(request: AgentRequest, store: Store) {
  if (!request.requirements) return;
  if (request.enableCustomEffects) throw new AppError(422, "Confirmed slideshow/office contracts prohibit custom effects; disable enableCustomEffects");
  validateRequirements(request.requirements, store);
  for (const key of ["width", "height", "fps", "duration"] as const) {
    if (request[key] !== request.requirements[key]) throw new AppError(422, `Request ${key} disagrees with confirmed requirements`);
  }
  if (request.generateImages || request.narrate) throw new AppError(422, "Strict contracts use resolved supplied assets; generate and approve media before confirming their timings");
  const ids = [...request.requirements.audio, ...(request.requirements.kind === "slideshow" ? request.requirements.images : [])].map((clip) => clip.assetId);
  if (ids.some((id) => !request.assetIds.includes(id))) throw new AppError(422, "Every contracted asset must be included in assetIds");
  if (request.output.format !== "mp4" || request.output.start !== undefined || request.output.end !== undefined) {
    throw new AppError(422, "Strict decoded verification currently requires a full-range MP4 output");
  }
}

const draftSchema = z.object({
  requirements: requirementsSchema,
  ambiguities: z.array(z.string().min(1).max(1000)).max(30),
}).strict();
const documentSchema = z.object({
  id: z.uuid(), status: z.enum(["draft", "confirmed"]), prompt: z.string(),
  requirements: requirementsSchema, ambiguities: z.array(z.string()), hash: z.string(),
});
export class RequirementService {
  constructor(private readonly provider: AiProvider, private readonly store: Store) {}
  get(id: string) {
    z.uuid().parse(id);
    const path = join(this.store.root, "requirements", id, "requirements.json");
    if (!existsSync(path)) throw new AppError(404, "Requirements draft not found");
    return documentSchema.parse(readJson(path));
  }
  async extract(request: AgentRequest, signal?: AbortSignal) {
    const availableAssets = request.assetIds.map((id) => { const { path: _path, ...asset } = this.store.getAsset(id); return asset; });
    const schema = z.toJSONSchema(draftSchema, { io: "input" });
    let feedback = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await this.provider.complete(
        `Extract hard video requirements, not creative guesses. Return ONLY JSON matching ${JSON.stringify(schema)}.
Use supplied asset UUIDs. List every ambiguity, missing timing, unsupported action or contradiction in ambiguities.
slideshow means unchanged full-screen images and exact supplied audio; office means office-v1 actions and explicit state checks.
Do not claim uncertain details are user-approved. This is a DRAFT that requires user confirmation.`,
        JSON.stringify({ ...request, availableAssets, validationFeedback: feedback }), signal,
      );
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        feedback = error.message; continue;
      }
      const result = draftSchema.safeParse(parsed);
      if (!result.success) { feedback = JSON.stringify(result.error.issues); continue; }
      const id = randomUUID();
      const document = { id, status: "draft", prompt: request.prompt, ...result.data, hash: requirementsHash(result.data.requirements) };
      writeAtomicJson(join(this.store.root, "requirements", id, "requirements.json"), document);
      return documentSchema.parse(document);
    }
    throw new AppError(502, `Could not extract a requirements draft: ${feedback}`);
  }
  confirm(id: string, requirements: Requirements, expectedHash: string) {
    const draft = this.get(id);
    if (draft.hash !== expectedHash) throw new AppError(409, "Requirements changed; reload before confirming");
    validateRequirements(requirements, this.store);
    const document = documentSchema.parse({ ...draft, status: "confirmed", requirements, ambiguities: [], hash: requirementsHash(requirements) });
    writeAtomicJson(join(this.store.root, "requirements", id, "requirements.json"), document);
    return document;
  }
}
