import { AlertTriangle, BellOff, CheckCircle2, ChevronDown, Clock, GitMerge, Pause, Play } from "lucide-react";
import { AnimatePresence, motion, stagger, useReducedMotion } from "motion/react";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { useServer, useSetAutoMerge, useSettings } from "@/api/client";
import { useReopen } from "@/api/setup";
import type { AiLimitAccount, AiLimitWindow, FieldtestLimits, ServerCheckTime, ServerProcessGroup, ServerService, ServerStatus } from "@/api/types";
import { ErrorState } from "@/components/error-state";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { bytes, type Level, percentOf, sizeBytes, usageLevel } from "@/lib/format";
import { formatDuration, relative, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { record, type Sample } from "./history";
import { AnimatedNumber, Meter, Sparkline } from "./motion-bits";

// One question per block (PatternFly dashboard guidelines): is the host OK, how busy is it, what is
// keeping it busy. Healthy services and the process list stay out of the way until asked for.
const STALE_MS = 15_000;
const pct = (n: number) => `${Math.round(n)}`;

const LEVEL_TEXT: Record<Level, string> = { ok: "text-ok", warn: "text-warn", critical: "text-destructive" };
const LEVEL_FILL: Record<Level, string> = { ok: "bg-foreground/70", warn: "bg-warn", critical: "bg-destructive" };
const KIND_FILL: Record<string, string> = {
  next: "bg-sky-500",
  check: "bg-violet-500",
  browser: "bg-teal-500",
  claude: "bg-orange-400",
  codex: "bg-pink-500",
  fieldtest: "bg-slate-400",
  other: "bg-slate-300 dark:bg-slate-600",
};

const grid = { hidden: {}, show: { transition: { delayChildren: stagger(0.04) } } };
const rise = { hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0, transition: { type: "spring", visualDuration: 0.35, bounce: 0 } } } as const;

function Metric({ title, value, unit, level = "ok", children }: { title: string; value: number; unit?: ReactNode; level?: Level; children: ReactNode }) {
  return (
    <motion.div variants={rise} className="h-full">
      <Card size="sm" className="h-full gap-3 px-4">
        <div className="flex items-baseline justify-between gap-2">
          <span className="shrink-0 text-sm text-muted-foreground">{title}</span>
          {unit && <span className="text-xs text-muted-foreground tabular-nums">{unit}</span>}
        </div>
        <div className={cn("text-3xl leading-none font-semibold tracking-tight", level !== "ok" && LEVEL_TEXT[level])}>
          <AnimatedNumber value={value} format={pct} />
          <span className="ml-0.5 text-base font-normal text-muted-foreground">%</span>
        </div>
        {children}
      </Card>
    </motion.div>
  );
}

