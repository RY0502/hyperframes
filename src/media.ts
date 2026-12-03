import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import type { Config } from "./config.js";
import { AppError } from "./errors.js";
import { runCommand } from "./process.js";
import { type Asset, Store } from "./store.js";
import type { Composition } from "./schema.js";
import { sceneRenderIssues } from "./scenes.js";

const extensions: Record<Asset["kind"], string[]> = {
  image: [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"],
  audio: [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".aiff", ".aif"],
  video: [".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"],
  lut: [".cube"],
  resource: [".woff", ".woff2", ".ttf", ".otf", ".wasm", ".lottie", ".json"],
};
export const probeSchema = z.object({
  streams: z.array(z.object({
    codec_type: z.string(), codec_name: z.string().optional(),
    width: z.number().optional(), height: z.number().optional(),
    duration: z.string().optional(),
  })),
  format: z.object({ duration: z.string().optional() }),
});
export type Probe = z.infer<typeof probeSchema>;

export async function probeMedia(path: string, config: Config, signal?: AbortSignal): Promise<Probe> {
  const result = await runCommand(config.FFPROBE_PATH, [
    "-v", "error", "-protocol_whitelist", "file,pipe", "-show_streams", "-show_format", "-of", "json", path,
  ], { signal });
  return probeSchema.parse(JSON.parse(result));
}

export class Media {
  constructor(private readonly config: Config, private readonly store: Store) {}
  async upload(stream: Readable, name: string, signal?: AbortSignal): Promise<Asset> {
    const extension = extname(name).toLowerCase();
    const kind = (Object.keys(extensions) as Asset["kind"][]).find((type) => extensions[type].includes(extension));
    if (!kind) throw new AppError(415, `Unsupported extension ${extension || "(none)"}`);
    if (kind === "resource" && !this.config.ENABLE_NATIVE_HTML) throw new AppError(403, "Native resources require ENABLE_NATIVE_HTML=true");
    const id = randomUUID();
    const directory = join(this.store.root, "assets", id);
    await mkdir(directory);
    const source = join(directory, `source${extension}`);
    let bytes = 0;
    const limit = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        bytes += chunk.length;
        callback(bytes > this.config.MAX_UPLOAD_MB * 1024 * 1024 ? new AppError(413, "Upload exceeds MAX_UPLOAD_MB") : null, chunk);
      },
    });
    try {
      await pipeline(stream, limit, createWriteStream(source), { signal });
      if ("truncated" in stream && stream.truncated) throw new AppError(413, "Upload was truncated");
      if (!bytes) throw new AppError(400, "Empty upload");
      if (kind === "resource") {
        return this.store.addAsset({ id, name, path: source, kind, duration: null, width: null, height: null });
      }
      if (kind === "lut") {
        const text = await readFile(source, "utf8");
        if (!/^LUT_3D_SIZE\s+(?:[2-9]|[1-5][0-9]|6[0-5])\s*$/m.test(text)) throw new AppError(422, "Expected a 3D .cube LUT of size 2-65");
        return this.store.addAsset({ id, name, path: source, kind, duration: null, width: null, height: null });
      }
      const probe = await probeMedia(source, this.config, signal);
      const streamType = kind === "audio" ? "audio" : "video";
      const metadata = probe.streams.find((item) => item.codec_type === streamType);
      if (!metadata) throw new AppError(422, `Upload has no ${streamType} stream`);
      const duration = kind === "image" ? null : Number(probe.format.duration ?? metadata.duration);
      if (duration !== null && (!Number.isFinite(duration) || duration <= 0)) throw new AppError(422, "Media duration is missing or invalid");
      let path = source;
      if (kind === "audio") {
        path = join(directory, "audio.wav");
        await runCommand(this.config.FFMPEG_PATH, [
          "-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file,pipe", "-i", source,
          "-map", "0:a:0", "-vn", "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", path,
        ], { signal, timeoutMs: this.config.RENDER_TIMEOUT_MS });
      }
      return this.store.addAsset({
        id, name, path, kind, duration,
        width: metadata.width ?? null, height: metadata.height ?? null,
      });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
  uploadBuffer(bytes: Uint8Array, name: string, signal?: AbortSignal) {
    return this.upload(Readable.from([bytes]), name, signal);
  }
  async uploadFile(path: string, signal?: AbortSignal) {
    return this.upload(createReadStream(path), path.split(/[\\/]/).pop() ?? "upload", signal);
  }
}

export function validateMedia(composition: Composition, store: Store) {
  if (composition.scene) {
    const issues = sceneRenderIssues(composition);
    if (issues.length) throw new AppError(422, issues.join("; "));
  }
  for (const clip of [...composition.clips, ...composition.audio]) {
    if (!("assetId" in clip)) continue;
    const asset = store.getAsset(clip.assetId);
    const expected = "type" in clip ? clip.type : "audio";
    if (asset.kind !== expected && !(expected === "audio" && asset.kind === "video")) {
      throw new AppError(422, `${clip.id}: expected ${expected}, got ${asset.kind}`);
    }
    if ("sourceStart" in clip && asset.duration !== null &&
        clip.sourceStart + clip.duration * clip.playbackRate > asset.duration + 0.025) {
      throw new AppError(422, `${clip.id}: selected excerpt exceeds the source duration (${asset.duration}s)`);
    }
    if ("treatment" in clip && clip.treatment?.lut) {
      const lut = z.object({ assetId: z.uuid(), intensity: z.number().min(0).max(1).optional() }).strict().parse(clip.treatment.lut);
      if (store.getAsset(lut.assetId).kind !== "lut") throw new AppError(422, `${clip.id}: LUT asset must be a .cube file`);
    }
  }
}

export async function writeJson(path: string, value: unknown) {
  await writeFile(path, JSON.stringify(value, null, 2));
}
