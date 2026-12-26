import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_PROVIDERS,
  type AgentEvent,
  type AgentPlacement,
  type AgentReportingChange,
  type AgentReportingLine,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import {
  AGENT_REPORTING_CAPABILITY,
  AGENT_REPORTING_ROUTES,
} from "@openbot/contracts/team-protocol/agent-reporting-v1";
import {
  TEAM_CURRENT_CAPABILITIES,
  TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES,
} from "@openbot/contracts/team-protocol/current";
import { AGENTS_SYNC_COLLECTION } from "@openbot/contracts/team-protocol/sync-collections";
import { decodeSyncServerMessage, SYNC_CAPABILITY } from "@openbot/contracts/team-protocol/sync-v1";
import {
  TEAM_APP_VERSION_HEADER,
  TEAM_CAPABILITIES_HEADER,
  TEAM_PROTOCOL_V1_WEBSOCKET,
  TEAM_PROTOCOL_VERSION_HEADER,
} from "@openbot/contracts/team-protocol/v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { createOpenBotLogger } from "@openbot/logging";
import { plugin } from "bun";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentService as AgentServiceType } from "../src/backend/agent-service";
import type { OpenBotDatabase as OpenBotDatabaseType } from "../src/backend/openbot-database";
import type { AgentAccessState } from "../src/main/agent-access-store";
import type { TeamApiAgentAccess, TeamApiBrowser, TeamApiMailbox } from "../src/main/team-api/dependencies";
import type { TeamApiServer as TeamApiServerType } from "../src/main/team-api-server";
import type { TeamStore as TeamStoreType } from "../src/main/team-store";

const OUT = resolve(import.meta.dirname, "../.openbot-build/obip005/slice2");
const HOST_VERSION = "0.0.0-e2e";
const STEP_DEADLINE_MS = 30_000;
const APP_VERSION = "0.88.0";

const root = await mkdtemp(join(tmpdir(), "openbot-agent-reporting-api-"));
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
    case "thread/name/set": return write({ id: message.id, result: {} });
    case "thread/start":
      appendFileSync(LOG, JSON.stringify({ method: message.method, base: params.baseInstructions, developer: params.developerInstructions }) + "\\n");
      return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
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

plugin({
  name: "agent-reporting-api-electron-boundary",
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
const { AgentMarketplaceService } = await import("../src/main/agent-marketplace-service");
const { RemoteServerManager } = await import("../src/main/remote-server-manager");
const { TeamApiServer } = await import("../src/main/team-api-server");
const { TeamStore } = await import("../src/main/team-store");

class ReportingTestServer extends TeamApiServer {
  readonly omitted = new Set<string>();

  override hiddenAgentIds(...args: Parameters<TeamApiServerType["hiddenAgentIds"]>): Set<string> {
    const hidden = super.hiddenAgentIds(...args);
    for (const id of this.omitted) hidden.add(id);
    return hidden;
  }
}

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
    "A second computer. The host and clients communicate over loopback.",
    "A real marketplace upload. The request body is captured locally.",
    "The renderer and the Team page. Slice 3 covers them.",
  ],
  steps: [],
};

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error(`No result within ${STEP_DEADLINE_MS} ms.`)), STEP_DEADLINE_MS);
      }),
    ]);
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

const fail = () => Effect.die(new Error("Not used by this check."));
const agentBrowser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: fail,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: fail,
  resolveUploadTarget: fail,
  handleDynamicTool: fail,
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

function unused(name: string): () => never {
  return () => {
    throw new Error(`${name} is not used by this check.`);
  };
}

