import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { agentProviderName } from "@openbot/contracts/agent-providers";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStandIn } from "../../scripts/provider-fakes/agent-stand-in";
import { idleAgentBrowser, readJsonl, runTurn, startThread, stopClients } from "../../scripts/provider-fakes/host";
import { isIdle, waitFor } from "../../scripts/wait-for";
import { AcpAgentClient } from "./acp-client";
import { ANTIGRAVITY_ACP_FLAVOR } from "./acp-flavor-antigravity";
import type { AgentClient } from "./agent-client";
import { AgentService } from "./agent-service";
import { AgentStore } from "./agent-store";
import { runCauseEffect } from "./effect-boundary";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";
import { type AppServerNotification, getString, isRecord } from "./protocol";

const ACP_AGENT_MODULE = resolve(import.meta.dirname, "../../scripts/provider-fakes/acp-agent.ts");
const THREAD_TITLE_MODULE = resolve(import.meta.dirname, "./agent/thread-title.ts");
const REPETITION_STOPPED = sourceText("error.agent.repetitionStopped", { provider: agentProviderName("antigravity") });

interface LogEntry {
  event: string;
  model?: string;
  mode?: string;
  sessionId?: string;
}

const tempRoots: string[] = [];
const openClients: AgentClient[] = [];
const openServices: AgentService[] = [];
const openDatabases: OpenBotDatabase[] = [];

