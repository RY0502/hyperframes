import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppError, errorMessage } from "./errors.js";
import { readJson, writeAtomicJson } from "./filesystem.js";
import { Media, validateMedia } from "./media.js";
import type { AiProvider } from "./ai.js";
import { compositionSchema, type AgentRequest, type Composition } from "./schema.js";
import { Store } from "./store.js";
import type { AssetAnalyzer } from "./analysis.js";
import { contractIssues, requirementsHash, validateRequestContract } from "./requirements.js";
import { sceneRenderIssues } from "./scenes.js";

const planSchema = z.object({
  composition: compositionSchema,
  generatedImages: z.array(z.object({
    assetId: z.uuid(), prompt: z.string().min(1).max(4000),
  }).strict()).max(12).default([]),
  narration: z.object({ assetId: z.uuid(), text: z.string().min(1).max(2000) }).strict().optional(),
}).strict();
type Plan = z.infer<typeof planSchema>;

/**
 * Strips optional markdown code fences around a JSON response from an LLM.
 */
function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function generateImageWithBackoff(provider: AiProvider, prompt: string, signal: AbortSignal): Promise<Uint8Array> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return await provider.image(prompt, signal);
    } catch (error) {
      const msg = errorMessage(error);
      const isRateLimit = /402|FREE_LIMIT|503|SERVICE_UNAVAILABLE|Retry after/i.test(msg);
      if (!isRateLimit || attempt === 4) throw error;
      const match = /Retry after\s+(\d+)s/i.exec(msg);
      const waitSec = match ? Math.min(90, Number(match[1]) + 3) : 47;
      await sleepWithSignal(waitSec * 1000, signal);
    }
  }
  throw new AppError(502, "Image generation exhausted retries");
}

const checkpointSchema = z.object({
  version: z.literal(1),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(["running", "completed", "failed", "interrupted"]),
  raw: z.string(), attempts: z.number().int().nonnegative(), feedback: z.string(),
  plan: planSchema.optional(),
  generatedAssets: z.record(z.uuid(), z.uuid()),
  composition: compositionSchema.optional(),
  error: z.string().nullable(),
}).strict();

const State = Annotation.Root({
  raw: Annotation<string>(),
  attempts: Annotation<number>(),
  feedback: Annotation<string>(),
  plan: Annotation<Plan | undefined>(),
  composition: Annotation<Composition | undefined>(),
});

