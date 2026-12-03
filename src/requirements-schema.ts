import { z } from "zod";
import { officeSceneSchema, sceneCheckSchema } from "./scene-schema.js";

const seconds = z.number().finite().nonnegative();
const duration = z.number().finite().positive();
export const requiredAudioSchema = z.object({
  assetId: z.uuid(), start: seconds, duration, sourceStart: seconds,
  playbackRate: z.number().min(0.1).max(10).default(1),
  volume: z.number().min(0).max(3.98).default(1),
  fadeIn: seconds.default(0), fadeOut: seconds.default(0),
}).strict();
const base = {
  version: z.literal(1),
  duration: duration.max(600),
  width: z.number().int().min(64).max(4096).refine((value) => value % 2 === 0),
  height: z.number().int().min(64).max(4096).refine((value) => value % 2 === 0),
  fps: z.number().int().min(1).max(120),
  audio: z.array(requiredAudioSchema).max(200),
};
export const requirementsSchema = z.discriminatedUnion("kind", [
  z.object({
    ...base, kind: z.literal("slideshow"),
    images: z.array(z.object({ assetId: z.uuid(), start: seconds, duration }).strict()).min(1).max(100),
  }).strict(),
  z.object({
    ...base, kind: z.literal("office"), scene: officeSceneSchema,
    checks: z.array(sceneCheckSchema).min(1).max(40),
  }).strict(),
]);
export type Requirements = z.infer<typeof requirementsSchema>;