const teamBrowser: TeamApiBrowser = {
  listTabs: () => [],
  getControlState: unused("getControlState"),
  open: unused("open"),
  activate: unused("activate"),
  navigate: unused("navigate"),
  reload: unused("reload"),
  stop: unused("stop"),
  answerPermission: unused("answerPermission"),
  takeUserControl: unused("takeUserControl"),
  releaseUserControl: unused("releaseUserControl"),
  startTeach: unused("startTeach"),
  stopTeach: unused("stopTeach"),
  releaseUserControlHeldBy: () => undefined,
  releaseUserControlRefused: () => undefined,
  close: unused("close"),
  capturePreview: unused("capturePreview"),
  setVisible: unused("setVisible"),
  getDisplayState: () => ({ tabs: [], activeTabId: null }),
  loadUrl: unused("loadUrl"),
  isPrivate: () => false,
  startView: unused("startView"),
  dispatchViewInput: unused("dispatchViewInput"),
  copyViewSelection: unused("copyViewSelection"),
  answerViewDialog: unused("answerViewDialog"),
  importSignIn: unused("importSignIn"),
  answerHttpSignIn: unused("answerHttpSignIn"),
  changeElementNotes: unused("changeElementNotes"),
  takeElementNotes: unused("takeElementNotes"),
};

const teamMailbox: TeamApiMailbox = { resolveAttachment: () => Effect.succeed(null) };

let accessLevels: AgentAccessState = { revision: 0, everyone: {}, roles: [] };
const teamAccess: TeamApiAgentAccess = {
  get: () => accessLevels,
  levels: () => accessLevels,
  subscribe: () => () => undefined,
  set: unused("agentAccess.set"),
  copyAgent: unused("agentAccess.copyAgent"),
};

const logged: string[] = [];
const events: AgentEvent[] = [];
const ids: Record<string, string> = {};
const TOP: AgentPlacement = { kind: "top" };
const NONE: AgentPlacement = { kind: "unplaced" };
const under = (managerId: string): AgentPlacement => ({ kind: "under", managerId });

function id(name: string): string {
  const value = ids[name];
  assert.ok(value, `No agent named ${name}.`);
  return value;
}

interface Reply {
  status: number;
  text: string;
  body: unknown;
}

interface CallOptions {
  token?: string;
  json?: unknown;
  capabilities?: string[];
  protocol?: number;
}

let database: OpenBotDatabaseType | null = null;
let agents: AgentServiceType | null = null;
let team: TeamStoreType | null = null;
let server: TeamApiServerType | null = null;
let base = "";

function service(): AgentServiceType {
  assert.ok(agents, "The agent service is not running.");
  return agents;
}

function teamStore(): TeamStoreType {
  assert.ok(team, "The team store is not running.");
  return team;
}

async function call(method: string, path: string, options: CallOptions = {}): Promise<Reply> {
  const headers: Record<string, string> = {
    [TEAM_PROTOCOL_VERSION_HEADER]: String(options.protocol ?? TEAM_PROTOCOL_V10),
    [TEAM_APP_VERSION_HEADER]: APP_VERSION,
    [TEAM_CAPABILITIES_HEADER]: (options.capabilities ?? [AGENT_REPORTING_CAPABILITY]).join(","),
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: string | null = null;
  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  }
  const response = await fetch(`${base}${path}`, { method, headers, body });
  const text = await response.text();
  let parsed: unknown = null;
  if (response.headers.get("content-type")?.startsWith("application/json")) parsed = JSON.parse(text);
  return { status: response.status, text, body: parsed };
}

function linesOf(reply: Reply): AgentReportingLine[] {
  assert.ok(isDynamicRecord(reply.body) && Array.isArray(reply.body.lines), `No lines in ${reply.text}.`);
  const lines: AgentReportingLine[] = [];
  for (const line of reply.body.lines) {
    assert.ok(isDynamicRecord(line) && typeof line.agentId === "string" && isDynamicRecord(line.placement));
    const placement = line.placement;
    if (placement.kind === "top") lines.push({ agentId: line.agentId, placement: TOP });
    else if (placement.kind === "unplaced") lines.push({ agentId: line.agentId, placement: NONE });
    else if (placement.kind === "under" && typeof placement.managerId === "string") {
      if (placement.style === "dotted")
        lines.push({
          agentId: line.agentId,
          placement: { kind: "under", managerId: placement.managerId, style: "dotted" },
        });
      else if (placement.style === undefined)
        lines.push({ agentId: line.agentId, placement: under(placement.managerId) });
      else assert.fail(`Unknown placement style in ${reply.text}.`);
    } else assert.fail(`Unknown placement in ${reply.text}.`);
  }
  return lines;
}

function placementOf(lines: AgentReportingLine[], name: string): AgentPlacement | undefined {
  return lines.find((line) => line.agentId === id(name))?.placement;
}

