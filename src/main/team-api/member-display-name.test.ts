// @vitest-environment node

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSummary,
  type ConversationMessage,
  decodeServerAuditLog,
  memberDisplayName,
  readableMemberName,
  resolveChannelAuthorName,
  resolveConversationMessageSenders,
  resolveConversationMessagesSenders,
  resolveConversationReferencesSenders,
  shortNameFromEmail,
  TEAM_MEMBER_FALLBACK_NAME,
  type TeamMemberSummary,
} from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { teamHttpCodec } from "@openbot/contracts/team-protocol/http-codecs";
import {
  MEMBER_DISPLAY_NAME_CAPABILITY,
  MEMBER_DISPLAY_NAME_ROUTES,
} from "@openbot/contracts/team-protocol/member-display-name-v1";
import { encodeTeamProtocolV8BaseCurrentEvent } from "@openbot/contracts/team-protocol/v8-base-adapter";
import {
  createTeamProtocolV8Event,
  decodeTeamProtocolV8CurrentEvent,
  encodeTeamProtocolV8WebRtcHttpResponse,
} from "@openbot/contracts/team-protocol/v8-webrtc-adapter";
import { decodeTeamProtocolV10WebRtcHttpResponse } from "@openbot/contracts/team-protocol/v10-webrtc-adapter";
import { UI_BLOCK_VERSION } from "@openbot/contracts/ui-blocks";
import { validateServerMemberName } from "@openbot/contracts/validation";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHandoffMessage } from "../../backend/agent/delivery-content";
import { HistoryTools } from "../../backend/agent/history-tools";
import { chatTranscript } from "../../backend/agent/side-question";
import { ChannelBoardService } from "../../backend/channel-board-service";
import { ChannelImages } from "../../backend/channel-images";
import { ChannelService } from "../../backend/channel-service";
import { ChannelStore } from "../../backend/channel-store";
import { databaseRow, requiredStringColumn } from "../../backend/database/database-rows";
import { MailboxStore } from "../../backend/mailbox-store";
import { OpenBotDatabase } from "../../backend/openbot-database";
import { decodeTeamPresenceSnapshot } from "../remote-team-decoding";
import { memberAuditChanges } from "../server-audit-store";
import { TeamApiServer } from "../team-api-server";
import { TeamStore } from "../team-store";
import { memberSender, teamMemberDisplayName } from "./request-helpers";
import { routeMemberDisplayName } from "./route-member-display-name";
import { routeTeam } from "./route-team";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];
const services: ChannelService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await Effect.runPromise(service.stop());
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function memberSummary(overrides: Partial<TeamMemberSummary> = {}): TeamMemberSummary {
  return {
    id: "member-1",
    username: "op_jane.doe@example.com",
    email: "op_jane.doe@example.com",
    name: null,
    avatarUrl: null,
    role: "member",
    createdAt: "2026-12-28T00:00:00.000Z",
    disabled: false,
    ...overrides,
  };
}

function conversationMessage(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: "msg-1",
    author: "user",
    text: "Hello",
    createdAt: "2026-12-28T00:00:00.000Z",
    status: "completed",
    senderMember: { id: "member-1", name: "op_jane.doe@example.com" },
    ...overrides,
  };
}

