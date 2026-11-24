import ts from "typescript";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { comparePublicApi } from "./public-api-diff.mjs";
import { snapshotPublicApi } from "./public-api-snapshot.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), pkg = join(root, "packages/mach-report");
const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
const entries = Object.entries(manifest.publishConfig.exports).filter(([, value]) => typeof value === "object");
const paths = entries.map(([, value]) => join(pkg, value.import.types));
for (const path of paths) if (!existsSync(path)) throw new Error(`Build before reviewing public API: ${path}`);
const program = ts.createProgram(paths, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, skipLibCheck: true });
const snapshot = snapshotPublicApi(program, entries.map(([entry], index) => [entry, paths[index]]), join(pkg, "dist"));
const assets = Object.fromEntries(Object.entries(manifest.publishConfig.exports).filter(([, value]) => typeof value === "string").map(([name, file]) => {
  if (!existsSync(join(pkg, file))) throw new Error(`Missing public asset: ${name} -> ${file}`);
  return [name, file];
}));
const result = `${JSON.stringify({ format: 3, assets, ...snapshot }, null, 2)}\n`;
const baseline = join(root, "scripts/public-api.json");
if (existsSync(baseline) && readFileSync(baseline, "utf8") !== result) {
  const changes = comparePublicApi(JSON.parse(readFileSync(baseline, "utf8")), JSON.parse(result));
  console.log(JSON.stringify({ publicApiReview: changes, policy: "Removed exports/assets are breaking; every changed signature requires explicit review. No signature change is automatically accepted." }, null, 2));
}
if (process.argv.includes("--update")) { writeFileSync(baseline, result); console.log("Public API baseline updated; review the diff before committing"); }
else if (!existsSync(baseline) || readFileSync(baseline, "utf8") !== result) throw new Error("Public API changed. Review signatures and migration compatibility, then run pnpm check:api --update");
else console.log(`Public API checked: ${entries.length} code APIs + ${Object.keys(assets).length} assets, ${Object.keys(snapshot.declarations).length} reachable declarations`);
