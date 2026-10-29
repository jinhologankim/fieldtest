import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "ft-ai-limits-"));
mkdirSync(join(process.env.FIELDTEST_DATA, "run"));
const { aiLimits, claudeAccount, claudeLimitsFile, codexAccount, failedAccount, recordClaudeLimits } = await import("../lib/ai-limits.mjs");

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

test("partial: a window the answer lacks is 미수집, the other keeps its number", () => {
  // A Codex plan with only the weekly window (seen 2026-10-29: secondary null).
  const codex = codexAccount({ id: 2, result: { rateLimits: { primary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: null }, secondary: null } } }, NOW);
  assertMissing(codex.fiveHour, /5시간/);
  assert.deepEqual(codex.week, { percent: 65, resetsAt: null });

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
  const accounts = await aiLimits({ now: NOW, askCodex: () => Promise.reject(new Error("Codex가 10초 안에 답하지 않았습니다")) });
  assert.deepEqual(
    accounts.map((a) => a.name),
    ["Claude", "Codex"],
  );
  assertMissing(accounts[1].week, /10초/);
});

test("a Claude session's stream saves its limits as the event arrives", async () => {
  const { activityStream } = await import("../lib/engines.mjs");
  const feed = activityStream("/wt");
  const line = JSON.stringify(claudeEvent({ five_hour: { utilization: 0.31, resetsAt: sec("2026-10-29T14:30:00Z") }, seven_day: BOTH.seven_day }));
  feed(Buffer.from(`${line.slice(0, 20)}`));
  feed(Buffer.from(`${line.slice(20)}\n`));
  assert.equal(saved().fiveHour.percent, 31);
});
