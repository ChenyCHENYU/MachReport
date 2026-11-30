import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkReleaseSource, checkReleaseTag } from "./check-release.mjs";
import { readReleaseArtifact, readVerifiedReleaseArtifact, recordReleaseVerification } from "./release-artifact.mjs";

const commit = "a".repeat(40);
const manifest = { name: "@agile-team/mach-report", version: "2.28.1", publishConfig: { registry: "https://registry.npmjs.org" } };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "mach-report-release-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("publish source must be clean and match the live origin/main reference", t => {
  const root = fixture(t);
  mkdirSync(join(root, ".changeset"));
  mkdirSync(join(root, "packages/mach-report"), { recursive: true });
  writeFileSync(join(root, "packages/mach-report/package.json"), JSON.stringify(manifest));
  const answers = new Map([
    ["status --porcelain", ""],
    ["branch --show-current", "main"],
    ["rev-parse --symbolic-full-name @{upstream}", "refs/remotes/origin/main"],
    ["rev-parse HEAD", commit],
    ["ls-remote --exit-code origin refs/heads/main", `${commit}\trefs/heads/main`]
  ]);
  const git = (...args) => {
    const key = args.join(" ");
    assert.ok(answers.has(key), key);
    return answers.get(key);
  };
  assert.equal(checkReleaseSource(root, git).commit, commit);
  answers.set("ls-remote --exit-code origin refs/heads/main", `${"b".repeat(40)}\trefs/heads/main`);
  assert.throws(() => checkReleaseSource(root, git), /远端发布分支不一致/);
  assert.throws(() => checkReleaseSource(root, (...args) => {
    if (args[0] === "ls-remote") throw new Error("offline");
    return git(...args);
  }), /offline/);
  answers.set("rev-parse --symbolic-full-name @{upstream}", "refs/remotes/fork/main");
  assert.throws(() => checkReleaseSource(root, git), /上游/);
  answers.set("branch --show-current", "feature");
  assert.throws(() => checkReleaseSource(root, git), /发布分支/);
});

test("a conflicting remote release tag fails before publishing", () => {
  const ref = `${manifest.name}@${manifest.version}`, target = `refs/tags/${ref}`;
  const tagProbe = remote => (...args) => args[0] === "ls-remote" ? remote : "";
  assert.equal(checkReleaseTag(ref, commit, tagProbe("")), false);
  assert.equal(checkReleaseTag(ref, commit, tagProbe(`${"b".repeat(40)}\t${target}\n${commit}\t${target}^{}`)), false);
  assert.throws(() => checkReleaseTag(ref, commit, tagProbe(`${"b".repeat(40)}\t${target}`)), /远端发布标签/);
});

test("checked archive is bound to its exact bytes, embedded version and source commit", t => {
  const root = fixture(t), dir = join(root, "package");
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
  const file = "agile-team-mach-report-2.28.1.tgz", archive = join(root, file);
  execFileSync("tar", ["-czf", archive, "-C", root, "package"]);
  const bytes = readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const receipt = { commit, name: manifest.name, version: manifest.version, file, sha256 };
  const receiptPath = join(root, "release-artifact.json");
  writeFileSync(receiptPath, JSON.stringify(receipt));
  assert.deepEqual(readReleaseArtifact(root, { commit, ...manifest }), {
    archive,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`
  });
  assert.throws(() => readVerifiedReleaseArtifact(root, { commit }), /release-verification/);
  assert.equal(recordReleaseVerification(root, commit, "123"), archive);
  assert.equal(readVerifiedReleaseArtifact(root, { commit }).archive, archive);
  assert.throws(() => readReleaseArtifact(root, { commit: "b".repeat(40) }), /来源/);
  writeFileSync(receiptPath, JSON.stringify({ ...receipt, version: "9.9.9" }));
  assert.throws(() => readReleaseArtifact(root, { commit }), /内容与验收记录/);
  writeFileSync(receiptPath, JSON.stringify(receipt));
  appendFileSync(archive, Buffer.from("changed"));
  assert.throws(() => readVerifiedReleaseArtifact(root, { commit }), /SHA-256/);
});
