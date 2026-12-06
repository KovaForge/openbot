// KovaForge fork: reads the MiniMax Token Plan quota of a Pi agent, so a spent plan waits for its reset
// instead of failing the task. MiniMax names no reset time in its "Token Plan usage limit reached" error;
// its quota endpoint does.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { piAgentDirectory } from "./process-confinement";
import type { AccountRateLimitsReadResult, AccountRateLimitWindowResult } from "./protocol";

const MINIMAX_REMAINS_URL = "https://api.minimax.io/v1/token_plan/remains";
const MINIMAX_USAGE_TIMEOUT_MS = 10_000;
/** The text model pool of the Token Plan. The other pools are for video and speech. */
const TEXT_POOL = "general";

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

export class MiniMaxUsageFailed extends Schema.TaggedError<MiniMaxUsageFailed>()("MiniMaxUsageFailed", {
  cause: Schema.Defect(),
}) {}

/** Pi names MiniMax models `minimax/<model>`. The China endpoint (`minimax-cn`) is not covered. */
export function isMiniMaxPiModel(model: string | null | undefined): boolean {
  return Boolean(model?.toLowerCase().startsWith("minimax/"));
}

const PiAuth = Schema.Struct({ minimax: Schema.Struct({ key: Schema.NonEmptyString }) });

const readKey = (env: NodeJS.ProcessEnv) =>
  Effect.tryPromise({
    try: () => readFile(join(piAgentDirectory(env), "auth.json"), "utf8"),
    catch: (cause) => new MiniMaxUsageFailed({ cause }),
  }).pipe(
    Effect.option,
    Effect.map((text) =>
      Option.flatMap(text, (value) =>
        Option.map(Schema.decodeUnknownOption(Schema.fromJsonString(PiAuth))(value), (auth) => auth.minimax.key),
      ),
    ),
    Effect.map((key) => (Option.isSome(key) ? key : Option.fromNullishOr(env.MINIMAX_API_KEY?.trim() || null))),
  );

const Millis = Schema.Finite;
const ModelRemains = Schema.Struct({
  model_name: Schema.String,
  start_time: Schema.optional(Millis),
  end_time: Schema.optional(Millis),
  current_interval_remaining_percent: Schema.optional(Schema.Finite),
  weekly_start_time: Schema.optional(Millis),
  weekly_end_time: Schema.optional(Millis),
  current_weekly_remaining_percent: Schema.optional(Schema.Finite),
});
const Remains = Schema.Struct({ model_remains: Schema.Array(Schema.Unknown) });

function window(
  remaining: number | undefined,
  start: number | undefined,
  end: number | undefined,
): AccountRateLimitWindowResult | null {
  if (remaining === undefined || end === undefined) return null;
  return {
    usedPercent: Math.max(0, Math.min(100, 100 - remaining)),
    windowDurationMins: start !== undefined && end > start ? Math.round((end - start) / 60_000) : null,
    resetsAt: Math.floor(end / 1_000),
  };
}

export function miniMaxRateLimits(value: unknown): AccountRateLimitsReadResult {
  const remains = Schema.decodeUnknownOption(Remains)(value);
  if (Option.isNone(remains)) return NO_USAGE;
  const pool = remains.value.model_remains
    .flatMap((item) => {
      const decoded = Schema.decodeUnknownOption(ModelRemains)(item);
      return Option.isSome(decoded) ? [decoded.value] : [];
    })
    .find((item) => item.model_name === TEXT_POOL);
  if (!pool) return NO_USAGE;
  const primary = window(pool.current_interval_remaining_percent, pool.start_time, pool.end_time);
  const secondary = window(pool.current_weekly_remaining_percent, pool.weekly_start_time, pool.weekly_end_time);
  if (!primary && !secondary) return NO_USAGE;
  return { rateLimits: { limitId: "pi", primary, secondary }, rateLimitsByLimitId: null };
}

export const readMiniMaxUsage = Effect.fn("MiniMax.readUsage")(function* (env: NodeJS.ProcessEnv) {
  const key = yield* readKey(env);
  if (Option.isNone(key)) return NO_USAGE;
  const body = yield* Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.gen(function* () {
        const response = yield* Effect.tryPromise({
          try: () =>
            fetch(MINIMAX_REMAINS_URL, {
              headers: { Authorization: `Bearer ${key.value}`, Accept: "application/json" },
              redirect: "error",
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(MINIMAX_USAGE_TIMEOUT_MS)]),
            }),
          catch: (cause) => new MiniMaxUsageFailed({ cause }),
        });
        if (response.status === 401 || response.status === 403 || response.status === 404) return null;
        if (!response.ok)
          return yield* new MiniMaxUsageFailed({
            cause: new Error(`MiniMax usage returned HTTP ${response.status}.`),
          });
        return yield* Effect.tryPromise({
          try: (): Promise<unknown> => response.json(),
          catch: (cause) => new MiniMaxUsageFailed({ cause }),
        });
      }),
    (controller) => Effect.sync(() => controller.abort()),
  );
  return body === null ? NO_USAGE : miniMaxRateLimits(body);
});