describe("memberDisplayName", () => {
  it("turns an email address without a display name into a short readable name", () => {
    expect(shortNameFromEmail("op_jane.doe@example.com")).toBe("Jane Doe");
    expect(shortNameFromEmail("alice-smith_lee@example.com")).toBe("Alice Smith Lee");
    expect(
      memberDisplayName({ name: null, email: "op_jane.doe@example.com", username: "op_jane.doe@example.com" }),
    ).toBe("Jane Doe");
    expect(memberSender(memberSummary())).toEqual({ id: "member-1", name: "Jane Doe" });
  });

  it("treats a username that is an email address in the same way", () => {
    expect(memberDisplayName({ name: null, email: null, username: "op_alex.lee@example.com" })).toBe("Alex Lee");
    expect(memberDisplayName({ name: "", email: null, username: "sam-brown@example.com" })).toBe("Sam Brown");
    expect(memberDisplayName({ name: null, email: null, username: "alex" })).toBe("alex");
  });

  it("falls back when names contain only symbols or leave nothing readable", () => {
    expect(readableMemberName("---")).toBeNull();
    expect(memberDisplayName({ name: "---", email: "op_+++@example.com", username: "!!!" })).toBe(
      TEAM_MEMBER_FALLBACK_NAME,
    );
    expect(
      memberDisplayName({ name: "!@#", email: "op_jane.doe@example.com", username: "op_jane.doe@example.com" }),
    ).toBe("Jane Doe");
    expect(memberDisplayName({ name: "   ", email: null, username: "   " })).toBe(TEAM_MEMBER_FALLBACK_NAME);
  });

  it("leaves real display names unchanged and shortens email-shaped display names", () => {
    expect(
      memberDisplayName({ name: "Alice Chen", email: "op_alice@example.com", username: "op_alice@example.com" }),
    ).toBe("Alice Chen");
    expect(memberDisplayName({ name: "O'Brien", email: "obrien@example.com", username: "obrien@example.com" })).toBe(
      "O'Brien",
    );
    expect(memberDisplayName({ name: "Łukasz", email: "lukasz@example.com", username: "lukasz@example.com" })).toBe(
      "Łukasz",
    );
    expect(memberDisplayName({ name: "张伟", email: "zw@example.com", username: "zw@example.com" })).toBe("张伟");
    expect(
      memberDisplayName({
        name: "op_jane.doe@example.com",
        email: "op_jane.doe@example.com",
        username: "op_jane.doe@example.com",
      }),
    ).toBe("Jane Doe");
  });

  it("keeps non-person channel author IDs untouched", () => {
    const resolve = () => "Override";
    expect(resolveChannelAuthorName({ kind: "agent", id: "agent-1", name: "Builder" }, resolve)).toBe("Builder");
    expect(resolveChannelAuthorName({ kind: "member", id: "agent:agent-1", name: "Builder" }, resolve)).toBe("Builder");
    expect(resolveChannelAuthorName({ kind: "member", id: "routine:r-1", name: "Daily check" }, resolve)).toBe(
      "Daily check",
    );
    expect(resolveChannelAuthorName({ kind: "member", id: "outside-board:t-1", name: "External" }, resolve)).toBe(
      "External",
    );
  });
});

