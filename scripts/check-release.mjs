import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const branch = "main";
const remoteRef = `refs/heads/${branch}`;
const upstream = `refs/remotes/origin/${branch}`;

export function checkReleaseSource(cwd = root, git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", timeout: 30_000 }).trim()) {
  const pending = readdirSync(join(cwd, ".changeset")).filter(name => name.endsWith(".md") && name !== "README.md");
  if (pending.length) throw new Error("存在待合并 changeset，请先合并并提交版本变更。");
  if (git("status", "--porcelain")) throw new Error("发布要求工作区干净。");
  if (git("branch", "--show-current") !== branch) throw new Error(`发布分支必须是 ${branch}。`);
  if (git("rev-parse", "--symbolic-full-name", "@{upstream}") !== upstream) throw new Error(`发布分支的上游必须是 origin/${branch}。`);

  const commit = git("rev-parse", "HEAD");
  const remote = git("ls-remote", "--exit-code", "origin", remoteRef);
  if (remote !== `${commit}\t${remoteRef}`) throw new Error("本地 HEAD 与远端发布分支不一致。");
  const pkg = JSON.parse(readFileSync(join(cwd, "packages/mach-report/package.json"), "utf8"));
  console.log(`Release source checked: ${pkg.name}@${pkg.version}, origin/${branch} ${commit}`);
  return { commit, name: pkg.name, version: pkg.version, registry: pkg.publishConfig.registry };
}

export function checkReleaseTag(ref, commit, git) {
  const localTag = git("tag", "--list", ref);
  const target = `refs/tags/${ref}`, peeled = `${target}^{}`;
  if (localTag && git("rev-parse", `${target}^{commit}`) !== commit) throw new Error("本地发布标签已指向其他提交。");
  const refs = new Map(git("ls-remote", "--tags", "origin", target, peeled).split("\n").filter(Boolean).map(entry => {
    const [object, name] = entry.split("\t");
    return [name, object];
  }));
  const remoteCommit = refs.get(peeled) ?? refs.get(target);
  if (remoteCommit && remoteCommit !== commit) throw new Error("远端发布标签已指向其他提交。");
  return Boolean(localTag);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) checkReleaseSource();
