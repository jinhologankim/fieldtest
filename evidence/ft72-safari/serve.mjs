// Supplied FT-72 fixture harness; argv: <repo> <plain|거절|수정> <port>.
// Path-only isolation adaptation: keep HOME unchanged, override node:os homedir
// before application imports, and place fixture home/data/approved below runtime/.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [repo, mode, port] = process.argv.slice(2);
if (!repo || !["plain", "거절", "수정"].includes(mode) || !/^\d+$/.test(port ?? "")) {
  throw new Error("Usage: node serve.mjs <repo> <plain|거절|수정> <port>");
}
const runtime = fileURLToPath(new URL("./runtime/", import.meta.url));
mkdirSync(runtime, { recursive: true });
const fixtureHome = mkdtempSync(join(runtime, "home-"));
os.homedir = () => fixtureHome;
syncBuiltinESMExports();
process.env.FIELDTEST_DATA = mkdtempSync(join(runtime, "data-"));
process.env.FIELDTEST_APPROVED = mkdtempSync(join(runtime, "approved-"));
process.env.FIELDTEST_INSTALL = join(fixtureHome, "nonexistent-install.json");
delete process.env.FIELDTEST_RECIPE;
const imp = (p) => import(join(repo, p));
const { useFixtureRecipe } = await imp("test/helpers/recipe.mjs");
useFixtureRecipe();
const { handler, queueCommand } = await imp("lib/web.mjs");
const { createTicket, ticketDir } = await imp("lib/store.mjs");
const { STEPS, completeStep } = await imp("lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});
createTicket({ id: "QA-0003", status: "needs-human", title: "결제 수단 목록 순서가 화면마다 다르다", severity: "medium", screen: "checkout", attempt: 1, kind: "defect", track: "fix",
  needsHumanReason: "결제 수단 순서는 매출과 연결되어 에이전트가 정할 수 없습니다.",
  reviseAdvice: "장바구니와 결제 화면 모두 카드 → 간편결제 → 계좌이체 순서로 맞추세요." });
writeFileSync(join(ticketDir("QA-0003"), "card.json"), JSON.stringify({ summary: "결제 화면과 장바구니에서 결제 수단 순서가 다르게 보입니다.", expected: "두 화면의 순서가 같습니다.", actual: "결제 화면은 간편결제가 먼저, 장바구니는 카드가 먼저입니다.", cause: "두 화면이 서로 다른 정렬 목록을 씁니다.", fix: ["정렬 목록을 하나로 합칩니다"] }));
if (mode !== "plain") {
  const arg = mode === "거절" ? "순서는 이번 분기 그대로 둡니다" : "장바구니 순서(카드 먼저)로 결제 화면을 맞춥니다";
  const r = queueCommand("QA-0003", { verb: mode, arg });
  console.log("queueCommand", mode, r.status, JSON.stringify(r.body));
  if (r.status !== 202) process.exit(3);
}
const handle = handler();
createServer((req, res) => handle(req, res)).listen(Number(port), "127.0.0.1", () => console.log(`ready ${mode} http://127.0.0.1:${port} pid=${process.pid}`));
