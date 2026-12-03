import { z } from "zod";
import { requirementsSchema } from "./requirements-schema.js";
import { officeSceneSchema } from "./scene-schema.js";
import { customEffectSchema, customEffectIssues, effectLimits } from "./effects-schema.js";

const seconds = z.number().finite().nonnegative();
const duration = z.number().finite().positive();
const color = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const jsonObject = z.record(z.string(), z.json());
const motion = z.enum([
  "none", "fade", "slide-left", "slide-right", "slide-up", "slide-down",
  "zoom-in", "zoom-out", "ken-burns", "rotate",
]);

const timing = {
  id,
  start: seconds,
  duration,
  track: z.number().int().nonnegative().max(100).default(0),
};
const visual = {
  ...timing,
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  width: z.number().positive().max(8192).optional(),
  height: z.number().positive().max(8192).optional(),
  opacity: z.number().min(0).max(1).default(1),
  rotation: z.number().finite().default(0),
  fit: z.enum(["cover", "contain", "fill"]).default("cover"),
  motion: motion.default("none"),
  fadeIn: seconds.default(0),
  fadeOut: seconds.default(0),
};
const media = {
  ...visual,
  assetId: z.uuid(),
  // The exact native contract is checked by HyperFrames media-treatment.
  treatment: jsonObject.optional(),
};
export const clipSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("image"), ...media }).strict(),
  z.object({
    type: z.literal("video"), ...media,
    sourceStart: seconds.default(0),
    playbackRate: z.number().min(0.1).max(10).default(1),
    includeAudio: z.boolean().default(false),
    volume: z.number().min(0).max(3.98).default(1),
  }).strict(),
  z.object({
    type: z.literal("text"), ...visual,
    text: z.string().min(1).max(10000),
    fontSize: z.number().min(8).max(1000).default(64),
    fontFamily: z.enum(["Inter", "Montserrat", "Poppins", "Roboto", "Oswald", "Space Mono"]).default("Inter"),
    fontWeight: z.enum(["400", "700", "900"]).default("700"),
    color: color.default("#ffffff"),
    align: z.enum(["left", "center", "right"]).default("center"),
    background: color.optional(),
  }).strict(),
  z.object({
    type: z.literal("shape"), ...visual,
    shape: z.enum(["rectangle", "ellipse"]).default("rectangle"),
    color: color.default("#ffffff"),
    borderRadius: seconds.default(0),
  }).strict(),
]);

export const audioSchema = z.object({
  ...timing,
  assetId: z.uuid(),
  sourceStart: seconds.default(0),
  // Source end is in source seconds; duration is timeline seconds.
  sourceEnd: duration.optional(),
  playbackRate: z.number().min(0.1).max(10).default(1),
  volume: z.number().min(0).max(3.98).default(1),
  fadeIn: seconds.default(0),
  fadeOut: seconds.default(0),
}).strict();

export const outputSchema = z.object({
  format: z.enum(["mp4", "webm", "mov", "gif", "png-sequence", "hls"]).default("mp4"),
  quality: z.enum(["draft", "standard", "high"]).default("standard"),
  gpu: z.boolean().default(false),
  start: seconds.optional(),
  end: duration.optional(),
}).strict();

