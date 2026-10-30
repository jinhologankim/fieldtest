import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-verdict-"));
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { judgeVerdicts, mergeVerdict } = await import("../lib/github.mjs");
const { mergeStep } = await import("../lib/watch.mjs");
const { cardOf, progressOf, stageOf } = await import("../lib/view.mjs");
const { statusLabel } = await import("../lib/slack.mjs");

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const PUSHED = "2026-10-29T01:00:00Z";
const GATE = [{ marker: "verdict gate=APPROVE" }];
const at = (min) => new Date(Date.parse(PUSHED) + min * 60000).toISOString();
const comment = (body, { min = 5, login = "gate-bot", assoc = "OWNER" } = {}) => ({ body, created_at: at(min), user: { login }, author_association: assoc });
const verdict = (value, sha, extra) => comment(`리뷰 요약\n\n<!-- verdict gate=${value} round=1 sha=${sha} -->`, extra);
const judge = (comments, requires = GATE) => judgeVerdicts(comments, requires, { head: HEAD, since: PUSHED });
const clean = { mergeable: "MERGEABLE", checks: { pending: false, failing: [] }, codex: { done: true, findings: [] }, round: 0 };

test("without mergeRequires nothing is read and nothing waits", async () => {
  assert.deepEqual(judge([], []), { ok: true, waiting: [] });
  assert.deepEqual(await mergeVerdict(1, HEAD, PUSHED, []), { ok: true, waiting: [] });
  assert.deepEqual(mergeStep(clean), { merge: true });
});

test("the newest marker after the push on the current head passes", () => {
  assert.deepEqual(judge([verdict("APPROVE", HEAD)]), { ok: true, waiting: [] });
  assert.equal(judge([verdict("APPROVE", OLD, { min: 2 }), verdict("APPROVE", HEAD, { min: 3 })]).ok, true);
});

test("no marker waits for the verdict", () => {
  assert.deepEqual(judge([comment("LGTM")]), { ok: false, waiting: ["verdict gate=APPROVE"] });
});

test("an approval of an older SHA is refused", () => {
  assert.equal(judge([verdict("APPROVE", OLD)]).ok, false);
  assert.equal(judge([verdict("APPROVE", HEAD, { min: 2 }), verdict("APPROVE", OLD, { min: 3 })]).ok, false, "only the newest counts");
  assert.equal(judge([verdict("APPROVE", HEAD.slice(0, 7))]).ok, false, "a short SHA is not the head");
  assert.equal(judge([verdict("APPROVE", `${HEAD}0`)]).ok, false);
});

test("another verdict value is refused, and only the newest verdict counts", () => {
  assert.equal(judge([verdict("REQUEST_CHANGES", HEAD)]).ok, false);
  assert.equal(judge([verdict("APPROVE", HEAD, { min: 2 }), verdict("REQUEST_CHANGES", HEAD, { min: 3 })]).ok, false);
  assert.equal(judge([verdict("APPROVEX", HEAD)]).ok, false);
});

test("a comment made before the head was pushed is refused", () => {
  assert.equal(judge([verdict("APPROVE", HEAD, { min: -1 })]).ok, false);
  assert.equal(judge([verdict("APPROVE", HEAD, { min: 0 })]).ok, false);
  assert.equal(judgeVerdicts([verdict("APPROVE", HEAD)], GATE, { head: HEAD, since: null }).ok, false, "no push time waits");
});

test("only trusted authors count; without a list only accounts with repository access do", () => {
  const trusted = [{ marker: "verdict gate=APPROVE", authors: ["gate-bot"] }];
  assert.equal(judge([verdict("APPROVE", HEAD, { login: "someone" })], trusted).ok, false);
  assert.equal(judge([verdict("APPROVE", HEAD, { login: "Gate-Bot" })], trusted).ok, true);
  assert.equal(judge([verdict("APPROVE", HEAD), verdict("REQUEST_CHANGES", HEAD, { min: 9, login: "someone" })], trusted).ok, true, "an untrusted verdict is ignored, not counted as newest");
  assert.equal(judge([verdict("APPROVE", HEAD, { assoc: "CONTRIBUTOR" })]).ok, false);
  assert.equal(judge([verdict("APPROVE", HEAD, { assoc: "NONE" })]).ok, false);
  assert.equal(judge([verdict("APPROVE", HEAD, { assoc: "COLLABORATOR" })]).ok, true);
});

