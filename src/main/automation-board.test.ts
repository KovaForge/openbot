// @vitest-environment node

import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentSummary, DEFAULT_AGENT_DEFAULTS } from "@openbot/contracts/ipc";
import { CHANNEL_BOARD_CODECS, CHANNEL_BOARD_ROUTES } from "@openbot/contracts/team-protocol/channel-board-v1";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChannelBoardService } from "../backend/channel-board-service";
import { ChannelImages } from "../backend/channel-images";
import { ChannelService } from "../backend/channel-service";
import { MailboxStore } from "../backend/mailbox-store";
import { OpenBotDatabase } from "../backend/openbot-database";
import { BOARD_OPENAPI } from "./automation-board-openapi";
import { AutomationServer } from "./automation-server";

const ada = {
  id: "agent-1",
  name: "Ada",
  title: "Ada",
  description: "",
  notifications: false,
  provider: "claude",
  model: "claude-sonnet-4-6",
  reasoningEffort: "medium",
  threadId: "thread-1",
  workspacePath: "/tmp",
  preview: "",
  updatedAt: "2026-12-01T00:00:00.000Z",
  avatarSeed: "1",
  avatarHue: null,
  avatarUrl: null,
  allowAutomation: true,
} satisfies AgentSummary;
const bob = { ...ada, id: "agent-2", name: "Bob", allowAutomation: false } satisfies AgentSummary;
const person = { id: "owner", name: "Owner" };

let base: string;
let root: string;
let server: AutomationServer;
let database: OpenBotDatabase;
let channels: ChannelService;
let board: ChannelBoardService;
let allowAutomation: boolean;
let open: string;
let closed: string;

function unused(): never {
  throw new Error("The Board routes must not use this.");
}

async function createChannel(name: string, agentId: string): Promise<string> {
  const { id } = await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: crypto.randomUUID(),
        channelId: crypto.randomUUID(),
        draft: { name, title: name, instructions: "", leadAgentId: agentId, members: [{ agentId, role: "" }] },
      },
      person,
    ),
  );
  return id;
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "openbot-board-api-"));
  root = join(base, "automation");
  allowAutomation = true;
  database = new OpenBotDatabase(base);
  await Effect.runPromise(database.initialize());
  const agents = () => [{ ...ada, allowAutomation }, bob];
  channels = new ChannelService(database, new MailboxStore(base, base, database), new ChannelImages(base), {
    agents,
    generate: () => Effect.succeed("{}"),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: () => false,
    changed: () => {},
    error: () => {},
  });
  let clock = Date.parse("2026-12-13T10:00:00.000Z");
  board = new ChannelBoardService({
    channels,
    hooks: {
      changed: () => {},
      emitError: () => {},
      timeZone: () => "UTC",
      canAccessChannel: (_personId, channelId) => channels.store.exists(channelId),
      quotaHold: () => ({ waiting: false, resetsAt: null }),
      pendingAttention: () => null,
      localActor: () => person,
      now: () => {
        clock += 1000;
        return new Date(clock);
      },
    },
  });
  open = await createChannel("open", ada.id);
  closed = await createChannel("closed", bob.id);
  server = new AutomationServer({
    root,
    serverName: () => null,
    listAgents: agents,
    renderAvatar: unused,
    agentActivity: () => new Map(),
    agentDefaults: () => DEFAULT_AGENT_DEFAULTS,
    listRoutines: () => [],
    agentModels: unused,
    poolModel: unused,
    providerStatuses: unused,
    createRoutine: unused,
    updateRoutine: unused,
    deleteRoutine: unused,
    readInstructions: unused,
    saveInstructions: unused,
    createTeammate: unused,
    runRoutine: unused,
    sendMessage: unused,
    getLocalAttention: () => ({ prompts: [], approvals: [], browserTakeovers: [] }),
    respondToLocalAttention: unused,
    delivery: unused,
    turnAnswer: unused,
    updateAgent: unused,
    clearAgentContext: unused,
    board: {
      channels: () => [
        { id: open, title: "Open", agentIds: [ada.id, bob.id] },
        { id: closed, title: "Closed", agentIds: [bob.id] },
      ],
      importCards: (inputs) => board.importCards(inputs),
      importedCards: () => board.importedCards(),
      withDetails: (cards) => board.withDetails(cards),
      activity: (after, limit) => board.activity(after, limit),
    },
  });
  await Effect.runPromise(server.sync());
});

