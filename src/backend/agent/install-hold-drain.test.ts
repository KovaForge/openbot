import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_PROVIDERS, type ConversationMessageSender } from "@openbot/contracts/ipc";
import { afterEach, describe, expect, it } from "vitest";
import { readJsonLines } from "../../../scripts/complete-lines";
import { fakeCodexProgram } from "../../../scripts/provider-fakes/codex-app-server";
import { idleAgentBrowser } from "../../../scripts/provider-fakes/host";
import { isIdle, waitFor } from "../../../scripts/wait-for";
import { AgentService } from "../agent-service";
import { AgentStore } from "../agent-store";
import { runCauseEffect } from "../effect-boundary";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";

const roots: string[] = [];
const services: AgentService[] = [];
const databases: OpenBotDatabase[] = [];
const HOLD = { leaseSeconds: 600, limitSeconds: 600, version: "0.99.0" };

async function stopAll(): Promise<void> {
  for (const service of services.splice(0)) await runCauseEffect(service.stop());
  for (const database of databases.splice(0)) database.close();
}

afterEach(async () => {
  await stopAll();
  delete process.env.OPENBOT_CODEX_PATH;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "openbot-install-hold-"));
  roots.push(root);
  const log = join(root, "turns.jsonl");
  const executable = join(root, "codex");
  await mkdir(join(root, "home"), { recursive: true });
  await writeFile(
    executable,
    fakeCodexProgram({
      setup: `const TURNS = ${JSON.stringify(log)};`,
      cases: `
        case "turn/start": {
          require("node:fs").appendFileSync(TURNS, JSON.stringify({ text: inputText(message) }) + "\\n");
          const turnId = startTurn(message);
          return setTimeout(() => finish(params.threadId, turnId), 20);
        }`,
    }),
  );
  await chmod(executable, 0o755);
  process.env.OPENBOT_CODEX_PATH = executable;
  const userData = join(root, "user-data");
  const start = async () => {
    const database = new OpenBotDatabase(userData);
    databases.push(database);
    const store = new AgentStore(userData, join(root, "home"), database);
    const service = new AgentService({
      store,
      mailbox: new MailboxStore(userData, store.sharedRoot, database),
      browser: idleAgentBrowser,
      preferredProvider: "codex",
      offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    });
    services.push(service);
    await runCauseEffect(service.initialize());
    return { service, database };
  };
  // The marks of the sent messages, in the order in which their turns started.
  const started = () =>
    readJsonLines<{ text: string }>(log).flatMap(({ text }) => text.match(/MARK-[a-z0-9]+/gu) ?? []);
  return { start, started, userData };
}

