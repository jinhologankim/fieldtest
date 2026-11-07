// One dashboard server for test/web-limits-pending.test.mjs, in its own process so aiLimits' Codex cache
// starts empty for every case. The parent sets HOME, FIELDTEST_DATA, FIELDTEST_INSTALL and a PATH whose
// fake `sudo` answers for Codex; this prints "listening <port>" once it serves.
import { createServer } from "node:http";
import { useFixtureRecipe } from "./recipe.mjs";

useFixtureRecipe();
const { handler } = await import("../../lib/web.mjs");
const { STEPS, completeStep } = await import("../../lib/setup.mjs");
for (const step of STEPS) completeStep(step, {});

const server = createServer(handler());
server.listen(0, "127.0.0.1", () => console.log(`listening ${server.address().port}`));
