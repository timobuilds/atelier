/* eslint-disable no-console */
/**
 * Phase 1 backend integration test.
 *
 * Spawns the sidecar, walks /tmp/atelier-test-images, ingests each via the same
 * primitives Library uses (sha256 + sharp resize), calls /ingest/analyze on the
 * sidecar, and verifies a manifest-shaped result.
 *
 * Run: node scripts/test-phase-1-backend.mjs
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import sharp from "../node_modules/sharp/lib/index.js";

const SAMPLE_DIR = "/tmp/atelier-test-images";
const SIDECAR_CWD = join(import.meta.dirname, "..", "sidecar");

async function spawnSidecar() {
  const portFileDir = mkdtempSync(join(tmpdir(), "atelier-test-"));
  const portFile = join(portFileDir, "port");
  const proc = spawn("uv", ["run", "python", "-m", "atelier_sidecar",
                            "--port-file", portFile, "--log-level", "warning"], {
    cwd: SIDECAR_CWD,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PYTHONUNBUFFERED: "1" },
  });
  proc.stderr.on("data", (b) => process.stderr.write(`[sidecar stderr] ${b}`));

  const start = Date.now();
  while (Date.now() - start < 30_000) {
    if (existsSync(portFile)) {
      const port = parseInt(readFileSync(portFile, "utf-8").trim(), 10);
      if (!Number.isNaN(port)) {
        // wait for /health
        for (let i = 0; i < 50; i++) {
          try {
            const r = await fetch(`http://127.0.0.1:${port}/health`);
            if (r.ok) return { proc, port, portFile };
          } catch {}
          await wait(150);
        }
      }
    }
    await wait(150);
  }
  proc.kill("SIGKILL");
  throw new Error("sidecar did not become ready");
}

async function shutdownSidecar({ proc, port }) {
  try { await fetch(`http://127.0.0.1:${port}/shutdown`, { method: "POST" }); } catch {}
  for (let i = 0; i < 30; i++) {
    if (proc.exitCode !== null) return;
    await wait(100);
  }
  proc.kill("SIGTERM");
}

async function ingestOne(libraryRoot, sourcePath, port) {
  const buffer = await readFile(sourcePath);
  const hash = createHash("sha256").update(buffer).digest("hex");
  const ext = extname(sourcePath).toLowerCase();

  const imgDir = join(libraryRoot, "images", hash.slice(0, 2));
  const thumbDir = join(libraryRoot, "thumbnails", hash.slice(0, 2));
  await mkdir(imgDir, { recursive: true });
  await mkdir(thumbDir, { recursive: true });

  const imagePath = join(imgDir, `${hash}${ext}`);
  const thumbPath = join(thumbDir, `${hash}_512.jpg`);

  await writeFile(imagePath, buffer);
  const meta = await sharp(buffer).rotate().metadata();
  await sharp(buffer)
    .rotate()
    .resize(512, 512, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toFile(thumbPath);

  const res = await fetch(`http://127.0.0.1:${port}/ingest/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ imageHash: hash, imagePath }),
  });
  if (!res.ok) throw new Error(`analyze failed for ${sourcePath}: ${res.status}`);
  const analysis = await res.json();

  return {
    hash,
    sourcePath,
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    bytes: buffer.length,
    description: analysis.description,
    concepts: analysis.concepts,
    imagePath,
    thumbPath,
  };
}

async function main() {
  if (!existsSync(SAMPLE_DIR)) {
    throw new Error(`missing test sample dir: ${SAMPLE_DIR}`);
  }
  const samples = readdirSync(SAMPLE_DIR)
    .filter((n) => /\.(jpg|jpeg|png|webp)$/i.test(n))
    .map((n) => join(SAMPLE_DIR, n))
    .sort();
  if (samples.length === 0) throw new Error("no sample images");
  console.log(`samples: ${samples.length}`);

  const libRoot = mkdtempSync(join(tmpdir(), "atelier-lib-"));
  console.log(`library root: ${libRoot}`);

  const sidecar = await spawnSidecar();
  console.log(`sidecar ready on port ${sidecar.port}`);

  const results = [];
  let failures = 0;
  try {
    for (const sample of samples) {
      try {
        const r = await ingestOne(libRoot, sample, sidecar.port);
        results.push(r);
        console.log(
          `  ok  ${r.hash.slice(0, 12)}…  ${r.width}×${r.height}  "${r.description.slice(0, 60)}…"`,
        );
      } catch (err) {
        failures++;
        console.error(`  err ${sample}: ${err.message}`);
      }
    }
  } finally {
    await shutdownSidecar(sidecar);
    try { unlinkSync(sidecar.portFile); } catch {}
  }

  // assertions
  const uniqueHashes = new Set(results.map((r) => r.hash));
  const uniqueDescriptions = new Set(results.map((r) => r.description));
  const allHaveConcepts = results.every((r) => Array.isArray(r.concepts) && r.concepts.length > 0);

  console.log("");
  console.log("=== summary ===");
  console.log(`total ingested:        ${results.length}/${samples.length}`);
  console.log(`unique hashes:         ${uniqueHashes.size}`);
  console.log(`unique descriptions:   ${uniqueDescriptions.size}/${results.length} (mock pool=10)`);
  console.log(`all have ≥1 concept:   ${allHaveConcepts ? "yes" : "NO"}`);
  console.log(`failures:              ${failures}`);

  // determinism check: re-run analysis on the same hashes via direct curl
  const sidecar2 = await spawnSidecar();
  let determinismOk = true;
  try {
    for (const r of results) {
      const res = await fetch(`http://127.0.0.1:${sidecar2.port}/ingest/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageHash: r.hash }),
      });
      const second = await res.json();
      if (second.description !== r.description) {
        console.error(`  determinism FAIL: ${r.hash.slice(0, 12)}…`);
        determinismOk = false;
      }
    }
  } finally {
    await shutdownSidecar(sidecar2);
  }
  console.log(`determinism (mock):    ${determinismOk ? "yes" : "NO"}`);

  // exit code reflects success
  const ok =
    failures === 0 &&
    results.length === samples.length &&
    uniqueHashes.size === results.length &&
    allHaveConcepts &&
    determinismOk;
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
