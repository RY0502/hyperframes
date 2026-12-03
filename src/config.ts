import "dotenv/config";
import { resolve } from "node:path";
import { z } from "zod";

const optional = z.preprocess((value) => value === "" ? undefined : value, z.string().optional());
const boolean = z.enum(["true", "false"]).transform((value) => value === "true");
const environment = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_KEY: optional,
  DATA_DIR: z.string().default("./data"),
  MAX_UPLOAD_MB: z.coerce.number().positive().max(2048).default(100),
  MAX_DURATION_SECONDS: z.coerce.number().positive().default(600),
  MAX_QUEUED_JOBS: z.coerce.number().int().positive().default(100),
  RENDER_TIMEOUT_MS: z.coerce.number().int().positive().default(1_800_000),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  FFPROBE_PATH: z.string().default("ffprobe"),
  CHROME_PATH: optional,
  RENDER_WORKERS: z.coerce.number().int().min(1).max(8).default(1),
  ENABLE_NATIVE_HTML: boolean.default(false),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  AI_CALL_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  AI_MAX_TOKENS: z.coerce.number().int().min(256).max(32768).default(8192),
  AI_TEXT_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.2),
  AI_IMAGE_MODEL: z.string().min(1).default("flux"),
  AI_IMAGE_WIDTH: z.coerce.number().int().min(64).max(2048).default(1024),
  AI_IMAGE_HEIGHT: z.coerce.number().int().min(64).max(2048).default(1024),
  AI_TTS_MODEL: z.string().min(1).default("canopylabs/orpheus-v1-english"),
  AI_TTS_VOICE: z.string().min(1).default("hannah"),
  AI_TEXT_PROVIDER: z.enum(["auto", "nvidia", "cloudflare", "requesty", "freeai", "groq", "cerebras", "huggingface", "sambanova"]).default("auto"),
  AI_VISION_PROVIDER: z.enum(["auto", "nvidia", "cloudflare", "requesty", "groq", "cerebras", "huggingface", "sambanova"]).default("auto"),
});

const providerVariable = /^(?:(?:GROQ|HUGGINGFACE|NVIDIA|REQUESTY|SAMBANOVA|CEREBRAS|FREEAI)_(?:API_KEY(?:_\d+)?|TEXT_MODEL|VISION_MODEL|API_URL)|CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)(?:_\d+)?|CLOUDFLARE_(?:TEXT_MODEL|VISION_MODEL))$/;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = environment.parse(env);
  if (!["127.0.0.1", "::1", "localhost"].includes(parsed.HOST) && !parsed.API_KEY) {
    throw new Error("API_KEY is required when HOST is not a loopback address.");
  }
  const providerEnv: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value && providerVariable.test(name)) providerEnv[name] = value;
  }
  if (!providerEnv.GROQ_API_KEY_1 && providerEnv.GROQ_API_KEY) providerEnv.GROQ_API_KEY_1 = providerEnv.GROQ_API_KEY;
  return { ...parsed, DATA_DIR: resolve(parsed.DATA_DIR), providerEnv };
}

export type Config = ReturnType<typeof loadConfig>;
