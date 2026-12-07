import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

// A restart stops running turns. This check restarts OpenBot while turns run and checks that:
// - a turn in an agent's own chat continues by itself, with a note to check state-changing commands first;
// - a teammate request continues, and the asking agent gets the answer instead of a failure note;
// - a channel task continues on the same member, and the channel gets a note;
// - a side task (a task thread) continues and is not marked interrupted;
// - a delivery continues at most 3 times in 5 minutes, then stays interrupted.

const OUT = resolve(import.meta.dirname, "../.openbot-build/restart-continuation-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-restart-continuation-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const controlPath = join(root, "control.json");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.170.0\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const CONTROL = ${JSON.stringify(controlPath)};
const control = () => (fs.existsSync(CONTROL) ? JSON.parse(fs.readFileSync(CONTROL, "utf8")) : { hold: [] });
const config = { config: { mcp_servers: {} }, layers: [] };
let buffer = "";
let threads = 0;
let turns = 0;
const toolCalls = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const inputText = (input) => (Array.isArray(input) ? input.map((item) => item.text || "").join("\\n") : "");
const finishTurn = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const askTeammate = (threadId, turnId) => {
  const id = "tool-" + turnId;
  toolCalls.set(id, { threadId, turnId });
  write({ id, method: "item/tool/call", params: { threadId, turnId, callId: "call-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot.send_message", arguments: { recipientAgentIds: [control().recipient], text: "TEAMMATE-REQUEST please check the build.", expectsReply: true } } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: process.pid + "-thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/name/set": return write({ id: message.id, result: {} });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/archive": return write({ id: message.id, result: {} });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = process.pid + "-turn-" + (++turns);
      const text = inputText(params.input);
      const held = (control().hold || []).some((marker) => text.includes(marker));
      log({ method: "turn/start", turnId, threadId: params.threadId, held, text });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (text.includes("ASK-TEAMMATE") && !text.includes("TEAMMATE-REQUEST")) return askTeammate(params.threadId, turnId);
      if (held) return;
      const marker = (text.match(/[A-Z]+(?:-[A-Z]+)+/g) || []).pop() || "none";
      return setTimeout(() => finishTurn(params.threadId, turnId, "Done: " + marker), 30);
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && toolCalls.has(message.id)) {
        const call = toolCalls.get(message.id);
        toolCalls.delete(message.id);
        finishTurn(call.threadId, call.turnId, "Asked.");
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

const OWN_CHAT = "OWN-CHAT-WORK";
const TEAMMATE = "TEAMMATE-REQUEST";
const LOOP = "LOOP-WORK";
const CHANNEL = "CHANNEL-WORK";
const SIDE_TASK = "SIDE-TASK-WORK";
const RESTART_NOTE = "OpenBot restarted while you worked on this task";
const STATE_CHECK = "check whether it already ran";
const RESTART_FAILURE_NOTE = "turn stopped when OpenBot or its provider restarted";

interface TurnEntry {
  turnId: string;
  threadId: string;
  text: string;
}

const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  passed: boolean;
  error?: string;
} = { checks: [], passed: false };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  prepareSecret: unused,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

function turns(marker: string): TurnEntry[] {
  if (!existsSync(fakeLog)) return [];
  return readFileSync(fakeLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter((entry): entry is TurnEntry => isTurnStart(entry) && entry.text.includes(marker));
}

function isTurnStart(value: unknown): value is TurnEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "method" in value &&
    value.method === "turn/start" &&
    "text" in value &&
    typeof value.text === "string" &&
    "threadId" in value &&
    typeof value.threadId === "string"
  );
}

function setControl(value: { hold: string[]; recipient?: string }) {
  writeFileSync(controlPath, JSON.stringify(value));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail === undefined ? {} : { detail }) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

function open() {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  });
  return { database, mailbox, agents };
}

type Service = ReturnType<typeof open>;

async function close(service: Service) {
  await runCauseEffect(service.agents.stop()).catch(() => {});
  service.database.close();
}

