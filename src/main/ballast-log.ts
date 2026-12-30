import { join } from "node:path";
import type { BallastDecision, BallastFamily, BallastMode, BallastPool, BallastWindow } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { toLogValue } from "@openbot/logging";
import { Effect, Exit, Scope, Semaphore } from "effect";
import { BALLAST_VERSION } from "./ballast";
import { appendRotatingLines } from "./trace-file";

export const BALLAST_LOG_FILE_NAME = "ballast.ndjson";
export const BALLAST_LOG_MAX_BYTES = 5 * 1024 * 1024;
const FLUSH_DELAY_MS = 1_000;
const MAX_PENDING_LINES = 256;
const MAX_BUFFERED_LINES = 4_096;

export interface BallastLogModel {
  provider: string;
  model: string;
  effort: string | null;
}

export type BallastLogEvent =
  | {
      kind: "mode";
      from: BallastMode;
      to: BallastMode;
    }
  | {
      kind: "observe";
      at: string;
      poolId: string;
      family: BallastFamily;
      short: BallastWindow | null;
      weekly: BallastWindow | null;
      score: number;
      regime: BallastPool["regime"];
      targetShare: number;
    }
  | {
      kind: "decision";
      agentId: string;
      fromPool: string | null;
      toPool: string | null;
      fromModel: BallastLogModel | null;
      toModel: BallastLogModel | null;
      reason: BallastDecision["reason"];
      action: BallastDecision["action"];
      fromScore: number | null;
      toScore: number | null;
      fromRegime: BallastPool["regime"] | null;
      toRegime: BallastPool["regime"] | null;
    }
  | {
      kind: "availability";
      mode: BallastMode;
      expirySurge: boolean;
      manualSurge: boolean;
      holds: Record<string, number | null>;
    }
  | {
      kind: "error";
      message: string;
    };

export interface BallastLogSink {
  record(event: BallastLogEvent): void;
}

export interface BallastLogFileOptions {
  directory: string;
  maxBytes?: number;
  flushDelayMs?: number;
  maxPendingLines?: number;
  maxBufferedLines?: number;
}

export class BallastLogFile implements BallastLogSink {
  readonly #directory: string;
  readonly #path: string;
  readonly #maxBytes: number;
  readonly #flushDelayMs: number;
  readonly #maxPendingLines: number;
  readonly #maxBufferedLines: number;
  #pending: string[] = [];
  #timer: NodeJS.Timeout | null = null;
  #writes = Semaphore.makeUnsafe(1);
  #writingLines = 0;
  #closed = false;
  readonly #scope = Scope.makeUnsafe();

  constructor(options: BallastLogFileOptions) {
    this.#directory = options.directory;
    this.#path = join(options.directory, BALLAST_LOG_FILE_NAME);
    this.#maxBytes = options.maxBytes ?? BALLAST_LOG_MAX_BYTES;
    this.#flushDelayMs = options.flushDelayMs ?? FLUSH_DELAY_MS;
    this.#maxPendingLines = options.maxPendingLines ?? MAX_PENDING_LINES;
    this.#maxBufferedLines = options.maxBufferedLines ?? MAX_BUFFERED_LINES;
  }

  get path(): string {
    return this.#path;
  }

  record(event: BallastLogEvent): void {
    if (this.#closed) return;
    if (this.#pending.length + this.#writingLines >= this.#maxBufferedLines) return;
    const line = toLogValue(event.kind === "observe" ? event : { at: new Date().toISOString(), ...event });
    const fields = isDynamicRecord(line) ? line : { message: line };
    this.#pending.push(JSON.stringify({ ...fields, version: BALLAST_VERSION }));
    if (this.#pending.length >= this.#maxPendingLines) {
      this.#flushLater();
      return;
    }
    if (this.#timer) return;
    this.#timer = setTimeout(() => this.#flushLater(), this.#flushDelayMs);
    this.#timer.unref();
  }

  readonly flush = Effect.fn("BallastLogFile.flush")(function* (this: BallastLogFile) {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const lines = this.#pending;
    this.#pending = [];
    this.#writingLines += lines.length;
    const file = { directory: this.#directory, path: this.#path, maxBytes: this.#maxBytes };
    yield* this.#writes
      .withPermit(lines.length ? appendRotatingLines(file, lines).pipe(Effect.ignore) : Effect.void)
      .pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#writingLines -= lines.length;
          }),
        ),
      );
  }, Effect.uninterruptible);

  readonly close = Effect.fn("BallastLogFile.close")(function* (this: BallastLogFile) {
    this.#closed = true;
    yield* this.flush();
    yield* Scope.close(this.#scope, Exit.void);
  });

  #flushLater(): void {
    Effect.runFork(Effect.forkIn(this.flush(), this.#scope, { startImmediately: true }));
  }
}
