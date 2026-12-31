import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { resolve } from "node:path";
import { type DynamicRecord, isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import { readScriptArguments } from "../script-arguments";

const USAGE =
  "Usage: bun scripts/dev-automation/blood-chat-compare.ts [--pairs=12] [--arms=ab|aa|pulse] [--exploratory] [--label=<name>]";
const OPTIONS = {
  pairs: { type: "string" },
  arms: { type: "string" },
  label: { type: "string" },
  exploratory: { type: "boolean" },
} as const;

const QUIET_LOAD = 3;
const QUIET_WAIT_MS = 10 * 60_000;
const QUIET_POLL_MS = 10_000;
const COUNTED_PAIRS = 12;
const FINAL_PAIRS = 20;
const FRAME_MS = 16.7;
const FRAME_SLACK_MS = 0.5;
const MEMORY_SLACK_MB = 25;
const RESAMPLES = 10_000;
const METRICS = [
  { key: "key.visibleP95Ms", winMs: 16, winShare: 0.25, lossMs: 8, headroom: 33 },
  { key: "scroll.stallMsPer10s", winMs: 100, winShare: 0.5, lossMs: 50, headroom: 50 },
  { key: "open.usableMs", winMs: 150, winShare: 0.2, lossMs: 100, headroom: 300 },
] as const;
const REPORTED = [
  "scroll.longestGapMs",
  "scroll.blankFrames",
  "scroll.rowsSeen",
  "scroll.wheelTicks",
  "scroll.deliveredMs",
  "scroll.sendLateMs",
  "key.samples",
  "key.deliveredMs",
  "key.sendLateMs",
  "window.focused",
  "window.frameMs",
  "key.visibleP50Ms",
  "vitals.runningAnimations",
  "chat.idleCpuPercent",
  "gpu.idleCpuPercent",
  "chat.rendererMb",
  "parity.replyTextEqual",
];

type Arm = "stock" | "blood" | "pulse";
type Values = Record<string, number>;

function record(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) throw new Error("Unexpected bench report.");
  return value;
}

function runValues(label: string): Values {
  const path = resolve(".openbot-build/dev-automation/bench", `${label}.json`);
  const report = record(JSON.parse(readFileSync(path, "utf8")));
  const scenario = record(Array.isArray(report.scenarios) ? report.scenarios[0] : null);
  const run = record(Array.isArray(scenario.runs) ? scenario.runs[0] : null);
  return Object.fromEntries(
    Object.entries(record(run.settled)).flatMap(([key, value]) => (isNumber(value) ? [[key, value]] : [])),
  );
}

