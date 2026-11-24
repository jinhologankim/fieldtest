import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "uq-linear-"));
process.env.FIELDTEST_DATA = join(root, "data");
process.env.HOME = join(root, "home");
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { CONFIG_DIR, paths } = await import("../lib/config.mjs");
const { createFinding, updateFinding } = await import("../lib/findings.mjs");
const { findingKey, linearConfig, orcaLinear, reportToLinear } = await import("../lib/linear.mjs");

mkdirSync(CONFIG_DIR, { recursive: true });
const MAP = join(CONFIG_DIR, "linear-map.json");
const config = linearConfig(writeConfig({ team: "ENG" }));
const DAY = Date.parse("2026-11-25T03:00:00Z");

function writeConfig(c) {
  const file = join(CONFIG_DIR, "linear.json");
  writeFileSync(file, JSON.stringify(c));
  return file;
}

function fresh(...findings) {
  rmSync(paths.findings, { recursive: true, force: true });
  rmSync(MAP, { force: true });
  return findings.map((f) => createFinding({ session: "1", area: "cart", severity: "medium", track: "fix", repro: "r", expected: "e", actual: "a", evidence: "v", ...f }));
}

// The fake CLI: list-issues answers with `issues`, other verbs with `reply` (or throw it).
function fakeCli({ issues = [], reply = () => ({ issue: { identifier: "ENG-1" } }) } = {}) {
  const calls = [];
  const call = async (args) => {
    calls.push(args);
    if (args[0] === "list-issues") return { issues: typeof issues === "function" ? issues(args) : issues };
    return reply(args);
  };
  return { calls, call, verbs: () => calls.map((a) => a[0]) };
}
const flag = (args, name) => args[args.indexOf(name) + 1];
const keyed = (f, state, identifier = "ENG-9") => ({ identifier, state: { type: state }, description: `...\n\nfieldtest-key: ${findingKey(f)}` });

test("no linear.json team, no Linear", async () => {
  assert.equal(linearConfig(join(root, "missing.json")), null);
  const cli = fakeCli();
  assert.deepEqual(await reportToLinear({ config: null, call: cli.call }), { created: [], noted: [], skipped: [] });
  assert.equal(cli.calls.length, 0);
});

test("a new finding becomes one Backlog issue with its label, priority and key, and only once", async () => {
  const [bug, , improve] = fresh({ title: "담기 뒤 합계가 안 바뀜", severity: "high" }, { title: "버린 것" }, { title: "버튼이 멀다", track: "improve" });
  updateFinding("F-0002", { status: "dropped" });
  let n = 0;
  const cli = fakeCli({ reply: () => ({ issue: { identifier: `ENG-${++n}` } }) });
  const r = await reportToLinear({ config, call: cli.call, at: DAY });
  assert.deepEqual(r.created, [bug.id, improve.id]);
  const [create] = cli.calls.filter((a) => a[0] === "create");
  assert.equal(flag(create, "--team"), "ENG");
  assert.equal(flag(create, "--state"), "Backlog");
  assert.equal(flag(create, "--label"), "Bug");
  assert.equal(flag(create, "--priority"), "high");
  assert.equal(flag(create, "--title"), "[fieldtest] 담기 뒤 합계가 안 바뀜");
  assert.match(flag(create, "--body"), new RegExp(`fieldtest-key: ${findingKey(bug)}$`));
  assert.equal(flag(cli.calls.at(-1), "--label"), "Improvement");
  assert.equal(flag(cli.calls.find((a) => a[0] === "list-issues"), "--query"), `fieldtest-key: ${findingKey(bug)}`);
  assert.deepEqual(JSON.parse(readFileSync(MAP, "utf8")).findings[bug.id], { key: findingKey(bug), issue: "ENG-1" });

  const again = fakeCli();
  await reportToLinear({ config, call: again.call, at: DAY });
  assert.equal(again.calls.length, 0, "the map keeps each finding's issue");
});

test("an open issue with the same key gets a comment instead of a new issue", async () => {
  const [f] = fresh({ title: "합계가 안 바뀜" });
  const cli = fakeCli({ issues: [keyed(f, "started", "ENG-7")] });
  const r = await reportToLinear({ config, call: cli.call, at: DAY });
  assert.deepEqual(r.noted, [f.id]);
  assert.deepEqual(cli.verbs(), ["list-issues", "comment"]);
  assert.equal(cli.calls[1][2], "ENG-7");
});

