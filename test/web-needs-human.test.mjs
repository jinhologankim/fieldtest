// A needs-human ticket's detail says why it stopped once, and says a queued command was taken (issue #55).
// Drives a headless Chrome like web-cls.test.mjs; skips when there is no built web/dist or no browser.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;
const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const CHROME = process.env.CHROME || which("google-chrome") || which("chromium");
const skip = !existsSync(DIST) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

process.env.HOME = mkdtempSync(join(tmpdir(), "uq-nh-home-"));
process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-nh-"));
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { handler, queueCommand } = await import("../lib/web.mjs");
const { createTicket, ticketDir } = await import("../lib/store.mjs");
const { STEPS, completeStep } = await import("../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

const REASON = "결제 수단 순서는 매출과 연결되어 에이전트가 정할 수 없습니다.";
const ticket = (id) => ({ id, status: "needs-human", title: "결제 수단 순서", severity: "medium", screen: "checkout", attempt: 1, kind: "defect", track: "fix", needsHumanReason: REASON, reviseAdvice: "카드를 먼저 둡니다." });

let server, base, chrome, ws;
let nextId = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((ok, fail) => {
    const id = ++nextId;
    pending.set(id, { ok, fail });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

before(async () => {
  if (skip) return;
  createTicket(ticket("QA-0001"));
  createTicket(ticket("QA-0002"));
  createTicket({ ...ticket("QA-0003"), reviseNote: "검사 실패: 결제 화면 테스트" });
  // As the agent first makes one (lib/agent.mjs needsHumanTicket): no advice, the reason as ticket.md's last section.
  createTicket({ ...ticket("QA-0004"), reviseAdvice: undefined });
  writeFileSync(join(ticketDir("QA-0004"), "ticket.md"), `# 결제 수단 순서\n\n## 재현 절차\n\n1. 결제 화면을 연다\n\n## 사람 판단이 필요한 이유\n\n${REASON}\n`);
  assert.equal(queueCommand("QA-0002", { verb: "거절", arg: "그대로 둡니다" }).status, 202);
  const handle = handler();
  server = createServer((req, res) => handle(req, res));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;

  chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "uq-nh-chrome-"))}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((ok, fail) => {
    let err = "";
    chrome.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\S+)/);
      if (m) ok(m[1]);
    });
    chrome.on("exit", (code) => fail(new Error(`브라우저가 끝났다 (${code}): ${err}`)));
  });
  ws = new WebSocket(url);
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.fail(new Error(msg.error.message)) : p.ok(msg.result);
  };
  await new Promise((ok) => (ws.onopen = ok));
});

after(() => {
  ws?.close();
  chrome?.kill();
  server?.close();
});

// The open sheet's text once the ticket has loaded.
async function sheetText(id) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 1300, deviceScaleFactor: 1, mobile: true }, sessionId);
    await send("Page.navigate", { url: `${base}/?t=${id}` }, sessionId);
    for (let i = 0; i < 50; i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      const { result } = await send("Runtime.evaluate", { expression: `document.querySelector('[role=dialog]')?.innerText ?? ""`, returnByValue: true }, sessionId);
      if (result.value.includes("결제 수단 순서")) return result.value;
    }
    throw new Error(`${id} 상세가 뜨지 않았다`);
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

const count = (text, part) => text.split(part).length - 1;

test("the stop reason shows once, and 요약 drops its 판단이 필요한 이유 note", { skip }, async () => {
  const text = await sheetText("QA-0001");
  assert.equal(count(text, REASON), 1);
  assert.ok(!text.includes("판단이 필요한 이유"));
  assert.ok(text.includes("수정 지시를 주면 처음부터 다시 구현합니다"));
});

test("a queued 거절 replaces the what-to-do line with its receipt", { skip }, async () => {
  const text = await sheetText("QA-0002");
  assert.equal(count(text, REASON), 1);
  assert.ok(text.includes("거절 요청을 접수했습니다"));
  assert.ok(!text.includes("수정 지시를 주면"));
});

test("after a failed 재구현 the red box tells of the failure, so 요약 keeps the reason", { skip }, async () => {
  const text = await sheetText("QA-0003");
  assert.ok(text.includes("재구현 실패"));
  assert.ok(text.includes("판단이 필요한 이유"));
  assert.equal(count(text, REASON), 1);
});

test("a ticket with only its reason opens on 원문 without the reason section the red box already shows", { skip }, async () => {
  const text = await sheetText("QA-0004");
  assert.ok(text.includes("재현 절차"));
  assert.equal(count(text, REASON), 1);
  assert.ok(!text.includes("판단이 필요한 이유"));
});
