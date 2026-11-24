import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.FIELDTEST_DATA = mkdtempSync(join(tmpdir(), "uq-report-only-"));
const { useFixtureRecipe } = await import("./helpers/recipe.mjs");
useFixtureRecipe();
const { DATA_DIR, settings } = await import("../lib/config.mjs");
const { findingToFix } = await import("../lib/agent.mjs");
const { createFinding } = await import("../lib/findings.mjs");

const config = join(DATA_DIR, "config.json");
const writeConfig = (c) => writeFileSync(config, JSON.stringify(c));

test("report-only is off unless config.json sets it to true", () => {
  rmSync(config, { force: true });
  assert.equal(settings().reportOnly, false);
  writeConfig({ reportOnly: "true" });
  assert.equal(settings().reportOnly, false);
  writeConfig({ reportOnly: true });
  assert.equal(settings().reportOnly, true);
});

test("the exploration lane fixes the next open finding, and none in report-only", () => {
  createFinding({ severity: "medium", title: "합계가 안 바뀜", track: "fix" });
  writeConfig({});
  assert.equal(findingToFix([])?.id, "F-0001");
  writeConfig({ reportOnly: true });
  assert.equal(findingToFix([]), null);
  // Report-only leaves the finding open for the human's exits.
  assert.equal(findingToFix([], undefined, { reportOnly: false }).status, "open");
});
