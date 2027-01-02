// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary, ChannelTask } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { ChannelHistory } from "./channel-history";
import { ChannelImages } from "./channel-images";
import { ChannelRequestReturns } from "./channel-request-returns";
import { ChannelService } from "./channel-service";
import type { ChannelAssignment } from "./channel-store";
import { runCauseEffect } from "./effect-boundary";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];
const services: ChannelService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await Effect.runPromise(service.stop());
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function makeAgent(id: string): AgentSummary {
  return {
    id,
    name: id,
    title: id,
    description: "",
    notifications: false,
    provider: "claude",
    model: "claude-sonnet-4-6",
    reasoningEffort: "medium",
    threadId: `thread-${id}`,
    workspacePath: "/tmp",
    preview: "",
    updatedAt: "2026-12-01T00:00:00.000Z",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

function task(id: string, change: Partial<ChannelTask> = {}): ChannelTask {
  return {
    id,
    channelId: "ch",
    parentTaskId: null,
    rootTaskId: id,
    ownerAgentId: "lead",
    requestMessageId: "request",
    instruction: id,
    attachmentDraftIds: [],
    expectedResult: "Done",
    sourceMessageIds: ["request"],
    dependencies: [],
    resources: [],
    state: "completed",
    revision: 1,
    assignmentCount: 0,
    error: null,
    ...change,
  };
}

async function createChannel() {
  const root = await mkdtemp(join(tmpdir(), "openbot-task-reads-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  const mailbox = new MailboxStore(root, root, database);
  const channels = new ChannelService(database, mailbox, new ChannelImages(root), {
    agents: () => [makeAgent("lead"), makeAgent("other")],
    generate: () => Effect.succeed(JSON.stringify({ agentIds: ["lead"] })),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => true,
    usageLimited: () => false,
    changed: () => {},
    error: () => {},
  });
  services.push(channels);
  await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: crypto.randomUUID(),
        channelId: "ch",
        draft: {
          name: "reads",
          title: "Reads",
          instructions: "",
          leadAgentId: "lead",
          members: [
            { agentId: "lead", role: "" },
            { agentId: "other", role: "" },
          ],
        },
      },
      { id: "user-1", name: "Alice" },
    ),
  );
  const write = (tasks: ChannelTask[], assignments: ChannelAssignment[] = []) =>
    channels.store.update(channels.store.get("ch"), { tasks, assignments });
  return { channels, mailbox, write };
}

describe("channel task reads", () => {
  it("reads whole task trees, requests and dependencies in stored order, and nothing else", async () => {
    const { channels, write } = await createChannel();
    write([
      task("elsewhere", { requestMessageId: "far" }),
      task("needed-root", { requestMessageId: "dependency" }),
      task("root", { requestMessageId: "one" }),
      task("child", {
        parentTaskId: "root",
        rootTaskId: "root",
        requestMessageId: "one",
        dependencies: ["needed-child"],
        state: "waiting",
      }),
      task("needed-child", { parentTaskId: "needed-root", rootTaskId: "needed-root", requestMessageId: "dependency" }),
      task("sibling", { requestMessageId: "one" }),
    ]);
    const ids = (found: ChannelTask[]) => found.map((item) => item.id);

    expect(ids(channels.store.relatedTasks("ch", { taskIds: ["child"] }))).toEqual([
      "needed-root",
      "root",
      "child",
      "needed-child",
    ]);
    expect(ids(channels.store.relatedTasks("ch", { states: ["waiting"], requestMessageIds: ["one"] }))).toEqual([
      "needed-root",
      "root",
      "child",
      "needed-child",
      "sibling",
    ]);
    expect(channels.store.relatedTasks("ch", {})).toEqual([]);
    expect(channels.store.relatedTasks("another", { taskIds: ["child"] })).toEqual([]);
  });

  it("refuses a handoff to a member that answers the same request in its own task", async () => {
    const { channels, write } = await createChannel();
    channels.store.update(channels.store.get("ch"), {
      messages: [
        {
          id: "request",
          channelId: "ch",
          sequence: 1,
          author: { kind: "member", id: "user-1", name: "Alice" },
          taskId: "mine",
          superseded: false,
          message: {
            id: "request",
            author: "user",
            text: "Check the report",
            createdAt: "2026-12-13T10:00:00.000Z",
            status: "completed",
          },
        },
      ],
    });
    write(
      [task("mine", { state: "running" }), task("theirs", { ownerAgentId: "other", state: "queued" })],
      [
        {
          id: "assignment",
          channelId: "ch",
          taskId: "mine",
          agentId: "lead",
          taskRevision: 1,
          requestMessageId: "request",
          resources: [],
          deliveryId: "delivery",
          turnId: "turn",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    );

    const result = await runCauseEffect(
      channels.tool("ch", "lead", "turn", "call", "channel_assign", {
        recipientAgentId: "other",
        task: "Check the report",
        expectedResult: "A finding",
        sourceMessageIds: ["request"],
      }),
    );

    expect(result).toMatchObject({ accepted: false, reason: expect.stringContaining("already answers this request") });
  });

  it("tells a member that it answered the root request when its subtask was continued by a later message", async () => {
    const { channels, write } = await createChannel();
    const subtask = task("part", {
      parentTaskId: "root",
      rootTaskId: "root",
      requestMessageId: "later",
      sourceMessageIds: ["later"],
      state: "queued",
    });
    write([
      task("root", { ownerAgentId: "other", requestMessageId: "first", sourceMessageIds: ["first"], state: "waiting" }),
      task("answered", { requestMessageId: "first", sourceMessageIds: ["first"] }),
      subtask,
    ]);
    const history = new ChannelHistory(channels.store, () => Effect.succeed(""), channels.memories);

    const packet = await Effect.runPromise(history.prepare(subtask, makeAgent("lead"), null, []));

    expect(packet.text).toContain("You already answered this request");
  });

  it("returns a handoff result that finishes after a restart, and not one that finished before", async () => {
    const { channels, mailbox } = await createChannel();
    const handoff = (text: string) =>
      Effect.runPromise(
        channels.handoff({
          operationId: crypto.randomUUID(),
          channelId: "ch",
          text,
          recipientAgentIds: ["lead"],
          sourcePaths: [],
          senderAgentId: "other",
        }),
      );
    const finish = (instruction: string) => {
      const found = channels.store.tasks("ch").find((item) => item.instruction === instruction);
      if (!found) throw new Error("No handoff task.");
      channels.store.update(channels.store.get("ch"), { tasks: [{ ...found, state: "completed" }] });
    };
    await handoff("Old question");
    await handoff("New question");
    finish("Old question");
    const delivered: string[] = [];
    const returns = new ChannelRequestReturns(channels, mailbox, {
      agentExists: () => true,
      taskOpen: () => false,
      delivered: (agentId) => Effect.sync(() => void delivered.push(agentId)),
      error: (error) => {
        throw error;
      },
    });
    returns.restore();

    await Effect.runPromise(returns.reconcile("ch"));
    expect(delivered).toEqual([]);

    finish("New question");
    await Effect.runPromise(returns.reconcile("ch"));
    await Effect.runPromise(returns.reconcile("ch"));
    expect(delivered).toEqual(["other"]);
  });
});
