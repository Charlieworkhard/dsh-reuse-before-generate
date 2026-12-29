import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectInstalledPackages } from "../src/installed.js";

test("installed package discovery includes scoped node_modules packages", async () => {
  const root = await mkdtemp(join(tmpdir(), "reuse-installed-"));
  try {
    await mkdir(join(root, "node_modules", "plain-package"), { recursive: true });
    await mkdir(join(root, "node_modules", "@scope", "scoped-package"), {
      recursive: true,
    });
    const packages = await collectInstalledPackages(root);
    assert.ok(packages.includes("plain-package"));
    assert.ok(packages.includes("@scope/scoped-package"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
