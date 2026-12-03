import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../src/store.js";
import { renderRequestSchema } from "../src/schema.js";

const request = renderRequestSchema.parse({
  composition: { duration: 1, clips: [{ id: "hello", type: "text", text: "Hello", start: 0, duration: 1 }] },
});
test("jobs/assets/plans are JSON files, concurrent stores are refused, and corrupt state is explicit", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-filesystem-test-"));
  let store: Store | undefined = new Store(root);
  try {
    assert.throws(() => new Store(root), /already in use/);
    const asset = store.addAsset({
      id: randomUUID(), name: "image.png", path: join(root, "image.png"), kind: "image", duration: null, width: 64, height: 64,
    });
    const job = store.createJob({ kind: "render", request });
    store.savePlan(job.id, request.composition);
    assert.equal(existsSync(join(root, "jobs.sqlite")), false);
    assert.equal(JSON.parse(await readFile(join(root, "assets", asset.id, "asset.json"), "utf8")).id, asset.id);
    assert.equal(JSON.parse(await readFile(join(root, "jobs", job.id, "job.json"), "utf8")).request.composition.duration, 1);
    store.close();
    store = new Store(root);
    assert.deepEqual(store.getAsset(asset.id), asset);
    assert.deepEqual(store.getPlan(job.id), request.composition);
    store.close();
    store = undefined;
    await writeFile(join(root, "jobs", job.id, "job.json"), "{invalid");
    assert.throws(() => new Store(root), SyntaxError);
    assert.equal(existsSync(join(root, ".store.lock")), false);
  } finally {
    store?.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("legacy SQLite records migrate read-only and filesystem updates survive a restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "hf-migration-test-"));
  const db = new DatabaseSync(join(root, "jobs.sqlite"));
  const id = randomUUID(), assetId = randomUUID(), now = new Date().toISOString();
  db.exec(`
    CREATE TABLE assets (id TEXT, name TEXT, path TEXT, kind TEXT, duration REAL, width REAL, height REAL);
    CREATE TABLE jobs (id TEXT, kind TEXT, request TEXT, status TEXT, phase TEXT, createdAt TEXT, updatedAt TEXT, error TEXT, outputPath TEXT, plan TEXT);
  `);
  db.prepare("INSERT INTO assets VALUES (?,?,?,?,?,?,?)").run(assetId, "picture.png", join(root, "picture.png"), "image", null, 64, 64);
  db.prepare("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(id, "render", JSON.stringify(request), "running", "rendering", now, now, null, null, JSON.stringify(request.composition));
  db.close();
  let store = new Store(root);
  try {
    assert.equal(store.getAsset(assetId).name, "picture.png");
    assert.deepEqual(store.getInput(id), { kind: "render", request });
    assert.deepEqual(store.getPlan(id), request.composition);
    store.recover();
    assert.equal(store.getJob(id).status, "queued");
    assert.equal(existsSync(join(root, ".filesystem-migration.json")), true);
    const original = new DatabaseSync(join(root, "jobs.sqlite"), { readOnly: true });
    try { assert.equal(original.prepare("SELECT status FROM jobs").get()!.status, "running"); }
    finally { original.close(); }
    store.close();
    store = new Store(root);
    assert.equal(store.getJob(id).status, "queued");
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
