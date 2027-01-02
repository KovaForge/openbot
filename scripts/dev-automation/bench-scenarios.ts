import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { CHANNEL_PARALLEL_LIMIT, type DynamicIslandPreference } from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import type { Logger } from "@openbot/logging";
import type { Browser, Page } from "playwright-core";
import { completeLines } from "../complete-lines";
import { NO_SCALE, parseSeedScale, type SeedScale } from "../seed-dev-scale";
import { type FakeCodexCorpus, writeFakeCodex } from "./bench-fake-codex";
import type { BenchApp } from "./bench-launch";
import { numberAt } from "./bench-probes";
import { cpuMetrics, type MetricValues } from "./bench-stats";
import type { InspectorClient } from "./inspector-client";
import { readProcessTree } from "./resource-sampler";

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;

export type SeedPlan = { kind: "empty" } | { kind: "seed"; scale: SeedScale };

export interface ScenarioContext {
  app: BenchApp;
  browser: Browser;
  page: Page;
  inspector: InspectorClient | null;
  logger: Logger;
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  wait: (milliseconds: number) => Promise<void>;
  record: (values: MetricValues) => void;
}

export interface Scenario {
  id: string;
  description: string;
  seed: SeedPlan;
  act: (context: ScenarioContext) => Promise<void>;
  settleMs?: number;
  snapshots?: boolean;
  prepare?: (directory: string) => Promise<Record<string, string>>;
  switches?: string[];
}

type BenchProvider = "claude" | "opencode" | "grok" | "codex";

const PREFERRED_MODELS: Record<BenchProvider, string> = {
  claude: "claude-sonnet-5-5",
  opencode: "opencode-go/muse-spark-1.3-contributor",
  grok: "grok-4.6",
  codex: "gpt-5.5",
};

const LONG_REPLY_PROMPT =
  "Write a detailed Markdown guide of about 1,500 words on building a small HTTP server in Rust with axum. " +
  "Include six fenced code blocks and one table. Answer from memory only. " +
  "Do not use any tools, do not read or write files, and do not run commands.";

const SHORT_REPLY_PROMPT =
  "In about 250 words of Markdown with one short code block, explain one idea from functional programming. " +
  "Answer from memory only. Do not use any tools.";

const TURN_TIMEOUT_MS = 8 * MINUTE;

const SHOWCASE: SeedPlan = { kind: "seed", scale: NO_SCALE };

function scaled(raw: string): SeedPlan {
  return { kind: "seed", scale: parseSeedScale(raw) };
}

function scaleAgent(index: number): string {
  return `scale-${String(index).padStart(3, "0")}`;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

async function poll(what: string, timeoutMs: number, everyMs: number, probe: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await probe())) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

interface ListedModel {
  provider: string;
  id: string;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: string[];
}

const MODEL_DISCOVERY_TIMEOUT_MS = 2 * MINUTE;

async function useProvider(
  context: ScenarioContext,
  agentIds: string[],
  provider: BenchProvider,
  requiredModel?: string,
): Promise<void> {
  let models: ListedModel[] = [];
  await poll(`${provider} models to be listed`, MODEL_DISCOVERY_TIMEOUT_MS, SECOND, async () => {
    models = await context.evaluate<ListedModel[]>("window.openbot.agent.listModels()");
    return models.some(
      (model) => model.provider === provider && (requiredModel === undefined || model.id === requiredModel),
    );
  }).catch(() => undefined);
  const choice =
    models.find((model) => model.provider === provider && model.id === PREFERRED_MODELS[provider]) ??
    models.find((model) => model.provider === provider);
  if (!choice) throw new Error(`No ${provider} model is listed. Install and sign in to the ${provider} CLI first.`);
  const reasoningEffort = choice.supportedReasoningEfforts.includes("low") ? "low" : choice.defaultReasoningEffort;
  context.logger.info(`${provider}: ${choice.id} (${reasoningEffort}) for ${agentIds.join(", ")}`);
  for (const agentId of agentIds) {
    await context.evaluate(
      `window.openbot.agent.updateAgent(${json({ agentId, provider, model: choice.id, reasoningEffort })}).then(() => null)`,
    );
  }
}

function sidebarRowButton(context: ScenarioContext, name: string) {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return context.page
    .locator(".agent-list")
    .getByRole("button", { name: new RegExp(`^${escaped}([.,]|$)`, "u") })
    .first();
}

async function openAgent(context: ScenarioContext, agentId: string): Promise<void> {
  const byId = context.page.locator(`[data-chat-id="${agentId}"] button`).first();
  if ((await byId.count()) > 0) {
    await byId.click();
  } else {
    const name = await context.evaluate<string>(
      `window.openbot.agent.listAgents().then((agents) => agents.find((agent) => agent.id === ${json(agentId)})?.name ?? "")`,
    );
    if (!name) throw new Error(`No agent ${agentId} in the agent list.`);
    await sidebarRowButton(context, name).click();
  }
  await context.page.locator(CHAT_SCROLL).waitFor();
}

async function openChannel(context: ScenarioContext, name: string): Promise<void> {
  await sidebarRowButton(context, name).click();
  await context.page.locator(CHAT_SCROLL).waitFor();
}

interface SentDelivery {
  agentId: string;
  id: string;
}

async function turnsEnded(context: ScenarioContext, deliveries: SentDelivery[]): Promise<boolean> {
  return context.evaluate<boolean>(`(async (sent) => {
    for (const { agentId, id } of sent) {
      const queue = await window.openbot.agent.listQueue(agentId);
      const delivery = queue.deliveries.find((one) => one.id === id);
      if (!delivery || ["queued", "starting", "running"].includes(delivery.status)) return false;
      if (delivery.status !== "completed" && delivery.status !== "interrupted") continue;
      const page = await window.openbot.agent.readConversationPage({ agentId, limit: 1 });
      const last = page.messages[page.messages.length - 1];
      if (!last || last.source === "user" || last.status === "streaming") return false;
    }
    return true;
  })(${json(deliveries)})`);
}

interface TurnOutcome {
  completed: boolean;
  characters: number;
}

async function lastReply(context: ScenarioContext, agentId: string): Promise<TurnOutcome> {
  return context.evaluate<TurnOutcome>(`window.openbot.agent
    .readConversationPage({ agentId: ${json(agentId)}, limit: 1 })
    .then((page) => {
      const last = page.messages[page.messages.length - 1];
      const reply = last && last.source !== "user" ? last : null;
      return { completed: reply?.status === "completed", characters: reply?.text.length ?? 0 };
    })`);
}

async function sendToAgents(context: ScenarioContext, agentIds: string[], text: string): Promise<SentDelivery[]> {
  const sent: SentDelivery[] = [];
  for (const agentId of agentIds) {
    const deliveryIds = await context.evaluate<string[]>(
      `window.openbot.agent.sendMessage(${json({ agentId, text })}).then((receipt) => receipt.deliveries.map((one) => one.id))`,
    );
    for (const id of deliveryIds) sent.push({ agentId, id });
  }
  return sent;
}

async function runTurns(context: ScenarioContext, agentIds: string[], text: string): Promise<void> {
  const started = Date.now();
  const sent = await sendToAgents(context, agentIds, text);
  await poll(`${agentIds.length} turn(s) to finish`, TURN_TIMEOUT_MS, 2 * SECOND, () => turnsEnded(context, sent));
  let failed = 0;
  let characters = 0;
  for (const agentId of agentIds) {
    const outcome = await lastReply(context, agentId);
    if (!outcome.completed) failed += 1;
    characters += outcome.characters;
  }
  if (failed > 0) context.logger.warn(`${failed} of ${agentIds.length} turn(s) did not complete`);
  context.record({ "turns.failed": failed, "turns.characters": characters, "turns.ms": Date.now() - started });
}

const MAIN_WINDOW = `require("electron").BrowserWindow.getAllWindows().find((window) => {
  const url = window.webContents.getURL();
  return url.startsWith("openbot-app://app/index.html") && !url.includes("surface=");
})`;

type MainWindowAction = "close" | "minimize" | "hide" | "show" | "blur";

async function mainWindowCall(context: ScenarioContext, call: MainWindowAction): Promise<void> {
  if (!context.inspector) throw new Error("This scenario needs the main-process inspector.");
  const done = await context.inspector.evaluate(`(() => {
    const window = ${MAIN_WINDOW};
    if (!window) return false;
    window.${call}();
    return true;
  })()`);
  if (done !== true) throw new Error(`No app window to ${call}.`);
}

const CHAT_SCROLL = 'main[aria-label="Conversation"] .conversation-scroll';

async function scrollThroughHistory(context: ScenarioContext) {
  let steps = 0;
  let unchanged = 0;
  let height = -1;
  while (unchanged < 4 && steps < 120) {
    const next = await context.evaluate<number>(`(() => {
      const scroller = document.querySelector(${json(CHAT_SCROLL)});
      if (!scroller) return -1;
      scroller.scrollTop = 0;
      return scroller.scrollHeight;
    })()`);
    unchanged = next === height ? unchanged + 1 : 0;
    height = next;
    steps += 1;
    await context.wait(500);
  }
  await context.evaluate(`(() => {
    const scroller = document.querySelector(${json(CHAT_SCROLL)});
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  })()`);
  await context.wait(2 * SECOND);
  return steps;
}