test("a search hit without the exact key is a different problem", async () => {
  fresh({ title: "합계가 안 바뀜" });
  const cli = fakeCli({ issues: [{ identifier: "ENG-7", state: { type: "started" }, description: "fieldtest-key: 000000000000" }] });
  await reportToLinear({ config, call: cli.call, at: DAY });
  assert.deepEqual(cli.verbs(), ["list-issues", "create"]);
});

test("a fixed issue with the same key gets a new issue marked as a possible regression; a canceled one gets none", async () => {
  const [f] = fresh({ title: "합계가 안 바뀜" });
  const cli = fakeCli({ issues: [keyed(f, "completed", "ENG-3")] });
  await reportToLinear({ config, call: cli.call, at: DAY });
  const create = cli.calls.find((a) => a[0] === "create");
  assert.equal(flag(create, "--title"), "[fieldtest] 회귀? 합계가 안 바뀜");
  assert.match(flag(create, "--body"), /이전에 고친 이슈: ENG-3/);

  const [g] = fresh({ title: "합계가 안 바뀜" });
  const no = fakeCli({ issues: [keyed(g, "canceled", "ENG-4"), keyed(g, "completed", "ENG-3")] });
  assert.deepEqual((await reportToLinear({ config, call: no.call, at: DAY })).skipped, [g.id]);
  assert.deepEqual(no.verbs(), ["list-issues"]);
});

test("the day's cap holds the rest for the next day without searching", async () => {
  const [a, b] = fresh({ title: "하나" }, { title: "둘" });
  const capped = linearConfig(writeConfig({ team: "ENG", dailyLimit: 1 }));
  const cli = fakeCli();
  assert.deepEqual((await reportToLinear({ config: capped, call: cli.call, at: DAY })).created, [a.id]);
  const later = fakeCli();
  await reportToLinear({ config: capped, call: later.call, at: DAY + 60_000 });
  assert.equal(later.calls.length, 0);
  const next = fakeCli();
  assert.deepEqual((await reportToLinear({ config: capped, call: next.call, at: DAY + 86_400_000 })).created, [b.id]);
  writeConfig({ team: "ENG" });
});

test("an unconfirmed create is retried once with its write id", async () => {
  const [f] = fresh({ title: "합계가 안 바뀜" });
  const unconfirmed = Object.assign(new Error("unconfirmed"), { code: "linear_write_unconfirmed", data: { writeId: "w-1" } });
  const first = fakeCli({ reply: () => { throw unconfirmed; } });
  await assert.rejects(reportToLinear({ config, call: first.call, at: DAY }), /unconfirmed/);
  assert.equal(JSON.parse(readFileSync(MAP, "utf8")).findings[f.id].writeId, "w-1");
  const retry = fakeCli();
  await reportToLinear({ config, call: retry.call, at: DAY });
  assert.deepEqual(retry.verbs(), ["list-issues", "create"], "the search runs first, in case the first create landed");
  assert.equal(flag(retry.calls[1], "--write-id"), "w-1");
  assert.equal(JSON.parse(readFileSync(MAP, "utf8")).findings[f.id].issue, "ENG-1");
});

test("the key ignores case, spacing and punctuation, not the area", () => {
  assert.equal(findingKey({ area: "cart", title: "Total  doesn't update!" }), findingKey({ area: "cart", title: "total doesn t update" }));
  assert.notEqual(findingKey({ area: "cart", title: "x" }), findingKey({ area: "chat", title: "x" }));
});

test("orcaLinear reads the CLI's JSON result and error", async () => {
  const bin = join(root, "orca");
  writeFileSync(bin, `#!/bin/sh\nif [ "$2" = create ]; then echo '{"ok":false,"error":{"code":"linear_write_unconfirmed","message":"m","data":{"writeId":"w"}}}'; exit 1; fi\necho '{"ok":true,"result":{"issues":[]}}'\n`);
  chmodSync(bin, 0o755);
  assert.deepEqual(await orcaLinear(bin, ["list-issues"]), { issues: [] });
  await assert.rejects(orcaLinear(bin, ["create"]), (e) => e.code === "linear_write_unconfirmed" && e.data.writeId === "w");
  await assert.rejects(orcaLinear(join(root, "no-such-orca"), ["list-issues"]), (e) => /orca linear list-issues 실패/.test(e.message) && e.code === undefined);
});

