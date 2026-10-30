import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classify,
  cpuPercent,
  fieldtestLimits,
  parseCpuLine,
  parseMeminfo,
  parseProcStat,
  parseServices,
  parseShow,
  sinceOf,
} from "../lib/host.mjs";

test("host CPU percent comes from the busy share of two /proc/stat samples", () => {
  const a = parseCpuLine("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3");
  const b = parseCpuLine("cpu  160 0 140 760 140 0 0 0 0 0\n");
  assert.deepEqual(a, { idle: 800, total: 1000 });
  assert.equal(cpuPercent(a, b), 50);
  assert.equal(cpuPercent(a, a), 0);
});

test("meminfo values are bytes", () => {
  const m = parseMeminfo("MemTotal:       32000000 kB\nMemFree:  1 kB\nMemAvailable:   30000000 kB\nSwapTotal:             0 kB\nSwapFree:              0 kB\n");
  assert.equal(m.total, 32000000 * 1024);
  assert.equal(m.available, 30000000 * 1024);
  assert.equal(m.swapTotal, 0);
});

test("a process stat line parses past a command name with spaces and parentheses", () => {
  const fields = ["S", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "250", "50", "13", "14", "15", "16", "17", "18", "9000", "20", "512"];
  const s = parseProcStat(`42 (Web Content (x)) ${fields.join(" ")}`);
  assert.deepEqual(s, { ticks: 300, start: 9000, rssPages: 512 });
});

test("systemctl show blocks become one object per unit", () => {
  const units = parseShow("Id=fieldtest.service\nActiveState=active\nSubState=running\n\nId=fieldtest-web.service\nActiveState=failed\nResult=exit-code\n");
  assert.equal(units.length, 2);
  assert.equal(units[1].Id, "fieldtest-web.service");
  assert.equal(units[1].ActiveState, "failed");
  assert.equal(sinceOf("@1792779144"), "2026-10-23T18:12:24.000Z");
  assert.equal(sinceOf(""), null);
});

test("processes are grouped by what they run", () => {
  assert.equal(classify("/home/fieldtest-agent/.cache/ms-playwright/chromium-1247/chrome-linux-arm64/chrome --type=renderer").kind, "browser");
  assert.equal(classify("next-server (v16.3.4)").kind, "next");
  assert.equal(classify("claude -p --output-format json").kind, "claude");
  assert.equal(classify("node /srv/fieldtest/runtime/node/bin/codex exec --json").kind, "codex");
  assert.equal(classify("next-build (v16.3.4)").kind, "next");
  assert.equal(classify("node /x/.next/build/chunks/pool_entry-[turbopack-node]_transforms.js").kind, "next");
  assert.equal(classify("node --test-concurrency=4 --test src").kind, "check");
  assert.equal(classify("turbo run build").kind, "check");
  assert.equal(classify("node /x/bin/pnpm run build").kind, "check");
  assert.equal(classify("node /srv/fieldtest/code/bin/fieldtest.mjs web").kind, "fieldtest");
  assert.equal(classify("bash").kind, "other");
});

test("other users' processes count per user name, with no pid or command line leaving the host", async () => {
  const { describeProcess, summarize } = await import("../lib/host.mjs");
  const own = ["fieldtest", "fieldtest-agent"];
  const arg = "--project /home/admin/PRIVATE-ARG-42";
  const procs = [
    { pid: 10, cpu: 50, rssBytes: 100, ...describeProcess("fieldtest-agent", "claude -p --output-format json", own) },
    { pid: 11, cpu: 30, rssBytes: 300, ...describeProcess("admin", `claude ${arg}`, own) },
    { pid: 12, cpu: 10, rssBytes: 400, ...describeProcess("admin", `node codex exec ${arg}`, own) },
    { pid: 13, cpu: 1, rssBytes: 50, ...describeProcess("root", "/usr/sbin/sshd -D", own) },
  ];
  const { groups, top } = summarize(procs, (s) => s);
  assert.deepEqual(
    groups.map((g) => [g.kind, g.label, g.count, g.cpu, g.rssBytes]),
    [
      ["claude", "Claude", 1, 50, 100],
      ["others", "admin", 2, 40, 700],
      ["others", "root", 1, 1, 50],
    ],
  );
  assert.deepEqual(
    top.map((p) => p.pid),
    [10],
  );
  const sent = JSON.stringify({ groups, top });
  for (const word of ["PRIVATE-ARG-42", "sshd", "codex exec", '"pid":11']) assert.ok(!sent.includes(word), `${word} leaked: ${sent}`);
});

