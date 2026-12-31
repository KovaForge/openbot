import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelMessage, ChannelTask } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import {
  CHANNEL_COMPUTER_GONE_NOTE,
  ChannelComputerHandoff,
  type ChannelComputerHandoffRequest,
  createChannelComputerHandoffFileStore,
  resolveChannelHandoffRequesters,
} from "../src/backend/agent/channel-computer-handoff";
import { runUserComputerTool } from "../src/backend/agent/client-computer-tools";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { ClientComputerHub } from "../src/main/client-computer-hub";
import { ClientComputerPolicyStore } from "../src/main/client-computer-policy-store";
import { agentSummary, createChannelService, untilDefined } from "./channel-service-e2e-support";

const MEMBER = { id: "member-lee", name: "Lee" };
const OTHER = { id: "member-eve", name: "Eve" };
const AGENT = { id: "agent-lion", name: "Lion" };
const COMPUTER_ID = "machine-lee";
const SESSION = "session-lee";

export async function checkChannelComputerInPlace(
  check: (name: string, passed: boolean, evidence: unknown) => void,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "openbot-channel-computer-"));
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  const policy = new ClientComputerPolicyStore(join(root, "policy.json"));
  const hub = new ClientComputerHub(
    { presenceMs: 60_000, reconnectMs: 3_000, waitMs: () => 5_000 },
    () => null,
    undefined,
    {
      serverOwnerMemberId: () => null,
      memberName: (id) => id,
      isActiveMember: () => true,
      canUseSharedComputer: () => false,
      canContinueWithAgent: (owner, computer, agent) => policy.canContinueWithAgent(owner, computer, agent),
      hasContinueAgent: (owner, agent) => policy.hasContinueAgent(owner, agent),
      addContinueAgent: (owner, computer, agent) => {
        policy.addContinueAgent(owner, computer, agent);
      },
      recordUsage: (entry) => policy.recordUsage(entry),
    },
  );
  hub.subscribe((memberId, sessionId, event) => {
    if (!("command" in event)) return true;
    queueMicrotask(() =>
      hub.resolve(memberId, sessionId, { id: event.id, ok: true, result: { text: "laptop-output", image: null } }),
    );
    return true;
  });
  const connect = () =>
    hub.setPresence(MEMBER.id, SESSION, {
      sharing: true,
      computer: {
        id: COMPUTER_ID,
        name: "lee-laptop",
        platform: "linux",
        home: "/home/lee",
        shell: "/bin/bash",
        access: "full",
      },
    });

  const { service } = createChannelService(database, root, {
    agents: () => [agentSummary({ id: AGENT.id, name: AGENT.name })],
    personAgentLevel: () => "chat",
  });
  const channelId = randomUUID();
  await runCauseEffect(
    service.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId,
        draft: {
          name: "Games",
          title: "Games",
          instructions: "",
          members: [{ agentId: AGENT.id }],
          leadAgentId: AGENT.id,
        },
      },
      MEMBER,
    ),
  );
  const resumed: string[] = [];
  const notes: string[] = [];
  const handoffOptions = {
    clientComputer: hub,
    serverId: () => "server",
    personAgentLevel: () => "chat" as const,
    createPrivateThread: () => {
      throw new Error("Channel work moved to a private thread.");
    },
    startPrivateTurn: () => Effect.die(new Error("Channel work moved to a private thread.")),
    postOfflineNote: () => {},
    postChannelNote: (note: { text: string }) => Effect.sync(() => notes.push(note.text)),
    resumeChannelRequest: (input: Parameters<typeof service.resumeComputerRequest>[0]) =>
      service.resumeComputerRequest(input).pipe(Effect.tap((outcome) => Effect.sync(() => resumed.push(outcome)))),
    fork: (work: Effect.Effect<void>) => {
      Effect.runFork(work);
    },
    store: createChannelComputerHandoffFileStore(join(root, "handoffs.json")),
  };
  const handoff = new ChannelComputerHandoff(handoffOptions);
  let restarted: ChannelComputerHandoff | null = null;
  await runCauseEffect(handoff.restore());

  const request = (channelTaskId: string): ChannelComputerHandoffRequest => ({
    channelId,
    channelTaskId,
    memberId: MEMBER.id,
    senderMember: MEMBER,
    text: "Start the game on my laptop",
  });
  const offer = (channelTaskId: string, requesters: string[], people: string[] | null = []) =>
    handoff.offer(
      AGENT.id,
      resolveChannelHandoffRequesters(requesters, people, request(channelTaskId)),
      request(channelTaskId),
    );
  const run = () =>
    Effect.runPromise(
      runUserComputerTool(hub, [MEMBER.id], AGENT, { action: "run", command: "echo hi" }, "allowed-channel"),
    );

  try {
    connect();
    const first = offer("task-1", []);
    if (first.status === "ask") first.workHere();
    const second = offer("task-1", []);
    const ran = await run();
    const followUp = offer("task-2", []);
    const ranAgain = await run();
    const usage = policy.recentUsage(MEMBER.id, COMPUTER_ID);
    check(
      "a channel requester who allows the agent once runs in the channel, and later messages do too, with the log marked",
      first.status === "ask" &&
        second.status === "here" &&
        ran.success &&
        followUp.status === "here" &&
        ranAgain.success &&
        usage.length === 2 &&
        usage.every((entry) => entry.channel === true && entry.requesterMemberId === MEMBER.id),
      { first: first.status, second: second.status, ran, followUp: followUp.status, usage },
    );

    const otherMember = offer("task-3", [OTHER.id]);
    const steeredByOther = offer("task-3", [], [OTHER.id]);
    const mixed = offer("task-3", [], [MEMBER.id, OTHER.id]);
    const agentWork = handoff.offer(AGENT.id, null, request("task-3"));
    check(
      "another member, mixed requesters and agent work never reach the requester's computer",
      [otherMember, steeredByOther, mixed, agentWork].every((answer) => answer.status === "ineligible"),
      { otherMember, steeredByOther, mixed, agentWork },
    );

    policy.setPolicy(MEMBER.id, COMPUTER_ID, false, []);
    const revoked = offer("task-4", []);
    const revokedRun = await run();
    check("removing the permission takes effect on the next call", revoked.status === "ask" && !revokedRun.success, {
      revoked: revoked.status,
      revokedRun,
    });

    policy.setPolicy(MEMBER.id, COMPUTER_ID, false, [AGENT.id]);
    await runCauseEffect(
      service.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text: "@Lion start the game on my laptop",
          recipientAgentId: AGENT.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        MEMBER,
      ),
    );
    const [sent] = service.store.tasks(channelId);
    if (!sent) throw new Error("The channel has no task.");
    hub.sessionEnded(SESSION);
    const offline = offer(sent.id, []);
    await runCauseEffect(handoff.flush());
    handoff.dispose();
    service.store.update(service.store.get(channelId), {
      tasks: [{ ...sent, state: "completed", revision: sent.revision + 1 }],
    });
    const after = new ChannelComputerHandoff(handoffOptions);
    restarted = after;
    await runCauseEffect(after.restore());
    connect();
    const next = await untilDefined(
      () => service.store.tasks(channelId).find((task) => task.id !== sent.id),
      "the waiting request resumes in the channel",
    );
    await untilDefined(() => (after.channelWaitCount() === 0 ? true : undefined), "the wait ends");
    check(
      "an offline computer keeps the request across a restart and resumes it in the same channel",
      offline.status === "waiting" &&
        resumed.join() === "resumed" &&
        next.channelId === channelId &&
        next.ownerAgentId === AGENT.id &&
        next.requestMessageId === sent.requestMessageId &&
        next.parentTaskId === null &&
        next.instruction.includes(sent.instruction),
      { offline: offline.status, resumed, next },
    );

    await runCauseEffect(after.flush());
    after.dispose();
    const live = new ChannelComputerHandoff(handoffOptions);
    restarted = live;
    await runCauseEffect(live.restore());
    const ask = (channelTaskId: string) => live.offer(AGENT.id, [MEMBER.id], request(channelTaskId));

    policy.setPolicy(MEMBER.id, COMPUTER_ID, false, []);
    hub.sessionEnded(SESSION);
    const declineCard = ask("task-5");
    if (declineCard.status !== "ask") throw new Error("No card.");
    const queued = declineCard.workHere();
    const again = ask("task-5");
    declineCard.decline();
    const afterDecline = live.channelWaitCount();
    connect();
    check(
      "a later refusal cancels the waiting grant, and a repeated call shows no second card meanwhile",
      queued === "waiting" &&
        again.status === "waiting" &&
        afterDecline === 0 &&
        !policy.canContinueWithAgent(MEMBER.id, COMPUTER_ID, AGENT.id),
      { queued, again: again.status, afterDecline },
    );

    policy.setPolicy(MEMBER.id, "machine-replaced", false, [AGENT.id]);
    const replaced = ask("task-6");
    check(
      "a tick on a computer that is gone does not keep a connected computer waiting",
      replaced.status === "ask" && live.channelWaitCount() === 0,
      { replaced: replaced.status },
    );
    policy.setPolicy(MEMBER.id, "machine-replaced", false, []);

    policy.setPolicy(MEMBER.id, COMPUTER_ID, false, [AGENT.id]);
    hub.sessionEnded(SESSION);
    const channelTasks = () => service.store.tasks(channelId);
    const parent: ChannelTask = { ...next, id: randomUUID(), state: "completed" };
    const root: ChannelTask = { ...parent, rootTaskId: parent.id };
    const child: ChannelTask = {
      ...root,
      id: randomUUID(),
      parentTaskId: root.id,
      instruction: "Delegated: start the game",
    };
    service.store.update(service.store.get(channelId), { tasks: [root, child] });
    const known = new Set(channelTasks().map((task) => task.id));
    const childOffer = ask(child.id);
    connect();
    const fromChild = await untilDefined(
      () => channelTasks().find((task) => !known.has(task.id)),
      "the waiting subtask resumes in the channel",
    );
    await untilDefined(() => (live.channelWaitCount() === 0 ? true : undefined), "the subtask wait ends");
    check(
      "an offline subtask resumes as a new top-level task",
      childOffer.status === "waiting" &&
        fromChild.parentTaskId === null &&
        fromChild.rootTaskId === fromChild.id &&
        fromChild.instruction.includes(child.instruction),
      { childOffer: childOffer.status, fromChild },
    );

    hub.sessionEnded(SESSION);
    ask("task-missing");
    connect();
    await untilDefined(() => (live.channelWaitCount() === 0 ? true : undefined), "the lost wait ends");
    check("a wait that cannot continue ends with a note", notes.includes(CHANNEL_COMPUTER_GONE_NOTE), { notes });

    policy.setPolicy(MEMBER.id, COMPUTER_ID, false, []);
    policy.setPolicy(MEMBER.id, "machine-replaced", false, [AGENT.id]);
    hub.sessionEnded(SESSION);
    const early = ask("task-7");
    connect();
    const card = ask("task-7");
    hub.sessionEnded(SESSION);
    const clicked = card.status === "ask" ? card.workHere() : card.status;
    connect();
    await untilDefined(
      () => (policy.canContinueWithAgent(MEMBER.id, COMPUTER_ID, AGENT.id) ? true : undefined),
      "the click is kept for the new computer",
    );
    check(
      "a click made just after the new computer disconnects still allows it",
      early.status === "waiting" && card.status === "ask" && clicked === "waiting",
      { early: early.status, card: card.status, clicked },
    );
    policy.setPolicy(MEMBER.id, "machine-replaced", false, []);

    let sequence = 1_000;
    const running = async (author: ChannelMessage["author"], delegated: boolean) => {
      const messageId = randomUUID();
      const rootId = randomUUID();
      const turnId = randomUUID();
      const top: ChannelTask = { ...parent, id: rootId, rootTaskId: rootId, requestMessageId: messageId };
      top.sourceMessageIds = [messageId];
      const work: ChannelTask = delegated
        ? { ...top, id: randomUUID(), parentTaskId: rootId, instruction: "Delegated: start the game" }
        : { ...top };
      work.state = "running";
      sequence += 1;
      service.store.update(service.store.get(channelId), {
        messages: [
          {
            id: messageId,
            channelId,
            sequence,
            author,
            taskId: rootId,
            superseded: false,
            message: {
              id: messageId,
              author: "user",
              text: "Start the game on my laptop",
              createdAt: new Date().toISOString(),
              status: "completed",
            },
          },
        ],
        tasks: delegated ? [top, work] : [work],
        assignments: [
          {
            id: randomUUID(),
            channelId,
            taskId: work.id,
            agentId: AGENT.id,
            taskRevision: work.revision,
            requestMessageId: messageId,
            resources: [],
            deliveryId: randomUUID(),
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
      const found = await runCauseEffect(service.computerHandoffRequest(channelId, AGENT.id, turnId));
      const [assignment] = service.store
        .assignmentsInStates(channelId, ["running"])
        .filter((item) => item.turnId === turnId);
      if (assignment)
        service.store.update(service.store.get(channelId), {
          assignments: [{ ...assignment, state: "completed" }],
        });
      return found;
    };

    const own = await running({ kind: "member", ...MEMBER }, true);
    check("a delegated task from the person's own request is theirs", own?.memberId === MEMBER.id, { own });
    for (const delegated of [false, true]) {
      const byAgent = await running({ kind: "agent", id: "agent-lead", name: "Lead" }, delegated);
      const byTeammate = await running({ kind: "member", id: "agent:agent-lead", name: "Lead" }, delegated);
      const byRoutine = await running({ kind: "member", id: "routine:r1", name: "Nightly" }, delegated);
      const byOther = await running({ kind: "member", ...OTHER }, delegated);
      const reached = await Effect.runPromise(
        runUserComputerTool(hub, [OTHER.id], AGENT, { action: "run", command: "echo hi" }, "allowed-channel"),
      );
      check(
        `${delegated ? "a delegated" : "a direct"} task from an agent, a routine or another person never reaches the computer`,
        byAgent === null &&
          byTeammate === null &&
          byRoutine === null &&
          byOther?.memberId === OTHER.id &&
          !reached.success,
        { byAgent, byTeammate, byRoutine, byOther, reached },
      );
    }
  } finally {
    handoff.dispose();
    if (restarted) await Effect.runPromise(restarted.flush());
    restarted?.dispose();
    hub.dispose();
    await Effect.runPromise(service.stop());
    database.close();
    await rm(root, { recursive: true, force: true });
  }
}
