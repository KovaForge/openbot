import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSummary, ChannelTask, ChannelTaskRecovery } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { channelFailure } from "../src/backend/channel-effects";
import { ChannelImages } from "../src/backend/channel-images";
import { ChannelRequestReturns } from "../src/backend/channel-request-returns";
import { ChannelService } from "../src/backend/channel-service";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { CHANNEL_RETURN_KEY_PREFIX, MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";

const OUT = resolve(import.meta.dirname, "../.openbot-build/channel-task-recovery-e2e");
const PERSON = { id: "member-e2e", name: "Owner" };
const WAIT_MS = 5_000;

interface Step {
  case: string;
  failedAgent: string;
  state: string;
  owner: string | null;
  note: string | null;
}
const report: { steps: Step[]; passed: boolean; failure?: string } = { steps: [], passed: false };

const agent = (id: string, name: string): AgentSummary => ({
  id,
  name,
  title: "",
  description: "",
  notifications: false,
  provider: "codex",
  model: "gpt-5.5",
  reasoningEffort: "xhigh",
  threadId: null,
  workspacePath: "/workspace",
  preview: "",
  updatedAt: null,
  avatarSeed: id,
  avatarHue: null,
  avatarUrl: null,
});
const lead = agent("agent-lead", "Lead");
const writer = agent("agent-writer", "Writer");
const helper = agent("agent-helper", "Helper");
const agents = [lead, writer, helper];

let mode: ChannelTaskRecovery = "reassign";
const limited = new Set<string>();
const unready = new Set<string>();
const sessionResets: { agentId: string; threadId: string }[] = [];
let generateHandler: () => Effect.Effect<string, ReturnType<typeof channelFailure>> = () => Effect.never;
const backups = new Map<string, string[]>();
const backupsUsed = new Map<string, number>();
const backupFailures: { agentId: string; failure: string }[] = [];

const directory = await mkdtemp(join(tmpdir(), "openbot-channel-task-recovery-"));
const database = new OpenBotDatabase(directory);
let channels: ChannelService | null = null;

async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 5));
  }
}

