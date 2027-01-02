import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect } from "effect";
import type { StallStackEpisodeSettings } from "./main-stall-stack-episodes";

const BEAT_INTERVAL_MS = 250;
const STACKS_FILE = "main-stall-stacks.ndjson";
const GIB = 1024 ** 3;

const logger = createOpenBotLogger("main-stall-stack");

export interface MainStallStackThresholds extends StallStackEpisodeSettings {
  maxBytes: number;
}

const MAIN_STALL_STACK_DEFAULTS: MainStallStackThresholds = {
  stallMs: 1_000,
  stalledRssBytes: 0,
  runawayRssBytes: 3 * GIB,
  stallSamples: 2,
  stallSampleGapMs: 250,
  memorySamples: 5,
  memorySampleGapMs: 1_000,
  // A day with many freezes must still be recorded. The file rotates at maxBytes.
  stallEpisodeGapMs: 30_000,
  memoryEpisodeGapMs: 10 * 60_000,
  maxEpisodes: 200,
  maxBytes: 256 * 1024,
};

export interface MainStallStackOptions {
  workerPath: string;
  logsDirectory: string;
  appRoot: string;
  thresholds?: Partial<MainStallStackThresholds>;
}

export function mainStallStacksPath(logsDirectory: string): string {
  return join(logsDirectory, STACKS_FILE);
}

export class MainStallStackCapture {
  readonly #worker: Worker;
  readonly #beat: ReturnType<typeof setInterval>;

  private constructor(worker: Worker, beat: ReturnType<typeof setInterval>) {
    this.#worker = worker;
    this.#beat = beat;
  }

  static start(options: MainStallStackOptions): MainStallStackCapture {
    const beat = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const worker = new Worker(options.workerPath, {
      workerData: {
        ...MAIN_STALL_STACK_DEFAULTS,
        ...options.thresholds,
        beat,
        path: mainStallStacksPath(options.logsDirectory),
        appRoot: options.appRoot,
      },
    });
    worker.unref();
    worker.once("error", (cause) => logger.warn("The main stall stack worker stopped:", toLogValue(cause)));
    const timer = setInterval(() => Atomics.add(beat, 0, 1), BEAT_INTERVAL_MS);
    timer.unref();
    return new MainStallStackCapture(worker, timer);
  }

  close(): Effect.Effect<void> {
    return Effect.sync(() => clearInterval(this.#beat)).pipe(
      Effect.andThen(Effect.tryPromise(() => this.#worker.terminate())),
      Effect.ignore,
    );
  }
}