test("the marker must be the comment's last line", () => {
  const quoted = comment(`남은 문제: <!-- verdict gate=APPROVE sha=${HEAD} -->\n\n최종 검토를 기다립니다.`);
  assert.equal(judge([quoted]).ok, false);
  assert.equal(judge([comment(`> <!-- verdict gate=APPROVE sha=${HEAD} -->`)]).ok, false);
  assert.equal(judge([comment(`<!-- verdict gate=APPROVE sha=${HEAD} -->\n`)]).ok, true, "trailing blank lines are fine");
});

test("every required marker must pass", () => {
  const two = [...GATE, { marker: "verdict qa=APPROVE" }];
  assert.deepEqual(judge([verdict("APPROVE", HEAD)], two), { ok: false, waiting: ["verdict qa=APPROVE"] });
});

test("a missing verdict holds the merge after the checks pass", () => {
  const waiting = { ok: false, waiting: ["verdict gate=APPROVE"] };
  assert.deepEqual(mergeStep({ ...clean, verdict: waiting }), { wait: true });
  assert.deepEqual(mergeStep({ ...clean, verdict: { ok: true, waiting: [] } }), { merge: true });
  assert.match(mergeStep({ ...clean, verdict: waiting, codex: { done: true, findings: [{}] } }).fix, /리뷰 지적/, "a finding is fixed first");
});

test("the card and Slack say 판정 대기 while the merge waits for the verdict", () => {
  const t = { id: "QA-1", status: "final-review", title: "t", severity: "low", pr: { number: 1, url: "u", round: 0 }, autoMerge: { at: PUSHED, verdict: ["verdict gate=APPROVE"] } };
  assert.equal(stageOf(t), "판정 대기");
  assert.match(progressOf(t).detail, /^판정 대기 \(verdict gate=APPROVE\)/);
  assert.equal(cardOf(t).stage, "판정 대기");
  assert.equal(statusLabel(t), "판정 대기");
});

test("a marker of several words needs every word on the verdict line, in any order", () => {
  const checked = [{ marker: "verdict gate=APPROVE claims=checked" }];
  const gate = (value, claims, extra) => comment(`리뷰 요약\n\n<!-- verdict gate=${value} sha=${HEAD} claims=${claims} -->`, extra);
  assert.equal(judge([gate("APPROVE", "partial")], checked).ok, false, "a partial approval waits");
  assert.equal(judge([gate("APPROVE", "checked")], checked).ok, true);
  assert.equal(judge([gate("APPROVE", "checked", { min: 2 }), gate("CHANGES", "checked", { min: 3 })], checked).ok, false, "a later CHANGES is still the newest of the kind");
  assert.equal(judge([gate("APPROVE", "checked", { min: 2 }), gate("APPROVE", "partial", { min: 3 })], checked).ok, false);
  assert.equal(judge([comment(`<!-- verdict gate=CHANGES gate=APPROVE sha=${HEAD} claims=checked -->`)], checked).ok, false, "a key named twice is refused");
  assert.equal(judge([comment(`<!-- verdict gate=APPROVE sha=${HEAD} claims=checked claims=partial -->`)], checked).ok, false);
  assert.equal(judge([comment(`<!-- verdict gate=APPROVE sha=${OLD} sha=${HEAD} claims=checked -->`)], checked).ok, false);
});

test("the newest verdict of the kind counts whatever the order of its words", () => {
  const checked = [{ marker: "verdict gate=APPROVE claims=checked", authors: ["gate"] }];
  const approve = comment(`<!-- verdict gate=APPROVE sha=${HEAD} claims=checked -->`, { min: 2, login: "gate" });
  const changes = comment(`<!-- verdict claims=checked gate=CHANGES sha=${HEAD} -->`, { min: 3, login: "gate" });
  assert.equal(judge([approve, changes], checked).ok, false, "a later CHANGES with gate= not first still holds the merge");
  assert.equal(judge([approve, comment(`<!-- verdict sha=${HEAD} claims=checked gate=APPROVE -->`, { min: 3, login: "gate" })], checked).ok, true);
  assert.equal(judge([approve, comment(`<!-- verdict claims=checked gate="CHANGES" sha=${HEAD} -->`, { min: 3, login: "gate" })], checked).ok, false, "a quoted value is still a verdict of the kind");
  assert.equal(judge([approve, comment(`<!-- verdict claims=checked gate=CHANGES sha=${HEAD} -->`, { min: 3, login: "someone" })], checked).ok, true, "an untrusted author's verdict is ignored");
});
