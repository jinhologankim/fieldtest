# fieldtest

**An autonomous QA engineer that lives on your server.** fieldtest uses your web or desktop app the way a real
user would, around the clock. When something breaks, it reproduces the bug, writes a failing test, fixes the code,
and opens a pull request for a human to approve.

[![ci](https://github.com/jinhologankim/fieldtest/actions/workflows/ci.yml/badge.svg)](https://github.com/jinhologankim/fieldtest/actions/workflows/ci.yml)
![node](https://img.shields.io/badge/node-24-339933)
![license](https://img.shields.io/badge/license-MIT-blue)

[한국어 README](README.ko.md)

---

## Why

Test suites only check what someone thought to write down. Real users click the wrong thing, paste a 300-character
name, open the page on an old iPhone, and press Submit twice. fieldtest is built to be that user, all day, and to
turn every problem it finds into a reviewed, tested fix instead of a ticket nobody reads.

## How it works

```mermaid
flowchart LR
    U[Use<br/>agent picks a real task<br/>and drives the app] --> J[Judge<br/>replays the step that<br/>went wrong]
    J -->|defect / improvement| I[Implement<br/>failing test first,<br/>then the fix]
    J -->|intended behavior| X[Dropped]
    I --> G[Gate<br/>test tampering, diff size,<br/>repo checks]
    G --> R[Review<br/>Codex reviews the patch]
    R --> H{Human<br/>approve · reject · revise}
    H -->|approve| P[PR → CI → merge]
```

1. **Use.** A session sets itself a realistic goal ("buy two items with a coupon") and works the app through
   Playwright in Chromium and WebKit, at phone and desktop widths.
2. **Judge.** A separate session replays the step that diverged and sorts it into *defect*, *improvement*, or
   *intended behavior*, so you are not flooded with noise.
3. **Implement.** A third session writes a reproduction test first, watches it fail, then changes the code until it
   passes.
4. **Gate.** Before anything reaches a human, a deterministic checker rejects patches that skip or weaken tests
   (`.skip`, `@ts-ignore`, `as any`, `force: true`, longer timeouts), touch too many files, or fail the repo's own
   checks. Codex then reviews what remains.
5. **Decide.** Each ticket shows up on the dashboard and in Slack with before/after screenshots. One click opens
   the PR; it merges only after CI and review pass on the exact head commit.

On first install the agent reads the target repo and works out how to install, run, sign in and test it, then
proves it by running it. If that recipe breaks later, it repairs it.

## Built to be trusted with your code

- **Two accounts, split power.** The agent account runs Claude and Codex but cannot write to GitHub, cannot change
  its approved run recipe, and cannot reach instance metadata (no IAM credentials). Only the human account can push.
- **Humans stay in the loop.** New repos send every ticket to a person. Auto-merge is opt-in, scoped by rules you
  write (`autoRoute`).
- **Merge only on a fresh verdict.** Optional `mergeRequires` makes both human and automatic merges wait for a
  reviewer verdict that names the current head SHA.
- **Safe updates.** The server checks for new release tags hourly, waits for running work to finish, upgrades, and
  rolls back on its own if the new version does not come up.
- **No open ports.** The dashboard is reached through an SSM or SSH tunnel only.

## Quick start

Requires an AWS account (or any Ubuntu 24.04 server), a GitHub account with push access to the repo you want
tested, a Claude subscription, and a ChatGPT subscription for Codex. Slack is optional.

```bash
curl -fsSL https://raw.githubusercontent.com/immensus-team/fieldtest/main/setup/launch.sh | bash -s -- --name shop
```

That one command installs the AWS CLI and Session Manager plugin locally (no admin password), creates a
CloudFormation stack in your default VPC, shows each install stage with its elapsed time, and opens the setup
wizard at `http://127.0.0.1:4310` in about ten minutes. The wizard walks through GitHub, Claude, Codex, optional
Slack, and the run recipe, with a live check at every step.

```bash
# reopen or remove the same install
curl -fsSL https://raw.githubusercontent.com/immensus-team/fieldtest/main/setup/launch.sh | bash -s -- connect --name shop
curl -fsSL https://raw.githubusercontent.com/immensus-team/fieldtest/main/setup/launch.sh | bash -s -- delete --name shop
```

Prefer the console? Use [Launch stack (Seoul)](https://console.aws.amazon.com/cloudformation/home?region=ap-northeast-2#/stacks/quickcreate?templateURL=https://fieldtest-templates-7ca67686.s3.ap-northeast-2.amazonaws.com/ec2.yaml&stackName=fieldtest-main&param_InstallName=main)
with the same template ([`setup/ec2.yaml`](setup/ec2.yaml)). Full install, scheduling, Linear reporting and
report-only mode are documented in the [Korean README](README.ko.md).

## Day to day

```bash
sudo -iu fieldtest fieldtest status          # what the loop is doing
sudo -iu fieldtest fieldtest show QA-0001    # one ticket, with evidence
sudo -iu fieldtest fieldtest recipe show     # the approved run recipe
sudo -iu fieldtest fieldtest update --now    # upgrade without waiting
```

In Slack, reply in the ticket thread with `진행` (go), `거절 <reason>` (reject) or `수정 <change>` (revise), or use the
buttons.

## Repository map

| Path | What lives there |
| --- | --- |
| `lib/` | The agent loop: use → judge → implement → gate → review → publish, plus GitHub, Slack and Linear adapters |
| `prompts/`, `schemas/` | One prompt and one JSON schema per agent role, so every model output is validated |
| `web/` | Dashboard (React, TypeScript, Vite): ticket board, pipeline view, screenshots, setup wizard |
| `setup/` | CloudFormation template, launcher, installer, systemd units, Slack manifest |
| `test/` | 55 test files on `node:test`, including fixture apps the agent is tested against |

## Development

```bash
npm test                                         # root tests, Node built-ins only
cd web && npm run typecheck && npm run build     # dashboard
```

CI runs the same checks on every pull request.

## Team

Built at [Immensus](https://www.tryalive.io) by **Jinho Kim** ([@jinhologankim](https://github.com/jinhologankim)),
with **Junwon Kim**, and contributions from Seungmok Han. fieldtest is the QA loop we use to ship our own product, Alive.

## License

MIT. See [LICENSE](LICENSE). Issues and suggestions are welcome in GitHub Issues.
