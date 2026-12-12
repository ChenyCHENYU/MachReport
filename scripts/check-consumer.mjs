import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packReleaseArtifact } from "./release-artifact.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = resolve(root, "packages/mach-report");
const scratch = mkdtempSync(resolve(tmpdir(), "mach-report-consumer-"));
const packageRequire = createRequire(resolve(packageDir, "package.json"));

function run(command, args, cwd = scratch) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} failed:\n${result.stdout ?? ""}${result.stderr ?? ""}${result.error ?? ""}`);
}

try {
  const destination = process.env.MR_VERIFY_ARTIFACT_DIR;
  const providedArchive = process.argv[2] ?? (destination ? packReleaseArtifact(destination) : undefined);
  if (!providedArchive) run("pnpm", ["--filter", "@agile-team/mach-report", "pack", "--pack-destination", scratch], root);
  const archive = providedArchive ? resolve(providedArchive) : readdirSync(scratch).find((name) => name.endsWith(".tgz"));
  if (!archive) throw new Error("Missing packed npm archive");
  run("tar", ["-xzf", resolve(scratch, archive)]);
  const extracted = resolve(scratch, "package");
  const manifest = JSON.parse(readFileSync(resolve(extracted, "package.json"), "utf8"));
  if (!manifest.exports["."].import.default.startsWith("./dist/")) throw new Error("Packed exports still point to source");
  const encodingEntry = manifest.exports["./worker/encoding"];
  if (typeof encodingEntry !== "string" || !readFileSync(resolve(extracted, encodingEntry), "utf8").trim()) throw new Error("Missing built-in encoding Worker asset");
  for (const file of ["README.md", "LICENSE", "LICENSING.md"]) readFileSync(resolve(extracted, file), "utf8");
  if (/\]\(\.\/|\b(?:src|href)="\.\//.test(readFileSync(resolve(extracted, "README.md"), "utf8"))) throw new Error("Packed README has relative repository links");

  mkdirSync(resolve(scratch, "node_modules/@agile-team"), { recursive: true });
  symlinkSync(extracted, resolve(scratch, "node_modules/@agile-team/mach-report"), "dir");
  // 模拟公开的类型依赖与可选 Vue peer；刻意不安装 ExcelJS/PDF/SQL 源依赖。
  mkdirSync(resolve(scratch, "node_modules/@types"), { recursive: true });
  const nodeTypes = dirname(packageRequire.resolve("@types/node/package.json"));
  symlinkSync(nodeTypes, resolve(scratch, "node_modules/@types/node"), "dir");
  const nodeTypesRequire = createRequire(resolve(nodeTypes, "package.json"));
  symlinkSync(dirname(nodeTypesRequire.resolve("undici-types/package.json")), resolve(scratch, "node_modules/undici-types"), "dir");
  const frameworkFreeEntries = ["", "/pdf", "/xlsx", "/sql", "/server", "/server/node", "/worker", "/analytics", "/xlsx/node", "/codes"];
  writeFileSync(resolve(scratch, "without-vue.mjs"), frameworkFreeEntries.map((path) => `await import("@agile-team/mach-report${path}");`).join("\n"));
  writeFileSync(resolve(scratch, "without-vue.cjs"), frameworkFreeEntries.map((path) => `require("@agile-team/mach-report${path}");`).join("\n"));
  run(process.execPath, ["without-vue.mjs"]);
  run(process.execPath, ["without-vue.cjs"]);
  symlinkSync(dirname(packageRequire.resolve("vue/package.json")), resolve(scratch, "node_modules/vue"), "dir");
  writeFileSync(resolve(scratch, "font.ttf"), readFileSync(resolve(packageDir, "src/pdf/__tests__/fixtures/cjk-outline.ttf")));

  const runtime = `