function idle(service: Service, agentId: string): boolean {
  return service.agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
}

function status(service: Service, deliveryId: string): string {
  return service.mailbox.getDelivery(deliveryId)?.delivery.status ?? "missing";
}

async function restart(service: Service): Promise<Service> {
  await close(service);
  const next = open();
  await runCauseEffect(next.agents.initialize());
  return next;
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
setControl({ hold: [] });
let service = open();

try {
  await runCauseEffect(service.agents.initialize());
  const createAgent = (name: string) =>
    runCauseEffect(
      service.agents.createAgent({
        name,
        description: "Builds things.",
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
      }),
    );
  const alpha = await createAgent("Alpha");
  const beta = await createAgent("Beta");
  const gamma = await createAgent("Gamma");
  const delta = await createAgent("Delta");
  const epsilon = await createAgent("Epsilon");
  const zeta = await createAgent("Zeta");
  const all = [alpha, beta, gamma, delta, epsilon, zeta];
  await waitFor("the first chat turns to end", () => all.every((agent) => idle(service, agent.id)));

  setControl({ hold: [OWN_CHAT, TEAMMATE, LOOP, CHANNEL, SIDE_TASK], recipient: gamma.id });
  const ownChat = await runCauseEffect(
    service.agents.sendMessage({ agentId: alpha.id, text: `${OWN_CHAT} build the page.` }),
  );
  const ownChatDelivery = ownChat.deliveries[0]?.id ?? "";
  await runCauseEffect(service.agents.sendMessage({ agentId: beta.id, text: "ASK-TEAMMATE about the build." }));
  const loop = await runCauseEffect(service.agents.sendMessage({ agentId: delta.id, text: `${LOOP} run the job.` }));
  const loopDelivery = loop.deliveries[0]?.id ?? "";
  const person = { id: "local", name: "Owner" };
  const channelId = randomUUID();
  await runCauseEffect(
    service.agents.channels.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId,
        draft: {
          name: "Build",
          title: "",
          instructions: "",
          members: [{ agentId: epsilon.id }],
          leadAgentId: epsilon.id,
        },
      },
      person,
    ),
  );
  await runCauseEffect(
    service.agents.channels.command(
      {
        type: "send",
        operationId: randomUUID(),
        channelId,
        text: `${CHANNEL} write the release notes.`,
        recipientAgentId: epsilon.id,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
      person,
    ),
  );
  const sideTask = await runCauseEffect(
    service.agents.startTask({ agentId: zeta.id, text: `${SIDE_TASK} check the logs.`, clientMessageId: randomUUID() }),
  );
  await waitFor(
    "the held turns to start",
    () =>
      turns(SIDE_TASK).length === 1 &&
      turns(OWN_CHAT).length === 1 &&
      turns(TEAMMATE).length === 1 &&
      turns(LOOP).length === 1 &&
      turns(CHANNEL).length === 1,
  );
  const gammaRequest = await waitFor("the teammate request to run", () =>
    service.agents.listQueue(gamma.id).deliveries.find((delivery) => delivery.status === "running"),
  );
  const betaBefore = service.agents.listQueue(beta.id).deliveries.length;

  setControl({ hold: [LOOP], recipient: gamma.id });
  service = await restart(service);

  // Own chat.
  await waitFor("the own-chat turn to continue", () => turns(OWN_CHAT).length === 2);
  await waitFor("the own-chat message to end", () => status(service, ownChatDelivery) === "completed");
  const ownTurns = turns(OWN_CHAT);
  pass("The first own-chat turn had no restart note", !ownTurns[0]?.text.includes(RESTART_NOTE));
  pass("The own-chat turn continues with the restart note", ownTurns[1]?.text.includes(RESTART_NOTE) === true);
  pass("The note asks to check state-changing commands first", ownTurns[1]?.text.includes(STATE_CHECK) === true);
  pass("The note keeps the original request", ownTurns[1]?.text.includes(`${OWN_CHAT} build the page.`) === true);
  const alphaChat = await runCauseEffect(service.agents.readConversation(alpha.id));
  pass(
    "The chat shows that the agent continues after the restart",
    alphaChat.messages.some((message) => message.id.endsWith(":restart-continuation")),
  );

  // Teammate request.
  // The answer that reaches the asking agent also names the marker, so count only the teammate's own thread.
  const teammateThread = turns(TEAMMATE)[0]?.threadId;
  const teammateTurns = () => turns(TEAMMATE).filter((turn) => turn.threadId === teammateThread);
  await waitFor("the teammate request to continue", () => teammateTurns().length === 2);
  await waitFor("the teammate request to end", () => status(service, gammaRequest.id) === "completed");
  pass(
    "The teammate request continues with the restart note",
    teammateTurns()[1]?.text.includes(RESTART_NOTE) === true,
  );
  const answerToBeta = await waitFor("the asking agent to get the answer", () =>
    service.agents
      .listQueue(beta.id)
      .deliveries.slice(betaBefore)
      .find((delivery) => delivery.sender.kind === "agent" && delivery.sender.agentId === gamma.id),
  );
  pass("The asking agent gets the teammate's answer", answerToBeta.text.includes("Done:"), answerToBeta.text);
  pass(
    "The asking agent gets no restart failure note",
    !service.agents
      .listQueue(beta.id)
      .deliveries.slice(betaBefore)
      .some((delivery) => delivery.text.includes(RESTART_FAILURE_NOTE)),
  );

  // Channel task.
  await waitFor("the channel task to continue", () => turns(CHANNEL).length === 2);
  pass("The channel task continues with the restart note", turns(CHANNEL)[1]?.text.includes(RESTART_NOTE) === true);
  const channelNote = service.agents.channels.store
    .messages(channelId)
    .find((entry) => entry.author.kind === "coordinator" && entry.message.text.includes("OpenBot restarted while"));
  pass("The channel gets a note that the member continues", channelNote !== undefined);
  const channelTask = await waitFor("the channel task to end", () =>
    service.agents.channels.store
      .tasks(channelId)
      .find((task) => task.state === "completed" || task.state === "failed" || task.state === "paused"),
  );
  pass("The channel task is not left paused", channelTask.state !== "paused", channelTask.state);

  // Side task.
  await waitFor("the side task to continue", () => turns(SIDE_TASK).length === 2);
  pass("The side task continues with the restart note", turns(SIDE_TASK)[1]?.text.includes(RESTART_NOTE) === true);
  pass(
    "The side task continues in its own thread",
    turns(SIDE_TASK)[1]?.threadId === turns(SIDE_TASK)[0]?.threadId,
    `${turns(SIDE_TASK)[0]?.threadId} -> ${turns(SIDE_TASK)[1]?.threadId}`,
  );
  await waitFor("the side task to be idle", () => idle(service, zeta.id));
  const sideAfter = service.agents.listTasks(zeta.id).tasks.find((task) => task.id === sideTask.id);
  pass("The side task is not marked interrupted", sideAfter?.outcome !== "interrupted", String(sideAfter?.outcome));

  // Loop guard: 3 continuations in 5 minutes, then the delivery stays interrupted.
  await waitFor("the first loop continuation to hold", () => turns(LOOP).length === 2);
  service = await restart(service);
  await waitFor("the second loop continuation to hold", () => turns(LOOP).length === 3);
  service = await restart(service);
  await waitFor("the third loop continuation to hold", () => turns(LOOP).length === 4);
  service = await restart(service);
  await waitFor("the loop delivery to end", () => status(service, loopDelivery) === "interrupted", 30_000);
  await new Promise((done) => setTimeout(done, 1_000));
  pass("A delivery continues at most 3 times in 5 minutes", turns(LOOP).length === 4, String(turns(LOOP).length));
  pass("After the limit, the delivery stays interrupted", status(service, loopDelivery) === "interrupted");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await close(service);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const check of report.checks) process.stdout.write(`${check.passed ? "ok" : "FAIL"} ${check.name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
