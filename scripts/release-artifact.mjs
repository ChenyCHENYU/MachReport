import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const receiptName = "release-artifact.json";
const verificationName = "release-verification.json";
const packageName = "@agile-team/mach-report";

function packageManifest(archive) {
  return JSON.parse(execFileSync("tar", ["-xOf", archive, "package/package.json"], { encoding: "utf8" }));
}

export function packReleaseArtifact(directory) {
  directory = resolve(directory);
  mkdirSync(directory, { recursive: true });
  if (readdirSync(directory).length) throw new Error("归档输出目录必须为空。");
  if (execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim()) throw new Error("验收归档必须从干净提交生成。");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  execFileSync("pnpm", ["--filter", packageName, "pack", "--pack-destination", directory], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
  const files = readdirSync(directory).filter(file => file.endsWith(".tgz"));
  if (files.length !== 1) throw new Error("打包必须生成一份 npm 归档。");
  const file = files[0], archive = join(directory, file), manifest = packageManifest(archive);
  const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
  writeFileSync(join(directory, receiptName), JSON.stringify({ commit, name: manifest.name, version: manifest.version, file, sha256 }, null, 2) + "\n");
  return archive;
}

export function readReleaseArtifact(directory, expected) {
  directory = resolve(directory);
  const receipt = JSON.parse(readFileSync(join(directory, receiptName), "utf8"));
  if (receipt.commit !== expected.commit || receipt.name !== packageName || (expected.name && receipt.name !== expected.name)
    || (expected.version && expected.version !== receipt.version)) throw new Error("归档来源与待验收提交或版本不一致。");
  if (typeof receipt.file !== "string" || basename(receipt.file) !== receipt.file || !/^agile-team-mach-report-[\w.+-]+\.tgz$/.test(receipt.file)) {
    throw new Error("npm 归档文件名无效。");
  }
  const archive = join(directory, receipt.file), bytes = readFileSync(archive);
  if (createHash("sha256").update(bytes).digest("hex") !== receipt.sha256) throw new Error("npm 归档 SHA-256 校验失败。");
  const manifest = packageManifest(archive);
  if (manifest.name !== receipt.name || manifest.version !== receipt.version) throw new Error("npm 归档内容与验收记录不一致。");
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  return { archive, integrity };
}

/** The final CI job runs after the compatibility matrix and writes this receipt for the same bytes. */
export function recordReleaseVerification(directory, commit, runId) {
  if (!/^\d+$/.test(runId)) throw new Error("CI 运行编号无效。");
  const { archive, integrity } = readReleaseArtifact(directory, { commit });
  writeFileSync(join(directory, verificationName), JSON.stringify({ commit, integrity, runId }, null, 2) + "\n");
  return archive;
}

export function readVerifiedReleaseArtifact(directory, expected) {
  const verification = JSON.parse(readFileSync(join(directory, verificationName), "utf8"));
  const candidate = readReleaseArtifact(directory, expected);
  if (verification.commit !== expected.commit || verification.integrity !== candidate.integrity || !/^\d+$/.test(verification.runId)) {
    throw new Error("归档缺少匹配的 CI 兼容性验收回执。");
  }
  return candidate;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , directory, commit, runId] = process.argv;
  if (!directory || !commit) throw new Error("用法: node scripts/release-artifact.mjs <归档目录> <提交 SHA> [CI 运行 ID]");
  console.log(runId ? recordReleaseVerification(directory, commit, runId) : readReleaseArtifact(directory, { commit }).archive);
}
