// The AI subscriptions' 5-hour and weekly limits for the dashboard's 서버 view. Neither source hands a
// credential to fieldtest: Claude sessions report their limits in their own stream (lib/engines.mjs
// records them here), and the agent's Codex answers one app-server question with the token kept inside.
// A window that could not be read carries its reason and no number, so the screen never shows it as 0%.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { INSTALL, paths } from "./config.mjs";
import { readJson, writeJson } from "./store.mjs";
import { redact } from "./web.mjs";

const CODEX_EVERY_MS = 60_000;
const CODEX_TIMEOUT_MS = 10_000;
const FIVE_HOURS = 300;
const WEEK = 10080;

export const claudeLimitsFile = () => join(paths.run, "claude-limits.json");

const iso = (seconds) => (Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null);
const round = (n) => Math.round(n * 10) / 10;
// A reason is shown on screen: tokens are masked, including the JWTs of a ChatGPT login that redact() misses.
const missing = (error) => ({ error: redact(error).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[가림]").slice(0, 160) });

const ABSENT = { absent: true };
// Codex before its first answer is in.
const PENDING = { name: "Codex", at: null, pending: true, fiveHour: { pending: true }, week: { pending: true } };

export function failedAccount(name, reason) {
  return { name, at: null, fiveHour: missing(reason), week: missing(reason) };
}

// A number is only as good as its window: once the window resets, the last number is no longer true.
function windowOf(w, label, now) {
  if (!w) return missing(`응답에 ${label} 한도가 없습니다`);
  if (w.resetsAt && Date.parse(w.resetsAt) <= now) return missing(`마지막 기록 뒤 ${label} 창이 초기화됐습니다`);
  return w;
}

// The loop's side: one `rate_limit_event` from `claude -p --output-format stream-json`. utilization is 0..1.
export function recordClaudeLimits(event, now = Date.now()) {
  const w = event.rate_limit_info?.unifiedWindows ?? {};
  const keep = (x) => (Number.isFinite(x?.utilization) ? { percent: round(x.utilization * 100), resetsAt: iso(x.resetsAt) } : null);
  try {
    writeJson(claudeLimitsFile(), { at: new Date(now).toISOString(), fiveHour: keep(w.five_hour), week: keep(w.seven_day) });
  } catch (e) {
    // The session goes on; the dashboard keeps the last time it did see.
    console.error(`claude limits not saved: ${e.message}`);
  }
}

export function claudeAccount(saved, now = Date.now()) {
  if (!saved?.at) return failedAccount("Claude", "아직 한도를 알려 준 Claude 세션이 없습니다");
  return { name: "Claude", at: saved.at, fiveHour: windowOf(saved.fiveHour, "5시간", now), week: windowOf(saved.week, "주간", now) };
}

// The reply to `account/rateLimits/read`. Windows are told apart by their length: which one is primary
// depends on the plan (a weekly-only plan sends it as primary with no secondary).
export function codexAccount(reply, now = Date.now()) {
  if (reply.error) return failedAccount("Codex", reply.error.message ?? "Codex가 오류를 돌려줬습니다");
  const r = reply.result?.rateLimits;
  if (!r) return failedAccount("Codex", "Codex 응답 형식을 읽지 못했습니다");
  // A plan without a window of that length has none to show: absent, not a read failure.
  const pick = (mins, label) => {
    const w = [r.primary, r.secondary].find((x) => x?.windowDurationMins === mins);
    if (!w) return ABSENT;
    return windowOf(Number.isFinite(w.usedPercent) ? { percent: round(w.usedPercent), resetsAt: iso(w.resetsAt) } : null, label, now);
  };
  return { name: "Codex", at: new Date(now).toISOString(), fiveHour: pick(FIVE_HOURS, "5시간"), week: pick(WEEK, "주간") };
}

// The agent's Codex, as the setup wizard runs it: `sudo -n -u <agent>`. app-server answers over stdin
// and stdout and stops when stdin closes, so it is killed once the answer is in.
function askCodex() {
  const path = `PATH=${INSTALL.runtime}/node/bin:/usr/local/bin:/usr/bin:/bin`;
  return new Promise((resolve, reject) => {
    const child = spawn("sudo", ["-n", "-u", INSTALL.agent, "-H", "env", path, "codex", "app-server"], { cwd: "/", stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const finish = (fn, value) => {
      clearTimeout(timer);
      // sudo passes SIGTERM on to codex; SIGKILL would stop sudo alone and leave app-server running.
      child.stdin.end();
      child.kill("SIGTERM");
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(`Codex가 ${CODEX_TIMEOUT_MS / 1000}초 안에 답하지 않았습니다`)), CODEX_TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      out += d;
      for (const line of out.split("\n")) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 2) finish(resolve, msg);
        } catch {}
      }
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("error", (e) => finish(reject, e));
    child.on("close", (code) => finish(reject, new Error(err.trim().split("\n")[0] || `codex app-server가 끝났습니다 (${code})`)));
    child.stdin.on("error", () => {});
    child.stdin.write(
      `${[
        { id: 1, method: "initialize", params: { clientInfo: { name: "fieldtest", version: "0" } } },
        { method: "initialized" },
        { id: 2, method: "account/rateLimits/read" },
      ]
        .map((m) => JSON.stringify(m))
        .join("\n")}\n`,
    );
  });
}

let codex = null;
let asking = null;
// /api/server is polled every few seconds and must not wait on Codex (up to CODEX_TIMEOUT_MS). Codex is
// asked in the background, one question at a time and at most once a minute, failures included; each
// call gets the last answer, or a pending account until the first one is in.
function codexCached(ask, now) {
  if (!asking && (!codex || now - codex.asked >= CODEX_EVERY_MS)) {
    asking = ask()
      .then(
        (reply) => codexAccount(reply, now),
        (e) => failedAccount("Codex", e.message),
      )
      .then((account) => {
        codex = { asked: now, account };
        asking = null;
      });
  }
  return codex?.account ?? PENDING;
}

export async function aiLimits({ now = Date.now(), askCodex: ask = askCodex } = {}) {
  return [claudeAccount(readJson(claudeLimitsFile(), null), now), codexCached(ask, now)];
}