afterEach(async () => {
  await Effect.runPromise(server.stop());
  await Effect.runPromise(channels.stop());
  database.close();
  await rm(base, { recursive: true, force: true });
});

async function call(path: string, body?: unknown, tokenFile = "board-token") {
  const [url, token] = await Promise.all(["url", tokenFile].map((name) => readFile(join(root, name), "utf8")));
  const response = await fetch(`${url?.trim()}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token?.trim()}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const source = { url: "https://github.com/a/b/pull/7", repo: "a/b", number: 7, action: "review" };
const newCard = () => ({ dedupeKey: "github:a/b:7", title: "Review", channelId: open, tags: ["github"], source });

it("opens only the Board with the Board token", async () => {
  expect((await call("/v1/agents")).status).toBe(403);
  expect((await call("/v1/agents", undefined, "token")).status).toBe(200);
  expect((await call("/v1/board/channels", undefined, "token")).status).toBe(200);
  expect((await call("/v1/board/channels")).body).toEqual({ channels: [{ id: open, title: "Open" }] });
  expect((await call("/v1/board/channels", undefined, "url")).status).toBe(401);
  expect((await stat(join(root, "board-token"))).mode & 0o777).toBe(0o600);

  await Effect.runPromise(server.stop());
  expect(await readdir(root)).toEqual([]);
});

it("creates a card once and returns it for the same key", async () => {
  const first = await call("/v1/board/cards", newCard());
  expect(first).toMatchObject({
    status: 201,
    body: { result: "created", card: { ...newCard(), status: "backlog", startAt: null } },
  });
  expect(await call("/v1/board/cards", newCard())).toMatchObject({ status: 200, body: { result: "existing" } });
  expect((await call(`/v1/board/cards/${first.body.cardId}`)).body).toEqual(first.body.card);
});

it("reports each card of a bulk request", async () => {
  const { status, body } = await call("/v1/board/cards/bulk", {
    cards: [
      newCard(),
      { ...newCard(), dedupeKey: "two", channelId: closed },
      { ...newCard(), dedupeKey: "three", source: { url: "javascript:alert(1)" } },
      { ...newCard(), dedupeKey: "four", released: true },
      { title: "no key", channelId: open },
      newCard(),
      { ...newCard(), dedupeKey: "five" },
    ],
  });
  expect(status).toBe(200);
  expect(
    body.results.map(({ index, dedupeKey, result }: { index: number; dedupeKey: string | null; result: string }) => [
      index,
      dedupeKey,
      result,
    ]),
  ).toEqual([
    [0, "github:a/b:7", "created"],
    [1, "two", "failed"],
    [2, "three", "failed"],
    [3, "four", "failed"],
    [4, null, "failed"],
    [5, "github:a/b:7", "existing"],
    [6, "five", "created"],
  ]);
  expect((await call("/v1/board/cards/bulk", { cards: Array(51).fill(newCard()) })).status).toBe(400);
});

it("searches by source and pages without a gap", async () => {
  for (const number of [1, 2, 3])
    await call("/v1/board/cards", { ...newCard(), dedupeKey: `gh:${number}`, source: { ...source, number } });
  const keys = async (query: string) =>
    (await call(`/v1/board/cards?${query}`)).body.cards.map((found: { dedupeKey: string }) => found.dedupeKey);
  expect(await keys("dedupeKeyPrefix=gh:")).toEqual(["gh:1", "gh:2", "gh:3"]);
  expect(await keys("repo=A/B&number=2")).toEqual(["gh:2"]);
  expect(await keys(`url=${encodeURIComponent(source.url)}`)).toHaveLength(3);
  expect(await keys("tag=other")).toEqual([]);
  expect(await keys("status=done")).toEqual([]);

  const page = (await call("/v1/board/cards?limit=2")).body;
  expect(page.cards).toHaveLength(2);
  expect(await keys(`limit=2&after=${page.nextAfter}`)).toEqual(["gh:3"]);
  expect((await call("/v1/board/cards?tagg=github")).status).toBe(400);
});

it("hides the cards of other channels but moves the activity position past them", async () => {
  const { cardId } = (await call("/v1/board/cards", newCard())).body;
  await Effect.runPromise(board.update({ cardId, channelId: closed }, { personId: person.id, name: person.name }));
  expect((await call("/v1/board/cards")).body.cards).toEqual([]);
  expect((await call(`/v1/board/cards/${cardId}`)).status).toBe(404);
  expect((await call("/v1/board/activity")).body).toEqual({ events: [], nextAfter: 1 });
  expect((await call("/v1/board/cards", newCard())).body).toMatchObject({
    result: "existing",
    cardId,
    card: null,
  });
});

it("closes when no agent allows Local scripts", async () => {
  allowAutomation = false;
  await Effect.runPromise(server.sync());
  expect(await readdir(root)).toEqual([]);
});

it("serves the document, and each documented route exists", async () => {
  const { body: openapi } = await call("/v1/openapi.json");
  expect(openapi).toEqual(JSON.parse(JSON.stringify(BOARD_OPENAPI)));
  expect(openapi.components.schemas.NewCard.examples).toHaveLength(1);
  expect(openapi.components.schemas.Source.examples).toHaveLength(1);
  for (const [path, methods] of Object.entries(BOARD_OPENAPI.paths))
    for (const [method, operation] of Object.entries(methods)) {
      expect(operation.operationId).toMatch(/^[a-z][A-Za-z0-9]+$/);
      const { status, body } = await call(path, method === "post" ? {} : undefined);
      if (path.includes("{cardId}")) expect(status).toBe(404);
      else
        expect([path, method, status, body.error === "not found"]).toEqual([
          path,
          method,
          method === "post" ? 400 : 200,
          false,
        ]);
    }
});

it("returns actionable validation hints for external agents", async () => {
  const unknownField = await call("/v1/board/cards", { ...newCard(), extra: 1 });
  expect(unknownField.status).toBe(400);
  expect(unknownField.body.error).toContain("Allowed fields:");

  const externalField = await call("/v1/board/cards", { ...newCard(), external: false });
  expect(externalField.status).toBe(400);
  expect(externalField.body.error).toContain("Allowed fields:");

  const closedChannel = await call("/v1/board/cards", { ...newCard(), channelId: closed });
  expect(closedChannel.status).toBe(400);
  expect(closedChannel.body.error).toContain("GET /v1/board/channels");

  const emptyTitle = await call("/v1/board/cards", { ...newCard(), title: "   " });
  expect(emptyTitle.status).toBe(400);
  expect(emptyTitle.body.error).toContain("title must be a non-empty string");

  const badDueAt = await call("/v1/board/cards", { ...newCard(), dueAt: "not-a-date" });
  expect(badDueAt.status).toBe(400);
  expect(badDueAt.body.error).toContain("dueAt must be null or a valid ISO-8601");

  const unknownParam = await call("/v1/board/cards?tagg=github");
  expect(unknownParam.status).toBe(400);
  expect(unknownParam.body.error).toContain("Allowed parameters:");
});

it("sends the source to a joined desktop, but not the dedupe key", async () => {
  await call("/v1/board/cards", newCard());
  await call("/v1/board/cards", { ...newCard(), dedupeKey: "plain", source: null });
  const codec = CHANNEL_BOARD_CODECS.get(CHANNEL_BOARD_ROUTES.list);
  const sent = JSON.stringify(codec?.response(200, board.snapshot({ personId: person.id, name: person.name })));
  expect(JSON.parse(sent).cards.map((card: { source?: unknown }) => card.source)).toEqual([source, undefined]);
  expect(sent).not.toContain("github:a/b:7");
});
