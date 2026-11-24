// Findings to Linear, from `fieldtest watch` (the human account: the agent holds no outside credentials).
// On when ~/.config/fieldtest/linear.json names a team: { "team": "ENG", "bin": "/path/to/orca" }.
// Duplicates are stopped three times: the judge never reports a known problem (agent knownProblems),
// linear-map.json keeps each finding's issue, and an issue whose body has the same fieldtest-key is
// found by search before a new one is made.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { CONFIG_DIR, paths } from "./config.mjs";
import { run } from "./exec.mjs";
import { listFindings } from "./findings.mjs";
import { readJson, writeJson } from "./store.mjs";

const CONFIG_FILE = join(CONFIG_DIR, "linear.json");
const MAP_FILE = join(CONFIG_DIR, "linear-map.json");
const DEFAULTS = {
  bin: "orca",
  state: "Backlog",
  dailyLimit: 5,
  labels: { fix: "Bug", improve: "Improvement", propose: "Feature" },
};
const TRACK_LABEL = { fix: "결함", improve: "개선", propose: "제안" };
const CLOSED = ["completed", "canceled"];
// Errors after which Linear may still have made the issue.
const MAYBE_WRITTEN = ["linear_write_unconfirmed", "linear_timeout", "linear_network_error", "linear_partial", "linear_output_unreadable"];

export function linearConfig(file = CONFIG_FILE) {
  const c = readJson(file, null);
  if (!c?.team) return null;
  const dailyLimit = Number.isInteger(c.dailyLimit) && c.dailyLimit >= 0 ? c.dailyLimit : DEFAULTS.dailyLimit;
  return { ...DEFAULTS, ...c, dailyLimit, labels: { ...DEFAULTS.labels, ...c.labels } };
}

// The same problem found again gets the same key: its area and its title without case, spacing or punctuation.
export function findingKey(f) {
  const title = f.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return createHash("sha1").update(`${f.area}\n${title}`).digest("hex").slice(0, 12);
}

export function issueBody(f, key) {
  const c = readJson(join(paths.sessions, f.session ?? "", "session.json"), {}).conditions;
  const dir = join(paths.sessions, f.session ?? "");
  return [
    `fieldtest 탐색이 찾은 ${TRACK_LABEL[f.track] ?? "결함"} (${f.id}, 심각도 ${f.severity}, 영역 ${f.area})`,
    c ? `찾은 조건: ${c.width}px, ${c.theme}, ${c.input}, ${c.journey}` : "",
    `## 재현 절차\n\n${f.repro}`,
    `## 기대 동작\n\n${f.expected}`,
    `## 실제 동작\n\n${f.actual}`,
    `## 판정 근거\n\n${f.evidence}`,
    `스크린샷(fieldtest 서버): \`${join(dir, "shots")}\`, \`${join(dir, "judge-shots")}\``,
    `fieldtest-key: ${key}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

// `orca linear <args> --json`: the result, or an Error carrying the CLI's error code and data.
export async function orcaLinear(bin, args) {
  const r = await run(bin, ["linear", ...args, "--json"], { timeoutMs: 120_000 });
  let out;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    // Only a CLI that never started surely wrote nothing; a cut-off or timed-out reply may follow a write.
    const started = !(r.code === -1 && !r.timedOut && /^Error: spawn /.test(r.stderr));
    const code = !started ? undefined : r.timedOut ? "linear_timeout" : "linear_output_unreadable";
    throw Object.assign(new Error(`orca linear ${args[0]} 실패 (exit ${r.code}): ${(r.stderr || r.stdout).slice(0, 500)}`), { code });
  }
  if (out.ok) return out.result;
  throw Object.assign(new Error(`orca linear ${args[0]}: ${out.error?.code} ${out.error?.message ?? ""}`), { code: out.error?.code, data: out.error?.data });
}

// The issues of the team whose body carries this key.
async function issuesWithKey(call, config, key) {
  const r = await call(["list-issues", "--team", config.team, "--query", `fieldtest-key: ${key}`, "--limit", "20"]);
  return (r.issues ?? []).filter((i) => (i.description ?? "").includes(`fieldtest-key: ${key}`));
}

const today = (at) => new Date(at).toISOString().slice(0, 10);

// One pass over the findings not yet in Linear. Returns what it did.
export async function reportToLinear({ config = linearConfig(), call = (args) => orcaLinear(config.bin, args), at = Date.now() } = {}) {
  const done = { created: [], noted: [], skipped: [] };
  if (!config) return done;
  const day = today(at);
  const stored = readJson(MAP_FILE, {});
  const map = { findings: stored.findings ?? {}, days: { [day]: stored.days?.[day] ?? 0 } };
  try {
    for (const f of listFindings()) {
      const mine = map.findings[f.id];
      if (f.status === "dropped" || mine?.issue) continue;
      // Over the day's cap the rest wait for tomorrow, without a search each minute meanwhile.
      if ((map.days[day] ?? 0) >= config.dailyLimit) break;
      const key = findingKey(f);
      const found = await issuesWithKey(call, config, key);
      // A create that may have landed is never made again: only the search can settle it. Deleting its
      // linear-map.json entry lets the next pass create it anew.
      if (mine?.waiting) {
        if (found[0]) map.findings[f.id] = { key, issue: found[0].identifier };
        continue;
      }
      const open = found.find((i) => !CLOSED.includes(i.state?.type));
      if (open) {
        // Mapped first: a comment whose reply is lost is not posted again (it is only a note).
        map.findings[f.id] = { key, issue: open.identifier };
        await call(["comment", "add", open.identifier, "--body", `fieldtest가 같은 문제를 다시 찾음: ${f.id} (세션 ${f.session})`]);
        done.noted.push(f.id);
        continue;
      }
      // A canceled issue is the human's answer to this problem: no new issue.
      const canceled = found.find((i) => i.state?.type === "canceled");
      if (canceled) {
        map.findings[f.id] = { key, issue: canceled.identifier };
        done.skipped.push(f.id);
        continue;
      }
      const fixed = found.find((i) => i.state?.type === "completed");
      const body = issueBody(f, key) + (fixed ? `\n\n이전에 고친 이슈: ${fixed.identifier} (회귀일 수 있음)` : "");
      const args = ["create", "--team", config.team, "--state", config.state, "--title", `[fieldtest]${fixed ? " 회귀?" : ""} ${f.title}`];
      args.push("--body", body, "--priority", f.severity === "high" ? "high" : "medium", "--label", config.labels[f.track] ?? config.labels.fix);
      // An unconfirmed create is retried once, with its write id, on the next pass (after the search above
      // had its chance to find it).
      if (mine?.writeId) args.push("--write-id", mine.writeId);
      let r;
      try {
        r = await call(args);
      } catch (e) {
        if (mine?.writeId || MAYBE_WRITTEN.includes(e.code)) {
          // It may exist: it counts toward the day's cap, and only a first unconfirmed write with a write id
          // gets its one retry; anything else waits for the search.
          if (!mine?.writeId) map.days[day]++;
          const retry = !mine?.writeId && e.code === "linear_write_unconfirmed" && e.data?.writeId;
          map.findings[f.id] = retry ? { key, writeId: e.data.writeId } : { key, waiting: true, writeId: mine?.writeId ?? e.data?.writeId };
        }
        throw e;
      }
      if (!mine?.writeId) map.days[day]++;
      map.findings[f.id] = { key, issue: r.issue?.identifier ?? r.identifier };
      done.created.push(f.id);
    }
  } finally {
    writeJson(MAP_FILE, map);
  }
  return done;
}
