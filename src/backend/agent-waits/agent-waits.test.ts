import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../effect-boundary";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import { AgentWaitStore } from "./agent-wait-store";
import { AgentWaits } from "./agent-waits";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("AgentWaits.originWaitsForDelivery", () => {
  it("retains the request delivery id after close_wait runs in the same woken turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openbot-agent-waits-test-"));
    tempDirs.push(dir);
    const database = new OpenBotDatabase(dir);
    try {
      await runCauseEffect(database.initialize());
      const store = new AgentWaitStore({ database });
      const mailbox = new MailboxStore(dir, dir, database);
      const waits = new AgentWaits({
        store,
        mailbox,
        hooks: {
          emit: () => undefined,
          ownsRoutine: () => false,
          hasRoutine: () => true,
          requireKnownAgent: () => undefined,
          isSideThread: () => false,
          wokenWaitClosed: () => null,
        },
      });
      const opened = store.open({
        agentId: "agent-lion",
        requestMessageId: "d-req-1",
        requestText: "Build my game",
        note: "Waiting for build",
        routineId: null,
      });
      waits.markWoken("agent-lion", [opened.id], "d-wake-1");
      expect(waits.originWaitsForDelivery("d-wake-1")).toEqual([{ id: opened.id, requestMessageId: "d-req-1" }]);

      const closed = waits.handleTool(
        {
          namespace: "openbot",
          tool: "close_wait",
          threadId: "thread-1",
          turnId: "turn-wake",
          callId: "call-1",
          arguments: { waitId: opened.id },
        },
        { agentId: "agent-lion", inExecutionThread: false },
      );
      expect(closed?.success).toBe(true);
      expect(waits.wokenBy("d-wake-1")).toEqual([]);
      expect(waits.originWaitsForDelivery("d-wake-1")).toEqual([{ id: opened.id, requestMessageId: "d-req-1" }]);
    } finally {
      database.close();
    }
  });
});
