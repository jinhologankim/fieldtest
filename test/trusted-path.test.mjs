import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("install.sh trusts only paths no one but root or the sudo caller can change, and its re-run line clones such a tree", () => {
  const r = spawnSync("bash", [new URL("./trusted-path.sh", import.meta.url).pathname], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