describe("dynamic message and board sender resolution", () => {
  it("resolves existing conversation messages and references without mutating stored messages", () => {
    let currentName: string | undefined;
    const message = conversationMessage();
    const refs = { "msg-1": conversationMessage() };

    expect(resolveConversationMessagesSenders([message], () => currentName)[0]?.senderMember).toEqual({
      id: "member-1",
      name: "Jane Doe",
    });

    currentName = "Jane";
    expect(resolveConversationMessagesSenders([message], () => currentName)[0]?.senderMember).toEqual({
      id: "member-1",
      name: "Jane",
    });
    expect(resolveConversationReferencesSenders(refs, () => currentName)["msg-1"]?.senderMember).toEqual({
      id: "member-1",
      name: "Jane",
    });
    expect(message.senderMember?.name).toBe("op_jane.doe@example.com");
    expect(refs["msg-1"]?.senderMember?.name).toBe("op_jane.doe@example.com");
  });

  it("resolves stored channel messages, previews, and board cards without rewriting SQLite", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-member-name-"));
    roots.push(root);
    const database = new OpenBotDatabase(root);
    await Effect.runPromise(database.initialize());
    databases.push(database);

    let currentMemberName: string | undefined;
    const memberResolver = (memberId: string) => (memberId === "member-1" ? currentMemberName : undefined);

    const store = new ChannelStore(
      database,
      () => {},
      () => new Map(),
      memberResolver,
    );
    const channel = store.create("channel-1", {
      name: "general",
      title: "",
      instructions: "",
      members: [],
      leadAgentId: null,
    });
    store.commit("op-create", {
      channel,
      messages: [
        {
          id: "ch-msg-1",
          channelId: channel.id,
          sequence: 1,
          author: { kind: "member", id: "member-1", name: "op_jane.doe@example.com" },
          message: {
            id: "ch-msg-1",
            author: "user",
            text: "Hi team",
            createdAt: "2026-12-28T00:00:00.000Z",
            status: "completed",
          },
          taskId: null,
          superseded: false,
        },
      ],
      tasks: [],
      assignments: [],
    });

    expect(store.messages(channel.id)[0]?.author.name).toBe("Jane Doe");
    expect(store.list("member-1")[0]?.lastMessage?.authorName).toBe("Jane Doe");

    currentMemberName = "Jane";
    expect(store.messages(channel.id)[0]?.author.name).toBe("Jane");
    expect(store.list("member-1")[0]?.lastMessage?.authorName).toBe("Jane");

    const raw = databaseRow(
      database.connection
        .prepare("SELECT message_json FROM projection_channel_messages WHERE message_id = ?")
        .get("ch-msg-1"),
    );
    expect(raw).not.toBeNull();
    expect(JSON.parse(requiredStringColumn(raw ?? {}, "message_json")).author.name).toBe("op_jane.doe@example.com");

    const channelService = new ChannelService(
      database,
      new MailboxStore(root, root, database),
      new ChannelImages(root),
      {
        agents: () => [],
        generate: () => Effect.die("unused"),
        schedule: () => {},
        interrupt: () => Effect.void,
        busy: () => false,
        changed: () => {},
        error: () => {},
        memberName: memberResolver,
      },
    );
    services.push(channelService);
    const board = new ChannelBoardService({
      channels: channelService,
      hooks: {
        changed: () => {},
        emitError: () => {},
        timeZone: () => "UTC",
        canAccessChannel: () => true,
        quotaHold: () => ({ waiting: false, resetsAt: null }),
        memberName: memberResolver,
      },
    });
    currentMemberName = undefined;
    const card = await Effect.runPromise(
      board.create(
        { title: "Check task", description: "", channelId: channel.id, tags: [] },
        { personId: "member-1", name: "op_jane.doe@example.com" },
      ),
    );
    expect(card.createdByName).toBe("Jane Doe");
    currentMemberName = "Jane";
    expect(board.snapshot({ personId: "member-1", name: "Jane" }).cards[0]?.createdByName).toBe("Jane");
  });

  it("never passes an email address into agent handoff or side-question transcripts", () => {
    const message = conversationMessage();
    expect(renderHandoffMessage(message, new Map())).toContain('"Jane Doe" (member member-1)');
    expect(renderHandoffMessage(message, new Map())).not.toContain("@example.com");
    expect(chatTranscript({ name: "Helper" }, [message])[0]?.from).toBe("Jane Doe");
  });

  it("keeps email addresses in TeamStore member management records", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-team-email-"));
    roots.push(root);
    const store = new TeamStore(join(root, "team.json"));
    await Effect.runPromise(store.initialize());
    await Effect.runPromise(store.configure("Test Server", "owner", "correct horse battery staple"));
    const invite = await Effect.runPromise(store.createInvite("member", "op_jane.doe@example.com"));
    await Effect.runPromise(
      store.acceptInviteWithAccount(invite.token, {
        id: "account-1",
        email: "op_jane.doe@example.com",
        name: null,
        avatarUrl: null,
      }),
    );
    const invited = store.listMembers().find((candidate) => candidate.username === "op_jane.doe@example.com");
    expect(invited?.email).toBe("op_jane.doe@example.com");
  });

  it("resolves uiBlock.state.respondedBy in messages, channels, and history tool output", async () => {
    const message = conversationMessage({
      senderMember: undefined,
      uiBlock: {
        version: UI_BLOCK_VERSION,
        blockId: "block-1",
        spec: { type: "confirm", title: "Confirm", actions: [{ id: "ok", label: "OK" }] },
        state: {
          status: "answered",
          response: { actionId: "ok" },
          respondedBy: { id: "member-1", name: "op_jane.doe@example.com" },
        },
      },
    });

    expect(resolveConversationMessageSenders(message, () => undefined).uiBlock?.state.respondedBy).toEqual({
      id: "member-1",
      name: "Jane Doe",
    });
    expect(resolveConversationMessageSenders(message, () => "Jane").uiBlock?.state.respondedBy).toEqual({
      id: "member-1",
      name: "Jane",
    });
    expect(message.uiBlock?.state.respondedBy?.name).toBe("op_jane.doe@example.com");

    const root = await mkdtemp(join(tmpdir(), "openbot-member-history-"));
    roots.push(root);
    const database = new OpenBotDatabase(root);
    await Effect.runPromise(database.initialize());
    databases.push(database);

    let currentMemberName: string | undefined;
    const memberResolver = (memberId: string) => (memberId === "member-1" ? currentMemberName : undefined);

    const store = new ChannelStore(
      database,
      () => {},
      () => new Map(),
      memberResolver,
    );
    const channel = store.create("channel-2", {
      name: "ops",
      title: "",
      instructions: "",
      members: [],
      leadAgentId: null,
    });
    store.commit("op-channel-2", {
      channel,
      messages: [
        {
          id: "ch-msg-block",
          channelId: channel.id,
          sequence: 1,
          author: { kind: "agent", id: "agent-1", name: "Builder" },
          message,
          taskId: null,
          superseded: false,
        },
      ],
      tasks: [],
      assignments: [],
    });

    expect(store.messages(channel.id)[0]?.message.uiBlock?.state.respondedBy).toEqual({
      id: "member-1",
      name: "Jane Doe",
    });
    currentMemberName = "Jane";
    expect(store.messages(channel.id)[0]?.message.uiBlock?.state.respondedBy).toEqual({
      id: "member-1",
      name: "Jane",
    });

    const agent: AgentSummary & { threadId: string } = {
      id: "agent-1",
      provider: "codex",
      name: "Builder",
      title: "Builder",
      description: "",
      notifications: true,
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
      threadId: "thread-1",
      workspacePath: root,
      preview: "",
      updatedAt: "2026-12-28T00:00:00.000Z",
      avatarSeed: "agent-1",
      avatarHue: null,
      avatarUrl: null,
    };
    database.replaceAgents("agents-history", [agent], "agents.imported");
    database.persistConversation(
      {
        agentId: agent.id,
        threadId: agent.threadId,
        activeTurnId: null,
        revision: 0,
        messages: [message],
      },
      "turn.completed",
    );

    currentMemberName = undefined;
    const historyTools = new HistoryTools({
      store: { database, list: () => [] },
      redact: (text) => text,
      memberName: memberResolver,
      capturedSteps: () => Effect.succeed(null),
      pageText: () => Effect.succeed(null),
      recentThreads: () => [],
    });
    const fallbackResult = await Effect.runPromise(
      historyTools.call(agent.id, agent.threadId, "history_read", { messageId: message.id }),
    );
    const fallbackText =
      fallbackResult.contentItems[0]?.type === "inputText" ? fallbackResult.contentItems[0].text : "";
    expect(JSON.parse(fallbackText).messages[0]?.answeredBy).toEqual({ id: "member-1", name: "Jane Doe" });
    expect(fallbackText).not.toContain("@example.com");

    currentMemberName = "Jane";
    const renamedResult = await Effect.runPromise(
      historyTools.call(agent.id, agent.threadId, "history_read", { messageId: message.id }),
    );
    const renamedText = renamedResult.contentItems[0]?.type === "inputText" ? renamedResult.contentItems[0].text : "";
    expect(JSON.parse(renamedText).messages[0]?.answeredBy).toEqual({ id: "member-1", name: "Jane" });
  });

  it("returns undefined instead of throwing when TeamStore is unconfigured", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-team-unconfigured-"));
    roots.push(root);
    const store = new TeamStore(join(root, "team.json"));
    await Effect.runPromise(store.initialize());
    expect(store.configured).toBe(false);
    expect(teamMemberDisplayName(store, "local-user:account-1")).toBeUndefined();
    expect(teamMemberDisplayName(store, "member-missing")).toBeUndefined();
  });

  it("populates safe presence names and resolves local-user IDs in teamMemberDisplayName", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-team-presence-"));
    roots.push(root);
    const store = new TeamStore(join(root, "team.json"));
    await Effect.runPromise(store.initialize());
    await Effect.runPromise(
      store.configureWithAccount("Test Server", {
        id: "owner-account-1",
        email: "op_owner.one@example.com",
        name: null,
        avatarUrl: null,
      }),
    );
    const invite = await Effect.runPromise(store.createInvite("member", "op_jane.doe@example.com"));
    await Effect.runPromise(
      store.acceptInviteWithAccount(invite.token, {
        id: "member-account-1",
        email: "op_jane.doe@example.com",
        name: null,
        avatarUrl: null,
      }),
    );

    expect(teamMemberDisplayName(store, "local-user:owner-account-1")).toBe("Owner One");
    await Effect.runPromise(
      store.syncAccount({
        id: "owner-account-1",
        email: "op_owner.one@example.com",
        name: "Owner Display",
        avatarUrl: null,
      }),
    );
    expect(teamMemberDisplayName(store, "local-user:owner-account-1")).toBe("Owner Display");

    const serverOptions = { store, appVersion: "1.0.0" };
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: getPresence only reads store, server, and connections.
    const server = new TeamApiServer(serverOptions as ConstructorParameters<typeof TeamApiServer>[0]);
    const presenceMember = server.getPresence().members.find((member) => member.username === "op_jane.doe@example.com");
    expect(presenceMember?.name).toBe("Jane Doe");
    expect(presenceMember?.email).toBe("op_jane.doe@example.com");
    expect(presenceMember?.username).toBe("op_jane.doe@example.com");
  });

  it("resolves raw stored createdByName when releasing an older Backlog board card", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-board-release-"));
    roots.push(root);
    const database = new OpenBotDatabase(root);
    await Effect.runPromise(database.initialize());
    databases.push(database);

    let currentMemberName: string | undefined;
    const memberResolver = (memberId: string) => (memberId === "member-1" ? currentMemberName : undefined);

    const store = new ChannelStore(
      database,
      () => {},
      () => new Map(),
      memberResolver,
    );
    const channel = store.create("channel-board", {
      name: "board",
      title: "",
      instructions: "",
      members: [],
      leadAgentId: null,
    });
    store.commit("op-board-create", { channel, messages: [], tasks: [], assignments: [] });

    const channelService = new ChannelService(
      database,
      new MailboxStore(root, root, database),
      new ChannelImages(root),
      {
        agents: () => [],
        generate: () => Effect.die("unused"),
        schedule: () => {},
        interrupt: () => Effect.void,
        busy: () => false,
        changed: () => {},
        error: () => {},
        memberName: memberResolver,
      },
    );
    services.push(channelService);
    const board = new ChannelBoardService({
      channels: channelService,
      hooks: {
        changed: () => {},
        emitError: () => {},
        timeZone: () => "UTC",
        canAccessChannel: () => true,
        quotaHold: () => ({ waiting: false, resetsAt: null }),
        memberName: memberResolver,
      },
    });

    const card = await Effect.runPromise(
      board.create(
        { title: "Backlog card", description: "", channelId: channel.id, tags: [], released: false },
        { personId: "member-1", name: "op_jane.doe@example.com" },
      ),
    );
    database.connection
      .prepare("UPDATE board_cards SET created_by_name = ? WHERE id = ?")
      .run("op_jane.doe@example.com", card.id);

    const commandSpy = vi
      .spyOn(channelService, "command")
      .mockImplementation(() => Effect.sync(() => store.get(channel.id)));

    currentMemberName = "Jane";
    await Effect.runPromise(
      board.update(
        { cardId: card.id, released: true, startAt: "2026-12-28T00:00:00.000Z" },
        { personId: "member-1", name: "Jane" },
      ),
    );
    expect(commandSpy).toHaveBeenCalled();
    const [command, actor] = commandSpy.mock.calls[0] ?? [];
    expect(command).toMatchObject({
      type: "board-request",
      author: { id: "member-1", name: "Jane" },
    });
    expect(actor).toEqual({ id: "member-1", name: "Jane" });
    expect(JSON.stringify(command)).not.toContain("@example.com");
  });
});

