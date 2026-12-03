import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const directory = new URL("../tests/", import.meta.url);
const files = readdirSync(directory).filter((name) => name.endsWith(".test.ts")).sort()
  .map((name) => fileURLToPath(new URL(name, directory)));
if (!files.length) throw new Error("No unit test files found");
const result = spawnSync(process.execPath, ["--import", "tsx", "--test", ...files], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.signal) throw new Error(`Tests terminated by ${result.signal}`);
process.exitCode = result.status ?? 1;
