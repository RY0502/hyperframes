import { z } from "zod";

export const actorSchema = z.enum(["maya", "ben", "dev", "sam"]);
export const baySchema = z.enum(["A", "B"]);
const time = { start: z.number().finite().nonnegative(), duration: z.number().finite().positive() };
const acting = { ...time, actor: actorSchema };
const seat = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const destination = { to: baySchema, seat };
export const officeActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("work"), ...acting }).strict(),
  z.object({ type: z.literal("move"), ...acting, ...destination }).strict(),
  z.object({
    type: z.literal("escort"), ...acting, ...destination, companion: actorSchema,
    companionSeat: seat,
  }).strict(),
  z.object({ type: z.literal("idea"), ...acting }).strict(),
  z.object({ type: z.literal("stand"), ...acting }).strict(),
  z.object({ type: z.literal("look"), ...acting, target: z.enum(["behind", "A", "B"]) }).strict(),
  z.object({ type: z.literal("surprise"), ...acting }).strict(),
  z.object({ type: z.literal("phone"), ...acting, text: z.string().min(1).max(300), audioClipId: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/) }).strict(),
]);
export const officeSceneSchema = z.object({
  template: z.literal("office-v1"),
  actions: z.array(officeActionSchema).min(1).max(100),
}).strict();
export const sceneCheckSchema = z.object({
  time: z.number().finite().nonnegative(),
  locations: z.object({ maya: baySchema, ben: baySchema, dev: baySchema, sam: baySchema }).strict(),
  standing: z.array(actorSchema).default([]),
  surprised: z.array(actorSchema).default([]),
}).strict();
export type OfficeAction = z.infer<typeof officeActionSchema>;
export type OfficeScene = z.infer<typeof officeSceneSchema>;
export type Actor = z.infer<typeof actorSchema>;
export type Bay = z.infer<typeof baySchema>;
export type SceneCheck = z.infer<typeof sceneCheckSchema>;