export const compositionSchema = z.object({
  title: z.string().min(1).max(200).default("Untitled video"),
  width: z.number().int().min(64).max(4096).refine((n) => n % 2 === 0, "Width must be even").default(1920),
  height: z.number().int().min(64).max(4096).refine((n) => n % 2 === 0, "Height must be even").default(1080),
  fps: z.number().int().min(1).max(120).default(30),
  duration,
  background: color.default("#101827"),
  clips: z.array(clipSchema).max(500),
  audio: z.array(audioSchema).max(200).default([]),
  scene: officeSceneSchema.optional(),
  effects: z.array(customEffectSchema).max(effectLimits.effects).optional(),
}).strict().superRefine((value, ctx) => {
  for (const message of customEffectIssues(value)) ctx.addIssue({ code: "custom", path: ["effects"], message });
  if (!value.clips.length && !value.scene) ctx.addIssue({ code: "custom", path: ["clips"], message: "At least one clip or a supported scene is required" });
  if (value.scene && (value.width !== 1280 || value.height !== 720)) ctx.addIssue({ code: "custom", path: ["scene"], message: "office-v1 requires 1280x720" });
  const ids = new Set<string>();
  for (const [kind, clips] of [["clips", value.clips], ["audio", value.audio]] as const) {
    clips.forEach((clip, i) => {
      const issue = (message: string) => ctx.addIssue({ code: "custom", path: [kind, i], message });
      if (ids.has(clip.id) || clip.id === "main" || clip.id.startsWith("hf-")) {
        issue("Clip IDs must be unique and cannot use main or the reserved hf- prefix");
      }
      ids.add(clip.id);
      if (clip.start + clip.duration > value.duration + 1e-6) issue("Clip extends past composition duration");
      if (clip.fadeIn + clip.fadeOut > clip.duration) issue("Fades cannot exceed clip duration");
      if ("sourceEnd" in clip && clip.sourceEnd !== undefined) {
        if (clip.sourceEnd <= clip.sourceStart) issue("sourceEnd must be greater than sourceStart");
        if (Math.abs((clip.sourceEnd - clip.sourceStart) / clip.playbackRate - clip.duration) > 1e-6) {
          issue("duration must equal (sourceEnd - sourceStart) / playbackRate");
        }
      }
    });
  }
});

export const renderRequestSchema = z.object({
  composition: compositionSchema,
  requirements: requirementsSchema.optional(),
  output: outputSchema.default({ format: "mp4", quality: "standard", gpu: false }),
}).strict();

const portableFilename = (name: string) => !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name);
const nativePath = z.string().max(200).regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(html|js|mjs|css|json)$/)
  .refine((name) => !name.split("/").some((part) => part === "." || part === ".."))
  .refine((name) => name.split("/").every(portableFilename), "Windows device names are not valid filenames")
  .refine((name) => !/^(assets|lib)\//i.test(name));
export const nativeRequestSchema = z.object({
  files: z.record(nativePath, z.string().max(2_000_000)),
  assets: z.array(z.object({
    assetId: z.uuid(),
    name: z.string().regex(/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/).refine(portableFilename, "Windows device names are not valid filenames"),
  }).strict()).max(200).default([]),
  output: outputSchema.default({ format: "mp4", quality: "standard", gpu: false }),
  variables: jsonObject.default({}),
  registryItems: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/)).max(30).default([]),
}).strict().superRefine((value, ctx) => {
  if (!value.files["index.html"]) ctx.addIssue({ code: "custom", message: "files must include index.html" });
  if (Object.keys(value.files).length > 100) ctx.addIssue({ code: "custom", message: "At most 100 composition files" });
  if (new Set(Object.keys(value.files).map((name) => name.toLowerCase())).size !== Object.keys(value.files).length) {
    ctx.addIssue({ code: "custom", message: "Native file paths must be unique ignoring case" });
  }
  if (new Set(value.assets.map((asset) => asset.name.toLowerCase())).size !== value.assets.length) {
    ctx.addIssue({ code: "custom", message: "Native asset names must be unique ignoring case" });
  }
});

export const agentRequestSchema = z.object({
  prompt: z.string().min(1).max(20000),
  assetIds: z.array(z.uuid()).max(100).default([]),
  duration: duration.max(600).default(10),
  width: z.number().int().min(64).max(4096).refine((n) => n % 2 === 0).default(1920),
  height: z.number().int().min(64).max(4096).refine((n) => n % 2 === 0).default(1080),
  fps: z.number().int().min(1).max(120).default(30),
  generateImages: z.boolean().default(false),
  narrate: z.boolean().default(false),
  requirements: requirementsSchema.optional(),
  analyzeAssets: z.boolean().default(false),
  reviewVisuals: z.boolean().default(false),
  enableCustomEffects: z.boolean().default(false),
  output: outputSchema.default({ format: "mp4", quality: "standard", gpu: false }),
}).strict();

export type Composition = z.infer<typeof compositionSchema>;
export type Clip = Composition["clips"][number];
export type Output = z.infer<typeof outputSchema>;
export type RenderRequest = z.infer<typeof renderRequestSchema>;
export type NativeRequest = z.infer<typeof nativeRequestSchema>;
export type AgentRequest = z.infer<typeof agentRequestSchema>;
