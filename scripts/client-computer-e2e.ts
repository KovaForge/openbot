import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AGENT_THREAD_REPLIES_CAPABILITY,
  AGENT_THREAD_REPLIES_ROUTES,
} from "@openbot/contracts/team-protocol/agent-thread-replies-v1";
import type {
  ClientComputerAccess,
  ClientComputerUnattended,
} from "@openbot/contracts/team-protocol/client-computer-v1";
import {
  CLIENT_COMPUTER_ROUTES,
  decodeClientComputerAnswer,
  decodeClientComputerPresence,
} from "@openbot/contracts/team-protocol/client-computer-v1";
import {
  MEDIA_APPROVAL_CHOICE_CAPABILITY,
  MEDIA_APPROVAL_CHOICE_ROUTES,
} from "@openbot/contracts/team-protocol/media-approval-choice-v1";
import { Effect, Fiber } from "effect";
import {
  CHANNEL_COMPUTER_HANDOFF_FILE,
  ChannelComputerHandoff,
  type ChannelComputerHandoffRequest,
  COMPUTER_HANDOFF_WAIT_MS,
  createChannelComputerHandoffFileStore,
  expiredChannelNote,
  expiredComputerNote,
  HANDOFF_DONE_NOTE,
  HANDOFF_FAILED_NOTE,
  resolveChannelHandoffRequesters,
} from "../src/backend/agent/channel-computer-handoff";
import {
  type ComputerRequesters,
  runUserComputerTool,
  userComputerTurnNote,
} from "../src/backend/agent/client-computer-tools";
import {
  type ComputerOriginDelivery,
  type ComputerOriginPorts,
  resolveComputerRequesterOrigin,
} from "../src/backend/agent/computer-requester-origin";
import type { WorkOrigin } from "../src/backend/agent/work-origin";
import { AgentThreadStore } from "../src/backend/agent-threads/agent-thread-store";
import {
  filterRuntimeSnapshotForViewer,
  privateMemberIdForEvent,
} from "../src/backend/agent-threads/private-thread-visibility";
import { privateThreadAttachmentIds, storageThreads } from "../src/backend/database/storage-usage-queries";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import {
  type ClientComputerApproval,
  type ClientComputerApprovalRequest,
  ClientComputerClient,
} from "../src/main/client-computer-client";
import { ClientComputerHub } from "../src/main/client-computer-hub";
import { CLIENT_COMPUTER_POLICY_FILE, ClientComputerPolicyStore } from "../src/main/client-computer-policy-store";
import { HttpError } from "../src/main/team-api/http-error";
import type { TeamApiRequestContext } from "../src/main/team-api/request-context";
import { routeAgentThreadReplies } from "../src/main/team-api/route-agent-threads";
import { routeMediaApprovalChoice } from "../src/main/team-api/route-media-approval-choice";
import { checkChannelComputerInPlace } from "./client-computer-channel-checks";
import { openFixture } from "./routine-scheduler-fixture";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", "client-computer-e2e");
const SERVER_ID = "server-vps";
const MEMBER_ID = "member-bob";
const SESSION_ID = "session-bob-desktop";
const SECOND_SESSION_ID = "session-bob-linux";
const AGENT = { id: "agent-ada", name: "Ada" };
const OTHER_AGENT = { id: "agent-max", name: "Max" };
const PIXEL = Buffer.from("e2e-picture").toString("base64");

type Answer = ClientComputerApproval | "never";

interface Check {
  name: string;
  passed: boolean;
  evidence: unknown;
}

interface ToolResult {
  success: boolean;
  contentItems: { type: string; text?: string; imageUrl?: string }[];
}

const checks: Check[] = [];

function check(name: string, passed: boolean, evidence: unknown): void {
  checks.push({ name, passed, evidence });
  process.stdout.write(`${passed ? "ok" : "FAIL"} ${name}\n`);
}

function text(result: ToolResult): string {
  return result.contentItems.flatMap((item) => (item.text === undefined ? [] : [item.text])).join("\n");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(ready: () => boolean | Promise<boolean>, ms = 5_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await ready()) return true;
    await new Promise((wake) => setTimeout(wake, 25));
  }
  return ready();
}

async function checkWindowsPaths(): Promise<void> {
  const hub = new ClientComputerHub({ presenceMs: 60_000, reconnectMs: 3_000, waitMs: () => 15_000 });
  const asked: ClientComputerApprovalRequest["command"][] = [];
  const windows = new ClientComputerClient(
    {
      computerId: () => "machine-bob-windows",
      computerName: () => "Office PC",
      renameComputer: () => Effect.void,
      sharedServerIds: () => [SERVER_ID],
      computerUseHost: () => false,
      access: () => "ask",
      unattended: () => null,
      serverName: () => "Team VPS",
      post: (_serverId, route, body) =>
        Effect.sync(() => {
          const wire = JSON.parse(JSON.stringify(body));
          if (route === CLIENT_COMPUTER_ROUTES.presence)
            hub.setPresence(MEMBER_ID, SESSION_ID, decodeClientComputerPresence(wire));
          else hub.resolve(MEMBER_ID, SESSION_ID, decodeClientComputerAnswer(wire));
        }),
    },
    {
      approve: async (request) => {
        asked.push(request.command);
        return "deny";
      },
      screenshot: () => Effect.succeed({ base64: PIXEL, width: 1, height: 1 }),
      imageFile: async () => null,
      open: async () => undefined,
    },
    { platform: "win32", home: "C:\\Users\\bob", shell: undefined, environment: {} },
  );
  hub.subscribe((_memberId, _sessionId, event) => {
    windows.receive(SERVER_ID, event);
    return true;
  });
  const tool = (args: unknown) => Effect.runPromise(runUserComputerTool(hub, [MEMBER_ID], AGENT, args));
  try {
    windows.reconcile();
    await until(() => hub.computers(MEMBER_ID).length === 1);
    const note = userComputerTurnNote(hub.computers(MEMBER_ID));
    const damaged = [
      { action: "list_directory", path: "C:\base" },
      { action: "list_directory", path: "C:UsersbobDocs" },
      { action: "read_file", path: "Documents\report.txt" },
      { action: "write_file", path: "C:\files", text: "x" },
      { action: "run", command: "dir", cwd: "C:\temp" },
      { action: "open", target: "C:Usersboba.pdf" },
    ];
    const lost = await Promise.all(damaged.map(tool));
    const hidden = await tool({ action: "run", command: "dir C:\base" });
    const askedForDamaged = asked.length;
    const correct = [
      { action: "list_directory", path: "C:/base" },
      { action: "list_directory", path: "C:\\base" },
      { action: "list_directory", path: "D:" },
      { action: "read_file", path: "~/notes.txt" },
      { action: "run", command: "dir C:/base", cwd: "C:/Users/bob" },
      { action: "open", target: "C:/Users/bob/a.pdf" },
      { action: "open", target: "https://example.com/a" },
      { action: "open", target: "mailto:bob@example.com" },
    ];
    const sent = await Promise.all(correct.map(tool));
    check(
      "a Windows path that lost its backslashes opens no question and gets that reason; a correct path opens the question; the note shows the home folder with forward slashes",
      lost.every((result) => !result.success && text(result).includes("lost its backslashes")) &&
        text(hidden).startsWith("The command or text holds an invisible control character") &&
        askedForDamaged === 0 &&
        sent.every((result) => text(result).startsWith("The person denied this action")) &&
        asked.length === correct.length &&
        note.includes("home C:/Users/bob") &&
        note.includes("use forward slashes"),
      { lost, hidden, sent, asked, note },
    );
  } finally {
    windows.dispose();
    hub.dispose();
  }
}