function statusOf(reply: Reply): string {
  return isDynamicRecord(reply.body) && typeof reply.body.status === "string" ? reply.body.status : "";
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

function chartChanges(): AgentReportingChange[] {
  return NAMES.map((name) => {
    const boss = BOSS[name];
    return { agentId: id(name), expected: NONE, next: boss === null ? TOP : under(id(boss)) };
  });
}

function storedLinkCount(): number {
  assert.ok(database, "The database is not open.");
  return database.listAgents().filter((row) => "reportsToAgentId" in row).length;
}

const tokens: Record<string, string> = {};
const memberIds: Record<string, string> = {};

async function joinMember(username: string, role: "admin" | "member"): Promise<void> {
  const invite = await runCauseEffect(teamStore().createInvite(role));
  const reply = await call("POST", TEAM_API_ROUTES.join.server, {
    json: { inviteToken: invite.token, username, password: `${username}-password-e2e-1` },
  });
  assert.equal(reply.status, 201, reply.text);
  assert.ok(isDynamicRecord(reply.body) && typeof reply.body.sessionToken === "string");
  assert.ok(isDynamicRecord(reply.body.member) && typeof reply.body.member.id === "string");
  tokens[username] = reply.body.sessionToken;
  memberIds[username] = reply.body.member.id;
}

function token(name: string): string {
  const value = tokens[name];
  assert.ok(value, `No session for ${name}.`);
  return value;
}

function assertNoLink(text: string, surface: string) {
  assert.ok(!/reportsTo|reports_to|managerId|manager_id/i.test(text), `${surface} carries a reporting field.`);
}

async function syncedAgentRows() {
  const collection = AGENTS_SYNC_COLLECTION.name;
  const socket = new WebSocket(base.replace("http:", "ws:") + TEAM_API_ROUTES.events, [
    TEAM_PROTOCOL_V1_WEBSOCKET,
    `openbot-token.${token("owner")}`,
  ]);
  const seen = new Set<string>();
  try {
    await new Promise<void>((resolveSync, reject) => {
      socket.addEventListener("error", () => reject(new Error("Agent sync failed.")));
      socket.addEventListener("close", () => reject(new Error("Agent sync closed early.")));
      socket.addEventListener("open", () => {
        socket.send(
          JSON.stringify({
            type: "agent-event-scope",
            includeConversations: false,
            capabilities: TEAM_CURRENT_CAPABILITIES,
          }),
        );
        socket.send(JSON.stringify({ type: "sync-subscribe", collection, have: [], more: false }));
      });
      socket.addEventListener("message", (event) => {
        try {
          const raw = String(event.data);
          const frame = decodeSyncServerMessage(JSON.parse(raw));
          if (frame?.type === "sync-unavailable") throw new Error("Agent sync unavailable.");
          if (frame?.type !== "sync-changes" || frame.collection !== collection) return;
          assertNoLink(raw, "Agent sync");
          for (const row of frame.upserts) seen.add(row.key);
          if (frame.synced) resolveSync();
        } catch (error) {
          reject(error);
        }
      });
    });
  } finally {
    socket.close();
  }
  for (const name of NAMES) assert.ok(seen.has(id(name)), `Missing linked agent in sync: ${name}`);
  return seen.size;
}

async function checkMarketplaceExport(agentId: string, managerId: string) {
  const uploads: FormData[] = [];
  const marketplace = new AgentMarketplaceService(
    {
      requestAuthorized: (path, init) => {
        assert.equal(path, "/v1/marketplace/agents/");
        assert.ok(init.body instanceof FormData);
        uploads.push(init.body);
        return Effect.die(new Error("Captured locally."));
      },
      downloadAuthorized: fail,
      resolveApiUrl: () => "https://example.invalid/",
    },
    service(),
    {
      listPublishable: () => Effect.succeed([]),
      listInstalled: fail,
      installVersion: fail,
      uninstall: fail,
    },
  );
  await assert.rejects(runCauseEffect(marketplace.submit({ agentId })), /Captured locally/);
  assert.equal(uploads.length, 1);
  const body = uploads[0];
  assert.ok(body);
  const snapshot = body.get("snapshot");
  assert.ok(typeof snapshot === "string");
  assert.equal(JSON.parse(snapshot).botId, agentId);
  const exported = JSON.stringify(Array.from(body.entries()));
  assertNoLink(exported, "Marketplace export");
  assert.ok(!exported.includes(managerId), "The marketplace export contains the manager id.");
}

async function legacyHostRead() {
  const identity = teamStore().getIdentity();
  assert.ok(identity);
  let negotiations = 0;
  let reads = 0;
  const legacy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === AGENT_REPORTING_ROUTES.read) {
        reads++;
        return new Response(null, { status: 404 });
      }
      const response = await fetch(base + url.pathname + url.search, request);
      if (url.pathname !== TEAM_API_ROUTES.compatibility) return response;
      const support = await response.json();
      assert.ok(isDynamicRecord(support) && Array.isArray(support.capabilities));
      if (!support.capabilities.includes(AGENT_REPORTING_CAPABILITY)) return Response.json(support);
      negotiations++;
      return Response.json({
        ...support,
        capabilities: support.capabilities.filter((cap) => cap !== AGENT_REPORTING_CAPABILITY),
      });
    },
  });
  const manager = new RemoteServerManager(
    join(root, "legacy.json"),
    { encrypt: (text) => Buffer.from(text), decrypt: (value) => value.toString("utf8") },
    { createTeamAuthTicket: fail, getEmail: () => "owner@example.invalid" },
    { appVersion: APP_VERSION },
  );
  try {
    await runCauseEffect(manager.initialize());
    await runCauseEffect(
      manager.connectDevelopmentServer({
        serverId: identity.serverId,
        serverName: identity.serverName,
        apiUrl: `http://127.0.0.1:${legacy.port}`,
        fingerprint: identity.fingerprint,
        publicKey: identity.publicKey,
        username: "owner",
        sessionToken: token("owner"),
        role: "owner",
      }),
    );
    assert.ok(negotiations > 0);
    assert.equal(manager.supportsCapability(identity.serverId, SYNC_CAPABILITY), true);
    assert.equal(manager.supportsCapability(identity.serverId, AGENT_REPORTING_CAPABILITY), false);
    assert.deepEqual(await runCauseEffect(manager.readReportingLines(identity.serverId)), { lines: [] });
    assert.equal(reads, 0, "The client tried to read the unsupported route.");
    return { negotiations, reads };
  } finally {
    await runCauseEffect(manager.stop()).finally(() => legacy.stop(true));
  }
}

