import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readInstall } from "../lib/install.mjs";

const dir = mkdtempSync(join(tmpdir(), "ft-install-"));

test("readInstall falls back to the new-install defaults without a file", () => {
  assert.deepEqual(readInstall(join(dir, "missing.json")), {
    name: "fieldtest",
    human: "fieldtest",
    agent: "fieldtest-agent",
    code: "/srv/fieldtest/code",
    data: "/srv/fieldtest/data",
    runtime: "/srv/fieldtest/runtime",
    mirror: "/srv/fieldtest/mirror.git",
    approved: "/srv/fieldtest/approved",
    clone: "/home/fieldtest/clone",
    webPort: 4310,
    limits: { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50, source: "default" },
  });
});

test("readInstall keeps defaults for keys the file leaves out", () => {
  const file = join(dir, "partial.json");
  writeFileSync(file, JSON.stringify({ name: "shop", human: "alice", webPort: 4311 }));
  const install = readInstall(file);
  assert.equal(install.name, "shop");
  assert.equal(install.human, "alice");
  assert.equal(install.webPort, 4311);
  assert.equal(install.agent, "fieldtest-agent");
  assert.equal(install.data, "/srv/fieldtest/data");
});

test("readInstall rejects a broken file", () => {
  const file = join(dir, "broken.json");
  writeFileSync(file, "{ nope");
  assert.throws(() => readInstall(file), /install\.json을 읽지 못했습니다/);
});

function limitsOf(limits) {
  const file = join(dir, "limits.json");
  writeFileSync(file, JSON.stringify(limits === undefined ? { name: "shop" } : { name: "shop", limits }));
  return readInstall(file).limits;
}

test("readInstall gives the setup/limits.sh defaults when install.json has no limits", () => {
  assert.deepEqual(limitsOf(undefined), { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50, source: "default" });
  assert.deepEqual(limitsOf({}), { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50, source: "default" });
});

test("readInstall merges limits key by key, not the whole object", () => {
  assert.deepEqual(limitsOf({ memoryMax: "12G" }), { memoryHigh: "8G", memoryMax: "12G", cpuWeight: 50, source: "install" });
  assert.deepEqual(limitsOf({ cpuWeight: 200 }), { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 200, source: "install" });
});

test("readInstall takes every limit install.json sets", () => {
  assert.deepEqual(limitsOf({ memoryHigh: "512M", memoryMax: "1G", cpuWeight: 10000 }), {
    memoryHigh: "512M",
    memoryMax: "1G",
    cpuWeight: 10000,
    source: "install",
  });
});

test("readInstall keeps the default for a limit the shell would refuse", () => {
  assert.deepEqual(limitsOf({ memoryHigh: "8GB", memoryMax: 10, cpuWeight: 0 }), {
    memoryHigh: "8G",
    memoryMax: "10G",
    cpuWeight: 50,
    source: "default",
  });
  assert.deepEqual(limitsOf({ memoryHigh: "6G", cpuWeight: "50" }), { memoryHigh: "6G", memoryMax: "10G", cpuWeight: 50, source: "install" });
  assert.equal(limitsOf({ cpuWeight: 10001 }).cpuWeight, 50);
  assert.equal(limitsOf({ cpuWeight: 1.5 }).cpuWeight, 50);
  assert.deepEqual(limitsOf("8G"), { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50, source: "default" });
});