function fakeRequest(pathname: string, method: string, body: unknown): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.url = pathname;
  request.method = method;
  request.headers = { "content-type": "application/json" };
  request.push(Buffer.from(JSON.stringify(body), "utf8"));
  request.push(null);
  return request;
}

describe("admin-set server member names", () => {
  it("applies order: server name, account name, short email, then fallback", () => {
    expect(
      memberDisplayName({
        serverDisplayName: "Alex",
        name: "Account Name",
        email: "op_jane.doe@example.com",
        username: "user-one",
      }),
    ).toBe("Alex");
    expect(
      memberDisplayName({
        serverDisplayName: null,
        name: "Account Name",
        email: "op_jane.doe@example.com",
        username: "user-one",
      }),
    ).toBe("Account Name");
    expect(
      memberDisplayName({
        serverDisplayName: "",
        name: null,
        email: "op_jane.doe@example.com",
        username: "user-one",
      }),
    ).toBe("Jane Doe");
    expect(
      memberDisplayName({
        serverDisplayName: "   ",
        name: null,
        email: null,
        username: "!!!",
      }),
    ).toBe(TEAM_MEMBER_FALLBACK_NAME);
  });

  it("sets, changes, clears, survives account sync and restart, and loads older files", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-server-member-name-"));
    roots.push(root);
    const filePath = join(root, "team.json");
    const store = new TeamStore(filePath);
    await Effect.runPromise(store.initialize());
    await Effect.runPromise(
      store.configureWithAccount("Test Server", {
        id: "owner-1",
        email: "op_owner@example.com",
        name: "Owner",
        avatarUrl: null,
      }),
    );
    const invite = await Effect.runPromise(store.createInvite("member", "op_sam.lee@example.com"));
    await Effect.runPromise(
      store.acceptInviteWithAccount(invite.token, {
        id: "account-sam",
        email: "op_sam.lee@example.com",
        name: "Account Sam",
        avatarUrl: null,
      }),
    );
    const owner = store.listMembers().find((m) => m.role === "owner");
    const target = store.listMembers().find((m) => m.username === "op_sam.lee@example.com");
    expect(owner).toBeDefined();
    expect(target).toBeDefined();
    if (!owner || !target) return;

    const beforeSet = store.listStoredMembers();
    const renamed = await Effect.runPromise(store.updateMember(target.id, { serverDisplayName: "Sammy" }));
    expect(renamed.serverDisplayName).toBe("Sammy");
    expect(renamed.name).toBe("Sammy");

    const setAudit = memberAuditChanges(beforeSet, store.listStoredMembers());
    expect(setAudit).toHaveLength(1);
    expect(setAudit[0]?.change).toEqual({
      kind: "member-renamed",
      member: { id: target.id, name: "Sammy" },
      from: "",
      to: "Sammy",
    });

    await Effect.runPromise(
      store.syncAccount({
        id: "account-sam",
        email: "op_sam.lee@example.com",
        name: "Updated Account Name",
        avatarUrl: null,
      }),
    );
    expect(store.getMember(target.id)?.serverDisplayName).toBe("Sammy");
    expect(store.getMember(target.id)?.name).toBe("Sammy");

    const identity = store.getIdentity();
    expect(identity).not.toBeNull();
    if (identity) {
      await Effect.runPromise(
        store.syncRemoteDirectory(identity.serverId, [
          {
            membershipId: owner.id,
            email: "op_owner@example.com",
            name: "Owner",
            avatarUrl: null,
            role: "owner",
            status: "active",
            createdAt: Date.now(),
          },
          {
            membershipId: target.id,
            email: "op_sam.lee@example.com",
            name: "Directory Name",
            avatarUrl: null,
            role: "member",
            status: "active",
            createdAt: Date.now(),
          },
        ]),
      );
      expect(store.getMember(target.id)?.serverDisplayName).toBe("Sammy");
      expect(store.getMember(target.id)?.name).toBe("Sammy");
    }

    const beforeChange = store.listStoredMembers();
    const changed = await Effect.runPromise(store.updateMember(target.id, { serverDisplayName: "Samuel" }));
    expect(changed.serverDisplayName).toBe("Samuel");
    expect(changed.name).toBe("Samuel");
    expect(memberAuditChanges(beforeChange, store.listStoredMembers())[0]?.change).toEqual({
      kind: "member-renamed",
      member: { id: target.id, name: "Samuel" },
      from: "Sammy",
      to: "Samuel",
    });

    const restarted = new TeamStore(filePath);
    await Effect.runPromise(restarted.initialize());
    expect(restarted.getMember(target.id)?.serverDisplayName).toBe("Samuel");
    expect(restarted.getMember(target.id)?.name).toBe("Samuel");

    const serverOptions = { store: restarted, appVersion: "1.0.0" };
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: getPresence only reads store, server, and connections.
    const api = new TeamApiServer(serverOptions as ConstructorParameters<typeof TeamApiServer>[0]);
    expect(api.getPresence().members.find((m) => m.id === target.id)?.name).toBe("Samuel");
    expect(api.getPresence().members.find((m) => m.id === target.id)?.serverDisplayName).toBe("Samuel");

    const beforeClear = restarted.listStoredMembers();
    const cleared = await Effect.runPromise(restarted.updateMember(target.id, { serverDisplayName: "" }));
    expect(cleared.serverDisplayName).toBeUndefined();
    expect(cleared.name).toBe("Directory Name");
    const clearAudit = memberAuditChanges(beforeClear, restarted.listStoredMembers());
    expect(clearAudit[0]?.change).toEqual({
      kind: "member-renamed",
      member: { id: target.id, name: "Directory Name" },
      from: "Samuel",
      to: "",
    });
    expect(
      decodeServerAuditLog({
        entries: [{ id: "audit-1", at: "2026-12-28T00:00:00.000Z", actor: null, change: clearAudit[0]?.change }],
      }).entries,
    ).toHaveLength(1);

    await expect(Effect.runPromise(restarted.updateMember(owner.id, { serverDisplayName: "Boss" }))).rejects.toThrow();
    await expect(Effect.runPromise(restarted.updateMember(target.id, { serverDisplayName: "Ab" }))).rejects.toThrow();
    await expect(
      Effect.runPromise(restarted.updateMember(target.id, { serverDisplayName: "A".repeat(21) })),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(restarted.updateMember(target.id, { serverDisplayName: "Sam\u0000" })),
    ).rejects.toThrow();

    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    delete parsed.hosts[0].members[1].serverDisplayName;
    await writeFile(filePath, JSON.stringify(parsed));
    const legacy = new TeamStore(filePath);
    await Effect.runPromise(legacy.initialize());
    expect(legacy.getMember(target.id)?.name).toBe("Directory Name");
    expect(legacy.getMember(target.id)?.serverDisplayName).toBeUndefined();
  });

  it("refuses normal members and admins renaming the owner on team routes", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-route-member-name-"));
    roots.push(root);
    const store = new TeamStore(join(root, "team.json"));
    await Effect.runPromise(store.initialize());
    await Effect.runPromise(
      store.configureWithAccount("Test Server", {
        id: "owner-1",
        email: "op_owner@example.com",
        name: "Owner",
        avatarUrl: null,
      }),
    );
    const adminInvite = await Effect.runPromise(store.createInvite("admin", "op_admin@example.com"));
    await Effect.runPromise(
      store.acceptInviteWithAccount(adminInvite.token, {
        id: "admin-1",
        email: "op_admin@example.com",
        name: "Admin",
        avatarUrl: null,
      }),
    );
    const memberInvite = await Effect.runPromise(store.createInvite("member", "op_user@example.com"));
    await Effect.runPromise(
      store.acceptInviteWithAccount(memberInvite.token, {
        id: "user-1",
        email: "op_user@example.com",
        name: "User",
        avatarUrl: null,
      }),
    );
    const owner = store.listMembers().find((m) => m.role === "owner");
    const admin = store.listMembers().find((m) => m.role === "admin");
    const normal = store.listMembers().find((m) => m.role === "member");
    expect(owner && admin && normal).toBeTruthy();
    if (!owner || !admin || !normal) return;

    const callSet = (actor: TeamMemberSummary, body: unknown) => {
      let captured: unknown;
      return routeMemberDisplayName(
        {
          method: "POST",
          url: new URL(`http://team.local${MEMBER_DISPLAY_NAME_ROUTES.set}`),
          capabilities: new Set([MEMBER_DISPLAY_NAME_CAPABILITY]),
          member: actor,
          request: fakeRequest(MEMBER_DISPLAY_NAME_ROUTES.set, "POST", body),
          json: (_status, payload) => {
            captured = payload;
            return "handled";
          },
        },
        { store, refreshPresence: () => {} },
      ).then(() => captured);
    };

    await expect(callSet(normal, { memberId: admin.id, serverDisplayName: "Other" })).rejects.toThrow();
    await expect(callSet(admin, { memberId: owner.id, serverDisplayName: "Nope" })).rejects.toThrow();
    await expect(callSet(owner, { memberId: owner.id, serverDisplayName: "Nope" })).rejects.toThrow();

    const patchRequest = fakeRequest(`/v1/team/members/${owner.id}`, "PATCH", { serverDisplayName: "Nope" });
    await expect(
      routeTeam(
        {
          method: "PATCH",
          url: new URL(`http://team.local/v1/team/members/${owner.id}`),
          protocol: 10,
          capabilities: new Set([MEMBER_DISPLAY_NAME_CAPABILITY]),
          member: admin,
          token: "tok",
          sessionId: "sess",
          sessionExpiresAt: "2027-12-28T00:00:00.000Z",
          fromChrome: false,
          sentMessage: () => {},
          agentLevel: () => "manage",
          request: patchRequest,
          response: new ServerResponse(patchRequest),
          json: () => "handled",
          empty: () => "handled",
        },
        {
          store,
          getPresence: () => ({ serverId: "s", members: [], updatedAt: new Date().toISOString() }),
          refreshPresence: () => {},
        },
      ),
    ).rejects.toThrow();

    await callSet(admin, { memberId: normal.id, serverDisplayName: "Casey" });
    expect(store.getMember(normal.id)?.name).toBe("Casey");
    await callSet(admin, { memberId: normal.id, serverDisplayName: null });
    expect(store.getMember(normal.id)?.serverDisplayName).toBeUndefined();
  });
});

