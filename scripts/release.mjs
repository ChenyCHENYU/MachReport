import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkReleaseSource, checkReleaseTag } from "./check-release.mjs";
import { readReleaseArtifact, readVerifiedReleaseArtifact } from "./release-artifact.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const run = (command, args, env = process.env) => execFileSync(command, args, { cwd, stdio: "inherit", env });
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", timeout: 30_000 }).trim();
const ciDirectory = process.argv[2];

const source = checkReleaseSource();
if (source.registry !== "https://registry.npmjs.org") throw new Error("正式发布要求使用 npm 官方 registry。");

const directory = ciDirectory ?? mkdtempSync(join(tmpdir(), "mach-report-release-"));
const readCandidate = ciDirectory ? readVerifiedReleaseArtifact : readReleaseArtifact;
try {
  run("pnpm", ["install", "--frozen-lockfile"]);
  if (ciDirectory) run("pnpm", ["build"]);
  else run("pnpm", ["verify"], { ...process.env, MR_VERIFY_ARTIFACT_DIR: directory });
  const candidate = readCandidate(directory, source);
  console.log(`Verifying ${ciDirectory ? "CI" : "local"} release artifact: ${candidate.integrity}`);
  if (ciDirectory) run(process.execPath, ["scripts/check-consumer.mjs", candidate.archive]);
  run(process.execPath, ["scripts/check-server-example.mjs", candidate.archive]);
  run(process.execPath, ["scripts/check-compat.mjs", `--archive=${candidate.archive}`]);
  if (!ciDirectory) run(process.execPath, ["scripts/check-compat.mjs", `--archive=${candidate.archive}`, "--vue=3.2.47"]);
  run("pnpm", ["test:e2e", "--workers=2", "--retries=0", ...(!ciDirectory ? ["--browser=all"] : [])]);

  const verified = checkReleaseSource();
  if (verified.commit !== source.commit) throw new Error("验收期间发布提交已变化。");
  const final = readCandidate(directory, verified);
  if (final.archive !== candidate.archive || final.integrity !== candidate.integrity) throw new Error("验收期间 npm 归档已变化。");
  publish(final);
} finally {
  if (!ciDirectory) rmSync(directory, { recursive: true, force: true });
}

function publish(artifact) {
  const ref = `${source.name}@${source.version}`;
  const tag = checkReleaseTag(ref, source.commit, git);
  const npmArgs = ["--registry", source.registry];
  const distTag = source.version.split("+", 1)[0].includes("-") ? "next" : "latest";
  const result = spawnSync("npm", ["publish", artifact.archive, ...npmArgs, "--access", "public", "--tag", distTag, "--ignore-scripts"], { cwd, stdio: "inherit" });
  // An interrupted release can finish tagging if npm already holds the verified bytes.
  if (result.status !== 0) {
    const published = spawnSync("npm", ["view", ref, "dist.integrity", "--json", ...npmArgs], { cwd, encoding: "utf8" });
    if (published.status !== 0 || JSON.parse(published.stdout || "null") !== artifact.integrity) throw new Error("npm 发布失败，远端归档与验收归档未核实一致。");
  }
  if (!tag) run("git", ["tag", ref, source.commit]);
}
