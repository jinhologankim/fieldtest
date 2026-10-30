import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "ft-ai-limits-"));
mkdirSync(join(process.env.FIELDTEST_DATA, "run"));
const { claudeAccount, claudeLimitsFile, codexAccount, failedAccount, recordClaudeLimits } = await import("../lib/ai-limits.mjs");

const NOW = Date.parse("2026-10-29T12:00:00Z");
const sec = (iso) => Date.parse(iso) / 1000;

// What `claude -p --output-format stream-json` prints (seen in a bootstrap run.log, 2026-10-29).
const claudeEvent = (windows) => ({
  type: "rate_limit_event",
  rate_limit_info: { status: "allowed", resetsAt: sec("2026-10-29T14:30:00Z"), rateLimitType: "five_hour", unifiedWindows: windows },
  session_id: "s",
});
const BOTH = {
  five_hour: { utilization: 0.04, resetsAt: sec("2026-10-29T14:30:00Z"), status: "allowed" },
  seven_day: { utilization: 0.68, resetsAt: sec("2026-11-01T03:00:00Z"), status: "allowed" },
};
const saved = () => JSON.parse(readFileSync(claudeLimitsFile(), "utf8"));

// A failed window carries its reason and no number, so it can never read as 0%.
function assertMissing(w, reason) {
  assert.equal(w.percent, undefined);
  assert.match(w.error, reason);
}

test("success: a Claude session's limits are kept with the time they were seen", () => {
  recordClaudeLimits(claudeEvent(BOTH), NOW - 5 * 60_000);
  assert.deepEqual(claudeAccount(saved(), NOW), {
    name: "Claude",
    at: "2026-10-29T11:55:00.000Z",
    fiveHour: { percent: 4, resetsAt: "2026-10-29T14:30:00.000Z" },
    week: { percent: 68, resetsAt: "2026-11-01T03:00:00.000Z" },
  });
});

test("success: Codex windows are matched by length, not by primary or secondary", () => {
  const a = codexAccount(
    {
      id: 2,
      result: {
        rateLimits: {
          limitId: "codex",
          primary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: sec("2026-11-02T00:00:00Z") },
          secondary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: sec("2026-10-29T13:00:00Z") },
          credits: { hasCredits: true, unlimited: false, balance: "60601.83" },
          planType: "pro",
        },
      },
    },
    NOW,
  );
  assert.deepEqual(a, {
    name: "Codex",
    at: "2026-10-29T12:00:00.000Z",
    fiveHour: { percent: 12.5, resetsAt: "2026-10-29T13:00:00.000Z" },
    week: { percent: 65, resetsAt: "2026-11-02T00:00:00.000Z" },
  });
  // Plan and credit balance stay on the server.
  assert.doesNotMatch(JSON.stringify(a), /60601|pro|credits/);
});

test("failure: no Claude session yet is 미수집 with its reason, not 0", () => {
  const a = claudeAccount(null, NOW);
  assert.equal(a.at, null);
  assertMissing(a.fiveHour, /Claude 세션/);
  assertMissing(a.week, /Claude 세션/);
});

test("failure: Codex without a login, or a broken probe, is 미수집 with the cause", () => {
  const noLogin = codexAccount({ id: 2, error: { code: -32600, message: "codex account authentication required to read rate limits" } }, NOW);
  assert.equal(noLogin.at, null);
  assertMissing(noLogin.fiveHour, /authentication required/);
  assertMissing(noLogin.week, /authentication required/);

  assertMissing(failedAccount("Codex", "sudo: a password is required").fiveHour, /password is required/);
  assertMissing(codexAccount({ id: 2, result: { something: "else" } }, NOW).week, /형식/);
});

test("failure: a cause that carries a token is masked and cut short", () => {
  const a = failedAccount("Codex", `bad token sk-ant-oat01-${"x".repeat(40)} jwt eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl ${"y".repeat(400)}`);
  assert.doesNotMatch(a.week.error, /sk-ant|eyJ/);
  assert.ok(a.week.error.length <= 160);
});

test("partial: a Claude window the session did not report is 미수집, the other keeps its number", () => {
  recordClaudeLimits(claudeEvent({ seven_day: BOTH.seven_day }), NOW);
  const claude = claudeAccount(saved(), NOW);
  assertMissing(claude.fiveHour, /5시간/);
  assert.equal(claude.week.percent, 68);
});

test("partial: a window that reset after the last session is 미수집, not its old number", () => {
  recordClaudeLimits(claudeEvent(BOTH), Date.parse("2026-10-29T09:00:00Z"));
  const a = claudeAccount(saved(), Date.parse("2026-10-29T15:00:00Z"));
  assertMissing(a.fiveHour, /초기화/);
  assert.equal(a.week.percent, 68);
});

test("the dashboard gets both accounts even when one probe throws", async () => {
  const { aiLimits } = await freshLimits();
  const ask = () => Promise.reject(new Error("Codex가 10초 안에 답하지 않았습니다"));
  assert.deepEqual(
    (await aiLimits({ now: NOW, askCodex: ask })).map((a) => a.name),
    ["Claude", "Codex"],
  );
  await settled();
  const accounts = await aiLimits({ now: NOW + 1000, askCodex: ask });
  assert.deepEqual(
    accounts.map((a) => a.name),
    ["Claude", "Codex"],
  );
  assertMissing(accounts[1].week, /10초/);
});