function waitForQuietHost(): void {
  const until = Date.now() + QUIET_WAIT_MS;
  while ((loadavg()[0] ?? 0) >= QUIET_LOAD) {
    if (Date.now() > until) throw new Error(`Load stayed at ${QUIET_LOAD} or more. Start again.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, QUIET_POLL_MS);
  }
}

function checkWindow(values: Values, label: string): void {
  const frameMs = values["window.frameMs"] ?? Number.NaN;
  if (values["window.focused"] !== 1) throw new Error(`The window in ${label} did not have focus.`);
  if (!(Math.abs(frameMs - FRAME_MS) <= FRAME_SLACK_MS))
    throw new Error(`Frame interval in ${label} was ${frameMs} ms.`);
}

function runArm(arm: Arm, label: string, counted: boolean): Values {
  if (counted) waitForQuietHost();
  const result = spawnSync(
    process.execPath,
    ["run", "dev:bench", `--scenario=s21-blood-chat-${arm}`, "--runs=1", `--label=${label}`],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (result.status !== 0) throw new Error(`The ${arm} run ${label} failed.`);
  const values = runValues(label);
  if (counted) checkWindow(values, label);
  return values;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : (upper + (sorted[middle - 1] ?? upper)) / 2;
}

function interval(differences: number[]): [number, number] {
  let state = 20_261_231;
  const random = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  const medians = Array.from({ length: RESAMPLES }, () =>
    median(differences.map(() => differences[Math.floor(random() * differences.length)] ?? 0)),
  ).sort((a, b) => a - b);
  return [medians[Math.floor(RESAMPLES * 0.025)] ?? 0, medians[Math.floor(RESAMPLES * 0.975)] ?? 0];
}

const parsed = readScriptArguments({ usage: USAGE, options: OPTIONS });
if (parsed) {
  const pairs = Number(parsed.values.pairs ?? "12");
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > 20) throw new Error("--pairs must be an integer from 1 to 20.");
  const same = parsed.values.arms === "aa";
  const exploratory = parsed.values.exploratory ?? false;
  const label = parsed.values.label ?? `blood-compare-${Date.now()}`;
  const heartbeat: [Arm, Arm] = ["blood", "pulse"];
  const chats: [Arm, Arm] = same ? ["stock", "stock"] : ["stock", "blood"];
  const arms = parsed.values.arms === "pulse" ? heartbeat : chats;
  for (const arm of new Set(arms)) runArm(arm, `${label}-warmup-${arm}`, !exploratory);
  const results: { pair: number; load: number; a: Values; b: Values }[] = [];
  for (let pair = 0; pair < pairs; pair += 1) {
    const order = pair % 2 === 0 ? [0, 1] : [1, 0];
    const values: Values[] = [{}, {}];
    const pairLoad = loadavg()[0] ?? 0;
    for (const side of order) {
      values[side] = runArm(arms[side] ?? "stock", `${label}-${pair + 1}-${side}`, !exploratory);
    }
    results.push({ pair: pair + 1, load: pairLoad, a: values[0] ?? {}, b: values[1] ?? {} });
  }
  const lines = [
    `# ${label}: ${arms.join(" vs ")}, ${pairs} pairs${exploratory ? ", EXPLORATORY (busy host)" : ""}`,
    "",
    "| Metric | A median | B median | B - A | 95% interval | Reading |",
    "| --- | ---: | ---: | ---: | --- | --- |",
  ];
  const counted = !exploratory && pairs >= COUNTED_PAIRS;
  const outcomes: { key: string; win: boolean; reaches: boolean; confirmed: boolean }[] = [];
  for (const metric of METRICS) {
    const a = results.map((result) => result.a[metric.key] ?? Number.NaN);
    const b = results.map((result) => result.b[metric.key] ?? Number.NaN);
    const differences = b.map((value, index) => value - (a[index] ?? 0));
    const [low, high] = interval(differences);
    const change = median(differences);
    const headroom = median(a) > metric.headroom;
    const win = headroom && high < 0 && -change >= metric.winMs && -change >= median(a) * metric.winShare;
    outcomes.push({ key: metric.key, win, reaches: high >= metric.lossMs, confirmed: low >= metric.lossMs });
    let reading = win ? "win" : "no clear change";
    if (high >= metric.lossMs) reading = "regression not ruled out";
    if (!headroom) reading += ", no headroom";
    if (!counted) reading = exploratory ? "no reading (exploratory)" : "no reading (fewer than 12 pairs)";
    if (same) reading = Math.max(high - change, change - low) < metric.winMs / 2 ? "quiet enough" : "too noisy";
    if (same && exploratory) reading = `exploratory: ${reading}`;
    lines.push(
      `| ${metric.key} | ${median(a).toFixed(1)} | ${median(b).toFixed(1)} | ${change.toFixed(1)} | ${low.toFixed(1)} to ${high.toFixed(1)} | ${reading} |`,
    );
  }
  function verdict(): string {
    if (!counted) return `none. A verdict needs ${COUNTED_PAIRS} pairs on a quiet host.`;
    const middle = (side: "a" | "b", key: string) => median(results.map((result) => result[side][key] ?? Number.NaN));
    const won = outcomes.some((outcome) => outcome.win && outcome.key !== "open.usableMs");
    if (!won || outcomes.some((outcome) => outcome.confirmed)) return "STOP";
    const holds =
      outcomes.every((outcome) => !outcome.reaches) &&
      results.every((result) => result.b["parity.replyTextEqual"] === 1) &&
      middle("b", "scroll.blankFrames") <= middle("a", "scroll.blankFrames") &&
      middle("b", "chat.rendererMb") <= middle("a", "chat.rendererMb") + MEMORY_SLACK_MB;
    if (holds) return "GO, if the parity scenario passes and the EventLatency cross-check agrees";
    return pairs >= FINAL_PAIRS ? "INCONCLUSIVE (treat as STOP)" : `INCONCLUSIVE. Extend once to ${FINAL_PAIRS} pairs.`;
  }
  for (const key of REPORTED) {
    const a = median(results.map((result) => result.a[key] ?? Number.NaN));
    const b = median(results.map((result) => result.b[key] ?? Number.NaN));
    lines.push(`| ${key} | ${a.toFixed(1)} | ${b.toFixed(1)} | ${(b - a).toFixed(1)} | | recorded |`);
  }
  if (!same && arms[0] === "stock") lines.push("", `Verdict: ${verdict()}`);
  lines.push("", `1-minute load per pair: ${results.map((result) => result.load.toFixed(1)).join(", ")}`, "");
  const out = resolve(".openbot-build/dev-automation/bench", `${label}-summary`);
  writeFileSync(`${out}.md`, lines.join("\n"));
  writeFileSync(`${out}.json`, JSON.stringify(results, null, 2));
  process.stdout.write(`${lines.join("\n")}\n`);
}
