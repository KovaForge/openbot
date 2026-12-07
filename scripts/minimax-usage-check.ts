import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { normalizeAccountUsage } from "../src/backend/agent/account-usage";
import {
  isPlanLimitDiagnostic,
  isSpentBalanceDiagnostic,
  isUsageLimitDiagnostic,
} from "../src/backend/agent/provider-diagnostics";
import { isMiniMaxPiModel, miniMaxRateLimits, readMiniMaxUsage } from "../src/backend/minimax-usage";

const ERROR =
  '429 {"type":"error","error":{"type":"rate_limit_error","message":"Token Plan usage limit reached: Upgrade your Token Plan or purchase Credits for more usage. (2056)"},"request_id":"076523959a032b65ca84139910047380"}';

assert.ok(isUsageLimitDiagnostic(ERROR), "The MiniMax error is not a usage limit.");
assert.ok(isPlanLimitDiagnostic(ERROR), "The MiniMax error is not a plan limit, so OpenBot would not wait for it.");
assert.ok(!isSpentBalanceDiagnostic(ERROR), "The MiniMax error still reads as a spent balance.");
assert.ok(!isPlanLimitDiagnostic("Your credit balance is too low."), "A real spent balance became a plan limit.");
assert.ok(isMiniMaxPiModel("minimax/MiniMax-M4"));
assert.ok(!isMiniMaxPiModel("opencode/minimax-m3.1-flash-free"));

const end = Date.now() + 8 * 60_000;
const sample = {
  model_remains: [
    {
      model_name: "general",
      start_time: end - 4 * 3_600_000,
      end_time: end,
      current_interval_remaining_percent: 0,
      weekly_start_time: end - 7 * 86_400_000,
      weekly_end_time: end + 7 * 86_400_000,
      current_weekly_remaining_percent: 78,
    },
    { model_name: "video", end_time: end, current_interval_remaining_percent: 100 },
  ],
  base_resp: { status_code: 0, status_msg: "success" },
};
const usage = normalizeAccountUsage(miniMaxRateLimits(sample));
const limit = usage.limits[0];
assert.ok(limit?.primary, "No interval window was read.");
assert.equal(limit.primary.usedPercent, 100);
assert.equal(limit.primary.resetsAt, Math.floor(end / 1_000), "The interval reset time is wrong.");
assert.equal(limit.primary.windowDurationMins, 240);
assert.equal(limit.secondary?.usedPercent, 22);
assert.deepEqual(normalizeAccountUsage(miniMaxRateLimits({ nothing: true })).limits, []);
assert.deepEqual(
  normalizeAccountUsage(miniMaxRateLimits({ ...sample, base_resp: { status_code: 1004, status_msg: "auth" } })).limits,
  [],
  "A MiniMax error answer gave a reset time.",
);

const keyHome = await mkdtemp(join(tmpdir(), "minimax-key-"));
try {
  writeFileSync(join(keyHome, "auth.json"), JSON.stringify({ minimax: { type: "api_key", key: "bad\nkey" } }));
  const refused = await Effect.runPromise(readMiniMaxUsage({ PI_CODING_AGENT_DIR: keyHome }));
  assert.equal(refused.rateLimits, null, "A key that is not a valid header value was sent.");
} finally {
  await rm(keyHome, { recursive: true, force: true });
}

interface LiveReading {
  intervalUsedPercent: number;
  intervalResetsAt: string | null;
  weeklyUsedPercent: number | null;
  weeklyResetsAt: string | null;
}
const report: { offline: "passed"; live?: LiveReading } = { offline: "passed" };
if (process.argv.includes("--live")) {
  const live = normalizeAccountUsage(await Effect.runPromise(readMiniMaxUsage(process.env)));
  const reading = live.limits[0];
  assert.ok(reading?.primary, "The live MiniMax quota returned no interval window.");
  const at = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1_000).toISOString() : null);
  report.live = {
    intervalUsedPercent: reading.primary.usedPercent,
    intervalResetsAt: at(reading.primary.resetsAt),
    weeklyUsedPercent: reading.secondary?.usedPercent ?? null,
    weeklyResetsAt: at(reading.secondary?.resetsAt),
  };
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
