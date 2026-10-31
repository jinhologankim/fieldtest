// Adapted supplied harness: native macOS WebKit, iPhone touch emulation at 390px,
// plus persisted dialog text, viewport/overflow evidence, and explicit checks.
// node shoot.mjs <playwright dir> <webkit|webkit-mac|chromium> <outdir>
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [pwDir, requestedEngine, outArg] = process.argv.slice(2);
if (!pwDir || !["webkit", "webkit-mac", "chromium"].includes(requestedEngine) || !outArg) {
  throw new Error("Usage: node shoot.mjs <playwright dir> <webkit|webkit-mac|chromium> <outdir>");
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const require = createRequire(join(resolve(pwDir), "package.json"));
const pw = require("playwright");
const playwrightVersion = require("playwright/package.json").version;
const engine = requestedEngine === "webkit-mac" ? "webkit" : requestedEngine;
const label = engine === "webkit" ? "webkit-mac" : engine;
const REASON = "결제 수단 순서는 매출과 연결되어 에이전트가 정할 수 없습니다.";
const MODES = [["plain", 4721], ["거절", 4722], ["수정", 4723]];
const SIZES = [[1440, 1000, false], [390, 844, true]];
const count = (text, part) => text.split(part).length - 1;
const slug = (mode) => mode === "plain" ? "needs-human" : mode === "거절" ? "reject-queued" : "revise-queued";
const result = { engine: label, platform: process.platform, nodeVersion: process.version, playwrightVersion, startedAt: new Date().toISOString(), rows: [] };
const save = () => writeFileSync(join(out, "facts.json"), JSON.stringify(result, null, 2) + "\n");
let browser;
try {
  if (engine === "webkit" && process.platform !== "darwin") throw new Error("webkit-mac evidence requires macOS");
  browser = await pw[engine].launch(engine === "chromium" && process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  result.browserVersion = browser.version();
  console.log(`engine=${label} version=${result.browserVersion} playwright=${playwrightVersion}`);
  for (const [mode, port] of MODES) {
    for (const [w, h, mobile] of SIZES) {
      const file = `${label}-${slug(mode)}-${w}`;
      const row = { engine: label, mode, width: w, height: h, mobile, shot: `${file}.png`, dialogText: `${file}.txt` };
      result.rows.push(row);
      let ctx;
      try {
        ctx = await browser.newContext({ ...(mobile ? pw.devices["iPhone 13"] : {}), viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: "dark", isMobile: mobile, hasTouch: mobile });
        await ctx.addInitScript(() => localStorage.setItem("fieldtest-theme", "dark"));
        const page = await ctx.newPage();
        await page.goto(`http://127.0.0.1:${port}/?t=QA-0003`);
        await page.locator("[role=dialog]").getByText("추천 수정 방향").waitFor({ timeout: 15000 });
        await page.waitForTimeout(800);
        const facts = await page.evaluate((reason) => {
          const dlg = document.querySelector("[role=dialog]");
          const text = dlg.innerText;
          const lines = [...dlg.querySelectorAll("p.mt-1")].filter((p) => p.parentElement?.innerText.includes(reason));
          return { text, second: lines.map((p) => p.innerText.trim()), dark: document.documentElement.classList.contains("dark"), theme: localStorage.getItem("fieldtest-theme"), ua: navigator.userAgent, innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, devicePixelRatio, maxTouchPoints: navigator.maxTouchPoints };
        }, REASON);
        writeFileSync(join(out, row.dialogText), facts.text + "\n");
        await page.screenshot({ path: join(out, row.shot) });
        Object.assign(row, { dark: facts.dark, theme: facts.theme, ua: facts.ua, innerWidth: facts.innerWidth, innerHeight: facts.innerHeight, scrollWidth: facts.scrollWidth, clientWidth: facts.clientWidth, devicePixelRatio: facts.devicePixelRatio, maxTouchPoints: facts.maxTouchPoints, overflow: Math.max(0, facts.scrollWidth - facts.innerWidth), reasonCount: count(facts.text, REASON), noteLabel판단이필요한이유: count(facts.text, "판단이 필요한 이유"), secondLine: facts.second, has수정지시를주면: facts.text.includes("수정 지시를 주면") });
        const expectedSecond = mode === "plain" ? null : `${mode} 요청을 접수했습니다. watch가 처리할 때까지 다른 명령은 보낼 수 없습니다.`;
        row.checks = { dark: row.dark && row.theme === "dark", viewport: row.innerWidth === w && row.innerHeight === h, reasonOnce: row.reasonCount === 1, noSummaryReasonNote: row.noteLabel판단이필요한이유 === 0, overflow: row.scrollWidth <= row.innerWidth, secondLine: expectedSecond === null || row.secondLine.length === 1 && row.secondLine[0] === expectedSecond, noRevisionPromptWhileQueued: mode === "plain" || !row.has수정지시를주면, touch: !mobile || row.maxTouchPoints > 0 };
        row.pass = Object.values(row.checks).every(Boolean);
      } catch (error) {
        row.pass = false;
        row.error = { name: error.name, message: error.message, stack: error.stack };
      } finally {
        if (ctx) await ctx.close();
        save();
      }
      console.log(JSON.stringify(row));
    }
  }
} catch (error) {
  result.error = { name: error.name, message: error.message, stack: error.stack };
  console.error(error);
} finally {
  if (browser) await browser.close();
  result.finishedAt = new Date().toISOString();
  result.passed = result.rows.filter((row) => row.pass).length;
  result.total = 6;
  save();
  if (result.error || result.passed !== 6) process.exitCode = 1;
}
