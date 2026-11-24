// Accounts and paths of this install. setup/install.sh writes /etc/fieldtest/install.json; the code
// never names a person or a path of its own (design §4.2).
import { readFileSync } from "node:fs";

export const INSTALL_FILE = process.env.FIELDTEST_INSTALL ?? "/etc/fieldtest/install.json";

const DEFAULTS = {
  name: "fieldtest",
  human: "fieldtest",
  agent: "fieldtest-agent",
  code: "/srv/fieldtest/code",
  data: "/srv/fieldtest/data",
  runtime: "/srv/fieldtest/runtime",
  mirror: "/srv/fieldtest/mirror.git",
  // Human-owned: the approved recipe, its history, the real keys and the wizard's state. Outside the
  // agent-owned data directory, so the agent can read them but never replace them (design §7.2).
  approved: "/srv/fieldtest/approved",
  // The human's clone of the target repo, in the human's 700 home: branches go to GitHub from here,
  // and the agent must not reach its hooks or config.
  clone: "/home/fieldtest/clone",
  webPort: 4310,
};

// The memory and CPU caps of fieldtest.service and fieldtest-web.service. Same defaults and rules as
// LIMITS_DEFAULT and service_limits in setup/limits.sh, which writes them into the units.
const LIMITS_DEFAULT = { memoryHigh: "8G", memoryMax: "10G", cpuWeight: 50 };
const isSize = (v) => typeof v === "string" && /^[1-9][0-9]{0,12}[KMGT]?$/.test(v);
const isWeight = (v) => Number.isInteger(v) && v >= 1 && v <= 10000;

// Key by key: a file that sets only memoryMax keeps the other two defaults. A value the shell would
// refuse keeps its default here, so one bad key does not take the dashboard down.
export function mergeLimits(given) {
  const g = given && typeof given === "object" ? given : {};
  const take = { memoryHigh: isSize(g.memoryHigh), memoryMax: isSize(g.memoryMax), cpuWeight: isWeight(g.cpuWeight) };
  const limits = Object.fromEntries(Object.entries(LIMITS_DEFAULT).map(([k, d]) => [k, take[k] ? g[k] : d]));
  return { ...limits, source: Object.values(take).some(Boolean) ? "install" : "default" };
}

export function readInstall(file = INSTALL_FILE) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { ...DEFAULTS, limits: mergeLimits() };
    throw e;
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`install.json을 읽지 못했습니다 (${file}): ${e.message}`);
  }
  return { ...DEFAULTS, ...json, limits: mergeLimits(json?.limits) };
}

// The unit that keeps the loop going: the always-on service, or with a `schedule` (setup/start.sh) the
// timer that starts one exploration at a time.
export const loopUnit = (install) => (install.schedule ? "fieldtest.timer" : "fieldtest.service");