test("the Slack service is listed only when Slack is connected", async () => {
  const { unitsFor } = await import("../lib/host.mjs");
  assert.ok(unitsFor(true).some((u) => u.unit === "fieldtest-slack.service"));
  assert.ok(!unitsFor(false).some((u) => u.unit === "fieldtest-slack.service"));
  assert.ok(unitsFor(false).some((u) => u.unit === "fieldtest.service"));
});

const CAPS = { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50, source: "default" };
const UNITS_SHOWN = [
  { unit: "fieldtest.service", label: "루프" },
  { unit: "fieldtest-web.service", label: "대시보드" },
];
const loopNow = (r) => fieldtestLimits(CAPS, parseServices(r, UNITS_SHOWN)).memoryCurrentBytes;

test("fieldtestLimits puts the loop's MemoryCurrent next to its caps", () => {
  const stdout = "Id=fieldtest.service\nActiveState=active\nMemoryCurrent=734003200\n\nId=fieldtest-web.service\nMemoryCurrent=52428800\n";
  assert.deepEqual(fieldtestLimits(CAPS, parseServices({ code: 0, stdout }, UNITS_SHOWN)), {
    ...CAPS,
    memoryCurrentBytes: 734003200,
    memoryHighBytes: null,
    memoryMaxBytes: null,
  });
});

test("fieldtestLimits has no current memory for infinity, [not set] or 2^64-1", () => {
  for (const v of ["infinity", "[not set]", "18446744073709551615", ""]) {
    assert.equal(loopNow({ code: 0, stdout: `Id=fieldtest.service\nMemoryCurrent=${v}\n` }), null, v);
  }
});

test("fieldtestLimits keeps the caps when systemctl fails", () => {
  assert.deepEqual(fieldtestLimits(CAPS, parseServices({ code: 1, stdout: "", stderr: "Failed to connect to bus" }, UNITS_SHOWN)), {
    ...CAPS,
    memoryCurrentBytes: null,
    memoryHighBytes: null,
    memoryMaxBytes: null,
  });
  assert.equal(loopNow({ code: 0, stdout: "Id=fieldtest-web.service\nMemoryCurrent=1\n" }), null);
});

// The caps systemd applies, read by the same systemctl show: numbers when in force, null for infinity.
test("fieldtestLimits carries the MemoryHigh and MemoryMax systemd applies", () => {
  const stdout = "Id=fieldtest.service\nMemoryCurrent=734003200\nMemoryHigh=8589934592\nMemoryMax=10737418240\n";
  assert.deepEqual(fieldtestLimits(CAPS, parseServices({ code: 0, stdout }, UNITS_SHOWN)), {
    ...CAPS,
    memoryCurrentBytes: 734003200,
    memoryHighBytes: 8 * 1024 ** 3,
    memoryMaxBytes: 10 * 1024 ** 3,
  });
});

test("fieldtestLimits has no applied caps when systemd shows infinity, and keeps the set ones", () => {
  const stdout = "Id=fieldtest.service\nMemoryCurrent=734003200\nMemoryHigh=infinity\nMemoryMax=infinity\n";
  const l = fieldtestLimits(CAPS, parseServices({ code: 0, stdout }, UNITS_SHOWN));
  assert.equal(l.memoryHighBytes, null);
  assert.equal(l.memoryMaxBytes, null);
  assert.equal(l.memoryHigh, "8G");
  assert.equal(l.memoryMax, "10G");
});
