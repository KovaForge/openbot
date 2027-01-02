import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCodexProgram } from "../../scripts/provider-fakes/codex-app-server";
import { idleAgentBrowser } from "../../scripts/provider-fakes/host";
import { isIdle, waitFor } from "../../scripts/wait-for";
import { discoverTools, visibleDynamicTools } from "./agent/tool-catalog";
import { AgentService } from "./agent-service";
import { AgentStore } from "./agent-store";
import { runCauseEffect } from "./effect-boundary";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";
import { NO_PROVIDER_CREDENTIALS } from "./provider-drivers";

const MODEL = "gpt-6-luna";
const REFUSED = "Side threads are turned off on this server";
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

async function start() {
  const root = await mkdtemp(join(tmpdir(), "openbot-side-threads-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const userData = join(root, "user-data");
  const codex = join(root, "codex");
  await mkdir(home, { recursive: true });
  await writeFile(
    codex,
    fakeCodexProgram({
      logPath: join(root, "codex.jsonl"),
      setup: "threads = process.pid * 1000;",
      cases: `
    case "account/read": return reply(message, { account: { type: "chatgpt", email: "a@example.com" } });
    case "model/list": return reply(message, { data: [{ model: ${JSON.stringify(MODEL)}, displayName: "GPT-6 Luna" }] });
    case "turn/start": {
      const turnId = startTurn(message, "turn-" + process.pid + "-" + ++turns);
      return finish(params.threadId, turnId);
    }`,
    }),
    { mode: 0o755 },
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("CODEX_HOME", join(home, ".codex"));
  vi.stubEnv("OPENBOT_CODEX_PATH", codex);
  const database = new OpenBotDatabase(userData);
  cleanups.push(() => database.close());
  const store = new AgentStore(userData, home, database);
  const setting = { enabled: true };
  const service = new AgentService({
    store,
    mailbox: new MailboxStore(userData, store.sharedRoot, store.database),
    browser: idleAgentBrowser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    credentials: NO_PROVIDER_CREDENTIALS,
    sideThreads: () => setting.enabled,
  });
  cleanups.push(() => runCauseEffect(service.stop()));
  await runCauseEffect(service.initialize());
  const agent = await runCauseEffect(
    service.createAgent({
      name: "Lead",
      description: "",
      avatarSeed: "lead",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first turn to end", () => isIdle(service, agent.id));
  return { service, setting, agentId: agent.id };
}

it("refuses to start or type in a side thread while the setting is off", async () => {
  const { service, setting, agentId } = await start();
  const task = await runCauseEffect(service.startTask({ agentId, text: "Look at the build." }));
  await waitFor("the thread turn to end", () => isIdle(service, agentId));
  const count = () => service.listTasks(agentId).tasks.length;

  setting.enabled = false;
  const refusal = (failure: unknown) => service.failureReasons(failure).join(" ");
  const started = await runCauseEffect(service.startTask({ agentId, text: "Another job." })).catch(refusal);
  expect(started).toContain(REFUSED);
  const typed = await runCauseEffect(service.sendMessage({ agentId, taskId: task.id, text: "One more thing." })).catch(
    refusal,
  );
  expect(typed).toContain(REFUSED);
  expect(count()).toBe(1);
  await runCauseEffect(service.sendMessage({ agentId, text: "This goes to the chat." }));

  setting.enabled = true;
  await waitFor("the chat turn to end", () => isIdle(service, agentId));
  await runCauseEffect(service.sendMessage({ agentId, taskId: task.id, text: "One more thing." }));
  await waitFor("the last turn to end", () => isIdle(service, agentId));
}, 60_000);

it("does not offer the start tool while the setting is off", () => {
  const names = (sideThreads: boolean) =>
    visibleDynamicTools("codex", { sideThreads }).flatMap((namespace) => namespace.tools.map((tool) => tool.name));
  expect(names(true)).toContain("start_task");
  expect(names(false)).not.toContain("start_task");
  const found = (sideThreads: boolean) =>
    JSON.stringify(
      discoverTools(
        {
          threadId: "t",
          turnId: "t",
          callId: "c",
          namespace: "openbot",
          tool: "tool_search",
          arguments: { query: "start task" },
        },
        "codex",
        sideThreads,
      ),
    );
  expect(found(true)).toContain("start_task");
  expect(found(false)).not.toContain("start_task");
});
