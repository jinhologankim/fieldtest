// The dashboard in headless Chrome twice: as built ("colormix") and as a browser without color-mix() sees it
// ("fallback", Safari 15.4–16.1), issues #50 and #62. Node built-ins only, over the DevTools protocol, like
// web-cls.test.mjs. Import it before lib/*: it points HOME and FIELDTEST_DATA at fresh temp directories.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";

export const DIST = new URL("../../web/dist/", import.meta.url).pathname;

// CHROME, else chrome or chromium on PATH, else the newest Playwright Chromium in its cache.
export function findChrome() {
  if (env.CHROME) return env.CHROME;
  const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  const onPath = which("google-chrome") || which("chromium");
  if (onPath) return onPath;
  const cache = join(homedir(), ".cache", "ms-playwright");
  const builds = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => a.split("-")[1] - b.split("-")[1]) : [];
  const bin = builds.length ? join(cache, builds.at(-1), "chrome-linux64", "chrome") : "";
  return existsSync(bin) ? bin : "";
}

// What a browser without color-mix() keeps of the built CSS: `@supports (color: color-mix(…))` blocks and any
// declaration whose value uses color-mix() are gone (invalid there), and `@supports not (color: color-mix(…))`
// blocks apply.
export function withoutColorMix(css) {
  let out = "";
  let i = 0;
  for (;;) {
    const at = css.indexOf("@supports", i);
    if (at < 0) break;
    const open = css.indexOf("{", at);
    const prelude = css.slice(at + "@supports".length, open).replace(/\s+/g, "");
    let depth = 1;
    let close = open + 1;
    for (; depth > 0; close++) depth += css[close] === "{" ? 1 : css[close] === "}" ? -1 : 0;
    out += css.slice(i, at);
    if (prelude.startsWith("not(color:color-mix(")) out += css.slice(open + 1, close - 1);
    else if (!prelude.startsWith("(color:color-mix(")) out += css.slice(at, close);
    i = close;
  }
  out += css.slice(i);
  return out.replace(/(?<=[{;])\s*[-\w]+\s*:[^;{}]*color-mix\([^;{}]*;?/g, "");
}

// A data directory with QA-0001 waiting for a decision (one review finding on attempt 1) and QA-0002 being fixed.
export async function seed() {
  env.HOME = mkdtempSync(join(tmpdir(), "ft50-home-"));
  env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "ft50-data-"));
  const { useFixtureRecipe } = await import("./recipe.mjs");
  useFixtureRecipe();
  const { createTicket, ticketDir } = await import("../../lib/store.mjs");
  const { STEPS, completeStep } = await import("../../lib/setup.mjs");
  for (const step of STEPS) completeStep(step, {});
  createTicket({ id: "QA-0001", status: "awaiting", title: "장바구니 합계가 NaN", severity: "high", screen: "cart", attempt: 1, kind: "defect", track: "fix" });
  createTicket({ id: "QA-0002", status: "fixing", title: "긴 이름이 넘친다", severity: "low", screen: "product", attempt: 1, kind: "defect", track: "fix" });
  const attempt = join(ticketDir("QA-0001"), "attempts", "1");
  mkdirSync(attempt, { recursive: true });
  writeFileSync(join(attempt, "review.json"), JSON.stringify({
    verdict: "REVISE",
    findings: [{ severity: "major", title: "빈 장바구니에서 합계가 NaN으로 남는다", condition: "상품을 모두 지운 뒤", actual: "합계 NaN", expected: "합계 0원" }],
  }));
}