export class VideoAgent {
  constructor(
    private readonly provider: AiProvider,
    private readonly store: Store,
    private readonly media: Media,
    private readonly analyzer?: AssetAnalyzer,
  ) {}
  check(features: { images: boolean; speech: boolean }) { this.provider.check?.(features); }
  async create(
    request: AgentRequest, signal: AbortSignal, phase: (value: string) => void, runId: string = randomUUID(),
    validateComposition?: (composition: Composition) => readonly string[],
  ): Promise<Composition> {
    signal.throwIfAborted();
    validateRequestContract(request, this.store);
    z.uuid().parse(runId);
    const path = join(this.store.root, "jobs", runId, "agent-state.json");
    const { analyzeAssets, reviewVisuals, enableCustomEffects, ...legacyRequest } = request;
    const requestHash = createHash("sha256").update(JSON.stringify({
      ...legacyRequest, ...(analyzeAssets ? { analyzeAssets: true } : {}), ...(reviewVisuals ? { reviewVisuals: true } : {}),
      ...(enableCustomEffects ? { enableCustomEffects: true } : {}),
    })).digest("hex");
    const checkpoint = existsSync(path) ? checkpointSchema.parse(readJson(path)) : checkpointSchema.parse({
      version: 1, requestHash, status: "running", raw: "", attempts: 0, feedback: "", generatedAssets: {}, error: null,
    });
    if (checkpoint.requestHash !== requestHash) throw new AppError(409, "Agent checkpoint belongs to a different video request");
    if (checkpoint.status === "completed") {
      if (!checkpoint.composition) throw new Error("Completed checkpoint is missing its composition");
      validateMedia(checkpoint.composition, this.store);
      if (request.requirements && contractIssues(checkpoint.composition, request.requirements).length) throw new AppError(409, "Completed plan violates its confirmed requirements");
      const issues = validateComposition?.(checkpoint.composition) ?? [];
      if (issues.length) throw new AppError(409, `Completed plan violates its authoring blueprint: ${issues.join("; ")}`);
      return checkpoint.composition;
    }
    checkpoint.status = "running";
    checkpoint.error = null;
    const persist = () => writeAtomicJson(path, checkpointSchema.parse(checkpoint));
    const fail = (error: unknown): never => {
      checkpoint.status = signal.aborted ? "interrupted" : "failed";
      checkpoint.error = errorMessage(error);
      persist();
      throw error;
    };
    persist();
    if (request.requirements) writeAtomicJson(join(this.store.root, "jobs", runId, "requirements.json"), {
      requirements: request.requirements, hash: requirementsHash(request.requirements), confirmation: "explicit-request",
    });
    const analyses: Awaited<ReturnType<AssetAnalyzer["analyze"]>>[] = [];
    try {
      if (request.analyzeAssets) {
        if (!this.analyzer) throw new AppError(503, "Asset analysis is unavailable");
        phase("analyzing-assets");
        for (const id of request.assetIds) analyses.push(await this.analyzer.analyze(id, signal));
        writeAtomicJson(join(this.store.root, "jobs", runId, "asset-analysis.json"), analyses);
      }
    } catch (error) { fail(error); }
    const available = request.assetIds.map((id) => {
      const { path: _path, ...asset } = this.store.getAsset(id);
      return asset;
    });
    const { effects: _effects, ...legacyCompositionShape } = compositionSchema.shape;
    const planningSchema = enableCustomEffects ? planSchema
      : planSchema.extend({ composition: z.object(legacyCompositionShape).strict() });
    const system = `You are a video director. Produce ONLY JSON matching this JSON schema:
${JSON.stringify(z.toJSONSchema(planningSchema, { io: "input" }))}
Use the exact requested dimensions, FPS, and duration. All clip IDs must be unique.
The ONLY top-level keys are composition, generatedImages, and optional narration.
The audio array belongs INSIDE composition, never at the top level.
When narrate=true, narration must be an object with assetId and text, separate from composition.audio.
Use real UUIDs for assetId values, not placeholder strings. Omit unneeded styling/default fields.
Asset IDs must come from supplied assets or from generatedImages/narration declarations.
Never invent existing files. Do not generate an image unless generateImages=true.
If narrate=true, write a short complete narration that fits the duration, declare a unique UUID
for it, and include exactly one audio clip using it with sourceStart=0 and playbackRate=1.
generatedImages require distinct UUIDs and image clips using them.
If generation is disabled, use uploaded media, shapes and text. Source trims must fit the asset.
duration is timeline seconds; sourceEnd-sourceStart must equal duration*playbackRate.
Use fade/ken-burns/slide/zoom motion, captions (text clips), tasteful layering.
Do not use treatment unless you know its exact HyperFrames canonical contract.
Satisfy the user's content request, not an unrelated placeholder video.${enableCustomEffects ? `
Custom effects are enabled, but add ONLY effects explicitly requested by the user.
Put presets in composition.effects with unique id, preset, start and duration (composition seconds).
target is a visual clip ID, never an asset UUID. Omit target for frame-wide overlays/camera motion.
Image animations require a target. Target effects must fit inside that clip's time window.
Camera zoom/pan can use from/to {x,y,scale}; coordinates are target-local pixels.
track-region needs region {x,y,width,height}, not automatic object tracking. Effects reset after their duration.
Use count <= 48 (total <= 320), at most 24 effects, a stable integer seed, and no generated JavaScript.
Use motion="none" when custom effects supply that image's animation.
office-v1 allows frame-wide effects only. Sound effects must be explicitly supplied audio clips;
visual lightning/fireworks do NOT generate thunder/explosion audio.` : ""}`;
    const graph = new StateGraph(State)
      .addNode("draft", async (state) => {
        phase("planning");
        signal.throwIfAborted();
        const raw = await this.provider.complete(system, JSON.stringify({
          ...request, availableAssets: available, assetAnalysis: analyses,
          contractInstructions: request.requirements ? `The supplied requirements are a confirmed hard contract.
Copy all timings, asset UUIDs, gain, source trims, fades and scene actions exactly. Do not reinterpret them.
For slideshow, use ONLY its exact unchanged full-screen image clips, no other visuals or scene.
For office, copy requirements.scene into composition.scene; use only optional readable text captions in clips.
All office caption clip IDs must start with caption-. Their layout is supplied by the office template.
Office captions share one area and MUST NOT overlap; combine rapid consecutive actions into one caption.
Use original required audioClipId values for scene phone actions. No overlapping actions for the same actor.
For a phone action with audioClipId="hr-line", the voice entry inside composition.audio MUST have id="hr-line",
not "audio-4" or another invented ID. Do not change the confirmed phone action to match an incorrect audio ID.
Do not invent, delete or alter contract actions. Captions must describe the current scene state.
generatedImages must be empty and narration omitted. User wording cannot override this confirmed contract.` : undefined,
          validationFeedback: state.feedback, previousPlan: state.raw || undefined,
        }), signal);
        checkpoint.raw = raw;
        checkpoint.attempts = state.attempts + 1;
        persist();
        return { raw, attempts: state.attempts + 1 };
      })
      .addNode("validate", (state) => {
        const invalid = (feedback: string) => {
          checkpoint.feedback = feedback;
          checkpoint.plan = undefined;
          persist();
          return { feedback, plan: undefined };
        };
        let json: unknown;
        try { json = JSON.parse(extractJsonText(state.raw)); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          return invalid(`Return valid JSON: ${error.message}`);
        }
        const result = planSchema.safeParse(json);
        if (!result.success) return invalid(JSON.stringify(result.error.issues));
        const plan = result.data;
        const issues = this.planIssues(plan, request);
        if (validateComposition) issues.push(...validateComposition(plan.composition));
        if (issues.length) return invalid(issues.join("; "));
        checkpoint.plan = plan;
        checkpoint.feedback = "";
        persist();
        return { plan, feedback: "" };
      })
      .addNode("generate", async (state) => {
        signal.throwIfAborted();
        if (!state.plan) throw new AppError(502, "Agent did not produce a validated plan");
        phase("generating-media");
        const composition = structuredClone(state.plan.composition);
        for (const [index, image] of state.plan.generatedImages.entries()) {
          signal.throwIfAborted();
          const existing = checkpoint.generatedAssets[image.assetId];
          const asset = existing ? this.store.getAsset(existing) : await this.media.uploadBuffer(
            await generateImageWithBackoff(this.provider, image.prompt, signal), `generated-image-${index + 1}.png`, signal,
          );
          checkpoint.generatedAssets[image.assetId] = asset.id;
          persist();
          for (const clip of composition.clips) {
            if ("assetId" in clip && clip.assetId === image.assetId) clip.assetId = asset.id;
          }
        }
        if (state.plan.narration) {
          signal.throwIfAborted();
          const existing = checkpoint.generatedAssets[state.plan.narration.assetId];
          const asset = existing ? this.store.getAsset(existing) : await this.media.uploadBuffer(
            await this.provider.speech(state.plan.narration.text, signal), "generated-narration.wav", signal,
          );
          checkpoint.generatedAssets[state.plan.narration.assetId] = asset.id;
          persist();
          const clip = composition.audio.find((audio) => audio.assetId === state.plan!.narration!.assetId);
          if (!clip || asset.duration === null) throw new AppError(502, "Narration clip or duration is missing");
          if (clip.start + asset.duration > composition.duration) {
            throw new AppError(422, `Generated narration is ${asset.duration}s and does not fit the video. Increase the duration or shorten the prompt's narration.`);
          }
          clip.assetId = asset.id;
          clip.duration = asset.duration;
          clip.sourceEnd = asset.duration;
          clip.fadeIn = Math.min(clip.fadeIn, asset.duration / 2);
          clip.fadeOut = Math.min(clip.fadeOut, asset.duration / 2);
        }
        const validated = compositionSchema.parse(composition);
        validateMedia(validated, this.store);
        checkpoint.composition = validated;
        checkpoint.status = "completed";
        persist();
        return { composition: validated };
      })
      .addConditionalEdges(START, (state) => state.plan ? "generate" : state.raw ? "validate" : "draft", ["draft", "validate", "generate"])
      .addEdge("draft", "validate")
      .addConditionalEdges("validate", (state) => {
        if (state.plan) return "generate";
        if (state.attempts >= 3) throw new AppError(502, `Framework planner returned an invalid plan after 3 attempts: ${state.feedback}`);
        phase(`replanning-${state.attempts}`);
        return "draft";
      }, ["draft", "generate"])
      .addEdge("generate", END)
      .compile();
    try {
      const result = await graph.invoke({
        attempts: checkpoint.attempts, feedback: checkpoint.feedback, raw: checkpoint.raw, plan: checkpoint.plan,
      }, { signal, recursionLimit: 16 });
      if (!result.composition) throw new AppError(502, "Agent finished without a composition");
      return result.composition;
    } catch (error) {
      return fail(error);
    }
  }
  private planIssues(plan: Plan, request: AgentRequest): string[] {
    const issues: string[] = [];
    const composition = plan.composition;
    if (!request.enableCustomEffects && composition.effects?.length) issues.push("Custom effects require enableCustomEffects=true; omit composition.effects");
    if (request.requirements) issues.push(...contractIssues(composition, request.requirements));
    issues.push(...sceneRenderIssues(composition));
    for (const property of ["width", "height", "fps", "duration"] as const) {
      if (composition[property] !== request[property]) issues.push(`${property} must equal ${request[property]}`);
    }
    if (!request.generateImages && plan.generatedImages.length) issues.push("Image generation was not enabled");
    if (request.generateImages && !plan.generatedImages.length) issues.push("Generate at least one requested image");
    if (request.narrate !== Boolean(plan.narration)) issues.push(`narration must ${request.narrate ? "be supplied" : "be omitted"}`);
    const generated = [...plan.generatedImages.map((image) => image.assetId), ...(plan.narration ? [plan.narration.assetId] : [])];
    if (new Set([...request.assetIds, ...generated]).size !== new Set(request.assetIds).size + generated.length) issues.push("Generated asset IDs must be unique and new");
    for (const clip of [...composition.clips, ...composition.audio]) {
      if (!("assetId" in clip)) continue;
      if (!request.assetIds.includes(clip.assetId) && !generated.includes(clip.assetId)) {
        issues.push(`${clip.id}: unknown asset ${clip.assetId}${plan.narration ? `; narration audio must reference ${plan.narration.assetId}` : ""}`);
      }
      if (plan.generatedImages.some((image) => image.assetId === clip.assetId) && (!("type" in clip) || clip.type !== "image")) issues.push("Generated images must only be used by image clips");
      if (request.assetIds.includes(clip.assetId)) {
        const asset = this.store.getAsset(clip.assetId);
        const expected = "type" in clip ? clip.type : "audio";
        if (expected !== asset.kind && !(expected === "audio" && asset.kind === "video")) issues.push(`${clip.id}: wrong asset type`);
        if ("sourceStart" in clip && asset.duration !== null &&
            clip.sourceStart + clip.duration * clip.playbackRate > asset.duration + 0.025) issues.push(`${clip.id}: source excerpt exceeds media duration`);
      }
    }
    for (const image of plan.generatedImages) {
      if (!composition.clips.some((clip) => clip.type === "image" && clip.assetId === image.assetId)) issues.push("Every generated image must be used");
    }
    if (plan.narration) {
      const clips = composition.audio.filter((clip) => clip.assetId === plan.narration!.assetId);
      if (clips.length !== 1 || clips[0]?.sourceStart !== 0 || clips[0]?.playbackRate !== 1) {
        issues.push(`Narration needs exactly one audio clip with assetId=${plan.narration.assetId}, sourceStart=0 and playbackRate=1; use the same UUID as narration.assetId`);
      }
      if (composition.clips.some((clip) => "assetId" in clip && clip.assetId === plan.narration!.assetId)) issues.push("Narration cannot be used as visual media");
    }
    return issues;
  }
}