describe("server member names on the wire", () => {
  const snapshot = {
    serverId: "server-1",
    members: [{ ...memberSummary({ serverDisplayName: "Sammy" }), online: true, typingAgentId: null }],
    updatedAt: "2026-12-28T00:00:00.000Z",
  };

  it("carries the name through the presence event only for a peer that reads it", () => {
    for (const memberDisplayNames of [true, false]) {
      const event = { type: "team-presence", snapshot } as const;
      const sent = encodeTeamProtocolV8BaseCurrentEvent(event, { memberDisplayNames });
      if (!sent) throw new Error("The presence event was not encoded.");
      const frame = createTeamProtocolV8Event(1, JSON.parse(sent), { memberDisplayNames });
      const decoded = decodeTeamProtocolV8CurrentEvent(frame);
      if (decoded.status !== "known" || decoded.event.type !== "team-presence") throw new Error("No presence event.");
      expect(decoded.event.snapshot.members[0]?.serverDisplayName).toBe(memberDisplayNames ? "Sammy" : undefined);
    }
  });

  it("carries the name through the presence response only for a peer that reads it", () => {
    for (const memberDisplayNames of [true, false]) {
      const path = TEAM_API_ROUTES.team.presence;
      const codec = teamHttpCodec(10);
      const encoded = codec.encodeResponse("GET", path, 200, snapshot, { memberDisplayNames });
      const decoded = decodeTeamPresenceSnapshot(codec.decodeResponse("GET", path, 200, JSON.parse(encoded)));
      expect(decoded.members[0]?.serverDisplayName).toBe(memberDisplayNames ? "Sammy" : undefined);

      const overWebRtc = encodeTeamProtocolV8WebRtcHttpResponse("GET", path, 200, JSON.parse(encoded), {
        memberDisplayNames,
      });
      const received = decodeTeamPresenceSnapshot(
        decodeTeamProtocolV10WebRtcHttpResponse("GET", path, 200, overWebRtc),
      );
      expect(received.members[0]?.serverDisplayName).toBe(memberDisplayNames ? "Sammy" : undefined);
    }
  });
});