process.on("warning", warning => {
  if (warning.code === "DEP0005") throw warning;
});
const documents = server.createMemoryReportDocumentStore();
const documentIdentity = {scope:"consumer",id:"window",version:"v1",plan:{schemaVersion:core.RENDER_PLAN_SCHEMA_VERSION}};
await server.writeReportDocument(documents,{...documentIdentity,pages:[{pageWidthMm:80,pageHeightMm:55,components:[]}]});
const documentSource = server.createReportDocumentSource(documents,documentIdentity);
const documentWindow = await documentSource.load({fromPage:0,limit:1});
if(documentWindow.manifest.state!=="complete" || documentWindow.pages.length!==1 || typeof vue.ReportDocumentPreview!=="object") throw new Error("Packed document preview contract failed");
const labelTemplate = core.createLabelTemplate({ dataset: "labels", rowKey: "id", components: [
  { kind: "text", leftMm: 2, topMm: 2, widthMm: 60, heightMm: 6, binding: { field: "id" } },
  { kind: "qrcode", leftMm: 30, topMm: 15, widthMm: 25, heightMm: 25, binding: { field: "id" } }
] });
const labels = await core.createReportSource({ labels: core.defineLabelReport({ template: labelTemplate, rows: [{ id: "000001" }, { id: "000002" }] }) })({ reportIds: ["labels"], params: {} });
const codes = await import("@agile-team/mach-report/codes");
const encodedLabels = await core.resolvePlanAssets(labels, { assetRenderers: codes.createCodeAssetRenderers() });
if (encodedLabels.plan.pages.length !== 2 || !encodedLabels.plan.pages[0].components[1].imageData.startsWith("data:image/png;base64,")) throw new Error("Packed record labels/codes failed");
const labelPdf = await pdf.renderPlanToPdf(encodedLabels.plan);
if (labelPdf.bytes[0] !== 37) throw new Error("Packed label PDF failed");
const compound = core.validateReportParams([{ field: "plants", type: "multiSelect" }, { field: "range", type: "numberRange" }], { plants: ["0001", "0002"], range: [0, 2] });
if (!compound.ok || compound.values.plants !== '["0001","0002"]' || compound.typedValues.range[0] !== 0) throw new Error("Packed compound parameter contract failed");
const validationRules = [{ id: "balance", assert: { all: [{ field: "output", op: ">=", value: 0 }, { field: "output", op: "<=", right: { field: "input" } }] }, message: "Invalid balance" }];
const validationIssues = core.validateReportDataset([{ id: "A", input: 1, output: 2 }], { rowKey: "id", rules: validationRules });
if (validationIssues.length !== 1) throw new Error("Packed candidate validation failed");
try { core.assertReportValidation(validationIssues); throw new Error("Validation did not block"); } catch (error) { if (!(error instanceof core.ReportValidationError)) throw error; }
const compared = core.compareReportData({ datasetId: "detail", rows: [{ rowKey: "A", values: { n: "9007199254740993.001" } }] }, { datasetId: "detail", rows: [{ rowKey: "A", values: { n: "9007199254740993.003" } }] }, { fields: [{ field: "n", type: "decimal" }] });
if (compared.differences[0].delta !== "0.002") throw new Error("Packed decimal comparison failed");
const boundChart = core.createReportChartData([{ shift: "A", n: "1.1" }, { shift: "A", n: "2.2" }], { dataset: "detail", categoryField: "shift", type: "bar", measures: [{ field: "n", op: "sum", numeric: "decimal" }] });
if (boundChart.series[0].values[0] !== 3.3) throw new Error("Packed declarative chart aggregation failed");
const visual = core.createTableTemplate({ columns: [{ field: "n", header: "Value", visual: { kind: "dataBar" } }] });
const visualExcel = await xlsx.renderPlanToXlsx(core.paginateTemplate(visual, { detail: [{ n: 2 }] }).plan, { fidelity: "strict" });
if (!visualExcel.notes?.length || visualExcel.warnings.length) throw new Error("Packed static data-bar semantics failed");
const template = core.createTemplate().page("a4").text("Consumer", { leftMm: 10, topMm: 10, widthMm: 80, heightMm: 8 }).build();
const { plan } = core.paginateTemplate(template, {});
const tableTemplate = core.createTableTemplate({ title: "Consumer", columns: [{ header: "Name", field: "name" }, { header: "Qty", field: "qty", widthMm: 25 }] });
const tablePlan = core.paginateTemplate(tableTemplate, { detail: [{ name: "Item", qty: 3 }] }).plan;
if (!tablePlan.pages[0]?.components.some(c => c.grid)) throw new Error("Missing standard table output");
const document = core.defineReportTemplate({ id: "managed", name: "Managed", revision: "1", template: tableTemplate });
const preflight = await core.reviewReportTemplateAsync(document, { fixtures: [{ name: "zero", datasets: { detail: [{ name: "0001", qty: 0 }] } }] });
if (!preflight.ok || preflight.samples.length !== 1) throw new Error("Packed cooperative template review failed");
const templates = core.createTemplateRegistry([core.parseReportTemplate(core.serializeReportTemplate(document))]);
const managed = core.createReportSource({ managed: { template: () => templates.get("managed").template, load: () => ({ detail: [{ name: "00123", qty: 3 }] }) } });
const managedPlan = await managed({ reportIds: ["managed"], params: {} });
const managedGrids = managedPlan.pages[0].components.filter(c => c.grid).map(c => c.grid);
if (managedGrids[0].cells[0][0].style.align !== "center" || managedGrids[1].cells[0][1].style.align !== "center" || managedGrids[1].cells[0][0].style.align !== "left") throw new Error("Missing independent automatic alignment");
const rawExcel = await xlsx.renderPlanToXlsx(managedPlan, { valueMode: "raw", paperSize: "auto" });
if (rawExcel.workbook.worksheets[0].getCell("B3").value !== 3) throw new Error("Raw Excel number was lost");
if (rawExcel.workbook.worksheets[0].getCell("B3").alignment.horizontal !== "center") throw new Error("Default numeric alignment was lost in Excel");
const explicitAlignmentPlan = core.paginateTemplate(core.createTableTemplate({ columns: [{ header: "Qty", field: "qty", align: "right" }] }), { detail: [{ qty: 3 }] }).plan;
const explicitBody = explicitAlignmentPlan.pages[0].components.find(component => component.table?.role === "body");
if (explicitBody.grid.cells[0][0].style.align !== "right") throw new Error("Explicit alignment was lost");
const wideColumns = Array.from({ length: 82 }, (_, index) => ({ header: "Column " + index, field: "c" + index }));
const wideTemplate = core.createTableTemplate({ layout: "wide", title: "Wide Consumer", columns: wideColumns });
const wideRows = Array.from({ length: 100 }, (_, row) => Object.fromEntries(wideColumns.map((column, col) => [column.field, row * 1000 + col])));
const widePlan = core.paginateTemplate(wideTemplate, { detail: wideRows }).plan;
if (widePlan.pages.length < 2 || widePlan.pages[0].layout !== "wide" || widePlan.pages[0].pageWidthMm < 2400) throw new Error("Wide template lost natural column widths");
const wideExcel = await xlsx.renderPlanToXlsx(widePlan, { sheetMode: "auto", paperSize: "a3" });
const wideSheet = wideExcel.workbook.worksheets[0];
if (wideExcel.workbook.worksheets.length !== 1 || wideSheet.columnCount !== 82 || wideSheet.rowCount !== 102 || wideSheet.getCell(102, 82).value !== 99081) throw new Error("Continuous Excel lost wide columns or logical rows");
if (wideSheet.pageSetup.paperSize !== 8 || wideExcel.warnings.length) throw new Error("Optional A3 printing was lost");
const source = core.createReportSource({ consumer: core.defineReport({ template, load: () => ({}) }) });
const loaded = await source({ reportIds: ["consumer"], params: {} });
if (loaded.pages.length !== plan.pages.length) throw new Error("Invalid report source output");
const pdfResult = await pdf.renderPlanToPdf(plan);
const xlsxResult = await xlsx.renderPlanToXlsx(plan);
if (new TextDecoder().decode(pdfResult.bytes.slice(0, 5)) !== "%PDF-") throw new Error("Invalid PDF");
if (new Uint8Array(xlsxResult.buffer)[0] !== 0x50) throw new Error("Invalid XLSX");
if (typeof sql.compileDynamicSql !== "function") throw new Error("Missing SQL API");
if (typeof vue.useMachReport !== "function" || typeof vue.createTableTemplate !== "function" || typeof vue.defineLabelReport !== "function" || typeof vue.createProviderEditing !== "function" || typeof asyncVue.preloadMachReport !== "function" || typeof asyncVue.defineMachReportConfig !== "function" || typeof asyncVue.defineMachReportPreset !== "function") throw new Error("Missing Vue runtime API");
const contract = { rowKey: "id", fields: [{ field: "id", type: "text", semanticRole: "identifier" }, { field: "qty", type: "number", required: true }] };
if (!core.validateDatasetRows([{ id: "0001", qty: 0 }], contract).ok || core.columnsFromContract(contract)[0].semanticRole !== "identifier") throw new Error("Invalid data contract runtime");
const runtime = server.createReportRuntime({ reports: { sample: { template: tableTemplate, datasets: { detail: [{ name: "0001", qty: 0 }] } } } });
const prepared = await runtime.prepare({ reportIds: ["sample"] });
const remoteExcel = await runtime.export({ reportIds: ["sample"], format: "xlsx" });
if (!prepared.stats.pages || remoteExcel.bytes[0] !== 0x50 || remoteExcel.stats.outputBytes !== remoteExcel.bytes.byteLength) throw new Error("Invalid Node runtime/export");
const automatic = nodeServer.createNodeAutoReportExporter({ mode: "worker" });
try {
  const isolated = await automatic.exportPrepared({ prepared, format: "xlsx" });
  if (isolated.bytes[0] !== 80 || isolated.execution.mode !== "worker" || !isolated.execution.hardCancellation) throw new Error("Packed automatic Node encoding failed");
  const fontFixture = await (await import("node:fs/promises")).readFile("font.ttf");
  const fontBytes = Uint8Array.from(fontFixture);
  const fontFaces = { regular: fontBytes, bold: fontBytes, italic: fontBytes, boldItalic: fontBytes };
  const fontPage = core.createTemplate().page(80, 70);
  for (const [index, style] of [{}, { bold: true }, { italic: true }, { bold: true, italic: true }].entries()) {
    fontPage.text("炼钢日报", { leftMm: 4, topMm: 4 + index * 12, widthMm: 70, heightMm: 10 }, style);
  }
  const fontRuntime = server.createReportRuntime({ reports: { fonts: { template: fontPage.build(), datasets: {} } } });
  const fontPrepared = await fontRuntime.prepare({ reportIds: ["fonts"], pdf: { customFontFaces: fontFaces } });
  const fontOutput = await automatic.exportPrepared({ prepared: fontPrepared, format: "pdf", pdf: { customFontFaces: fontFaces }, fidelity: "strict" });
  if (fontOutput.execution.mode !== "worker" || fontBytes.byteLength !== fontFixture.byteLength || !fontBytes.every((byte, index) => byte === fontFixture[index])) throw new Error("Packed font Worker detached or mutated host bytes");
  // Read with the published codec's own PDF document class; no private PDF dependency is installed.
  const decodedFonts = await pdfResult.pdfDoc.constructor.load(fontOutput.bytes);
  const fontResources = decodedFonts.context.enumerateIndirectObjects().filter(([, object]) => typeof object.entries === "function" && object.entries().some(([key, value]) => key.toString() === "/Subtype" && value.toString() === "/Type0"));
  if (decodedFonts.getPageCount() !== 1 || fontResources.length !== 1 || fontOutput.diagnostics.length) throw new Error("Packed font Worker lost shared faces or strict PDF fidelity");
} finally { automatic.dispose(); }
const confirmedPdf = await runtime.exportPrepared({ prepared, format: "pdf" });
if (confirmedPdf.bytes[0] !== 37 || confirmedPdf.stats.pages !== prepared.plan.pages.length) throw new Error("Packed prepared output failed");
const sheetPlan = core.imposeLabelSheets(encodedLabels.plan, { paper: "a4", columns: 2, rows: 4, marginMm: 5, gapMm: 2, startSlot: 1 });
if (sheetPlan.pages.length !== 1 || sheetPlan.pages[0].pageWidthMm !== 210 || sheetPlan.pages[0].meta.labelSheet.slots[0].sourcePageIndex !== 0) throw new Error("Packed physical label imposition failed");
const labelManifest = await server.runLabelStream((async function* () { yield { id: "A001" }; yield { id: "A002" }; })(), {
  template: labelTemplate, batchSize: 1,
  runtime: { assets: { assetRenderers: codes.createCodeAssetRenderers() } },
  execute: async (_prepared, context) => { const artifact = await context.export({ format: "pdf" }); return { key: "labels/" + context.index, format: artifact.format, bytes: artifact.bytes.byteLength }; }
});
if (labelManifest.rows !== 2 || labelManifest.chunks.length !== 2 || labelManifest.chunks[1].rowOffset !== 1) throw new Error("Packed label stream failed");
const instances = server.createReportGenerationService({ runtime, instances: server.createMemoryReportInstanceStore(), templateRevisions: { sample: "v1" } });
const instance = await instances.generate({ scope: "consumer", id: "saved", title: "Saved", reportIds: ["sample"], expectedRevision: null });
const savedExcel = await instances.exportInstance({ scope: instance.scope, id: instance.id, revision: instance.revision, format: "xlsx" });
if (!instance.output || savedExcel.stats.rows !== 1 || savedExcel.bytes[0] !== 0x50) throw new Error("Packed saved-instance output failed");
const collected = [];
const destination = new nodeStream.Writable({ write(chunk, _encoding, done) { collected.push(Buffer.from(chunk)); done(); } });
const streamed = await nodeXlsx.writeRowsToXlsx((async function* () { yield { id: "0001", qty: 0 }; yield { id: "0002", qty: 2 }; })(), { stream: destination, columns: [{ key: "id" }, { key: "qty" }], batchSize: 1 });
const streamedWorkbook = new xlsxResult.workbook.constructor();
await streamedWorkbook.xlsx.load(Buffer.concat(collected));
const streamedSheet = streamedWorkbook.worksheets[0];
if (streamed.rowsWritten !== 2 || streamedSheet.rowCount !== 3 ||
    streamedSheet.getCell("A2").value !== "0001" || streamedSheet.getCell("B2").value !== 0 ||
    streamedSheet.getCell("A3").value !== "0002" || streamedSheet.getCell("B3").value !== 2) {
  throw new Error("Packed streaming XLSX lost rows or cell types");
}
const manager = core.createTemplateManager(core.createMemoryTemplateStore());
const draft = await manager.saveDraft(document, { expectedRevision: null });
const published = await manager.publish(document.id, { expectedRevision: draft.revision });
if ((await manager.get(document.id)).revision !== published.revision || (await manager.history(document.id)).length !== 1) throw new Error("Invalid template manager");
if (typeof designer.ReportTemplateEditor !== "object" || typeof worker.createBrowserReportExecutor !== "function") throw new Error("Missing optional UI/Worker entry");
const calculated = analytics.computeDataset([{ qty: 2 }], { fields: [{ field: "amount", expression: { op: "multiply", args: [{ field: "qty" }, { value: 3 }] } }] });
if (calculated.rows[0].amount !== 6) throw new Error("Invalid analytics entry");
if (analytics.aggregateRows([{ n: "0.10" }, { n: "0.20" }], { op: "sum", field: "n", numeric: "decimal", digits: 2 }) !== "0.30") throw new Error("Exact decimal aggregation was lost");
if ([...core.paginateTemplatePages(tableTemplate, { detail: [{ name: "Item", qty: 0 }] })].length !== core.countTemplatePages(tableTemplate, { detail: [{ name: "Item", qty: 0 }] })) throw new Error("Incremental pagination mismatch");
const reviewed = await server.reviewReportPublication(document, { fixtures: [{ name: "sample", datasets: { detail: [{ name: "Item", qty: 0 }] } }], formats: ["xlsx"], digest: nodeServer.reportArtifactSha256 });
if (!reviewed.ok || reviewed.artifacts[0]?.digest?.length !== 64) throw new Error("Packed publication gate failed");
const durable = await nodeServer.openFileReportJobStore({ directory: typeof require === "function" ? "durable-cjs" : "durable-esm", maxResultBytes: 32 });
const assert = await import("node:assert/strict");
await assert.rejects(nodeServer.openFileReportDocumentStore({ directory: "invalid-document", maxDocuments: 0 }),
  error => error instanceof server.ReportDocumentError && error.code === "input");