const createAgent = async (service: AgentService, name: string) => {
  const agent = await runCauseEffect(
    service.createAgent({
      name,
      description: "Test.",
      avatarSeed: "install-hold",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${name} is idle`, () => isIdle(service, agent.id) || null);
  return agent;
};

// The public type is for people. The app's tools send as a teammate through the same path.
// biome-ignore lint/nursery/noUnsafeTypeAssertion: the teammate sender type is internal to the service.
const teammate = (agentId: string) => ({ agentId, requesterIds: [] }) as unknown as ConversationMessageSender;

// The held messages stay queued, so the chat is idle when no turn runs.
const isIdleChat = (service: AgentService, agentId: string) =>
  service.listQueue(agentId).deliveries.every(({ status }) => status !== "starting" && status !== "running");

describe("install hold", () => {
  it("holds agent messages, lets a person's message pass, and starts held work in its old order", async () => {
    const { start, started } = await fixture();
    const { service } = await start();
    const sender = await createAgent(service, "Sender");
    const worker = await createAgent(service, "Worker");
    const fromAgent = teammate(sender.id);

    expect(service.holdForInstall(HOLD).held).toBe(true);
    await runCauseEffect(service.sendMessage({ agentId: worker.id, text: "MARK-agent1" }, fromAgent));
    await runCauseEffect(service.sendMessage({ agentId: worker.id, text: "MARK-agent2" }, fromAgent));
    await runCauseEffect(service.sendMessage({ agentId: worker.id, text: "MARK-person" }));
    await waitFor("the person's turn", () => started().includes("MARK-person") || null);
    await waitFor("the person's turn to end", () => isIdleChat(service, worker.id) || null);
    expect(started()).toEqual(["MARK-person"]);

    service.releaseInstallHold();
    await waitFor("the held turns", () => (started().length === 3 ? true : null));
    expect(started()).toEqual(["MARK-person", "MARK-agent1", "MARK-agent2"]);
  });

  it("starts a person's channel request past a held agent request in the same channel", async () => {
    const { start } = await fixture();
    const { service } = await start();
    const sender = await createAgent(service, "Sender");
    const worker = await createAgent(service, "Worker");
    const mike = { id: "owner-1", name: "Mike" };
    await runCauseEffect(
      service.channels.command(
        {
          type: "save",
          operationId: "create-channel",
          channelId: "channel-hold",
          draft: {
            name: "Work",
            title: "",
            instructions: "",
            members: [{ agentId: worker.id }],
            leadAgentId: worker.id,
          },
        },
        mike,
      ),
    );
    const states = () => service.channels.store.tasks("channel-hold").map(({ state }) => state);

    service.holdForInstall(HOLD);
    await runCauseEffect(
      service.channels.handoff({
        operationId: "agent-request",
        channelId: "channel-hold",
        senderAgentId: sender.id,
        senderTurnId: "turn-sender",
        text: "Held request.",
        recipientAgentIds: [worker.id],
        sourcePaths: [],
      }),
    );
    await runCauseEffect(
      service.channels.command(
        {
          type: "send",
          operationId: "person-request",
          channelId: "channel-hold",
          text: "Person request.",
          recipientAgentId: worker.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        mike,
      ),
    );
    await waitFor("the person's channel turn ends", () => states()[1] === "completed" || null);
    expect(states()).toEqual(["queued", "completed"]);

    service.releaseInstallHold();
    await waitFor("the held channel turn ends", () => states()[0] === "completed" || null);
  });

  it("starts the held work when a person cancels the hold", async () => {
    const { start, started } = await fixture();
    const { service } = await start();
    const sender = await createAgent(service, "Sender");
    const worker = await createAgent(service, "Worker");

    service.holdForInstall(HOLD);
    await runCauseEffect(service.sendMessage({ agentId: worker.id, text: "MARK-held" }, teammate(sender.id)));
    expect(started()).toEqual([]);
    expect(service.cancelInstallHold()).toEqual({ hold: null });
    await waitFor("the held turn", () => started().includes("MARK-held") || null);
  });

  it("keeps the held work and its order over a restart, which clears the hold", async () => {
    const { start, started } = await fixture();
    const first = await start();
    const sender = await createAgent(first.service, "Sender");
    const worker = await createAgent(first.service, "Worker");
    const fromAgent = teammate(sender.id);
    first.service.holdForInstall(HOLD);
    for (const mark of ["MARK-one", "MARK-two", "MARK-three"])
      await runCauseEffect(first.service.sendMessage({ agentId: worker.id, text: mark }, fromAgent));
    expect(started()).toEqual([]);
    await stopAll();

    const second = await start();
    expect(second.service.installHoldStatus()).toEqual({ hold: null });
    await waitFor("the held turns", () => (started().length === 3 ? true : null));
    expect(started()).toEqual(["MARK-one", "MARK-two", "MARK-three"]);
  });

  it("keeps held work over the restart of a switch until the script releases the hold", async () => {
    const { start, started, userData } = await fixture();
    const first = await start();
    const sender = await createAgent(first.service, "Sender");
    const worker = await createAgent(first.service, "Worker");
    first.service.holdForInstall(HOLD);
    await runCauseEffect(first.service.sendMessage({ agentId: worker.id, text: "MARK-held" }, teammate(sender.id)));
    await stopAll();
    await writeFile(
      join(userData, "install-hold.json"),
      JSON.stringify({ until: Date.now() + 60_000, version: "0.99.0" }),
    );

    const second = await start();
    expect(second.service.installHoldStatus().hold?.version).toBe("0.99.0");
    await runCauseEffect(second.service.sendMessage({ agentId: worker.id, text: "MARK-person" }));
    await waitFor("the person's turn", () => started().includes("MARK-person") || null);
    await waitFor("the person's turn to end", () => isIdleChat(second.service, worker.id) || null);
    expect(started()).toEqual(["MARK-person"]);

    second.service.releaseInstallHold();
    await waitFor("the held turn", () => started().includes("MARK-held") || null);
    expect(started()).toEqual(["MARK-person", "MARK-held"]);
  });

  it("does not skip or fail a routine run that is due during the hold", async () => {
    const { start, started } = await fixture();
    const { service, database } = await start();
    const worker = await createAgent(service, "Worker");
    service.holdForInstall(HOLD);
    const due = new Date(Date.now() + 65_000).toISOString();
    const routine = service.createRoutine({
      agentId: worker.id,
      name: "Once",
      instruction: "MARK-routine",
      active: true,
      schedule: { kind: "once", date: due.slice(0, 10), time: due.slice(11, 16) },
      timezone: "UTC",
      missedPolicy: "skip",
    });
    const runs = () => service.listRoutineRuns({ agentId: worker.id, routineId: routine.id, limit: 10 });
    const held = await waitFor("the due run", () => runs().find((run) => run.status === "queued") ?? null, 70_000);
    await waitFor(
      "the run is kept when late",
      () => database.commandResult(`routine:kept-when-late:${held.id}`) === true || null,
    );
    expect(started()).toEqual([]);

    service.releaseInstallHold();
    await waitFor("the routine turn", () => started().includes("MARK-routine") || null);
    await waitFor("the run ends", () => runs().find((run) => run.id === held.id && run.status === "succeeded") ?? null);
  }, 100_000);
});
