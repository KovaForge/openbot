import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_PROVIDERS, type AgentBackupModelChoice } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCodexProgram } from "../../scripts/provider-fakes/codex-app-server";
import { idleAgentBrowser } from "../../scripts/provider-fakes/host";
import { isIdle, waitFor } from "../../scripts/wait-for";
import { ProviderAccountStore } from "./agent/provider-account-store";
import { AgentService } from "./agent-service";
import { AgentStore } from "./agent-store";
import { runCauseEffect } from "./effect-boundary";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";
import { NO_PROVIDER_CREDENTIALS } from "./provider-drivers";

const MODEL = "gpt-6-luna";
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

async function start() {
  const root = await mkdtemp(join(tmpdir(), "openbot-ballast-move-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const userData = join(root, "user-data");
  const release = join(root, "release");
  const codex = join(root, "codex");
  await mkdir(home, { recursive: true });
  await writeFile(
    codex,
    fakeCodexProgram({
      logPath: join(root, "codex.jsonl"),
      setup: "threads = process.pid * 1000;",
      cases: `
    case "account/read": return reply(message, { account: { type: "chatgpt", email: process.env.CODEX_HOME.length + "@example.com" } });
    case "model/list": return reply(message, { data: [{ model: ${JSON.stringify(MODEL)}, displayName: "GPT-6 Luna" }] });
    case "turn/start": {
      const held = inputText(message).includes("HOLD");
      const turnId = startTurn(message, "turn-" + process.pid + "-" + ++turns);
      const timer = setInterval(() => {
        if (held && !require("node:fs").existsSync(${JSON.stringify(release)})) return;
        clearInterval(timer);
        finish(params.threadId, turnId);
      }, 20);
      return;
    }`,
    }),
    { mode: 0o755 },
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  vi.stubEnv("OPENBOT_CODEX_PATH", codex);
  const accounts = new ProviderAccountStore(join(userData, "accounts.json"), join(root, "accounts"));
  await runCauseEffect(accounts.load());
  const second = await runCauseEffect(accounts.create("codex"));
  if (!second) throw new Error("The second account was not created.");
  const database = new OpenBotDatabase(userData);
  cleanups.push(() => database.close());
  const store = new AgentStore(userData, home, database);
  const service = new AgentService({
    store,
    mailbox: new MailboxStore(userData, store.sharedRoot, store.database),
    browser: idleAgentBrowser,
    providerAccounts: accounts,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    credentials: NO_PROVIDER_CREDENTIALS,
    ballast: {
      observe: () => {},
      completedTurn: () => {},
      manages: () => true,
      expirySurge: () => false,
      blockedUntil: () => null,
      schedule: () => {},
    },
  });
  cleanups.push(() => runCauseEffect(service.stop()));
  await runCauseEffect(service.initialize());
  const created = await runCauseEffect(
    service.createAgent({
      name: "Lead",
      description: "",
      avatarSeed: "lead",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first turn to end", () => isIdle(service, created.id));
  const choice: AgentBackupModelChoice = {
    provider: "codex",
    model: MODEL,
    providerAccountId: second.id,
    reasoningEffort: "medium",
  };
  await waitFor("the second account", () => service.ballastReadiness()(created.id, choice));
  const agent = () => {
    const found = store.get(created.id);
    if (!found) throw new Error("The agent is missing.");
    return found;
  };
  return { service, agent, choice, secondId: second.id, release };
}

it("queues an urgent Ballast move behind a running turn and applies it when the turn ends", async () => {
  const { service, agent, choice, secondId, release } = await start();
  await runCauseEffect(service.sendMessage({ agentId: agent().id, text: "HOLD this work." }));
  await waitFor("the turn to run", () => !isIdle(service, agent().id));

  expect(await Effect.runPromise(service.moveForBallast(agent(), choice))).toBe("refused");
  expect(agent().pendingRuntime).toBeUndefined();

  expect(await Effect.runPromise(service.moveForBallast(agent(), choice, true))).toBe("queue");
  expect(agent().pendingRuntime).toMatchObject({ model: MODEL, providerAccountId: secondId });
  expect(agent().providerAccountId).toBeUndefined();
  expect(isIdle(service, agent().id)).toBe(false);
  expect(existsSync(release)).toBe(false);

  await writeFile(release, "");
  await waitFor("the queued move", () => agent().providerAccountId === secondId && !agent().pendingRuntime);
  expect(agent().pinnedAccountId).toBeUndefined();
}, 60_000);

it("applies an urgent Ballast move at once when the agent is idle", async () => {
  const { service, agent, choice, secondId } = await start();
  expect(await Effect.runPromise(service.moveForBallast(agent(), choice, true))).toBe("apply");
  expect(agent()).toMatchObject({ providerAccountId: secondId });
  expect(agent().pendingRuntime).toBeUndefined();
}, 60_000);