test("a retry that is unconfirmed too never creates again; the search settles it, however late", async () => {
  const [f] = fresh({ title: "합계가 안 바뀜" });
  const unconfirmed = (writeId) => Object.assign(new Error("unconfirmed"), { code: "linear_write_unconfirmed", data: { writeId } });
  let landed = false;
  const cli = fakeCli({
    issues: () => (landed ? [keyed(f, "backlog", "ENG-5")] : []),
    reply: (args) => {
      throw unconfirmed(args.includes("--write-id") ? undefined : "w-1");
    },
  });
  for (let i = 0; i < 4; i++) await reportToLinear({ config, call: cli.call, at: DAY }).catch(() => {});
  const creates = cli.calls.filter((a) => a[0] === "create");
  assert.deepEqual(creates.map((a) => (a.includes("--write-id") ? flag(a, "--write-id") : "NEW")), ["NEW", "w-1"]);
  assert.equal(JSON.parse(readFileSync(MAP, "utf8")).days["2026-11-25"], 1, "the unconfirmed create counts toward the cap");
  landed = true;
  await reportToLinear({ config, call: cli.call, at: DAY });
  assert.equal(JSON.parse(readFileSync(MAP, "utf8")).findings[f.id].issue, "ENG-5");
  assert.equal(cli.calls.filter((a) => a[0] === "create").length, 2);
});

test("a timeout on the first create waits for the search instead of creating again", async () => {
  fresh({ title: "합계가 안 바뀜" });
  const cli = fakeCli({ reply: () => { throw Object.assign(new Error("timeout"), { code: "linear_timeout" }); } });
  for (let i = 0; i < 3; i++) await reportToLinear({ config, call: cli.call, at: DAY }).catch(() => {});
  assert.equal(cli.calls.filter((a) => a[0] === "create").length, 1);
});

// A CLI that records each create, then answers with the given output: a create that landed but whose
// reply was cut off, or a CLI that is not there at all.
async function passesWithCli(script, passes = 3) {
  fresh({ title: "잘린 응답" });
  const bin = join(root, `orca-${Math.random().toString(36).slice(2)}`);
  const log = `${bin}.creates`;
  if (script) {
    writeFileSync(bin, `#!/bin/sh\nif [ "$2" = create ]; then echo created >> ${log}; ${script}; fi\necho '{"ok":true,"result":{"issues":[]}}'\n`);
    chmodSync(bin, 0o755);
  }
  const errors = [];
  for (let i = 0; i < passes; i++) await reportToLinear({ config: { ...config, bin }, at: DAY + i * 60_000 }).catch((e) => errors.push(e));
  const creates = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
  return { creates, errors, map: JSON.parse(readFileSync(MAP, "utf8")) };
}

test("a create whose reply is cut off or empty waits for the search instead of creating again", async () => {
  for (const reply of [`printf '{"ok":'; exit 1`, "exit 1"]) {
    const r = await passesWithCli(reply);
    assert.equal(r.creates, 1, reply);
    assert.equal(r.errors[0].code, "linear_output_unreadable");
    assert.equal(r.map.days["2026-11-25"], 1);
  }
});

test("a missing orca CLI wrote nothing, so the finding is tried again next pass", async () => {
  const r = await passesWithCli(null, 2);
  assert.equal(r.errors.length, 2);
  assert.match(r.errors[0].message, /orca linear list-issues 실패/);
  assert.deepEqual(r.map.findings, {});
});

test("a 'found again' comment is not posted twice when its reply is lost", async () => {
  const [f] = fresh({ title: "합계가 안 바뀜" });
  const cli = fakeCli({ issues: [keyed(f, "started", "ENG-7")], reply: () => { throw Object.assign(new Error("cut"), { code: "linear_output_unreadable" }); } });
  for (let i = 0; i < 3; i++) await reportToLinear({ config, call: cli.call, at: DAY }).catch(() => {});
  assert.equal(cli.calls.filter((a) => a[0] === "comment").length, 1);
});