afterEach(async () => {
  for (const service of openServices.splice(0)) await runCauseEffect(service.stop());
  await stopClients(openClients.splice(0));
  for (const database of openDatabases.splice(0)) database.close();
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

function readLog(path: string): Promise<LogEntry[]> {
  return readJsonl<LogEntry>(path);
}

async function createFakeAntigravityBinary(
  root: string,
  name: string,
  logPath: string,
  models: readonly string[],
): Promise<string> {
  const scriptPath = join(root, `${name}.ts`);
  const binPath = join(root, "bin", name);
  const script = `
import { THREAD_TITLE_MARKER } from ${JSON.stringify(THREAD_TITLE_MODULE)};
import { type AcpHandler, type AcpPeer, type AcpRequest, logEntry, promptText, serveFakeAcpAgent } from ${JSON.stringify(ACP_AGENT_MODULE)};

if (process.argv.includes("--version")) {
  process.stdout.write("1.5.20\\n");
  process.exit(0);
}

const MODELS = ${JSON.stringify(models)};
const current = new Map<string | undefined, string | undefined>();
const pending = new Map<string, { request: AcpRequest; peer: AcpPeer; respondOnCancel: boolean; timer: ReturnType<typeof setInterval> | null }>();
const setup = (sessionId: string | undefined) => ({
  sessionId,
  models: {
    availableModels: MODELS.map((modelId) => ({ modelId, name: modelId })),
    currentModelId: current.get(sessionId) ?? MODELS[0],
  },
});
const reopen: AcpHandler = (request, peer) => peer.reply(request, setup(request.params.sessionId));
let sessions = 0;

function stopPending(sessionId: string | undefined, sendCancelled: boolean): void {
  if (!sessionId) return;
  const active = pending.get(sessionId);
  if (!active) return;
  pending.delete(sessionId);
  if (active.timer) clearInterval(active.timer);
  if (sendCancelled && active.respondOnCancel) {
    active.peer.reply(active.request, { stopReason: "cancelled" });
  }
}

serveFakeAcpAgent(
  {
    initialize: (request, peer) =>
      peer.reply(request, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        authMethods: [{ id: "oauth-personal", name: "Google" }],
      }),
    "session/new": (request, peer) => peer.reply(request, setup(\`s-\${process.pid}-\${++sessions}\`)),
    "session/resume": reopen,
    "session/load": reopen,
    "session/set_model": (request, peer) => {
      current.set(request.params.sessionId, request.params.modelId);
      peer.reply(request, {});
    },
    "session/prompt": (request, peer) => {
      const { sessionId } = request.params;
      const text = promptText(request);
      if (text.includes(THREAD_TITLE_MARKER)) {
        peer.say(sessionId, '{"title":"Work"}');
        peer.reply(request, { stopReason: "end_turn" });
        return;
      }
      const model = current.get(sessionId) ?? MODELS[0];
      logEntry({ event: "prompt", model, mode: text.slice(0, 40), sessionId });

      if (text.includes("SHORT_INVENTED")) {
        peer.say(sessionId, "Command started.\\n");
        peer.say(sessionId, "<SYSTEM_MESSAGE>\\n[Message] timestamp=2026-12-30T08:35:00Z\\n");
        peer.say(sessionId, "x".repeat(2_000));
        peer.update(sessionId, { sessionUpdate: "usage_update", used: 100, size: 100_000 });
        peer.reply(request, { stopReason: "end_turn" });
        return;
      }

      if (text.includes("TWO_RESPONSES_RESET")) {
        peer.say(sessionId, "Step 1.\\n");
        peer.say(sessionId, "<SYSTEM_MESSAGE>\\n[Message] timestamp=2026-12-30T08:35:00Z\\n");
        peer.say(sessionId, "a".repeat(35_000));
        peer.update(sessionId, { sessionUpdate: "usage_update", used: 100, size: 100_000 });
        peer.say(sessionId, "Step 2.\\n");
        peer.say(sessionId, "<SYSTEM_MESSAGE>\\n[Message] timestamp=2026-12-30T08:36:00Z\\n");
        peer.say(sessionId, "b".repeat(35_000));
        peer.update(sessionId, { sessionUpdate: "usage_update", used: 200, size: 100_000 });
        peer.reply(request, { stopReason: "end_turn" });
        return;
      }

      if (text.includes("RUNAWAY_CANCEL") || text.includes("RUNAWAY_HANG")) {
        const respondOnCancel = text.includes("RUNAWAY_CANCEL");
        peer.say(sessionId, "Starting work.\\n");
        peer.say(sessionId, "<SYSTEM_MESSAGE>\\n[Message] timestamp=2026-12-30T08:35:00Z\\n");
        let sent = 0;
        const chunk = "fake-block-repeat-".repeat(100);
        const timer = setInterval(() => {
          if (!sessionId || !pending.has(sessionId)) return;
          peer.say(sessionId, chunk);
          sent += chunk.length;
          if (sent > 120_000) {
            clearInterval(timer);
          }
        }, 5);
        if (sessionId) pending.set(sessionId, { request, peer, respondOnCancel, timer });
        return;
      }

      peer.say(sessionId, "Ready.");
      peer.reply(request, { stopReason: "end_turn" });
    },
  },
  {
    onNotification: (method, params) => {
      if (method === "session/cancel") {
        logEntry({ event: "cancel", sessionId: params.sessionId });
        stopPending(params.sessionId, true);
      }
    },
  },
);
process.stdin.on("end", () => process.exit(0));
`;
  await writeFile(scriptPath, script);
  await mkdir(dirname(binPath), { recursive: true });
  await writeFile(
    binPath,
    `#!/bin/sh\nexport FAKE_LOG=${JSON.stringify(logPath)}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
  );
  await chmod(binPath, 0o755);
  return binPath;
}

describe("ACP invented-prompt runaway stop", () => {
  it("hides a short invented block and resets the dropped counter across responses", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-acp-invented-short-"));
    tempRoots.push(root);
    const logPath = join(root, "fake.jsonl");
    const executable = await createFakeAntigravityBinary(root, "antigravity", logPath, ["gemini-neon"]);
    const workspace = join(root, "workspace");
    await mkdir(workspace, { recursive: true });

    const client = new AcpAgentClient({ executable, version: "1.5.20", source: "managed" }, 20_000, {
      provider: "antigravity",
      flavor: ANTIGRAVITY_ACP_FLAVOR,
      argv: ["acp"],
      env: {},
      signInMessage: "Sign in.",
    });
    openClients.push(client);
    client.start();

    const thread = await startThread(client, { cwd: workspace });
    const shortResult = await runTurn(client, thread, { text: "SHORT_INVENTED", timeoutMs: 15_000 });
    expect(shortResult.status).toBe("completed");
    expect(shortResult.error).toBeNull();
    expect(shortResult.reply).toBe("Command started.\n");

    const resetResult = await runTurn(client, thread, { text: "TWO_RESPONSES_RESET", timeoutMs: 15_000 });
    expect(resetResult.status).toBe("completed");
    expect(resetResult.error).toBeNull();
    expect(resetResult.reply).toBe("Step 1.\n\nStep 2.\n");

    const log = await readLog(logPath);
    expect(log.filter((entry) => entry.event === "cancel")).toHaveLength(0);
  }, 30_000);

  it("cancels and fails with turn_limit when dropped characters exceed 50,000, whether cancel replies or hangs", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-acp-invented-long-"));
    tempRoots.push(root);
    const logPath = join(root, "fake.jsonl");
    const executable = await createFakeAntigravityBinary(root, "antigravity", logPath, ["gemini-neon"]);
    const workspace = join(root, "workspace");
    await mkdir(workspace, { recursive: true });

    const client = new AcpAgentClient({ executable, version: "1.5.20", source: "managed" }, 20_000, {
      provider: "antigravity",
      flavor: ANTIGRAVITY_ACP_FLAVOR,
      argv: ["acp"],
      env: {},
      signInMessage: "Sign in.",
    });
    openClients.push(client);
    client.start();

    const errorNotifications: AppServerNotification[] = [];
    client.on("notification", (notification) => {
      if (notification.method === "error") errorNotifications.push(notification);
    });

    const threadA = await startThread(client, { cwd: workspace });
    const cancelledResult = await runTurn(client, threadA, { text: "RUNAWAY_CANCEL", timeoutMs: 15_000 });
    expect(cancelledResult.status).toBe("failed");
    expect(cancelledResult.error).toBe(REPETITION_STOPPED);

    const threadB = await startThread(client, { cwd: workspace });
    const hungResult = await runTurn(client, threadB, { text: "RUNAWAY_HANG", timeoutMs: 15_000 });
    expect(hungResult.status).toBe("failed");
    expect(hungResult.error).toBe(REPETITION_STOPPED);

    expect(errorNotifications).toHaveLength(2);
    for (const notification of errorNotifications) {
      expect(isRecord(notification.params)).toBe(true);
      expect(getString(notification.params, "causeCode")).toBe("turn_limit");
      expect(getString(notification.params, "stoppedBy")).toBe("openbot");
      expect(getString(notification.params, "openBotStop")).toBe("repetition");
    }

    const log = await readLog(logPath);
    expect(log.filter((entry) => entry.event === "cancel")).toHaveLength(2);
  }, 30_000);

  it("fails the turn once in AgentService with no automatic retry and no backup-model failover", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-acp-invented-failover-"));
    tempRoots.push(root);
    const userData = join(root, "user-data");
    const home = join(root, "home");
    const logPath = join(root, "fake.jsonl");
    await mkdir(home, { recursive: true });
    const executable = await createFakeAntigravityBinary(root, "antigravity", logPath, [
      "gemini-neon",
      "gemini-backup",
    ]);

    const database = new OpenBotDatabase(userData);
    openDatabases.push(database);
    const store = new AgentStore(userData, home, database);
    const mailbox = new MailboxStore(userData, store.sharedRoot, database);
    const service = new AgentService({
      store,
      mailbox,
      browser: idleAgentBrowser,
      preferredProvider: "antigravity",
      offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
      bundledExecutables: { antigravity: executable },
      clientFactory: () =>
        new AgentStandIn(
          new AcpAgentClient({ executable, version: "1.5.20", source: "managed" }, 20_000, {
            provider: "antigravity",
            flavor: ANTIGRAVITY_ACP_FLAVOR,
            argv: ["acp"],
            env: {},
            signInMessage: "Sign in.",
          }),
          [
            { model: "gemini-neon", displayName: "Gemini Neon" },
            { model: "gemini-backup", displayName: "Gemini Backup" },
          ],
        ),
      cacheExpiryCompaction: () => false,
    });
    openServices.push(service);
    const serviceErrors: Array<{ code: string; message: string; agentId?: string }> = [];
    service.on("event", (event) => {
      if (event.type === "error") {
        serviceErrors.push({ code: event.code, message: event.message, agentId: event.agentId });
      }
    });
    await runCauseEffect(service.initialize());

    const agent = await runCauseEffect(
      service.createAgent({
        name: "RunawayGuard",
        description: "Checks runaway Antigravity invented-prompt stops.",
        avatarSeed: "runaway-guard",
        avatarHue: null,
        initialMessage: "Hello.",
        provider: "antigravity",
        model: "gemini-neon",
      }),
    );
    await waitFor(
      "initial turn to settle",
      async () => (await readLog(logPath)).some((entry) => entry.event === "prompt") && isIdle(service, agent.id),
      15_000,
    );

    await runCauseEffect(
      service.updateAgent({
        agentId: agent.id,
        backupModels: { automatic: true, order: [{ provider: "antigravity", model: "gemini-backup" }] },
      }),
    );

    const promptsBefore = (await readLog(logPath)).filter((entry) => entry.event === "prompt").length;
    await runCauseEffect(service.sendMessage({ agentId: agent.id, text: "RUNAWAY_CANCEL" }));

    await waitFor(
      "runaway turn to fail and become idle",
      async () => {
        const log = await readLog(logPath);
        return log.some((entry) => entry.event === "cancel") && isIdle(service, agent.id);
      },
      15_000,
    );

    const logAfter = await readLog(logPath);
    const runawayPrompts = logAfter.filter((entry) => entry.event === "prompt").slice(promptsBefore);
    expect(runawayPrompts).toHaveLength(1);
    expect(runawayPrompts[0]?.model).toBe("gemini-neon");
    expect(logAfter.filter((entry) => entry.event === "cancel")).toHaveLength(1);
    expect(store.list().find((item) => item.id === agent.id)?.model).toBe("gemini-neon");

    expect(serviceErrors).toContainEqual({
      code: "agent_error",
      message: REPETITION_STOPPED,
      agentId: agent.id,
    });
    const conversation = await runCauseEffect(service.readConversation(agent.id));
    expect(conversation.messages.some((message) => message.text.includes("<SYSTEM_MESSAGE>"))).toBe(false);
  }, 30_000);
});
