import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { piAgentDirectory } from "./process-confinement";
import type { AccountRateLimitsReadResult, AccountRateLimitWindowResult } from "./protocol";

const MINIMAX_REMAINS_URL = "https://api.minimax.io/v1/token_plan/remains";
const MINIMAX_USAGE_TIMEOUT_MS = 10_000;
const MINIMAX_RESPONSE_BYTES = 256 * 1024;
const MINIMAX_TEXT_POOL = "general";
const HEADER_SAFE_KEY = /^[\x21-\x7e]+$/u;

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

export class MiniMaxUsageFailed extends Schema.TaggedError<MiniMaxUsageFailed>()("MiniMaxUsageFailed", {
  cause: Schema.Defect(),
}) {}

const failed = (message: string) => new MiniMaxUsageFailed({ cause: new Error(message) });

export function isMiniMaxPiModel(model: string | null | undefined): boolean {
  return Boolean(model?.toLowerCase().startsWith("minimax/"));
}

const PiAuth = Schema.Struct({ minimax: Schema.Struct({ key: Schema.String }) });

function usableKey(value: string | null | undefined): Option.Option<string> {
  const key = value?.trim() ?? "";
  return HEADER_SAFE_KEY.test(key) ? Option.some(key) : Option.none();
}

const readKey = (env: NodeJS.ProcessEnv) =>
  Effect.tryPromise({
    try: () => readFile(join(piAgentDirectory(env), "auth.json"), "utf8"),
    catch: () => failed("Pi's MiniMax key could not be read."),
  }).pipe(
    Effect.option,
    Effect.map((text) =>
      Option.flatMap(text, (value) =>
        Option.flatMap(Schema.decodeUnknownOption(Schema.fromJsonString(PiAuth))(value), (auth) =>
          usableKey(auth.minimax.key),
        ),
      ),
    ),
    Effect.map((key) => (Option.isSome(key) ? key : usableKey(env.MINIMAX_API_KEY))),
  );

const ModelRemains = Schema.Struct({
  model_name: Schema.String,
  start_time: Schema.optional(Schema.Finite),
  end_time: Schema.optional(Schema.Finite),
  current_interval_remaining_percent: Schema.optional(Schema.Finite),
  weekly_start_time: Schema.optional(Schema.Finite),
  weekly_end_time: Schema.optional(Schema.Finite),
  current_weekly_remaining_percent: Schema.optional(Schema.Finite),
});
const Remains = Schema.Struct({
  model_remains: Schema.Array(Schema.Unknown),
  base_resp: Schema.optional(Schema.Struct({ status_code: Schema.optional(Schema.Finite) })),
});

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
  const status = remains.value.base_resp?.status_code;
  if (status !== undefined && status !== 0) return NO_USAGE;
  const pool = remains.value.model_remains
    .flatMap((item) => {
      const decoded = Schema.decodeUnknownOption(ModelRemains)(item);
      return Option.isSome(decoded) ? [decoded.value] : [];
    })
    .find((item) => item.model_name === MINIMAX_TEXT_POOL);
  if (!pool) return NO_USAGE;
  const primary = window(pool.current_interval_remaining_percent, pool.start_time, pool.end_time);
  const secondary = window(pool.current_weekly_remaining_percent, pool.weekly_start_time, pool.weekly_end_time);
  if (!primary && !secondary) return NO_USAGE;
  return { rateLimits: { limitId: "pi", primary, secondary }, rateLimitsByLimitId: null };
}

async function boundedRateLimits(response: Response): Promise<AccountRateLimitsReadResult> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MINIMAX_RESPONSE_BYTES) throw failed("MiniMax usage answer is too large.");
  const reader = response.body?.getReader();
  if (!reader) throw failed("MiniMax usage answer is empty.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MINIMAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw failed("MiniMax usage answer is too large.");
    }
    chunks.push(value);
  }
  return miniMaxRateLimits(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export const readMiniMaxUsage = Effect.fn("MiniMax.readUsage")(function* (env: NodeJS.ProcessEnv) {
  const key = yield* readKey(env);
  if (Option.isNone(key)) return NO_USAGE;
  return yield* Effect.acquireUseRelease(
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
          catch: () => failed("MiniMax usage request failed."),
        });
        if (response.status === 401 || response.status === 403 || response.status === 404) return NO_USAGE;
        if (!response.ok) return yield* failed(`MiniMax usage returned HTTP ${response.status}.`);
        return yield* Effect.tryPromise({
          try: () => boundedRateLimits(response),
          catch: () => failed("MiniMax usage answer could not be read."),
        });
      }),
    (controller) => Effect.sync(() => controller.abort()),
  );
});
