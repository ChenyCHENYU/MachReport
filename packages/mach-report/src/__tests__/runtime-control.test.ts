// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { controlled } from "../server/control";
import { compileWorkerModules } from "./worker-fixture-tools";

it("observes cancellation when a synchronous callback aborts and then throws", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "mach-runtime-control-"));
  try {
    const modules = await compileWorkerModules(directory, ["server/control.ts"]);
    const source = fileURLToPath(new URL("../server/control.ts", import.meta.url));
    const script = `
      import { controlled } from ${JSON.stringify(pathToFileURL(modules.get(source)!).href)};
      const controller = new AbortController();
      const failure = new Error("encoder failed");
      try {
        await controlled(controller.signal, undefined, () => {
          controller.abort("cancel then fail");
          throw failure;
        });
        throw new Error("execution should fail");
      } catch (error) {
        if (error !== failure) throw error;
      }
      await new Promise(resolve => setImmediate(resolve));
      console.log("cancellation fully observed");
    `;
    const result = await promisify(execFile)(process.execPath, ["--unhandled-rejections=strict", "--input-type=module", "-e", script], { timeout: 3_000 });
    expect(result.stdout.trim()).toBe("cancellation fully observed");
    expect(result.stderr).toBe("");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it("starts callbacks synchronously and never starts work for a pre-cancelled signal", async () => {
  const run = vi.fn(async () => "ready");
  const pending = controlled(undefined, undefined, run);
  expect(run).toHaveBeenCalledOnce();
  await expect(pending).resolves.toBe("ready");

  const controller = new AbortController(); controller.abort();
  await expect(controlled(controller.signal, undefined, run)).rejects.toMatchObject({ name: "AbortError" });
  expect(run).toHaveBeenCalledOnce();
});

it("rejects cancellation promptly while still observing a later callback failure", async () => {
  let fail!: (error: Error) => void;
  const controller = new AbortController();
  const pending = controlled(controller.signal, undefined, () => new Promise<never>((_resolve, reject) => { fail = reject; }));
  controller.abort("closed");
  await expect(pending).rejects.toMatchObject({ name: "AbortError", cause: "closed" });
  fail(new Error("late encoder failure"));
  await new Promise(resolve => setImmediate(resolve));
});