try {
  database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  await runCauseEffect(sidebar.initialize());
  agents = new AgentService({
    store,
    mailbox,
    browser: agentBrowser,
    sidebarLayout: sidebar,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    timezone: () => "UTC",
  });
  agents.on("event", (event) => events.push(event));
  await runCauseEffect(agents.initialize());

  team = new TeamStore(join(root, "team.json"));
  await runCauseEffect(team.initialize());
  await runCauseEffect(team.configure("Reporting Server", "owner", "owner-password-e2e-1"));
  const host = new ReportingTestServer({
    appVersion: APP_VERSION,
    store: team,
    agents,
    mailbox: teamMailbox,
    browser: teamBrowser,
    agentAccess: teamAccess,
    sidebarLayout: sidebar,
    logger: createOpenBotLogger("agent-reporting-api-e2e", (line) => logged.push(line)),
  });
  server = host;
  base = `http://127.0.0.1:${await Effect.runPromise(server.start())}`;

  await step("setup: eight synthetic agents, an owner, an admin and a plain member", async () => {
    for (const name of NAMES) {
      const agent = await runCauseEffect(
        service().createAgentProfile({
          name,
          description: `${name} test agent.`,
          avatarSeed: name.toLowerCase(),
          avatarHue: null,
        }),
      );
      ids[name] = agent.id;
    }
    const owner = await runCauseEffect(teamStore().login("owner", "owner-password-e2e-1"));
    tokens.owner = owner.sessionToken;
    await joinMember("dan", "admin");
    await joinMember("mia", "member");
    return { agents: NAMES.length, sessions: Object.keys(tokens).length };
  });

  await step("capability: the current list names it and the protocol 9 baseline does not", async () => {
    assert.ok(TEAM_CURRENT_CAPABILITIES.includes(AGENT_REPORTING_CAPABILITY), "The current list lacks it.");
    assert.ok(
      !TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES.includes(AGENT_REPORTING_CAPABILITY),
      "A protocol 9 baseline names it.",
    );
    return { listed: true, protocol9Baseline: false };
  });

  await step("without the capability header: read and save are refused with 400 and nothing is written", async () => {
    const read = await call("POST", AGENT_REPORTING_ROUTES.read, { token: token("owner"), json: {}, capabilities: [] });
    const save = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: chartChanges() },
      capabilities: [],
    });
    assert.equal(read.status, 400, read.text);
    assert.equal(save.status, 400, save.text);
    assert.equal(storedLinkCount(), 0, "The refused save wrote a link.");
    return { read: read.status, save: save.status };
  });

  await step("owner and admin: the eight line chart saves, and the read gives it back", async () => {
    const first = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: chartChanges() },
    });
    assert.equal(first.status, 200, first.text);
    assert.equal(statusOf(first), "saved");
    const read = await call("POST", AGENT_REPORTING_ROUTES.read, { token: token("dan"), json: {} });
    assert.equal(read.status, 200, read.text);
    const lines = linesOf(read);
    assert.equal(lines.length, NAMES.length);
    for (const name of NAMES) {
      const boss = BOSS[name];
      assert.deepEqual(placementOf(lines, name), boss === null ? TOP : under(id(boss)), name);
    }
    const move = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("dan"),
      json: { changes: [{ agentId: id("Declan"), expected: under(id("Nadia")), next: under(id("Aoife")) }] },
    });
    assert.equal(move.status, 200, move.text);
    assert.equal(statusOf(move), "saved");
    const back = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: [{ agentId: id("Declan"), expected: under(id("Aoife")), next: under(id("Nadia")) }] },
    });
    assert.equal(statusOf(back), "saved");
    const dottedDeclan: AgentPlacement = { kind: "under", managerId: id("Vladislava"), style: "dotted" };
    const setDotted = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: [{ agentId: id("Declan"), expected: under(id("Nadia")), next: dottedDeclan }] },
    });
    assert.equal(setDotted.status, 200, setDotted.text);
    assert.equal(statusOf(setDotted), "saved");
    const readDotted = await call("POST", AGENT_REPORTING_ROUTES.read, { token: token("dan"), json: {} });
    assert.equal(readDotted.status, 200, readDotted.text);
    assert.deepEqual(placementOf(linesOf(readDotted), "Declan"), dottedDeclan);
    const storedDotted = database?.listAgents().find((row) => row.id === id("Declan"));
    assert.ok(storedDotted && "reportsToStyle" in storedDotted && storedDotted.reportsToStyle === "dotted");
    const restoreSolid = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: [{ agentId: id("Declan"), expected: dottedDeclan, next: under(id("Nadia")) }] },
    });
    assert.equal(statusOf(restoreSolid), "saved");
    const storedSolid = database?.listAgents().find((row) => row.id === id("Declan"));
    assert.ok(storedSolid && !("reportsToStyle" in storedSolid));
    return { owner: first.status, admin: move.status, lines: lines.length };
  });

  await step("plain member: read works, save gets 403 and nothing is written", async () => {
    const read = await call("POST", AGENT_REPORTING_ROUTES.read, { token: token("mia"), json: {} });
    assert.equal(read.status, 200, read.text);
    assert.equal(linesOf(read).length, NAMES.length);
    const before = JSON.stringify(service().readReportingLines().lines);
    const save = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("mia"),
      json: { changes: [{ agentId: id("Viktor"), expected: under(id("Aoife")), next: TOP }] },
    });
    assert.equal(save.status, 403, save.text);
    const garbage = await call("POST", AGENT_REPORTING_ROUTES.save, { token: token("mia"), json: { nonsense: 1 } });
    assert.equal(garbage.status, 403, "A plain member got past the admin check with a bad body.");
    assert.equal(JSON.stringify(service().readReportingLines().lines), before, "A refused save changed the chart.");
    const anonymous = await call("POST", AGENT_REPORTING_ROUTES.save, {
      json: { changes: [{ agentId: id("Viktor"), expected: under(id("Aoife")), next: TOP }] },
    });
    assert.equal(anonymous.status, 401, anonymous.text);
    return { read: read.status, save: save.status, badBody: garbage.status, withoutToken: anonymous.status };
  });

  await step("demotion: an admin who becomes a member is refused on the next request and on a replay", async () => {
    const batch = {
      changes: [{ agentId: id("Milena"), expected: under(id("Aoife")), next: under(id("Nadia")) }],
    };
    const first = await call("POST", AGENT_REPORTING_ROUTES.save, { token: token("dan"), json: batch });
    assert.equal(first.status, 200, first.text);
    await runCauseEffect(teamStore().updateMember(memberIds.dan ?? "", { role: "member" }));
    const second = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("dan"),
      json: {
        changes: [{ agentId: id("Milena"), expected: under(id("Nadia")), next: under(id("Aoife")) }],
      },
    });
    assert.equal(second.status, 403, second.text);
    const replay = await call("POST", AGENT_REPORTING_ROUTES.save, { token: token("dan"), json: batch });
    assert.equal(replay.status, 403, replay.text);
    const lines = service().readReportingLines().lines;
    assert.deepEqual(placementOf(lines, "Milena"), under(id("Nadia")), "The demoted admin changed the chart.");
    const restore = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: [{ agentId: id("Milena"), expected: under(id("Nadia")), next: under(id("Aoife")) }] },
    });
    assert.equal(statusOf(restore), "saved");
    return { before: first.status, after: second.status, replay: replay.status };
  });

  await step("injection: a plain member cannot set the link by create, profile save or update", async () => {
    const hostile = { reportsToAgentId: id("Vladislava"), reports_to_agent_id: null };
    const created = await call("POST", TEAM_API_ROUTES.agents.all, {
      token: token("mia"),
      json: {
        name: "Injected",
        description: "Test.",
        avatarSeed: "injected",
        avatarHue: null,
        initialMessage: "Hello.",
        ...hostile,
      },
    });
    const newId = isDynamicRecord(created.body) && typeof created.body.id === "string" ? created.body.id : null;
    assert.ok(created.status === 201 || created.status >= 400, created.text);
    if (newId) {
      const lines = service().readReportingLines().lines;
      assert.deepEqual(lines.find((line) => line.agentId === newId)?.placement, NONE, "The new agent was placed.");
      assert.equal(
        database?.listAgents().filter((row) => row.id === newId && "reportsToAgentId" in row).length,
        0,
        "The stored row of the new agent has the link.",
      );
    }
    const profileCapabilities = [AGENT_REPORTING_CAPABILITY, "agent-profile-generation"];
    const draft = {
      name: "Sofia",
      title: "Reviewer",
      description: "Sofia test agent.",
      avatarSeed: "sofia",
      avatarHue: null,
      sectionId: null,
    };
    const control = await call("POST", TEAM_API_ROUTES.agents.saveProfile, {
      token: token("mia"),
      capabilities: profileCapabilities,
      json: { operationId: randomUUID(), agentId: id("Sofia"), draft },
    });
    assert.equal(control.status, 200, `The profile route does not work for a plain draft: ${control.text}`);
    const profile = await call("POST", TEAM_API_ROUTES.agents.saveProfile, {
      token: token("mia"),
      capabilities: profileCapabilities,
      json: { operationId: randomUUID(), agentId: id("Sofia"), draft: { ...draft, ...hostile } },
    });
    const patch = await call("PATCH", `/v1/agents/${id("Sofia")}`, {
      token: token("mia"),
      json: { title: "Lead reviewer", ...hostile },
    });
    assert.ok(profile.status === 200 || profile.status === 400, profile.text);
    assert.ok(patch.status === 200 || patch.status === 400, patch.text);
    const lines = service()
      .readReportingLines()
      .lines.filter((line) => line.agentId !== newId);
    for (const name of NAMES) {
      const boss = BOSS[name];
      assert.deepEqual(placementOf(lines, name), boss === null ? TOP : under(id(boss)), `${name} moved.`);
    }
    return { create: created.status, control: control.status, profile: profile.status, update: patch.status };
  });

  await step("conflict: a stale batch gets the current chart and moves nothing", async () => {
    const stale = {
      changes: [{ agentId: id("Viktor"), expected: TOP, next: under(id("Nadia")) }],
    };
    const owner = await call("POST", AGENT_REPORTING_ROUTES.save, { token: token("owner"), json: stale });
    assert.equal(owner.status, 200, owner.text);
    assert.equal(statusOf(owner), "conflict");
    assert.ok(
      linesOf(owner).some((line) => line.agentId === id("Sofia")),
      "The admin did not see Sofia.",
    );
    assert.deepEqual(placementOf(linesOf(owner), "Viktor"), under(id("Aoife")), "The conflict moved Viktor.");
    return { status: statusOf(owner), lines: linesOf(owner).length };
  });

  await step(
    "hidden agent: a plain member with no access to an agent reads a chart without it, and an unknown id gets 404",
    async () => {
      accessLevels = { revision: 1, everyone: { [id("Sofia")]: "none" }, roles: [] };
      const read = await call("POST", AGENT_REPORTING_ROUTES.read, { token: token("mia"), json: {} });
      assert.equal(read.status, 200, read.text);
      const lines = linesOf(read);
      assert.ok(!lines.some((line) => line.agentId === id("Sofia")), "A hidden agent is in the chart.");
      assert.ok(!read.text.includes(id("Sofia")), "The hidden id is in the reply text.");
      const adminRead = await call("POST", AGENT_REPORTING_ROUTES.read, { token: token("owner"), json: {} });
      assert.ok(
        linesOf(adminRead).some((line) => line.agentId === id("Sofia")),
        "The owner lost the agent.",
      );
      const hiddenAttempt = await call("POST", AGENT_REPORTING_ROUTES.save, {
        token: token("owner"),
        json: { changes: [{ agentId: "no-such-agent-id", expected: NONE, next: TOP }] },
      });
      assert.equal(hiddenAttempt.status, 404, hiddenAttempt.text);
      assert.ok(!hiddenAttempt.text.includes("no-such-agent-id"), "The error repeats the id.");
      return { memberLines: lines.length, ownerLines: linesOf(adminRead).length, unknown: hiddenAttempt.status };
    },
  );

  await step("filtered admin view: hidden and unknown ids match and a conflict omits the hidden manager", async () => {
    const before = service().readReportingLines();
    const hidden = id("Aoife");
    host.omitted.add(hidden);
    try {
      const valid = { agentId: id("Declan"), expected: under(id("Nadia")), next: TOP };
      const submit = (change: AgentReportingChange) =>
        call("POST", AGENT_REPORTING_ROUTES.save, { token: token("owner"), json: { changes: [valid, change] } });
      const missing = await submit({ agentId: "unknown-id", expected: NONE, next: TOP });
      assert.equal(missing.status, 404, missing.text);
      for (const change of [
        { agentId: hidden, expected: NONE, next: TOP },
        { agentId: id("Viktor"), expected: NONE, next: under(hidden) },
        { agentId: id("Viktor"), expected: under(hidden), next: TOP },
      ]) {
        const reply = await submit(change);
        assert.equal(reply.status, missing.status);
        assert.equal(reply.text, missing.text);
      }
      const conflict = await submit({ agentId: id("Viktor"), expected: TOP, next: under(id("Nadia")) });
      assert.equal(statusOf(conflict), "conflict");
      assert.ok(!conflict.text.includes(hidden));
      assert.deepEqual(placementOf(linesOf(conflict), "Viktor"), NONE);
      assert.deepEqual(service().readReportingLines(), before);
      return { missing: missing.status, hiddenCases: 3, conflict: statusOf(conflict) };
    } finally {
      host.omitted.clear();
    }
  });

  await step("errors: bodies echo no agent id and no field value", async () => {
    const probes = [
      { agentId: id("Viktor"), expected: under(id("Aoife")), next: under(id("Viktor")) },
      { agentId: "zzz-unknown-agent", expected: NONE, next: TOP },
      { agentId: id("Viktor"), expected: under(id("Aoife")), next: under("zzz-unknown-manager") },
    ];
    const replies: number[] = [];
    for (const change of probes) {
      const reply = await call("POST", AGENT_REPORTING_ROUTES.save, {
        token: token("owner"),
        json: { changes: [change] },
      });
      replies.push(reply.status);
      assert.ok(!reply.text.includes("zzz-unknown"), `The error repeats an id: ${reply.text}`);
      assert.ok(!reply.text.includes(id("Viktor")), `The error repeats an agent id: ${reply.text}`);
    }
    assert.deepEqual(replies, [400, 404, 404]);
    const unknownKey = await call("POST", AGENT_REPORTING_ROUTES.save, {
      token: token("owner"),
      json: { changes: [], extra: "zzz-extra" },
    });
    assert.equal(unknownKey.status, 400, unknownKey.text);
    assert.ok(!unknownKey.text.includes("zzz-extra"));
    return { statuses: replies, unknownKey: unknownKey.status };
  });

  await step("no leak: lists, events, sync, agent context, prompt and marketplace export omit the link", async () => {
    const agentId = id("Declan");
    const managerId = id("Nadia");
    assert.deepEqual(placementOf(service().readReportingLines().lines, "Declan"), under(managerId));
    const listed = await call("GET", TEAM_API_ROUTES.agents.all, { token: token("owner") });
    assert.equal(listed.status, 200, listed.text);
    assertNoLink(listed.text, "Agent list");
    assert.ok(listed.text.includes(agentId));
    const tabs = await call("GET", TEAM_API_ROUTES.agents.all, { token: token("mia"), protocol: 7, capabilities: [] });
    assert.equal(tabs.status, 200);
    assert.ok(tabs.text.includes(agentId));
    assertNoLink(tabs.text, "Older peer");
    const synced = await syncedAgentRows();
    const marker = `Prompt check ${randomUUID()}`;
    const receipt = await runCauseEffect(service().sendMessage({ agentId, text: marker }));
    const deliveryId = receipt.deliveries[0]?.id;
    assert.ok(deliveryId);
    const deadline = Date.now() + 10000;
    while (mailbox.getDelivery(deliveryId)?.delivery.status !== "completed") {
      assert.ok(Date.now() < deadline, "The prompt check did not finish.");
      await new Promise((done) => setTimeout(done, 20));
    }
    const conversation = await call("GET", TEAM_API_ROUTES.agent.conversation(agentId), { token: token("owner") });
    assert.equal(conversation.status, 200);
    assert.ok(conversation.text.includes(marker), "Missing prompt in the conversation.");
    assertNoLink(conversation.text, "Agent conversation");
    const captured = readFileSync(fakeLog, "utf8");
    assert.ok(captured.includes(marker), "The fake provider did not receive the test prompt.");
    assert.ok(
      captured.includes("<agent_profile>") && captured.includes("Declan test agent."),
      "Missing agent context.",
    );
    assertNoLink(captured, "Agent context or prompt");
    const before = structuredClone(
      service()
        .listAgents()
        .find((agent) => agent.id === agentId),
    );
    assert.ok(before);
    await checkMarketplaceExport(agentId, managerId);
    assert.deepEqual(
      service()
        .listAgents()
        .find((agent) => agent.id === agentId),
      before,
    );
    const stored = database?.listAgents().find((row) => row.id === agentId);
    assert.ok(stored && "reportsToAgentId" in stored && stored.reportsToAgentId === managerId);
    assertNoLink(JSON.stringify(events), "Agent events");
    assertNoLink(logged.join("\n"), "Host log");
    assert.ok(storedLinkCount() >= NAMES.length, "The stored rows lack the links.");
    assert.deepEqual(store.reportingLinks().get(agentId), managerId);
    return { agentListBytes: listed.text.length, events: events.length, synced };
  });

  await step(
    "legacy host: the joined client reads an empty chart without requesting the missing route",
    legacyHostRead,
  );

  report.passed = true;
} finally {
  if (server) await Effect.runPromise(server.stop()).catch(() => undefined);
  if (agents) await runCauseEffect(agents.stop()).catch(() => undefined);
  database?.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "api-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`Report: ${join(OUT, "api-report.json")}\n`);
}
