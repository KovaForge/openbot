import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BALLAST_VERSION } from "./ballast";
import { BALLAST_LOG_FILE_NAME, BALLAST_LOG_MAX_BYTES, type BallastLogEvent, BallastLogFile } from "./ballast-log";

function parseNdjson(text: string) {
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const parsed = JSON.parse(line);
      if (!isDynamicRecord(parsed)) throw new Error("Expected JSON object line.");
      return parsed;
    });
}

describe("BallastLogFile", () => {
  let directory = "";

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("creates ballast.ndjson, writes all event kinds with redaction, and flushes on close", async () => {
    directory = await mkdtemp(join(tmpdir(), "openbot-ballast-log-"));
    expect(BALLAST_LOG_MAX_BYTES).toBe(5 * 1024 * 1024);

    const log = new BallastLogFile({ directory });
    expect(log.path).toBe(join(directory, BALLAST_LOG_FILE_NAME));

    const events: BallastLogEvent[] = [
      { kind: "mode", from: "off", to: "auto" },
      {
        kind: "observe",
        at: "2026-01-01T00:00:00.000Z",
        poolId: "claude:default",
        family: "anthropic",
        short: {
          percentLeft: 82,
          resetsAt: 1_767_231_600_000,
          perHour: 2.5,
          perTurn: 0.5,
          safePace: 16.4,
          runwayHours: 32.8,
        },
        weekly: {
          percentLeft: 70,
          resetsAt: 1_767_836_400_000,
          perHour: 0.3,
          perTurn: 0.5,
          safePace: 0.73,
          runwayHours: 233.3,
        },
        score: 79.4,
        regime: "balanced",
        targetShare: 52.5,
      },
      {
        kind: "decision",
        agentId: "agent-1",
        fromPool: "claude:default",
        toPool: "codex:default",
        fromModel: { provider: "claude", model: "claude-sonnet-5-6", effort: "medium" },
        toModel: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" },
        reason: "score",
        action: "apply",
        fromScore: 30,
        toScore: 85,
        fromRegime: "balanced",
        toRegime: "surge",
      },
      {
        kind: "availability",
        mode: "auto",
        expirySurge: true,
        manualSurge: false,
        holds: { "agent-2": 1_767_231_600 },
      },
      {
        kind: "error",
        message: "failed for alice@example.com token=sk-live-abcdefgh1234",
      },
    ];

    for (const event of events) log.record(event);
    await Effect.runPromise(log.flush());

    const raw = await readFile(log.path, "utf8");
    expect(raw).not.toContain("alice@example.com");
    expect(raw).not.toContain("sk-live-abcdefgh1234");
    const lines = parseNdjson(raw);
    expect(lines).toHaveLength(5);
    expect(lines.map((line) => line.kind)).toEqual(["mode", "observe", "decision", "availability", "error"]);
    for (const line of lines) {
      expect(typeof line.at).toBe("string");
      expect(line.version).toBe(BALLAST_VERSION);
    }
    expect(lines[0]).toMatchObject({ kind: "mode", from: "off", to: "auto" });
    expect(lines[1]).toMatchObject({
      kind: "observe",
      at: "2026-01-01T00:00:00.000Z",
      poolId: "claude:default",
      family: "anthropic",
      score: 79.4,
    });
    expect(lines[2]).toMatchObject({
      kind: "decision",
      agentId: "agent-1",
      fromPool: "claude:default",
      toPool: "codex:default",
      reason: "score",
      action: "apply",
    });
    expect(lines[3]).toMatchObject({
      kind: "availability",
      mode: "auto",
      expirySurge: true,
      manualSurge: false,
      holds: { "agent-2": 1_767_231_600 },
    });

    log.record({ kind: "mode", from: "auto", to: "off" });
    await Effect.runPromise(log.close());
    log.record({ kind: "mode", from: "off", to: "shadow" });
    await Effect.runPromise(log.flush());

    const afterClose = parseNdjson(await readFile(log.path, "utf8"));
    expect(afterClose).toHaveLength(6);
    expect(afterClose[5]).toMatchObject({ kind: "mode", from: "auto", to: "off", version: BALLAST_VERSION });
  });

  it("rotates ballast.ndjson to ballast.ndjson.1 once maxBytes is reached", async () => {
    directory = await mkdtemp(join(tmpdir(), "openbot-ballast-rotate-"));
    const log = new BallastLogFile({ directory, maxBytes: 180 });

    log.record({ kind: "mode", from: "off", to: "shadow" });
    log.record({ kind: "mode", from: "shadow", to: "auto" });
    log.record({ kind: "mode", from: "auto", to: "off" });
    await Effect.runPromise(log.flush());

    log.record({ kind: "mode", from: "off", to: "auto" });
    await Effect.runPromise(log.flush());

    const rotated = parseNdjson(await readFile(`${log.path}.1`, "utf8"));
    const current = parseNdjson(await readFile(log.path, "utf8"));
    expect(rotated).toHaveLength(3);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ kind: "mode", from: "off", to: "auto" });
    await Effect.runPromise(log.close());
  });

  it("flushes asynchronously on timer and bounds pending buffer size", async () => {
    directory = await mkdtemp(join(tmpdir(), "openbot-ballast-buffer-"));
    const timerLog = new BallastLogFile({ directory, flushDelayMs: 20 });
    timerLog.record({ kind: "mode", from: "off", to: "auto" });
    const timed = await vi.waitFor(async () => parseNdjson(await readFile(timerLog.path, "utf8")));
    expect(timed).toHaveLength(1);
    await Effect.runPromise(timerLog.close());

    const boundedDir = join(directory, "bounded");
    const boundedLog = new BallastLogFile({
      directory: boundedDir,
      flushDelayMs: 60_000,
      maxPendingLines: 10,
      maxBufferedLines: 2,
    });
    boundedLog.record({ kind: "mode", from: "off", to: "shadow" });
    boundedLog.record({ kind: "mode", from: "shadow", to: "auto" });
    boundedLog.record({ kind: "mode", from: "auto", to: "off" });
    boundedLog.record({ kind: "mode", from: "off", to: "auto" });
    await Effect.runPromise(boundedLog.close());
    const lines = parseNdjson(await readFile(boundedLog.path, "utf8"));
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => line.to)).toEqual(["shadow", "auto"]);
  });

  it("does not throw when writing to disk fails", async () => {
    directory = await mkdtemp(join(tmpdir(), "openbot-ballast-fail-"));
    const blocker = join(directory, "not-a-directory");
    await writeFile(blocker, "locked", "utf8");
    const log = new BallastLogFile({ directory: blocker });

    expect(() => log.record({ kind: "error", message: "boom" })).not.toThrow();
    await expect(Effect.runPromise(log.flush())).resolves.toBeUndefined();
    await expect(Effect.runPromise(log.close())).resolves.toBeUndefined();
  });
});