// A stopped service is told once, in ServiceAlerts below; this says only that all of them run (#21).
function Health({ services }: { services: ServerService[] }) {
  if (services.some((s) => s.active !== "active")) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex items-center gap-1 text-sm font-medium whitespace-nowrap text-ok">
          <CheckCircle2 className="size-4" />
          정상
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {services.map((s) => (
          <div key={s.unit}>
            {s.label} · {s.active === "active" ? "실행 중" : s.active}
            {s.restarts > 0 && ` · 재시작 ${s.restarts}`}
          </div>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

// Only a unit that is not running gets a card. Its first line is what to do about it.
function ServiceAlerts({ services }: { services: ServerService[] }) {
  const down = services.filter((s) => s.active !== "active");
  return (
    <AnimatePresence initial={false}>
      {down.length > 0 && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
          <div role="alert" className="flex flex-col gap-1 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm premixed-stall-box">
            <p className="font-medium">멈춘 서비스 {down.length}개를 서버에서 다시 시작하세요</p>
            <code className="mb-1 font-mono text-xs text-muted-foreground">
              systemctl --user restart
              {down.map((s) => (
                <Fragment key={s.unit}>
                  {" "}
                  <span className="whitespace-nowrap">{s.unit}</span>
                </Fragment>
              ))}
            </code>
            {down.map((s) => (
              <div key={s.unit} className="flex items-center gap-2">
                <AlertTriangle className="size-4 shrink-0 text-destructive" />
                <span className="font-medium">{s.label}</span>
                <span className="text-muted-foreground">
                  {s.active}
                  {s.result && s.result !== "success" ? ` (${s.result})` : ""}
                </span>
              </div>
            ))}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// An install that skipped Slack: alerts reach only this dashboard. Connecting reopens the wizard's Slack
// step; its start step then turns the Slack service on.
function SlackOff() {
  const reopen = useReopen();
  return (
    <motion.div variants={rise}>
      <Card size="sm" className="flex-row flex-wrap items-center gap-3 px-4">
        <BellOff className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex-1 text-sm text-muted-foreground">Slack 알림을 쓰지 않습니다. 결정할 티켓과 오류는 대시보드에서만 봅니다.</span>
        <Button type="button" variant="outline" size="sm" onClick={() => reopen.mutate("slack")} disabled={reopen.isPending}>
          Slack 연결
        </Button>
      </Card>
    </motion.div>
  );
}

// Off: every ticket waits for the human's 진행 and 머지. On: small functional fixes merge on their own,
// with the limits the server sends (lib/bootstrap.mjs AUTO_ROUTE).
function AutoMerge() {
  const settings = useSettings();
  const set = useSetAutoMerge();
  const s = settings.data;
  if (!s) return null;
  const on = set.isPending ? set.variables : s.autoRoute !== null;
  const rule = s.autoRoute ?? s.rule;
  return (
    <motion.div variants={rise}>
      <Card size="sm" className="gap-2 px-4">
        <div className="flex items-center gap-3">
          <GitMerge className="size-4 shrink-0 text-muted-foreground" />
          <label htmlFor="auto-merge" className="flex-1 text-sm font-medium">
            자동 머지
          </label>
          <Switch id="auto-merge" checked={on} disabled={set.isPending} onCheckedChange={(v) => set.mutate(v)} />
        </div>
        <p className="text-xs text-muted-foreground">
          {on
            ? `작은 기능 수정은 사람 확인 없이 merge합니다 (파일 ${rule.files}개·${rule.lines}줄 이하${rule.copyCheck ? ", 화면 문구 변경 없음" : ""}).`
            : "모든 티켓이 사람의 진행과 머지를 기다립니다."}
        </p>
        {set.error && <p className="text-xs text-destructive">바꾸지 못했습니다: {set.error.message}</p>}
      </Card>
    </motion.div>
  );
}

// Other users on the same host (another team's workers, the admin's sessions) get one share each,
// colored by user name so a user keeps its color in both bars.
const OTHERS_FILL = ["bg-amber-500", "bg-emerald-500", "bg-indigo-400", "bg-rose-400", "bg-lime-600"];
function fillOf(kind: string, label: string) {
  if (kind !== "others") return KIND_FILL[kind] ?? KIND_FILL.other;
  return OTHERS_FILL[[...label].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % OTHERS_FILL.length];
}

// The host CPU or memory split by what runs: one stacked bar plus a short legend that adds up to the
// card above. fieldtest's own work comes first, then each other user by name. 기타 is the rest of the
// host: system processes, work that ended inside the sample, and for memory the kernel's own use.
// Shares under 0.5% are left out, so an idle host reads 쉬는 중 rather than a row of 0%.
function UsageByKind({
  title,
  groups,
  value,
  total,
  used,
  format,
  children,
}: {
  title: string;
  groups: ServerProcessGroup[];
  value: (g: ServerProcessGroup) => number;
  total: number;
  used: number;
  format: (n: number) => string;
  children?: ReactNode;
}) {
  const visible = (n: number) => percentOf(n, total) >= 0.5;
  const shown = groups
    .filter((g) => g.kind !== "other" && visible(value(g)))
    .sort((a, b) => Number(a.kind === "others") - Number(b.kind === "others") || value(b) - value(a));
  const sum = shown.reduce((a, g) => a + value(g), 0);
  const rest = Math.max(0, used - sum);
  // Per-process RSS counts shared pages once per process, so the shares can add up past what the host
  // uses. The bar then shrinks to the used part; the legend keeps each share's own number.
  const fit = sum > used && used > 0 ? used / sum : 1;
  const parts = [
    ...shown.map((g) => ({ key: `${g.kind}:${g.label}`, fill: fillOf(g.kind, g.label), label: g.kind === "others" ? `${g.label} 계정` : g.label, n: value(g) })),
    ...(visible(rest) ? [{ key: "other", fill: KIND_FILL.other, label: "기타", n: rest }] : []),
  ];
  return (
    <motion.div variants={rise}>
      <Card size="sm" className="gap-3 px-4">
        <span className="text-sm text-muted-foreground">{title}</span>
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
          role="img"
          aria-label={parts.map((p) => `${p.label} ${format(p.n)}`).join(", ") || "쉬는 중"}
        >
          {parts.map((p) => (
            <motion.div
              key={p.key}
              className={cn("h-full", p.fill)}
              initial={false}
              animate={{ width: `${percentOf(p.n * fit, total)}%` }}
              transition={{ type: "spring", visualDuration: 0.5, bounce: 0 }}
            />
          ))}
        </div>
        {parts.length === 0 ? (
          <span className="text-sm text-muted-foreground">쉬는 중</span>
        ) : (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <AnimatePresence initial={false} mode="popLayout">
              {parts.map((p) => (
                <motion.li key={p.key} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-1.5">
                  <span className={cn("size-2 rounded-full", p.fill)} />
                  {p.label}
                  <span className="text-muted-foreground tabular-nums">{format(p.n)}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
        {fit < 1 && <p className="text-xs text-muted-foreground">합이 실제 사용량보다 큽니다. 여러 프로세스가 함께 쓰는 메모리를 각자 세기 때문입니다.</p>}
        {children}
      </Card>
    </motion.div>
  );
}

// "8G" → "8.0GB", like the other sizes on this screen; a value it can't read is shown as written.
const sizeText = (s: string) => {
  const n = sizeBytes(s);
  return n === null ? s : bytes(n);
};

// fieldtest's own cap under the memory split: what fieldtest.service uses now against the MemoryHigh systemd
// applies, where the kernel starts slowing it down. Past MemoryMax it is killed; CPUWeight is its share against
// 100. A cap install.json sets but systemd does not apply (infinity) reads 설정 … · 적용 안 됨, never as in force.
function FieldtestLimit({ l }: { l: FieldtestLimits }) {
  const high = l.memoryHighBytes;
  const max = l.memoryMaxBytes;
  const percent = l.memoryCurrentBytes !== null && high ? percentOf(l.memoryCurrentBytes, high) : null;
  const level = percent === null ? "ok" : usageLevel(percent);
  const kill = max !== null ? `${bytes(max)}를 넘으면 종료됩니다` : `종료 설정 ${sizeText(l.memoryMax)} · 적용 안 됨`;
  const caps = high !== null && max !== null ? `상한부터 느려지고 ${kill}` : [high !== null && "상한부터 느려집니다", kill].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-2 border-t pt-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", KIND_FILL.fieldtest)} />
          fieldtest 서비스 상한
        </span>
        <span className="tabular-nums">
          {l.memoryCurrentBytes === null ? (
            <span className="text-muted-foreground">지금 쓰는 양을 못 읽음</span>
          ) : (
            <span className={cn("font-medium", level !== "ok" && LEVEL_TEXT[level])}>지금 {bytes(l.memoryCurrentBytes)}</span>
          )}
          <span className="text-muted-foreground">
            {" / "}
            {high !== null ? `상한 ${bytes(high)}` : `설정 ${sizeText(l.memoryHigh)} · 적용 안 됨`}
          </span>
        </span>
      </div>
      {percent !== null && <Meter percent={percent} className={LEVEL_FILL[level]} label="fieldtest 서비스 메모리 상한 사용률" />}
      <p className="text-xs text-muted-foreground">
        {caps} · <span className="whitespace-nowrap">CPU 비중 {l.cpuWeight}</span>
        {l.source === "default" && <span className="whitespace-nowrap"> (기본값)</span>}
      </p>
    </div>
  );
}

// "4%", "12.5%": the number the account reported, one decimal at most.
const limitText = (n: number) => `${Number(n.toFixed(1))}%`;

// Keeps the 초기화 line's place under a window with no numbers, so the card does not grow when they arrive.
const resetSlot = (
  <span aria-hidden className="invisible col-span-2 col-start-2 -mt-1 text-xs">
    &nbsp;
  </span>
);

function LimitRow({ account, label, w, now }: { account: string; label: string; w: AiLimitWindow; now: number }) {
  // The plan has no window of this length: not a failed read, so no 미수집 and no bar.
  if ("absent" in w) {
    return (
      <>
        <span className="col-span-3 text-muted-foreground">{`${label} 한도 없음`}</span>
        {resetSlot}
      </>
    );
  }
  if ("pending" in w) {
    return (
      <>
        <span className="text-muted-foreground">{label}</span>
        <span className="col-span-2 text-muted-foreground">확인 중</span>
        {resetSlot}
      </>
    );
  }
  if ("error" in w) {
    return (
      <>
        <span className="text-muted-foreground">{label}</span>
        <span className="col-span-2 break-words">
          <span className="font-medium">미수집</span>
          <span className="text-muted-foreground"> · {w.error}</span>
        </span>
      </>
    );
  }
  const level = usageLevel(w.percent);
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <Meter percent={w.percent} className={LEVEL_FILL[level]} label={`${account} ${label} 한도 사용률`} />
      <span className={cn("text-right font-medium tabular-nums", level !== "ok" && LEVEL_TEXT[level])}>{limitText(w.percent)}</span>
      {w.resetsAt && <span className="col-span-2 col-start-2 -mt-1 text-xs text-muted-foreground">{relative(w.resetsAt, now)} 초기화</span>}
    </>
  );
}

// The AI subscriptions this install runs on: 5-hour and weekly limits on the same 0~100 bar and warning
// steps as memory and disk. Each card says when its numbers were read; Claude's come from the loop's last
// session, so an idle loop shows an older time rather than a guess.
function AiLimits({ accounts }: { accounts: AiLimitAccount[] }) {
  const now = useNow();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {accounts.map((a) => (
        <motion.div key={a.name} variants={rise}>
          <Card size="sm" className="h-full gap-3 px-4">
            <div className="flex items-baseline justify-between gap-2">
              <span className="shrink-0 text-sm text-muted-foreground">{a.name} 한도</span>
              {a.at && <span className="text-xs text-muted-foreground tabular-nums">{relative(a.at, now)} 갱신</span>}
            </div>
            {/* Both windows failed for one reason (no login, no session yet): said once. */}
            {"error" in a.fiveHour && "error" in a.week && a.fiveHour.error === a.week.error ? (
              <p className="text-sm break-words">
                <span className="font-medium">미수집</span>
                <span className="text-muted-foreground"> · {a.week.error}</span>
              </p>
            ) : (
              <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-sm">
                <LimitRow account={a.name} label="5시간" w={a.fiveHour} now={now} />
                <LimitRow account={a.name} label="주간" w={a.week} now={now} />
              </div>
            )}
          </Card>
        </motion.div>
      ))}
    </div>
  );
}

const CHECK_ORDER = ["lint", "typecheck", "test", "build"];
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}초`;

// Median time of main's base checks per vCPU count, to compare instance types over time. Candidate
// gates, replayed turbo runs and failed runs are left out on the server.
function CheckTimes({ checks, cores }: { checks: ServerCheckTime[]; cores: number }) {
  if (checks.length === 0) return null;
  const columns = [...new Set(checks.map((c) => c.cores))].sort((a, b) => a - b);
  const names = CHECK_ORDER.filter((n) => checks.some((c) => c.check === n));
  const cell = (n: string, k: number) => checks.find((c) => c.check === n && c.cores === k);
  return (
    <motion.div variants={rise}>
      <Card size="sm" className="gap-2 px-4">
        <span className="text-sm text-muted-foreground">main 검사 시간 (중앙값, 최근 30회)</span>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>검사</TableHead>
              {columns.map((k) => (
                <TableHead key={k} className={cn("text-right", k === cores && "text-foreground")}>
                  {k} vCPU{k === cores && " · 지금"}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {names.map((n) => (
              <TableRow key={n}>
                <TableCell className="font-mono text-xs">{n}</TableCell>
                {columns.map((k) => {
                  const c = cell(n, k);
                  return (
                    <TableCell key={k} className="text-right tabular-nums">
                      {c ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span>
                              {seconds(c.medianMs)}
                              <span className="ml-1 text-xs text-muted-foreground">{c.runs}회</span>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>
                            마지막 {seconds(c.lastMs)}
                            {c.medianLoad !== null && ` · load 중앙값 ${c.medianLoad}`}
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </motion.div>
  );
}

// "/a/b/node /srv/fieldtest/code/bin/fieldtest.mjs web" → "node fieldtest.mjs web"
function shortCommand(command: string) {
  return command
    .split(" ")
    .map((part) => (part.startsWith("/") ? part.slice(part.lastIndexOf("/") + 1) : part))
    .join(" ");
}

// The busiest processes, folded away by default. CPU is a share of the whole host, like the bar above.
function Processes({ s }: { s: ServerStatus }) {
  const [open, setOpen] = useState(false);
  const share = (cpu: number) => cpu / s.cpu.cores;
  const top = s.top.filter((p) => share(p.cpu) >= 0.5).slice(0, 5);
  return (
    <motion.div variants={rise}>
      <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronDown className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        프로세스 보기
      </Button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.ul
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ type: "spring", visualDuration: 0.3, bounce: 0 }}
            className="overflow-hidden"
          >
            {top.length === 0 && <li className="px-1 py-2 text-sm text-muted-foreground">CPU를 쓰는 프로세스가 없습니다.</li>}
            <AnimatePresence initial={false} mode="popLayout">
              {top.map((p) => (
                <motion.li key={p.pid} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-3 px-1 py-1.5 text-sm">
                  <span className={cn("size-2 shrink-0 rounded-full", KIND_FILL[p.kind] ?? KIND_FILL.other)} />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">{shortCommand(p.command)}</span>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xl font-mono text-[11px] break-all">
                      {p.label} · {p.pid} · {shortCommand(p.command)}
                    </TooltipContent>
                  </Tooltip>
                  <span className="w-12 text-right tabular-nums">{pct(share(p.cpu))}%</span>
                  <span className="w-14 text-right text-muted-foreground tabular-nums">{bytes(p.rssBytes)}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </motion.ul>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function Freshness({ updatedAt, failed, live, onLive }: { updatedAt: number; failed: boolean; live: boolean; onLive: (v: boolean) => void }) {
  const now = useNow();
  const stale = live && (failed || now - updatedAt > STALE_MS);
  return (
    <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
      <span role="status" className={cn("flex items-center gap-1 whitespace-nowrap", stale && "font-medium")}>
        {stale && <Clock className="size-3.5" />}
        {live ? relative(new Date(updatedAt).toISOString(), now) : "일시정지"}
      </span>
      <Button variant="ghost" size="icon-sm" aria-pressed={!live} aria-label={live ? "자동 갱신 일시정지" : "자동 갱신 다시 시작"} onClick={() => onLive(!live)}>
        {live ? <Pause /> : <Play />}
      </Button>
    </div>
  );
}

function Header({ s, freshness }: { s: ServerStatus; freshness: ReactNode }) {
  const inst = s.host.instance;
  return (
    // A phone gets two lines: name and health, then version and freshness (#21).
    <motion.div variants={rise} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <h2 className="text-lg font-semibold tracking-tight">{inst ? inst.type : s.host.name}</h2>
        </TooltipTrigger>
        <TooltipContent>
          {inst && <div className="font-mono">{inst.id}</div>}
          {inst && <div>{inst.az}</div>}
          <div>
            {s.host.os} · {s.host.arch} · 코어 {s.cpu.cores}개
          </div>
          <div>가동 {formatDuration(s.host.uptimeSec * 1000)}</div>
        </TooltipContent>
      </Tooltip>
      <Health services={s.services} />
      <div className="flex min-w-0 basis-full items-center gap-3 sm:flex-1 sm:basis-auto">
        {s.version.current && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">{s.version.current}</span>
            </TooltipTrigger>
            <TooltipContent>
              <div>1시간마다 새 버전을 확인해 자동으로 업데이트합니다.</div>
              {s.version.waiting && <div>{s.version.waiting}: 에이전트 작업이 끝나면 업데이트합니다.</div>}
            </TooltipContent>
          </Tooltip>
        )}
        {freshness}
      </div>
    </motion.div>
  );
}

export function ServerSkeleton() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3">
      <Skeleton className="h-8 w-56 rounded-lg" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className={cn("h-32 rounded-xl", i === 2 && "col-span-2 md:col-span-1")} />
        ))}
      </div>
      <Skeleton className="h-24 rounded-xl" />
    </div>
  );
}

export function ServerView() {
  const [live, setLive] = useState(true);
  const server = useServer(live);
  // 자동 머지 has its own request; waiting for it keeps its card from landing on top of the metrics (#14).
  const settings = useSettings();
  const reduce = useReducedMotion();
  const s = server.data;
  const history: (Sample | null)[] = useMemo(() => (s ? record(s) : []), [s]);

  if (!s) {
    return server.isError ? (
      <ErrorState title="서버 상태를 읽지 못했습니다" error={server.error} onRetry={() => server.refetch()} retrying={server.isFetching} />
    ) : (
      <ServerSkeleton />
    );
  }
  if (settings.isPending) return <ServerSkeleton />;

  const memUsed = s.memory.totalBytes - s.memory.availableBytes;
  const memPct = percentOf(memUsed, s.memory.totalBytes);
  const diskPct = percentOf(s.disk.totalBytes - s.disk.freeBytes, s.disk.totalBytes);
  const memLevel = usageLevel(memPct);
  const diskLevel = usageLevel(diskPct);
  return (
    <motion.div variants={grid} initial={reduce ? false : "hidden"} animate="show" className="mx-auto flex max-w-3xl flex-col gap-3 break-keep">
      <Header s={s} freshness={<Freshness updatedAt={server.dataUpdatedAt} failed={server.isRefetchError} live={live} onLive={setLive} />} />
      <ServiceAlerts services={s.services} />
      <AutoMerge />
      {!s.slack && <SlackOff />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Metric title="CPU" value={s.cpu.percent}>
          <Sparkline values={history.map((h) => h?.cpu ?? null)} max={100} className="text-glow" label={`최근 5분 CPU, 지금 ${pct(s.cpu.percent)}%`} />
        </Metric>
        <Metric title="메모리" value={memPct} unit={`${bytes(memUsed)} / ${bytes(s.memory.totalBytes)}`} level={memLevel}>
          <Sparkline
            values={history.map((h) => h?.memory ?? null)}
            max={100}
            className={memLevel === "ok" ? "text-glow-2" : LEVEL_TEXT[memLevel]}
            label={`최근 5분 메모리, 지금 ${pct(memPct)}%`}
          />
        </Metric>
        <div className="col-span-2 md:col-span-1">
          <Metric title="디스크" value={diskPct} unit={`${bytes(s.disk.freeBytes)} 남음`} level={diskLevel}>
            <div className="mt-auto pt-1">
              <Meter percent={diskPct} className={LEVEL_FILL[diskLevel]} label="디스크 사용률" />
            </div>
          </Metric>
        </div>
      </div>
      <AiLimits accounts={s.limits} />
      <UsageByKind
        title="CPU를 쓰는 작업"
        groups={s.groups}
        value={(g) => g.cpu}
        total={s.cpu.cores * 100}
        used={s.cpu.percent * s.cpu.cores}
        format={(n) => `${pct(percentOf(n, s.cpu.cores * 100))}%`}
      />
      <UsageByKind title="메모리를 쓰는 작업" groups={s.groups} value={(g) => g.rssBytes} total={s.memory.totalBytes} used={memUsed} format={bytes}>
        {/* a server from before FT-38-A sends none: no row */}
        {s.fieldtestLimits && <FieldtestLimit l={s.fieldtestLimits} />}
      </UsageByKind>
      <CheckTimes checks={s.checks} cores={s.cpu.cores} />
      <Processes s={s} />
    </motion.div>
  );
}
