import fs from "node:fs";
import { posix, win32 } from "node:path";

function envValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform) {
  if (platform !== "win32") return env[name];
  const key = Object.keys(env).find((key) => key.toUpperCase() === name);
  return key ? env[key] : undefined;
}

export function childEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of [
    "PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT",
    "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
    "HOMEDRIVE", "HOMEPATH", "TMPDIR", "TEMP", "TMP", "LANG",
  ]) {
    const value = envValue(env, name, platform);
    if (value) result[name] = value;
  }
  return result;
}

export function executablePath(
  command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
): string {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  const extensions = windows && !path.extname(command)
    ? [...new Set(["", ...(envValue(env, "PATHEXT", platform) ?? ".EXE;.COM").split(";")
      .filter((extension) => /^\.(exe|com)$/i.test(extension)), ".exe"])]
    : [""];
  const locations = path.isAbsolute(command) || /[/\\]/.test(command)
    ? [path.resolve(command)]
    : (envValue(env, "PATH", platform) ?? "").split(path.delimiter)
      .filter(Boolean).map((directory) => path.join(windows ? directory.replace(/^"|"$/g, "") : directory, command));
  for (const location of locations) {
    for (const extension of extensions) {
      const candidate = location + extension;
      try {
        fs.accessSync(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) ||
            !["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes(String(error.code))) throw error;
      }
    }
  }
  throw new Error(`Executable ${command} not found; set its absolute ${windows ? ".exe " : ""}path in .env`);
}