function articlePage(index: number): string {
  const paragraphs = Array.from(
    { length: 300 },
    (_, paragraph) =>
      `<section><h2>Section ${paragraph + 1}</h2><p>Tab ${index}. ${"Measured text for the bench page. ".repeat(12)}</p><ul><li>One</li><li>Two</li><li>Three</li></ul></section>`,
  ).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Bench tab ${index}</title>
<style>body{font:16px/1.5 system-ui;margin:2rem auto;max-width:48rem}section{border-bottom:1px solid #ddd}</style></head>
<body><h1>Bench tab ${index}</h1><p id="clock"></p>${paragraphs}
<script>setInterval(() => { document.getElementById("clock").textContent = new Date().toISOString(); }, 1000);</script>
</body></html>`;
}

async function startPageServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const index = Number(new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get("tab") ?? "0");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(articlePage(index));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The bench page server has no TCP port.");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

async function openTabs(context: ScenarioContext, count: number): Promise<void> {
  const { server, origin } = await startPageServer();
  try {
    for (let index = 1; index <= count; index += 1) {
      await context.evaluate(
        `window.openbot.browser.open(${json({ url: `${origin}/?tab=${index}`, focus: false })}).then(() => null)`,
      );
    }
    await poll("the tabs to load", 2 * MINUTE, SECOND, () =>
      context.evaluate<boolean>("window.openbot.browser.listTabs().then((tabs) => tabs.every((tab) => !tab.loading))"),
    );
    context.record({
      "browser.tabs": await context.evaluate<number>("window.openbot.browser.listTabs().then((tabs) => tabs.length)"),
    });
    await context.wait(MINUTE);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function idle(milliseconds: number): Scenario["act"] {
  return async ({ wait }) => wait(milliseconds);
}

function streaming(provider: BenchProvider): Scenario {
  return {
    id: `s5-stream-${provider}`,
    description: `One long streamed reply from ${provider}, chat open`,
    seed: SHOWCASE,
    act: async (context) => {
      await useProvider(context, ["chief"], provider);
      await openAgent(context, "chief");
      await runTurns(context, ["chief"], LONG_REPLY_PROMPT);
      await context.wait(30 * SECOND);
    },
  };
}

function parallel(provider: BenchProvider, count: number): Scenario {
  const agents = Array.from({ length: count }, (_, index) => scaleAgent(index + 1));
  return {
    id: `s6-parallel-${provider}-${count}`,
    description: `${count} agents streaming at once on ${provider}`,
    seed: scaled(`agents:${count},messages:20`),
    act: async (context) => {
      await useProvider(context, agents, provider);
      await openAgent(context, agents[0] ?? "chief");
      await runTurns(context, agents, SHORT_REPLY_PROMPT);
      await context.wait(30 * SECOND);
    },
  };
}

const MAIN_WINDOW_START = `(() => {
  const { monitorEventLoopDelay } = require("node:perf_hooks");
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  globalThis.__openbotBenchWindow = { histogram, cpu: process.cpuUsage(), at: performance.now() };
  return true;
})()`;

const MAIN_WINDOW_STOP = `(() => {
  const reading = globalThis.__openbotBenchWindow;
  delete globalThis.__openbotBenchWindow;
  reading.histogram.disable();
  const cpu = process.cpuUsage(reading.cpu);
  const elapsed = performance.now() - reading.at;
  return {
    cpuPercent: ((cpu.user + cpu.system) / 1000 / elapsed) * 100,
    loopP50Ms: reading.histogram.percentile(50) / 1e6,
    loopP99Ms: reading.histogram.percentile(99) / 1e6,
    loopMaxMs: reading.histogram.max / 1e6,
  };
})()`;

const WINDOW_LAG_START = `(() => {
  const lags = [];
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    lags.push(Math.max(0, now - last - 50));
    last = now;
  }, 50);
  window.__openbotBenchLag = { timer, lags };
  return true;
})()`;

const WINDOW_LAG_STOP = `(() => {
  const { timer, lags } = window.__openbotBenchLag;
  delete window.__openbotBenchLag;
  clearInterval(timer);
  const sorted = lags.slice().sort((left, right) => left - right);
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
  return { p99: at(0.99), max: sorted[sorted.length - 1] ?? 0 };
})()`;

interface MainWindowReading {
  cpuPercent: number;
  loopP50Ms: number;
  loopP99Ms: number;
  loopMaxMs: number;
}

function mainWindowReading(value: unknown): MainWindowReading {
  const number = (key: string): number => {
    const field = isDynamicRecord(value) ? value[key] : undefined;
    if (!isNumber(field)) throw new Error(`The main process did not report ${key}.`);
    return field;
  };
  return {
    cpuPercent: number("cpuPercent"),
    loopP50Ms: number("loopP50Ms"),
    loopP99Ms: number("loopP99Ms"),
    loopMaxMs: number("loopMaxMs"),
  };
}

async function loggedCount(logPath: string, key: string): Promise<number> {
  return (await fakeLogEntries(logPath)).filter((entry) => entry[key] !== undefined).length;
}

const endedTurns = (logPath: string) => loggedCount(logPath, "turnEnded");

async function unknownCodexMethods(logPath: string): Promise<string[]> {
  return [...new Set((await fakeLogEntries(logPath)).map((entry) => entry.unknownMethod).filter(isString))];
}

const SCALE_DELTA_MS = 50;
const SCALE_DELTAS = 600;

const SEED_AGENT_COUNT = 4;

function manyAgents(total: number, channelMembers: number): Scenario {
  const count = total - SEED_AGENT_COUNT;
  const agents = Array.from({ length: count }, (_, index) => scaleAgent(index + 1));
  const members = agents.slice(count - channelMembers);
  const recipients = members.slice(0, CHANNEL_PARALLEL_LIMIT);
  const direct = agents.filter((agentId) => !recipients.includes(agentId));
  const streaming = direct.length + recipients.length;
  let directory = "";
  let logPath = "";
  let profiled = false;
  return {
    id: `s14-agents-${total}`,
    description: `${total} agents, ${streaming} of them stream at once on a fake Codex, ${recipients.length} of them in an open channel of ${channelMembers} members and 2,000 messages`,
    seed: scaled(`agents:${count},messages:200,channels:1,channelMessages:2000`),
    prepare: async (scenarioDirectory) => {
      directory = scenarioDirectory;
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: SCALE_DELTA_MS,
        deltas: SCALE_DELTAS,
      });
      logPath = codex.logPath;
      return codex.environment;
    },
    act: async (context) => {
      const inspector = context.inspector;
      if (!inspector) throw new Error("This scenario needs the main-process inspector.");
      await useProvider(context, agents, "codex", PREFERRED_MODELS.codex);
      interface ListedChannel {
        id: string;
        name: string;
        title: string;
        instructions: string;
      }
      const channels = await context.evaluate<ListedChannel[]>("window.openbot.agent.listChannels()");
      const channel = channels.find((one) => one.id === "scale-channel-001");
      if (!channel) throw new Error("The scaled seed has no channel scale-channel-001.");
      const save = {
        type: "save",
        operationId: crypto.randomUUID(),
        channelId: channel.id,
        update: true,
        draft: {
          name: channel.name,
          title: channel.title,
          instructions: channel.instructions,
          members: members.map((agentId) => ({ agentId })),
          leadAgentId: members[0],
        },
      };
      await context.evaluate(`window.openbot.agent.channelCommand(${json(save)}).then(() => null)`);
      await openChannel(context, channel.name);
      await context.wait(5 * SECOND);

      const profile = process.env.OPENBOT_BENCH_PROFILE_STREAM === "1" && !profiled;
      profiled ||= profile;
      const rendererSession = await context.page.context().newCDPSession(context.page);
      await rendererSession.send("Performance.enable");
      const rendererMetrics = async (): Promise<Record<string, number>> => {
        const { metrics } = await rendererSession.send("Performance.getMetrics");
        return Object.fromEntries(metrics.map((metric) => [metric.name, metric.value]));
      };
      if (profile) {
        await inspector.send("Profiler.enable");
        await inspector.send("Profiler.setSamplingInterval", { interval: 500 });
        await inspector.send("Profiler.start");
        await rendererSession.send("Profiler.enable");
        await rendererSession.send("Profiler.start");
      }
      const rendererBefore = await rendererMetrics();
      await inspector.evaluate(MAIN_WINDOW_START);
      await context.evaluate(WINDOW_LAG_START);
      const started = Date.now();

      const sent = await sendToAgents(context, direct, SHORT_REPLY_PROMPT);
      for (const agentId of recipients) {
        const command = {
          type: "send",
          operationId: crypto.randomUUID(),
          channelId: channel.id,
          text: SHORT_REPLY_PROMPT,
          recipientAgentId: agentId,
          replyToMessageId: null,
          attachmentDraftIds: [],
        };
        await context.evaluate(`window.openbot.agent.channelCommand(${json(command)}).then(() => null)`);
      }
      const sendMs = Date.now() - started;
      await poll(
        `${streaming} streamed turns to end`,
        SCALE_DELTA_MS * SCALE_DELTAS + 5 * MINUTE,
        SECOND,
        async () => (await endedTurns(logPath)) >= streaming,
      );
      const streamMs = Date.now() - started;
      const lag = await context.evaluate<{ p99: number; max: number }>(WINDOW_LAG_STOP);
      const main = mainWindowReading(await inspector.evaluate(MAIN_WINDOW_STOP));
      const rendererAfter = await rendererMetrics();
      if (profile) {
        const mainProfile = await inspector.send("Profiler.stop");
        const rendererProfile = await rendererSession.send("Profiler.stop");
        await writeFile(
          join(directory, "stream-main.cpuprofile"),
          JSON.stringify(isDynamicRecord(mainProfile) ? mainProfile.profile : null),
        );
        await writeFile(join(directory, "stream-renderer.cpuprofile"), JSON.stringify(rendererProfile.profile));
        context.logger.info(`stream CPU profiles written under ${directory}`);
      }
      await rendererSession.detach().catch(() => undefined);
      const rendererSeconds = (name: string) => (rendererAfter[name] ?? 0) - (rendererBefore[name] ?? 0);

      await poll("the direct turns to settle", 2 * MINUTE, 2 * SECOND, () => turnsEnded(context, sent));
      await poll("the channel tasks to settle", 2 * MINUTE, 2 * SECOND, async () => {
        const active = await context.evaluate<number>(
          `window.openbot.agent.listChannels().then((all) => all.find((one) => one.id === ${json(channel.id)})?.activeTasks ?? 0)`,
        );
        return active === 0;
      });
      const unknown = await unknownCodexMethods(logPath);
      if (unknown.length > 0) context.logger.warn(`fake Codex got unknown requests: ${unknown.join(", ")}`);
      let failed = 0;
      for (const agentId of direct) if (!(await lastReply(context, agentId)).completed) failed += 1;
      if (failed > 0) context.logger.warn(`${failed} of ${direct.length} direct turn(s) did not complete`);
      context.record({
        "stream.ms": streamMs,
        "stream.sendMs": sendMs,
        "stream.turnsEnded": await endedTurns(logPath),
        "stream.directFailed": failed,
        "stream.sideTurns": await loggedCount(logPath, "sideTurnEnded"),
        "stream.main.cpuPercent": main.cpuPercent,
        "stream.main.loopP50Ms": main.loopP50Ms,
        "stream.main.loopP99Ms": main.loopP99Ms,
        "stream.main.loopMaxMs": main.loopMaxMs,
        "stream.window.taskPercent": (rendererSeconds("TaskDuration") * 1000 * 100) / streamMs,
        "stream.window.scriptPercent": (rendererSeconds("ScriptDuration") * 1000 * 100) / streamMs,
        "stream.window.stylePercent": (rendererSeconds("RecalcStyleDuration") * 1000 * 100) / streamMs,
        "stream.window.layoutPercent": (rendererSeconds("LayoutDuration") * 1000 * 100) / streamMs,
        "stream.window.lagP99Ms": lag.p99,
        "stream.window.lagMaxMs": lag.max,
      });
      await context.wait(10 * SECOND);
    },
  };
}

async function fakeLogEntries(logPath: string): Promise<DynamicRecord[]> {
  const text = await readFile(logPath, "utf8").catch(() => "");
  const entries: DynamicRecord[] = [];
  for (const line of completeLines(text)) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (isDynamicRecord(entry)) entries.push(entry);
  }
  return entries;
}

interface FakeTurnEnd {
  status: string;
  characters: number;
  trimmedCharacters: number;
  deltas: number;
  reasoningDeltas: number;
  commandOutputDeltas: number;
  at: number;
}

interface FakeStreamSummary {
  ended: FakeTurnEnd[];
  startedAt: number;
  firstThirdAt: number;
  secondThirdAt: number;
  endedAt: number;
}

async function fakeStreamSummary(logPath: string): Promise<FakeStreamSummary> {
  const entries = await fakeLogEntries(logPath);
  const ended: FakeTurnEnd[] = [];
  const started: number[] = [];
  const thirds: [number[], number[]] = [[], []];
  for (const entry of entries) {
    if (isString(entry.streamStarted)) started.push(numberAt(entry, "at"));
    if (entry.streamThird === 1) thirds[0].push(numberAt(entry, "at"));
    if (entry.streamThird === 2) thirds[1].push(numberAt(entry, "at"));
    if (!isString(entry.turnEnded)) continue;
    ended.push({
      status: isString(entry.status) ? entry.status : "",
      characters: numberAt(entry, "characters"),
      trimmedCharacters: numberAt(entry, "trimmedCharacters"),
      deltas: numberAt(entry, "deltas"),
      reasoningDeltas: numberAt(entry, "reasoningDeltas"),
      commandOutputDeltas: numberAt(entry, "commandOutputDeltas"),
      at: numberAt(entry, "at"),
    });
  }
  return {
    ended,
    startedAt: started.length > 0 ? Math.min(...started) : 0,
    firstThirdAt: thirds[0].length > 0 ? Math.max(...thirds[0]) : 0,
    secondThirdAt: thirds[1].length > 0 ? Math.max(...thirds[1]) : 0,
    endedAt: ended.length > 0 ? Math.max(...ended.map((turn) => turn.at)) : 0,
  };
}

async function verifyReplies(context: ScenarioContext, agents: string[], ended: FakeTurnEnd[]): Promise<void> {
  const completed = ended.filter((turn) => turn.status === "completed");
  if (completed.length < agents.length) {
    throw new Error(`The fake Codex completed ${completed.length} of ${agents.length} turns.`);
  }
  const accepted = new Set(completed.flatMap((turn) => [turn.characters, turn.trimmedCharacters]));
  const mismatched: string[] = [];
  for (const agentId of agents) {
    const reply = await lastReply(context, agentId);
    if (!reply.completed || !accepted.has(reply.characters)) mismatched.push(`${agentId}=${reply.characters}`);
  }
  if (mismatched.length > 0) {
    throw new Error(
      `The saved reply length is not the fake Codex text length (${[...accepted].join(" or ")}): ${mismatched.join(", ")}.`,
    );
  }
}

const MAIN_CPU_MS = "(() => { const usage = process.cpuUsage(); return (usage.user + usage.system) / 1000; })()";
const THIRD_POLL_MS = 250;

async function mainCpuMs(inspector: InspectorClient): Promise<number> {
  const value = await inspector.evaluate(MAIN_CPU_MS);
  return isNumber(value) ? value : 0;
}

async function trackMainCpuThirds(
  inspector: InspectorClient,
  logPath: string,
  agents: number,
  streaming: () => boolean,
  wait: (milliseconds: number) => Promise<void>,
): Promise<MetricValues> {
  const marks = [await mainCpuMs(inspector)];
  while (streaming() && marks.length < 3) {
    await wait(THIRD_POLL_MS);
    const reached = (await fakeLogEntries(logPath)).filter((entry) => entry.streamThird === marks.length).length;
    if (reached >= agents) marks.push(await mainCpuMs(inspector));
  }
  while (streaming()) await wait(THIRD_POLL_MS);
  marks.push(await mainCpuMs(inspector));
  const [start = 0, first = 0, second = 0, end = 0] = marks;
  if (marks.length < 4 || first - start <= 0) return {};
  return {
    "stream.main.cpuMs.firstThird": Math.round(first - start),
    "stream.main.cpuMs.lastThird": Math.round(end - second),
    "stream.main.slope": Math.round(((end - second) / (first - start)) * 100) / 100,
  };
}

async function waitWhile(context: ScenarioContext, active: () => boolean): Promise<void> {
  while (active()) await context.wait(500);
}

type WindowLag = { p99: number; max: number };

const STREAM_DELTA_MS = 25;
const STREAM_DELTAS = 1_200;
const LONG_STREAM_DELTAS = 6_000;
const BACKGROUND_STEP_AGENTS = 5;
const BACKGROUND_STEP_COMMANDS = 200;
const MARKDOWN_SWITCH_AGENTS = 4;
const MARKDOWN_SWITCH_DELTAS = 1_500;
const SWITCH_LONG_TASKS_START = `(() => {
  const state = { count: 0, ms: 0 };
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      state.count += 1;
      state.ms += entry.duration;
    }
  });
  observer.observe({ type: "longtask" });
  window.__openbotSwitchLongTasks = { state, observer };
})()`;
const SWITCH_LONG_TASKS_STOP = `(() => {
  const probe = window.__openbotSwitchLongTasks;
  if (!probe) return { count: 0, ms: 0 };
  for (const entry of probe.observer.takeRecords()) {
    probe.state.count += 1;
    probe.state.ms += entry.duration;
  }
  probe.observer.disconnect();
  return probe.state;
})()`;

interface FakeStreamPlan {
  id: string;
  description: string;
  agents: number;
  seed: SeedPlan;
  deltas: number;
  corpus?: FakeCodexCorpus;
  reasoning?: boolean;
  commands?: boolean | number;
  windowLag?: boolean;
  before?: (context: ScenarioContext, agents: string[]) => Promise<void>;
  during?: (context: ScenarioContext, agents: string[], streaming: () => boolean) => Promise<MetricValues>;
  after?: (context: ScenarioContext, agents: string[]) => Promise<void>;
}

function fakeStream(plan: FakeStreamPlan): Scenario {
  const agents = Array.from({ length: plan.agents }, (_, index) => scaleAgent(index + 1));
  let logPath = "";
  return {
    id: plan.id,
    description: plan.description,
    seed: plan.seed,
    prepare: async (scenarioDirectory) => {
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: STREAM_DELTA_MS,
        deltas: plan.deltas,
        corpus: plan.corpus ?? "words",
        reasoning: plan.reasoning ?? false,
        commands: plan.commands ?? false,
      });
      logPath = codex.logPath;
      return codex.environment;
    },
    act: async (context) => {
      const inspector = context.inspector;
      await useProvider(context, agents, "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agents[0] ?? "chief");
      await plan.before?.(context, agents);
      const windowLag = plan.windowLag ?? true;
      if (inspector) await inspector.evaluate(MAIN_WINDOW_START);
      if (windowLag) await context.evaluate(WINDOW_LAG_START);
      const started = Date.now();
      const sent = await sendToAgents(context, agents, SHORT_REPLY_PROMPT);
      const sendMs = Date.now() - started;
      let streaming = true;
      const ended = poll(
        `${agents.length} fake streams to end`,
        STREAM_DELTA_MS * plan.deltas * 3 + 5 * MINUTE,
        SECOND,
        async () => (await endedTurns(logPath)) >= agents.length,
      ).finally(() => {
        streaming = false;
      });
      const [, during, thirds] = await Promise.all([
        ended,
        plan.during?.(context, agents, () => streaming),
        inspector ? trackMainCpuThirds(inspector, logPath, agents.length, () => streaming, context.wait) : {},
      ]);
      const streamMs = Date.now() - started;
      const lag = windowLag ? await context.evaluate<WindowLag>(WINDOW_LAG_STOP) : null;
      const main = inspector ? mainWindowReading(await inspector.evaluate(MAIN_WINDOW_STOP)) : null;
      await plan.after?.(context, agents);
      await poll("the fake turns to settle", 2 * MINUTE, 2 * SECOND, () => turnsEnded(context, sent));
      const unknown = await unknownCodexMethods(logPath);
      if (unknown.length > 0) context.logger.warn(`fake Codex got unknown requests: ${unknown.join(", ")}`);
      const summary = await fakeStreamSummary(logPath);
      await verifyReplies(context, agents, summary.ended);
      const total = (key: "deltas" | "reasoningDeltas" | "commandOutputDeltas") =>
        summary.ended.reduce((sum, turn) => sum + turn[key], 0);
      context.record({
        ...during,
        ...thirds,
        "stream.agents": agents.length,
        "stream.deltas": total("deltas"),
        "stream.reasoningDeltas": total("reasoningDeltas"),
        "stream.commandOutputDeltas": total("commandOutputDeltas"),
        "stream.characters": summary.ended.reduce((sum, turn) => sum + turn.characters, 0),
        "stream.ms": streamMs,
        "stream.sendMs": sendMs,
        "stream.thirdMs.first": summary.firstThirdAt > 0 ? summary.firstThirdAt - summary.startedAt : 0,
        "stream.thirdMs.last": summary.secondThirdAt > 0 ? summary.endedAt - summary.secondThirdAt : 0,
        "stream.sideTurns": await loggedCount(logPath, "sideTurnEnded"),
        ...(main
          ? {
              "stream.main.cpuPercent": main.cpuPercent,
              "stream.main.loopP50Ms": main.loopP50Ms,
              "stream.main.loopP99Ms": main.loopP99Ms,
              "stream.main.loopMaxMs": main.loopMaxMs,
            }
          : {}),
        ...(lag ? { "stream.window.lagP99Ms": lag.p99, "stream.window.lagMaxMs": lag.max } : {}),
      });
      await context.wait(5 * SECOND);
    },
  };
}

function streamAgents(count: number): Scenario {
  return fakeStream({
    id: `s15-stream-${count}`,
    description: `${count} agent(s) stream ${STREAM_DELTAS} deltas each at 40 deltas/s on a fake Codex, first chat open`,
    agents: count,
    seed: scaled(`agents:${count},messages:20`),
    deltas: STREAM_DELTAS,
  });
}

const SEND_LATENCY_TURNS = 8;
const SEND_LATENCY_DELTAS = 20;

async function streamStartTimes(logPath: string): Promise<number[]> {
  return (await fakeLogEntries(logPath))
    .filter((entry) => isString(entry.streamStarted))
    .map((entry) => numberAt(entry, "at"));
}

function sendLatency(): Scenario {
  const agentId = scaleAgent(1);
  let logPath = "";
  return {
    id: "s19-send-latency",
    description: `One agent sends ${SEND_LATENCY_TURNS} short turns to a fake Codex; time from sendMessage to the provider turn start`,
    seed: scaled("agents:1,messages:20"),
    prepare: async (scenarioDirectory) => {
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: STREAM_DELTA_MS,
        deltas: SEND_LATENCY_DELTAS,
      });
      logPath = codex.logPath;
      return codex.environment;
    },
    act: async (context) => {
      await useProvider(context, [agentId], "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agentId);
      await context.wait(5 * SECOND);
      const latencies: number[] = [];
      for (let turn = 0; turn < SEND_LATENCY_TURNS; turn += 1) {
        const before = (await streamStartTimes(logPath)).length;
        const sentAt = Date.now();
        const sent = await sendToAgents(context, [agentId], SHORT_REPLY_PROMPT);
        let startedAt = 0;
        await poll("the fake turn to start", MINUTE, 10, async () => {
          startedAt = (await streamStartTimes(logPath))[before] ?? 0;
          return startedAt > 0;
        });
        latencies.push(startedAt - sentAt);
        await poll("the fake turn to end", 2 * MINUTE, 200, () => turnsEnded(context, sent));
        await context.wait(SECOND);
      }
      const warm = latencies.slice(1).sort((a, b) => a - b);
      context.record({
        "send.firstMs": latencies[0] ?? 0,
        "send.warmMedianMs": warm[Math.floor(warm.length / 2)] ?? 0,
        "send.warmMaxMs": warm.at(-1) ?? 0,
      });
    },
  };
}

const CHAT_WINDOW_URL = "window=chat";

async function chatWindowPage(context: ScenarioContext, agentId: string): Promise<Page> {
  const agentParameter = `agent=${encodeURIComponent(agentId)}`;
  const find = (): Page | undefined =>
    context.browser
      .contexts()
      .flatMap((browserContext) => browserContext.pages())
      .find((page) => page.url().includes(CHAT_WINDOW_URL) && page.url().includes(agentParameter));
  await poll("the chat window to open", 30 * SECOND, 500, async () => find() !== undefined);
  const page = find();
  if (!page) throw new Error(`No chat window opened for ${agentId}.`);
  await page.locator(".conversation-scroll").first().waitFor();
  return page;
}

const LAST_AGENT_REPLY = `(() => {
  const replies = document.querySelectorAll('.conversation-scroll [data-author="assistant"] .message-content-blocks');
  return replies[replies.length - 1]?.innerText ?? "";
})()`;

function streamChatWindow(): Scenario {
  let chatPage: Page | null = null;
  return fakeStream({
    id: "s15-stream-chat-window",
    description: `5 agents stream ${STREAM_DELTAS} deltas each; the first agent is open in a separate chat window, the main window shows the second agent`,
    agents: 5,
    seed: scaled("agents:5,messages:20"),
    deltas: STREAM_DELTAS,
    before: async (context, agents) => {
      const [first, second] = agents;
      if (!first || !second) throw new Error("This scenario needs 2 agents.");
      await openAgent(context, second);
      await context.evaluate(
        `window.openbot.openChatWindow(${json({ serverId: "local", agentId: first })}).then(() => null)`,
      );
      chatPage = await chatWindowPage(context, first);
    },
    during: async (context, agents, streaming): Promise<MetricValues> => {
      const page = chatPage;
      const [first] = agents;
      if (!page || !first) return {};
      await page.evaluate(WINDOW_LAG_START);
      await waitWhile(context, streaming);
      const lag = await page.evaluate<WindowLag>(WINDOW_LAG_STOP);
      await openAgent(context, first);
      let chatReply = "";
      await poll("the chat window to show the reply that the main window shows", 30 * SECOND, 500, async () => {
        chatReply = await page.evaluate<string>(LAST_AGENT_REPLY);
        const mainReply = await context.evaluate<string>(LAST_AGENT_REPLY);
        return chatReply.length > 0 && chatReply === mainReply;
      });
      return {
        "stream.chatWindow.lagP99Ms": lag.p99,
        "stream.chatWindow.lagMaxMs": lag.max,
        "stream.chatWindow.replyCharacters": chatReply.length,
      };
    },
    after: async () => {
      await chatPage?.close().catch(() => undefined);
      chatPage = null;
    },
  });
}

const COMPOSER_EDITOR = '.composer-input-label [contenteditable="true"]';
const TYPING_TEXT = "Please check the config file and run the tests again. ";

async function typeWhileStreaming(context: ScenarioContext, streaming: () => boolean): Promise<MetricValues> {
  const editor = context.page.locator(COMPOSER_EDITOR).first();
  await editor.click();
  let typed = 0;
  while (streaming()) {
    await editor.pressSequentially(TYPING_TEXT, { delay: 60 });
    typed += TYPING_TEXT.length;
    await context.page.keyboard.press("ControlOrMeta+A");
    await context.page.keyboard.press("Backspace");
  }
  return { "typing.characters": typed };
}

const WHEEL_STEP_PX = 400;
const WHEEL_STEPS_PER_DIRECTION = 10;

async function wheelOver(context: ScenarioContext, selector: string, active: () => boolean, stepLimit: number) {
  const box = await context.page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`No ${selector} to scroll.`);
  await context.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let steps = 0;
  while (active() && steps < stepLimit) {
    const upward = Math.floor(steps / WHEEL_STEPS_PER_DIRECTION) % 2 === 0;
    await context.page.mouse.wheel(0, upward ? -WHEEL_STEP_PX : WHEEL_STEP_PX);
    steps += 1;
    await context.wait(100);
  }
  return steps;
}

const TOOL_CHAT_STEPS = 20;
const HUGE_TOOL_STEPS = 200;
const HUGE_OUTPUT_LINES = 1_000;
const TOOL_CHAT_TYPING_ROUNDS = 4;
const TOOL_CHAT_WHEEL_STEPS = 60;
const SHOW_AGENT_STEPS = `(() => {
  window.localStorage.setItem("openbot:show-agent-steps", "true");
  window.dispatchEvent(new StorageEvent("storage", { key: "openbot:show-agent-steps" }));
  return true;
})()`;
const CHAT_SIZE = `(() => {
  const scroller = document.querySelector(${json(CHAT_SCROLL)});
  return {
    rows: scroller ? scroller.querySelectorAll("[data-index]").length : 0,
    chatNodes: scroller ? scroller.getElementsByTagName("*").length : 0,
    nodes: document.getElementsByTagName("*").length,
  };
})()`;
const CHAT_PAINTED = `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`;

interface ChatSize {
  rows: number;
  chatNodes: number;
  nodes: number;
}

async function measureChatOpen(context: ScenarioContext, agentId: string): Promise<MetricValues> {
  await context.evaluate(SWITCH_LONG_TASKS_START);
  const started = Date.now();
  await openAgent(context, agentId);
  await poll(`${agentId} rows`, MINUTE, 20, async () => (await context.evaluate<ChatSize>(CHAT_SIZE)).rows > 0);
  await context.evaluate(CHAT_PAINTED);
  const openMs = Date.now() - started;
  await context.wait(2 * SECOND);
  const longTasks = await context.evaluate<{ count: number; ms: number }>(SWITCH_LONG_TASKS_STOP);
  const size = await context.evaluate<ChatSize>(CHAT_SIZE);
  return {
    "chat.open.ms": openMs,
    "chat.open.longTaskMs": Math.round(longTasks.ms),
    "chat.rows": size.rows,
    "chat.nodes": size.chatNodes,
    "chat.window.nodes": size.nodes,
  };
}

async function measureWindowLag(
  context: ScenarioContext,
  prefix: string,
  work: () => Promise<unknown>,
): Promise<MetricValues> {
  await context.evaluate(SWITCH_LONG_TASKS_START);
  await context.evaluate(WINDOW_LAG_START);
  const started = Date.now();
  await work();
  const ms = Date.now() - started;
  const lag = await context.evaluate<WindowLag>(WINDOW_LAG_STOP);
  const longTasks = await context.evaluate<{ count: number; ms: number }>(SWITCH_LONG_TASKS_STOP);
  return {
    [`${prefix}.ms`]: ms,
    [`${prefix}.lagP99Ms`]: lag.p99,
    [`${prefix}.lagMaxMs`]: lag.max,
    [`${prefix}.longTaskMs`]: Math.round(longTasks.ms),
  };
}

async function typeInComposer(context: ScenarioContext): Promise<void> {
  const editor = context.page.locator(COMPOSER_EDITOR).first();
  await editor.click();
  for (let round = 0; round < TOOL_CHAT_TYPING_ROUNDS; round += 1) {
    await editor.pressSequentially(TYPING_TEXT, { delay: 60 });
    await context.page.keyboard.press("ControlOrMeta+A");
    await context.page.keyboard.press("Backspace");
  }
}

interface ToolChatPlan {
  size: "small" | "large" | "huge";
  messages: number;
  steps: boolean;
  tools?: number;
  outputLines?: number;
}

function toolChat({ size, messages, steps, tools = TOOL_CHAT_STEPS, outputLines = 0 }: ToolChatPlan): Scenario {
  return {
    id: `s18-tools-${size}${steps ? "-steps" : ""}`,
    description: `Open a ${messages}-message chat with ${tools} tool steps per turn${outputLines > 0 ? ` and ${outputLines}-line outputs` : ""}${steps ? " and agent steps shown" : ""}, type, scroll, then idle`,
    seed: scaled(`agents:2,messages:${messages},tools:${tools},outputLines:${outputLines}`),
    act: async (context) => {
      if (steps) await context.evaluate(SHOW_AGENT_STEPS);
      await openAgent(context, scaleAgent(2));
      await context.wait(3 * SECOND);
      context.record(await measureChatOpen(context, scaleAgent(1)));
      context.record(await measureWindowLag(context, "typing", () => typeInComposer(context)));
      await context.wait(SECOND);
      context.record(
        await measureWindowLag(context, "scroll", () =>
          wheelOver(context, CHAT_SCROLL, () => true, TOOL_CHAT_WHEEL_STEPS),
        ),
      );
      await context.wait(30 * SECOND);
    },
  };
}

async function measureProcessCpu(
  context: ScenarioContext,
  prefix: string,
  work: () => Promise<unknown>,
): Promise<MetricValues> {
  const before = await readProcessTree(context.app.pid);
  const started = Date.now();
  await work();
  const after = await readProcessTree(context.app.pid);
  const used = cpuMetrics(before, after, Date.now() - started);
  return Object.fromEntries(Object.entries(used).map(([key, value]) => [`${prefix}.${key}`, value]));
}

const SCROLL_CPU_WHEEL_STEPS = 100;

const SIDEBAR_LIST = ".agent-list";
const SIDEBAR_FILTER_BUTTON = ".sidebar-filter-button";
const SIDEBAR_FILTER_ROUNDS = 5;
const SIDEBAR_WHEEL_STEPS = 80;

async function filterSidebar(context: ScenarioContext) {
  await context.page.locator(SIDEBAR_FILTER_BUTTON).first().click();
  const options = context.page.getByRole("menuitemradio");
  await options.first().waitFor();
  let changes = 0;
  for (let round = 0; round < SIDEBAR_FILTER_ROUNDS; round += 1) {
    for (const index of [1, 2, 0]) {
      await options.nth(index).click();
      changes += 1;
      await context.wait(300);
    }
  }
  await context.page.keyboard.press("Escape");
  return changes;
}

const HUNDRED_AGENTS = scaled("agents:96,messages:50,channels:3,channelMessages:200");
const IDLE_HUNDRED_MS = 3 * MINUTE;

function idleHundred(state: "visible" | "closed" | "minimized" | "blurred"): Scenario {
  const action: MainWindowAction | null =
    state === "closed" ? "close" : state === "minimized" ? "minimize" : state === "blurred" ? "blur" : null;
  return {
    id: `s2-idle-${state}-100`,
    description: `100 agents and 3 channels, window ${state}, idle 3 min`,
    seed: HUNDRED_AGENTS,
    act: async (context) => {
      if (action) await mainWindowCall(context, action);
      await context.wait(IDLE_HUNDRED_MS);
    },
  };
}

const SWITCH_COUNT = 20;
const SWITCH_STRIDE = 7;
const SCALED_HUNDRED = 96;
const STATIC_SWITCH_AGENTS = 10;
const STATIC_SWITCH_MESSAGES = 90;
const STATIC_SWITCH_IMAGES = 6;

const LIVE_DOM_NODES = `(() => {
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL);
  let count = 1;
  while (walker.nextNode()) count += 1;
  return count;
})()`;

async function settledDomNodes(context: ScenarioContext): Promise<{ nodes: number; live: number }> {
  const session = await context.page.context().newCDPSession(context.page);
  try {
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.collectGarbage");
    await session.send("HeapProfiler.collectGarbage");
    await session.send("HeapProfiler.disable");
    const counters = await session.send("Memory.getDOMCounters");
    const live = await context.evaluate<number>(LIVE_DOM_NODES);
    return { nodes: counters.nodes, live };
  } finally {
    await session.detach().catch(() => undefined);
  }
}

const CLICK_TYPE_ROUNDS = 12;
const TYPED_LETTER = "x";

async function clickAndTypeMs(context: ScenarioContext): Promise<{ median: number; max: number }> {
  const editor = context.page.locator(COMPOSER_EDITOR).first();
  const scroller = context.page.locator(CHAT_SCROLL).first();
  const times: number[] = [];
  for (let round = 0; round < CLICK_TYPE_ROUNDS; round += 1) {
    await scroller.click({ position: { x: 40, y: 40 } });
    await context.page.keyboard.press("Escape");
    await context.evaluate(CHAT_PAINTED);
    const started = performance.now();
    await editor.click();
    await context.page.keyboard.type(TYPED_LETTER);
    await context.page.waitForFunction(
      ([selector, letter]) => document.querySelector(selector)?.textContent?.includes(letter) === true,
      [COMPOSER_EDITOR, TYPED_LETTER] as const,
      { polling: "raf" },
    );
    times.push(performance.now() - started);
    await context.page.keyboard.press("Backspace");
  }
  times.sort((left, right) => left - right);
  return {
    median: Math.round(times[Math.floor(times.length / 2)] ?? 0),
    max: Math.round(times.at(-1) ?? 0),
  };
}

function accessibilityClick(messages: number): Scenario {
  return {
    id: `s19-a11y-click-${messages}`,
    description: `Open a ${messages}-message chat, then click the composer and type one letter, with the accessibility tree off and on`,
    seed: scaled(`agents:2,messages:${messages}`),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(3 * SECOND);
      const off = await clickAndTypeMs(context);
      const session = await context.page.context().newCDPSession(context.page);
      await session.send("Accessibility.enable");
      await session.send("Accessibility.getFullAXTree", { depth: 1 });
      await context.wait(2 * SECOND);
      const on = await clickAndTypeMs(context);
      await session.send("Accessibility.disable").catch(() => undefined);
      await session.detach().catch(() => undefined);
      const size = await context.evaluate<ChatSize>(CHAT_SIZE);
      context.record({
        "click.a11yOff.medianMs": off.median,
        "click.a11yOff.maxMs": off.max,
        "click.a11yOn.medianMs": on.median,
        "click.a11yOn.maxMs": on.max,
        "chat.rows": size.rows,
        "chat.nodes": size.chatNodes,
        "chat.window.nodes": size.nodes,
      });
    },
  };
}

const IDLE_SAMPLE_MS = 10 * SECOND;
const NEW_AGENT_PANEL = ".first-agent-card";
const NEW_AGENT_FACE = ".agent-look-choice";
const FACE_PRESS_TIMEOUT_MS = 2 * SECOND;
const NEW_AGENT_IDLE_WAIT_MS = 7 * SECOND;

async function idleTaskMs(context: ScenarioContext): Promise<{ taskMs: number; frames: number }> {
  const session = await context.page.context().newCDPSession(context.page);
  try {
    await session.send("Performance.enable");
    const taskDuration = async () => {
      const { metrics } = await session.send("Performance.getMetrics");
      return metrics.find((metric) => metric.name === "TaskDuration")?.value ?? 0;
    };
    const before = await taskDuration();
    const frames = await context.evaluate<number>(`new Promise((resolve) => {
      let count = 0;
      const end = performance.now() + ${IDLE_SAMPLE_MS};
      const step = (time) => {
        count += 1;
        if (time < end) requestAnimationFrame(step);
        else resolve(count);
      };
      requestAnimationFrame(step);
    })`);
    const after = await taskDuration();
    await session.send("Performance.disable");
    return { taskMs: Math.round((after - before) * 1000), frames };
  } finally {
    await session.detach().catch(() => undefined);
  }
}

async function pressFaces(context: ScenarioContext): Promise<{ median: number; max: number; stuck: number }> {
  const choices = context.page.locator(NEW_AGENT_FACE);
  const count = await choices.count();
  const times: number[] = [];
  let stuck = 0;
  for (let index = 1; index < count; index += 1) {
    const choice = choices.nth(index);
    const started = performance.now();
    await choice.click();
    const pressed = await context.page
      .waitForFunction(
        ([selector, position]) =>
          document.querySelectorAll(selector)[position]?.getAttribute("aria-pressed") === "true",
        [NEW_AGENT_FACE, index] as const,
        { polling: "raf", timeout: FACE_PRESS_TIMEOUT_MS },
      )
      .then(() => true)
      .catch(() => false);
    if (pressed) times.push(performance.now() - started);
    else stuck += 1;
  }
  times.sort((left, right) => left - right);
  return {
    median: Math.round(times[Math.floor(times.length / 2)] ?? 0),
    max: Math.round(times.at(-1) ?? 0),
    stuck,
  };
}

function newAgentPage(): Scenario {
  return {
    id: "s20-new-agent",
    description:
      "Idle 10 s on a chat, then 10 s on the New agent dialog after 7 s with no input, then pick each agent face",
    seed: scaled("agents:3,messages:5"),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(3 * SECOND);
      const chat = await idleTaskMs(context);
      await context.page.keyboard.press("ControlOrMeta+Shift+E");
      await context.page.locator(NEW_AGENT_PANEL).first().waitFor();
      await context.wait(NEW_AGENT_IDLE_WAIT_MS);
      const dialog = await idleTaskMs(context);
      const avatars = await context.evaluate<number>(
        `document.querySelectorAll("${NEW_AGENT_PANEL} .agent-avatar").length`,
      );
      const faces = await pressFaces(context);
      context.record({
        "idle.chat.taskMs": chat.taskMs,
        "idle.chat.frames": chat.frames,
        "idle.newAgent.taskMs": dialog.taskMs,
        "idle.newAgent.frames": dialog.frames,
        "newAgent.avatars": avatars,
        "face.medianMs": faces.median,
        "face.maxMs": faces.max,
        "face.stuck": faces.stuck,
      });
    },
  };
}

function staticSwitch(images: number): Scenario {
  return {
    id: `s16-switch-static${images > 0 ? "-images" : ""}`,
    description: `${STATIC_SWITCH_AGENTS} agents with ${STATIC_SWITCH_MESSAGES}-message chats (drawn without the virtualizer)${images > 0 ? `, ${images} images in the first chat` : ""}, ${SWITCH_COUNT} chat switches; long tasks cover the switches only`,
    seed: scaled(`agents:${STATIC_SWITCH_AGENTS},messages:${STATIC_SWITCH_MESSAGES},attachments:${images}`),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(3 * SECOND);
      const before = await settledDomNodes(context);
      await context.evaluate(SWITCH_LONG_TASKS_START);
      const started = Date.now();
      for (let index = 0; index < SWITCH_COUNT; index += 1) {
        await openAgent(context, scaleAgent(((index + 1) % STATIC_SWITCH_AGENTS) + 1));
        await context.wait(SECOND);
      }
      const switchMs = Date.now() - started;
      const longTasks = await context.evaluate<{ count: number; ms: number }>(SWITCH_LONG_TASKS_STOP);
      const size = await context.evaluate<ChatSize>(CHAT_SIZE);
      await context.wait(3 * SECOND);
      const after = await settledDomNodes(context);
      context.record({
        "dom.settled.start": before.nodes,
        "dom.settled.end": after.nodes,
        "dom.detached.start": before.nodes - before.live,
        "dom.detached.end": after.nodes - after.live,
        "switch.count": SWITCH_COUNT,
        "switch.ms": switchMs,
        "switch.longTasks": longTasks.count,
        "switch.longTaskMs": Math.round(longTasks.ms),
        "chat.rows": size.rows,
        "chat.nodes": size.chatNodes,
      });
    },
  };
}

function browserTabs(count: number): Scenario {
  return {
    id: `s10-browser-${count}`,
    description: `${count} browser tab(s) on a local article page, idle 1 min`,
    seed: SHOWCASE,
    act: (context) => openTabs(context, count),
  };
}

const RETURN_WHEEL_STEPS = 120;
const RETURN_WHEEL_PX = 2_000;
const RETURN_SENDS = 3;

interface ChatScrollState {
  height: number;
  remaining: number;
}

const CHAT_SCROLL_STATE = `(() => {
  const scroller = document.querySelector(${json(CHAT_SCROLL)});
  if (!scroller) return { height: -1, remaining: -1 };
  return { height: scroller.scrollHeight, remaining: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight };
})()`;

const RETURN_FRAMES_START = `(() => {
  const frames = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) frames.push(entry.duration);
  });
  observer.observe({ type: "long-animation-frame", buffered: false });
  window.__openbotBenchReturnFrames = { frames, observer };
  return true;
})()`;

const RETURN_FRAMES_STOP = `(() => {
  const { frames, observer } = window.__openbotBenchReturnFrames;
  observer.disconnect();
  delete window.__openbotBenchReturnFrames;
  return { count: frames.length, ms: frames.reduce((sum, one) => sum + one, 0) };
})()`;

interface ReleaseFrames {
  released: boolean;
  frames: number;
  minLatestGap: number;
}

function releaseFrames(deepHeight: number): string {
  return `new Promise((resolve) => {
    const scroller = document.querySelector(${json(CHAT_SCROLL)});
    const started = performance.now();
    let frames = 0;
    let minLatestGap = Number.POSITIVE_INFINITY;
    let releasedAt = 0;
    const afterPaint = () => {
      const rows = scroller.querySelectorAll("[data-chat-search-message]");
      const latest = rows[rows.length - 1];
      if (latest) minLatestGap = Math.min(minLatestGap, scroller.getBoundingClientRect().bottom - latest.getBoundingClientRect().bottom);
      frames += 1;
      if (releasedAt === 0 && scroller.scrollHeight * 4 < ${deepHeight}) releasedAt = performance.now();
      const now = performance.now();
      if ((releasedAt > 0 && now - releasedAt > 1000) || now - started > 30000) {
        resolve({ released: releasedAt > 0, frames, minLatestGap: Math.round(minLatestGap) });
        return;
      }
      requestAnimationFrame(() => setTimeout(afterPaint, 0));
    };
    requestAnimationFrame(() => setTimeout(afterPaint, 0));
  })`;
}

function watchSentRow(token: string): string {
  return `(() => {
    window.__openbotBenchSentRow = new Promise((resolve) => {
    let pressedAt = 0;
    const onKey = (event) => { if (event.key === "Enter") pressedAt = event.timeStamp; };
    window.addEventListener("keydown", onKey, true);
    const scroller = document.querySelector(${json(CHAT_SCROLL)});
    const observer = new MutationObserver(() => {
      if (pressedAt === 0 || !scroller?.textContent?.includes(${json(token)})) return;
      observer.disconnect();
      window.removeEventListener("keydown", onKey, true);
      requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - pressedAt), 0));
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    setTimeout(() => { observer.disconnect(); resolve(-1); }, 30000);
    });
    return true;
  })()`;
}

const SENT_ROW_SHOWN = "window.__openbotBenchSentRow";

async function chatSettled(context: ScenarioContext): Promise<ChatScrollState> {
  let previous: ChatScrollState = { height: -1, remaining: -1 };
  let settled = previous;
  await poll("the chat to settle", MINUTE, 500, async () => {
    settled = await chatScrollState(context);
    const same = settled.height > 0 && settled.height === previous.height && settled.remaining <= 80;
    previous = settled;
    return same;
  });
  return settled;
}

async function agentIdle(context: ScenarioContext, agentId: string): Promise<boolean> {
  return context.evaluate<boolean>(
    `window.openbot.agent.listQueue(${json(agentId)}).then((queue) => !queue.deliveries.some((one) => ["queued", "starting", "running"].includes(one.status)))`,
  );
}

async function chatScrollState(context: ScenarioContext): Promise<ChatScrollState> {
  return context.evaluate<ChatScrollState>(CHAT_SCROLL_STATE);
}

async function wheelChat(context: ScenarioContext, steps: number, deltaY: number): Promise<void> {
  for (let step = 0; step < steps; step += 1) {
    await context.page.mouse.wheel(0, deltaY);
    await context.wait(100);
  }
}

function longChatReturn(): Scenario {
  let logPath = "";
  const agent = scaleAgent(1);
  return {
    id: "s4-long-chat-return",
    description:
      "Scroll far up in a 3,000-message chat and back down; the chat releases the older pages, replies fast, and loads them again on the next scroll up",
    seed: scaled("agents:1,messages:3000"),
    prepare: async (scenarioDirectory) => {
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: STREAM_DELTA_MS,
        deltas: 300,
        corpus: "markdown",
        reasoning: true,
        commands: true,
      });
      logPath = codex.logPath;
      return codex.environment;
    },
    act: async (context) => {
      await useProvider(context, [agent], "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agent);
      const opened = await chatSettled(context);
      const box = await context.page.locator(CHAT_SCROLL).first().boundingBox();
      if (!box) throw new Error("No chat to scroll.");
      await context.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await wheelChat(context, RETURN_WHEEL_STEPS, -RETURN_WHEEL_PX);
      const deep = await chatScrollState(context);
      if (deep.height < opened.height * 3) {
        throw new Error(`Scrolling up loaded too few older messages: ${opened.height} px to ${deep.height} px.`);
      }
      const returnStarted = Date.now();
      let atEnd = deep;
      while (atEnd.remaining > 80) {
        await context.page.mouse.wheel(0, RETURN_WHEEL_PX * 5);
        await context.wait(50);
        atEnd = await chatScrollState(context);
        if (Date.now() - returnStarted > MINUTE) throw new Error("The chat did not reach its newest message.");
      }
      const releaseStarted = Date.now();
      const release = await context.evaluate<ReleaseFrames>(releaseFrames(deep.height));
      if (!release.released) throw new Error("The chat did not release its older pages within 30 s.");
      if (release.minLatestGap < 0) {
        throw new Error(`The newest message left the view during the release: ${release.minLatestGap} px.`);
      }
      const releaseMs = Date.now() - releaseStarted - SECOND;
      const released = await chatScrollState(context);
      if (released.remaining > 80) {
        throw new Error(`The chat left its newest message after the release: ${released.remaining} px above the end.`);
      }
      const editor = context.page.locator(COMPOSER_EDITOR).first();
      const sendMs: number[] = [];
      await context.evaluate(RETURN_FRAMES_START);
      for (let round = 0; round < RETURN_SENDS; round += 1) {
        const token = `return-check-${round}-${Date.now()}`;
        await editor.click();
        await editor.pressSequentially(`Short check ${token}`, { delay: 20 });
        await context.evaluate(watchSentRow(token));
        await context.page.keyboard.press("Enter");
        sendMs.push(Math.round(await context.evaluate<number>(SENT_ROW_SHOWN)));
        await editor.click();
        await editor.pressSequentially(TYPING_TEXT, { delay: 60 });
        await context.page.keyboard.press("ControlOrMeta+A");
        await context.page.keyboard.press("Backspace");
        await poll("the fake turn to end", 2 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= round + 1);
        await poll("the agent to be idle", MINUTE, 250, () => agentIdle(context, agent));
      }
      const frames = await context.evaluate<{ count: number; ms: number }>(RETURN_FRAMES_STOP);
      if (sendMs.some((ms) => ms < 0)) throw new Error("A sent message did not show in the chat.");
      const beforeAgain = await chatScrollState(context);
      await context.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      let again = beforeAgain;
      await poll("older pages to load again", 30 * SECOND, 100, async () => {
        await context.page.mouse.wheel(0, -RETURN_WHEEL_PX);
        again = await chatScrollState(context);
        return again.height > beforeAgain.height * 1.5;
      });
      context.logger.info(
        `heights: opened ${opened.height}, deep ${deep.height}, released ${released.height}, before ${beforeAgain.height}, again ${again.height}`,
      );
      const sorted = [...sendMs].sort((left, right) => left - right);
      context.record({
        "return.openedHeight": opened.height,
        "return.deepHeight": deep.height,
        "return.releasedHeight": released.height,
        "return.releaseMs": releaseMs,
        "return.releaseMinLatestGap": release.minLatestGap,
        "return.remainingAfterRelease": Math.round(released.remaining),
        "return.sendMedianMs": sorted[Math.floor(sorted.length / 2)] ?? 0,
        "return.sendMaxMs": sorted.at(-1) ?? 0,
        "return.longFrames": frames.count,
        "return.longFrameMs": Math.round(frames.ms),
        "return.olderAgainHeight": again.height,
      });
    },
  };
}

const BLOOD_STREAM_DELTAS = 1_200;
const BLOOD_KEYS = 300;
const BLOOD_SCROLL_MS = 30 * SECOND;
const KEY_PROBE = `(() => {
  const probe = { samples: [] };
  window.__keyProbe = probe;
  document.addEventListener("keydown", (event) => {
    if (event.key.length !== 1) return;
    const at = event.timeStamp;
    requestAnimationFrame(() => setTimeout(() => probe.samples.push(performance.now() - at)));
  }, true);
})()`;
const gapsOnly = process.env.OPENBOT_BLOOD_GAPS_ONLY === "1";
const traceEventLatency = process.env.OPENBOT_BLOOD_TRACE === "1";
const EVENT_LATENCY_CATEGORIES = ["benchmark", "latencyInfo", "input"];
const KEY_EVENT_TYPES = new Set(["KEY_PRESSED", "RAW_KEY_DOWN", "CHAR"]);

function traceEventList(trace: unknown): unknown[] {
  return isDynamicRecord(trace) && Array.isArray(trace.traceEvents) ? trace.traceEvents : [];
}

function extractKeyEventLatencies(rawTrace: Buffer): number[] {
  const events = traceEventList(JSON.parse(rawTrace.toString("utf8")));
  const starts = new Map<string, { ts: number; eventType: string | null }>();
  const complete: number[] = [];
  const paired: number[] = [];
  for (const item of events) {
    if (!isDynamicRecord(item) || item.name !== "EventLatency") continue;
    const args = isDynamicRecord(item.args) ? item.args : null;
    const detail = args && isDynamicRecord(args.event_latency) ? args.event_latency : null;
    const eventType = detail && isString(detail.event_type) ? detail.event_type : null;
    const phase = isString(item.ph) ? item.ph : "";
    const ts = isNumber(item.ts) ? item.ts : null;
    if (phase === "X" && isNumber(item.dur) && eventType !== null && KEY_EVENT_TYPES.has(eventType)) {
      complete.push(item.dur / 1000);
      continue;
    }
    const id = isString(item.id)
      ? item.id
      : isDynamicRecord(item.id2) && isString(item.id2.local)
        ? item.id2.local
        : isNumber(item.id)
          ? String(item.id)
          : null;
    if (id === null || ts === null) continue;
    if (phase === "b") {
      starts.set(id, { ts, eventType });
    } else if (phase === "e") {
      const start = starts.get(id);
      if (!start) continue;
      starts.delete(id);
      const kind = eventType ?? start.eventType;
      if (kind !== null && KEY_EVENT_TYPES.has(kind)) paired.push((ts - start.ts) / 1000);
    }
  }
  return complete.length >= paired.length ? complete : paired;
}
const FRAME_INTERVAL = `new Promise((resolve) => {
  const gaps = [];
  let last;
  const frame = (now) => {
    if (last !== undefined) gaps.push(now - last);
    last = now;
    if (gaps.length < 60) requestAnimationFrame(frame);
    else resolve(gaps.sort((a, b) => a - b)[30]);
  };
  requestAnimationFrame(frame);
})`;
const SCROLL_PROBE = `(() => {
  const scroller = document.querySelector('[aria-label="Conversation"] .conversation-scroll');
  if (!scroller) throw new Error("The scroll probe found no transcript.");
  const probe = { rows: new Set(), stall: 0, longest: 0, blank: 0, frames: 0, distance: 0, lastTop: scroller?.scrollTop ?? 0, started: performance.now(), stopped: false };
  window.__scrollProbe = probe;
  let last = probe.started;
  const frame = (now) => {
    if (probe.stopped) return;
    const gap = now - last;
    last = now;
    probe.frames += 1;
    probe.longest = Math.max(probe.longest, gap);
    if (gap > 50) probe.stall += gap - 16.7;
    if (scroller) {
      const top = scroller.scrollTop;
      probe.distance += Math.abs(top - probe.lastTop);
      probe.lastTop = top;
    }
    if (${gapsOnly}) {
      requestAnimationFrame(frame);
      return;
    }
    const box = scroller.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const row = hit?.closest("[data-chat-search-message]");
    if (row) probe.rows.add(row.dataset.chatSearchMessage);
    else probe.blank += 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})()`;
const SCROLL_READING = `(() => {
  const probe = window.__scrollProbe;
  probe.stopped = true;
  const seconds = (performance.now() - probe.started) / 1000;
  return { stallPer10s: (probe.stall / seconds) * 10, longest: probe.longest, blank: probe.blank, frames: probe.frames, rows: probe.rows.size, distance: Math.round(probe.distance) };
})()`;

function keyGaps(count: number): number[] {
  let state = 20_261_231;
  return Array.from({ length: count }, () => {
    state = (state * 48_271) % 2_147_483_647;
    return 70 + (state % 61);
  });
}

async function onSchedule(context: ScenarioContext, offsets: number[], send: (index: number) => Promise<void>) {
  const startedAt = Date.now();
  const sent: Promise<void>[] = [];
  let lateMs = 0;
  for (const [index, offset] of offsets.entries()) {
    const wait = startedAt + offset - Date.now();
    if (wait > 0) await context.wait(wait);
    lateMs = Math.max(lateMs, Date.now() - startedAt - offset);
    sent.push(send(index));
  }
  await Promise.all(sent);
  return { lateMs, deliveredMs: Date.now() - startedAt };
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round((sorted[Math.ceil(sorted.length * fraction) - 1] ?? 0) * 10) / 10;
}

const RUNNING_ANIMATIONS = `document.getAnimations().filter((animation) => animation.playState === "running").length`;
const HEARTBEAT_TOGGLE = "[data-vitals-toggle]";
const IDLE_CPU_MS = 5 * SECOND;
const PROCESS_CPU = `(() => {
  const { app, BrowserWindow } = require("electron");
  const chat = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().match(/window=chat|blood-mission/u));
  const pid = chat?.webContents.getOSProcessId();
  const metrics = app.getAppMetrics();
  return {
    chat: metrics.find((metric) => metric.pid === pid)?.cpu.percentCPUUsage ?? 0,
    gpu: metrics.find((metric) => metric.type === "GPU")?.cpu.percentCPUUsage ?? 0,
  };
})()`;

function bloodChat(arm: "stock" | "blood" | "pulse" | "still" | "motion"): Scenario {
  const stock = arm === "stock";
  const mission = arm === "still" || arm === "motion";
  const agentId = scaleAgent(1);
  const withChannel = process.env.OPENBOT_BLOOD_CHANNEL === "1";
  let logPath = "";
  return {
    id: `s21-blood-chat-${arm}`,
    description: `Chat window (${arm}) on 3,000 messages: open, ${BLOOD_KEYS} keys during a stream, scroll during a stream`,
    seed: scaled(withChannel ? "agents:3,messages:3000,channels:1,channelMessages:100" : "agents:1,messages:3000"),
    switches: stock ? [] : [mission ? `--blood-mission=${agentId}` : "--blood-chat"],
    prepare: async (scenarioDirectory) => {
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: STREAM_DELTA_MS,
        deltas: BLOOD_STREAM_DELTAS,
        corpus: "markdown",
      });
      logPath = codex.logPath;
      return codex.environment;
    },
    act: async (context) => {
      const loadBefore = loadavg()[0] ?? 0;
      await useProvider(context, [agentId], "codex", PREFERRED_MODELS.codex);
      let channelSend = async () => {};
      if (withChannel) {
        const channels = await context.evaluate<{ id: string; members: { agentId: string }[] }[]>(
          "window.openbot.agent.listChannels()",
        );
        const channel = channels.find((one) => one.members.some((member) => member.agentId !== agentId));
        const recipient = channel?.members.find((member) => member.agentId !== agentId)?.agentId;
        if (!channel || !recipient) throw new Error("The seed has no channel with a second agent.");
        await useProvider(context, [recipient], "codex", PREFERRED_MODELS.codex);
        channelSend = async () => {
          const command = {
            type: "send",
            operationId: crypto.randomUUID(),
            channelId: channel.id,
            text: SHORT_REPLY_PROMPT,
            recipientAgentId: recipient,
            replyToMessageId: null,
            attachmentDraftIds: [],
          };
          await context.evaluate(`window.openbot.agent.channelCommand(${json(command)}).then(() => null)`);
        };
      }
      await openAgent(context, agentId);
      await context.wait(5 * SECOND);

      const openedAt = Date.now();
      if (!mission) {
        await context.evaluate(
          `window.openbot.openChatWindow(${json({ serverId: "local", agentId })}).then(() => null)`,
        );
      }
      const chat = mission ? await missionPage(context) : await chatWindowPage(context, agentId);
      await chat.locator("[data-chat-search-message]").last().waitFor();
      const composer = chat.locator(stock ? COMPOSER_EDITOR : "textarea").first();
      await composer.click();
      await chat.keyboard.type("x");
      await chat.waitForFunction(
        (selector) => {
          const box = document.querySelector(selector);
          return (box instanceof HTMLTextAreaElement ? box.value : (box?.textContent ?? "")).includes("x");
        },
        stock ? COMPOSER_EDITOR : "textarea",
      );
      const usableMs = Date.now() - openedAt;
      await chat.keyboard.press("Backspace");
      if (arm === "pulse" || arm === "motion") {
        if (arm === "motion") await chat.locator("[data-menu]").click();
        await chat.locator(arm === "pulse" ? HEARTBEAT_TOGGLE : "[data-motion]").click();
        await composer.click();
      }
      await context.wait(3 * SECOND);
      const focused = await chat.evaluate<boolean>("document.hasFocus()");
      const frameMs = await chat.evaluate<number>(FRAME_INTERVAL);

      await chat.evaluate(KEY_PROBE);
      if (mission) await chat.evaluate(`document.body.setAttribute("data-timing", "")`);
      await channelSend();
      let sent = await sendToAgents(context, [agentId], SHORT_REPLY_PROMPT);
      await context.wait(SECOND);
      let keyAt = 0;
      if (traceEventLatency) await context.browser.startTracing(chat, { categories: EVENT_LATENCY_CATEGORIES });
      const typing = await onSchedule(
        context,
        keyGaps(BLOOD_KEYS).map((gap) => (keyAt += gap)),
        (index) => chat.keyboard.press(TYPING_TEXT[index % TYPING_TEXT.length] ?? "a"),
      );
      let eventLatencies: number[] = [];
      if (traceEventLatency) {
        await context.wait(200);
        const rawTrace = await context.browser.stopTracing();
        eventLatencies = extractKeyEventLatencies(rawTrace);
        context.logger.info(
          `EventLatency cross-check: ${eventLatencies.length} samples, p50=${percentile(eventLatencies, 0.5)} ms, p95=${percentile(eventLatencies, 0.95)} ms`,
        );
      }
      const keys = await chat.evaluate<number[]>("window.__keyProbe.samples");
      await poll("the first fake stream to end", 3 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 1);
      await poll("the first turn to settle", 2 * MINUTE, SECOND, () => turnsEnded(context, sent));
      await chat.keyboard.press("ControlOrMeta+A");
      await chat.keyboard.press("Backspace");

      await channelSend();
      sent = await sendToAgents(context, [agentId], SHORT_REPLY_PROMPT);
      await context.wait(SECOND);
      await chat.evaluate(
        `(() => { const node = document.querySelector(".conversation-scroll"); node.scrollTop = node.scrollHeight; })()`,
      );
      await context.wait(2 * SECOND);
      await chat.evaluate(SCROLL_PROBE);
      const box = await chat.locator(".conversation-scroll").first().boundingBox();
      if (!box) throw new Error("The chat window has no visible transcript.");
      await chat.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const ticks = Array.from({ length: BLOOD_SCROLL_MS / 50 }, (_, index) => index * 50);
      const scrolling = await onSchedule(context, ticks, (index) =>
        chat.mouse.wheel(0, index < ticks.length / 2 ? -400 : 400),
      );
      const animations = await chat.evaluate<number>(RUNNING_ANIMATIONS);
      const scroll = await chat.evaluate<{
        stallPer10s: number;
        longest: number;
        blank: number;
        frames: number;
        rows: number;
        distance: number;
      }>(SCROLL_READING);
      await chat.mouse.wheel(0, 1_000_000);
      await poll("the second fake stream to end", 3 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 2);
      await poll("the second turn to settle", 2 * MINUTE, SECOND, () => turnsEnded(context, sent));
      await context.wait(3 * SECOND);
      await chat.mouse.wheel(0, 1_000_000);
      await context.wait(2 * SECOND);
      const words = async (read: Promise<string>) =>
        (await read)
          .replace(/\s+/gu, " ")
          .replace(/Copy (?:as )?(?:Markdown|CSV)|↕/gu, "")
          .replace(/[A-Za-z]+ Copy /gu, "")
          .replace(/\s+/gu, " ")
          .trim();
      const chatReply = await words(chat.evaluate<string>(LAST_AGENT_REPLY));
      const mainReply = await words(context.evaluate<string>(LAST_AGENT_REPLY));
      if (chatReply !== mainReply) {
        let at = 0;
        while (at < chatReply.length && chatReply[at] === mainReply[at]) at += 1;
        context.logger.warn(
          `reply text differs at ${at}: chat ${chatReply.length} ${json(chatReply.slice(at - 80, at + 120))}, main ${mainReply.length} ${json(mainReply.slice(at - 80, at + 120))}`,
        );
      }
      const memoryKb = await context.inspector?.evaluate(`(() => {
        const { app, BrowserWindow } = require("electron");
        const chat = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().match(/window=chat|blood-mission/u));
        const pid = chat?.webContents.getOSProcessId();
        return app.getAppMetrics().find((metric) => metric.pid === pid)?.memory.workingSetSize ?? 0;
      })()`);
      await context.inspector?.evaluate(PROCESS_CPU);
      await context.wait(IDLE_CPU_MS);
      const idle = await context.inspector?.evaluate(PROCESS_CPU);
      const idleCpu = (key: "chat" | "gpu") => Math.round(Number(isDynamicRecord(idle) ? idle[key] : 0) * 10) / 10;
      const keyVisibleP95 = percentile(keys, 0.95);
      const redraws = mission
        ? await chat.evaluate<{ status: number[]; paint: number[] }>(
            `({ status: performance.getEntriesByName("blood:map-status").map((one) => one.duration), paint: performance.getEntriesByName("blood:map-paint").map((one) => one.duration) })`,
          )
        : null;
      const eventLatencyP95 = eventLatencies.length > 0 ? percentile(eventLatencies, 0.95) : null;
      context.record({
        "vitals.runningAnimations": animations,
        "chat.idleCpuPercent": idleCpu("chat"),
        "gpu.idleCpuPercent": idleCpu("gpu"),
        "chat.rendererMb": Math.round(Number(memoryKb ?? 0) / 1024),
        "open.usableMs": usableMs,
        "key.visibleP95Ms": keyVisibleP95,
        "key.visibleP50Ms": percentile(keys, 0.5),
        "key.samples": keys.length,
        ...(eventLatencyP95 !== null
          ? {
              "key.eventLatencySamples": eventLatencies.length,
              "key.eventLatencyP50Ms": percentile(eventLatencies, 0.5),
              "key.eventLatencyP95Ms": eventLatencyP95,
              "key.eventLatencyDiffMs": Math.round(Math.abs(eventLatencyP95 - keyVisibleP95) * 10) / 10,
            }
          : {}),
        "scroll.stallMsPer10s": Math.round(scroll.stallPer10s * 10) / 10,
        "scroll.longestGapMs": Math.round(scroll.longest),
        "scroll.blankFrames": scroll.blank,
        "scroll.frames": scroll.frames,
        "scroll.rowsSeen": scroll.rows,
        "scroll.distancePx": scroll.distance,
        "scroll.gapsOnly": gapsOnly ? 1 : 0,
        "scroll.wheelTicks": ticks.length,
        "scroll.deliveredMs": scrolling.deliveredMs,
        "scroll.sendLateMs": scrolling.lateMs,
        "key.deliveredMs": typing.deliveredMs,
        "key.sendLateMs": typing.lateMs,
        "window.focused": focused ? 1 : 0,
        "window.frameMs": Math.round(frameMs * 10) / 10,
        "parity.replyTextEqual": chatReply === mainReply ? 1 : 0,
        "parity.replyCharacters": chatReply.length,
        ...(redraws && redraws.status.length > 0
          ? {
              "map.redraws": redraws.status.length,
              "map.statusP95Ms": percentile(redraws.status, 0.95),
              "map.paintP95Ms": percentile(redraws.paint, 0.95),
              "map.paintMaxMs": percentile(redraws.paint, 1),
            }
          : {}),
        "host.load1.before": loadBefore,
        "host.load1.after": loadavg()[0] ?? 0,
      });
      await chat.close().catch(() => undefined);
    },
  };
}

const EMPTY_WASM = `WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => "compiled", () => "refused")`;
const ANCHOR = `(() => {
  const scroller = document.querySelector(".conversation-scroll");
  const edge = scroller.getBoundingClientRect().top;
  for (const row of scroller.querySelectorAll("[data-chat-search-message]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom > edge) return { id: row.dataset.chatSearchMessage, offset: box.top - edge };
  }
  return null;
})()`;

function bloodChatParity(): Scenario {
  const agentId = scaleAgent(1);
  let logPath = "";
  return {
    id: "s22-blood-parity",
    description: "Blood chat window: policy, narrow bridge, IME, double Enter, draft and scroll anchor",
    seed: scaled("agents:1,messages:400"),
    switches: ["--blood-chat"],
    prepare: async (scenarioDirectory) => {
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: STREAM_DELTA_MS,
        deltas: 400,
        corpus: "markdown",
      });
      logPath = codex.logPath;
      return codex.environment;
    },
    act: async (context) => {
      await useProvider(context, [agentId], "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agentId);
      await context.wait(3 * SECOND);
      const open = async () => {
        await context.evaluate(
          `window.openbot.openChatWindow(${json({ serverId: "local", agentId })}).then(() => null)`,
        );
        const page = await chatWindowPage(context, agentId);
        await page.locator("[data-chat-search-message]").last().waitFor();
        return page;
      };
      let chat = await open();
      const checks: MetricValues = {};
      const check = (name: string, passed: boolean) => {
        checks[`parity.${name}`] = passed ? 1 : 0;
      };
      check("wasmInBloodPage", (await chat.evaluate<string>(EMPTY_WASM)) === "compiled");
      check("wasmRefusedInStockPage", (await context.evaluate<string>(EMPTY_WASM)) === "refused");
      check("narrowBridge", await chat.evaluate<boolean>(`!("openbot" in window) && "bloodChat" in window`));

      const box = chat.locator("textarea");
      await box.fill("kept draft");
      await chat.close();
      await context.wait(SECOND);
      chat = await open();
      check("draftSurvivesReopen", (await chat.locator("textarea").inputValue()) === "kept draft");

      const users = () => chat.locator('article[data-author="user"]').filter({ hasText: "composed message" }).count();
      await chat.locator("textarea").fill("");
      await chat.locator("textarea").click();
      const session = await chat.context().newCDPSession(chat);
      await session.send("Input.imeSetComposition", { text: "composed message", selectionStart: 16, selectionEnd: 16 });
      await session.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 229,
      });
      await context.wait(SECOND);
      check("imeEnterDoesNotSend", (await users()) === 0);
      await session.send("Input.insertText", { text: "composed message" });

      await chat.keyboard.press("Enter");
      await chat.keyboard.press("Enter");
      await context.wait(2 * SECOND);
      check("doubleEnterSendsOnce", (await users()) === 1);
      check("draftClearedAfterReceipt", (await chat.locator("textarea").inputValue()) === "");

      const scroller = chat.locator(".conversation-scroll");
      const area = await scroller.boundingBox();
      if (!area) throw new Error("The chat window has no visible transcript.");
      await chat.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      const fromBottom = () => scroller.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
      await chat.mouse.wheel(0, -1_500);
      await context.wait(SECOND);
      checks["parity.debug.wheelPx"] = await fromBottom();
      check("wheelScrollsUpWhileStreaming", (await fromBottom()) > 1_000);
      const holds = async (during: () => Promise<void>) => {
        const before = await chat.evaluate<{ id: string; offset: number } | null>(ANCHOR);
        await during();
        const after = await chat.evaluate<{ id: string; offset: number } | null>(ANCHOR);
        return before !== null && after?.id === before.id && Math.abs(after.offset - before.offset) <= 2;
      };
      check("anchorWhileStreaming", await holds(() => context.wait(4 * SECOND)));
      await poll("the fake stream to end", 2 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 1);
      const first = () => chat.locator("[data-chat-search-message]").first().getAttribute("data-chat-search-message");
      const oldest = await first();
      await chat.evaluate(`document.querySelector(".conversation-scroll").scrollTop = 500`);
      await context.wait(SECOND);
      const before = await chat.evaluate<{ id: string; offset: number } | null>(
        `(() => { document.querySelector(".conversation-scroll").scrollTop = 390; return ${ANCHOR}; })()`,
      );
      await context.wait(3 * SECOND);
      const after = await chat.evaluate<number | null>(`(() => {
        const row = document.querySelector('[data-chat-search-message="${before?.id}"]');
        return row ? row.getBoundingClientRect().top - document.querySelector(".conversation-scroll").getBoundingClientRect().top : null;
      })()`);
      check("anchorOnOlderPage", before !== null && after !== null && Math.abs(after - before.offset) <= 2);
      check("olderPageLoaded", oldest !== (await first()));
      check(
        "accessibleNames",
        (await chat.getByRole("main", { name: "Conversation" }).count()) === 1 &&
          (await chat.getByRole("textbox", { name: "Message" }).count()) === 1,
      );
      await chat.screenshot({ path: join(dirname(logPath), "blood-chat.png") });
      context.logger.info(`screenshot ${join(dirname(logPath), "blood-chat.png")}`);
      const running = () => chat.evaluate<number>(RUNNING_ANIMATIONS);
      const toggle = chat.locator(HEARTBEAT_TOGGLE);
      check(
        "heartbeatOffByDefault",
        (await toggle.getAttribute("aria-pressed")) === "false" && (await running()) === 0,
      );
      await toggle.click();
      await context.wait(SECOND);
      check("heartbeatRunsWhenOn", (await running()) === 4);
      await chat.screenshot({ path: join(dirname(logPath), "blood-chat-heartbeat.png") });
      context.logger.info(`screenshot ${join(dirname(logPath), "blood-chat-heartbeat.png")}`);
      await chat.emulateMedia({ reducedMotion: "reduce" });
      check("heartbeatStillWithReducedMotion", (await running()) === 0);
      await chat.screenshot({ path: join(dirname(logPath), "blood-chat-reduced.png") });
      context.logger.info(`screenshot ${join(dirname(logPath), "blood-chat-reduced.png")}`);
      await chat.emulateMedia({ reducedMotion: "no-preference" });
      const report = async (state: "hidden" | "visible") => {
        await chat.evaluate(
          `(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "${state}" }); document.dispatchEvent(new Event("visibilitychange")); })()`,
        );
        await context.wait(SECOND);
      };
      await report("hidden");
      check("heartbeatStopsWhenHidden", (await running()) === 0);
      await report("visible");
      check("heartbeatResumesWhenShown", (await running()) === 4);
      const address = chat.url();
      await chat.evaluate(`location.search = "?agent=other"`);
      await context.wait(SECOND);
      check("navigationBlocked", chat.url() === address);
      context.record(checks);
      await chat.close().catch(() => undefined);
    },
  };
}

const MISSION_SHOTS = process.env.OPENBOT_BLOOD_SHOTS ?? "/tmp";

async function missionPage(context: ScenarioContext): Promise<Page> {
  const find = (): Page | undefined =>
    context.browser
      .contexts()
      .flatMap((browserContext) => browserContext.pages())
      .find((page) => page.url().includes("/blood-mission.html"));
  await poll("the mission window to open", 30 * SECOND, 500, async () => find() !== undefined);
  const page = find();
  if (!page) throw new Error("No mission window opened.");
  await page.locator(".ag").first().waitFor();
  return page;
}

async function writeTestLedger(root: string): Promise<void> {
  await mkdir(join(root, "items"), { recursive: true });
  const check = (description: string) => ({ kind: "manual", description });
  const item = (id: string, title: string, status: string, owner: string, channel: string) => ({
    id,
    title,
    status,
    owner,
    channel,
    blocker: null,
    updated_at: "2026-01-02T00:00:00Z",
    delivered_at: status === "delivered" ? "2026-01-02T00:00:00Z" : null,
    verify: [check("Two steps"), check("Live on staging"), check("Checked on a phone")],
    evidence: [{ at: "2026-01-02T00:00:00Z", actor: "Research", summary: "Checkout passed on the spare phone" }],
  });
  const items = [
    item("cp-open", "Checkout in two steps", "in_progress", "Research", "direct"),
    item("cp-unlinked", "Tide data is searchable", "open", "Nobody", "nowhere"),
    item("cp-done", "Offline notes keep every edit", "delivered", "Builder", "direct"),
  ];
  for (const value of items) await writeFile(join(root, "items", `${value.id}.json`), JSON.stringify(value));
  const passed = { status: "pass" };
  await writeFile(
    join(root, ".local-state.json"),
    JSON.stringify({ items: [{ id: "cp-open", checks: [passed, passed, { status: "pending" }] }] }),
  );
}

function bloodMission(): Scenario {
  let logPath = "";
  return {
    id: "s23-blood-mission",
    description: "Blood mission window: map from the real snapshot, channel and direct switching, a live turn, reload",
    seed: scaled("agents:1,messages:60,channels:1,channelMessages:80"),
    switches: ["--blood-mission"],
    prepare: async (scenarioDirectory) => {
      const ledger = join(scenarioDirectory, "ledger");
      await writeTestLedger(ledger);
      const codex = await writeFakeCodex(join(scenarioDirectory, "fake-codex"), {
        deltaMs: 100,
        deltas: 200,
        corpus: "markdown",
      });
      logPath = codex.logPath;
      return { ...codex.environment, CEO_PROMPTS_ROOT: ledger };
    },
    act: async (context) => {
      const agentId = "research";
      await useProvider(context, [agentId], "codex", PREFERRED_MODELS.codex);
      const mission = await missionPage(context);
      const errors: string[] = [];
      mission.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      mission.on("pageerror", (error) => errors.push(error.message));
      await mission.setViewportSize({ width: 1440, height: 900 });
      const failures: string[] = [];
      const check = (name: string, ok: boolean) => {
        context.logger.info(`${ok ? "PASS" : "FAIL"} ${name}`);
        if (!ok) failures.push(name);
      };
      const shot = (name: string) => mission.screenshot({ path: join(MISSION_SHOTS, `${name}.png`) });
      const heading = () => mission.locator(".chead h1").innerText();
      const messages = mission.locator("[data-chat-search-message]");
      const direct = mission.locator(`.ag[data-section="direct"][data-agent="${agentId}"]`);

      check("narrowBridge", await mission.evaluate<boolean>(`!("openbot" in window) && "bloodMission" in window`));
      check("calmByDefault", (await mission.evaluate<string>(`document.documentElement.dataset.heat ?? "0"`)) === "0");
      check("motionOffByDefault", await mission.evaluate<boolean>(`document.getAnimations().length === 0`));
      await poll("the channels on the map", 20 * SECOND, 500, async () => (await mission.locator(".org").count()) >= 3);
      await messages.first().waitFor();
      await shot("1-mission");

      await mission.locator("[data-server-hit]").click();
      check(
        "heartOpensServerStatus",
        await mission.evaluate<boolean>(`document.querySelector("#server").matches(":popover-open")`),
      );
      await mission.keyboard.press("Escape");

      const channels = mission.locator('.ch:not([data-section="direct"])');
      const names = await channels.locator("span").allInnerTexts();
      for (const index of [0, 1]) {
        await channels.nth(index).click();
        await poll(`channel ${index}`, 10 * SECOND, 250, async () => (await heading()).length > 0);
        await messages.first().waitFor();
        context.logger.info(`channel heading: ${await heading()}; rows ${await messages.count()}`);
        const shownName = await heading();
        check(`channel${index}Shown`, names.includes(shownName));
        await shot(`2-channel-${index}`);
      }
      await direct.click();
      await poll("the direct chat", 10 * SECOND, 250, async () => (await messages.count()) > 0);
      check("directShown", (await heading()) !== "");

      await mission.locator("textarea").fill("Summarise the launch plan.");
      await mission.keyboard.press("Enter");
      await poll(
        "Working on the endpoint",
        30 * SECOND,
        200,
        async () => (await direct.getAttribute("data-s")) === "working",
      );
      const timed = await direct.locator("[data-clock]").innerText();
      check("elapsedForSeenTurn", timed.length > 0);
      await shot("3-working");

      await mission.reload();
      await mission.evaluate(`document.body.setAttribute("data-timing", "")`);
      await mission.locator(".ag").first().waitFor();
      await poll(
        "Working after reload",
        15 * SECOND,
        200,
        async () => (await direct.getAttribute("data-s")) === "working",
      );
      check("noInventedElapsed", (await direct.locator("[data-clock]").innerText()) === "");
      check("draftClearedAfterSend", (await mission.locator("textarea").inputValue()) === "");

      await poll("the fake turn to end", 2 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 1);
      await poll(
        "Done on the endpoint",
        30 * SECOND,
        500,
        async () => (await direct.getAttribute("data-s")) !== "working",
      );
      context.logger.info(`endpoint after the turn: ${await direct.getAttribute("data-s")}`);
      await shot("4-done");

      const card = mission.locator(".dec", { hasText: "Which phone should I use?" });
      await direct.click();
      await mission.locator("textarea").fill("Check the checkout. [[ask]]");
      await mission.keyboard.press("Enter");
      await card.waitFor({ timeout: 30 * SECOND });
      await poll(
        "Needs you on the endpoint",
        20 * SECOND,
        200,
        async () => (await direct.getAttribute("data-s")) === "waiting",
      );
      await direct.click();
      check("poolFocusesHeading", await mission.evaluate<boolean>(`document.activeElement?.tagName === "H3"`));
      await shot("9-decision");
      check("sendNeedsAChoice", await card.locator("button.go").isDisabled());
      await card.getByText("Use the spare").click();
      await card.locator("button.go").click();
      await card.waitFor({ state: "detached", timeout: 30 * SECOND });
      check("decisionResolvedOnce", (await mission.locator(".dec", { hasText: "Which phone" }).count()) === 0);
      await poll(
        "Working after the answer",
        20 * SECOND,
        200,
        async () => (await direct.getAttribute("data-s")) === "working",
      );
      await poll("the answered turn to end", 2 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 2);

      await poll("the outcomes", 40 * SECOND, 500, async () => (await mission.locator(".oc").count()) >= 2);
      await mission.locator(".oc > button").first().click();
      check("checklistOpens", (await mission.locator(".oc .more li").count()) === 3);
      await shot("10-outcomes");
      await mission.locator("[data-outcomes] .seg button", { hasText: "Delivered" }).click();
      await mission.locator(".oc > button").first().click();
      check("deliveredEvidence", (await mission.locator(".oc .more").innerText()).includes("Checkout passed"));
      await mission.locator("[data-outcomes] .seg button", { hasText: "Open" }).click();

      await direct.click();
      const model = mission.locator('.comp select[aria-label="Model"]');
      check("modelPicker", (await model.isVisible()) && (await model.locator("option").count()) > 1);
      const stop = mission.locator("[data-stop]");
      await mission.locator("textarea").fill("Write the long report.");
      await mission.keyboard.press("Enter");
      await stop.waitFor({ timeout: 30 * SECOND });
      await mission
        .locator(".blockbar")
        .first()
        .waitFor({ timeout: 30 * SECOND });
      await stop.click();
      await stop.waitFor({ state: "hidden", timeout: 30 * SECOND });
      check("stopInterrupts", (await endedTurns(logPath)) >= 3);
      const copy = mission.locator(".blockbar button", { hasText: /^Copy$/ }).last();
      if ((await copy.count()) > 0) {
        await copy.click();
        await poll("the copy", 5 * SECOND, 100, async () =>
          mission.evaluate<boolean>(`[...document.querySelectorAll(".copy")].some((b) => b.textContent === "Copied")`),
        );
        check("codeCopies", true);
      } else check("codeCopies", false);
      check("tableCopy", (await mission.locator(".blockbar button", { hasText: "Copy CSV" }).count()) > 0);
      await shot("11-blocks");

      await mission.evaluate(
        `(() => { const data = new DataTransfer(); data.items.add(new File(["tide"], "tide.txt", { type: "text/plain" })); document.querySelector(".chat").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true })); })()`,
      );
      await mission.locator("[data-files] .file").waitFor({ timeout: 20 * SECOND });
      await mission.locator("textarea").fill("Read the file.");
      await mission.keyboard.press("Enter");
      await mission.locator("[data-rows] .files", { hasText: "tide.txt" }).waitFor({ timeout: 30 * SECOND });
      check("attachmentSent", (await mission.locator("[data-files] .file").count()) === 0);
      await poll("the attachment turn to end", 2 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 4);

      await mission.keyboard.press("Control+k");
      await mission.locator("dialog input").fill("launch plan");
      await mission
        .locator("[data-hits] button")
        .first()
        .waitFor({ timeout: 20 * SECOND });
      check("workspaceSearch", (await mission.locator("[data-hits] button").first().innerText()).includes("launch"));
      await shot("12-search");
      await mission.keyboard.press("Escape");
      await mission.keyboard.press("Control+f");
      await mission.locator("dialog input").fill("Summarise the launch");
      await mission
        .locator("[data-hits] button")
        .first()
        .waitFor({ timeout: 20 * SECOND });
      await mission.keyboard.press("Enter");
      await mission.locator("article[data-found]").waitFor({ timeout: 10 * SECOND });
      check("findJumps", (await mission.locator("article[data-found]").innerText()).includes("Summarise the launch"));
      await mission.locator("[data-latest]").click();

      await mission.locator("[data-drop]").click();
      check("serverStatusOpens", (await mission.locator("#server").innerText()).includes("working"));
      await mission.keyboard.press("Escape");
      await mission.locator("[data-menu]").click();
      await mission.locator("[data-motion]").click();
      await mission.keyboard.press("Escape");
      check("motionBeats", await mission.evaluate<boolean>(`document.getAnimations().length === 2`));
      await mission.evaluate(
        `(() => { window.__packets = []; new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) window.__packets.push(node.dataset.kind); }).observe(document.querySelector("[data-cells]"), { childList: true }); })()`,
      );
      await direct.click();
      await mission.locator("textarea").fill("Write the next report.");
      await context.wait(SECOND);
      await mission.keyboard.press("Enter");
      await poll("a packet", 30 * SECOND, 100, async () => mission.evaluate<boolean>(`window.__packets.length > 0`));
      check("packetOnEvent", true);
      await mission.emulateMedia({ reducedMotion: "reduce" });
      await context.wait(SECOND / 2);
      check("reducedMotionStill", await mission.evaluate<boolean>(`document.getAnimations().length === 0`));
      await mission.emulateMedia({ reducedMotion: "no-preference" });
      await poll("the report to end", 2 * MINUTE, SECOND, async () => (await endedTurns(logPath)) >= 5);
      context.logger.info(`packets: ${await mission.evaluate<string>(`window.__packets.join(",")`)}`);
      check(
        "boundedPackets",
        await mission.evaluate<boolean>(`document.querySelectorAll("[data-cells] .cell").length <= 6`),
      );
      for (const [name, key] of [
        ["blood:map-status", "redraw"],
        ["blood:map-paint", "paint"],
      ]) {
        const timing = await mission.evaluate<{ count: number; median: number; p95: number; max: number }>(
          `(() => { const all = performance.getEntriesByName("${name}").map((e) => e.duration).sort((a, b) => a - b); return { count: all.length, median: all[Math.floor(all.length / 2)], p95: all[Math.floor(all.length * 0.95)], max: all.at(-1) }; })()`,
        );
        context.logger.info(`map ${key} ms: ${JSON.stringify(timing)}`);
        context.record({
          [`blood.mission.${key}MedianMs`]: timing.median,
          [`blood.mission.${key}P95Ms`]: timing.p95,
        });
      }
      await mission.locator("[data-menu]").click();
      await mission.locator("[data-motion]").click();
      check("motionStops", await mission.evaluate<boolean>(`document.getAnimations().length === 0`));
      await mission.locator('[data-theme-choice="light"]').click();
      await mission.reload();
      await mission.locator(".ag").first().waitFor();
      check(
        "themeSurvivesReload",
        (await mission.evaluate<string>(`document.documentElement.style.colorScheme`)) === "light",
      );
      await mission.locator("[data-menu]").click();
      await shot("14-menu");
      await mission.locator('[data-theme-choice="dark"]').click();
      await mission.keyboard.press("Escape");

      await mission.locator('[data-lay="focus"]').click();
      await context.wait(SECOND);
      await shot("5-focus");
      await mission.locator('[data-lay="overview"]').click();
      await context.wait(SECOND);
      await shot("6-overview");
      await mission.locator('[data-lay="mission"]').click();
      await shot("13-dark");
      await mission.evaluate(`document.documentElement.style.colorScheme = "light"`);
      await context.wait(SECOND);
      await shot("7-light");
      await mission.evaluate(`document.documentElement.style.colorScheme = "dark"`);
      await mission.setViewportSize({ width: 1000, height: 800 });
      await context.wait(SECOND);
      await mission.evaluate(`document.body.setAttribute("data-drawer", "")`);
      await context.wait(SECOND);
      await shot("16-drawer");
      await mission.locator("[data-close]").click();
      check("drawerCloses", !(await mission.locator(".side").isVisible()));
      await mission.locator('.ag[data-section="direct"]').first().focus();
      await mission.keyboard.press("Enter");
      check("keyboardOpensEndpoint", (await heading()) !== "");
      const task = await context.evaluate<{ id: string }>(
        `window.openbot.agent.startTask(${json({ agentId: "research", text: "Side check." })})`,
      );
      await mission.locator('.ag[data-section="direct"]').nth(1).click();
      const threads = mission.locator('[data-head] select[aria-label="Thread"]');
      await poll("the side thread in the list", 30 * SECOND, 250, async () =>
        (await threads.locator("option").evaluateAll((all) => all.map((one) => one.getAttribute("value")))).includes(
          task.id,
        ),
      );
      await threads.selectOption(task.id);
      await poll("the side thread", 30 * SECOND, 250, async () =>
        (await mission.locator("[data-chat-search-message]").allInnerTexts()).join().includes("Side check."),
      );
      check("sideThreadHidesModel", !(await mission.locator('.comp select[aria-label="Model"]').isVisible()));
      await shot("17-side-thread");
      await mission.locator('.ch:not([data-section="direct"])').first().click();
      const stopButton = mission.locator("[data-stop]");
      await mission.locator("textarea").fill("See https://openbot.run/docs and report.");
      await mission.keyboard.press("Enter");
      await stopButton.waitFor({ timeout: 30 * SECOND });
      await shot("18-channel-stop");
      await stopButton.click();
      await poll("the channel turn to stop", 15 * SECOND, 250, async () => !(await stopButton.isVisible()));
      check("channelStop", true);
      await mission.locator('[data-chat-search-message] a[href*="openbot.run"]').last().click();
      await context.wait(2 * SECOND);
      await mission.setViewportSize({ width: 600, height: 800 });
      await context.wait(SECOND);
      await shot("8-narrow");
      check("noPageErrors", errors.length === 0);
      if (errors.length) context.logger.warn(errors.slice(0, 5).join("\n"));
      if (failures.length) throw new Error(`Blood mission checks failed: ${failures.join(", ")}`);
      context.record({ "blood.mission.checksFailed": failures.length });
    },
  };
}

export const SCENARIOS: Scenario[] = [
  bloodChatParity(),
  bloodChat("stock"),
  bloodChat("blood"),
  bloodChat("pulse"),
  bloodChat("still"),
  bloodChat("motion"),
  bloodMission(),
  {
    id: "s0-smoke",
    description: "Harness check: showcase seed, idle 20 s",
    seed: SHOWCASE,
    act: idle(20 * SECOND),
    settleMs: 3 * SECOND,
  },
  {
    id: "s1-cold-empty",
    description: "Cold start on an empty profile, idle 2 min",
    seed: { kind: "empty" },
    act: idle(2 * MINUTE),
  },
  {
    id: "s2-idle-visible",
    description: "Showcase seed, window visible, idle 5 min",
    seed: SHOWCASE,
    act: idle(5 * MINUTE),
  },
  {
    id: "s2-idle-closed",
    description: "Showcase seed, window closed (app keeps running), idle 5 min",
    seed: SHOWCASE,
    act: async (context) => {
      await mainWindowCall(context, "close");
      await context.wait(5 * MINUTE);
    },
  },
  {
    id: "s2-idle-minimized",
    description: "Showcase seed, window minimized, idle 5 min",
    seed: SHOWCASE,
    act: async (context) => {
      await mainWindowCall(context, "minimize");
      await context.wait(5 * MINUTE);
    },
  },
  idleHundred("visible"),
  idleHundred("closed"),
  idleHundred("minimized"),
  idleHundred("blurred"),
  streamAgents(1),
  streamAgents(5),
  streamAgents(20),
  sendLatency(),
  fakeStream({
    id: "s15-stream-long-md",
    description: `One agent streams ${LONG_STREAM_DELTAS} Markdown deltas (headings, a table, 8 code blocks), chat open`,
    agents: 1,
    seed: scaled("agents:1,messages:20"),
    deltas: LONG_STREAM_DELTAS,
    corpus: "markdown",
    reasoning: true,
    commands: true,
  }),
  fakeStream({
    id: "s17-steps-background",
    description: `${BACKGROUND_STEP_AGENTS} agents run ${BACKGROUND_STEP_COMMANDS} commands each while the tool-heavy chat of another agent is open`,
    agents: BACKGROUND_STEP_AGENTS,
    seed: scaled(`agents:${BACKGROUND_STEP_AGENTS + 1},messages:300,tools:20`),
    deltas: STREAM_DELTAS,
    commands: BACKGROUND_STEP_COMMANDS,
    before: (context) => openAgent(context, scaleAgent(BACKGROUND_STEP_AGENTS + 1)),
  }),
  fakeStream({
    id: "s16-switch-md",
    description: `${MARKDOWN_SWITCH_AGENTS} agents stream ${MARKDOWN_SWITCH_DELTAS} Markdown deltas each, then ${SWITCH_COUNT} chat switches; probes cover the switches only`,
    agents: MARKDOWN_SWITCH_AGENTS,
    seed: scaled(`agents:${MARKDOWN_SWITCH_AGENTS},messages:20`),
    deltas: MARKDOWN_SWITCH_DELTAS,
    corpus: "markdown",
    after: async (context, agents) => {
      await context.wait(2 * SECOND);
      await context.evaluate("window.__openbotPerfProbes?.reset()");
      if (context.inspector) await context.inspector.evaluate("globalThis.__openbotPerfProbes?.reset()");
      await context.evaluate(SWITCH_LONG_TASKS_START);
      const started = Date.now();
      for (let index = 0; index < SWITCH_COUNT; index += 1) {
        await openAgent(context, agents[(index + 1) % agents.length] ?? "chief");
        await context.wait(SECOND);
      }
      const longTasks = await context.evaluate<{ count: number; ms: number }>(SWITCH_LONG_TASKS_STOP);
      context.record({
        "switch.count": SWITCH_COUNT,
        "switch.ms": Date.now() - started,
        "switch.longTasks": longTasks.count,
        "switch.longTaskMs": Math.round(longTasks.ms),
      });
    },
  }),
  fakeStream({
    id: "s15-stream-hidden",
    description: `5 agents stream ${STREAM_DELTAS} deltas each while the main window is hidden`,
    agents: 5,
    seed: scaled("agents:5,messages:20"),
    deltas: STREAM_DELTAS,
    windowLag: false,
    before: (context) => mainWindowCall(context, "hide"),
    after: (context) => mainWindowCall(context, "show"),
  }),
  streamChatWindow(),
  fakeStream({
    id: "s15-stream-typing",
    description: `20 agents stream ${STREAM_DELTAS} deltas each while text is typed into the open chat composer`,
    agents: 20,
    seed: scaled("agents:20,messages:200"),
    deltas: STREAM_DELTAS,
    during: (context, _agents, streaming) => typeWhileStreaming(context, streaming),
  }),
  fakeStream({
    id: "s15-stream-scroll",
    description: `20 agents stream ${STREAM_DELTAS} deltas each while the open chat scrolls up and down with the mouse wheel`,
    agents: 20,
    seed: scaled("agents:20,messages:200"),
    deltas: STREAM_DELTAS,
    during: async (context, _agents, streaming) => ({
      "scroll.wheelSteps": await wheelOver(context, CHAT_SCROLL, streaming, Number.POSITIVE_INFINITY),
    }),
  }),
  {
    id: "s16-switch-100",
    description: `100 agents, ${SWITCH_COUNT} chat switches with 1 s between them`,
    seed: HUNDRED_AGENTS,
    act: async (context) => {
      const started = Date.now();
      for (let index = 0; index < SWITCH_COUNT; index += 1) {
        await openAgent(context, scaleAgent(((index * SWITCH_STRIDE) % SCALED_HUNDRED) + 1));
        await context.wait(SECOND);
      }
      context.record({ "switch.count": SWITCH_COUNT, "switch.ms": Date.now() - started });
      await context.wait(5 * SECOND);
    },
  },
  staticSwitch(0),
  staticSwitch(STATIC_SWITCH_IMAGES),
  {
    id: "s16-sidebar-100",
    description: "100 agents, change the sidebar filter 15 times, then scroll the sidebar up and down",
    seed: HUNDRED_AGENTS,
    act: async (context) => {
      const filterChanges = await filterSidebar(context);
      await context.wait(SECOND);
      const wheelSteps = await wheelOver(context, SIDEBAR_LIST, () => true, SIDEBAR_WHEEL_STEPS);
      context.record({ "sidebar.filterChanges": filterChanges, "sidebar.wheelSteps": wheelSteps });
      await context.wait(5 * SECOND);
    },
  },
  {
    id: "s3-scaled-small",
    description: "Startup with 10 agents x 200 messages, idle 1 min",
    seed: scaled("agents:10,messages:200"),
    act: idle(MINUTE),
  },
  {
    id: "s3-scaled-large",
    description: "Startup with 50 agents x 2,000 messages and 5 channels x 1,000 messages, idle 1 min",
    seed: scaled("agents:50,messages:2000,channels:5,channelMessages:1000"),
    act: idle(MINUTE),
    snapshots: true,
  },
  {
    id: "s2-idle-long-chat",
    description: "Open a 2,000-message chat, then idle 2 min with the window visible",
    seed: scaled("agents:10,messages:2000"),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(10 * SECOND);
      await context.wait(2 * MINUTE);
    },
  },
  {
    id: "s4-long-chat",
    description: "Open a 2,000-message chat, scroll to the top and back, then switch across 10 agents",
    seed: scaled("agents:10,messages:2000"),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      context.record({ "scroll.steps": await scrollThroughHistory(context) });
      for (let index = 2; index <= 10; index += 1) {
        await openAgent(context, scaleAgent(index));
        await context.wait(1_500);
      }
      await openAgent(context, scaleAgent(1));
      await context.wait(5 * SECOND);
    },
    snapshots: true,
  },
  newAgentPage(),
  accessibilityClick(40),
  accessibilityClick(2_000),
  {
    id: "s19-scroll-cpu",
    description: `Open a 400-message chat and scroll it ${SCROLL_CPU_WHEEL_STEPS} wheel steps up and down; CPU of each process kind while it scrolls`,
    seed: scaled("agents:2,messages:400"),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(5 * SECOND);
      let lag: MetricValues = {};
      const cpu = await measureProcessCpu(context, "scroll", async () => {
        lag = await measureWindowLag(context, "scroll", () =>
          wheelOver(context, CHAT_SCROLL, () => true, SCROLL_CPU_WHEEL_STEPS),
        );
      });
      context.record({ ...lag, ...cpu });
      await context.wait(5 * SECOND);
    },
  },
  toolChat({ size: "small", messages: 60, steps: false }),
  toolChat({ size: "small", messages: 60, steps: true }),
  toolChat({ size: "large", messages: 400, steps: false }),
  toolChat({ size: "large", messages: 400, steps: true }),
  toolChat({ size: "huge", messages: 40, steps: false, tools: HUGE_TOOL_STEPS, outputLines: HUGE_OUTPUT_LINES }),
  toolChat({ size: "huge", messages: 40, steps: true, tools: HUGE_TOOL_STEPS, outputLines: HUGE_OUTPUT_LINES }),
  longChatReturn(),
  streaming("claude"),
  streaming("opencode"),
  streaming("grok"),
  parallel("claude", 3),
  parallel("claude", 5),
  parallel("opencode", 5),
  parallel("grok", 5),
  {
    id: "s7-release-claude",
    description: "5 claude agents run one turn each, then idle 11 min (the idle release is 10 min)",
    seed: scaled("agents:5,messages:20"),
    act: async (context) => {
      const agents = Array.from({ length: 5 }, (_, index) => scaleAgent(index + 1));
      await useProvider(context, agents, "claude");
      await runTurns(context, agents, SHORT_REPLY_PROMPT);
      await context.wait(11 * MINUTE);
    },
  },
  {
    id: "s8-soak",
    description: "20 claude turns on one agent with an agent switch between turns",
    seed: scaled("agents:2,messages:50"),
    act: async (context) => {
      const [first, second] = [scaleAgent(1), scaleAgent(2)];
      await useProvider(context, [first], "claude");
      const settledHeaps = async (): Promise<MetricValues> => {
        await context.inspector?.collectGarbage();
        const heap = await context.inspector?.readHeap();
        const renderer = await context.evaluate<number>(
          "(performance.memory ? performance.memory.usedJSHeapSize : 0) / 1048576",
        );
        return { main: heap?.heapUsedMb ?? 0, renderer: Math.round(renderer * 10) / 10 };
      };
      let failed = 0;
      let firstHeaps: MetricValues | null = null;
      for (let turn = 1; turn <= 20; turn += 1) {
        await openAgent(context, first);
        await runTurns(context, [first], SHORT_REPLY_PROMPT);
        failed += (await lastReply(context, first)).completed ? 0 : 1;
        await openAgent(context, second);
        await context.wait(SECOND);
        if (turn === 1) firstHeaps = await settledHeaps();
      }
      const lastHeaps = await settledHeaps();
      context.record({
        "turns.failed": failed,
        "soak.heap.main.first": firstHeaps?.main ?? 0,
        "soak.heap.main.last": lastHeaps.main ?? 0,
        "soak.heap.renderer.first": firstHeaps?.renderer ?? 0,
        "soak.heap.renderer.last": lastHeaps.renderer ?? 0,
      });
    },
    snapshots: true,
  },
  {
    id: "s9-channel",
    description: "A channel with 3 member agents, one claude task each, channel open",
    seed: SHOWCASE,
    act: async (context) => {
      interface ListedChannel {
        id: string;
        name: string;
        members: { agentId: string }[];
        activeTasks: number;
      }
      const channels = await context.evaluate<ListedChannel[]>("window.openbot.agent.listChannels()");
      const channel = channels.find((one) => one.members.length >= 3);
      if (!channel) throw new Error("The showcase seed has no channel with 3 members.");
      const members = channel.members.slice(0, 3).map((member) => member.agentId);
      await useProvider(context, members, "claude");
      await openChannel(context, channel.name);
      const started = Date.now();
      for (const agentId of members) {
        const command = {
          type: "send",
          operationId: crypto.randomUUID(),
          channelId: channel.id,
          text: SHORT_REPLY_PROMPT,
          recipientAgentId: agentId,
          replyToMessageId: null,
          attachmentDraftIds: [],
        };
        await context.evaluate(`window.openbot.agent.channelCommand(${json(command)}).then(() => null)`);
      }
      const activeTasks = (): Promise<number> =>
        context.evaluate<number>(
          `window.openbot.agent.listChannels().then((all) => all.find((one) => one.id === ${json(channel.id)})?.activeTasks ?? 0)`,
        );
      await poll("the channel tasks to start", MINUTE, SECOND, async () => (await activeTasks()) > 0);
      await poll(
        "the channel tasks to finish",
        3 * TURN_TIMEOUT_MS,
        2 * SECOND,
        async () => (await activeTasks()) === 0,
      );
      context.record({ "turns.ms": Date.now() - started });
      await context.wait(30 * SECOND);
    },
  },
  browserTabs(1),
  browserTabs(5),
  browserTabs(25),
  manyAgents(20, 6),
  manyAgents(100, 30),
  {
    id: "s11-computer-use",
    description: "Computer Use state read (starts the driver when permitted), idle 2 min",
    seed: SHOWCASE,
    act: async (context) => {
      const state = await context.evaluate<{ status: string }>("window.openbot.computerUse.getState()");
      context.logger.info(`Computer Use: ${state.status}`);
      context.record({ "computerUse.ready": state.status === "ready" ? 1 : 0 });
      await context.wait(2 * MINUTE);
    },
  },
  {
    id: "s12-island-off",
    description: "Showcase seed, Dynamic Island turned off, idle 2 min (compare with s12-island-on)",
    seed: SHOWCASE,
    act: async (context) => {
      const preference = await context.evaluate<DynamicIslandPreference>(
        "window.openbot.dynamicIsland.getPreference()",
      );
      await context.evaluate(
        `window.openbot.dynamicIsland.setPreference(${json({ ...preference, enabled: false })}).then(() => null)`,
      );
      await context.wait(2 * MINUTE);
    },
  },
  {
    id: "s12-island-on",
    description: "Showcase seed, Dynamic Island on (the default), idle 2 min",
    seed: SHOWCASE,
    act: idle(2 * MINUTE),
  },
  {
    id: "s13-images",
    description: "A chat with 20 attached 2400x1600 images, scrolled through",
    seed: scaled("agents:1,messages:40,attachments:20"),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(3 * SECOND);
      context.record({ "scroll.steps": await scrollThroughHistory(context) });
      await context.wait(10 * SECOND);
    },
  },
];
