import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  type AgentEvent,
  type AgentPlacement,
  type AgentReportingChange,
  type AgentReportingLine,
  parseAgentReportingChanges,
} from "@openbot/contracts/ipc";
import { plugin } from "bun";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentService as AgentServiceType } from "../src/backend/agent-service";
import type { OpenBotDatabase as OpenBotDatabaseType } from "../src/backend/openbot-database";

const OUT = resolve(import.meta.dirname, "../.openbot-build/obip005/slice1");
const HOST_VERSION = "0.0.0-e2e";
const STEP_DEADLINE_MS = 30_000;

const root = await mkdtemp(join(tmpdir(), "openbot-agent-reporting-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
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
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      appendFileSync(LOG, JSON.stringify({ turnId, text }) + "\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      return setTimeout(() => {
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 20);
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
    }
    newline = buffer.indexOf("\\n");
  }
});
`;
await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
const { planReportingSave, resolvePlacements } = await import("../src/backend/agent/reporting-lines");

plugin({
  name: "agent-reporting-electron-boundary",
  setup(build) {
    class Inert {}
    build.module("electron", () => ({
      loader: "object",
      exports: {
        app: { getPath: () => tmpdir(), getVersion: () => HOST_VERSION, isPackaged: false, on: () => undefined },
        BrowserWindow: Object.assign(class extends Inert {}, { getAllWindows: () => [] }),
        MessageChannelMain: class extends Inert {},
        Notification: Object.assign(class extends Inert {}, { isSupported: () => false }),
        clipboard: {},
        dialog: {},
        ipcMain: { handle: () => undefined, removeHandler: () => undefined, on: () => undefined },
        nativeImage: {},
        net: {},
        powerMonitor: { on: () => undefined },
        safeStorage: { isEncryptionAvailable: () => false },
        screen: {},
        session: {},
        shell: { openExternal: async () => undefined },
        systemPreferences: {},
        webContents: { getAllWebContents: () => [] },
      },
    }));
  },
});

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; findings: string[]; unverified: string[]; steps: Step[] } = {
  passed: false,
  findings: [],
  unverified: [
    "A real provider. A fake Codex app-server answers each turn.",
    "The Team API. Part B of this check, in slice 2, covers the joined-server routes.",
    "The import of an agent archive. It creates its agent through createAgentProfile, which this check covers.",
  ],
  steps: [],
};

async function step<T>(
  name: string,
  run: () => Promise<T>,
  summarize: (value: T) => unknown = (value) => value,
): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error(`No result within ${STEP_DEADLINE_MS} ms.`)), STEP_DEADLINE_MS);
      }),
    ]);
    report.steps.push({ name, passed: true, detail: summarize(value) });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

const unused = () => Effect.die(new Error("Not used by this check."));
const agentBrowser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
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

interface Host {
  database: OpenBotDatabaseType;
  agents: AgentServiceType;
  sidebar: InstanceType<typeof SidebarLayoutStore>;
  store: InstanceType<typeof AgentStore>;
  events: AgentEvent[];
  saves: number;
}

let host: Host | null = null;

async function startHost(): Promise<Host> {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  await runCauseEffect(sidebar.initialize());
  const agents = new AgentService({
    store,
    mailbox,
    browser: agentBrowser,
    sidebarLayout: sidebar,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    timezone: () => "UTC",
  });
  const events: AgentEvent[] = [];
  agents.on("event", (event) => events.push(event));
  await runCauseEffect(agents.initialize());
  const started: Host = { database, agents, sidebar, store, events, saves: 0 };
  const write = store.setReportingLinks.bind(store);
  store.setReportingLinks = (writes) => {
    started.saves += 1;
    write(writes);
  };
  return started;
}

async function stopHost(): Promise<void> {
  if (!host) return;
  const stopping = host;
  host = null;
  await runCauseEffect(stopping.agents.stop()).catch(() => undefined);
  stopping.database.close();
}

function current(): Host {
  assert.ok(host, "The host is not running.");
  return host;
}

const ids: Record<string, string> = {};

function id(name: string): string {
  const value = ids[name];
  assert.ok(value, `No agent named ${name}.`);
  return value;
}

function hostile(link: string | null): { reportsToAgentId: string | null; reports_to_agent_id: string | null } {
  return { reportsToAgentId: link, reports_to_agent_id: link };
}

const TOP: AgentPlacement = { kind: "top" };
const NONE: AgentPlacement = { kind: "unplaced" };
const under = (managerId: string): AgentPlacement => ({ kind: "under", managerId });

function placements(): Map<string, AgentPlacement> {
  return new Map(
    current()
      .agents.readReportingLines()
      .lines.map((line) => [line.agentId, line.placement]),
  );
}

function snapshotOf(lines: AgentReportingLine[]): string {
  return JSON.stringify([...lines].sort((a, b) => a.agentId.localeCompare(b.agentId)));
}

function save(changes: AgentReportingChange[]) {
  return current().agents.saveReportingLines({ changes });
}

async function refuses(run: () => unknown, label: string): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`${label} did not refuse.`);
}

const NAMES = ["Vladislava", "Aoife", "Nadia", "Mikhail", "Milena", "Sofia", "Viktor", "Declan"] as const;
const BOSS: Record<(typeof NAMES)[number], (typeof NAMES)[number] | null> = {
  Vladislava: null,
  Aoife: "Vladislava",
  Nadia: "Vladislava",
  Mikhail: "Aoife",
  Milena: "Aoife",
  Sofia: "Aoife",
  Viktor: "Aoife",
  Declan: "Nadia",
};

try {
  host = await startHost();

  await step(
    "setup: eight synthetic agents start unplaced",
    async () => {
      for (const name of NAMES) {
        const agent = await runCauseEffect(
          current().agents.createAgentProfile({
            name,
            description: `${name} test agent.`,
            avatarSeed: name.toLowerCase(),
            avatarHue: null,
          }),
        );
        ids[name] = agent.id;
      }
      const read = placements();
      for (const name of NAMES) assert.deepEqual(read.get(id(name)), NONE, `${name} did not start unplaced.`);
      assert.equal(read.size, NAMES.length);
      return { agents: NAMES.length };
    },
    (value) => value,
  );

  const changesForChart = (): AgentReportingChange[] =>
    NAMES.map((name) => {
      const boss = BOSS[name];
      return { agentId: id(name), expected: NONE, next: boss === null ? TOP : under(id(boss)) };
    });

  const before = new Map<string, string | null>();
  await step("save: the eight line chart saves in one batch and changes no updatedAt and no event", async () => {
    for (const agent of current().agents.listAgents()) before.set(agent.id, agent.updatedAt);
    const events = current().events.length;
    const result = save(changesForChart());
    assert.equal(result.status, "saved");
    const read = placements();
    for (const name of NAMES) {
      const boss = BOSS[name];
      assert.deepEqual(read.get(id(name)), boss === null ? TOP : under(id(boss)), name);
    }
    for (const agent of current().agents.listAgents()) {
      assert.equal(agent.updatedAt, before.get(agent.id), "The save changed updatedAt.");
    }
    assert.equal(current().events.length, events, "The save sent an agent event.");
    return { status: result.status, lines: result.lines.length, events: current().events.length - events };
  });

  await step("read: no agent list or event carries the link", async () => {
    const listed = JSON.stringify(current().agents.listAgents());
    assert.ok(!listed.includes("reportsTo"), "listAgents carries the link.");
    assert.ok(!JSON.stringify(current().events).includes("reportsTo"), "An event carries the link.");
    const rows = current().database.listAgents();
    assert.equal(
      rows.filter((row) => "reportsToAgentId" in row).length,
      NAMES.length,
      "The roster rows lack the link.",
    );
    return { listAgentsLeak: false, storedRows: rows.length };
  });

  await step("restart: the chart reads back the same", async () => {
    const written = snapshotOf(current().agents.readReportingLines().lines);
    await stopHost();
    host = await startHost();
    assert.equal(snapshotOf(current().agents.readReportingLines().lines), written);
    for (const agent of current().agents.listAgents()) assert.equal(agent.updatedAt, before.get(agent.id));
    return { lines: NAMES.length };
  });

  await step("profile saves keep the link: title change, update, and an old style full draft", async () => {
    const chart = snapshotOf(current().agents.readReportingLines().lines);
    const sofia = current()
      .agents.listAgents()
      .find((agent) => agent.id === ids.Sofia);
    assert.ok(sofia);
    await runCauseEffect(current().agents.updateAgent({ agentId: sofia.id, title: "Reviewer" }));
    assert.equal(snapshotOf(current().agents.readReportingLines().lines), chart, "A title update moved the link.");
    await runCauseEffect(
      current().agents.saveProfile(
        {
          operationId: "profile-save-1",
          agentId: sofia.id,
          draft: {
            name: sofia.name,
            title: "Lead reviewer",
            description: "Sofia test agent, edited.",
            avatarSeed: sofia.avatarSeed,
            avatarHue: null,
            sectionId: null,
          },
        },
        current().sidebar,
      ),
    );
    assert.equal(snapshotOf(current().agents.readReportingLines().lines), chart, "A profile save moved the link.");
    await runCauseEffect(
      current().agents.saveProfile(
        {
          operationId: "profile-save-2",
          agentId: sofia.id,
          draft: {
            name: sofia.name,
            title: "Lead reviewer",
            description: "Sofia test agent, edited twice.",
            avatarSeed: sofia.avatarSeed,
            avatarHue: null,
            sectionId: null,
            ...hostile(null),
          },
        },
        current().sidebar,
      ),
    );
    assert.equal(
      snapshotOf(current().agents.readReportingLines().lines),
      chart,
      "A draft with the field moved the link.",
    );
    return { kept: true };
  });

  await step("rejects: self link, loop, unknown manager and unknown agent change nothing", async () => {
    const chart = snapshotOf(current().agents.readReportingLines().lines);
    const saves = current().saves;
    const valid: AgentReportingChange = {
      agentId: id("Viktor"),
      expected: under(id("Aoife")),
      next: under(id("Nadia")),
    };
    const bad: Record<string, AgentReportingChange> = {
      self: { agentId: id("Milena"), expected: under(id("Aoife")), next: under(id("Milena")) },
      loop: {
        agentId: id("Aoife"),
        expected: under(id("Vladislava")),
        next: under(id("Mikhail")),
      },
      unknownManager: {
        agentId: id("Milena"),
        expected: under(id("Aoife")),
        next: under("agent-missing"),
      },
      unknownAgent: { agentId: "agent-missing", expected: NONE, next: TOP },
    };
    const messages: Record<string, string> = {};
    for (const [label, change] of Object.entries(bad)) {
      messages[label] = await refuses(() => save([valid, change]), label);
      assert.ok(!messages[label]?.includes("agent-missing"), `${label} echoed an id.`);
      assert.equal(snapshotOf(current().agents.readReportingLines().lines), chart, `${label} wrote part of the batch.`);
    }
    assert.equal(current().saves, saves, "A rejected batch reached the store.");
    return messages;
  });

  await step("conflict: a stale expected placement rejects the whole batch with the current chart", async () => {
    const chart = snapshotOf(current().agents.readReportingLines().lines);
    const result = save([
      { agentId: id("Viktor"), expected: under(id("Aoife")), next: under(id("Nadia")) },
      { agentId: id("Milena"), expected: under(id("Nadia")), next: TOP },
    ]);
    assert.equal(result.status, "conflict");
    assert.equal(snapshotOf(result.lines), chart);
    assert.equal(snapshotOf(current().agents.readReportingLines().lines), chart, "A conflict wrote.");
    return { status: result.status };
  });

  await step("replay: the same batch twice writes once", async () => {
    const batch: AgentReportingChange[] = [
      { agentId: id("Viktor"), expected: under(id("Aoife")), next: under(id("Nadia")) },
    ];
    const first = save(batch);
    assert.equal(first.status, "saved");
    const saves = current().saves;
    const second = save(batch);
    assert.equal(second.status, "saved");
    assert.equal(current().saves, saves, "The replay wrote again.");
    assert.deepEqual(placements().get(id("Viktor")), under(id("Nadia")));
    const back = save([{ agentId: id("Viktor"), expected: under(id("Nadia")), next: under(id("Aoife")) }]);
    assert.equal(back.status, "saved");
    return { writesForReplay: 0 };
  });

  await step("delete: the boss goes, the reports read unplaced, and a save with that expectation works", async () => {
    await runCauseEffect(current().agents.deleteAgent(id("Aoife")));
    const read = placements();
    assert.equal(read.has(id("Aoife")), false);
    for (const name of ["Mikhail", "Milena", "Sofia", "Viktor"]) {
      assert.deepEqual(read.get(id(name)), NONE, `${name} did not read unplaced.`);
    }
    const stored = current()
      .database.listAgents()
      .find((row) => row.id === ids.Mikhail);
    assert.ok(stored && "reportsToAgentId" in stored, "The dangling link was removed behind the reader.");
    const result = save([{ agentId: id("Mikhail"), expected: NONE, next: under(id("Nadia")) }]);
    assert.equal(result.status, "saved");
    assert.deepEqual(placements().get(id("Mikhail")), under(id("Nadia")));
    return { reports: 4 };
  });

  await step("duplicate: a copy starts unplaced and the source keeps its place", async () => {
    const source = id("Declan");
    const copied = await runCauseEffect(current().agents.duplicateAgent(source, randomUUID()));
    await runCauseEffect(current().agents.commitAgentDuplication(copied.id, current().sidebar.getSnapshot()));
    const read = placements();
    assert.deepEqual(read.get(copied.id), NONE);
    assert.deepEqual(read.get(source), under(id("Nadia")));
    return { copyPlacement: read.get(copied.id) };
  });

  await step("injection: create, create profile, update and profile drafts cannot set the link", async () => {
    const created = await runCauseEffect(
      current().agents.createAgentProfile({
        name: "Injected",
        description: "Injected test agent.",
        avatarSeed: "injected",
        avatarHue: null,
        ...hostile(id("Nadia")),
      }),
    );
    assert.deepEqual(placements().get(created.id), NONE);
    const viktor = id("Viktor");
    const chart = snapshotOf(current().agents.readReportingLines().lines);
    await runCauseEffect(current().agents.updateAgent({ agentId: viktor, title: "Edited", ...hostile(id("Nadia")) }));
    await runCauseEffect(current().agents.updateAgent({ agentId: viktor, ...hostile(null) }));
    assert.equal(snapshotOf(current().agents.readReportingLines().lines), chart, "A generic update moved the link.");
    assert.ok(!JSON.stringify(current().agents.listAgents()).includes("reportsTo"));
    return { created: placements().get(created.id) };
  });

  await step("corrupt data: a loop, a self link and a dangling link read unplaced", async () => {
    const store = current().store;
    const links = new Map<string, string | null | undefined>([
      [id("Mikhail"), id("Milena")],
      [id("Milena"), id("Sofia")],
      [id("Sofia"), id("Mikhail")],
      [id("Viktor"), id("Viktor")],
      [id("Declan"), "agent-gone"],
    ]);
    const previous = store.reportingLinks();
    store.setReportingLinks(links);
    const read = placements();
    for (const name of ["Mikhail", "Milena", "Sofia", "Viktor", "Declan"]) {
      assert.deepEqual(read.get(id(name)), NONE, `${name} did not read unplaced.`);
    }
    assert.deepEqual(read.get(id("Nadia")), under(id("Vladislava")));
    const restored = new Map<string, string | null | undefined>();
    for (const linked of links.keys()) restored.set(linked, previous.get(linked));
    store.setReportingLinks(restored);
    return { loopMembers: 3 };
  });

  await step("rules: a long chain, a long loop and a wide batch stay bounded", async () => {
    const many = Array.from({ length: 5000 }, (_, index) => `n${index}`);
    const chain = new Map<string, string | null>(many.map((id, index) => [id, index === 0 ? null : `n${index - 1}`]));
    const started = performance.now();
    const read = resolvePlacements(many, chain);
    assert.deepEqual(read.get("n4999"), under("n4998"));
    const ring = new Map<string, string | null>(many.map((id, index) => [id, `n${(index + 1) % many.length}`]));
    const loop = resolvePlacements(many, ring);
    assert.ok([...loop.values()].every((placement) => placement.kind === "unplaced"));
    const plan = planReportingSave(many, chain, [{ agentId: "n0", expected: TOP, next: under("n4999") }]);
    assert.equal(plan.kind, "invalid");
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 2000, `The rules took ${Math.round(elapsed)} ms.`);
    return { elapsedMs: Math.round(elapsed) };
  });

  await step("parser: unknown keys, repeated ids, long ids and a large batch are refused", async () => {
    const good = { changes: [{ agentId: "a", expected: NONE, next: TOP }] };
    assert.deepEqual(parseAgentReportingChanges(good), good);
    const refused: unknown[] = [
      { changes: [], extra: 1 },
      { changes: [{ agentId: "a", expected: NONE, next: TOP, extra: 1 }] },
      { changes: [{ agentId: "a", expected: { kind: "top", managerId: "b" }, next: TOP }] },
      { changes: [{ agentId: "a", expected: { kind: "under" }, next: TOP }] },
      { changes: [{ agentId: "a", expected: { kind: "under", managerId: "" }, next: TOP }] },
      { changes: [{ agentId: "a", expected: NONE, next: { kind: "boss" } }] },
      { changes: [{ agentId: "a".repeat(129), expected: NONE, next: TOP }] },
      { changes: [good.changes[0], good.changes[0]] },
      { changes: Array.from({ length: 201 }, (_, index) => ({ agentId: `a${index}`, expected: NONE, next: TOP })) },
      { changes: "none" },
      null,
    ];
    for (const value of refused) assert.throws(() => parseAgentReportingChanges(value));
    return { refused: refused.length };
  });

  await step("agent ids: a deleted id is not made again by a message to it", async () => {
    const created = await runCauseEffect(
      current().agents.createAgentProfile({
        name: "Short lived",
        description: "Test.",
        avatarSeed: "short",
        avatarHue: null,
      }),
    );
    await runCauseEffect(current().agents.deleteAgent(created.id));
    assert.equal(
      current()
        .agents.listAgents()
        .some((agent) => agent.id === created.id),
      false,
    );
    await runCauseEffect(current().agents.sendMessage({ agentId: created.id, text: "Are you there?" })).catch(
      () => undefined,
    );
    await new Promise((done) => setTimeout(done, 300));
    const returned = current()
      .agents.listAgents()
      .some((agent) => agent.id === created.id);
    report.findings.push(
      returned
        ? "A message to the id of a deleted agent made an agent with that id again."
        : "A message to the id of a deleted agent made no agent.",
    );
    assert.equal(returned, false, "A message made an agent with the id of a deleted agent.");
    return { returned };
  });

  report.passed = true;
} finally {
  await stopHost();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
}