try {
  await Effect.runPromise(database.initialize());
  const mailbox = new MailboxStore(directory, join(directory, "shared"), database);
  const service = new ChannelService(database, mailbox, new ChannelImages(join(directory, "channel-images")), {
    agents: () => agents,
    generate: () => generateHandler(),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => true,
    usageLimited: (agentId) => limited.has(agentId),
    memberReady: (agentId) => !unready.has(agentId),
    routingReady: (leadId, fallbackIds) => [leadId, ...fallbackIds].some((id) => !limited.has(id) && !unready.has(id)),
    resetSession: (agentId, threadId) =>
      Effect.sync(() => {
        sessionResets.push({ agentId, threadId });
      }),
    failedTaskRecovery: () => mode,
    backupCount: (agentId) => backups.get(agentId)?.length ?? 0,
    continueOnBackup: (agentId, failure) => {
      const list = backups.get(agentId) ?? [];
      const used = backupsUsed.get(agentId) ?? 0;
      const next = list[used];
      if (next === undefined) return null;
      backupsUsed.set(agentId, used + 1);
      backupFailures.push({ agentId, failure });
      return next;
    },
    changed: () => {},
    error: (error) => {
      throw error;
    },
  });
  channels = service;
  const returns = new ChannelRequestReturns(service, mailbox, {
    agentExists: (agentId) => agents.some((item) => item.id === agentId),
    taskOpen: () => false,
    delivered: () => Effect.void,
    error: (error) => {
      throw error;
    },
  });
  returns.restore();
  const channelId = randomUUID();
  await runCauseEffect(
    service.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId,
        draft: {
          name: "Team",
          title: "Task recovery",
          instructions: "",
          members: agents.map((item) => ({ agentId: item.id })),
          leadAgentId: lead.id,
        },
      },
      PERSON,
    ),
  );

  const taskOf = (id: string) => service.store.tasks(channelId).find((item) => item.id === id);

  const start = async (text: string, owner: AgentSummary): Promise<ChannelTask> => {
    await runCauseEffect(
      service.handoff({
        operationId: randomUUID(),
        channelId,
        senderAgentId: lead.id,
        text,
        recipientAgentIds: [owner.id],
        sourcePaths: [],
      }),
    );
    return until(
      () => service.store.tasks(channelId).find((item) => item.parentTaskId === null && item.instruction === text),
      `the task "${text}"`,
    );
  };

  const runTurn = async (
    name: string,
    taskId: string,
    status: "failed" | "completed",
    answer?: string,
    stepKinds: readonly ("tool" | "reasoning" | "message")[] = [],
  ): Promise<Step> => {
    const task = taskOf(taskId);
    assert.ok(task?.ownerAgentId, `${name}: the task has no owner.`);
    assert.equal(task.state, "queued", `${name}: the task is not queued before its turn.`);
    const owner = task.ownerAgentId;
    const turnId = `turn-${randomUUID()}`;
    const { threadId } = service.store.context(channelId, owner);
    const messagesBefore = service.store.messages(channelId).length;
    service.store.update(service.store.get(channelId), {
      tasks: [{ ...task, state: "running" }],
      assignments: [
        {
          id: randomUUID(),
          channelId,
          taskId,
          agentId: owner,
          taskRevision: task.revision,
          requestMessageId: task.requestMessageId,
          resources: [],
          deliveryId: null,
          turnId,
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });
    if (answer !== undefined)
      service.store.update(service.store.get(channelId), {
        messages: [
          {
            id: `${turnId}:assistant`,
            channelId,
            sequence: 0,
            author: { kind: "agent", id: owner, name: agents.find((item) => item.id === owner)?.name ?? owner },
            taskId,
            superseded: false,
            message: {
              id: `${turnId}:assistant`,
              turnId,
              author: "assistant",
              text: answer,
              createdAt: new Date().toISOString(),
              status: "completed",
              ...(stepKinds.length
                ? {
                    trace: {
                      startedAt: new Date().toISOString(),
                      endedAt: new Date().toISOString(),
                      steps: stepKinds.map((kind, index) => ({
                        id: `${turnId}:step-${index}`,
                        kind,
                        startedAt: new Date().toISOString(),
                        endedAt: new Date().toISOString(),
                      })),
                    },
                  }
                : {}),
            },
          },
        ],
      });
    service.event({ type: "turn-completed", agentId: owner, threadId, turnId, status });
    const after = await until(() => {
      const current = taskOf(taskId);
      return current && current.state !== "running" ? current : undefined;
    }, `${name}: the turn ends`);
    const note =
      service.store
        .messages(channelId)
        .slice(messagesBefore)
        .find((message) => message.author.kind === "coordinator" && message.taskId === taskId)?.message.text ?? null;
    const step = { case: name, failedAgent: owner, state: after.state, owner: after.ownerAgentId, note };
    report.steps.push(step);
    return step;
  };

  const first = await start("Reassign mode", writer);
  let step = await runTurn("reassign: first failure", first.id, "failed");
  assert.equal(step.state, "queued", "The first failure did not continue by itself.");
  assert.equal(step.owner, writer.id, "The first failure did not continue with the same agent.");
  assert.match(step.note ?? "", /continues once by itself/);
  step = await runTurn("reassign: second failure", first.id, "failed");
  assert.equal(step.state, "queued", "The second failure was not reassigned.");
  assert.equal(step.owner, lead.id, "A root task was not reassigned to the lead.");
  assert.match(step.note ?? "", /moved to Lead/);
  step = await runTurn("reassign: third failure", first.id, "failed");
  assert.equal(step.state, "failed", "A third failure did not stop for the user.");
  assert.equal(step.note, null, "The stop for the user still posted a recovery note.");

  const healed = await start("Heals after continue", writer);
  await runTurn("heal: failure", healed.id, "failed");
  step = await runTurn("heal: success", healed.id, "completed");
  assert.equal(step.state, "completed", "A continued task that then worked did not complete.");

  const announced = await start("Stops after its opening line", writer);
  step = await runTurn(
    "announce only: first turn",
    announced.id,
    "completed",
    "I'll check the OpenBot codebase rules, how agents are rendered in Channel views, and what model and quota data the app already exposes.",
  );
  assert.equal(step.state, "queued", "A turn that only announced its work completed the task.");
  assert.equal(step.owner, writer.id, "The announce-only task did not continue with the same agent.");
  assert.match(step.note ?? "", /ended after a plan with no result, so it continues once by itself/);
  step = await runTurn(
    "announce only: second turn",
    announced.id,
    "completed",
    "I'll check the screenshot to see the exact spot in the Channel conversation, read the OpenBot repo rules, and find where agent names and provider quota info live.",
  );
  assert.equal(step.state, "failed", "A second announce-only turn showed the task as done.");
  assert.match(step.note ?? "", /ended after a plan with no result again, so it is stalled/);
  assert.equal(taskOf(announced.id)?.error, sourceText("error.backend.channelTaskStalled"));

  const toolless = ["reasoning", "message"] as const;
  const opening =
    "I'm taking over the Image Effects browser work for ShareX Canary, starting by checking the state of both repos and available team models before planning and building Part 1 (website) and Part 2 (Canary).";
  const stalled = await start("Toolless opening line", writer);
  step = await runTurn("toolless opening: first turn", stalled.id, "completed", opening, toolless);
  assert.equal(step.state, "queued", "A toolless opening line completed the task.");
  step = await runTurn("toolless opening: second turn", stalled.id, "completed", opening, toolless);
  assert.equal(step.state, "failed", "A second toolless opening line did not stall the task.");
  await runCauseEffect(returns.reconcile(channelId));
  const returned = mailbox.deliveryForKey(
    `${CHANNEL_RETURN_KEY_PREFIX}${stalled.id}:${taskOf(stalled.id)?.revision}:failed`,
  );
  const returnedText = JSON.stringify(returned);
  assert.match(returnedText, /Status: blocked/, "The sender did not learn that the task is stalled.");
  assert.ok(
    !returnedText.includes("Image Effects browser work"),
    "The opening line returned to the sender as a result.",
  );

  for (const [name, text] of [
    ["picking up", "Got it. I am picking this up now, starting with the website repo."],
    ["taking it on", "I'm taking this on."],
    ["starting by", "I'm starting by reading both repos, then planning."],
    ["curly apostrophe", "**I’m now taking over** the branch and the open pull request."],
  ] as const) {
    const variant = await start(`Variant ${name}`, writer);
    step = await runTurn(`variant ${name}`, variant.id, "completed", text, toolless);
    assert.equal(step.state, "queued", `The opening line "${text}" completed the task.`);
  }

  for (const [name, text, kinds] of [
    ["plain answer", "Yes, the flag is --dry-run.", toolless],
    ["gerund subject", "Starting the server needs sudo.", toolless],
    ["gerund subject taking over", "Taking over the lease needs admin rights.", toolless],
    ["choice with its reason", "I'm starting with the smallest migration because it is reversible.", toolless],
    ["start by with its reason", "I'm starting by dropping the index, since it is unused.", toolless],
    ["answer after opener", "I'm checking my notes. The port is 8080.", toolless],
    ["question", "I'm taking over. Which repository do you want first?", toolless],
    ["tool ran", "I'm taking over the release checks.", ["tool", "message"]],
    ["no trace", "I'm taking over the release checks.", []],
  ] as const) {
    const real = await start(`Real ${name}`, writer);
    step = await runTurn(`real ${name}`, real.id, "completed", text, kinds);
    assert.equal(step.state, "completed", `"${text}" (${name}) did not complete the task.`);
    assert.equal(step.note, null, `"${text}" (${name}) posted a continue note.`);
  }
  const reported = await start("Short real result", writer);
  step = await runTurn("real result", reported.id, "completed", "No stalled tasks found across the last 4 pages.");
  assert.equal(step.state, "completed", "A short real result did not complete the task.");
  assert.equal(step.note, null, "A short real result posted a continue note.");

  const leadTask = await start("Lead fails", lead);
  await runTurn("lead: first failure", leadTask.id, "failed");
  step = await runTurn("lead: second failure", leadTask.id, "failed");
  assert.equal(step.owner, writer.id, "The lead's failed task did not move to another member.");

  const spent = await start("Usage limit", helper);
  limited.add(helper.id);
  step = await runTurn("limit: failure", spent.id, "failed");
  assert.equal(step.state, "queued");
  assert.equal(step.owner, helper.id, "A task of an agent out of quota moved instead of waiting.");
  assert.match(step.note ?? "", /waits for the quota to reset/);
  step = await runTurn("limit: second failure", spent.id, "failed");
  assert.equal(step.owner, helper.id, "A second failure at the limit moved the task instead of waiting.");
  step = await runTurn("limit: third failure", spent.id, "failed");
  assert.equal(step.owner, lead.id, "Two quota waits used up the reassign step.");
  step = await runTurn("limit: failure of the new owner", spent.id, "failed");
  assert.equal(step.state, "failed", "The task did not stop after it moved once.");
  limited.delete(helper.id);

  const parent = await start("Parent", writer);
  const child: ChannelTask = {
    ...parent,
    id: randomUUID(),
    parentTaskId: parent.id,
    rootTaskId: parent.id,
    ownerAgentId: helper.id,
    instruction: "Child",
    state: "queued",
    revision: 1,
    dependencies: [],
  };
  service.store.update(service.store.get(channelId), {
    tasks: [{ ...parent, state: "waiting", dependencies: [child.id], revision: parent.revision + 1 }, child],
  });
  await runTurn("subtask: first failure", child.id, "failed");
  step = await runTurn("subtask: second failure", child.id, "failed");
  assert.equal(step.owner, writer.id, "A failed subtask did not move to the agent that delegated it.");
  assert.equal(taskOf(parent.id)?.state, "waiting", "The parent stopped waiting while its subtask was recovered.");

  const failBeforeStart = async (name: string, taskId: string): Promise<Step> => {
    const task = taskOf(taskId);
    assert.ok(task?.ownerAgentId, `${name}: the task has no owner.`);
    const owner = task.ownerAgentId;
    const deliveryId = `delivery-${randomUUID()}`;
    const messagesBefore = service.store.messages(channelId).length;
    service.store.update(service.store.get(channelId), {
      assignments: [
        {
          id: randomUUID(),
          channelId,
          taskId,
          agentId: owner,
          taskRevision: task.revision,
          requestMessageId: task.requestMessageId,
          resources: [],
          deliveryId,
          turnId: null,
          state: "starting",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });
    await runCauseEffect(service.deliveryFailed(deliveryId, "The session did not start in time."));
    const after = taskOf(taskId);
    assert.ok(after);
    const note =
      service.store
        .messages(channelId)
        .slice(messagesBefore)
        .find((message) => message.author.kind === "coordinator" && message.taskId === taskId)?.message.text ?? null;
    const step = { case: name, failedAgent: owner, state: after.state, owner: after.ownerAgentId, note };
    report.steps.push(step);
    return step;
  };

  const early = await start("Fails before its turn starts", writer);
  step = await failBeforeStart("start: failure before the turn", early.id);
  assert.equal(step.state, "queued", "A failure before the turn started showed the card at once.");
  assert.equal(step.owner, writer.id);
  assert.match(step.note ?? "", /did not start in time/);

  const resumed = await start("Person continues after the card", writer);
  await runTurn("resume: first failure", resumed.id, "failed");
  await runTurn("resume: second failure", resumed.id, "failed");
  step = await runTurn("resume: third failure", resumed.id, "failed");
  assert.equal(step.state, "failed");
  await runCauseEffect(
    service.command(
      { type: "resume", operationId: randomUUID(), channelId, taskId: resumed.id, recipientAgentId: null },
      PERSON,
    ),
  );
  await until(() => (taskOf(resumed.id)?.state === "queued" ? true : undefined), "the person's Continue");
  step = await runTurn("resume: failure after the person's Continue", resumed.id, "failed");
  assert.equal(step.state, "queued", "A person's Continue did not give the task a new recovery budget.");
  assert.match(step.note ?? "", /continues once by itself/);

  backups.set(writer.id, ["backup-one", "backup-two"]);
  backupsUsed.set(writer.id, 0);
  const chain = await start("Backup chain", writer);
  step = await runTurn("backups: first failure", chain.id, "failed");
  assert.equal(step.state, "queued");
  assert.equal(step.owner, writer.id, "The first failure did not stay with the agent for its first backup.");
  assert.match(step.note ?? "", /continues on the backup model backup-one/);
  step = await runTurn("backups: second failure", chain.id, "failed");
  assert.equal(step.owner, writer.id, "The second failure did not stay with the agent for its second backup.");
  assert.match(step.note ?? "", /continues on the backup model backup-two/);
  step = await runTurn("backups: third failure", chain.id, "failed");
  assert.equal(step.owner, lead.id, "The task did not move to another agent after the last backup failed.");
  assert.match(step.note ?? "", /moved to Lead/);
  step = await runTurn("backups: failure of the new owner", chain.id, "failed");
  assert.equal(step.state, "failed", "The task did not stop after the new owner failed.");
  assert.equal(backupFailures.length, 2, "A backup was used more often than the agent has backups.");
  assert.ok(backupFailures.every((item) => item.agentId === writer.id && item.failure.length > 0));

  backupsUsed.set(writer.id, 2);
  const spentBackups = await start("Backups already used", writer);
  step = await runTurn("backups used: failure", spentBackups.id, "failed");
  assert.equal(step.owner, lead.id, "An agent with no ready backup did not hand the task on at once.");

  backups.set(helper.id, ["helper-backup"]);
  backupsUsed.set(helper.id, 0);
  const late = await start("Backups after a plain continue", lead);
  await runTurn("new owner backups: lead failure", late.id, "failed");
  step = await runTurn("new owner backups: lead second failure", late.id, "failed");
  assert.equal(step.owner, writer.id);
  backupsUsed.set(writer.id, 0);
  step = await runTurn("new owner backups: writer failure", late.id, "failed");
  assert.equal(step.owner, writer.id, "The new owner did not try its own backups.");
  assert.match(step.note ?? "", /backup-one/);

  mode = "continue";
  backups.set(writer.id, ["backup-one"]);
  backupsUsed.set(writer.id, 0);
  const onBackup = await start("Continue mode with a backup", writer);
  step = await runTurn("continue with backup: first failure", onBackup.id, "failed");
  assert.match(step.note ?? "", /continues on the backup model backup-one/);
  step = await runTurn("continue with backup: second failure", onBackup.id, "failed");
  assert.equal(step.state, "failed", "Continue mode reassigned the task after the backups.");
  backups.clear();

  const once = await start("Continue mode", writer);
  step = await runTurn("continue: first failure", once.id, "failed");
  assert.equal(step.state, "queued");
  assert.equal(step.owner, writer.id);
  step = await runTurn("continue: second failure", once.id, "failed");
  assert.equal(step.state, "failed", "Continue mode reassigned the task.");

  mode = "ask";
  const asked = await start("Ask mode", writer);
  step = await runTurn("ask: failure", asked.id, "failed");
  assert.equal(step.state, "failed", "Ask mode recovered the task without the user.");
  assert.equal(step.note, null);

  mode = "reassign";
  const failDelivery = async (name: string, taskId: string, reason: string): Promise<Step> => {
    const task = taskOf(taskId);
    assert.ok(task?.ownerAgentId, `${name}: the task has no owner.`);
    assert.equal(task.state, "queued", `${name}: the task is not queued before failure.`);
    const owner = task.ownerAgentId;
    const deliveryId = `delivery-${randomUUID()}`;
    const messagesBefore = service.store.messages(channelId).length;
    service.store.update(service.store.get(channelId), {
      tasks: [{ ...task, state: "running" }],
      assignments: [
        {
          id: randomUUID(),
          channelId,
          taskId,
          agentId: owner,
          taskRevision: task.revision,
          requestMessageId: task.requestMessageId,
          resources: [],
          deliveryId,
          turnId: null,
          state: "starting",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });
    await runCauseEffect(service.deliveryFailed(deliveryId, reason));
    const after = await until(() => {
      const current = taskOf(taskId);
      return current && current.state !== "running" ? current : undefined;
    }, `${name}: the failure settles`);
    const note =
      service.store
        .messages(channelId)
        .slice(messagesBefore)
        .find((message) => message.author.kind === "coordinator" && message.taskId === taskId)?.message.text ?? null;
    const result = { case: name, failedAgent: owner, state: after.state, owner: after.ownerAgentId, note };
    report.steps.push(result);
    return result;
  };

  backups.set(writer.id, ["backup-one"]);
  backupsUsed.set(writer.id, 1);
  const notFoundTask = await start("Stale session 404", writer);
  const resetsBefore404 = sessionResets.length;
  step = await failDelivery(
    "404: first stale session failure",
    notFoundTask.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued", "A stale-session 404 did not auto-continue.");
  assert.equal(step.owner, writer.id, "A stale-session 404 moved away before rotating the session.");
  assert.equal(sessionResets.length, resetsBefore404 + 1, "A stale-session 404 did not reset the provider session.");
  unready.add(lead.id);
  step = await failDelivery(
    "404: second failure with no backups left skips unready lead and reassigns to helper",
    notFoundTask.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued");
  assert.equal(step.owner, helper.id, "Reassignment picked an unready member instead of a healthy one.");

  backups.set(writer.id, ["backup-one"]);
  backupsUsed.set(writer.id, 0);
  const persistent404Task = await start("Persistent 404 with unused backup", writer);
  const resetsBeforePersistent404 = sessionResets.length;
  step = await failDelivery(
    "persistent 404: first failure resets session",
    persistent404Task.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued");
  assert.equal(step.owner, writer.id);
  assert.equal(sessionResets.length, resetsBeforePersistent404 + 1);
  step = await failDelivery(
    "persistent 404: second failure moves to unused backup",
    persistent404Task.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued", "Persistent 404 did not fail over to the agent's unused backup.");
  assert.equal(step.owner, writer.id);
  assert.match(step.note ?? "", /continues on the backup model backup-one/);
  assert.equal(sessionResets.length, resetsBeforePersistent404 + 2);
  step = await failDelivery(
    "persistent 404: third failure skips unready lead and reassigns to helper",
    persistent404Task.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued");
  assert.equal(step.owner, helper.id);

  mode = "continue";
  backups.set(writer.id, ["backup-one"]);
  backupsUsed.set(writer.id, 0);
  const continue404Task = await start("Continue mode persistent 404 with unused backup", writer);
  step = await failDelivery(
    "continue 404: first failure resets session",
    continue404Task.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued");
  assert.equal(step.owner, writer.id);
  step = await failDelivery(
    "continue 404: second failure moves to unused backup",
    continue404Task.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "queued");
  assert.equal(step.owner, writer.id);
  assert.match(step.note ?? "", /continues on the backup model backup-one/);
  step = await failDelivery(
    "continue 404: third failure stops without reassigning",
    continue404Task.id,
    "⚠ NOT_FOUND (code 404): Requested entity was not found.",
  );
  assert.equal(step.state, "failed");
  mode = "reassign";

  const startFailTask = await start("Provider start failure", writer);
  const resetsBeforeStart = sessionResets.length;
  step = await failDelivery(
    "start failed: resets session and retries",
    startFailTask.id,
    "The provider could not start this assignment. Resume to try again.",
  );
  assert.equal(step.state, "queued");
  assert.equal(step.owner, writer.id);
  assert.equal(sessionResets.length, resetsBeforeStart + 1, "Start failure did not reset the stale session.");
  unready.delete(lead.id);
  backups.clear();
  backupsUsed.clear();

  limited.add(lead.id);
  generateHandler = () => Effect.succeed(JSON.stringify({ agentId: helper.id }));
  await runCauseEffect(
    service.command(
      {
        type: "send",
        operationId: randomUUID(),
        channelId,
        text: "Route while lead is limited",
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
      PERSON,
    ),
  );
  const routedTask = await until(
    () =>
      service.store
        .tasks(channelId)
        .find((item) => item.instruction === "Route while lead is limited" && item.ownerAgentId === helper.id),
    "routing while lead is limited",
  );
  assert.equal(routedTask.state, "queued");
  assert.equal(routedTask.ownerAgentId, helper.id);

  limited.delete(lead.id);
  unready.add(lead.id);
  unready.add(writer.id);
  unready.add(helper.id);
  generateHandler = () => Effect.fail(channelFailure(new Error(sourceText("error.backend.channelLeadUsageLimit"))));
  await runCauseEffect(
    service.command(
      {
        type: "send",
        operationId: randomUUID(),
        channelId,
        text: "Route when all models hit limit",
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
      PERSON,
    ),
  );
  await new Promise((done) => setTimeout(done, 50));
  const heldRoutingTask = service.store
    .tasks(channelId)
    .find((item) => item.instruction === "Route when all models hit limit");
  assert.ok(heldRoutingTask, "The held routing task was not created.");
  assert.equal(heldRoutingTask.state, "queued", "A usage-limited routing failure paused the task permanently.");
  assert.equal(heldRoutingTask.error, null);
  unready.clear();

  report.passed = true;
} catch (error) {
  report.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  if (channels) await Effect.runPromise(channels.stop());
  database.close();
  await rm(directory, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