describe("server member name rules", () => {
  it("refuses email-shaped names and names without a letter or number", () => {
    for (const name of ["sam@example.com", "---"]) expect(validateServerMemberName(name).error).toBe("unsafe");
    expect(validateServerMemberName("Sam 2").error).toBeNull();
  });

  it("changes nothing for a disabled member or a bad name", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-disabled-member-name-"));
    roots.push(root);
    const store = new TeamStore(join(root, "team.json"));
    await Effect.runPromise(store.initialize());
    await Effect.runPromise(
      store.configureWithAccount("Test Server", {
        id: "owner-1",
        email: "op_owner@example.com",
        name: "Owner",
        avatarUrl: null,
      }),
    );
    const invite = await Effect.runPromise(store.createInvite("member", "op_user@example.com"));
    await Effect.runPromise(
      store.acceptInviteWithAccount(invite.token, {
        id: "user-1",
        email: "op_user@example.com",
        name: "User",
        avatarUrl: null,
      }),
    );
    const id = store.listMembers().find((member) => member.role === "member")?.id;
    if (!id) throw new Error("No member.");

    await expect(
      Effect.runPromise(store.updateMember(id, { role: "admin", serverDisplayName: "---" })),
    ).rejects.toThrow();
    expect(store.getMember(id)?.role).toBe("member");

    await Effect.runPromise(store.updateMember(id, { disabled: true }));
    await expect(Effect.runPromise(store.updateMember(id, { serverDisplayName: "Casey" }))).rejects.toThrow();
    expect(store.getMember(id)?.serverDisplayName).toBeUndefined();

    await Effect.runPromise(store.updateMember(id, { disabled: false, serverDisplayName: "Casey" }));
    expect(store.getMember(id)?.serverDisplayName).toBe("Casey");
  });
});
