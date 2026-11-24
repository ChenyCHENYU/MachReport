import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { Writable } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const filename = fileURLToPath(import.meta.url);
const root = resolve(dirname(filename), "..");
const columns = Array.from({ length: 8 }, (_, index) => ({ field: `c${index}`, header: `Column ${index}`, widthMm: 22 }));
const row = index => Object.fromEntries(columns.map((column, field) => [column.field, field === 0 ? `ID-${String(index).padStart(6, "0")}` : field === 1 ? index : `value-${index}-${field}`]));
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 120_000 });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.error ?? ""}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  return result.stdout.trim();
}
async function measure(operation) {
  const loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable();
  let timer;
  try {
    const primingStarted = performance.now();
    // reset() clears Node's timing baseline too. Keep the first actual sample so an
    // immediately synchronous operation still contributes its delayed timer tick.
    for (let turn = 0; turn < 5 && loop.count === 0; turn++) await wait(20);
    assert.ok(loop.count > 0, "Event-loop histogram did not establish a timer baseline");
    const primingMs = performance.now() - primingStarted, primingSamples = loop.count;
    const initial = process.memoryUsage(), sampledPeak = { ...initial };
    const sample = () => {
      const usage = process.memoryUsage();
      for (const key of Object.keys(sampledPeak)) sampledPeak[key] = Math.max(sampledPeak[key], usage[key]);
    };
    timer = setInterval(sample, 5);
    const started = performance.now(), details = await operation(), durationMs = performance.now() - started;
    sample();
    const memoryBytes = { initial, sampledPeak, end: process.memoryUsage(), processPeakRss: process.resourceUsage().maxRSS * 1024 };
    clearInterval(timer);
    // Let the already-armed histogram timer observe the final blocked interval. This wait
    // belongs to measurement housekeeping, outside duration and memory snapshots above.
    const trailingStarted = performance.now(); await wait(20);
    return { ...details, durationMs, memoryBytes, eventLoopDelayMs: { p95: loop.percentile(95) / 1e6, max: loop.max / 1e6, samples: loop.count, resolutionMs: 10, primingMs, primingSamples, histogramIncludesPriming: true, trailingMs: performance.now() - trailingStarted }, samplingIntervalMs: 5 };
  } finally { clearInterval(timer); loop.disable(); }
}
async function prepare(packagePath, rows) {
  const core = await import(pathToFileURL(resolve(packagePath, "dist/index.js")).href);
  const { createReportRuntime } = await import(pathToFileURL(resolve(packagePath, "dist/server.js")).href);
  const template = core.createTableTemplate({ columns, title: "Capacity fixture", layout: "wide" });
  const runtime = createReportRuntime({ reports: { sample: { template, datasets: { detail: Array.from({ length: rows }, (_, index) => row(index)) } } } });
  return { runtime, prepared: await runtime.prepare({ reportIds: ["sample"] }) };
}
async function buffered(packagePath) {
  let files;
  const { runtime, prepared } = await prepare(packagePath, 2_000);
  const result = await measure(async () => {
    files = await Promise.all(["pdf", "xlsx"].map(format => runtime.exportPrepared({ prepared, format })));
    for (const file of files) {
      assert.equal(file.stats.rows, 2_000);
      assert.equal(file.stats.outputBytes, file.bytes.byteLength);
      assert.ok(file.bytes.byteLength > 100);
    }
    assert.equal(new TextDecoder().decode(files[0].bytes.subarray(0, 4)), "%PDF");
    assert.deepEqual([...files[1].bytes.subarray(0, 2)], [0x50, 0x4b]);
    return { rows: 2_000, columns: columns.length, concurrentOutputs: 2, pages: prepared.stats.pages, outputBytes: files.map(file => ({ format: file.format, bytes: file.bytes.byteLength })) };
  });
  // Read back after the measured interval so validation allocations do not inflate the encoding samples.
  const { renderPlanToWorkbook } = await import(pathToFileURL(resolve(packagePath, "dist/xlsx.js")).href);
  const { workbook } = await renderPlanToWorkbook({ schemaVersion: prepared.plan.schemaVersion, pages: [] });
  await workbook.xlsx.load(files[1].bytes);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.rowCount, 2_002); // title, header, all data rows
  assert.equal(sheet.getCell("A3").value, row(0).c0);
  assert.equal(sheet.getCell("B3").value, 0);
  assert.equal(sheet.getCell("A2002").value, row(1_999).c0);
  return { ...result, readback: { rows: 2_000, firstZeroPreserved: true, lastRowPreserved: true } };
}
async function zipCancellation(packagePath) {
  const { prepared } = await prepare(packagePath, 2_000);
  const { renderPlanToWorkbook, renderPlanToXlsx } = await import(pathToFileURL(resolve(packagePath, "dist/xlsx.js")).href);
  const { workbook } = await renderPlanToWorkbook({ schemaVersion: prepared.plan.schemaVersion, pages: [] });
  const prototype = Object.getPrototypeOf(workbook.xlsx), original = prototype.writeBuffer;
  const controller = new AbortController(), reason = new Error("capacity-fixture-cancel");
  let zipStarted = false, cancelledAt, cancelTimer;
  // This isolated process observes the real codec entry; it neither stalls nor mocks compression.
  prototype.writeBuffer = function (...args) {
    zipStarted = true;
    const result = original.apply(this, args);
    cancelTimer = setImmediate(() => { cancelledAt = performance.now(); controller.abort(reason); });
    return result;
  };
  try {
    return await measure(async () => {
      await assert.rejects(renderPlanToXlsx(prepared.plan, { signal: controller.signal }), error => error === reason);
      assert.equal(zipStarted, true); assert.ok(cancelledAt !== undefined);
      return { rows: 2_000, zipStarted, cancelled: true, cancellation: "cooperative; final ZIP completes before rejection", cancellationLatencyMs: performance.now() - cancelledAt };
    });
  } finally { prototype.writeBuffer = original; clearImmediate(cancelTimer); }
}
async function outputBudget(packagePath) {
  const { runtime, prepared } = await prepare(packagePath, 100);
  const { createReportRuntime } = await import(pathToFileURL(resolve(packagePath, "dist/server.js")).href);
  const bounded = createReportRuntime({ reports: {}, budget: { maxOutputBytes: 64 } });
  await assert.rejects(bounded.exportPrepared({ prepared, format: "xlsx" }), error => error.code === "budget" && error.path === "$.budget.maxOutputBytes");
  assert.ok((await runtime.exportPrepared({ prepared, format: "xlsx" })).bytes.byteLength > 64);
  return { rows: 100, outputBudgetBytes: 64, budgetRejected: true, checkStage: "after encoding; not a process memory limit" };
}
async function slowStream(packagePath, directory) {
  const { writeRowsToXlsx } = await import(pathToFileURL(resolve(packagePath, "dist/xlsx-node.js")).href);
  const target = resolve(directory, "slow-stream.xlsx");
  const { createWriteStream } = await import("node:fs");
  const file = createWriteStream(target);
  let sourceRows = 0, downstreamBytes = 0, peakWritableBytes = 0, delayedWrites = 0, sawBackpressure = false, maxChunkBytes = 0;
  const destination = new Writable({ highWaterMark: 1_024, write(chunk, _encoding, callback) {
    downstreamBytes += chunk.length; peakWritableBytes = Math.max(peakWritableBytes, this.writableLength);
    maxChunkBytes = Math.max(maxChunkBytes, chunk.length);
    delayedWrites++;
    setTimeout(() => file.write(chunk, callback), 1);
  }, final(callback) { file.end(callback); }, destroy(error, callback) { file.destroy(); callback(error); } });
  function* rows() { for (let index = 0; index < 10_000; index++) { sourceRows++; yield row(index); } }
  const metrics = await measure(async () => {
    const result = await writeRowsToXlsx(rows(), { stream: destination, columns: columns.map(column => ({ key: column.field, header: column.header })), batchSize: 64, onProgress: () => { sawBackpressure ||= destination.writableNeedDrain; } });
    assert.equal(result.rowsWritten, 10_000); assert.equal(sourceRows, 10_000); assert.ok(destination.writableFinished);
    return { rows: sourceRows, columns: columns.length, outputBytes: downstreamBytes, delayedWrites, peakWritableBytes, sampledBackpressure: sawBackpressure, maxChunkBytes };
  });
  const require = createRequire(resolve(root, "packages/mach-report/package.json"));
  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await readFile(target));
  assert.equal(workbook.worksheets[0].rowCount, 10_001);
  assert.equal(workbook.worksheets[0].getCell("A10001").value, row(9_999).c0);
  assert.equal(workbook.worksheets[0].getCell("B2").value, 0);
  return { ...metrics, readback: { rows: 10_000, firstZeroPreserved: true, lastRowPreserved: true } };
}
async function scenario(name, packagePath, directory) {
  if (name === "buffered-pair") return buffered(packagePath);
  if (name === "xlsx-zip-cancel") return zipCancellation(packagePath);
  if (name === "output-budget") return outputBudget(packagePath);
  if (name === "slow-stream") return slowStream(packagePath, directory);
  throw new TypeError(`Unknown scenario ${name}`);
}
if (process.argv[2] === "--scenario") {
  const name = process.argv[3];
  console.log(JSON.stringify({ scenario: name, ...await scenario(name, process.argv[4], process.argv[5]) }));
} else {
  const scratch = mkdtempSync(resolve(tmpdir(), "mach-report-capacity-"));
  try {
    const archiveArgument = process.argv.find(arg => arg.endsWith(".tgz"));
    if (!archiveArgument) run("pnpm", ["--filter", "@agile-team/mach-report", "pack", "--pack-destination", scratch], root);
    const archive = archiveArgument ? resolve(archiveArgument) : resolve(scratch, readdirSync(scratch).find(name => name.endsWith(".tgz")) ?? "missing.tgz");
    run("tar", ["-xzf", archive], scratch);
    mkdirSync(resolve(scratch, "node_modules/@agile-team"), { recursive: true });
    const packagePath = resolve(scratch, "package");
    symlinkSync(packagePath, resolve(scratch, "node_modules/@agile-team/mach-report"), "dir");
    const scenarios = ["buffered-pair", "xlsx-zip-cancel", "output-budget", "slow-stream"].map(name => JSON.parse(run(process.execPath, [filename, "--scenario", name, packagePath, scratch], scratch)));
    const manifest = JSON.parse(await readFile(resolve(packagePath, "package.json"), "utf8"));
    const report = { package: { name: manifest.name, version: manifest.version, archiveSha256: createHash("sha256").update(await readFile(archive)).digest("hex") }, environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model }, fixture: "deterministic synthetic scalar rows; no business data", memoryPolicy: "informational per-process measurements; no GC-dependent threshold; 5ms samples can miss synchronous transients", scenarios };
    const outputIndex = process.argv.indexOf("--output");
    if (outputIndex >= 0) {
      if (!process.argv[outputIndex + 1]) throw new TypeError("--output requires a JSON path");
      await writeFile(resolve(process.argv[outputIndex + 1]), `${JSON.stringify(report, null, 2)}\n`);
    }
    console.log(JSON.stringify(report, null, 2));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
