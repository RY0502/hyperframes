import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { stat } from "node:fs/promises";
import { z } from "zod";
import type { Config } from "./config.js";
import { runCommand } from "./process.js";
import { childEnvironment, executablePath } from "./platform.js";

const require = createRequire(import.meta.url);
export const hyperframesCli = join(dirname(require.resolve("hyperframes/package.json")), "bin/hyperframes.mjs");
export const gsapFile = require.resolve("gsap/dist/gsap.min.js");

export class Hyperframes {
  constructor(private readonly config: Config) {}
  async imageBurst(path: string, signal?: AbortSignal) {
    await runCommand(this.config.FFMPEG_PATH, [
      "-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=yellow:s=512x512,format=rgba",
      "-vf", "geq=r=255:g=192:b=38:a='if(lte(hypot(X-W/2,Y-H/2),185+45*cos(14*atan2(Y-H/2,X-W/2))),255,0)'",
      "-frames:v", "1", path,
    ], { signal });
  }
  async freezeFrame(source: string, output: string, time: number, signal?: AbortSignal) {
    await runCommand(this.config.FFMPEG_PATH, [
      "-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file,pipe",
      "-ss", String(time), "-i", source, "-frames:v", "1", "-an", output,
    ], { signal, timeoutMs: this.config.RENDER_TIMEOUT_MS });
    if (!(await stat(output)).size) throw new Error(`FFmpeg produced an empty freeze frame at source time ${time}s`);
  }
  async command(args: string[], options: { cwd?: string; signal?: AbortSignal; logPath?: string } = {}) {
    // Never inherit AI/API credentials into compositions or renderer subprocesses.
    const env = childEnvironment();
    Object.assign(env, {
      DO_NOT_TRACK: "1", HYPERFRAMES_NO_TELEMETRY: "1", CI: "1",
      HYPERFRAMES_FFMPEG_PATH: executablePath(this.config.FFMPEG_PATH),
      HYPERFRAMES_FFPROBE_PATH: executablePath(this.config.FFPROBE_PATH),
    });
    if (this.config.CHROME_PATH) env.HYPERFRAMES_BROWSER_PATH = executablePath(this.config.CHROME_PATH);
    return runCommand(process.execPath, [hyperframesCli, ...args], {
      ...options, env, timeoutMs: this.config.RENDER_TIMEOUT_MS,
    });
  }
  async effects() {
    const result = await this.command(["media-treatment", "--capabilities", "--all", "--json"]);
    const value = z.object({ ok: z.literal(true), capabilities: z.record(z.string(), z.unknown()) }).parse(JSON.parse(result));
    return value.capabilities;
  }
  async effectDetail(name: string) {
    return JSON.parse(await this.command(["media-treatment", "--capability", name, "--json"])) as unknown;
  }
  async catalog(query?: string) {
    const args = ["catalog", "--json"];
    if (query) args.push("--query", query);
    return JSON.parse(await this.command(args)) as unknown;
  }
}
