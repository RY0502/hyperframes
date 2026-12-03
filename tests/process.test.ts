import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runCommand } from "../src/process.js";

test("subprocess arguments and logs support spaces and shell metacharacters without a shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf process & spaces-"));
  try {
    const logPath = join(root, "render log.txt");
    const value = 'a path with spaces & "quotes" | %PATH% $HOME';
    const output = await runCommand(process.execPath, [
      "-e", "process.stdout.write(process.argv[1]); process.stderr.write('diagnostic');", value,
    ], { cwd: root, logPath });
    assert.equal(output, value);
    const log = await readFile(logPath, "utf8");
    assert.ok(log.includes(value) && log.includes("diagnostic"));
    await rm(logPath);
    await assert.rejects(runCommand(process.execPath, [
      "-e", "process.stderr.write('intentional failure'); process.exitCode = 3;",
    ]), /exited with code 3: intentional failure/);
    await assert.rejects(runCommand(join(root, "missing.exe"), []), { code: "ENOENT" });
    await assert.rejects(runCommand(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      logPath: join(root, "missing-directory", "render.log"),
    }), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("subprocess timeout and pre-cancellation are explicit and release log handles", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "hf command timeout-"));
  try {
    const logPath = join(root, "timeout.log");
    await assert.rejects(runCommand(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
      logPath, timeoutMs: 1000,
    }), { name: "TimeoutError" });
    await rm(logPath);
    const controller = new AbortController();
    controller.abort(new Error("Pre-cancelled"));
    await assert.rejects(runCommand(process.execPath, ["-e", "throw new Error('must not run');"], {
      signal: controller.signal,
    }), /Pre-cancelled/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows cancellation terminates the child process tree before returning", {
  skip: process.platform !== "win32", timeout: 25_000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "hf Windows cancellation-"));
  const ready = join(root, "processes.json");
  const controller = new AbortController();
  const pending = runCommand(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore", windowsHide: true
    });
    child.once("error", (error) => { throw error; });
    child.once("spawn", () => writeFileSync(process.argv[1], JSON.stringify([process.pid, child.pid])));
    setInterval(() => {}, 1000);
  `, ready], { signal: controller.signal, timeoutMs: 15_000 });
  try {
    const waitForPids = async (): Promise<number[]> => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        try { return JSON.parse(await readFile(ready, "utf8")) as number[]; }
        catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        await delay(25);
      }
      throw new Error("Child process did not become ready");
    };
    const pids = await Promise.race([
      waitForPids(), pending.then(() => { throw new Error("Child process exited before cancellation"); }),
    ]);
    controller.abort(new Error("Tree cancelled"));
    await assert.rejects(pending, /Tree cancelled/);
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally {
    controller.abort(new Error("Test cleanup"));
    await Promise.allSettled([pending]);
    await rm(root, { recursive: true, force: true });
  }
});
