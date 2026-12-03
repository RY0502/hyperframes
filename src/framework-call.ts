import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stat } from "node:fs/promises";
import { z } from "zod";
import { errorMessage } from "./errors.js";
import { readJson, writeAtomicJson } from "./filesystem.js";

const common = { requestTimeoutMs: z.number().int().positive() };
export const frameworkCallSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"), system: z.string(), prompt: z.string(),
    temperature: z.number().min(0).max(2), ...common,
  }).strict(),
  z.object({
    kind: z.literal("vision"), prompt: z.string(), imageBase64: z.string().min(1).max(8_000_000),
    ...common,
  }).strict(),
  z.object({
    kind: z.literal("image"), prompt: z.string(), model: z.string(),
    outputPath: z.string(), width: z.number().int().positive(), height: z.number().int().positive(), ...common,
  }).strict(),
  z.object({
    kind: z.literal("speech"), text: z.string(), model: z.string(),
    outputPath: z.string(), voice: z.string(), ...common,
  }).strict(),
]);
export type FrameworkCall = z.infer<typeof frameworkCallSchema>;
export const frameworkResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("vision"), text: z.string().min(1) }).strict(),
  z.object({ kind: z.enum(["image", "speech"]), path: z.string() }).strict(),
]);

export async function executeFrameworkCall(input: FrameworkCall) {
  const framework = await import("freetier-deepagent-framework");
  if (input.kind === "text") {
    const text = await framework.callTextLlm({
      system: input.system, prompt: input.prompt, temperature: input.temperature,
    });
    return frameworkResultSchema.parse({ kind: "text", text });
  }
  if (input.kind === "vision") {
    const orchestrator = new framework.FreeTierOrchestrator(framework.createVisionProviders());
    const text = await orchestrator.invoke({
      system: "Analyze the supplied image. Be precise, distinguish observation from inference, and follow the requested output schema.",
      prompt: input.prompt, imageBase64: input.imageBase64, mimeType: "image/png", temperature: 0,
    });
    return frameworkResultSchema.parse({ kind: "vision", text });
  }
  const logger = {
    info: (_message: string) => {},
    warn: (message: string) => console.warn(message),
    error: (message: string) => console.error(message),
  };
  const outputPath = resolve(input.outputPath);
  const result: unknown = input.kind === "image"
    ? await framework.createImageGenTool({ requestTimeoutMs: input.requestTimeoutMs, logger }).invoke({
      prompt: input.prompt, model: input.model, outputPath,
      width: input.width, height: input.height, seed: 42,
    })
    : await framework.createAudioGenTool({ requestTimeoutMs: input.requestTimeoutMs, logger }).invoke({
      input: input.text, model: input.model, voice: input.voice, outputPath, responseFormat: "wav",
    });
  // Upstream tools can return error strings rather than throw.
  if (typeof result !== "string" || result !== outputPath) {
    throw new Error(`Framework ${input.kind} generation failed: ${typeof result === "string" ? result : "unexpected tool response"}`);
  }
  const metadata = await stat(outputPath);
  if (!metadata.isFile() || metadata.size === 0) {
    throw new Error(`Framework ${input.kind} tool did not produce a nonempty file`);
  }
  return frameworkResultSchema.parse({ kind: input.kind, path: outputPath });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const path = process.argv[2];
    if (!path) throw new Error("A framework request file is required");
    const input = frameworkCallSchema.parse(readJson(path));
    writeAtomicJson(`${path}.result.json`, await executeFrameworkCall(input));
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
