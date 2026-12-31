import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, resolve } from "node:path";
import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { readScriptArguments } from "../script-arguments";

const USAGE =
  "Usage: bun scripts/dev-automation/blood-chat-compare.ts [--pairs=12] [--arms=ab|aa|pulse|motion|mission] [--exploratory] [--resume] [--noise=<aa-label>] [--max-retries=3] [--label=<name>]";
const OPTIONS = {
  pairs: { type: "string" },
  arms: { type: "string" },
  label: { type: "string" },
  noise: { type: "string" },
  "max-retries": { type: "string" },
  exploratory: { type: "boolean" },
  resume: { type: "boolean" },
} as const;

const BENCH_DIR = resolve(".openbot-build/dev-automation/bench");
const QUIET_LOAD = 3;
const QUIET_AFTER_LOAD = 5.5;
const QUIET_WAIT_MS = 10 * 60_000;
const QUIET_POLL_MS = 10_000;
const NOISE_PAIRS = 6;
const COUNTED_PAIRS = 12;
const FINAL_PAIRS = 20;
const EXPECTED_KEYS = 300;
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
  "scroll.distancePx",
  "scroll.wheelTicks",
  "scroll.deliveredMs",
  "scroll.sendLateMs",
  "key.samples",
  "key.deliveredMs",
  "key.sendLateMs",
  "window.focused",
  "window.frameMs",
  "key.visibleP50Ms",
  "key.eventLatencyP95Ms",
  "key.eventLatencyDiffMs",
  "vitals.runningAnimations",
  "chat.idleCpuPercent",
  "gpu.idleCpuPercent",
  "chat.rendererMb",
  "parity.replyTextEqual",
  "host.load1.before",
  "host.load1.after",
];

type Arm = "stock" | "blood" | "pulse" | "still" | "motion";
type Values = Record<string, number>;

interface PairResult {
  pair: number;
  order: [number, number];
  loadA: { before: number; after: number };
  loadB: { before: number; after: number };
  a: Values;
  b: Values;
}

interface DroppedAttempt {
  pair: number;
  attempt: number;
  arm: Arm;
  reason: string;
  crash: boolean;
  at: string;
}

interface SessionState {
  label: string;
  arms: [Arm, Arm];
  exploratory: boolean;
  gapsOnly: boolean;
  noisePassed: boolean | null;
  pairs: PairResult[];
  dropped: DroppedAttempt[];
}

class PreconditionError extends Error {
  constructor(
    readonly arm: Arm,
    message: string,
  ) {
    super(message);
  }
}

class ArmFailureError extends Error {
  constructor(
    readonly arm: Arm,
    message: string,
  ) {
    super(message);
  }
}

function record(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) throw new Error("Unexpected bench report.");
  return value;
}

function runValues(label: string): Values {
  const path = resolve(BENCH_DIR, `${label}.json`);
  const report = record(JSON.parse(readFileSync(path, "utf8")));
  const scenario = record(Array.isArray(report.scenarios) ? report.scenarios[0] : null);
  const run = record(Array.isArray(scenario.runs) ? scenario.runs[0] : null);
  return Object.fromEntries(
    Object.entries(record(run.settled)).flatMap(([key, value]) => (isNumber(value) ? [[key, value]] : [])),
  );
}