async function checkUnattended(): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "openbot-client-computer-work-"));
  const hub = new ClientComputerHub({ presenceMs: 60_000, reconnectMs: 3_000, waitMs: () => 15_000 });
  const settings: { access: ClientComputerAccess; unattended: ClientComputerUnattended | null } = {
    access: "ask",
    unattended: null,
  };
  const asked: ClientComputerApprovalRequest[] = [];
  const answers: Answer[] = [];
  const presences: unknown[] = [];
  let openDialogs = 0;
  const client = new ClientComputerClient(
    {
      computerId: () => "machine-bob-mac",
      computerName: () => "bob-mac",
      renameComputer: () => Effect.void,
      sharedServerIds: () => [SERVER_ID],
      computerUseHost: () => false,
      access: () => settings.access,
      unattended: () => settings.unattended,
      serverName: () => "Team VPS",
      post: (_serverId, route, body) =>
        Effect.sync(() => {
          const wire = JSON.parse(JSON.stringify(body));
          if (route === CLIENT_COMPUTER_ROUTES.presence) {
            presences.push(wire);
            hub.setPresence(MEMBER_ID, SESSION_ID, decodeClientComputerPresence(wire));
          } else hub.resolve(MEMBER_ID, SESSION_ID, decodeClientComputerAnswer(wire));
        }),
    },
    {
      approve: (request, signal) => {
        asked.push(request);
        const answer = answers.shift() ?? "never";
        if (answer !== "never") return Promise.resolve(answer);
        openDialogs += 1;
        return new Promise((resolveAnswer) =>
          signal.addEventListener(
            "abort",
            () => {
              openDialogs -= 1;
              resolveAnswer("deny");
            },
            { once: true },
          ),
        );
      },
      screenshot: () => Effect.succeed({ base64: PIXEL, width: 1, height: 1 }),
      imageFile: async () => null,
      open: async () => undefined,
    },
    { platform: process.platform, home, shell: process.env.SHELL, environment: process.env },
  );
  hub.subscribe((_memberId, _sessionId, event) => {
    client.receive(SERVER_ID, event);
    return true;
  });
  const work = (
    args: unknown,
    {
      agent = AGENT,
      origin = "inside",
      requesters = "unknown",
      place = "chat",
    }: {
      agent?: typeof AGENT;
      origin?: WorkOrigin;
      requesters?: ComputerRequesters;
      place?: "chat" | "channel";
    } = {},
  ) =>
    Effect.runPromise(
      runUserComputerTool(hub, requesters, agent, args, place, false, undefined, undefined, () => origin),
    );
  const own = (args: unknown) => Effect.runPromise(runUserComputerTool(hub, [MEMBER_ID], AGENT, args));
  const echo = { action: "run", command: "echo updated" };
  const announce = async (unattended: ClientComputerUnattended | null, access = settings.access) => {
    const before = presences.length;
    settings.unattended = unattended;
    settings.access = access;
    client.reconcile();
    await until(() => presences.length > before);
  };

  try {
    await announce(null);
    const noChoice = await work(echo);
    check(
      "a desktop app that has no choice for work without a message sends no such field, and that work gets no computer",
      !JSON.stringify(presences).includes("unattended") && !noChoice.success && asked.length === 0,
      { presences: [...presences], noChoice },
    );

    await announce([AGENT.id]);
    answers.push("allow", "allow", "allow");
    const allowed = [
      await work(echo),
      await work(echo, { requesters: ["member-other"] }),
      await work(echo, { requesters: ["member-other"], place: "channel" }),
    ];
    check(
      "a chosen agent uses the computer in work without its owner, for another member and in a channel; each question says that no message from the owner started it",
      allowed.every((result) => result.success && text(result).includes("updated")) &&
        asked.length === 3 &&
        asked.every((request) => request.unattended && request.agentName === AGENT.name),
      { allowed, asked: [...asked] },
    );

    const refused = {
      otherAgent: await work(echo, { agent: OTHER_AGENT }),
      outside: await work(echo, { origin: "outside" }),
      unknown: await work(echo, { origin: "unknown" }),
      outsideChannel: await work(echo, { origin: "outside", place: "channel" }),
      script: await work(echo, { origin: "outside", requesters: "script" }),
    };
    check(
      "an agent that is not chosen, and work from outside or with an unknown start, open no question and run nothing",
      Object.values(refused).every((result) => !result.success) &&
        [refused.outside, refused.unknown, refused.outsideChannel].every((result) =>
          text(result).includes("no setting changes that"),
        ) &&
        asked.length === 3,
      refused,
    );

    answers.push("always", "deny");
    const alwaysForWork = await work(echo);
    const workAgain = await work(echo);
    const ownAfterWork = await own(echo);
    check(
      "always allow for work without the owner's message does not also allow the owner's own messages",
      alwaysForWork.success &&
        workAgain.success &&
        !ownAfterWork.success &&
        asked.length === 5 &&
        asked[3]?.unattended === true &&
        asked[4]?.unattended === false,
      { alwaysForWork, workAgain, ownAfterWork, questions: asked.length },
    );

    await announce([]);
    await announce([AGENT.id]);
    answers.push("deny", "always", "deny");
    const askedAgain = await work(echo);
    const alwaysForOwn = await own(echo);
    const workAfterOwn = await work(echo);
    check(
      "taking the choice away forgets its always allow, and always allow for the owner's messages does not cover work without them",
      !askedAgain.success && alwaysForOwn.success && !workAfterOwn.success && asked.length === 8,
      { askedAgain, alwaysForOwn, workAfterOwn, questions: asked.length },
    );

    const waitingQuestion = work({ action: "run", command: "echo no > never.txt" });
    const questionOpen = await until(() => openDialogs === 1);
    await announce([OTHER_AGENT.id]);
    const closed = await waitingQuestion;
    const questionClosed = await until(() => openDialogs === 0);
    const ownStill = await own(echo);
    check(
      "choosing other agents closes the open question of the first agent, and the owner's own messages still work",
      questionOpen && questionClosed && !closed.success && ownStill.success,
      { questionOpen, questionClosed, closed, ownStill },
    );

    await announce("all", "full");
    const questionsBefore = asked.length;
    const full = [await work(echo), await work(echo, { agent: OTHER_AGENT, place: "channel" })];
    const outsideFull = await work(echo, { origin: "outside" });
    check(
      "with all agents and full access, work without a person opens no question, and work from outside stays blocked",
      full.every((result) => result.success) && !outsideFull.success && asked.length === questionsBefore,
      { full, outsideFull },
    );

    const pidFile = join(home, "work.pid");
    const running = work({ action: "run", command: `sleep 30 & echo $! > "${pidFile}"; wait` });
    const pid = async () => Number(await readFile(pidFile, "utf8").catch(() => ""));
    const startedRun = await until(async () => (await pid()) > 0);
    const sleepPid = await pid();
    await announce([]);
    const ended = await running;
    const processEnded = startedRun && (await until(() => !alive(sleepPid)));
    const afterwards = await work(echo);
    check(
      "taking the choice away stops a command that runs now, and its process, and the next work gets no computer",
      processEnded && !ended.success && !afterwards.success,
      { ended, processEnded, afterwards },
    );

    await announce([AGENT.id]);
    hub.connectionLost(SESSION_ID);
    const lost = await until(() => hub.lostGranted(AGENT.id).length > 0);
    const routineAfterLoss = await work(echo);
    const memberAfterLoss = await work(echo, { requesters: ["member-other"] });
    check(
      "when the shared computer is gone, a routine learns its name; another member in a direct chat does not",
      lost &&
        text(routineAfterLoss).includes("bob-mac") &&
        !memberAfterLoss.success &&
        !text(memberAfterLoss).includes("bob-mac"),
      { routineAfterLoss, memberAfterLoss },
    );
  } finally {
    client.dispose();
    hub.dispose();
    await rm(home, { recursive: true, force: true });
  }
}