// Two servers over the same data: one serves the built CSS, the other its no-color-mix() rewrite.
export async function startServers() {
  const { handler } = await import("../../lib/web.mjs");
  const handle = handler();
  const listen = async (fallback) => {
    const server = createServer((req, res) => {
      const css = fallback && req.url.match(/^\/assets\/[\w.-]+\.css$/);
      if (!css) return handle(req, res);
      res.writeHead(200, { "content-type": "text/css" });
      res.end(withoutColorMix(readFileSync(join(DIST, req.url), "utf8")));
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const colormix = await listen(false);
  const fallback = await listen(true);
  return { colormix: colormix.base, fallback: fallback.base, close: () => [colormix, fallback].forEach((s) => s.server.close()) };
}

export async function startChrome(chromeBin) {
  const chrome = spawn(chromeBin, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--force-color-profile=srgb",
    "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${mkdtempSync(join(tmpdir(), "ft50-chrome-"))}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((ok, fail) => {
    let err = "";
    chrome.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\S+)/);
      if (m) ok(m[1]);
    });
    chrome.on("exit", (code) => fail(new Error(`브라우저가 끝났다 (${code}): ${err}`)));
  });
  const ws = new WebSocket(url);
  let nextId = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.fail(new Error(msg.error.message)) : p.ok(msg.result);
  };
  await new Promise((ok) => (ws.onopen = ok));
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, fail) => {
      const id = ++nextId;
      pending.set(id, { ok, fail });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send, close: () => (ws.close(), chrome.kill()) };
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// One tab at width × height in the given color scheme. Returns helpers bound to it; close() ends the tab.
export async function openPage(browser, url, { theme, width = 1440, height = 900 }) {
  const { send } = browser;
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (exceptionDetails) throw new Error(`${exceptionDetails.text} ${exceptionDetails.exception?.description ?? ""}`);
    return result.value;
  };
  // Waits until expression is truthy (polled every 100 ms), up to ms.
  const waitFor = async (expression, what, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await evaluate(expression)) return;
    throw new Error(`기다렸지만 없다: ${what}`);
  };
  // A real mouse press and release at the centre of the first element matching selector whose text is text.
  const click = async (selector, text) => {
    const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)}))`;
    await waitFor(find, `${selector} "${text}"`);
    const { x, y } = await evaluate(`(() => { const r = ${find}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
  };
  const type = (text) => send("Input.insertText", { text }, sessionId);
  const screenshot = async (file) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" }, sessionId);
    writeFileSync(file, Buffer.from(data, "base64"));
  };
  await send("Page.navigate", { url }, sessionId);
  await waitFor(`document.readyState === "complete" && document.documentElement.classList.contains("dark") === ${theme === "dark"} && !!document.querySelector("main")`, `${theme} page`);
  await evaluate(`document.fonts.ready.then(() => true)`);
  return { evaluate, waitFor, click, type, screenshot, settle: () => sleep(400), close: () => send("Target.closeTarget", { targetId }) };
}

// Opens the reject dialog for QA-0001 and focuses its reason box (the dialog autofocuses it).
export async function openRejectDialog(page) {
  await page.click("button", "거절");
  await page.waitFor(`document.activeElement?.dataset.slot === "textarea"`, "focused reason box");
  await page.settle();
}

// Opens the attempts tab of the detail sheet, where attempt 1's finding shows its severity chip.
export async function openAttemptsTab(page) {
  await page.click('[role="tab"]', "시도");
  await page.waitFor(`!!document.querySelector(".premixed-severity-chip")`, "severity chip");
  await page.settle();
}

// In-page: a CSS color → its 8-bit sRGB [r, g, b, a], and the color an element's box paints, composited over every
// ancestor's background down from an opaque canvas, as [r, g, b]. Evaluated inside the page.
export const COLOR_FNS = `
  const rgba = (color) => {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    const g = c.getContext("2d", { colorSpace: "srgb", willReadFrequently: true });
    g.fillStyle = color;
    g.fillRect(0, 0, 1, 1);
    return [...g.getImageData(0, 0, 1, 1).data];
  };
  const over = (top, under) => under.map((v, i) => Math.round((top[i] * top[3] + v * (255 - top[3])) / 255));
  const backdrop = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) stack.push(rgba(getComputedStyle(e).backgroundColor));
    return stack.reverse().reduce((under, top) => over(top, under), [255, 255, 255]);
  };
  // The color of the box-shadow layer with the given spread (Tailwind's ring-N), e.g. "3px".
  const shadowColor = (el, spread) => {
    const layers = getComputedStyle(el).boxShadow.split(/,(?![^(]*\\))/).map((s) => s.trim());
    const layer = layers.find((s) => s.endsWith(" 0px 0px 0px " + spread));
    return layer ? layer.slice(0, -(" 0px 0px 0px " + spread).length) : null;
  };
`;

// 8-bit sRGB WCAG contrast.
export function contrast(a, b) {
  const lum = (rgb) => {
    const [r, g, bl] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
