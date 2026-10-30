// A double click on a dialog's send button must send one command, show one "접수됨" and close the dialog (issue #54).
// Both clicks land in one Runtime.evaluate, so React has not re-rendered the disabled button in between.
// Drives a headless Chrome over the DevTools protocol with node built-ins only; skips when there is no
// built web/dist or no browser (set CHROME to a chrome or headless_shell binary).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const DIST = new URL("../web/dist/index.html", import.meta.url).pathname;
const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const CHROME = process.env.CHROME || which("google-chrome") || which("chromium");
const skip = !existsSync(DIST) ? "web/dist가 없다 (cd web && npm run build)" : !CHROME ? "브라우저가 없다 (CHROME=...)" : false;

process.env.HOME = mkdtempSync(join(tmpdir(), "uq-dbl-home-"));
process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-dbl-"));
process.env.FIELDTEST_INSTALL = join(process.env.FIELDTEST_DATA, "install.json");
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { handler } = await import("../lib/web.mjs");
const { createTicket } = await import("../lib/store.mjs");
const { STEPS, completeStep } = await import("../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

let server, base, chrome, ws;
// Command POSTs per ticket: the status of each one, filled in when its response is sent.
const posts = new Map();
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
  // One ticket per case: the first command stays queued (no watch here), so a ticket takes one command only.
  createTicket({ id: "QA-0001", status: "awaiting", title: "장바구니 합계가 NaN", severity: "high", screen: "cart", attempt: 1, kind: "defect", track: "fix" });
  createTicket({ id: "QA-0003", status: "needs-human", title: "필터를 바꾸면 목록이 비어 보인다", severity: "medium", screen: "list", attempt: 2, kind: "defect", track: "fix" });
  // High severity keeps the human's final review, so QA-0007 shows 머지 instead of merging on its own.
  createTicket({ id: "QA-0007", status: "final-review", title: "긴 이름이 넘친다", severity: "high", screen: "product", attempt: 1, kind: "defect", track: "fix" });
  // No watch to wake here; the command just stays queued.
  const handle = handler({ wake: async () => {} });
  server = createServer((req, res) => {
    const m = req.method === "POST" && req.url.match(/^\/api\/tickets\/(QA-\d{4})\/commands$/);
    if (m) {
      const list = posts.get(m[1]) ?? [];
      posts.set(m[1], list);
      const i = list.push(null) - 1;
      res.on("finish", () => (list[i] = res.statusCode));
    }
    handle(req, res);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;

  chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0",
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "uq-dbl-chrome-"))}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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

// Page-side helpers, defined once per page. The open dialog is the last [role=dialog|alertdialog];
// the ticket sheet underneath is a dialog too (__sheet), with an action button labelled like the confirm one.
const HELPERS = `
  window.__top = () => [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].at(-1) ?? null;
  window.__button = (root, label) => root && [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
  window.__until = (fn, ms) => new Promise((ok, fail) => {
    const end = Date.now() + ms;
    const tick = () => { const v = fn(); if (v) return ok(v); if (Date.now() > end) return fail(new Error("timeout: " + fn)); setTimeout(tick, 50); };
    tick();
  });
`;

async function evaluate(sessionId, expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

const until = async (fn, ms) => {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((ok) => setTimeout(ok, 50));
};

// Opens the ticket's sheet, opens the action's dialog, optionally types a reason, then double-clicks send.
// Returns what the server and the page show once the answers are in.
async function doubleClick(id, { action, send: sendLabel, text }) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await send("Page.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Page.addScriptToEvaluateOnNewDocument", { source: HELPERS }, sessionId);
    await send("Page.navigate", { url: `${base}/?t=${id}` }, sessionId);
    await evaluate(sessionId, `__until(() => { const b = __button(__top(), ${JSON.stringify(action)}); if (!b || b.disabled) return false; window.__sheet = __top(); b.click(); return true; }, 10000)`);
    if (text) {
      await evaluate(sessionId, `__until(() => __top()?.querySelector("textarea"), 5000).then((t) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, ${JSON.stringify(text)});
        t.dispatchEvent(new Event("input", { bubbles: true }));
      }).then(() => true)`);
    }
    const label = JSON.stringify(sendLabel);
    await evaluate(sessionId, `__until(() => { const b = __top() !== __sheet && __button(__top(), ${label}); return b && !b.disabled; }, 5000)`);
    // The double click: two clicks in one task, before React can re-render.
    await evaluate(sessionId, `(() => { const b = __button(__top(), ${label}); b.click(); b.click(); })()`);

    await until(() => (posts.get(id) ?? []).length > 0 && !posts.get(id).includes(null), 5000);
    await evaluate(sessionId, `__until(() => !!document.querySelector("[data-sonner-toast]"), 5000)`);
    // Room for a late second toast and the dialog's close animation.
    await new Promise((ok) => setTimeout(ok, 800));
    const page = await evaluate(sessionId, `(() => {
      const toasts = [...document.querySelectorAll("[data-sonner-toast]")].map((t) => ({
        type: t.dataset.type,
        title: t.querySelector("[data-title]")?.textContent.trim() ?? "",
        description: t.querySelector("[data-description]")?.textContent.trim() ?? "",
      }));
      return { toasts, dialogOpen: __top() !== __sheet };
    })()`);
    return {
      posts: posts.get(id) ?? [],
      success: page.toasts.filter((t) => t.type === "success").map((t) => t.title),
      failed: page.toasts.filter((t) => t.type === "error").map((t) => `${t.title} / ${t.description}`),
      dialogOpen: page.dialogOpen,
    };
  } finally {
    await send("Target.closeTarget", { targetId });
  }
}

const CASES = [
  ["승인 대기 QA-0001: 확인 상자 `진행`", "QA-0001", { action: "진행", send: "진행" }],
  ["최종 검토 QA-0007: 확인 상자 `머지`", "QA-0007", { action: "머지", send: "머지" }],
  ["판단 필요 QA-0003: 텍스트 상자 `거절 보내기`", "QA-0003", { action: "거절", send: "거절 보내기", text: "이미 다른 PR에서 고침" }],
];

for (const [name, id, how] of CASES) {
  test(`${name} 더블클릭은 POST 1개, 접수 토스트 1개, 상자 닫힘`, { skip }, async () => {
    assert.deepEqual(await doubleClick(id, how), { posts: [202], success: ["접수됨"], failed: [], dialogOpen: false });
  });
}
