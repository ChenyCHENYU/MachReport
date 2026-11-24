// @vitest-environment node
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { createTemplate } from "../builder/template-builder";
import { snapshotPdfFonts, reportFontFingerprint } from "../server/prepared";
import { createReportRuntime } from "../server/runtime";
import * as hashing from "../server/sha256";
import type { ReportPdfFontOptions } from "../server/types";
import { createReportWorkerExecutor, type ReportWorkerConnection } from "../worker/client";
import { REPORT_WORKER_PROTOCOL, type ReportWorkerRequest } from "../worker/protocol";

const font = readFileSync(new URL("../pdf/__tests__/fixtures/cjk-outline.ttf", import.meta.url));
const fourFaces = (regular: Uint8Array | ArrayBuffer): NonNullable<ReportPdfFontOptions["customFontFaces"]> => ({ regular, bold: regular, italic: regular, boldItalic: regular });
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("request-owned font sharing", () => {
  it("copies one shared source once per capture, keeping exact bytes and host ownership independent", () => {
    const host = new Uint8Array(8 * 1024 * 1024).fill(7);
    const captured = snapshotPdfFonts({ customFontFaces: fourFaces(host) })!.customFontFaces!;
    const distinct = new Set(Object.values(captured));
    expect(distinct.size).toBe(1);
    expect(captured.regular === host).toBe(false);
    expect(captured.regular.byteLength).toBe(host.byteLength);
    expect((captured.regular as Uint8Array).buffer.byteLength).toBe(host.byteLength);
    host.fill(9);
    expect(new Uint8Array(captured.regular)[0]).toBe(7);
    const next = snapshotPdfFonts({ customFontFaces: fourFaces(host) })!.customFontFaces!;
    expect(next.regular === captured.regular).toBe(false);
    expect(new Uint8Array(next.regular)[0]).toBe(9);
    expect(snapshotPdfFonts()).toBeUndefined();
  });

  it("keeps different views and buffers distinct and preserves byte-range validation", () => {
    const source = Uint8Array.from([90, 1, 2, 3, 4, 91]);
    const regular = source.subarray(1, 3), bold = source.subarray(3, 5);
    const faces = snapshotPdfFonts({ customFontFaces: { regular, bold, italic: regular } })!.customFontFaces!;
    expect(faces.regular).toEqual(Uint8Array.from([1, 2]));
    expect(faces.bold).toEqual(Uint8Array.from([3, 4]));
    expect(faces.italic).toBe(faces.regular);
    expect(faces.bold).not.toBe(faces.regular);
    expect((faces.regular as Uint8Array).buffer.byteLength).toBe(2);
    const raw = Uint8Array.from([1, 2, 3]).buffer;
    const buffers = snapshotPdfFonts({ customFontFaces: fourFaces(raw) })!.customFontFaces!;
    expect(buffers.bold).toBe(buffers.regular);
    expect(buffers.regular).not.toBe(raw);
    expect(() => snapshotPdfFonts({ customFontBytes: new Uint8Array(32_000_001) })).toThrow("32 MB");
    expect(() => snapshotPdfFonts({ customFontBytes: {} as Uint8Array })).toThrow("Uint8Array");
  });

  it("hashes shared faces once without changing role-sensitive fingerprint bytes", () => {
    const bytes = Uint8Array.from(font);
    const hash = vi.spyOn(hashing, "portableSha256Hex");
    let fingerprint: string | undefined;
    try {
      fingerprint = reportFontFingerprint({ customFontFaces: fourFaces(bytes) });
      expect(hash.mock.calls.filter(([input]) => input === bytes)).toHaveLength(1);
    } finally { hash.mockRestore(); }
    const entries = ["regular", "bold", "italic", "boldItalic"].map(role => [role, sha(bytes)]);
    expect(fingerprint).toBe(sha(new TextEncoder().encode(JSON.stringify(entries))));
    expect(reportFontFingerprint({ customFontFaces: { regular: bytes } })).not.toBe(fingerprint);
    const changed = Uint8Array.from(bytes); changed[0] = bytes[0]! ^ 0xff;
    expect(reportFontFingerprint({ customFontFaces: { ...fourFaces(bytes), bold: changed } })).not.toBe(fingerprint);
    expect(reportFontFingerprint()).toBeUndefined();
  });

  it("retains shared font identity through runtime capture and encodes one actual PDF font for four roles", async () => {
    const bytes = Uint8Array.from(font), pdf = { customFontFaces: fourFaces(bytes) };
    const page = createTemplate().page(80, 70);
    for (const [index, style] of [{}, { bold: true }, { italic: true }, { bold: true, italic: true }].entries()) {
      page.text("炼钢日报", { leftMm: 4, topMm: 4 + index * 12, widthMm: 70, heightMm: 10 }, style);
    }
    const runtime = createReportRuntime({ reports: { sample: { template: page.build(), datasets: {} } } });
    const prepared = await runtime.prepare({ reportIds: ["sample"], pdf });
    const embed = vi.spyOn(PDFDocument.prototype, "embedFont");
    let output, embedded: number;
    try {
      const pending = runtime.exportPrepared({ prepared, format: "pdf", pdf, fidelity: "strict" });
      bytes.fill(0);
      output = await pending;
      embedded = embed.mock.calls.filter(([input]) => typeof input !== "string").length;
    } finally { embed.mockRestore(); }
    const decoded = await PDFDocument.load(output.bytes);
    const fonts = decoded.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFDict && object.get(PDFName.of("Subtype")) === PDFName.of("Type0"));
    expect(fonts.length).toBe(1);
    expect(embedded).toBe(1);
    expect(decoded.getPageCount()).toBe(1);
    expect(output.diagnostics).toEqual([]);
    expect(output.stats.outputBytes).toBe(output.bytes.byteLength);
  });

  it("transfers one owned shared buffer, preserving host bytes and cloned face aliases", async () => {
    const host = Uint8Array.from([7, 8, 9]);
    let received!: ReportWorkerRequest, transfers = 0;
    let respond!: (value: unknown) => void;
    const connection: ReportWorkerConnection = {
      terminate() {}, subscribe(message) { respond = message; return () => {}; },
      postMessage(request, transfer = []) {
        transfers = transfer.length;
        received = structuredClone(request, { transfer });
        respond({ protocol: REPORT_WORKER_PROTOCOL, id: request.id, result: {
          plan: { schemaVersion: "test", pages: [] }, stats: { rows: 0, pages: 0, cells: 0, durationMs: 0 }, diagnostics: [], revisions: {}
        } });
      }
    };
    await createReportWorkerExecutor(() => connection).prepare({ reportIds: ["sample"], pdf: { customFontFaces: fourFaces(host) } });
    const faces = received.input.pdf!.customFontFaces!;
    expect(transfers).toBe(1);
    expect(faces.bold).toBe(faces.regular);
    expect(faces.regular).toEqual(host);
    expect(host.byteLength).toBe(3);
    expect(host).toEqual(Uint8Array.from([7, 8, 9]));
    expect((faces.regular as Uint8Array).buffer.byteLength).toBe(3);
  });
});
