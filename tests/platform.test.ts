import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childEnvironment, executablePath } from "../src/platform.js";

test("isolated Windows environments preserve OS paths case-insensitively without credentials", () => {
  const env = childEnvironment({
    Path: "C:\\Tools;C:\\Windows\\System32", SystemRoot: "C:\\Windows", windir: "C:\\Windows",
    ComSpec: "C:\\Windows\\System32\\cmd.exe", PATHEXT: ".COM;.EXE;.BAT;.CMD",
    LOCALAPPDATA: "C:\\Users\\Video User\\AppData\\Local", APPDATA: "C:\\Users\\Video User\\AppData\\Roaming",
    ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)",
    TEMP: "C:\\Users\\Video User\\AppData\\Local\\Temp", NVIDIA_API_KEY: "test-key", API_KEY: "test-key",
  }, "win32");
  assert.equal(env.PATH, "C:\\Tools;C:\\Windows\\System32");
  assert.equal(env.SYSTEMROOT, "C:\\Windows");
  assert.equal(env.PROGRAMFILES, "C:\\Program Files");
  assert.equal(env["PROGRAMFILES(X86)"], "C:\\Program Files (x86)");
  assert.ok(env.LOCALAPPDATA && env.APPDATA && env.COMSPEC && env.TEMP);
  assert.equal(env.Path, undefined);
  assert.equal(env.NVIDIA_API_KEY, undefined);
  assert.equal(env.API_KEY, undefined);
  assert.deepEqual(childEnvironment({ Path: "ignored", PATH: "/usr/bin", HOME: "/home/video" }, "linux"), {
    PATH: "/usr/bin", HOME: "/home/video",
  });
});

test("Windows executable resolution supports PATHEXT, quoted PATH entries and paths with spaces", (t) => {
  const metadata = fs.statSync(process.execPath);
  const expected = "C:\\Media Tools\\bin\\ffmpeg.EXE";
  const visited: string[] = [];
  t.mock.method(fs, "accessSync", (path: fs.PathLike) => {
    visited.push(String(path));
    if (path !== expected) throw Object.assign(new Error("Not found"), { code: "ENOENT" });
  });
  t.mock.method(fs, "statSync", () => metadata);
  const env = { Path: '"C:\\Media Tools\\bin";C:\\Windows', PathExt: ".CMD;.BAT;.EXE" };
  assert.equal(executablePath("ffmpeg", env, "win32"), expected);
  assert.equal(executablePath("C:\\Media Tools\\bin\\ffmpeg", env, "win32"), expected);
  assert.equal(executablePath(expected, env, "win32"), expected);
  assert.ok(!visited.some((path) => /\.(cmd|bat)$/i.test(path)), "Shell scripts must not be used as native executables");
});

test("native executable lookup handles spaces, absolute paths and missing files", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf executable spaces-"));
  try {
    const name = process.platform === "win32" ? "fixture.exe" : "fixture";
    const path = join(root, name);
    await writeFile(path, "fixture");
    if (process.platform !== "win32") await chmod(path, 0o700);
    assert.equal(executablePath("fixture", { PATH: root }), path);
    assert.equal(executablePath(path), path);
    await mkdir(join(root, "directory"));
    assert.throws(() => executablePath("directory", { PATH: root }), /not found/);
    assert.throws(() => executablePath("missing", { PATH: root }), /not found/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