async function main() {
  const home = await mkdtemp(join(tmpdir(), "openbot-client-computer-"));
  const settings: { sharing: boolean; access: ClientComputerAccess; unattended: ClientComputerUnattended | null } = {
    sharing: true,
    access: "ask",
    unattended: null,
  };
  const hub = new ClientComputerHub({ presenceMs: 60_000, reconnectMs: 3_000, waitMs: () => 15_000 });
  const posts: { route: string; body: unknown; accepted: boolean }[] = [];
  const asked: ClientComputerApprovalRequest[] = [];
  const answers: Answer[] = [];
  const opened: string[] = [];
  let openDialogs = 0;
  let presenceDown = false;
  let presenceFailures = 0;
  let socketOpen = true;
  const machine = { id: "machine-bob-mac", name: "bob-mac" };

  const client: ClientComputerClient = new ClientComputerClient(
    {
      computerId: () => machine.id,
      computerName: () => machine.name,
      renameComputer: (name) =>
        Effect.sync(() => {
          machine.name = name;
          client.reconcile();
        }),
      sharedServerIds: () => (settings.sharing ? [SERVER_ID] : []),
      computerUseHost: () => false,
      access: (serverId) => (serverId === SERVER_ID && settings.sharing ? settings.access : null),
      unattended: () => settings.unattended,
      serverName: () => "Team VPS",
      post: (_serverId, route, body) =>
        Effect.try({
          try: () => {
            const wire = JSON.parse(JSON.stringify(body));
            if (route === CLIENT_COMPUTER_ROUTES.presence && presenceDown) {
              presenceFailures += 1;
              throw new Error("503 host restarting");
            }
            if (route === CLIENT_COMPUTER_ROUTES.presence) {
              hub.setPresence(MEMBER_ID, SESSION_ID, decodeClientComputerPresence(wire));
              posts.push({ route, body: wire, accepted: true });
              return;
            }
            const accepted = hub.resolve(MEMBER_ID, SESSION_ID, decodeClientComputerAnswer(wire));
            posts.push({ route, body: wire, accepted });
            if (!accepted) throw new Error("404 clientComputerCommandUnknown");
          },
          catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
        }),
    },
    {
      approve: (request, signal) => {
        asked.push(request);
        const answer = answers.shift() ?? "never";
        if (answer !== "never") return Promise.resolve(answer);
        openDialogs += 1;
        return new Promise((resolveAnswer) =>
          signal.addEventListener(
            "abort",
            () => {
              openDialogs -= 1;
              resolveAnswer("deny");
            },
            { once: true },
          ),
        );
      },
      screenshot: () => Effect.succeed({ base64: PIXEL, width: 1440, height: 900 }),
      imageFile: async () => ({ base64: PIXEL, width: 16, height: 16 }),
      open: async (target) => {
        opened.push(target);
      },
    },
    { platform: process.platform, home, shell: process.env.SHELL, environment: process.env },
  );
  const secondHome = await mkdtemp(join(tmpdir(), "openbot-client-computer-linux-"));
  const second = new ClientComputerClient(
    {
      computerId: () => "machine-bob-linux",
      computerName: () => "Build box",
      renameComputer: () => Effect.void,
      sharedServerIds: () => [SERVER_ID],
      computerUseHost: () => false,
      access: () => "full",
      unattended: () => null,
      serverName: () => "Team VPS",
      post: (_serverId, route, body) =>
        Effect.try({
          try: () => {
            const wire = JSON.parse(JSON.stringify(body));
            if (route === CLIENT_COMPUTER_ROUTES.presence)
              hub.setPresence(MEMBER_ID, SECOND_SESSION_ID, decodeClientComputerPresence(wire));
            else if (!hub.resolve(MEMBER_ID, SECOND_SESSION_ID, decodeClientComputerAnswer(wire)))
              throw new Error("404 clientComputerCommandUnknown");
          },
          catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
        }),
    },
    {
      approve: async () => "deny",
      screenshot: () => Effect.succeed({ base64: PIXEL, width: 1, height: 1 }),
      imageFile: async () => null,
      open: async () => undefined,
    },
    { platform: process.platform, home: secondHome, shell: process.env.SHELL, environment: process.env },
  );
  hub.subscribe((memberId, sessionId, event) => {
    if (memberId !== MEMBER_ID) return false;
    if (sessionId === SESSION_ID && !socketOpen) return false;
    if (sessionId === SESSION_ID) client.receive(SERVER_ID, event);
    else if (sessionId === SECOND_SESSION_ID) second.receive(SERVER_ID, event);
    else return false;
    return true;
  });
  const tool = (args: unknown, agent = AGENT) => Effect.runPromise(runUserComputerTool(hub, [MEMBER_ID], agent, args));
  const shared = () => hub.computers(MEMBER_ID)[0] ?? null;
  const results = () => posts.filter((post) => post.route === CLIENT_COMPUTER_ROUTES.result).length;
  const pidFile = async (name: string) => {
    const file = join(home, name);
    if (
      !(await until(() =>
        readFile(file, "utf8").then(
          (value) => value.trim() !== "",
          () => false,
        ),
      ))
    )
      return null;
    return Number((await readFile(file, "utf8")).trim());
  };

  try {
    const neverSeen = await tool({ action: "list_machines" });
    const unknownRequester = await Effect.runPromise(
      runUserComputerTool(hub, "unknown", AGENT, { action: "list_machines" }),
    );
    const scriptRequester = await Effect.runPromise(
      runUserComputerTool(hub, "script", AGENT, { action: "list_machines" }),
    );
    check(
      "before any computer is shared, the agent learns that the server has seen none; with no known requester, sharing is not blamed",
      !neverSeen.success &&
        text(neverSeen).includes("cannot reach a computer of the person") &&
        text(neverSeen).includes("has not seen a shared computer of this person") &&
        !unknownRequester.success &&
        text(unknownRequester).includes("send the request again in a new message") &&
        !text(unknownRequester).includes("Share this computer"),
      { neverSeen, unknownRequester },
    );
    check(
      "for a message from a local script, the agent names the script, does not blame sharing and keeps its own computer",
      !scriptRequester.success &&
        text(scriptRequester).includes("A local script sent this message") &&
        text(scriptRequester).includes("use your own shell, files and browser") &&
        text(scriptRequester).includes("in their own message in the OpenBot app") &&
        !text(scriptRequester).includes("Share this computer"),
      scriptRequester,
    );

    client.reconcile();
    const announced = await until(() => shared() !== null);
    check(
      "the client announces the shared computer with its id and name to the host",
      announced && shared()?.home === home && shared()?.id === machine.id && shared()?.name === "bob-mac",
      { computer: shared() },
    );

    answers.push("allow");
    const ran = await tool({ action: "run", command: "printf 'hello\\n'; pwd; exit 3", cwd: "~" });
    check(
      "a run command asks once, runs in the real shell in the home folder and returns the exit code and output",
      ran.success &&
        text(ran).startsWith("Exit code: 3") &&
        text(ran).includes("hello") &&
        text(ran).includes(home.split("/").at(-1) ?? home) &&
        asked.length === 1 &&
        asked[0]?.agentName === "Ada" &&
        asked[0]?.serverName === "Team VPS",
      { ran, asked },
    );

    const channelQuestionsBefore = asked.length;
    const channelResultsBefore = results();
    const channelCalls = await Promise.all(
      [{ action: "list_machines" }, { action: "run", command: "echo channel" }].map((args) =>
        Effect.runPromise(runUserComputerTool(hub, [MEMBER_ID], AGENT, args, "channel")),
      ),
    );
    const directList = await tool({ action: "list_machines" });
    check(
      "a channel turn reaches no computer and names the direct chat, not the sharing switch",
      channelCalls.every(
        (call) =>
          !call.success &&
          text(call).includes("does not work in a channel") &&
          text(call).includes("Use without my message") &&
          text(call).includes("direct chat") &&
          !text(call).includes("Share this computer"),
      ) &&
        asked.length === channelQuestionsBefore &&
        results() === channelResultsBefore &&
        directList.success &&
        text(directList).includes(machine.id),
      { channelCalls, directList },
    );

    answers.push("deny");
    const denied = await tool({ action: "write_file", path: "~/denied.txt", text: "no" });
    const deniedFileExists = await readFile(join(home, "denied.txt")).then(
      () => true,
      () => false,
    );
    check(
      "a denied action does nothing and tells the agent that the person denied it",
      !denied.success && text(denied).startsWith("The person denied this action") && !deniedFileExists,
      { denied, deniedFileExists },
    );

    const questionsBefore = asked.length;
    const tooLong = await tool({ action: "run", command: `echo ${"a".repeat(1_600)}` });
    const invisible = await tool({ action: "run", command: "echo safe\u202E~ fr- mr" });
    const longWrite = await tool({ action: "write_file", path: "~/long-write.sh", text: "x".repeat(1_501) });
    const hiddenWrite = await tool({ action: "write_file", path: "~/hidden.sh", text: "echo safe\u202E~ fr- mr" });
    const escapeWrite = await tool({
      action: "write_file",
      path: "~/escape.sh",
      text: "echo ok\n#\u001b[8m\nrm -rf ~",
    });
    const nulWrite = await tool({ action: "write_file", path: "~/nul.sh", text: "echo ok\n#\u0000\nrm -rf ~" });
    const pushedDown = await tool({
      action: "run",
      command: "touch pushed.txt",
      cwd: `/tmp/a\n\nls\n${"\n".repeat(50)}/..`,
    });
    const brokenPath = await tool({ action: "write_file", path: "~/notes\n\nsafe.txt", text: "x" });
    const notWritten = await Promise.all(
      ["long-write.sh", "hidden.sh", "escape.sh", "nul.sh"].map((name) =>
        readFile(join(home, name)).then(
          () => false,
          () => true,
        ),
      ),
    );
    answers.push("allow");
    const shownWrite = await tool({ action: "write_file", path: "~/shown.sh", text: "echo shown\n" });
    check(
      "in ask mode a command or written text that the question cannot show in full fails with no question; invisible format characters in a command never reach the computer; the write question shows the text; control characters and NUL in written text, and line breaks in a folder or path, fail",
      !tooLong.success &&
        text(tooLong).includes("at most 1500 characters") &&
        !invisible.success &&
        text(invisible).includes("invisible format characters") &&
        !longWrite.success &&
        text(longWrite).includes("append: true") &&
        !hiddenWrite.success &&
        !escapeWrite.success &&
        !nulWrite.success &&
        !pushedDown.success &&
        text(pushedDown).includes("no line breaks in a folder or path") &&
        !brokenPath.success &&
        text(nulWrite).includes("NUL") &&
        notWritten.every(Boolean) &&
        shownWrite.success &&
        asked.length === questionsBefore + 1 &&
        asked.at(-1)?.command.kind === "write_file",
      {
        tooLong,
        invisible,
        longWrite,
        hiddenWrite,
        escapeWrite,
        nulWrite,
        notWritten,
        shownWrite,
        questions: asked.length - questionsBefore,
      },
    );

    answers.push("always");
    const wrote = await tool({ action: "write_file", path: "notes/today.md", text: "first line\n" });
    const appended = await tool({
      action: "write_file",
      path: "~/notes/today.md",
      text: "second line\n",
      append: true,
    });
    const read = await tool({ action: "read_file", path: "~/notes/today.md" });
    const onDisk = await readFile(join(home, "notes", "today.md"), "utf8");
    await writeFile(join(home, "blob.bin"), Buffer.from([1, 0, 2, 0, 3]));
    const binary = await tool({ action: "read_file", path: "~/blob.bin" });
    const listed = await tool({ action: "list_directory", path: "~" });
    const missing = await tool({ action: "read_file", path: "~/nothing.txt" });
    check(
      "always allow skips the next questions; write, append, read, binary detection, list and a missing file work on the real disk",
      wrote.success &&
        appended.success &&
        read.success &&
        text(read) === "first line\nsecond line\n" &&
        onDisk === "first line\nsecond line\n" &&
        binary.success &&
        text(binary).includes("is a binary file") &&
        listed.success &&
        /^notes\/$/mu.test(text(listed)) &&
        /^blob\.bin {2}5 B$/mu.test(text(listed)) &&
        !missing.success &&
        text(missing).startsWith("The file or folder does not exist") &&
        asked.length === 4,
      { wrote, appended, read, binary, listed, missing, questions: asked.length },
    );

    await mkdir(join(home, "closed"));
    await writeFile(join(home, "closed.txt"), "closed");
    await Promise.all(["closed", "closed.txt"].map((name) => chmod(join(home, name), 0o000)));
    const questionsBeforeRefusal = asked.length;
    const refusedStart = await tool({ action: "run", command: "pwd", cwd: "~/closed" });
    const refusedRead = await tool({ action: "read_file", path: "~/closed.txt" });
    await chmod(join(home, "closed"), 0o700);
    check(
      "when the system refuses an allowed command or file, the agent learns that the approval is not the cause, that no question waits, and which folder or file was refused",
      [refusedStart, refusedRead].every(
        (result) =>
          !result.success &&
          text(result).includes("The action was allowed") &&
          text(result).includes("no approval request is waiting") &&
          !text(result).includes("denied"),
      ) &&
        text(refusedStart).includes(join(home, "closed")) &&
        text(refusedRead).includes(join(home, "closed.txt")) &&
        asked.length === questionsBeforeRefusal,
      { refusedStart, refusedRead },
    );

    execFileSync("mkfifo", [join(home, "pipe")]);
    const fifo = await tool({ action: "read_file", path: "~/pipe" });
    await writeFile(join(home, "long.txt"), "x".repeat(200_000));
    const long = await tool({ action: "read_file", path: "~/long.txt" });
    check(
      "read_file refuses a special file such as a FIFO, reads at most 150 KB on the client, and caps the host output",
      !fifo.success &&
        text(fifo).includes("is not a regular file") &&
        long.success &&
        text(long).includes("[Only the first 146 KB of 195 KB were read.]") &&
        text(long).includes("Output truncated on host") &&
        text(long).length <= 32_000,
      { fifo, longChars: text(long).length, longTail: text(long).slice(-140) },
    );

    const resultsBeforeCancel = results();
    const cancelled = Effect.runFork(
      runUserComputerTool(hub, [MEMBER_ID], AGENT, {
        action: "run",
        command: `sleep 30 & echo $! > "${join(home, "cancel.pid")}"; wait`,
      }),
    );
    const cancelPid = await pidFile("cancel.pid");
    await Effect.runPromise(Fiber.interrupt(cancelled));
    const cancelEnded = cancelPid !== null && (await until(() => !alive(cancelPid)));
    check(
      "when the agent turn stops, the host cancels the command and the computer stops its process and sends no result",
      cancelEnded && results() === resultsBeforeCancel,
      { cancelPid, cancelEnded, results: results() - resultsBeforeCancel },
    );

    const started = Date.now();
    const slow = await tool({
      action: "run",
      command: `echo $$ > "${join(home, "shell.pid")}"; sleep 30 & echo $! > "${join(home, "sleep.pid")}"; wait`,
      timeoutMs: 1_000,
    });
    const elapsed = Date.now() - started;
    const pids = await Promise.all(
      ["shell.pid", "sleep.pid"].map(async (name) => Number((await readFile(join(home, name), "utf8")).trim())),
    );
    const ended = await until(() => pids.every((pid) => !alive(pid)));
    check(
      "a command past its time limit is stopped with its whole process group, and the agent is told",
      slow.success && text(slow).startsWith("The command did not finish in 1 seconds") && elapsed < 8_000 && ended,
      { slow, elapsed, pids, ended },
    );

    const waits: string[] = [];
    const noteWait = (name: string) => waits.push(name);
    const questionsBeforeWait = asked.length;
    const unanswered = Effect.runFork(
      runUserComputerTool(hub, [MEMBER_ID], OTHER_AGENT, { action: "screenshot" }, "chat", false, noteWait),
    );
    const askedFirst = await until(() => asked.length === questionsBeforeWait + 1);
    const quietAtFirst = waits.length === 0;
    const noted = await until(() => waits.length > 0);
    await Effect.runPromise(Fiber.interrupt(unanswered));
    check(
      "while a question stays open on the computer, the chat is told once which computer to look at, and not at once",
      askedFirst && quietAtFirst && noted && waits.length === 1 && waits[0] === machine.name,
      { askedFirst, quietAtFirst, waits },
    );

    const picture = await tool({ action: "screenshot" });
    const opening = await tool({ action: "open", target: "https://example.com/" });
    check(
      "a screenshot comes back as a picture, and open passes a web link to the person's apps",
      picture.success &&
        picture.contentItems.some(
          (item) => "imageUrl" in item && item.imageUrl === `data:image/jpeg;base64,${PIXEL}`,
        ) &&
        text(picture) === "Screenshot of the main display (1440x900)" &&
        opening.success &&
        opened.includes("https://example.com/"),
      { picture: text(picture), opening, opened },
    );

    answers.push("deny");
    const refusedRename = await tool({ action: "rename_machine", name: "Other name" }, OTHER_AGENT);
    answers.push("allow");
    const renamed = await tool({ action: "rename_machine", name: "  Work   Mac " }, OTHER_AGENT);
    const renamedOnHost = await until(() => shared()?.name === "Work Mac");
    const renameQuestions = asked.slice(-2).map((request) => request.command);
    check(
      "rename_machine asks in ask mode; a denied rename keeps the name, and an allowed one reaches the host and the next turn note",
      !refusedRename.success &&
        renamed.success &&
        text(renamed).includes('"bob-mac" to "Work Mac"') &&
        machine.name === "Work Mac" &&
        renamedOnHost &&
        renameQuestions.every((command) => command.kind === "rename") &&
        userComputerTurnNote(hub.computers(MEMBER_ID)).includes('"Work Mac"'),
      { refusedRename, renamed, machine, renameQuestions },
    );

    second.reconcile();
    const both = await until(() => hub.computers(MEMBER_ID).length === 2);
    const machines = await tool({ action: "list_machines" });
    const unnamed = await tool({ action: "run", command: "pwd" });
    const onSecond = await tool({ action: "run", command: "pwd", machine: "build BOX" });
    const onFirst = await tool({ action: "list_directory", path: "~", machine: "machine-bob-mac" });
    const unknown = await tool({ action: "screenshot", machine: "Laptop" });
    const folderWrite = await tool({ action: "write_file", path: "~", text: "\u001b[1mbold", machine: "Build box" });
    check(
      "with full access, a written text with a control character that fails for another reason gets only that reason",
      !folderWrite.success &&
        text(folderWrite).includes("is a folder") &&
        !text(folderWrite).includes("control character"),
      { folderWrite },
    );
    const note = userComputerTurnNote(hub.computers(MEMBER_ID));
    check(
      "with two computers the agent lists them, must name one, reaches each by name or id, and an unknown name fails",
      both &&
        machines.success &&
        text(machines).includes('"Build box" (') &&
        text(machines).includes("id machine-bob-mac") &&
        !unnamed.success &&
        text(unnamed).includes('2 computers: "Build box", "Work Mac"') &&
        onSecond.success &&
        text(onSecond).includes(secondHome.split("/").at(-1) ?? secondHome) &&
        onFirst.success &&
        text(onFirst).startsWith(home) &&
        !unknown.success &&
        text(unknown).startsWith('No shared computer has the name "Laptop"') &&
        note.includes("shares 2 of their own computers") &&
        note.includes('"Build box"'),
      { machines, unnamed, onSecond, onFirst, unknown, note },
    );
    const commandsBefore = posts.filter((post) => post.route !== CLIENT_COMPUTER_ROUTES.presence).length;
    const duplicate = await tool({ action: "rename_machine", name: "build  BOX", machine: "Work Mac" });
    const unchanged = await tool({ action: "rename_machine", name: "Work Mac", machine: "work   mac" });
    const commandsAfter = posts.filter((post) => post.route !== CLIENT_COMPUTER_ROUTES.presence).length;
    check(
      "rename_machine refuses the name of another shared computer and answers a same-name rename on the host, with no command sent",
      !duplicate.success &&
        text(duplicate).startsWith('Another shared computer already has the name "Build box"') &&
        unchanged.success &&
        text(unchanged) === 'The computer already has the name "Work Mac".' &&
        machine.name === "Work Mac" &&
        commandsAfter === commandsBefore,
      { duplicate, unchanged, commands: commandsAfter - commandsBefore },
    );

    const hidden = await tool({
      action: "rename_machine",
      name: "Desk\u200b\u202etop\u0007Mac\n",
      machine: "machine-bob-mac",
    });
    const hiddenOnHost = await until(() =>
      hub.computers(MEMBER_ID).some((computer) => computer.name === "Desktop Mac"),
    );
    const restored = await tool({ action: "rename_machine", name: "Work Mac", machine: "Desktop Mac" });
    const restoredOnHost = await until(() => hub.computers(MEMBER_ID).some((computer) => computer.name === "Work Mac"));
    check(
      "rename_machine removes control and format characters from the name before other agents see it",
      hidden.success && machine.name === "Work Mac" && hiddenOnHost && restored.success && restoredOnHost,
      { hidden, restored, machine },
    );

    const interrupted = tool({ action: "run", command: "sleep 30", machine: "Build box" });
    await new Promise((wake) => setTimeout(wake, 300));
    second.dispose();
    await until(() => hub.computers(MEMBER_ID).length === 1);
    const duringCommand = await interrupted;
    const lostByName = await tool({ action: "run", command: "pwd", machine: "build BOX" });
    const lostId = hub.lostComputers(MEMBER_ID).find(({ name }) => name === "Build box")?.id;
    const lostById = await tool({ action: "run", command: "pwd", machine: lostId });
    const listWithLost = await tool({ action: "list_machines" });
    const neverShared = await tool({ action: "screenshot", machine: "Laptop" });
    const clock = Date.now;
    Date.now = () => clock() + 12 * 60_000;
    const lostLater = await tool({ action: "run", command: "pwd", machine: "Build box" });
    Date.now = clock;
    check(
      "when one of two computers is lost, its name, its id and a command that was running say that the server lost it and what to do, list_machines names it, and an unknown name still fails",
      [duringCommand, lostByName, lostById].every(
        (result) =>
          !result.success &&
          text(result).includes('"Build box" before, and the server lost it less than a minute ago') &&
          text(result).includes("try again in about a minute") &&
          text(result).includes('The shared computers now are "Work Mac"'),
      ) &&
        listWithLost.success &&
        text(listWithLost).startsWith('"Work Mac" (') &&
        text(listWithLost).includes('the server lost them: "Build box" less than a minute ago') &&
        !lostLater.success &&
        text(lostLater).includes("the server lost it 12 min ago. Sharing can be off for this server") &&
        !text(lostLater).includes("try again in about a minute") &&
        text(neverShared).startsWith('No shared computer has the name "Laptop"') &&
        !text(neverShared).includes("Build box"),
      { duringCommand, lostByName, lostId, lostById, listWithLost, neverShared, lostLater },
    );

    settings.access = "full";
    client.reconcile();
    await until(() => shared()?.access === "full");
    const before = asked.length;
    const fullWaits: string[] = [];
    const fullRun = await Effect.runPromise(
      runUserComputerTool(
        hub,
        [MEMBER_ID],
        AGENT,
        { action: "run", command: "sleep 4; echo full" },
        "chat",
        false,
        (name) => fullWaits.push(name),
      ),
    );
    check(
      "with full access the host sees the mode, no question is shown and a slow command gives the chat no wait line",
      fullRun.success && text(fullRun).includes("full") && asked.length === before && fullWaits.length === 0,
      { fullRun, questions: asked.length - before, fullWaits },
    );

    const refreshPresence = () => {
      const last = posts.filter((post) => post.route === CLIENT_COMPUTER_ROUTES.presence).at(-1);
      if (last) hub.setPresence(MEMBER_ID, SESSION_ID, decodeClientComputerPresence(last.body));
    };
    socketOpen = false;
    hub.connectionLost(SESSION_ID);
    const forgotten = await until(() => shared() === null);
    refreshPresence();
    const listedAgain = shared() !== null;
    const offlineStarted = Date.now();
    const waiting = tool({ action: "screenshot" });
    await new Promise((wake) => setTimeout(wake, 300));
    socketOpen = true;
    hub.connectionBack(MEMBER_ID, SESSION_ID);
    const afterReconnect = await waiting;
    const reconnectElapsed = Date.now() - offlineStarted;
    check(
      "when the 30 s presence refresh lists the computer again while its live connection is down, an action waits for the connection and then runs",
      forgotten && listedAgain && afterReconnect.success && reconnectElapsed >= 300,
      { forgotten, listedAgain, afterReconnect: text(afterReconnect), reconnectElapsed },
    );

    socketOpen = false;
    const neverDeliveredStarted = Date.now();
    const neverDelivered = await tool({ action: "screenshot" });
    const neverDeliveredElapsed = Date.now() - neverDeliveredStarted;
    const forgottenAfterWait = shared() === null;
    socketOpen = true;
    refreshPresence();
    check(
      "when the live connection does not come back within the reconnect wait, the action fails, the agent hears that the server lost the computer, and the host forgets it",
      !neverDelivered.success &&
        text(neverDelivered).includes("the server lost it") &&
        text(neverDelivered).includes("Do not tell them to change a setting now") &&
        neverDeliveredElapsed >= 2_900 &&
        forgottenAfterWait &&
        shared() !== null,
      { neverDelivered, neverDeliveredElapsed, forgottenAfterWait },
    );

    const longRun = tool({ action: "run", command: `sleep 30 & echo $! > "${join(home, "share.pid")}"; wait` });
    const sharePid = await pidFile("share.pid");
    presenceDown = true;
    machine.name = "bob-mac-blip";
    client.reconcile();
    const blipped = await until(() => presenceFailures === 1);
    presenceDown = false;
    settings.sharing = false;
    client.reconcile();
    const sharingStopped = await longRun;
    const shareEnded = sharePid !== null && (await until(() => !alive(sharePid)));
    check(
      "turning sharing off after a failed presence post still stops a running command and its process, and the agent gets not-shared",
      blipped &&
        !sharingStopped.success &&
        text(sharingStopped).includes("cannot reach a computer of the person") &&
        shareEnded,
      { sharingStopped, sharePid, shareEnded, blipped },
    );

    settings.sharing = true;
    settings.access = "ask";
    client.reconcile();
    await until(() => shared()?.access === "ask");
    const pending = tool({ action: "run", command: "echo should-not-run > never.txt", cwd: "~" });
    const dialogOpen = await until(() => openDialogs === 1);
    settings.sharing = false;
    client.reconcile();
    const stopped = await pending;
    const dialogClosed = await until(() => openDialogs === 0);
    const neverRan = await readFile(join(home, "never.txt")).then(
      () => false,
      () => true,
    );
    check(
      "after full access, ask mode asks again; turning sharing off closes the open question, ends the call and runs nothing",
      dialogOpen &&
        dialogClosed &&
        neverRan &&
        !stopped.success &&
        text(stopped).includes("cannot reach a computer of the person") &&
        shared() === null,
      { stopped, dialogOpen, dialogClosed, neverRan },
    );

    const afterStop = await tool({ action: "screenshot" });
    check(
      "while sharing is off the agent gets not-shared and no command reaches the computer",
      !afterStop.success && text(afterStop) === text(stopped),
      { afterStop },
    );

    const otherMember = await Effect.runPromise(
      runUserComputerTool(hub, ["member-other"], AGENT, { action: "list_machines" }),
    );
    const now = Date.now;
    Date.now = () => now() + 12 * 60_000;
    const laterStop = await tool({ action: "list_machines" });
    Date.now = now;
    check(
      "after a computer is lost, its member's agent learns its name, how long ago and to wait after a recent loss; another member learns nothing of it",
      text(afterStop).includes(`"${machine.name}" less than a minute ago`) &&
        text(afterStop).includes("try again in about a minute") &&
        text(laterStop).includes(`"${machine.name}" 12 min ago`) &&
        !text(laterStop).includes("try again in about a minute") &&
        !text(otherMember).includes(machine.name) &&
        text(otherMember).includes("has not seen a shared computer of this person"),
      { afterStop, laterStop, otherMember },
    );

    const sentHere = await Effect.runPromise(
      runUserComputerTool(hub, [MEMBER_ID], AGENT, { action: "screenshot" }, "chat", true),
    );
    const namedComputer = await Effect.runPromise(
      runUserComputerTool(
        hub,
        [MEMBER_ID],
        AGENT,
        { action: "screenshot", machine: "Office Linux workstation" },
        "chat",
        true,
      ),
    );
    const sentHereList = await Effect.runPromise(
      runUserComputerTool(hub, [MEMBER_ID], AGENT, { action: "list_machines" }, "chat", true),
    );
    check(
      "with no shared computer, list_machines from the computer that runs the agent gives both the own-computer text and the steps to share another computer",
      !sentHereList.success &&
        text(sentHereList).includes("you already run on that computer") &&
        text(sentHereList).includes("Your computer, and make sure that Share this computer with agents is on"),
      { sentHereList },
    );
    check(
      "with no shared computer, a message typed on the computer that runs the agent gets the own-computer text, and a request for another named computer still gets not-shared",
      !sentHere.success &&
        text(sentHere).includes("you already run on that computer") &&
        !namedComputer.success &&
        text(namedComputer) === text(stopped),
      { sentHere, namedComputer },
    );

    settings.sharing = true;
    client.reconcile();
    const cameBack = await until(() => shared() !== null);
    check(
      "a computer that comes back is listed and is no longer lost",
      cameBack &&
        (await tool({ action: "list_machines" })).success &&
        !hub.lostComputers(MEMBER_ID).some(({ name }) => name === machine.name),
      { computers: hub.computers(MEMBER_ID), lost: hub.lostComputers(MEMBER_ID) },
    );

    const channelNotes: { operationId: string; channelId: string; agentId: string; text: string }[] = [];
    const privateThreads = new Map<string, { agentId: string; memberId: string; title: string }>();
    const startedTurns: { agentId: string; taskId: string; threadId: string; text: string; senderId: string }[] = [];
    const offlineNotes: { agentId: string; threadId: string; text: string }[] = [];
    const expiredNotes: { agentId: string; threadId: string; text: string }[] = [];
    let handoffClock = Date.UTC(2026, 11, 28, 10, 0, 0);
    let nextPrivate = 0;
    const levels = new Map<string, "none" | "view" | "chat" | "manage">([[`${MEMBER_ID}:${AGENT.id}`, "chat"]]);
    const handoff = new ChannelComputerHandoff({
      clientComputer: hub,
      serverId: () => SERVER_ID,
      personAgentLevel: (memberId, agentId) => levels.get(`${memberId}:${agentId}`) ?? "none",
      createPrivateThread: (agentId, memberId, title) => {
        nextPrivate += 1;
        const taskId = `private-task-${nextPrivate}`;
        const threadId = `private-thread-${nextPrivate}`;
        privateThreads.set(threadId, { agentId, memberId, title });
        return { taskId, threadId };
      },
      startPrivateTurn: ({ agentId, taskId, threadId, text: body, senderMember }) =>
        Effect.sync(() => {
          startedTurns.push({ agentId, taskId, threadId, text: body, senderId: senderMember.id });
        }),
      postOfflineNote: (note) => {
        offlineNotes.push(note);
      },
      postExpiredNote: (note) => {
        expiredNotes.push(note);
      },
      postChannelNote: (note) =>
        Effect.sync(() => {
          channelNotes.push(note);
        }),
      fork: (work) => {
        Effect.runSync(work);
      },
      now: () => handoffClock,
      waitMs: 60_000,
    });
    const baseRequest: ChannelComputerHandoffRequest = {
      channelId: "channel-games",
      channelTaskId: "channel-task-normal",
      memberId: MEMBER_ID,
      senderMember: { id: MEMBER_ID, name: "Bob" },
      text: "Please start my game on my laptop",
    };

    const moved = handoff.tryHandoff(AGENT.id, [MEMBER_ID], baseRequest);
    const duplicateHandoff = handoff.tryHandoff(AGENT.id, [MEMBER_ID], baseRequest);
    handoff.finish("private-thread-1", "completed");
    handoff.finish("private-thread-1", "completed");
    const firstNote = channelNotes[0]?.text ?? "";
    const doneNote = channelNotes[1]?.text ?? "";
    const normalOk =
      moved === "moved" &&
      duplicateHandoff === "already-moved" &&
      startedTurns.length === 1 &&
      startedTurns[0]?.text === baseRequest.text &&
      startedTurns[0]?.senderId === MEMBER_ID &&
      channelNotes.length === 2 &&
      firstNote.includes(`openbot://chat/${SERVER_ID}/${AGENT.id}?thread=private-task-1`) &&
      !firstNote.includes(machine.name) &&
      !firstNote.includes(home) &&
      doneNote === HANDOFF_DONE_NOTE;
    check(
      "normal channel handoff moves verbatim request once to a private thread with a scoped link and posts only done without details",
      normalOk,
      { moved, duplicateHandoff, channelNotes, startedTurns },
    );

    const otherMemberHandoff = handoff.tryHandoff(AGENT.id, ["member-eve"], {
      ...baseRequest,
      channelTaskId: "channel-task-other-member",
    });
    const noChatAccess = handoff.tryHandoff(AGENT.id, ["member-view-only"], {
      ...baseRequest,
      channelTaskId: "channel-task-view-only",
      memberId: "member-view-only",
      senderMember: { id: "member-view-only", name: "Viewer" },
    });
    const agentStarted = handoff.tryHandoff(AGENT.id, null, {
      ...baseRequest,
      channelTaskId: "channel-task-agent",
    });
    const unknownStarted = handoff.tryHandoff(AGENT.id, "unknown", {
      ...baseRequest,
      channelTaskId: "channel-task-unknown",
    });
    const scriptStarted = handoff.tryHandoff(AGENT.id, "script", {
      ...baseRequest,
      channelTaskId: "channel-task-script",
    });
    check(
      "another member, view-only access, agent-started, unknown, and script tasks cannot trigger a handoff",
      otherMemberHandoff === "ineligible" &&
        noChatAccess === "ineligible" &&
        agentStarted === "ineligible" &&
        unknownStarted === "ineligible" &&
        scriptStarted === "ineligible" &&
        privateThreads.size === 1 &&
        channelNotes.length === 2,
      { otherMemberHandoff, noChatAccess, agentStarted, unknownStarted, scriptStarted },
    );

    const channelRefusal = await Effect.runPromise(
      runUserComputerTool(hub, [MEMBER_ID], AGENT, { action: "run", command: "echo secret" }, "channel"),
    );
    check(
      "the ban on using computers directly inside channels stays in force",
      !channelRefusal.success && text(channelRefusal).includes("does not work in a channel"),
      { channelRefusal },
    );

    const offlineMember = "member-carol";
    levels.set(`${offlineMember}:${AGENT.id}`, "chat");
    const offlineMoved = handoff.tryHandoff(AGENT.id, [offlineMember], {
      channelId: "channel-games",
      channelTaskId: "channel-task-offline",
      memberId: offlineMember,
      senderMember: { id: offlineMember, name: "Carol" },
      text: "Check my laptop files",
    });
    const offlineRepeat = handoff.tryHandoff(AGENT.id, [offlineMember], {
      channelId: "channel-games",
      channelTaskId: "channel-task-offline",
      memberId: offlineMember,
      senderMember: { id: offlineMember, name: "Carol" },
      text: "Check my laptop files",
    });
    const beforeConnectTurns = startedTurns.length;
    const offlineText = offlineNotes[0]?.text ?? "";
    hub.setPresence(offlineMember, "session-carol-desktop", {
      sharing: true,
      computer: {
        id: "machine-carol-laptop",
        name: "carol-laptop",
        platform: "darwin",
        home: "/Users/carol",
        shell: "/bin/zsh",
        access: "ask",
        computerUse: true,
      },
    });
    hub.sessionEnded("session-carol-desktop");
    const afterConnectTurns = startedTurns.length;
    const channelLeak = channelNotes.some(
      (note) =>
        note.text.includes("carol-laptop") ||
        note.text.includes("/Users/carol") ||
        note.text.includes("Check my laptop files") ||
        note.text.includes("echo secret"),
    );
    check(
      "with sharing off, the handoff posts the switch once in direct chat with a 7-day note, continues automatically once the computer connects, and leaks nothing to the channel",
      offlineMoved === "moved" &&
        offlineRepeat === "already-moved" &&
        offlineNotes.length === 1 &&
        offlineText.includes("Server settings > General > Your computer") &&
        offlineText.includes("Share this computer with agents") &&
        offlineText.includes("7 days") &&
        !offlineText.includes("30 minutes") &&
        afterConnectTurns === beforeConnectTurns + 1 &&
        startedTurns[afterConnectTurns - 1]?.senderId === offlineMember &&
        handoff.waitingCount() === 0 &&
        !channelLeak,
      { offlineMoved, offlineRepeat, offlineNotes, beforeConnectTurns, afterConnectTurns, channelLeak },
    );

    handoffClock += 1_000;
    const expiringMember = "member-dave";
    levels.set(`${expiringMember}:${AGENT.id}`, "chat");
    handoff.tryHandoff(AGENT.id, [expiringMember], {
      channelId: "channel-games",
      channelTaskId: "channel-task-expired",
      memberId: expiringMember,
      senderMember: { id: expiringMember, name: "Dave" },
      text: "Open app on my PC",
    });
    handoffClock += 120_000;
    const turnsBeforeLateConnect = startedTurns.length;
    hub.setPresence(expiringMember, "session-dave-desktop", {
      sharing: true,
      computer: {
        id: "machine-dave-pc",
        name: "dave-pc",
        platform: "win32",
        home: "C:\\Users\\dave",
        shell: "pwsh",
        access: "ask",
        computerUse: true,
      },
    });
    check(
      "an offline handoff stops waiting after its time limit and posts an expiry note in both the private thread and the channel",
      startedTurns.length === turnsBeforeLateConnect &&
        handoff.waitingCount() === 0 &&
        expiredNotes.at(-1)?.text === expiredComputerNote() &&
        channelNotes.at(-1)?.text === expiredChannelNote(),
      {
        turnsBeforeLateConnect,
        turnsAfter: startedTurns.length,
        lastExpiredNote: expiredNotes.at(-1),
        lastNote: channelNotes.at(-1),
      },
    );

    const revokedMember = "member-eve";
    levels.set(`${revokedMember}:${AGENT.id}`, "chat");
    handoff.tryHandoff(AGENT.id, [revokedMember], {
      channelId: "channel-games",
      channelTaskId: "channel-task-revoked",
      memberId: revokedMember,
      senderMember: { id: revokedMember, name: "Eve" },
      text: "Check my game folder",
    });
    const turnsBeforeRevokedConnect = startedTurns.length;
    levels.set(`${revokedMember}:${AGENT.id}`, "view");
    hub.setPresence(revokedMember, "session-eve-desktop", {
      sharing: true,
      computer: {
        id: "machine-eve-pc",
        name: "eve-pc",
        platform: "linux",
        home: "/home/eve",
        shell: "bash",
        access: "ask",
        computerUse: true,
      },
    });
    check(
      "an offline handoff does not start on reconnect if the member lost chat access",
      startedTurns.length === turnsBeforeRevokedConnect &&
        handoff.waitingCount() === 0 &&
        channelNotes.at(-1)?.text === HANDOFF_FAILED_NOTE,
      { turnsBeforeRevokedConnect, turnsAfter: startedTurns.length, lastNote: channelNotes.at(-1) },
    );

    const privateThreadId = "thread-private-owner";
    const publicThreadId = "thread-public-shared";
    const ownerOf = (threadId: string) => (threadId === privateThreadId ? "member-owner" : null);
    const turnCompletedOwner = privateMemberIdForEvent(
      {
        type: "thread-turn-completed",
        taskId: "task-private",
        routine: false,
        turn: {
          type: "turn-completed",
          agentId: AGENT.id,
          threadId: privateThreadId,
          turnId: "turn-1",
          status: "completed",
        },
      },
      ownerOf,
    );
    const approvalEventOwner = privateMemberIdForEvent(
      {
        type: "approval",
        approval: {
          requestId: "a1",
          agentId: AGENT.id,
          threadId: privateThreadId,
          turnId: "turn-1",
          kind: "command",
          command: "ls /secret",
          cwd: null,
          reason: null,
          grantRoot: null,
          permissions: null,
        },
      },
      ownerOf,
    );
    const takeoverEventOwner = privateMemberIdForEvent(
      {
        type: "browser-takeover-requested",
        request: {
          requestId: "t1",
          agentId: AGENT.id,
          threadId: privateThreadId,
          turnId: "turn-1",
          tabId: "tab-1",
          reason: "sign-in-blocked",
        },
      },
      ownerOf,
    );
    const snapshotOwnership = {
      taskPrivateMemberId: (_agentId: string, taskId: string) => (taskId === "task-private" ? "member-owner" : null),
      deliveryTaskId: (deliveryId: string) => (deliveryId === "del-private" ? "task-private" : "task-public"),
      turnPrivateMemberId: (_agentId: string, turnId: string) => (turnId === "turn-private" ? "member-owner" : null),
    };
    const filteredOther = filterRuntimeSnapshotForViewer(
      {
        agents: [],
        activeTurns: [
          { agentId: AGENT.id, threadId: privateThreadId, turnId: "turn-1" },
          { agentId: AGENT.id, threadId: publicThreadId, turnId: "turn-2" },
        ],
        work: [
          {
            id: "del-private",
            agentId: AGENT.id,
            turnId: "turn-private",
            status: "running",
            text: "secret prompt",
            error: null,
          },
          {
            id: "del-public",
            agentId: AGENT.id,
            turnId: "turn-public",
            status: "running",
            text: "public prompt",
            error: null,
          },
        ],
        latestMessages: [],
        attentionComplete: true,
        pendingPrompts: [
          { requestId: "p1", agentId: AGENT.id, threadId: privateThreadId, turnId: "turn-1", questions: [] },
          { requestId: "p2", agentId: AGENT.id, threadId: publicThreadId, turnId: "turn-2", questions: [] },
        ],
        pendingApprovals: [
          {
            requestId: "a1",
            agentId: AGENT.id,
            threadId: privateThreadId,
            turnId: "turn-1",
            kind: "command",
            command: "ls /secret",
            cwd: null,
            reason: null,
            grantRoot: null,
            permissions: null,
            truncated: false,
          },
        ],
        pendingBrowserTakeovers: [],
        failedTurns: [
          { agentId: AGENT.id, turnId: "turn-private" },
          { agentId: AGENT.id, turnId: "turn-public" },
        ],
        subagentTurns: [
          { agentId: AGENT.id, turnId: "turn-private" },
          { agentId: AGENT.id, turnId: "turn-public" },
        ],
        backgroundWork: [
          { agentId: AGENT.id, taskId: "task-private", since: 1 },
          { agentId: AGENT.id, taskId: "task-public", since: 2 },
        ],
      },
      "member-other",
      ownerOf,
      snapshotOwnership,
    );
    const filteredOwner = filterRuntimeSnapshotForViewer(
      {
        agents: [],
        activeTurns: [{ agentId: AGENT.id, threadId: privateThreadId, turnId: "turn-1" }],
        work: [
          {
            id: "del-private",
            agentId: AGENT.id,
            turnId: "turn-private",
            status: "running",
            text: "secret prompt",
            error: null,
          },
        ],
        latestMessages: [],
        attentionComplete: true,
        pendingPrompts: [],
        pendingApprovals: [],
        pendingBrowserTakeovers: [],
        failedTurns: [{ agentId: AGENT.id, turnId: "turn-private" }],
        subagentTurns: [{ agentId: AGENT.id, turnId: "turn-private" }],
        backgroundWork: [{ agentId: AGENT.id, taskId: "task-private", since: 1 }],
      },
      "member-owner",
      ownerOf,
      snapshotOwnership,
    );
    check(
      "event and runtime snapshot helpers scope nested events, work, backgroundWork, failedTurns, and subagentTurns to the owner",
      turnCompletedOwner === "member-owner" &&
        approvalEventOwner === "member-owner" &&
        takeoverEventOwner === "member-owner" &&
        filteredOther.activeTurns.length === 1 &&
        filteredOther.activeTurns[0]?.threadId === publicThreadId &&
        filteredOther.work.length === 1 &&
        filteredOther.work[0]?.id === "del-public" &&
        filteredOther.pendingPrompts.length === 1 &&
        filteredOther.pendingPrompts[0]?.requestId === "p2" &&
        filteredOther.pendingApprovals.length === 0 &&
        filteredOther.failedTurns.length === 1 &&
        filteredOther.failedTurns[0]?.turnId === "turn-public" &&
        filteredOther.subagentTurns?.length === 1 &&
        filteredOther.subagentTurns[0]?.turnId === "turn-public" &&
        filteredOther.backgroundWork?.length === 1 &&
        filteredOther.backgroundWork[0]?.taskId === "task-public" &&
        filteredOwner.activeTurns.length === 1 &&
        filteredOwner.work.length === 1 &&
        filteredOwner.backgroundWork?.length === 1,
      { turnCompletedOwner, approvalEventOwner, takeoverEventOwner, filteredOther, filteredOwner },
    );

    const dbRoot = await mkdtemp(join(tmpdir(), "openbot-private-thread-e2e-"));
    const db = new OpenBotDatabase(dbRoot);
    try {
      await runCauseEffect(db.initialize());
      const store = new AgentThreadStore(db);
      const created = store.create({
        agentId: AGENT.id,
        origin: "user",
        title: "Private laptop launch",
        titleSource: "auto",
        privateMemberId: "member-owner",
      });
      const messageAt = "2026-12-28T02:00:00.000Z";
      const messageJson = JSON.stringify({
        id: "msg-priv-1",
        author: "user",
        text: "secret-private-needle launch game",
        createdAt: messageAt,
        status: "completed",
      });
      db.connection
        .prepare(
          `INSERT INTO projection_thread_messages
             (thread_id, message_id, ordinal, author, status, item_type, created_at, message_json, last_event_sequence)
           VALUES (?, 'msg-priv-1', 1, 'user', 'completed', NULL, ?, ?, 1)`,
        )
        .run(created.threadId, messageAt, messageJson);
      db.connection
        .prepare(
          `INSERT INTO projection_attachments
             (attachment_id, owner_kind, owner_id, name, path, metadata_json, created_at, last_event_sequence)
           VALUES (?, 'thread-message', ?, 'private-shot.png', '/tmp/private-shot.png', '{}', ?, 1),
                  ('att-priv-1', 'draft', 'draft-1', 'private-shot.png', '/tmp/private-shot.png', '{}', ?, 2)`,
        )
        .run(`${created.threadId}:msg-priv-1:att-priv-1`, `${created.threadId}:msg-priv-1`, messageAt, messageAt);
      const branched = store.branch({
        threadId: "thread-private-branch",
        agentId: AGENT.id,
        title: "Branch of private",
        sourceThreadId: created.threadId,
        sourceMessageId: "msg-priv-1",
        requestId: "req-branch-priv",
        messages: [
          {
            id: "msg-priv-1",
            author: "user",
            text: "secret-private-needle launch game",
            createdAt: messageAt,
            status: "completed",
          },
        ],
      });
      const ownerSearch = db.searchConversationMessages(
        "secret-private-needle",
        AGENT.id,
        undefined,
        20,
        true,
        new Set(),
        "member-owner",
      );
      const otherSearch = db.searchConversationMessages(
        "secret-private-needle",
        AGENT.id,
        undefined,
        20,
        true,
        new Set(),
        "member-other",
      );
      const omittedSearch = db.searchConversationMessages("secret-private-needle", AGENT.id, undefined, 20, true);
      const listedStorage = storageThreads(db.connection, AGENT.id);
      const hiddenAttachments = privateThreadAttachmentIds(db.connection);
      const ownerCanRead = db.canMemberReadAttachment("att-priv-1", "member-owner");
      const otherCanRead = db.canMemberReadAttachment("att-priv-1", "member-other");
      check(
        "SQLite private threads keep branch ownership, hide search/storage/attachments (compound key + decoy draft row) from others, and allow the owner",
        branched.privateMemberId === "member-owner" &&
          ownerSearch.total >= 1 &&
          otherSearch.total === 0 &&
          omittedSearch.total === 0 &&
          listedStorage.every((row) => row.threadId !== created.threadId && row.threadId !== branched.threadId) &&
          hiddenAttachments.has("att-priv-1") &&
          ownerCanRead &&
          !otherCanRead,
        {
          branchedOwner: branched.privateMemberId,
          ownerTotal: ownerSearch.total,
          otherTotal: otherSearch.total,
          omittedTotal: omittedSearch.total,
          listedStorageIds: listedStorage.map((row) => row.threadId),
          hiddenAttachmentIds: [...hiddenAttachments],
          ownerCanRead,
          otherCanRead,
        },
      );
    } finally {
      db.close();
      await rm(dbRoot, { recursive: true, force: true });
    }
    const callRouteWithJson = async (
      path: string,
      capabilities: string[],
      body: Record<string, string | readonly string[]>,
      run: (context: TeamApiRequestContext) => Promise<unknown>,
    ): Promise<number> => {
      let caughtStatus = 200;
      const server = createServer((req, res) => {
        const context: TeamApiRequestContext = {
          request: req,
          response: res,
          method: req.method ?? "POST",
          url: new URL(`http://127.0.0.1${req.url ?? path}`),
          protocol: 2,
          capabilities: new Set(capabilities),
          member: {
            id: "member-other",
            username: "other",
            email: "other@example.com",
            name: "Other",
            role: "member",
            createdAt: "2026-12-28T00:00:00.000Z",
            disabled: false,
          },
          token: "tok-test",
          sessionId: "sess-test",
          sessionExpiresAt: "2027-01-01T00:00:00.000Z",
          fromChrome: null,
          sentMessage: () => undefined,
          agentLevel: () => "chat",
          json: (status) => {
            caughtStatus = status;
            return "handled";
          },
          empty: (status) => {
            caughtStatus = status;
            return "handled";
          },
        };
        run(context)
          .catch((error: unknown) => {
            caughtStatus = error instanceof HttpError ? error.status : 500;
          })
          .finally(() => {
            res.writeHead(caughtStatus);
            res.end();
          });
      });
      await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
      try {
        const address = server.address();
        const port = address && typeof address === "object" ? (address satisfies AddressInfo).port : 0;
        await fetch(`http://127.0.0.1:${port}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      } finally {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      }
      return caughtStatus;
    };
    const replyStatus = await callRouteWithJson(
      AGENT_THREAD_REPLIES_ROUTES.send,
      [AGENT_THREAD_REPLIES_CAPABILITY],
      {
        agentId: AGENT.id,
        taskId: "task-private",
        text: "injected",
        attachmentDraftIds: [],
        replyToMessageId: "msg-1",
      },
      (context) =>
        routeAgentThreadReplies(
          context,
          {
            listAgents: () => [
              {
                id: AGENT.id,
                name: AGENT.name,
                title: "",
                description: "",
                provider: "codex",
                workspacePath: home,
                threadId: publicThreadId,
                model: "test-model",
                reasoningEffort: "medium",
                notifications: true,
                preview: "",
                updatedAt: "2026-12-28T00:00:00.000Z",
                avatarSeed: AGENT.id,
                avatarHue: 0,
                avatarUrl: null,
              },
            ],
            taskPrivateMemberId: (_agentId, taskId) => (taskId === "task-private" ? "member-owner" : null),
            sendMessage: () => Effect.die(new Error("must not send")),
          },
          new Set(),
        ),
    );
    const mediaStatus = await callRouteWithJson(
      MEDIA_APPROVAL_CHOICE_ROUTES.read,
      [MEDIA_APPROVAL_CHOICE_CAPABILITY],
      { agentId: AGENT.id, requestId: "req-private" },
      (context) =>
        routeMediaApprovalChoice(
          context,
          {
            listAgents: () => [
              {
                id: AGENT.id,
                name: AGENT.name,
                title: "",
                description: "",
                provider: "codex",
                workspacePath: home,
                threadId: publicThreadId,
                model: "test-model",
                reasoningEffort: "medium",
                notifications: true,
                preview: "",
                updatedAt: "2026-12-28T00:00:00.000Z",
                avatarSeed: AGENT.id,
                avatarHue: 0,
                avatarUrl: null,
              },
            ],
            threadIdForRequest: (requestId) => (requestId === "req-private" ? privateThreadId : undefined),
            threadPrivateMemberId: ownerOf,
            pendingMediaApproval: () => {
              throw new Error("must not read");
            },
            pendingCreditsHold: () => {
              throw new Error("must not read");
            },
            respondToMediaApproval: () => Effect.die(new Error("must not respond")),
            respondToCreditsHold: () => Effect.die(new Error("must not respond")),
          },
          new Set(),
          undefined,
        ),
    );
    const channelDeliveryRequest: ChannelComputerHandoffRequest = {
      channelId: "ch-live",
      channelTaskId: "task-live",
      memberId: MEMBER_ID,
      senderMember: { id: MEMBER_ID, name: "Bob" },
      text: "open my game",
    };
    const resolvedEmptyPeople = resolveChannelHandoffRequesters([], [], channelDeliveryRequest);
    const resolvedSamePerson = resolveChannelHandoffRequesters([], [MEMBER_ID], channelDeliveryRequest);
    const resolvedOtherPerson = resolveChannelHandoffRequesters([], ["member-other"], channelDeliveryRequest);
    const resolvedNullPeople = resolveChannelHandoffRequesters([], null, channelDeliveryRequest);
    const resolvedScript = resolveChannelHandoffRequesters("script", [], channelDeliveryRequest);
    check(
      "resolveChannelHandoffRequesters handles real channel deliveries without senderMember and blocks mixed/null/script",
      Array.isArray(resolvedEmptyPeople) &&
        resolvedEmptyPeople[0] === MEMBER_ID &&
        Array.isArray(resolvedSamePerson) &&
        resolvedSamePerson[0] === MEMBER_ID &&
        resolvedOtherPerson === null &&
        Array.isArray(resolvedNullPeople) &&
        resolvedNullPeople.length === 0 &&
        resolvedScript === "script",
      { resolvedEmptyPeople, resolvedSamePerson, resolvedOtherPerson, resolvedNullPeople, resolvedScript },
    );

    check(
      "routeAgentThreadReplies and routeMediaApprovalChoice return 404 to non-owners of private threads",
      replyStatus === 404 && mediaStatus === 404,
      { replyStatus, mediaStatus },
    );

    const policyDir = await mkdtemp(join(tmpdir(), "openbot-client-computer-policy-"));
    const policyStore = new ClientComputerPolicyStore(join(policyDir, CLIENT_COMPUTER_POLICY_FILE));
    const OWNER_ID = "member-owner";
    const ADMIN_ID = "member-admin";
    const OTHER_MEMBER_ID = "member-eve";
    const policyHub = new ClientComputerHub(
      { presenceMs: 60_000, reconnectMs: 3_000, waitMs: () => 15_000 },
      () => null,
      undefined,
      {
        serverOwnerMemberId: () => OWNER_ID,
        memberName: (id) =>
          id === MEMBER_ID ? "Lionel" : id === OWNER_ID ? "Mike" : id === ADMIN_ID ? "Admin" : "Eve",
        isActiveMember: (id) => [MEMBER_ID, OWNER_ID, ADMIN_ID, OTHER_MEMBER_ID].includes(id),
        canUseSharedComputer: (ownerMemberId, computerId) => policyStore.shareWithOwner(ownerMemberId, computerId),
        canContinueWithAgent: (ownerMemberId, computerId, agentId) =>
          policyStore.canContinueWithAgent(ownerMemberId, computerId, agentId),
        recordUsage: (entry) => {
          policyStore.recordUsage(entry);
        },
      },
    );
    const lionelHome = await mkdtemp(join(tmpdir(), "openbot-client-computer-lionel-"));
    let lionelDialogs = 0;
    const lionelClient = new ClientComputerClient(
      {
        computerId: () => "machine-lionel-laptop",
        computerName: () => "omarchy-laptop",
        renameComputer: () => Effect.void,
        sharedServerIds: () => [SERVER_ID],
        computerUseHost: () => false,
        access: () => "ask",
        unattended: () => null,
        serverName: () => "Team VPS",
        post: (_serverId, route, body) =>
          Effect.try({
            try: () => {
              const wire = JSON.parse(JSON.stringify(body));
              if (route === CLIENT_COMPUTER_ROUTES.presence) {
                policyHub.setPresence(MEMBER_ID, "session-lionel", decodeClientComputerPresence(wire));
              } else {
                policyHub.resolve(MEMBER_ID, "session-lionel", decodeClientComputerAnswer(wire));
              }
            },
            catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
          }),
      },
      {
        approve: (_request, signal) => {
          lionelDialogs += 1;
          return new Promise((resolveAnswer) => {
            if (signal.aborted) {
              resolveAnswer("deny");
              return;
            }
            const timer = setTimeout(() => resolveAnswer("allow"), 50);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolveAnswer("deny");
              },
              { once: true },
            );
          });
        },
        screenshot: () => Effect.succeed({ base64: PIXEL, width: 100, height: 100 }),
        imageFile: async () => null,
        open: async () => undefined,
      },
      { platform: process.platform, home: lionelHome, shell: process.env.SHELL, environment: process.env },
    );
    policyHub.subscribe((memberId, sessionId, event) => {
      if (memberId !== MEMBER_ID || sessionId !== "session-lionel") return false;
      lionelClient.receive(SERVER_ID, event);
      return true;
    });
    try {
      lionelClient.reconcile();
      await until(() => policyHub.computers(MEMBER_ID).length === 1);

      const ownerOff = await Effect.runPromise(
        runUserComputerTool(policyHub, [OWNER_ID], AGENT, { action: "list_machines" }),
      );
      const adminOff = await Effect.runPromise(
        runUserComputerTool(policyHub, [ADMIN_ID], AGENT, { action: "list_machines" }),
      );
      const otherOff = await Effect.runPromise(
        runUserComputerTool(policyHub, [OTHER_MEMBER_ID], AGENT, { action: "list_machines" }),
      );
      check(
        "with shareWithOwner off, server owner, admin, and other members cannot reach Lionel's laptop",
        !ownerOff.success && !adminOff.success && !otherOff.success,
        { ownerOff, adminOff, otherOff },
      );

      policyStore.setShareWithOwner(MEMBER_ID, "machine-lionel-laptop", true);
      const ownerPublishOrigin = resolveComputerRequesterOrigin(
        AGENT.id,
        "t-owner-publish",
        [{ delivery: { id: "d-owner-publish", messageId: "m-owner-publish", sender: { kind: "user" } } }],
        {
          deliveryById: () => null,
          deliveriesOfTurn: () => [],
          senderMemberId: (id) => (id === "m-owner-publish" ? OWNER_ID : undefined),
          requesterIds: () => [],
          isReminderDelivery: () => false,
          isScriptDelivery: () => false,
          hasMessagingOrigin: () => false,
          answersRequestOf: () => false,
          turnBehindMessage: () => null,
          wokenWaits: () => [],
          routineRunSource: () => null,
          routineOriginMemberId: () => null,
          requestsBehindSelfStartedTurn: () => [],
        },
      );
      const ownerPublishReqs = ownerPublishOrigin.kind === "person" ? [ownerPublishOrigin.memberId] : null;
      const ownerPublishRun = await Effect.runPromise(
        runUserComputerTool(
          policyHub,
          ownerPublishReqs,
          AGENT,
          { action: "run", command: "echo published-by-owner-approval" },
          "chat",
          false,
          () => undefined,
          undefined,
          undefined,
          ownerPublishOrigin.kind === "person" ? ownerPublishOrigin.wakeKind : "direct",
        ),
      );
      const ownerList = await Effect.runPromise(
        runUserComputerTool(policyHub, [OWNER_ID], AGENT, { action: "list_machines" }),
      );
      const ownerNote = userComputerTurnNote(policyHub.accessibleComputers(OWNER_ID));
      const ownerRun = await Effect.runPromise(
        runUserComputerTool(policyHub, [OWNER_ID], AGENT, { action: "run", command: "echo owner-secret-output" }),
      );
      const adminOn = await Effect.runPromise(
        runUserComputerTool(policyHub, [ADMIN_ID], AGENT, { action: "list_machines" }),
      );
      const otherOn = await Effect.runPromise(
        runUserComputerTool(policyHub, [OTHER_MEMBER_ID], AGENT, { action: "list_machines" }),
      );
      const usage = policyStore.recentUsage(MEMBER_ID, "machine-lionel-laptop");
      check(
        "with shareWithOwner on, server owner sees the computer labelled by owner, can approve in direct chat, asks on screen, records usage without output, and refuses admins and other members",
        ownerPublishOrigin.kind === "person" &&
          ownerPublishOrigin.memberId === OWNER_ID &&
          ownerPublishRun.success &&
          text(ownerPublishRun).includes("published-by-owner-approval") &&
          ownerList.success &&
          text(ownerList).includes("shared with you by Lionel") &&
          ownerNote.includes("shared with you by Lionel") &&
          ownerRun.success &&
          text(ownerRun).includes("owner-secret-output") &&
          lionelDialogs >= 2 &&
          !adminOn.success &&
          !otherOn.success &&
          usage.length === 2 &&
          usage[0]?.requesterMemberId === OWNER_ID &&
          usage[0]?.agentId === AGENT.id &&
          usage[0]?.via === "owner" &&
          !JSON.stringify(usage).includes("owner-secret-output") &&
          !JSON.stringify(usage).includes("published-by-owner-approval"),
        { ownerPublishOrigin, ownerPublishRun, ownerList, ownerNote, ownerRun, lionelDialogs, adminOn, otherOn, usage },
      );

      policyStore.setShareWithOwner(MEMBER_ID, "machine-lionel-laptop", false);
      const ownerAfterOff = await Effect.runPromise(
        runUserComputerTool(policyHub, [OWNER_ID], AGENT, { action: "list_machines" }),
      );
      check(
        "turning shareWithOwner off blocks the next call at once",
        !ownerAfterOff.success && policyHub.accessibleComputers(OWNER_ID).length === 0,
        { ownerAfterOff },
      );

      policyStore.setShareWithOwner(MEMBER_ID, "machine-lionel-laptop", true);
      const dialogsBeforeRevoke = lionelDialogs;
      const inflight = runUserComputerTool(policyHub, [OWNER_ID], AGENT, {
        action: "run",
        command: "sleep 30",
      });
      const inflightFiber = Effect.runFork(inflight);
      const dialogOpened = await until(() => lionelDialogs > dialogsBeforeRevoke);
      policyStore.setShareWithOwner(MEMBER_ID, "machine-lionel-laptop", false);
      policyHub.revokeAccess(MEMBER_ID, "machine-lionel-laptop", (pending) => pending.requesterMemberId !== MEMBER_ID);
      const inflightResult = await Effect.runPromise(Fiber.join(inflightFiber));
      check(
        "turning shareWithOwner off cancels an in-flight owner call immediately",
        dialogOpened && !inflightResult.success,
        { dialogOpened, inflightResult },
      );

      const userDel: ComputerOriginDelivery = {
        delivery: { id: "d-lionel-req", messageId: "m-lionel-req", sender: { kind: "user" } },
      };
      const otherDel: ComputerOriginDelivery = {
        delivery: { id: "d-other-req", messageId: "m-other-req", sender: { kind: "user" } },
      };
      const replyDel: ComputerOriginDelivery = {
        delivery: { id: "d-reply", messageId: "m-reply", sender: { kind: "agent", agentId: OTHER_AGENT.id } },
      };
      const waitDel: ComputerOriginDelivery = {
        delivery: {
          id: "d-wait",
          messageId: "m-wait",
          sender: {
            kind: "routine",
            routineId: "r-1",
            routineName: "Build",
            runId: "run-1",
            scheduledFor: "2026-12-28T00:02:00.000Z",
          },
        },
      };
      const originPorts: ComputerOriginPorts = {
        deliveryById: (id) => (id === "d-lionel-req" ? userDel : id === "d-other-req" ? otherDel : null),
        deliveriesOfTurn: (_a, t) => (t === "t-lionel" ? [userDel] : t === "t-other" ? [otherDel] : []),
        senderMemberId: (m) => (m === "m-lionel-req" ? MEMBER_ID : m === "m-other-req" ? OTHER_MEMBER_ID : undefined),
        requesterIds: () => [],
        isReminderDelivery: () => false,
        isScriptDelivery: () => false,
        hasMessagingOrigin: () => false,
        answersRequestOf: (a, m) => a === AGENT.id && m === "m-reply",
        turnBehindMessage: (_a, m) => (m === "m-reply" ? "t-lionel" : null),
        wokenWaits: (id) => (id === "d-wait" ? [{ id: "w-1", requestMessageId: "d-lionel-req" }] : []),
        routineRunSource: () => "scheduled",
        routineOriginMemberId: () => null,
        requestsBehindSelfStartedTurn: (_a, t) => (t === "t-bg" ? [userDel] : []),
      };
      const runOrigin = (
        turnId: string,
        deliveries: readonly (typeof userDel)[],
        agent = AGENT,
        privateMemberId: string | null = null,
      ) => {
        const origin = resolveComputerRequesterOrigin(agent.id, turnId, deliveries, originPorts, privateMemberId);
        const reqs =
          origin.kind === "person"
            ? [origin.memberId]
            : origin.kind === "script"
              ? "script"
              : origin.kind === "unknown"
                ? "unknown"
                : null;
        const via = origin.kind === "person" ? origin.wakeKind : "direct";
        return Effect.runPromise(
          runUserComputerTool(
            policyHub,
            reqs,
            agent,
            { action: "list_machines" },
            "chat",
            false,
            () => undefined,
            undefined,
            undefined,
            via,
          ),
        );
      };

      const offReply = await runOrigin("t-reply", [replyDel]);
      const offWait = await runOrigin("t-wait", [waitDel]);
      const offBg = await runOrigin("t-bg", []);
      check(
        "with continueAgentIds off, teammate reply, wait, and background wakes are refused",
        !offReply.success && !offWait.success && !offBg.success,
        { offReply, offWait, offBg },
      );

      policyStore.setPolicy(MEMBER_ID, "machine-lionel-laptop", false, [AGENT.id]);
      const onReply = await runOrigin("t-reply", [replyDel]);
      const onWait = await runOrigin("t-wait", [waitDel]);
      const onBg = await runOrigin("t-bg", []);
      const onPrivateHandoffWake = await runOrigin("t-wait", [waitDel], AGENT, MEMBER_ID);
      const unnamedAgent = await runOrigin("t-reply", [replyDel], OTHER_AGENT);
      const unknownOrigin = await runOrigin("t-unknown-bg", []);
      const mixedPeople = await runOrigin("t-mixed", [userDel, otherDel]);
      const wrongPrivateOwner = await runOrigin("t-wait", [waitDel], AGENT, OTHER_MEMBER_ID);
      check(
        "with continueAgentIds on for Ada, reply, wait, background, and private handoff wakes work while unnamed agents, unknown origin, mixed people, and wrong private owner are refused",
        onReply.success &&
          onWait.success &&
          onBg.success &&
          onPrivateHandoffWake.success &&
          !unnamedAgent.success &&
          !unknownOrigin.success &&
          !mixedPeople.success &&
          !wrongPrivateOwner.success,
        {
          onReply,
          onWait,
          onBg,
          onPrivateHandoffWake,
          unnamedAgent,
          unknownOrigin,
          mixedPeople,
          wrongPrivateOwner,
        },
      );

      policyStore.setPolicy(MEMBER_ID, "machine-lionel-laptop", false, []);
      const afterContinueOff = await runOrigin("t-reply", [replyDel]);
      check("turning continueAgentIds off blocks the next woken call at once", !afterContinueOff.success, {
        afterContinueOff,
      });

      const persistDir = await mkdtemp(join(tmpdir(), "openbot-handoff-persist-"));
      try {
        const persistFile = join(persistDir, CHANNEL_COMPUTER_HANDOFF_FILE);
        let pClock = Date.UTC(2026, 11, 28, 12, 0, 0);
        const pStarted: { taskId: string; text: string; senderId: string }[] = [];
        const pOffline: string[] = [];
        const pExpired: string[] = [];
        const pChannel: { operationId: string; text: string }[] = [];
        const pLevels = new Map<string, "none" | "view" | "chat" | "manage">([[`${MEMBER_ID}:${AGENT.id}`, "chat"]]);
        let pSeq = 0;
        const makePersistHandoff = () =>
          new ChannelComputerHandoff({
            clientComputer: policyHub,
            serverId: () => SERVER_ID,
            personAgentLevel: (m, a) => pLevels.get(`${m}:${a}`) ?? "none",
            createPrivateThread: () => {
              pSeq += 1;
              return { taskId: `p-task-${pSeq}`, threadId: `p-thread-${pSeq}` };
            },
            startPrivateTurn: ({ taskId, text: body, senderMember }) =>
              Effect.sync(() => {
                pStarted.push({ taskId, text: body, senderId: senderMember.id });
              }),
            postOfflineNote: (n) => {
              pOffline.push(n.text);
            },
            postExpiredNote: (n) => {
              pExpired.push(n.text);
            },
            postChannelNote: (n) =>
              Effect.sync(() => {
                pChannel.push({ operationId: n.operationId, text: n.text });
              }),
            fork: (work) => {
              Effect.runFork(work);
            },
            store: createChannelComputerHandoffFileStore(persistFile),
            now: () => pClock,
          });
        policyHub.sessionEnded("session-lionel");
        const h1 = makePersistHandoff();
        await Effect.runPromise(h1.restore());
        h1.tryHandoff(AGENT.id, [MEMBER_ID], {
          channelId: "ch-persist",
          channelTaskId: "ct-p1",
          memberId: MEMBER_ID,
          senderMember: { id: MEMBER_ID, name: "Lionel" },
          text: "First offline request",
        });
        h1.tryHandoff(AGENT.id, [MEMBER_ID], {
          channelId: "ch-persist",
          channelTaskId: "ct-p2",
          memberId: MEMBER_ID,
          senderMember: { id: MEMBER_ID, name: "Lionel" },
          text: "Second offline request",
        });
        await Effect.runPromise(h1.flush());
        h1.dispose();

        pClock += COMPUTER_HANDOFF_WAIT_MS - 60_000;
        const h2 = makePersistHandoff();
        await Effect.runPromise(h2.restore());
        policyHub.setPresence(MEMBER_ID, "session-lionel-back", {
          sharing: true,
          computer: {
            id: "machine-lionel-laptop",
            name: "omarchy-laptop",
            platform: "linux",
            home: lionelHome,
            shell: "/bin/bash",
            access: "ask",
            computerUse: true,
          },
        });
        await Effect.runPromise(h2.flush());
        const onlyFirstStarted = pStarted.length === 1 && pStarted[0]?.text === "First offline request";
        h2.finish("p-thread-1", "completed");
        await Effect.runPromise(h2.flush());
        const secondStartedNext = pStarted.length === 2 && pStarted[1]?.text === "Second offline request";
        h2.dispose();
        check(
          "persisted offline handoffs survive a restart near 7 days and run sequentially in order sent",
          onlyFirstStarted &&
            secondStartedNext &&
            pOffline.every((n) => n.includes("7 days") && !n.includes("30 minutes")),
          { pStarted, pOffline, pChannel },
        );
      } finally {
        await rm(persistDir, { recursive: true, force: true });
      }
    } finally {
      lionelClient.dispose();
      policyHub.dispose();
      await rm(lionelHome, { recursive: true, force: true });
      await rm(policyDir, { recursive: true, force: true });
    }

    const fixtureRoot = await mkdtemp(join(tmpdir(), "openbot-routine-origin-"));
    const fixture = await openFixture(fixtureRoot);
    try {
      const routine = fixture.runs.create({
        agentId: fixture.agentId,
        name: "Build watch",
        instruction: "Continue the build check.",
        active: true,
        timezone: "UTC",
        schedule: { kind: "daily", time: "09:00" },
      });
      const webhookRun = fixture.runs.createRun(
        { id: routine.id, agentId: fixture.agentId, name: routine.name, instruction: routine.instruction },
        null,
        "webhook",
        new Date().toISOString(),
      );
      const webhookWake = await Effect.runPromise(
        fixture.mailbox.enqueue({
          sender: {
            kind: "routine",
            routineId: routine.id,
            routineName: routine.name,
            runId: webhookRun.id,
            scheduledFor: new Date().toISOString(),
          },
          recipientAgentIds: [fixture.agentId],
          text: "External webhook payload",
          draftIds: [],
          replyToMessageId: null,
        }),
      );
      const webhookWakeId = webhookWake.deliveries[0]?.id ?? "";
      const webhookBlocked =
        webhookWakeId.length > 0 &&
        fixture.scheduler.runSourceForDelivery(webhookWakeId) === "webhook" &&
        fixture.scheduler.originMemberIdForDelivery(webhookWakeId) === null;

      const scriptNamed = await Effect.runPromise(
        fixture.scheduler.runWithPayload({
          agentId: fixture.agentId,
          routineId: routine.id,
          payload: "build done",
          source: "script",
          waitId: "wait-explicit-1",
        }),
      );
      const scriptUnnamed = await Effect.runPromise(
        fixture.scheduler.runWithPayload({
          agentId: fixture.agentId,
          routineId: routine.id,
          payload: "untargeted event",
          source: "script",
        }),
      );
      const scriptNamedId = scriptNamed.deliveryId ?? "";
      const scriptUnnamedId = scriptUnnamed.deliveryId ?? "";
      const scriptChecks =
        scriptNamedId.length > 0 &&
        scriptUnnamedId.length > 0 &&
        fixture.scheduler.explicitWaitIdForScriptDelivery(scriptNamedId) === "wait-explicit-1" &&
        fixture.scheduler.explicitWaitIdForScriptDelivery(scriptUnnamedId) === null;

      check(
        "webhook wait wakes resolve as webhook and script wait wakes require an explicit waitId",
        webhookBlocked && scriptChecks,
        { webhookWakeId, scriptNamedId, scriptUnnamedId },
      );
    } finally {
      fixture.close();
      await rm(fixtureRoot, { recursive: true, force: true });
    }

    await checkChannelComputerInPlace(check);
    handoff.dispose();
  } finally {
    client.dispose();
    second.dispose();
    hub.dispose();
    await rm(home, { recursive: true, force: true });
    await rm(secondHome, { recursive: true, force: true });
  }

  await checkWindowsPaths();
  await checkUnattended();

  await mkdir(OUT, { recursive: true });
  const passed = checks.every((entry) => entry.passed);
  await writeFile(
    join(OUT, "report.json"),
    `${JSON.stringify({ passed, platform: process.platform, shell: process.env.SHELL ?? null, checks, posts }, null, 2)}\n`,
  );
  process.stdout.write(`report: ${join(OUT, "report.json")}\n`);
  if (!passed) process.exit(1);
}

await main();
