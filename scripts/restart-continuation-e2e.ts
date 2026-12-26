import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { THREAD_TITLE_MARKER } from "../src/backend/agent/thread-title";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { NearWallet } from "../src/backend/near-wallet";

const OUT = resolve(import.meta.dirname, "../.openbot-build/restart-continuation-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-restart-continuation-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const controlPath = join(root, "control.json");
const historyPath = join(root, "history.json");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { WorkflowRunStore } = await import("../src/backend/workflows/workflow-run-store");
const { WorkflowStore } = await import("../src/backend/workflows/workflow-store");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.170.0\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const CONTROL = ${JSON.stringify(controlPath)};
const HISTORY = ${JSON.stringify(historyPath)};
const control = () => (fs.existsSync(CONTROL) ? JSON.parse(fs.readFileSync(CONTROL, "utf8")) : { hold: [] });
const readHistoryStore = () => (fs.existsSync(HISTORY) ? JSON.parse(fs.readFileSync(HISTORY, "utf8")) : {});
const recordHistory = (threadId, turnId, item) => {
  const store = readHistoryStore();
  store[threadId] = [...(store[threadId] || []), { id: turnId, status: "interrupted", items: [{ turnId, item }] }];
  fs.writeFileSync(HISTORY, JSON.stringify(store));
};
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
const askPerson = (threadId, turnId) => {
  write({ id: "ask-person-" + turnId, method: "item/tool/call", params: { threadId, turnId, callId: "call-person-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot.ask_user", arguments: { questions: [{ id: "branch", header: "Branch", question: "Which branch should I deploy?", options: [{ label: "main", description: "Main branch" }, { label: "staging", description: "Staging branch" }] }] } } } });
};
const askCard = (threadId, turnId) => {
  write({ id: "ask-card-" + turnId, method: "item/tool/call", params: { threadId, turnId, callId: "call-card-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot.ask_ui", arguments: { block: { type: "confirm", title: "Delete old branch?", actions: [{ id: "delete", label: "Delete", style: "danger" }, { id: "cancel", label: "Cancel" }] } } } } });
};
const askNearPayment = (threadId, turnId) => {
  write({ id: "near-pay-" + turnId, method: "item/tool/call", params: { threadId, turnId, callId: "call-near-" + turnId, namespace: "openbot_browser", tool: "request_near_payment", arguments: { domain: "shop.example.com", recipient: "merchant.near", asset: "USDC", amount: "5", reason: "Hosting renewal" } } });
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
    case "thread/turns/list": {
      const saved = readHistoryStore()[params.threadId] || [];
      return write({ id: message.id, result: { data: saved.map((entry) => ({ id: entry.id, status: entry.status })), nextCursor: null } });
    }
    case "thread/items/list": {
      const saved = (readHistoryStore()[params.threadId] || []).find((entry) => entry.id === params.turnId);
      return write({ id: message.id, result: { data: saved ? saved.items : [], nextCursor: null } });
    }
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = process.pid + "-turn-" + (++turns);
      const text = inputText(params.input);
      if (text.includes(${JSON.stringify(THREAD_TITLE_MARKER)})) {
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
        return setTimeout(() => finishTurn(params.threadId, turnId, '{"title":"Work"}'), 0);
      }
      const held = (control().hold || []).some((marker) => text.includes(marker));
      log({ method: "turn/start", turnId, threadId: params.threadId, held, text });
      if ((control().noTurnId || []).some((marker) => text.includes(marker))) return;
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (text.includes("ASK-TEAMMATE") && !text.includes("TEAMMATE-REQUEST")) return askTeammate(params.threadId, turnId);
      if (text.includes("ASK-PERSON-WORK")) return askPerson(params.threadId, turnId);
      if (text.includes("ASK-CARD-WORK")) return askCard(params.threadId, turnId);
      if (text.includes("NEAR-PAYMENT-WORK")) return askNearPayment(params.threadId, turnId);
      if (held) {
        if (text.includes("OWN-CHAT-WORK")) {
          write({ method: "item/started", params: { threadId: params.threadId, turnId, item: { type: "commandExecution", id: "cmd-" + turnId, command: "git push origin feat/demo", status: "inProgress" } } });
        }
        if (text.includes("SIDE-TASK-WORK")) {
          recordHistory(params.threadId, turnId, { type: "commandExecution", id: "hist-" + turnId, command: "echo side-step-done", status: "completed", exitCode: 0, aggregatedOutput: "side-step-done\\n" });
        }
        return;
      }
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
const ASK_PERSON = "ASK-PERSON-WORK";
const ASK_CARD = "ASK-CARD-WORK";
const NEAR_PAYMENT = "NEAR-PAYMENT-WORK";
const WORKFLOW_STEP = "WORKFLOW-STEP-WORK";
const STOPPED_WORKFLOW_STEP = "STOPPED-WORKFLOW-WORK";
const BATCH_GATE = "GATE-WORK";
const BATCH_ONE = "BATCH-ONE-WORK";
const BATCH_TWO = "BATCH-TWO-WORK";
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

async function waitFor<T>(
  label: string,
  read: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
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

function setControl(value: { hold: string[]; recipient?: string; noTurnId?: string[] }) {
  writeFileSync(controlPath, JSON.stringify(value));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail === undefined ? {} : { detail }) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

const nearWallet: NearWallet = {
  ready: () => true,
  prepare: () => Effect.succeed({ kind: "auto", amount: "5", symbol: "USDC" }),
  pay: () => Effect.never,
  drop: () => {},
};

function open(dataPath = userData) {
  const database = new OpenBotDatabase(dataPath);
  const store = new AgentStore(dataPath, home, database);
  const mailbox = new MailboxStore(dataPath, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    nearWallet,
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
  const eta = await createAgent("Eta");
  const theta = await createAgent("Theta");
  const iota = await createAgent("Iota");
  const kappa = await createAgent("Kappa");
  const lambda = await createAgent("Lambda");
  const mu = await createAgent("Mu");
  const all = [alpha, beta, gamma, delta, epsilon, zeta, eta, theta, iota, kappa, lambda, mu];
  await waitFor("the first chat turns to end", () => all.every((agent) => idle(service, agent.id)));

  setControl({
    hold: [OWN_CHAT, TEAMMATE, LOOP, CHANNEL, SIDE_TASK, WORKFLOW_STEP, STOPPED_WORKFLOW_STEP],
    recipient: gamma.id,
  });
  const workflowRuns = new WorkflowRunStore({ database: service.database });
  const startWorkflowStep = async (agentId: string, marker: string) => {
    const graph = {
      nodes: [{ id: "agent", kind: "agent" as const, at: { x: 0, y: 0 }, fields: { agentId, task: marker } }],
      edges: [],
      strokes: [],
    };
    const workflow = new WorkflowStore({ database: service.database, nextDueAt: () => null }).create(
      { title: marker, graph },
      new Date(),
      "saved",
    );
    const { run } = workflowRuns.startRun({
      workflowId: workflow.summary.id,
      triggerNodeId: null,
      fromNodeId: "agent",
      source: "manual",
      scheduledFor: null,
      idempotencyKey: marker,
      revision: workflow.revision,
      graph,
      payload: null,
    });
    const step = workflowRuns.addStep({
      workflowId: workflow.summary.id,
      runId: run.id,
      nodeId: "agent",
      kind: "agent",
      requestId: `${run.id}:agent:1`,
      agentId,
      status: "running",
      input: `${marker} check the build.`,
    });
    const deliveryId = await runCauseEffect(
      service.agents.enqueueRoutineHandoff({
        run: { id: run.id, routineId: workflow.summary.id, routineName: marker, scheduledFor: run.startedAt },
        agentId,
        text: `${marker} check the build.`,
        idempotencyKey: `workflow-step:${step.id}`,
      }),
    );
    workflowRuns.attachDelivery(step.id, deliveryId);
    return { runId: run.id, deliveryId };
  };
  const workflowStep = await startWorkflowStep(kappa.id, WORKFLOW_STEP);
  const stoppedWorkflowStep = await startWorkflowStep(lambda.id, STOPPED_WORKFLOW_STEP);
  const ownChat = await runCauseEffect(
    service.agents.sendMessage({ agentId: alpha.id, text: `${OWN_CHAT} build the page.` }),
  );
  const ownChatDelivery = ownChat.deliveries[0]?.id ?? "";
  const askPersonSend = await runCauseEffect(
    service.agents.sendMessage({ agentId: eta.id, text: `${ASK_PERSON} deploy the app.` }),
  );
  const askPersonDelivery = askPersonSend.deliveries[0]?.id ?? "";
  const askCardSend = await runCauseEffect(
    service.agents.sendMessage({ agentId: theta.id, text: `${ASK_CARD} clean branches.` }),
  );
  const askCardDelivery = askCardSend.deliveries[0]?.id ?? "";
  const nearPaymentSend = await runCauseEffect(
    service.agents.sendMessage({ agentId: iota.id, text: `${NEAR_PAYMENT} renew hosting.` }),
  );
  const nearPaymentDelivery = nearPaymentSend.deliveries[0]?.id ?? "";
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
      turns(CHANNEL).length === 1 &&
      turns(ASK_PERSON).length === 1 &&
      turns(ASK_CARD).length === 1 &&
      turns(NEAR_PAYMENT).length === 1 &&
      turns(WORKFLOW_STEP).length === 1 &&
      turns(STOPPED_WORKFLOW_STEP).length === 1,
  );
  workflowRuns.setRunStatus(stoppedWorkflowStep.runId, "stopped", null);
  await waitFor("the pending question, confirm card, and in-flight NEAR payment to persist", async () => {
    const etaMessages = (await runCauseEffect(service.agents.readConversation(eta.id))).messages;
    const thetaMessages = (await runCauseEffect(service.agents.readConversation(theta.id))).messages;
    const iotaMessages = (await runCauseEffect(service.agents.readConversation(iota.id))).messages;
    return (
      etaMessages.some((message) => message.questionPrompt?.resolution === null) &&
      thetaMessages.some((message) => message.uiBlock?.state.status === "pending") &&
      iotaMessages.some((message) => message.nearPayment?.state === "sending")
    );
  });
  const gammaRequest = await waitFor("the teammate request to run", () =>
    service.agents.listQueue(gamma.id).deliveries.find((delivery) => delivery.status === "running"),
  );
  const betaBefore = service.agents.listQueue(beta.id).deliveries.length;

  setControl({ hold: [LOOP], recipient: gamma.id });
  service = await restart(service);

  await waitFor("the own-chat turn to continue", () => turns(OWN_CHAT).length === 2);
  await waitFor("the own-chat message to end", () => status(service, ownChatDelivery) === "completed");
  const ownTurns = turns(OWN_CHAT);
  pass("The first own-chat turn had no restart note", !ownTurns[0]?.text.includes(RESTART_NOTE));
  pass("The own-chat turn continues with the restart note", ownTurns[1]?.text.includes(RESTART_NOTE) === true);
  pass("The note asks to check state-changing commands first", ownTurns[1]?.text.includes(STATE_CHECK) === true);
  pass("The note keeps the original request", ownTurns[1]?.text.includes(`${OWN_CHAT} build the page.`) === true);
  pass(
    "The note includes in-flight tool steps stopped by the restart",
    ownTurns[1]?.text.includes("tool: git push origin feat/demo (stopped by the restart)") === true,
    ownTurns[1]?.text,
  );
  const alphaChat = await runCauseEffect(service.agents.readConversation(alpha.id));
  pass(
    "The chat shows that the agent continues after the restart",
    alphaChat.messages.some((message) => message.id.endsWith(":restart-continuation")),
  );

  await waitFor("the pending-question delivery to stop", () => status(service, askPersonDelivery) === "interrupted");
  await waitFor("the pending-card delivery to stop", () => status(service, askCardDelivery) === "interrupted");
  await waitFor("the near-payment delivery to stop", () => status(service, nearPaymentDelivery) === "interrupted");
  pass("A turn waiting on ask_user does not continue after a graceful restart", turns(ASK_PERSON).length === 1);
  pass("A turn waiting on ask_ui does not continue after a graceful restart", turns(ASK_CARD).length === 1);
  pass(
    "A turn with an interrupted NEAR payment does not continue after a graceful restart",
    turns(NEAR_PAYMENT).length === 1,
  );
  const etaChat = await runCauseEffect(service.agents.readConversation(eta.id));
  const thetaChat = await runCauseEffect(service.agents.readConversation(theta.id));
  const iotaChat = await runCauseEffect(service.agents.readConversation(iota.id));
  pass(
    "The pending question is expired at boot",
    etaChat.messages.some((message) => message.questionPrompt?.resolution?.status === "expired"),
  );
  pass(
    "The pending UI card is expired at boot",
    thetaChat.messages.some((message) => message.uiBlock?.state.status === "expired"),
  );
  pass(
    "The interrupted NEAR payment remains marked uncertain",
    iotaChat.messages.some((message) => message.nearPayment?.state === "uncertain"),
  );

  await waitFor("the workflow agent step to continue", () => turns(WORKFLOW_STEP).length === 2);
  await waitFor("the workflow agent step to end", () => status(service, workflowStep.deliveryId) === "completed");
  pass(
    "A workflow agent step continues with the restart note",
    turns(WORKFLOW_STEP)[1]?.text.includes(RESTART_NOTE) === true,
    turns(WORKFLOW_STEP)[1]?.text,
  );
  pass(
    "The continued workflow agent step keeps the step's task",
    turns(WORKFLOW_STEP)[1]?.text.includes(`${WORKFLOW_STEP} check the build.`) === true,
    turns(WORKFLOW_STEP)[1]?.text,
  );
  await waitFor(
    "the step of a stopped workflow run to stop",
    () => status(service, stoppedWorkflowStep.deliveryId) === "interrupted",
  );
  pass(
    "A step of a workflow run that is no longer running does not continue",
    turns(STOPPED_WORKFLOW_STEP).length === 1,
  );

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

  await waitFor("the side task to continue", () => turns(SIDE_TASK).length === 2);
  pass("The side task continues with the restart note", turns(SIDE_TASK)[1]?.text.includes(RESTART_NOTE) === true);
  pass(
    "The side task prompt includes provider-captured history steps",
    turns(SIDE_TASK)[1]?.text.includes("$ echo side-step-done (exit 0)") === true,
    turns(SIDE_TASK)[1]?.text,
  );
  pass(
    "The side task continues in its own thread",
    turns(SIDE_TASK)[1]?.threadId === turns(SIDE_TASK)[0]?.threadId,
    `${turns(SIDE_TASK)[0]?.threadId} -> ${turns(SIDE_TASK)[1]?.threadId}`,
  );
  await waitFor("the side task to be idle", () => idle(service, zeta.id));
  const sideAfter = service.agents.listTasks(zeta.id).tasks.find((task) => task.id === sideTask.id);
  pass("The side task is not marked interrupted", sideAfter?.outcome !== "interrupted", String(sideAfter?.outcome));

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
  pass(
    "After the limit, the one-time person requeue does not run the own-chat message again",
    turns(LOOP).length === 4 && idle(service, delta.id),
    `${turns(LOOP).length} ${status(service, loopDelivery)}`,
  );

  setControl({ hold: [BATCH_GATE], noTurnId: [BATCH_ONE] });
  await runCauseEffect(service.agents.sendMessage({ agentId: mu.id, text: `${BATCH_GATE} wait.` }));
  const gateTurn = await waitFor("the gate turn to hold", () => turns(BATCH_GATE)[0]);
  const batchOne = await runCauseEffect(service.agents.sendMessage({ agentId: mu.id, text: `${BATCH_ONE} first.` }));
  const batchTwo = await runCauseEffect(service.agents.sendMessage({ agentId: mu.id, text: `${BATCH_TWO} second.` }));
  const batchDeliveries = [batchOne.deliveries[0]?.id ?? "", batchTwo.deliveries[0]?.id ?? ""];
  await runCauseEffect(service.agents.interrupt(mu.id, gateTurn.turnId));
  const batchStart = await waitFor("the two-message batch to start without a turn id", () => turns(BATCH_ONE)[0]);
  pass(
    "The two messages start as one batch",
    batchStart.text.includes(`${BATCH_TWO} second.`) && turns(BATCH_TWO).length === 1,
    batchStart.text,
  );
  await waitFor("both batch deliveries to wait for a turn id", () =>
    batchDeliveries.every((id) => {
      const delivery = service.mailbox.getDelivery(id)?.delivery;
      return delivery?.status === "starting" && !delivery.turnId;
    }),
  );

  setControl({ hold: [] });
  const crashImage = join(root, "crash-user-data");
  cpSync(userData, crashImage, { recursive: true, filter: (source) => !/openbot\.db(-wal|-shm)?$/.test(source) });
  service.database.connection.exec(`VACUUM INTO '${join(crashImage, "openbot.db")}'`);
  await close(service);
  service = open(crashImage);
  await runCauseEffect(service.agents.initialize());

  await waitFor("the batch to continue", () => turns(BATCH_ONE).length === 2);
  await waitFor("the batch deliveries to end", () =>
    batchDeliveries.every((id) => status(service, id) === "completed"),
  );
  const resumedBatch = turns(BATCH_ONE)[1]?.text ?? "";
  pass(
    "A batch stopped before a turn id continues as one turn",
    turns(BATCH_TWO).length === 2 && turns(BATCH_TWO)[1]?.turnId === turns(BATCH_ONE)[1]?.turnId,
    `${turns(BATCH_ONE).length} ${turns(BATCH_TWO).length}`,
  );
  pass(
    "The continued batch includes each message once",
    resumedBatch.split(`${BATCH_ONE} first.`).length === 2 && resumedBatch.split(`${BATCH_TWO} second.`).length === 2,
    resumedBatch,
  );
  pass("The continued batch has the restart note", resumedBatch.includes(RESTART_NOTE), resumedBatch);
  const muChat = await runCauseEffect(service.agents.readConversation(mu.id));
  pass(
    "The chat shows one restart notice for the batch",
    muChat.messages.filter((message) => message.id.endsWith(":restart-continuation")).length === 1,
    muChat.messages.map((message) => message.id).join(","),
  );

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
