#!/usr/bin/env node
/**
 * Benchmark mcpgen against 40 real OpenAPI specs.
 *
 * For every spec listed in bench/real-apis.json this downloads the pinned copy
 * from APIs-guru, runs the built CLI on it (generate → install → build → boot →
 * smoke, without an API key) and prints one row per spec. It exits non-zero when
 * fewer specs pass than `minimumPassing`, so a regression fails the job.
 *
 *   pnpm build && node scripts/bench-real-apis.mjs [filter…]
 *
 * With filters, only the specs whose name contains one of them run, and the
 * minimum is not enforced. Everything it writes goes into `.bench/` (ignored by
 * git), including `results.json` and one log per spec.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = join(repoRoot, "packages", "cli", "dist", "index.js");
const benchDir = join(repoRoot, ".bench");
const CONCURRENCY = 2;
const LIMIT_MS = 5 * 60_000;

/** How the CLI labels each verification stage in its progress output. */
const STAGES = [
  ["install deps", "install"],
  ["build", "build"],
  ["boot + tools/list", "boot"],
  ["smoke-call tools", "smoke"],
];

const config = JSON.parse(
  readFileSync(join(repoRoot, "bench", "real-apis.json"), "utf8"),
);
const slug = (entry) => entry.replace(/[^A-Za-z0-9._-]+/g, "_");

/** Download one spec unless this exact revision is already on disk. */
async function download(entry) {
  const dir = join(benchDir, "specs", config.commit);
  const file = join(dir, `${slug(entry)}.yaml`);
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  const path = entry.split("/").map(encodeURIComponent).join("/");
  const url = `https://raw.githubusercontent.com/APIs-guru/openapi-directory/${config.commit}/APIs/${path}/openapi.yaml`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      // Rename into place so an interrupted download is never reused.
      writeFileSync(`${file}.part`, await res.text());
      renameSync(`${file}.part`, file);
      return file;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

/** Run the CLI on one spec, killing its whole process group at the limit. */
function generate(specFile, outDir, workDir) {
  const env = { ...process.env, TMPDIR: workDir, NO_COLOR: "1" };
  // The benchmark measures the mode without an API key.
  delete env.ANTHROPIC_API_KEY;
  delete env.MCPGEN_ANTHROPIC_API_KEY;
  delete env.MCPGEN_API_BASE_URL;
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [cli, "generate", specFile, "--out", outDir],
      { env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      process.kill(-child.pid, "SIGKILL");
    }, LIMIT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut });
    });
  });
}

function countTools(outDir) {
  try {
    return readdirSync(join(outDir, "src", "tools")).filter(
      (f) => f !== "index.ts",
    ).length;
  } catch {
    return 0;
  }
}

/** Work out which stage a failed run stopped in, and why. */
function explainFailure(output, timedOut) {
  if (timedOut) return { stage: "timeout", reason: "hit the 5-minute limit" };
  for (const [label, stage] of STAGES) {
    const line = output.split("\n").find((l) => l.includes(`❌ ${label} — `));
    if (line) return { stage, reason: line.split(" — ").slice(1).join(" — ") };
  }
  const error = output.match(/✘ mcpgen generate:\s*(.*)/);
  return {
    stage: "generate",
    reason: error?.[1] ?? output.trim().split("\n").at(-1) ?? "",
  };
}

async function runOne(entry, workRoot) {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let specFile;
  try {
    specFile = await download(entry);
  } catch (error) {
    const reason = String(error?.message ?? error);
    return {
      entry,
      ok: false,
      stage: "download",
      tools: 0,
      seconds: seconds(),
      reason,
    };
  }
  const outDir = join(benchDir, "out", slug(entry));
  rmSync(outDir, { recursive: true, force: true });
  const workDir = mkdtempSync(join(workRoot, "run-"));
  const { code, output, timedOut } = await generate(specFile, outDir, workDir);
  rmSync(workDir, { recursive: true, force: true });
  writeFileSync(join(benchDir, "logs", `${slug(entry)}.log`), output);

  const ok = code === 0 && !timedOut;
  const failure = ok
    ? { stage: "", reason: "" }
    : explainFailure(output, timedOut);
  return {
    entry,
    ok,
    tools: countTools(outDir),
    seconds: seconds(),
    ...failure,
  };
}

function printRow(row) {
  console.log(
    [
      row.ok ? "pass" : "FAIL",
      row.stage.padEnd(8),
      String(row.tools).padStart(5),
      `${row.seconds}s`.padStart(6),
      ` ${row.entry}`,
      row.reason ? ` — ${row.reason.slice(0, 160)}` : "",
    ].join(" "),
  );
}

async function main() {
  if (!existsSync(cli)) {
    console.error("bench: the CLI is not built — run `pnpm build` first.");
    process.exit(2);
  }
  const filters = process.argv.slice(2);
  const entries = config.specs.filter(
    (e) => filters.length === 0 || filters.some((f) => e.includes(f)),
  );
  mkdirSync(join(benchDir, "logs"), { recursive: true });
  // Outside the repo, so generated servers can't resolve the repo's packages.
  const workRoot = mkdtempSync(join(tmpdir(), "mcpgen-bench-"));

  console.log("     stage    tools   time  spec");
  const rows = [];
  const queue = [...entries];
  const worker = async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      const row = await runOne(entry, workRoot);
      rows.push(row);
      printRow(row);
    }
  };
  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }

  rows.sort((a, b) => entries.indexOf(a.entry) - entries.indexOf(b.entry));
  writeFileSync(
    join(benchDir, "results.json"),
    `${JSON.stringify(rows, null, 2)}\n`,
  );
  const passed = rows.filter((r) => r.ok).length;
  console.log(`\n${passed} of ${rows.length} specs passed.`);
  if (filters.length === 0 && passed < config.minimumPassing) {
    console.error(`bench: expected at least ${config.minimumPassing}.`);
    process.exit(1);
  }
}

await main();
