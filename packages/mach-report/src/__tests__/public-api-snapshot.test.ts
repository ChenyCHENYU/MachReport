// @vitest-environment node
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { resolve } from "node:path";
import { snapshotPublicApi } from "../../../../scripts/public-api-snapshot.mjs";
import { comparePublicApi } from "../../../../scripts/public-api-diff.mjs";

const directory = "/public-api-fixture/pkg";

function inspect(files: Record<string, string>, consumer = "") {
  const sources = new Map(Object.entries(files).map(([path, text]) => [resolve(directory, path), text]));
  const consumerPath = `${directory}/consumer.ts`;
  if (consumer) sources.set(consumerPath, consumer);
  // These declaration fixtures need ES types, not the workspace's DOM/ambient Node packages.
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts"], types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, noEmit: true };
  const host = ts.createCompilerHost(options), originalGetSourceFile = host.getSourceFile, originalFileExists = host.fileExists;
  host.directoryExists = path => [...sources.keys()].some(file => file.startsWith(`${path}/`)) || ts.sys.directoryExists(path);
  host.fileExists = path => sources.has(path) || originalFileExists(path);
  host.getSourceFile = (path, version, onError, create) => sources.has(path) ? ts.createSourceFile(path, sources.get(path)!, version, true) : originalGetSourceFile(path, version, onError, create);
  const program = ts.createProgram([...sources.keys()], options, host);
  return {
    snapshot: snapshotPublicApi(program, [[".", `${directory}/index.d.ts`]], directory),
    consumerErrors: ts.getPreEmitDiagnostics(program).filter(item => item.file?.fileName === consumerPath).map(item => ts.flattenDiagnosticMessageText(item.messageText, "\n"))
  };
}

describe("public API reachable declaration review", () => {
  it("catches an inherited internal option becoming required although the exported declaration is unchanged", () => {
    const declaration = `
      interface NumericOptions { numeric?: "number" | "decimal" }
      interface ExpressionOptions extends NumericOptions { nulls?: "preserve" | "zero" }
      export interface ComputedField extends ExpressionOptions { field: string; expression: { value: number } }
      export declare function unaffected(): number;
      export {};
    `;
    const consumer = 'import type { ComputedField } from "./index.js"; const field: ComputedField = { field: "qty", expression: { value: 0 } }; void field;';
    const before = inspect({ "index.d.ts": declaration }, consumer);
    const after = inspect({ "index.d.ts": declaration.replace("numeric?:", "numeric:") }, consumer);
    expect(before.consumerErrors).toEqual([]);
    expect(after.consumerErrors).toHaveLength(1);
    expect(after.consumerErrors[0]).toContain("numeric");
    expect(before.snapshot.exports["."]?.ComputedField).toEqual(after.snapshot.exports["."]?.ComputedField);
    expect(comparePublicApi(before.snapshot, after.snapshot).changedSignatures).toEqual([{ entry: ".", name: "ComputedField" }]);
    expect(Object.values(after.snapshot.declarations).some(text => text.includes("interface NumericOptions"))).toBe(true);
  });

  it("follows aliases, indexed access, return types, recursive models and whole-module type queries", () => {
    const files = {
      "index.d.ts": `
        import type { Model as Local } from "./internal.js";
        export { Model as ReportModel } from "./internal.js";
        export declare function create(): Local;
        export type Name = Local["name"];
        export type Module = typeof import("./internal.js");
        export {};
      `,
      "internal.d.ts": `
        interface Options { strict?: boolean }
        export interface Model { name: string; next?: Model; options: Options }
        interface Unused { secret?: string }
        export {};
      `
    };
    const before = inspect(files).snapshot;
    const after = inspect({ ...files, "internal.d.ts": files["internal.d.ts"].replace("strict?:", "strict:") }).snapshot;
    expect(comparePublicApi(before, after).changedSignatures.map(item => item.name)).toEqual(["create", "Module", "Name", "ReportModel"]);
    expect(Object.values(before.declarations).some(text => text.includes("interface Unused"))).toBe(false);
    expect(inspect({ ...files, "internal.d.ts": files["internal.d.ts"].replace("secret?: string", "secret: number") }).snapshot).toEqual(before);
  });

  it("ignores source ordering, formatting and comments while retaining overload and merged declaration dependencies", () => {
    const options = "interface Options { enabled?: boolean }";
    const overloads = "export declare function run(value: string): Options; export declare function run(value: number): Options;";
    const merged = "export interface Model { first: string } export interface Model { options: Options }";
    const before = inspect({ "index.d.ts": `${options}\n${overloads}\n${merged}\nexport {};` }).snapshot;
    const reordered = inspect({ "index.d.ts": `/* private comment */ ${merged}\n${options}\n${overloads}\nexport {};` }).snapshot;
    expect(reordered).toEqual(before);
    const after = inspect({ "index.d.ts": `${options.replace("enabled?:", "enabled:")}\n${overloads}\n${merged}\nexport {};` }).snapshot;
    expect(comparePublicApi(before, after).changedSignatures.map(item => item.name)).toEqual(["Model", "run"]);
  });

  it("stops at external declarations and does not mistake sibling directories for package-owned types", () => {
    const files = {
      "index.d.ts": 'import type { External } from "../pkg-external/index.js"; export interface Model extends External { own: string } export {};',
      "../pkg-external/index.d.ts": "export interface External { other?: boolean }"
    };
    const consumer = 'import type { Model } from "./index.js"; const model: Model = { own: "x", other: true }; void model;';
    const checked = inspect(files, consumer);
    expect(checked.consumerErrors).toEqual([]);
    const before = checked.snapshot;
    const after = inspect({ ...files, "../pkg-external/index.d.ts": files["../pkg-external/index.d.ts"].replace("other?:", "other:") }, consumer).snapshot;
    expect(Object.values(before.declarations).some(text => text.includes("interface External"))).toBe(false);
    expect(after).toEqual(before);
  });
});
