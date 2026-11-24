import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-once-"));
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { runOnce } = await import("../lib/agent.mjs");
const { loopUnit } = await import("../lib/install.mjs");

// A fake exploration lane answering with these results in turn; `calls` counts the turns taken.
function lane(...results) {
  const it = { calls: 0 };
  it.iterate = async () => {
    const r = results[Math.min(it.calls++, results.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  return it;
}

test("--once ends after the turn that explores", async () => {
  const l = lane({ result: "explored", session: "1", findings: [] }, { result: "explored" });
  assert.equal((await runOnce(l.iterate)).session, "1");
  assert.equal(l.calls, 1);
});

test("--once explores after a recipe repair or a setup ticket, and stops on a wait", async () => {
  const l = lane({ result: "recipe-repaired" }, { result: "setup-ticket" }, { result: "idle", wait: 1 });
  assert.equal((await runOnce(l.iterate)).result, "idle");
  assert.equal(l.calls, 3);
  const fix = lane({ result: "ticketed" });
  assert.equal((await runOnce(fix.iterate)).result, "ticketed");
  assert.equal(fix.calls, 1);
});

test("--once takes a bounded number of turns and passes a failure on", async () => {
  const l = lane({ result: "recipe-repaired" });
  assert.equal((await runOnce(l.iterate, 4)).result, "recipe-repaired");
  assert.equal(l.calls, 4);
  await assert.rejects(runOnce(lane(new Error("설치 실패")).iterate), /설치 실패/);
});

test("the loop's unit is the timer when install.json has a schedule", () => {
  assert.equal(loopUnit({}), "fieldtest.service");
  assert.equal(loopUnit({ schedule: "*-*-* 01:30:00 Asia/Seoul" }), "fieldtest.timer");
});