function waitForQuietHost(arm: Arm): void {
  const until = Date.now() + QUIET_WAIT_MS;
  while ((loadavg()[0] ?? 0) >= QUIET_LOAD) {
    if (Date.now() > until) throw new PreconditionError(arm, `Load stayed at ${QUIET_LOAD} or more.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, QUIET_POLL_MS);
  }
}

function checkRun(arm: Arm, values: Values, loadAfter: number, label: string): void {
  const frameMs = values["window.frameMs"] ?? Number.NaN;
  const keySamples = values["key.samples"] ?? 0;
  const scenarioAfter = values["host.load1.after"] ?? loadAfter;
  const maxAfter = Math.max(loadAfter, scenarioAfter);
  if (values["window.focused"] !== 1) throw new PreconditionError(arm, `The window in ${label} did not have focus.`);
  if (!(Math.abs(frameMs - FRAME_MS) <= FRAME_SLACK_MS))
    throw new PreconditionError(arm, `Frame interval in ${label} was ${frameMs} ms.`);
  if (keySamples < EXPECTED_KEYS)
    throw new PreconditionError(arm, `Only ${keySamples} of ${EXPECTED_KEYS} keys were sampled in ${label}.`);
  if (maxAfter > QUIET_AFTER_LOAD)
    throw new PreconditionError(
      arm,
      `1-minute load rose to ${maxAfter.toFixed(2)} during ${label} (limit ${QUIET_AFTER_LOAD}).`,
    );
}

function runArm(
  arm: Arm,
  label: string,
  counted: boolean,
): { values: Values; load: { before: number; after: number } } {
  if (counted) waitForQuietHost(arm);
  const loadBefore = loadavg()[0] ?? 0;
  const result = spawnSync(
    process.execPath,
    ["run", "dev:bench", `--scenario=s21-blood-chat-${arm}`, "--runs=1", `--label=${label}`],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const loadAfter = loadavg()[0] ?? 0;
  if (result.status !== 0) throw new ArmFailureError(arm, `The ${arm} run ${label} failed (exit ${result.status}).`);
  const values = runValues(label);
  if (counted) checkRun(arm, values, loadAfter, label);
  return {
    values,
    load: {
      before: Math.round((values["host.load1.before"] ?? loadBefore) * 100) / 100,
      after: Math.round(Math.max(loadAfter, values["host.load1.after"] ?? loadAfter) * 100) / 100,
    },
  };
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

function readNoiseGate(noiseLabel: string | undefined): { label: string; passed: boolean } | null {
  if (!noiseLabel) return null;
  const path = noiseLabel.endsWith(".json") ? resolve(noiseLabel) : resolve(BENCH_DIR, `${noiseLabel}-summary.json`);
  if (!existsSync(path)) throw new Error(`Noise summary not found: ${path}`);
  const parsed = record(JSON.parse(readFileSync(path, "utf8")));
  const arms = Array.isArray(parsed.arms) ? parsed.arms : [];
  const validArms = arms.length === 2 && arms[0] === "stock" && arms[1] === "stock";
  const pairsCount = Array.isArray(parsed.pairs) ? parsed.pairs.length : 0;
  const passed =
    validArms && parsed.exploratory === false && pairsCount >= NOISE_PAIRS && isBoolean(parsed.noisePassed)
      ? parsed.noisePassed
      : false;
  return { label: isString(parsed.label) ? parsed.label : noiseLabel, passed };
}

function loadResumedState(path: string, arms: [Arm, Arm], exploratory: boolean): SessionState | null {
  if (!existsSync(path)) return null;
  const raw = record(JSON.parse(readFileSync(path, "utf8")));
  const savedArms = Array.isArray(raw.arms) ? raw.arms : [];
  if (savedArms[0] !== arms[0] || savedArms[1] !== arms[1]) {
    throw new Error(`Saved session ${path} has arms ${savedArms.join(" vs ")}, expected ${arms.join(" vs ")}.`);
  }
  if (raw.exploratory !== exploratory) {
    throw new Error(
      `Saved session ${path} has exploratory=${String(raw.exploratory)}, expected ${String(exploratory)}.`,
    );
  }
  const pairs: PairResult[] = Array.isArray(raw.pairs) ? raw.pairs : [];
  const dropped: DroppedAttempt[] = Array.isArray(raw.dropped) ? raw.dropped : [];
  return {
    label: isString(raw.label) ? raw.label : "",
    arms,
    exploratory,
    gapsOnly: raw.gapsOnly === true,
    noisePassed: isBoolean(raw.noisePassed) ? raw.noisePassed : null,
    pairs,
    dropped,
  };
}

function summarize(state: SessionState, noiseGate: { label: string; passed: boolean } | null): string {
  const { label, arms, exploratory, pairs: results, dropped } = state;
  const same = arms[0] === arms[1];
  const gapsOnly =
    state.gapsOnly || results.some((result) => result.a["scroll.gapsOnly"] === 1 || result.b["scroll.gapsOnly"] === 1);
  state.gapsOnly = gapsOnly;
  const flags = [
    exploratory ? "EXPLORATORY (busy host)" : null,
    gapsOnly ? "GAPS ONLY (blank frames not measured)" : null,
  ].filter((flag): flag is string => flag !== null);
  const lines = [
    `# ${label}: ${arms.join(" vs ")}, ${results.length} pairs${flags.length > 0 ? `, ${flags.join(", ")}` : ""}`,
    "",
    "| Metric | A median | B median | B - A | 95% interval | Reading |",
    "| --- | ---: | ---: | ---: | --- | --- |",
  ];
  const counted = !exploratory && results.length >= COUNTED_PAIRS;
  const noiseCounted = same && !exploratory && results.length >= NOISE_PAIRS;
  const outcomes: { key: string; win: boolean; reaches: boolean; confirmed: boolean }[] = [];
  let allQuiet = noiseCounted;
  if (results.length > 0) {
    for (const metric of METRICS) {
      const a = results.map((result) => result.a[metric.key] ?? Number.NaN);
      const b = results.map((result) => result.b[metric.key] ?? Number.NaN);
      const differences = b.map((value, index) => value - (a[index] ?? 0));
      const [low, high] = interval(differences);
      const change = median(differences);
      const baseMedian = median(a);
      const headroom = baseMedian > metric.headroom;
      const winThreshold = Math.max(metric.winMs, baseMedian * metric.winShare);
      const win = headroom && high < 0 && -change >= winThreshold;
      outcomes.push({ key: metric.key, win, reaches: high >= metric.lossMs, confirmed: low >= metric.lossMs });
      let reading = win ? "win" : "no clear change";
      if (high >= metric.lossMs) reading = "regression not ruled out";
      if (!headroom) reading += ", no headroom";
      if (!counted)
        reading = exploratory ? "no reading (exploratory)" : `no reading (fewer than ${COUNTED_PAIRS} pairs)`;
      if (same) {
        if (exploratory) {
          reading = "no reading (exploratory)";
        } else if (!noiseCounted) {
          reading = `no reading (fewer than ${NOISE_PAIRS} pairs)`;
        } else {
          const halfWidth = Math.max(high - change, change - low);
          const quiet = halfWidth < winThreshold / 2;
          if (!quiet) allQuiet = false;
          reading = `${quiet ? "quiet enough" : "too noisy"} (limit ${(winThreshold / 2).toFixed(1)})`;
        }
      }
      lines.push(
        `| ${metric.key} | ${baseMedian.toFixed(1)} | ${median(b).toFixed(1)} | ${change.toFixed(1)} | ${low.toFixed(1)} to ${high.toFixed(1)} | ${reading} |`,
      );
    }
    for (const key of REPORTED) {
      const aValues = results.map((result) => result.a[key]).filter(isNumber);
      const bValues = results.map((result) => result.b[key]).filter(isNumber);
      if (aValues.length === 0 && bValues.length === 0) continue;
      const a = aValues.length > 0 ? median(aValues) : Number.NaN;
      const b = bValues.length > 0 ? median(bValues) : Number.NaN;
      lines.push(`| ${key} | ${a.toFixed(1)} | ${b.toFixed(1)} | ${(b - a).toFixed(1)} | | recorded |`);
    }
  }
  state.noisePassed = same ? (noiseCounted ? allQuiet : null) : null;
  if (same) {
    const noiseLine = !noiseCounted
      ? `none. A noise gate needs ${NOISE_PAIRS} pairs on a quiet host.`
      : allQuiet
        ? "PASS (quiet enough on all three metrics)"
        : "FAIL (too noisy; fix setup before A/B)";
    lines.push("", `Noise gate: ${noiseLine}`);
  } else if (arms[0] === "stock") {
    const verdict = (() => {
      if (!counted) return `none. A verdict needs ${COUNTED_PAIRS} pairs on a quiet host.`;
      if (gapsOnly) return "none. Gaps-only runs do not measure blank frames.";
      const middle = (side: "a" | "b", key: string) => median(results.map((result) => result[side][key] ?? Number.NaN));
      const won = outcomes.some((outcome) => outcome.win && outcome.key !== "open.usableMs");
      if (!won || outcomes.some((outcome) => outcome.confirmed)) return "STOP";
      const holds =
        outcomes.every((outcome) => !outcome.reaches) &&
        results.every((result) => result.b["parity.replyTextEqual"] === 1) &&
        middle("b", "scroll.blankFrames") <= middle("a", "scroll.blankFrames") &&
        middle("b", "chat.rendererMb") <= middle("a", "chat.rendererMb") + MEMORY_SLACK_MB;
      if (!holds) {
        return results.length >= FINAL_PAIRS
          ? "INCONCLUSIVE (treat as STOP)"
          : `INCONCLUSIVE. Extend once to ${FINAL_PAIRS} pairs.`;
      }
      if (!noiseGate?.passed) {
        return `BLOCKED. A GO needs a passed stock-vs-stock noise gate (--noise=<label>)${noiseGate ? `; ${noiseGate.label} did not pass` : ""}.`;
      }
      return `GO, if the parity scenario passes and the EventLatency cross-check agrees (noise gate passed: ${noiseGate.label})`;
    })();
    lines.push("", `Verdict: ${verdict}`);
  }
  const loadSummary = results
    .map(
      (result) =>
        `#${result.pair} A:${result.loadA.before.toFixed(1)}->${result.loadA.after.toFixed(1)} B:${result.loadB.before.toFixed(1)}->${result.loadB.after.toFixed(1)}`,
    )
    .join("; ");
  lines.push("", `1-minute load per pair: ${loadSummary || "none"}`);
  if (dropped.length > 0) {
    lines.push("", `Dropped / failed attempts (${dropped.length}):`);
    for (const item of dropped) {
      lines.push(
        `- pair ${item.pair} attempt ${item.attempt} (${item.arm}${item.crash ? ", CRASH" : ""}): ${item.reason}`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

function saveState(outBase: string, state: SessionState, noiseGate: { label: string; passed: boolean } | null): string {
  const markdown = summarize(state, noiseGate);
  mkdirSync(dirname(`${outBase}.json`), { recursive: true });
  writeFileSync(`${outBase}.json`, JSON.stringify(state, null, 2));
  writeFileSync(`${outBase}.md`, markdown);
  return markdown;
}

const parsed = readScriptArguments({ usage: USAGE, options: OPTIONS });
if (parsed) {
  const same = parsed.values.arms === "aa";
  const defaultPairs = same ? NOISE_PAIRS : COUNTED_PAIRS;
  const pairs = Number(parsed.values.pairs ?? String(defaultPairs));
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > FINAL_PAIRS) {
    throw new Error(`--pairs must be an integer from 1 to ${FINAL_PAIRS}.`);
  }
  const maxRetries = Number(parsed.values["max-retries"] ?? "3");
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) {
    throw new Error("--max-retries must be an integer from 0 to 10.");
  }
  const exploratory = parsed.values.exploratory ?? false;
  const resume = parsed.values.resume ?? false;
  const label = parsed.values.label ?? `blood-compare-${Date.now()}`;
  const heartbeat: [Arm, Arm] = ["blood", "pulse"];
  const chats: [Arm, Arm] = same ? ["stock", "stock"] : ["stock", "blood"];
  // Mission Control with Motion off against Motion on.
  const mission: [Arm, Arm] = ["still", "motion"];
  // Stock chat against Mission Control with its effects on, the comparison Mike asked for.
  const effects: [Arm, Arm] = ["stock", "motion"];
  const armPairs: Record<string, [Arm, Arm]> = { pulse: heartbeat, motion: mission, mission: effects };
  const arms = armPairs[parsed.values.arms ?? ""] ?? chats;
  const noiseGate = readNoiseGate(parsed.values.noise);
  const out = resolve(BENCH_DIR, `${label}-summary`);
  const state: SessionState = (resume ? loadResumedState(`${out}.json`, arms, exploratory) : null) ?? {
    label,
    arms,
    exploratory,
    gapsOnly: process.env.OPENBOT_BLOOD_GAPS_ONLY === "1",
    noisePassed: null,
    pairs: [],
    dropped: [],
  };
  if (state.pairs.length === 0) {
    for (const arm of new Set(arms)) {
      let warmed = false;
      for (let attempt = 1; attempt <= maxRetries + 1 && !warmed; attempt += 1) {
        try {
          runArm(arm, `${label}-warmup-${arm}-${attempt}`, !exploratory);
          warmed = true;
        } catch (error) {
          if (error instanceof PreconditionError && attempt <= maxRetries) {
            state.dropped.push({
              pair: 0,
              attempt,
              arm: error.arm,
              reason: error.message,
              crash: false,
              at: new Date().toISOString(),
            });
            saveState(out, state, noiseGate);
            continue;
          }
          state.dropped.push({
            pair: 0,
            attempt,
            arm,
            reason: error instanceof Error ? error.message : String(error),
            crash: error instanceof ArmFailureError,
            at: new Date().toISOString(),
          });
          saveState(out, state, noiseGate);
          throw error;
        }
      }
    }
  }
  for (let pairIndex = state.pairs.length; pairIndex < pairs; pairIndex += 1) {
    const pairNumber = pairIndex + 1;
    const order: [number, number] = pairIndex % 2 === 0 ? [0, 1] : [1, 0];
    let completed = false;
    for (let attempt = 1; attempt <= maxRetries + 1 && !completed; attempt += 1) {
      try {
        const values: Values[] = [{}, {}];
        const loads: { before: number; after: number }[] = [
          { before: 0, after: 0 },
          { before: 0, after: 0 },
        ];
        for (const side of order) {
          const arm = arms[side] ?? "stock";
          const run = runArm(arm, `${label}-${pairNumber}-${side}-a${attempt}`, !exploratory);
          values[side] = run.values;
          loads[side] = run.load;
        }
        state.pairs.push({
          pair: pairNumber,
          order,
          loadA: loads[0] ?? { before: 0, after: 0 },
          loadB: loads[1] ?? { before: 0, after: 0 },
          a: values[0] ?? {},
          b: values[1] ?? {},
        });
        saveState(out, state, noiseGate);
        completed = true;
      } catch (error) {
        const isPrecondition = error instanceof PreconditionError;
        const failedArm =
          error instanceof PreconditionError || error instanceof ArmFailureError
            ? error.arm
            : (arms[order[0]] ?? "stock");
        state.dropped.push({
          pair: pairNumber,
          attempt,
          arm: failedArm,
          reason: error instanceof Error ? error.message : String(error),
          crash: error instanceof ArmFailureError,
          at: new Date().toISOString(),
        });
        saveState(out, state, noiseGate);
        if (!isPrecondition || attempt > maxRetries) throw error;
      }
    }
  }
  const markdown = saveState(out, state, noiseGate);
  process.stdout.write(`${markdown}\n`);
}
