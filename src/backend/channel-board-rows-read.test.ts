// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import type { AgentSummary } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelBoardService } from "./channel-board-service";
import { ChannelImages } from "./channel-images";
import { ChannelService } from "./channel-service";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";

const HISTORY_TABLE =
  /\b(?:FROM|JOIN)\s+(projection_channel_(?:messages|tasks|assignments)|orchestration_events)\b(?:\s+(?:AS\s+)?(?!(?:WHERE|ON|ORDER|GROUP|INDEXED|CROSS|JOIN|LEFT|INNER|UNION|LIMIT)\b)([a-z_]+))?/gi;
const NARROW_SEARCH =
  /^SEARCH .*(?:\b(?:message_id|task_id|assignment_id|rowid)=\?|(?:channel_tasks_request|channel_messages_task) \(channel_id=\? AND <expr>=\?|channel_tasks_state \(<expr>=\? AND channel_id=\?)/;

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];
const services: ChannelService[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const service of services.splice(0)) await Effect.runPromise(service.stop());
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function measure(database: OpenBotDatabase, read: () => unknown): { rows: number; walks: string[] } {
  const statements = new Set<string>();
  let rows = 0;
  const { all, get, iterate } = StatementSync.prototype;
  const spies = [
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args) {
      statements.add(this.sourceSQL);
      const found = all.apply(this, args);
      rows += found.length;
      return found;
    }),
    vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (this: StatementSync, ...args) {
      statements.add(this.sourceSQL);
      const found = get.apply(this, args);
      if (found) rows += 1;
      return found;
    }),
    vi.spyOn(StatementSync.prototype, "iterate").mockImplementation(function (this: StatementSync, ...args) {
      statements.add(this.sourceSQL);
      const found = [...iterate.apply(this, args)];
      rows += found.length;
      return found.values();
    }),
  ];
  try {
    read();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }

  const walks: string[] = [];
  for (const sql of statements) {
    const names = new Set([...sql.matchAll(HISTORY_TABLE)].map((match) => match[2] ?? match[1]));
    if (names.size === 0) continue;
    for (const step of database.connection.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()) {
      const detail = String(step.detail);
      const table = /^(?:SCAN|SEARCH) (\S+)/.exec(detail)?.[1];
      if (table && names.has(table) && !NARROW_SEARCH.test(detail)) walks.push(`${detail} :: ${sql}`);
    }
  }
  return { rows, walks };
}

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

async function createBoard() {
  const root = await mkdtemp(join(tmpdir(), "openbot-board-rows-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  let service: ChannelBoardService | null = null;
  const channels = new ChannelService(database, new MailboxStore(root, root, database), new ChannelImages(root), {
    agents: () => [makeAgent("agent-1")],
    generate: () => Effect.succeed(JSON.stringify({ agentIds: ["agent-1"] })),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: () => false,
    changed: (channelId) => service?.reconcileCompletions(channelId),
    boardTaskRank: (requestMessageId) => service?.boardTaskRank(requestMessageId),
    error: () => {},
  });
  services.push(channels);
  const board = new ChannelBoardService({
    channels,
    hooks: {
      changed: () => {},
      emitError: () => {},
      timeZone: () => "UTC",
      canAccessChannel: (_personId, channelId) => !channels.store.get(channelId).archived,
      quotaHold: () => ({ waiting: false, resetsAt: null }),
      pendingAttention: () => null,
      requireMixedModelFamilies: () => false,
      mixedModelFamiliesAvailable: () => false,
      localActor: () => ({ id: "local-owner", name: "Owner" }),
      now: () => new Date("2026-12-13T10:00:00.000Z"),
    },
  });
  service = board;
  const actor = { personId: "user-1", name: "Alice" };
  const channel = await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: crypto.randomUUID(),
        channelId: crypto.randomUUID(),
        draft: {
          name: "rows",
          title: "Rows",
          instructions: "",
          leadAgentId: "agent-1",
          members: [{ agentId: "agent-1", role: "" }],
        },
      },
      { id: actor.personId, name: actor.name },
    ),
  );
  const add = (title: string, released: boolean) =>
    Effect.runPromise(board.create({ title, description: "", channelId: channel.id, released }, actor));
  const started = await add("Started", true);
  await add("Backlog", false);
  const cancelled = await add("Cancelled", false);
  await Effect.runPromise(board.cancel({ cardId: cancelled.id }, actor));

  const growHistory = (count: number) => {
    const [task] = channels.store.tasks(channel.id);
    const [message] = channels.store.messages(channel.id);
    if (!task || !message) throw new Error("The card was not dispatched.");
    const insertTask = database.connection.prepare(
      "INSERT INTO projection_channel_tasks (task_id, channel_id, task_json) VALUES (?, ?, ?)",
    );
    const insertMessage = database.connection.prepare(
      "INSERT INTO projection_channel_messages (channel_id, message_id, sequence, message_json) VALUES (?, ?, ?, ?)",
    );
    for (let index = 0; index < count; index += 1) {
      const id = `old-${index}`;
      const sequence = 1_000 + index;
      insertTask.run(
        id,
        channel.id,
        JSON.stringify({ ...task, id, rootTaskId: id, requestMessageId: id, state: "completed" }),
      );
      insertMessage.run(
        channel.id,
        id,
        sequence,
        JSON.stringify({ ...message, id, sequence, taskId: id, message: { ...message.message, id } }),
      );
    }
  };

  const reads = {
    view: () => board.snapshot(actor),
    remoteView: () => board.snapshot(actor, { channelVisible: () => true }),
    cardDetails: () => board.cardDetails(started.id, actor),
    agentList: () => board.listCards(actor),
    notices: () => board.noticeCards(true),
    reconcile: () => board.reconcileCompletions(),
  };
  const measureReads = () =>
    Object.fromEntries(
      Object.entries(reads).map(([name, read]) => {
        database.connection.exec("UPDATE projection_channels SET channel_json = channel_json");
        return [name, measure(database, read)];
      }),
    );

  return { database, channels, channelId: channel.id, growHistory, measureReads };
}

describe("Board rows-read guard", () => {
  it("reads no more rows when the channel history grows", async () => {
    const board = await createBoard();
    const before = board.measureReads();
    board.growHistory(500);
    const after = board.measureReads();

    expect(after).toEqual(before);
    expect(Object.values(after).flatMap((read) => read.walks)).toEqual([]);
    expect(after.view?.rows).toBeGreaterThan(0);
  });

  it("catches a read that walks a whole history, in JavaScript or inside SQLite", async () => {
    const board = await createBoard();
    const read = () => measure(board.database, () => board.channels.store.tasks(board.channelId));
    const count = () =>
      measure(board.database, () =>
        board.database.connection
          .prepare("SELECT COUNT(*) FROM projection_channel_messages AS m WHERE m.channel_id = ?")
          .get(board.channelId),
      );
    const before = read();
    board.growHistory(500);

    expect(read().rows - before.rows).toBe(500);
    expect(count().rows).toBe(1);
    expect(count().walks).toHaveLength(1);
  });
});
