import { z } from "zod";

export const effectGroups = {
  lightning: ["lightning", "flash", "electric-outline", "sparks", "glowing-trail"],
  weather: ["rain", "snow", "clouds", "fog", "wind", "smoke"],
  celebration: ["confetti", "fireworks", "bubbles", "leaves", "glitter", "dust", "hearts"],
  comic: ["surprise-burst", "speed-lines", "sweat-drop", "question-mark", "anger-symbol", "squash-stretch", "freeze-frame"],
  camera: ["zoom", "pan", "shake", "whip-pan", "track-region", "push-in", "pull-out"],
  image: ["float", "bounce", "spin", "flip", "swing", "elastic", "photo-stack", "page-turn"],
} as const;

export const overlayPresets = [
  ...effectGroups.lightning, ...effectGroups.weather, ...effectGroups.celebration,
  "surprise-burst", "speed-lines", "sweat-drop", "question-mark", "anger-symbol",
] as const;
export const motionPresets = [
  ...effectGroups.camera, ...effectGroups.image, "squash-stretch", "freeze-frame",
] as const;
export const effectLimits = { effects: 24, particlesPerEffect: 48, totalParticles: 320 } as const;

const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const common = {
  id,
  start: z.number().finite().nonnegative(),
  duration: z.number().finite().positive(),
  target: id.optional(),
  intensity: z.number().min(0).max(1).default(0.6),
  seed: z.number().int().min(0).max(0xffffffff).default(1),
};
const pose = z.object({
  x: z.number().finite().min(-8192).max(8192).default(0),
  y: z.number().finite().min(-8192).max(8192).default(0),
  scale: z.number().min(0.1).max(5).default(1),
}).strict();
export const customEffectSchema = z.discriminatedUnion("preset", [
  z.object({
    ...common,
    preset: z.enum(overlayPresets),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    count: z.number().int().min(1).max(effectLimits.particlesPerEffect).default(16),
    position: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict().optional(),
  }).strict(),
  z.object({
    ...common,
    preset: z.enum(motionPresets),
    from: pose.optional(),
    to: pose.optional(),
    region: z.object({
      x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative(),
      width: z.number().finite().positive(), height: z.number().finite().positive(),
    }).strict().optional(),
  }).strict(),
]);
export type CustomEffect = z.infer<typeof customEffectSchema>;
export type OverlayEffect = Extract<CustomEffect, { count: number }>;
export type MotionEffect = Exclude<CustomEffect, OverlayEffect>;

interface EffectComposition {
  duration: number;
  fps: number;
  width: number;
  height: number;
  scene?: unknown;
  clips: { id: string; type: string; start: number; duration: number; width?: number; height?: number }[];
  audio: { id: string }[];
  effects?: CustomEffect[];
}

export function customEffectIssues(composition: EffectComposition): string[] {
  const issues: string[] = [];
  const ids = new Set([...composition.clips, ...composition.audio].map((clip) => clip.id));
  let particles = 0;
  for (const effect of composition.effects ?? []) {
    const fail = (message: string) => issues.push(`${effect.id}: ${message}`);
    if (ids.has(effect.id) || effect.id === "main" || effect.id.startsWith("hf-")) fail("Effect IDs must be unique and cannot use main or the reserved hf- prefix");
    ids.add(effect.id);
    if (effect.start + effect.duration > composition.duration + 1e-6) fail("Effect extends past composition duration");
    if (effect.duration + 1e-6 < 1 / composition.fps) fail("Effect must last at least one output frame");
    const target = effect.target ? composition.clips.find((clip) => clip.id === effect.target) : undefined;
    if (effect.target && !target) fail("target must be an existing visual clip ID, not an asset ID");
    if (target && (effect.start < target.start - 1e-6 || effect.start + effect.duration > target.start + target.duration + 1e-6)) fail("Effect must fit inside its target clip's time window");
    if (composition.scene && effect.target) fail("office-v1 supports frame-wide custom effects only");
    if ("count" in effect) {
      particles += effect.count;
      continue;
    }
    const camera = effectGroups.camera.some((preset) => preset === effect.preset);
    if (!camera && !target) fail("This image animation requires a target clip");
    if (["photo-stack", "page-turn"].includes(effect.preset) && target?.type !== "image") fail("This preset requires an image clip");
    if (effect.preset === "freeze-frame" && target?.type !== "image" && target?.type !== "video") fail("freeze-frame requires an image or video clip");
    if ((effect.from || effect.to) && !camera) fail("from/to are supported only by camera motion presets");
    if (effect.preset === "shake" && (effect.from || effect.to)) fail("shake uses intensity, not from/to");
    if (effect.preset === "pan" && !effect.to) fail("pan requires a to pose");
    if (effect.preset === "track-region") {
      const { region } = effect;
      if (!region) fail("track-region requires a region in target-local pixels");
      else {
        const width = target?.width ?? composition.width, height = target?.height ?? composition.height;
        if (region.x + region.width > width || region.y + region.height > height) fail("Tracking region must fit inside the target");
        if (Math.min(width / region.width, height / region.height) > 5) fail("Tracking region requires more than the maximum 5x zoom");
      }
      if (effect.to) fail("track-region computes its to pose from region");
    } else if (effect.region) fail("region is supported only by track-region");
  }
  if (particles > effectLimits.totalParticles) issues.push(`Custom effects exceed the total particle budget (${effectLimits.totalParticles})`);
  return issues;
}

export const customEffectCatalog = {
  version: 1,
  groups: effectGroups,
  limits: effectLimits,
  timing: "Composition seconds; target effects must fit inside their clip. Effects reset outside their window.",
  coordinates: "from/to and region use target-local pixels; position uses normalized 0..1 coordinates.",
  targets: "Omit target for frame-wide overlays/camera motion; otherwise supply a visual clip ID. Image animations require a target.",
  rendering: "Deterministic seeded SVG and GSAP; no AI calls, downloads, shaders or new dependencies.",
  limitations: [
    "Electric outlines follow the rectangular clip bounds, not a segmented subject silhouette.",
    "Weather, smoke, lightning, page turns and particles are stylized graphics, not physically simulated footage.",
    "track-region follows a fixed supplied region; it is not automatic object tracking.",
    "freeze-frame holds visual source content; existing camera/image motion and audio continue.",
    "office-v1 accepts frame-wide effects only. Confirmed slideshow/office verification contracts prohibit custom effects.",
  ],
};