// Each test gets its own module, so one test's Codex cache (or a question that never ends) stays there.
let fresh = 0;
const freshLimits = () => import(`../lib/ai-limits.mjs?fresh=${++fresh}`);
const settled = () => new Promise((r) => setImmediate(r));
const PENDING = { name: "Codex", at: null, pending: true, fiveHour: { pending: true }, week: { pending: true } };
const REPLY = {
  id: 2,
  result: {
    rateLimits: {
      primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: sec("2026-10-29T14:00:00Z") },
      secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: sec("2026-11-02T00:00:00Z") },
    },
  },
};
// An askCodex stub that answers only when told to, and counts how often it was asked.
function stub() {
  const s = { calls: 0, answer: null };
  s.ask = () => {
    s.calls++;
    return new Promise((resolve) => {
      s.answer = resolve;
    });
  };
  return s;
}

test("a Codex question that never ends does not hold the dashboard: Codex reads pending at once", async () => {
  const { aiLimits } = await freshLimits();
  const started = performance.now();
  const accounts = await Promise.race([
    aiLimits({ now: NOW, askCodex: () => new Promise(() => {}) }),
    new Promise((r) => setTimeout(() => r("timeout"), 100)),
  ]);
  assert.notEqual(accounts, "timeout", "aiLimits waited for Codex");
  assert.ok(performance.now() - started < 100);
  assert.equal(accounts[0].name, "Claude");
  assert.deepEqual(accounts[1], PENDING);
});

test("once the background question answers, the next call has the real numbers", async () => {
  const { aiLimits } = await freshLimits();
  const s = stub();
  assert.deepEqual((await aiLimits({ now: NOW, askCodex: s.ask }))[1], PENDING);
  s.answer(REPLY);
  await settled();
  const codex = (await aiLimits({ now: NOW + 1000, askCodex: s.ask }))[1];
  assert.equal(codex.pending, undefined);
  assert.deepEqual(codex.fiveHour, { percent: 40, resetsAt: "2026-10-29T14:00:00.000Z" });
  assert.deepEqual(codex.week, { percent: 20, resetsAt: "2026-11-02T00:00:00.000Z" });
  assert.equal(s.calls, 1);
});

test("calls at the same time ask Codex once, and a minute passes before it is asked again", async () => {
  const { aiLimits } = await freshLimits();
  const s = stub();
  const all = await Promise.all([1, 2, 3].map((i) => aiLimits({ now: NOW + i, askCodex: s.ask })));
  assert.equal(s.calls, 1);
  for (const accounts of all) assert.deepEqual(accounts[1], PENDING);

  s.answer(REPLY);
  await settled();
  await aiLimits({ now: NOW + 30_000, askCodex: s.ask });
  assert.equal(s.calls, 1, "asked again inside the minute");
  // Past the minute: a new question starts, and the last numbers are served while it runs.
  const stale = (await aiLimits({ now: NOW + 61_000, askCodex: s.ask }))[1];
  assert.equal(s.calls, 2);
  assert.equal(stale.fiveHour.percent, 40);
  // That question still unanswered a minute later: no second one piles up behind it.
  await aiLimits({ now: NOW + 200_000, askCodex: s.ask });
  assert.equal(s.calls, 2);
});

test("a failed question is also kept for a minute", async () => {
  const { aiLimits } = await freshLimits();
  let calls = 0;
  const ask = () => {
    calls++;
    return Promise.reject(new Error("sudo: a password is required"));
  };
  await aiLimits({ now: NOW, askCodex: ask });
  await settled();
  const codex = (await aiLimits({ now: NOW + 30_000, askCodex: ask }))[1];
  assertMissing(codex.week, /password/);
  assert.equal(calls, 1);
  await aiLimits({ now: NOW + 61_000, askCodex: ask });
  assert.equal(calls, 2);
});

test("a weekly-only Codex plan has no 5-hour window: absent, not a read failure", () => {
  const a = codexAccount({ id: 2, result: { rateLimits: { primary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: null }, secondary: null } } }, NOW);
  assert.deepEqual(a.fiveHour, { absent: true });
  assert.deepEqual(a.week, { percent: 65, resetsAt: null });
  // The other way round: a plan with only the 5-hour window.
  const b = codexAccount({ id: 2, result: { rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: null } } } }, NOW);
  assert.deepEqual(b.week, { absent: true });
  // A window that is there but unreadable is still a read failure, and so is one that has reset.
  const broken = codexAccount({ id: 2, result: { rateLimits: { primary: { windowDurationMins: 300 }, secondary: null } } }, NOW);
  assertMissing(broken.fiveHour, /5시간/);
  const reset = codexAccount({ id: 2, result: { rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: sec("2026-10-29T11:00:00Z") } } } }, NOW);
  assertMissing(reset.fiveHour, /초기화/);
});

test("a Claude session's stream saves its limits as the event arrives", async () => {
  const { activityStream } = await import("../lib/engines.mjs");
  const feed = activityStream("/wt");
  const line = JSON.stringify(claudeEvent({ five_hour: { utilization: 0.31, resetsAt: sec("2026-10-29T14:30:00Z") }, seven_day: BOTH.seven_day }));
  feed(Buffer.from(`${line.slice(0, 20)}`));
  feed(Buffer.from(`${line.slice(20)}\n`));
  assert.equal(saved().fiveHour.percent, 31);
});
