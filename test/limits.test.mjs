import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SETUP = new URL("../setup/", import.meta.url).pathname;
const REPO = "acme/shop";

// start.sh end to end with every command that reaches the network, another account or systemd faked.
// Returns the script's result and the units it wrote.
function runStart(limits) {
  const root = mkdtempSync(join(tmpdir(), "ft-limits-"));
  const p = (...a) => join(root, ...a);
  for (const d of ["data", "approved/recipe", "code/web", "mirror.git", "home/clone", "bin"]) mkdirSync(p(d), { recursive: true });
  const fake = (name, body) => {
    writeFileSync(p("bin", name), `#!/bin/sh\n${body}\n`);
    chmodSync(p("bin", name), 0o755);
  };
  fake("getent", `echo agent:x:1:1::${root}/agent:/bin/bash`);
  fake("git", `case "$*" in *get-url*) echo https://github.com/${REPO}.git ;; esac`);
  for (const name of ["sudo", "gh", "npm", "npx", "systemctl"]) fake(name, "exit 0");
  writeFileSync(p("approved/recipe/recipe.json"), JSON.stringify({ repo: REPO, baseBranch: "main", install: ["true"], e2e: { cwd: ".", playwright: "true" } }));
  const install = { agent: "agent", code: p("code"), data: p("data"), approved: p("approved"), mirror: p("mirror.git"), clone: p("home/clone"), runtime: p("runtime") };
  if (limits !== undefined) install.limits = limits;
  writeFileSync(p("install.json"), JSON.stringify(install));
  const r = spawnSync("bash", [join(SETUP, "start.sh")], {
    env: { ...process.env, HOME: p("home"), PATH: `${p("bin")}:${process.env.PATH}`, FIELDTEST_INSTALL: p("install.json"), FIELDTEST_FROM_WEB: "1" },
    encoding: "utf8",
  });
  const units = p("home/.config/systemd/user");
  const unit = (name) => (existsSync(join(units, name)) ? readFileSync(join(units, name), "utf8") : null);
  return { ...r, units, loop: unit("fieldtest.service"), web: unit("fieldtest-web.service") };
}

// install.sh runs only as root on a fresh server, so its dashboard unit is rendered from the script's
// own template with the limits service_limits gives for this install.json.
function renderInstallWebUnit(limits) {
  const root = mkdtempSync(join(tmpdir(), "ft-limits-install-"));
  const file = join(root, "install.json");
  writeFileSync(file, JSON.stringify(limits === undefined ? {} : { limits }));
  const script = readFileSync(join(SETUP, "install.sh"), "utf8");
  const template = script.match(/fieldtest-web\.service" <<UNIT\n([\s\S]*?)\nUNIT\n/)[1];
  return spawnSync("bash", ["-c", `set -e; . "$1/limits.sh"; LIMITS=$(service_limits "$2"); DATA=/srv/fieldtest/data TOOL=/srv/fieldtest/code; cat <<UNIT\n${template}\nUNIT`, "_", SETUP, file], { encoding: "utf8" });
}

const serviceLines = (unit) => unit.split("\n").filter((l) => /^(MemoryHigh|MemoryMax|CPUWeight)=/.test(l));

test("start.sh caps the loop and the dashboard at 8G / 10G / 50 when install.json sets no limits", () => {
  const r = runStart(undefined);
  assert.equal(r.status, 0, r.stderr);
  for (const unit of [r.loop, r.web]) assert.deepEqual(serviceLines(unit), ["MemoryHigh=8G", "MemoryMax=10G", "CPUWeight=50"]);
  // The caps sit in [Service], where systemd reads them.
  assert.match(r.loop, /\[Service\][^[]*MemoryMax=10G[^[]*\[Install\]/);
});

test("start.sh writes the limits install.json sets, defaults for the ones it leaves out", () => {
  const r = runStart({ memoryHigh: "3G", memoryMax: "4096M", cpuWeight: 20 });
  assert.equal(r.status, 0, r.stderr);
  for (const unit of [r.loop, r.web]) assert.deepEqual(serviceLines(unit), ["MemoryHigh=3G", "MemoryMax=4096M", "CPUWeight=20"]);
  const partial = runStart({ memoryMax: "12G" });
  assert.equal(partial.status, 0, partial.stderr);
  assert.deepEqual(serviceLines(partial.loop), ["MemoryHigh=8G", "MemoryMax=12G", "CPUWeight=50"]);
});

test("start.sh stops with the reason and writes no unit when a limit is wrong", () => {
  for (const [limits, reason] of [
    [{ memoryHigh: "8GB" }, /limits\.memoryHigh "8GB"는 크기가 아니다/],
    [{ memoryMax: "lots" }, /limits\.memoryMax "lots"는 크기가 아니다/],
    [{ memoryHigh: "12G", memoryMax: "10G" }, /memoryHigh 12G가 memoryMax 10G보다 크다/],
    [{ cpuWeight: 0 }, /limits\.cpuWeight "0"는 1~10000 정수가 아니다/],
    [{ cpuWeight: "20000" }, /limits\.cpuWeight "20000"/],
    [{ cpuWeight: 1.5 }, /limits\.cpuWeight "1\.5"/],
  ]) {
    const r = runStart(limits);
    assert.notEqual(r.status, 0, JSON.stringify(limits));
    assert.match(r.stderr, reason);
    assert.equal(r.loop, null);
    assert.equal(r.web, null);
  }
});

test("install.sh's dashboard unit carries the same limits and stops on a wrong one", () => {
  const def = renderInstallWebUnit(undefined);
  assert.equal(def.status, 0, def.stderr);
  assert.deepEqual(serviceLines(def.stdout), ["MemoryHigh=8G", "MemoryMax=10G", "CPUWeight=50"]);
  const set = renderInstallWebUnit({ memoryHigh: "1G", memoryMax: "2G", cpuWeight: 100 });
  assert.deepEqual(serviceLines(set.stdout), ["MemoryHigh=1G", "MemoryMax=2G", "CPUWeight=100"]);
  const bad = renderInstallWebUnit({ memoryMax: "-1G" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /limits\.memoryMax "-1G"는 크기가 아니다/);
  assert.equal(bad.stdout, "");
});

// systemd-analyze is on Linux CI and servers; skipped where it is missing.
const analyze = spawnSync("systemd-analyze", ["--version"]).status === 0;
test("systemd-analyze verify accepts the generated loop and dashboard units", { skip: !analyze && "systemd-analyze가 없다" }, () => {
  const r = runStart({ memoryHigh: "3G", memoryMax: "4G", cpuWeight: 20 });
  assert.equal(r.status, 0, r.stderr);
  const v = spawnSync("systemd-analyze", ["verify", "--user", join(r.units, "fieldtest.service"), join(r.units, "fieldtest-web.service")], { encoding: "utf8" });
  console.log(`systemd-analyze verify exit ${v.status}\n${v.stdout}${v.stderr}`);
  assert.equal(v.status, 0, v.stderr);
  assert.doesNotMatch(v.stderr, /Unknown key|Failed to parse|Invalid/);
});
