import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AiProvider } from "./ai.js";
import type { Config } from "./config.js";
import { AppError } from "./errors.js";
import { frameworkResultSchema, type FrameworkCall } from "./framework-call.js";
import { readJson, writeAtomicJson } from "./filesystem.js";
import { runCommand } from "./process.js";
import { childEnvironment } from "./platform.js";
import { createHash } from "node:crypto";

export class FrameworkProvider implements AiProvider {
  constructor(private readonly config: Config) {}
  private providerEnvironment(kind: "text" | "vision" | "image" | "speech") {
    const selection = kind === "vision" ? this.config.AI_VISION_PROVIDER : kind === "text" ? this.config.AI_TEXT_PROVIDER : "auto";
    return selection === "auto" ? this.config.providerEnv : Object.fromEntries(
      Object.entries(this.config.providerEnv).filter(([name]) => name.startsWith(`${selection.toUpperCase()}_`)),
    );
  }
  analysisIdentity() {
    const environment = Object.entries(this.providerEnvironment("vision"));
    const settings = environment.filter(([name]) => /MODEL|URL/.test(name)).sort(([a], [b]) => a.localeCompare(b));
    const configuredProviders = [...new Set(environment.filter(([name]) => /API_KEY|API_TOKEN/.test(name)).map(([name]) => name.split("_")[0]))].sort();
    return createHash("sha256").update(JSON.stringify({ version: 1, provider: this.config.AI_VISION_PROVIDER, configuredProviders, settings })).digest("hex");
  }
  capabilities() {
    const env = this.providerEnvironment("text");
    const textKeys = [
      "GROQ_API_KEY", "HUGGINGFACE_API_KEY", "SAMBANOVA_API_KEY", "CEREBRAS_API_KEY",
      "NVIDIA_API_KEY", "NVIDIA_API_KEY_1", "REQUESTY_API_KEY", "REQUESTY_API_KEY_1", "FREEAI_API_KEY", "FREEAI_API_KEY_1",
    ];
    const cloudflare = Boolean((env.CLOUDFLARE_API_TOKEN || env.CLOUDFLARE_API_TOKEN_1) &&
      (env.CLOUDFLARE_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID_1));
    return {
      provider: "freetier-deepagent-framework",
      planner: cloudflare || textKeys.some((key) => Boolean(env[key])),
      images: true,
      narration: Boolean(this.config.providerEnv.GROQ_API_KEY_1),
    };
  }
  check(features: { images: boolean; speech: boolean }) {
    const available = this.capabilities();
    if (!available.planner) throw new AppError(503, "Configure at least one free-tier text provider in .env");
    if (features.speech && !this.config.providerEnv.GROQ_API_KEY_1) throw new AppError(503, "Configure GROQ_API_KEY or GROQ_API_KEY_1 to generate narration");
  }
  async vision(prompt: string, image: Uint8Array, signal?: AbortSignal) {
    const result = await this.call({
      kind: "vision", prompt, imageBase64: Buffer.from(image).toString("base64"),
      requestTimeoutMs: this.config.AI_REQUEST_TIMEOUT_MS,
    }, signal);
    if (result.kind !== "vision") throw new Error("Framework returned an unexpected vision result");
    return result.text;
  }
  async complete(system: string, user: string, signal?: AbortSignal): Promise<string> {
    const result = await this.call({
      kind: "text", system, prompt: user, temperature: this.config.AI_TEXT_TEMPERATURE,
      requestTimeoutMs: this.config.AI_REQUEST_TIMEOUT_MS,
    }, signal);
    if (result.kind !== "text") throw new Error("Framework returned an unexpected text result");
    return result.text;
  }
  async image(prompt: string, signal?: AbortSignal): Promise<Uint8Array> {
    return this.mediaCall("image", prompt, signal);
  }
  async speech(text: string, signal?: AbortSignal): Promise<Uint8Array> {
    return this.mediaCall("speech", text, signal);
  }
  private async mediaCall(kind: "image" | "speech", prompt: string, signal?: AbortSignal): Promise<Uint8Array> {
    let bytes: Uint8Array | undefined;
    const input: FrameworkCall = kind === "image" ? {
      kind, prompt, outputPath: "", model: this.config.AI_IMAGE_MODEL,
      width: this.config.AI_IMAGE_WIDTH, height: this.config.AI_IMAGE_HEIGHT, requestTimeoutMs: this.config.AI_REQUEST_TIMEOUT_MS,
    } : {
      kind, text: prompt, outputPath: "", model: this.config.AI_TTS_MODEL,
      voice: this.config.AI_TTS_VOICE, requestTimeoutMs: this.config.AI_REQUEST_TIMEOUT_MS,
    };
    await this.call(input, signal, async (path) => {
      const metadata = await stat(path);
      if (metadata.size > this.config.MAX_UPLOAD_MB * 1024 * 1024) throw new AppError(502, "Generated media exceeds MAX_UPLOAD_MB");
      bytes = await readFile(path);
    });
    if (!bytes?.length) throw new AppError(502, `Framework ${kind} generation produced no media`);
    return bytes;
  }
  private async call(
    input: FrameworkCall,
    signal?: AbortSignal,
    consume?: (path: string) => Promise<void>,
  ) {
    signal?.throwIfAborted();
    const root = join(this.config.DATA_DIR, "ai-calls");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "call-"));
    try {
      const outputPath = join(directory, input.kind === "image" ? "image.png" : "speech.wav");
      const request: FrameworkCall = input.kind === "text" || input.kind === "vision" ? input : { ...input, outputPath };
      const path = join(directory, "request.json");
      writeAtomicJson(path, request);
      const env = { ...childEnvironment(), ...this.providerEnvironment(input.kind) };
      Object.assign(env, {
        MAX_TOKENS: String(this.config.AI_MAX_TOKENS), REQUEST_TIMEOUT_MS: String(this.config.AI_REQUEST_TIMEOUT_MS),
        DOTENV_CONFIG_PATH: join(directory, "unused.env"), LANGCHAIN_TRACING_V2: "false", LANGSMITH_TRACING: "false",
      });
      const typescript = import.meta.url.endsWith(".ts");
      const script = fileURLToPath(new URL(typescript ? "./framework-call.ts" : "./framework-call.js", import.meta.url));
      const args = typescript ? ["--import", "tsx", script, path] : [script, path];
      // Isolating upstream calls makes cancellation stop their network requests and file writes.
      await runCommand(process.execPath, args, { env, signal, timeoutMs: this.config.AI_CALL_TIMEOUT_MS });
      signal?.throwIfAborted();
      const result = frameworkResultSchema.parse(readJson(`${path}.result.json`));
      if (result.kind !== input.kind) throw new Error("Framework call returned the wrong result kind");
      if (result.kind !== "text" && result.kind !== "vision") {
        if (result.path !== outputPath) throw new Error("Framework returned an unexpected output path");
        await consume?.(result.path);
      }
      return result;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
