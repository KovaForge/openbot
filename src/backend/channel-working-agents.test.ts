// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeChannelSideThreadList, decodeChannelSummaries } from "@openbot/contracts/ipc";
import { CHANNEL_THREADS_ROUTES } from "@openbot/contracts/team-protocol/channel-threads-v1";
import { withChannelWorkingAgents } from "@openbot/contracts/team-protocol/channel-working-agents-v1";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { ChannelStore } from "./channel-store";
import { OpenBotDatabase } from "./openbot-database";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeStore(): Promise<ChannelStore> {
  const root = await mkdtemp(join(tmpdir(), "openbot-channel-working-agents-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  return new ChannelStore(database);
}

describe("ChannelStore workingAgentIds and wire projection", () => {
  it("reports running task ownerAgentIds on ChannelSummary and ChannelSideThread and clears on completion", async () => {
    const store = await makeStore();
    const channel = store.create("ch-dev", {
      name: "OpenBot Dev",
      title: "",
      instructions: "",
      members: [{ agentId: "agent-mikhail" }, { agentId: "agent-declan" }],
      leadAgentId: "agent-mikhail",
    });
    const thread = store.createThread("ch-dev-thread", channel, "Perf pass");

    store.update(channel, {
      tasks: [
        {
          id: "task-1",
          channelId: channel.id,
          parentTaskId: null,
          rootTaskId: "task-1",
          ownerAgentId: "agent-mikhail",
          requestMessageId: "msg-1",
          instruction: "Build pill",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["msg-1"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
    });
    store.update(thread, {
      tasks: [
        {
          id: "task-2",
          channelId: thread.id,
          parentTaskId: null,
          rootTaskId: "task-2",
          ownerAgentId: "agent-declan",
          requestMessageId: "msg-2",
          instruction: "Review perf",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["msg-2"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
    });

    const listed = decodeChannelSummaries(store.list("member-1"));
    expect(listed[0]?.workingAgentIds).toEqual(["agent-mikhail"]);

    const listedThreads = decodeChannelSideThreadList({ threads: store.sideThreads("member-1") });
    expect(listedThreads[0]?.workingAgentIds).toEqual(["agent-declan"]);

    const hiddenFiltered = store.list("member-1", false, new Set(["agent-mikhail"]));
    expect(hiddenFiltered[0]?.workingAgentIds).toBeUndefined();

    const projectedList = withChannelWorkingAgents(CHANNEL_ROUTES.list, [{ id: channel.id }], listed);
    expect(projectedList).toEqual([{ id: channel.id, workingAgentIds: ["agent-mikhail"] }]);

    const projectedThreads = withChannelWorkingAgents(
      CHANNEL_THREADS_ROUTES.list,
      { threads: [{ id: thread.id }] },
      { threads: listedThreads },
    );
    expect(projectedThreads).toEqual({ threads: [{ id: thread.id, workingAgentIds: ["agent-declan"] }] });

    store.update(channel, {
      tasks: [
        {
          id: "task-1",
          channelId: channel.id,
          parentTaskId: null,
          rootTaskId: "task-1",
          ownerAgentId: "agent-mikhail",
          requestMessageId: "msg-1",
          instruction: "Build pill",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["msg-1"],
          dependencies: [],
          resources: [],
          state: "completed",
          revision: 2,
          assignmentCount: 0,
          error: null,
        },
      ],
    });

    const afterDone = decodeChannelSummaries(store.list("member-1"));
    expect(afterDone[0]?.workingAgentIds).toBeUndefined();
    expect(afterDone[0]?.activeTasks).toBe(0);
  });
});
