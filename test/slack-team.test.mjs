import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "ft-slack-team-"));
process.env.FIELDTEST_DATA = join(root, "data");
process.env.HOME = join(root, "home");
const configDir = join(process.env.HOME, ".config", "fieldtest");
mkdirSync(configDir, { recursive: true });
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { syncSlack } = await import("../lib/slack.mjs");

const TEAM = "C0TEAM0001";

// A fresh install each test: the Slack settings file, an empty message map and a fake Slack API.
function install(extra = "") {
  writeFileSync(join(configDir, "slack.env"), `SLACK_BOT_TOKEN=xoxb-test\nSLACK_USER_ID=U1\n${extra}`);
  rmSync(join(configDir, "slack-map.json"), { force: true });
  const calls = [];
  globalThis.fetch = async (url, { body }) => {
    const method = url.split("/").pop();
    calls.push({ method, ...Object.fromEntries(body) });
    const result = method === "conversations.open" ? { channel: { id: "D1" } } : { ts: `${calls.length}.0` };
    return { status: 200, json: async () => ({ ok: true, ...result }) };
  };
  return calls;
}

const posts = (calls) => calls.filter((c) => c.method === "chat.postMessage");
const PR = { number: 12, url: "https://github.com/o/r/pull/12", round: 0 };
// A defect that waits for the human, then its PR, then the merge.
const found = { id: "QA-0001", title: "X축 <30·31> 겹침", status: "awaiting", severity: "high", attempt: 1, route: { attempt: 1, auto: false, reasons: ["high"] } };
const opened = { ...found, status: "pr-review", pr: PR };
const merged = { ...found, status: "merged", pr: PR };
const proposal = { id: "QA-0002", title: "새 기능", status: "proposal", track: "propose", severity: "medium", attempt: 0 };

async function lifecycle() {
  const lines = [];
  const log = (s) => lines.push(s);
  await syncSlack([], { log });
  await syncSlack([found, proposal], { log });
  await syncSlack([opened, proposal], { log });
  await syncSlack([merged, proposal], { log });
  return lines;
}

test("without a team channel every message stays in the DM", async () => {
  const calls = install();
  await lifecycle();
  assert.ok(posts(calls).length > 0);
  for (const p of posts(calls)) assert.equal(p.channel, "D1");
});

test("a team channel gets one line each for a new defect, its PR and the merge; decisions stay in the DM", async () => {
  const calls = install(`SLACK_TEAM_CHANNEL=${TEAM}\n`);
  await lifecycle();
  const team = posts(calls).filter((p) => p.channel === TEAM);
  const top = team.filter((p) => !p.thread_ts);
  assert.equal(top.length, 3);
  assert.match(top[0].text, /QA-0001/);
  assert.match(top[0].text, /결함/);
  assert.match(top[0].text, /&lt;30·31&gt;/);
  assert.match(top[1].text, /PR/);
  assert.match(top[2].text, /merge/);
  // The first line is a sentence; the PR link is the first reply.
  for (const p of top) assert.doesNotMatch(p.text, /https?:/);
  const replies = team.filter((p) => p.thread_ts);
  const ts = (p) => String(calls.indexOf(p) + 1) + ".0";
  assert.deepEqual(replies.map((r) => r.thread_ts), [ts(top[1]), ts(top[2])]);
  for (const r of replies) assert.equal(r.text, `<${PR.url}|PR #12>`);
  for (const p of team) assert.equal(p.blocks, undefined, "no buttons in the team channel");
  // The decision message with buttons still goes to the DM.
  assert.ok(posts(calls).some((p) => p.channel === "D1" && p.blocks?.includes('"actions"')));
});

test("turning the channel on later posts only what happens after that", async () => {
  const calls = install();
  await syncSlack([found]);
  writeFileSync(join(configDir, "slack.env"), `SLACK_BOT_TOKEN=xoxb-test\nSLACK_USER_ID=U1\nSLACK_TEAM_CHANNEL=${TEAM}\n`);
  await syncSlack([found]);
  assert.equal(posts(calls).filter((p) => p.channel === TEAM).length, 0);
  await syncSlack([opened]);
  assert.equal(posts(calls).filter((p) => p.channel === TEAM && !p.thread_ts).length, 1);
});

test("a team channel post that fails is sent again on the next run", async () => {
  const calls = install(`SLACK_TEAM_CHANNEL=${TEAM}\n`);
  await syncSlack([]);
  const ok = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (new URLSearchParams(init.body).get("channel") === TEAM) return { status: 200, json: async () => ({ ok: false, error: "not_in_channel" }) };
    return ok(url, init);
  };
  const lines = [];
  await syncSlack([found], { log: (s) => lines.push(s) });
  assert.ok(lines.some((l) => l.includes("not_in_channel")));
  globalThis.fetch = ok;
  await syncSlack([found]);
  assert.equal(posts(calls).filter((p) => p.channel === TEAM && !p.thread_ts).length, 1);
});

test("a value that is not a channel id is not used and not printed", async () => {
  const secret = "xoxb-pasted-by-mistake";
  const calls = install(`SLACK_TEAM_CHANNEL=${secret}\n`);
  const lines = await lifecycle();
  for (const p of posts(calls)) assert.equal(p.channel, "D1");
  assert.ok(lines.some((l) => l.includes("SLACK_TEAM_CHANNEL")), "the bad setting is reported");
  for (const l of lines) assert.ok(!l.includes(secret));
});
