import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { basename, join } from "node:path";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { childEnvironment } from "./platform.js";

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  logPath?: string;
}

export async function runCommand(command: string, args: string[], options: CommandOptions = {}): Promise<string> {
  const signals = [AbortSignal.timeout(options.timeoutMs ?? 120_000)];
  if (options.signal) signals.push(options.signal);
  const signal = AbortSignal.any(signals);
  signal.throwIfAborted();
  const log = options.logPath ? createWriteStream(options.logPath, { flags: "a" }) : undefined;
  let stdout = "";
  let stderr = "";
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let forceKill: NodeJS.Timeout | undefined;
  let stopping = false;
  let failure: unknown;
  let termination: Promise<void> | undefined;
  let terminationFailure: unknown;
  const stop = (error: unknown) => {
    if (stopping) return;
    stopping = true;
    failure = error;
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32" && child.pid) {
      const systemRoot = childEnvironment().SYSTEMROOT;
      const taskkill = systemRoot ? join(systemRoot, "System32", "taskkill.exe") : "taskkill.exe";
      // Terminating only node.exe leaves Chrome/FFmpeg holding files open on Windows.
      termination = promisify(execFile)(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true, timeout: 10_000,
      }).then(() => {}, (killError: unknown) => {
        const alreadyExited = child.exitCode !== null || child.signalCode !== null;
        if (alreadyExited && killError instanceof Error && "code" in killError &&
            (killError.code === 128 || killError.code === 255)) return;
        terminationFailure = killError;
        child.kill("SIGKILL");
      });
    } else {
      child.kill("SIGTERM");
      forceKill = setTimeout(() => child.kill("SIGKILL"), 5000);
      forceKill.unref();
    }
  };
  const abort = () => stop(signal.reason);
  const logError = (error: Error) => stop(error);
  log?.on("error", logError);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.stdout.on("data", (chunk: Buffer) => {
        if (stopping) return;
        stdout += chunk.toString();
        if (stdout.length > 8_000_000) {
          stop(new Error(`${basename(command)} output exceeded 8 MB`));
        }
        log?.write(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-16000);
        log?.write(chunk);
      });
      child.once("error", (error) => {
        if (!stopping) { stopping = true; failure = error; }
      });
      child.once("close", resolve);
    });
    await termination;
    if (terminationFailure) throw new AggregateError([failure, terminationFailure], "Command failed and its process tree could not be terminated");
    if (stopping) throw failure;
    signal.throwIfAborted();
    if (code !== 0) throw new Error(`${basename(command)} exited with code ${code}: ${stderr || stdout.slice(-16000)}`);
    return stdout;
  } finally {
    signal.removeEventListener("abort", abort);
    if (forceKill) clearTimeout(forceKill);
    if (log) {
      log.end();
      await finished(log);
    }
  }
}