await assert.rejects(nodeServer.openFileReportJobStore({ directory: "invalid-job", maxRecords: 0 }),
  error => error instanceof server.ReportJobError && error.code === "input");
try {
  for (const [scope, service] of [["same-format", server], ["mixed-format", alternateServer]]) {
    const jobs = service.createReportJobService({ store: durable, handlers: { test: () => ({ artifactId: "saved" }), large: () => "x".repeat(64) } });
    try {
      await jobs.submit({ scope, id: "one", kind: "test", payload: { value: 0 } });
      await jobs.runNext("worker");
      assert.equal((await jobs.get(scope, "one"))?.status, "completed");
      await jobs.submit({ scope, id: "two", kind: "large", payload: null });
      await jobs.runNext("worker");
      const failedJob = await jobs.get(scope, "two");
      assert.equal(failedJob?.status, "failed");
      assert.equal(failedJob.error?.code, "result-budget");
    } finally { await jobs.close(); }
  }
} finally { await durable.close(); }
if (typeof designer.ExcelBindingWizard !== "object" || typeof designer.TemplateReviewPanel !== "object" || typeof designer.RuleEditor !== "object" || typeof xlsx.inspectExcelWorkbook !== "function" || typeof xlsx.createExcelBindingDocument !== "function") throw new Error("Missing designer/binding public API");
const executor = nodeServer.createNodeReportExecutor({ filename: new URL("./worker-fixture.mjs", import.meta.url) });
const isolated = await executor.prepare({ reportIds: ["worker"] });
if (!isolated.plan.pages.length) throw new Error("Packed Node Worker did not return a plan");
const isolatedPdf = await executor.exportPrepared({ prepared: isolated, format: "pdf" });
const isolatedExcel = await executor.exportPrepared({ prepared: isolated, format: "xlsx" });
if (isolatedPdf.bytes[0] !== 37 || isolatedExcel.bytes[0] !== 0x50 || isolatedPdf.stats.pages !== isolated.plan.pages.length) throw new Error("Packed Node Worker prepared output failed");
`;
  const entries = { core: "", pdf: "/pdf", xlsx: "/xlsx", sql: "/sql", vue: "/vue", asyncVue: "/vue/async", server: "/server", nodeServer: "/server/node", nodeXlsx: "/xlsx/node", worker: "/worker", designer: "/designer", analytics: "/analytics" };
  const esmImports = Object.entries(entries).map(([name, path]) => `import * as ${name} from "@agile-team/mach-report${path}";`).join("\n");
  const cjsImports = Object.entries(entries).map(([name, path]) => `const ${name} = require("@agile-team/mach-report${path}");`).join("\n");
  writeFileSync(resolve(scratch, "worker-fixture.mjs"), `import { createTableTemplate } from "@agile-team/mach-report"; import { createReportRuntime } from "@agile-team/mach-report/server"; import { serveNodeReportWorker } from "@agile-team/mach-report/server/node"; serveNodeReportWorker(createReportRuntime({ reports: { worker: { template: createTableTemplate({ columns: [{ header: "ID", field: "id" }] }), datasets: { detail: [{ id: "0001" }] } } } }));`);
  writeFileSync(resolve(scratch, "smoke.mjs"), `${esmImports}\nimport * as nodeStream from "node:stream";\nimport { createRequire } from "node:module";\nconst alternateServer = createRequire(import.meta.url)("@agile-team/mach-report/server");\n${runtime}`);
  writeFileSync(resolve(scratch, "smoke.cjs"), `${cjsImports}\nconst nodeStream = require("node:stream");\n(async () => {const alternateServer = await import("@agile-team/mach-report/server");\n${runtime.replace('new URL("./worker-fixture.mjs", import.meta.url)', 'require("node:path").resolve(__dirname, "worker-fixture.mjs")')}})().catch(error => { console.error(error); process.exitCode = 1; });`);
  run(process.execPath, ["--pending-deprecation", "smoke.mjs"]);
  run(process.execPath, ["--pending-deprecation", "smoke.cjs"]);

  const consumer = `import { createTemplate, paginateTemplate, paginateTemplatePages, reviewReportTemplate, reviewReportTemplateAsync, type ReportTemplateReviewProgress, imposeLabelSheets, type LabelSheetOptions } from "@agile-team/mach-report";
import { createCodeAssetRenderers } from "@agile-team/mach-report/codes";
import { validateReportDataset, assertReportValidation, compareReportData, createReportChartData, reportDateDefault, type ReportValidationRule } from "@agile-team/mach-report";
import { renderPlanToXlsx } from "@agile-team/mach-report/xlsx";
import { renderPlanToPdf } from "@agile-team/mach-report/pdf";
import { compileDynamicSql } from "@agile-team/mach-report/sql";
import { machReportPlugin, ReportPreview, ReportDocumentPreview, type ReportDocumentSource, createTemplate as createVueTemplate, createTableTemplate, createLabelTemplate, createReportSource, defineLabelReport, defineReport, defineReportTemplate, parseReportTemplate, serializeReportTemplate, createTemplateRegistry, defineMachReportConfig, useMachReport, type PdfFontCheckResult, type MachReportToolbarOptions, type ReportEmptyState, type ReportPreviewPreferences } from "@agile-team/mach-report/vue";
import AsyncMachReportPlugin, { defineMachReportConfig as configureAsyncReport, defineMachReportPreset, preloadMachReport } from "@agile-team/mach-report/vue/async";
import { createApp } from "vue";
import { createMemoryReportDocumentStore, createReportDocumentSource, createReportRuntime, createReportTaskQueue, reviewReportPublication, createReportJobService, createMemoryReportJobStore, createMemoryReportInstanceStore, createReportGenerationService, runLabelStream, type PreparedReport, type ReportRuntimePreparedExportInput, type ReportInstanceSnapshot, type LabelStreamContext } from "@agile-team/mach-report/server";
import { createNodeReportExecutor, reportArtifactSha256 } from "@agile-team/mach-report/server/node";
import { createBrowserReportExecutor } from "@agile-team/mach-report/worker";
import { writeRowsToXlsx } from "@agile-team/mach-report/xlsx/node";
import { ReportTemplateEditor, ExcelBindingWizard, EXCEL_BINDING_MESSAGES, type ExcelBindingMessages, RuleEditor, TemplateReviewPanel, type TemplateEditorOptions, type TemplateEditorMessages } from "@agile-team/mach-report/designer";
import { computeDataset, createCrossTable, createChartComponents } from "@agile-team/mach-report/analytics";
import { Writable } from "node:stream";
async function consume() {
  const dataRules: ReportValidationRule[] = [{ id: "balance", assert: { all: [{ field: "output", op: ">=", value: 0 }, { field: "output", op: "<=", right: { field: "input" }, numeric: "decimal" }] }, message: "Balance" }];
  assertReportValidation(validateReportDataset([{ id: "A", input: "2", output: "1" }], { rowKey: "id", rules: dataRules }));
  const {diagnosticDetails,locateSource,...oldBindingLabels}=EXCEL_BINDING_MESSAGES;
  const legacyBindingLabels:ExcelBindingMessages=oldBindingLabels;
  void [diagnosticDetails,locateSource,legacyBindingLabels];
  const documentSource: ReportDocumentSource = createReportDocumentSource(createMemoryReportDocumentStore(), {scope:"consumer",id:"document"});
  const documentProps: InstanceType<typeof ReportDocumentPreview>["$props"] = {source:documentSource,height:"500px",messages:{documentLoading:"Loading page"}};
  void documentProps;
  const dataToolProps: InstanceType<typeof ReportPreview>["$props"] = { editable: { validation: { rules: dataRules } }, prefill: { datasetId: "detail", fields: [{ field: "note" }], load: () => [{ rowKey: "A", values: { note: "From history" } }] }, dataComparison: { datasetId: "detail", fields: [{ field: "n", type: "decimal", tolerance: "0.001" }], load: () => [] } };
  const visualChart = createReportChartData([{ shift: "A", n: 0 }], { dataset: "detail", categoryField: "shift", type: "percentBar", measures: [{ field: "n", op: "sum" }] });
  compareReportData({ datasetId: "detail", rows: [] }, { datasetId: "detail", rows: [] }, { fields: [{ field: "n" }] });
  reportDateDefault({ preset: "today", now: 0, timeZone: "Asia/Shanghai" });
  void [dataToolProps, visualChart];
  const assets = createCodeAssetRenderers({ dpi: 203 });
  void assets;
  interface Material { id: string; weight: number }
  const rows: readonly Material[] = [{ id: "0001", weight: 0 }];
  const labels = defineLabelReport({ template: createLabelTemplate({ dataset: "materials", components: [] }), rows });
  await createReportSource({ labels })({ reportIds: ["labels"], params: {} });
  const builder: ReturnType<typeof createTemplate> = createVueTemplate();
  const definition = defineReport({
    template: builder.page("a4").build(),
    load: async ({ params, signal }) => ({ items: [{ name: params.name, qty: signal?.aborted ? 0 : 3 }] }),
    mapData: (data) => ({ detail: data.items })
  });
  const source = createReportSource({ sample: definition });
  createApp({}).use(AsyncMachReportPlugin, {
    reports: { sample: definition },
    config: configureAsyncReport({ presets: { compact: defineMachReportPreset({ showSettings: true, toolbar: { editing: false } }) } }),
  });
  await source({ reportIds: ["sample"], params: {} });
  const toolbar: MachReportToolbarOptions = { editing: false, excelImport: false, exportFormats: ["xlsx", "pdf"] };
  const emptyState: ReportEmptyState = { title: "No rows", description: "Change the query" };
  const previewProps: InstanceType<typeof ReportPreview>["$props"] = { showSettings: true, toolbar, emptyState, "onPreferences-change": (preferences: Readonly<ReportPreviewPreferences>) => { void preferences.search; } };
  const config = defineMachReportConfig({ defaults: { printOptions: { resourceTimeoutMs: 15000, fonts: [{ family: "Report Sans", source: "/report.otf" }], calibration: { offsetXmm: 0, offsetYmm: 1 } }, pdfFontUrl: "/report.otf", showSettings: true, toolbar, preview: { overscanPages: 1 }, xlsx: { valueMode: "raw", sheetMode: "auto", paperSize: "auto" } } });
  const report = useMachReport();
  const { state } = report;
  const loading: boolean = state.loading;
  const fontResult: PdfFontCheckResult = await report.checkPdfFont();
  const simple = createTableTemplate({ title: "Consumer", columns: [{ header: "Name", field: "name", flex: 2, align: "left", headerAlign: "center" }] });
  const wide = createTableTemplate({ layout: "wide", columnWidthMm: 28, columns: [{ header: "Qty", field: "qty" }] });
  await renderPlanToXlsx(paginateTemplate(wide, { detail: [{ qty: 0 }] }).plan, { sheetMode: "continuous", paperSize: "a4" });
  const document = defineReportTemplate({ id: "managed", name: "Managed", template: simple });
  const templates = createTemplateRegistry([parseReportTemplate(serializeReportTemplate(document))]);
  const dynamic = createReportSource({ managed: { template: async () => templates.get("managed")!.template } });
  await dynamic({ reportIds: ["managed"], params: {} });
  void [loading, fontResult, simple, previewProps];
  const exportJob: Promise<void> = report.exportAs("xlsx");
  void exportJob;
  const { plan } = paginateTemplate(createTemplate().page("a4").build(), {});
  const result = await renderPlanToXlsx(plan);
  result.workbook.addWorksheet("custom").getCell("A1").value = 42;
  result.workbook.getWorksheet(1)?.getCell("A1").value;
  await result.workbook.xlsx.writeBuffer();
  const bytes: ArrayBuffer = result.buffer;
  await renderPlanToPdf(plan);
  compileDynamicSql("select 1");
  const runtime = createReportRuntime({ reports: { sample: definition }, budget: { maxPages: 100 } });
  const prepared: PreparedReport = await runtime.prepare({ reportIds: ["sample"], params: {} });
  const preparedInput: ReportRuntimePreparedExportInput = { prepared, format: "pdf", fidelity: "strict" };
  await runtime.exportPrepared(preparedInput);
  const labelSheetOptions: LabelSheetOptions = { paper: "a4", columns: 2, rows: 4, startSlot: 1, offsetMm: { x: 0, y: 0 } };
  imposeLabelSheets(prepared.plan, labelSheetOptions);
  const generation = createReportGenerationService({ runtime, instances: createMemoryReportInstanceStore(), templateRevisions: { sample: "v1" } });
  const savedInstance: ReportInstanceSnapshot = await generation.generate({ scope: "test", id: "one", title: "One", reportIds: ["sample"], expectedRevision: null });
  await generation.exportInstance({ scope: savedInstance.scope, id: savedInstance.id, format: "xlsx" });
  await runLabelStream((async function* (): AsyncGenerator<Material> { yield { id: "A001", weight: 0 }; })(), {
    template: createLabelTemplate({ dataset: "materials", rowKey: "id", components: [] }),
    maxRetainedBytes: 1_000_000,
    execute: async (_prepared, context: LabelStreamContext) => {
      const result = await context.export({ format: "pdf" });
      return { key: String(context.index), format: result.format, bytes: result.bytes.byteLength };
    }
  });
  const queue = createReportTaskQueue({ concurrency: 2, maxQueued: 4 });
  void queue;
  createNodeReportExecutor({ filename: "/worker.mjs" });
  createBrowserReportExecutor(() => new Worker("/worker.js"));
  await writeRowsToXlsx([{ id: "0001" }], { columns: [{ key: "id" }], stream: new Writable({ write(_chunk, _encoding, done) { done(); } }) });
  const editorOptions: TemplateEditorOptions = { modelValue: document, datasets: { detail: [] }, preview: { showExport: false, theme: { shellBg: "#fff" }, assets: { assetRenderers: { qrcode: ({ component }) => component.imageData ?? "data:image/png;base64," } } }, save: async (draft, context) => ({ ...draft, revision: context.expectedRevision }) };
  const editorProps: InstanceType<typeof ReportTemplateEditor>["$props"] = editorOptions;
  const reviewProps: InstanceType<typeof TemplateReviewPanel>["$props"] = { document, datasets: { detail: [] } };
  const wizardProps: InstanceType<typeof ExcelBindingWizard>["$props"] = { datasets: [{ id: "detail", rowKey: "name", fields: [{ field: "name", type: "text" }] }] };
  const list = document.template.pages[0]!.components.find(item => item.kind === "list");
  if (list?.kind === "list") { const rules: InstanceType<typeof RuleEditor>["$props"] = { list }; void rules; }
  for (const page of paginateTemplatePages(document.template, { detail: [] }, { maxCells: 1000 })) void page;
  reviewReportTemplate(document, { fixtures: [{ name: "sample", datasets: { detail: [] } }] });
  await reviewReportTemplateAsync(document, { fixtures: [{ name: "sample", datasets: { detail: [] } }], onProgress: (progress: ReportTemplateReviewProgress) => { void progress.completed; } });
  await reviewReportPublication(document, { fixtures: [{ name: "sample", datasets: { detail: [] } }], digest: reportArtifactSha256 });
  const jobs = createReportJobService({ store: createMemoryReportJobStore(), handlers: { sample: () => null } });
  await jobs.submit({ scope: "test", id: "one", kind: "sample", payload: {} }); await jobs.close();
  void [reviewProps, wizardProps];
  const legacyEditorMessages: TemplateEditorMessages = {
    title: "Editor", heading: "Properties", unpublished: "Unpublished", dirty: "Unsaved",
    reset: "Reset", saving: "Saving", save: "Save", name: "Name", description: "Description",
    area: "Area", page: "Page", header: "Header", field: "Field", width: "Width",
    semantic: "Semantic", identifier: "ID", dimension: "Dimension", measure: "Measure", date: "Date", text: "Text",
    bodyAlign: "Body", headerAlign: "Header", auto: "Auto", left: "Left", center: "Center", right: "Right", justify: "Justify",
    editable: "Editable", json: "JSON", applyJson: "Apply", note: "Note", invalid: "Invalid"
  };
  const compatibleEditorMessages: TemplateEditorMessages = { ...legacyEditorMessages, undo: "Undo" };
  // @ts-expect-error Message overrides remain strings even when newly optional.
  const invalidEditorMessages: TemplateEditorMessages = { ...legacyEditorMessages, undo: 123 };
  void [compatibleEditorMessages, invalidEditorMessages];
  const computed = computeDataset([{ value: 1 }], { fields: [{ field: "copy", expression: { field: "value" } }] });
  createCrossTable(computed.rows, { rowField: "value", columnField: "copy", aggregate: "count" });
  createChartComponents({ type: "bar", categories: ["A"], series: [{ name: "Q", values: [0] }], leftMm: 0, topMm: 0, widthMm: 100, heightMm: 50 });
  void editorProps;
  return { bytes, machReportPlugin, preloadMachReport, config, report };
}
void consume;
`;
  for (const [extension, module, moduleResolution] of [["mts", "ESNext", "Bundler"], ["cts", "Node16", "Node16"]]) {
    const file = `consumer.${extension}`;
    writeFileSync(resolve(scratch, file), consumer);
    const config = `tsconfig-${extension}.json`;
    writeFileSync(resolve(scratch, config), JSON.stringify({ compilerOptions: { target: "ES2020", module, moduleResolution, strict: true, noEmit: true, skipLibCheck: false, esModuleInterop: true, types: [], lib: ["ES2020", "DOM", "DOM.Iterable"] }, files: [file] }));
    run(process.execPath, [resolve(root, "node_modules/typescript/bin/tsc"), "-p", config]);
  }
  writeFileSync(resolve(scratch, "worker-consumer.js"), 'import EncodingWorker from "@agile-team/mach-report/worker/encoding?worker"; window.createReportEncodingWorker = () => new EncodingWorker();');
  const { build } = await import(pathToFileURL(packageRequire.resolve("vite")).href);
  await build({ root: scratch, configFile: false, logLevel: "error", worker: { format: "es" }, build: { outDir: resolve(scratch, "browser-dist"), lib: { entry: resolve(scratch, "worker-consumer.js"), formats: ["es"], fileName: "worker-consumer" } } });
  if (!readdirSync(resolve(scratch, "browser-dist/assets")).some(file => /report-encoding-worker.*\.js$/.test(file))) throw new Error("Published encoding Worker failed production bundling");
  console.log("Packed npm consumer checked: Vue-free core/Node entries, ESM/CJS runtime, native Worker shared-font PDF readback, streaming XLSX/PDF bytes, all public TypeScript entries, licensing and README");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
