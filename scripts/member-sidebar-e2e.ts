import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAccessChange, SidebarLayoutAction, SidebarLayoutSnapshot } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_ACCESS_CODECS, AGENT_ACCESS_ROUTES } from "@openbot/contracts/team-protocol/agent-access-v1";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { teamCapabilitiesForProtocol } from "@openbot/contracts/team-protocol/current";
import {
  SIDEBAR_FOLDERS_CAPABILITY,
  SIDEBAR_FOLDERS_ROUTES,
  sidebarFoldersEvent,
} from "@openbot/contracts/team-protocol/sidebar-folders-v1";
import { SIDEBAR_LAYOUT_SYNC_COLLECTION } from "@openbot/contracts/team-protocol/sync-collections";
import { TEAM_PROTOCOL_V8 } from "@openbot/contracts/team-protocol/v8";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { Effect } from "effect";
import { AgentService } from "../src/backend/agent-service";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { SidebarLayoutStore } from "../src/backend/sidebar-layout-store";
import { decodeSidebarLayoutSnapshot } from "../src/main/remote-agent-decoding";
import { stubElectron } from "./electron-stub";
import { idleAgentBrowser, idleTeamBrowser } from "./provider-fakes/host";
import {
  createTeamApiCall,
  login,
  nextMessage,
  openEventScope,
  record,
  stopTeamApiHost,
  text,
} from "./team-api-test-client";

const HOST_VERSION = "0.0.0-e2e";
const OWNER = { username: "owner-user", password: "owner-password-123" };
const MEMBER = { username: "member-user", password: "member-password-123" };
const PEER = { username: "peer-user", password: "peer-password-123" };
const TIMEOUT_MS = 10_000;

stubElectron("member-sidebar-electron-boundary", HOST_VERSION);

const { TeamApiServer } = await import("../src/main/team-api-server");
const { AGENT_ACCESS_FILE, AgentAccessStore } = await import("../src/main/agent-access-store");
const { TeamStore } = await import("../src/main/team-store");

const root = await mkdtemp(join(tmpdir(), "openbot-member-sidebar-"));
const userData = join(root, "user-data");
const home = join(root, "home");

const sockets: WebSocket[] = [];
let database: OpenBotDatabase | null = null;
let agents: AgentService | null = null;
let server: InstanceType<typeof TeamApiServer> | null = null;

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}.`)), TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function assertAbsentFromWire(value: unknown, forbidden: readonly string[], label: string): void {
  const wire = JSON.stringify(value);
  for (const token of forbidden) {
    assert.ok(!wire.includes(token), `${label} leaked "${token}": ${wire}`);
  }
}

function sectionIdByName(layout: SidebarLayoutSnapshot, name: string): string {
  const section = layout.sections.find((candidate) => candidate.name === name);
  assert.ok(section, `Missing section "${name}" in ${JSON.stringify(layout.sections)}.`);
  return section.id;
}

function sectionNames(layout: SidebarLayoutSnapshot): string[] {
  return layout.sections.map((section) => section.name).sort();
}

function orderedSectionNames(layout: SidebarLayoutSnapshot): string[] {
  const names = new Map(layout.sections.map((section) => [section.id, section.name]));
  return layout.order.map((id) => names.get(id) ?? id);
}

try {
  database = new OpenBotDatabase(userData);
  const agentStore = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
  const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  const team = new TeamStore(join(userData, "openbot-team-server-v2.json"));
  const access = new AgentAccessStore(join(userData, AGENT_ACCESS_FILE));
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(agentStore.initialize());
  await runCauseEffect(mailbox.initialize());
  await runCauseEffect(team.initialize());
  assert.equal(await runCauseEffect(access.load()), true);
  await runCauseEffect(team.configure("E2E Host", OWNER.username, OWNER.password));

  const agentService = new AgentService({
    store: agentStore,
    mailbox,
    browser: idleAgentBrowser,
    sidebarLayout: sidebar,
  });
  agents = agentService;

  const serverInstance = new TeamApiServer({
    store: team,
    agents: agentService,
    mailbox,
    channels: agentService.channels,
    browser: idleTeamBrowser,
    sidebarLayout: sidebar,
    appVersion: HOST_VERSION,
    hiddenAgents: agentService,
    agentAccess: access,
  });
  server = serverInstance;
  const port = await Effect.runPromise(serverInstance.start());
  const call = createTeamApiCall({ port: () => port, version: HOST_VERSION, protocol: TEAM_PROTOCOL_V10 });

  const ownerToken = await login(call, OWNER);
  const memberInvite = await runCauseEffect(team.createInvite("member"));
  const acceptMember = await call("POST", TEAM_API_ROUTES.join.server, {
    body: { inviteToken: memberInvite.token, ...MEMBER },
  });
  assert.equal(acceptMember.status, 201);
  const memberToken = text(record(acceptMember.body, "member accept").sessionToken, "member token");

  const peerInvite = await runCauseEffect(team.createInvite("member"));
  const acceptPeer = await call("POST", TEAM_API_ROUTES.join.server, {
    body: { inviteToken: peerInvite.token, ...PEER },
  });
  assert.equal(acceptPeer.status, 201);
  const peerToken = text(record(acceptPeer.body, "peer accept").sessionToken, "peer token");

  const makeAgent = (name: string) =>
    runCauseEffect(
      agentService.createAgentProfile({
        name,
        description: name,
        avatarSeed: name.toLowerCase().replaceAll(" ", "-"),
        avatarHue: null,
      }),
    );

  const hiddenBot = await makeAgent("Hidden Bot");
  const sharedBot = await makeAgent("Shared Bot");
  const toggleBot = await makeAgent("Toggle Bot");
  const channelBot = await makeAgent("Channel Bot");

  const saveChannel = async (channelId: string, name: string, memberIds: string[], update = false) => {
    const res = await call("POST", CHANNEL_ROUTES.command, {
      token: ownerToken,
      body: {
        type: "save",
        operationId: randomUUID(),
        channelId,
        ...(update ? { update: true } : {}),
        draft: {
          name,
          title: "",
          instructions: "",
          members: memberIds.map((agentId) => ({ agentId })),
          leadAgentId: memberIds[0] ?? null,
        },
      },
    });
    assert.equal(res.status, 200, `saveChannel ${name} failed: ${JSON.stringify(res.body)}`);
    return channelId;
  };

  const hiddenChannelId = await saveChannel(randomUUID(), "Hidden Channel", [hiddenBot.id]);
  const sharedChannelId = await saveChannel(randomUUID(), "Shared Channel", [hiddenBot.id, channelBot.id]);

  const setLevels = async (levels: AgentAccessChange["everyone"]) => {
    const codec = AGENT_ACCESS_CODECS.get(AGENT_ACCESS_ROUTES.set);
    assert.ok(codec);
    const current = await call("POST", AGENT_ACCESS_ROUTES.read, { token: ownerToken, body: {} });
    const revision = Number(record(current.body, "access").revision);
    const body: AgentAccessChange = { revision, everyone: levels, roles: [] };
    codec.request(body);
    const res = await call("POST", AGENT_ACCESS_ROUTES.set, { token: ownerToken, body });
    assert.equal(res.status, 200);
  };

  await setLevels({
    [hiddenBot.id]: "none",
    [sharedBot.id]: "chat",
    [toggleBot.id]: "chat",
    [channelBot.id]: "chat",
  });

  const ownerMutate = async (action: SidebarLayoutAction): Promise<SidebarLayoutSnapshot> => {
    const res = await call("POST", SIDEBAR_FOLDERS_ROUTES.actions, { token: ownerToken, body: action });
    assert.equal(res.status, 200, `owner action ${action.type} failed: ${JSON.stringify(res.body)}`);
    return decodeSidebarLayoutSnapshot(res.body);
  };
  const memberMutate = async (action: SidebarLayoutAction, legacy = false) =>
    call("POST", legacy ? TEAM_API_ROUTES.sidebarLayout.actions : SIDEBAR_FOLDERS_ROUTES.actions, {
      token: memberToken,
      body: action,
    });
  const readFolders = async (token: string): Promise<SidebarLayoutSnapshot> => {
    const res = await call("POST", SIDEBAR_FOLDERS_ROUTES.read, { token, body: {} });
    assert.equal(res.status, 200);
    return decodeSidebarLayoutSnapshot(res.body);
  };
  const readLegacy = async (token: string): Promise<SidebarLayoutSnapshot> => {
    const res = await call("GET", TEAM_API_ROUTES.sidebarLayout.state, { token });
    assert.equal(res.status, 200);
    return decodeSidebarLayoutSnapshot(res.body);
  };

  await ownerMutate({ type: "create", name: "Private" });
  await ownerMutate({ type: "create", name: "Empty Admin" });
  await ownerMutate({ type: "create", name: "Mixed" });
  await ownerMutate({ type: "create", name: "Visible A" });
  await ownerMutate({ type: "create", name: "Hidden Mid" });
  await ownerMutate({ type: "create", name: "Visible B" });
  await ownerMutate({ type: "create", name: "Outer" });
  const initialOwner = await readFolders(ownerToken);

  const privateId = sectionIdByName(initialOwner, "Private");
  const emptyAdminId = sectionIdByName(initialOwner, "Empty Admin");
  const mixedId = sectionIdByName(initialOwner, "Mixed");
  const visibleAId = sectionIdByName(initialOwner, "Visible A");
  const hiddenMidId = sectionIdByName(initialOwner, "Hidden Mid");
  const visibleBId = sectionIdByName(initialOwner, "Visible B");
  const outerId = sectionIdByName(initialOwner, "Outer");

  await ownerMutate({ type: "create", name: "Outer Hidden Child", parentId: outerId });
  await ownerMutate({ type: "create", name: "Outer Open Child", parentId: outerId });
  const withChildren = await readFolders(ownerToken);
  const outerHiddenChildId = sectionIdByName(withChildren, "Outer Hidden Child");
  const outerOpenChildId = sectionIdByName(withChildren, "Outer Open Child");

  const privateChildOwner = await ownerMutate({
    type: "create",
    name: "Hidden Only Child",
    parentId: outerHiddenChildId,
  });
  const hiddenOnlyChildId = sectionIdByName(privateChildOwner, "Hidden Only Child");
  await ownerMutate({ type: "create", name: "Deep Visible", parentId: outerOpenChildId });
  const withDeep = await readFolders(ownerToken);
  const deepVisibleId = sectionIdByName(withDeep, "Deep Visible");

  const hiddenOnlyRes = await ownerMutate({ type: "create", name: "Private Cats" });
  const privateCatsId = sectionIdByName(hiddenOnlyRes, "Private Cats");

  await ownerMutate({ type: "assign", agentId: hiddenBot.id, sectionId: privateCatsId });
  await ownerMutate({ type: "assign", agentId: hiddenChannelId, sectionId: privateId });
  await ownerMutate({ type: "assign", agentId: sharedBot.id, sectionId: mixedId });
  await ownerMutate({ type: "assign", agentId: channelBot.id, sectionId: visibleAId });
  await ownerMutate({ type: "assign", agentId: toggleBot.id, sectionId: visibleBId });
  await ownerMutate({ type: "assign", agentId: sharedChannelId, sectionId: deepVisibleId });
  await ownerMutate({ type: "move-agent", agentId: hiddenBot.id, sectionId: privateCatsId, beforeAgentId: null });
  await ownerMutate({ type: "move-agent", agentId: hiddenChannelId, sectionId: privateId, beforeAgentId: null });
  await ownerMutate({ type: "move-agent", agentId: sharedBot.id, sectionId: mixedId, beforeAgentId: null });

  const forbidden = [
    "Private",
    privateId,
    "Empty Admin",
    emptyAdminId,
    "Hidden Mid",
    hiddenMidId,
    "Private Cats",
    privateCatsId,
    "Outer Hidden Child",
    outerHiddenChildId,
    "Hidden Only Child",
    hiddenOnlyChildId,
    hiddenBot.id,
    hiddenChannelId,
  ];

  const v10Caps = teamCapabilitiesForProtocol(TEAM_PROTOCOL_V10);
  const legacyCaps = teamCapabilitiesForProtocol(TEAM_PROTOCOL_V8).filter((cap) => cap !== SIDEBAR_FOLDERS_CAPABILITY);

  const memberFolderSocket = await openEventScope(port, memberToken, v10Caps);
  sockets.push(memberFolderSocket);
  const memberLegacySocket = await openEventScope(port, memberToken, legacyCaps);
  sockets.push(memberLegacySocket);
  const peerSocket = await openEventScope(port, peerToken, v10Caps);
  sockets.push(peerSocket);

  const syncInitialPromise = withTimeout(
    nextMessage(memberFolderSocket, (value) =>
      isDynamicRecord(value) &&
      value.type === "sync-changes" &&
      value.collection === SIDEBAR_LAYOUT_SYNC_COLLECTION.name
        ? value
        : null,
    ),
    "initial sync snapshot",
  );
  memberFolderSocket.send(
    JSON.stringify({
      type: "sync-subscribe",
      collection: SIDEBAR_LAYOUT_SYNC_COLLECTION.name,
      have: [],
      more: false,
    }),
  );
  const syncInitial = await syncInitialPromise;
  const syncUpserts = syncInitial.upserts;
  assert.ok(Array.isArray(syncUpserts) && syncUpserts.length === 1);
  const syncRow = record(syncUpserts[0], "sync row");
  const syncValue = record(syncRow.value, "sync value");
  const syncLayout = decodeSidebarLayoutSnapshot("body" in syncValue ? syncValue.body : syncValue);
  assertAbsentFromWire(syncInitial, forbidden, "initial sync");
  assert.deepEqual(sectionNames(syncLayout), [
    "Deep Visible",
    "Mixed",
    "Outer",
    "Outer Open Child",
    "Visible A",
    "Visible B",
  ]);

  const memberFolders = await readFolders(memberToken);
  assertAbsentFromWire(memberFolders, forbidden, "folders read");
  assert.deepEqual(sectionNames(memberFolders), sectionNames(syncLayout));
  assert.equal(memberFolders.agentAssignments[hiddenBot.id], undefined);
  assert.equal(memberFolders.agentAssignments[hiddenChannelId], undefined);
  assert.equal(memberFolders.agentAssignments[sharedBot.id], mixedId);
  assert.equal(memberFolders.agentAssignments[sharedChannelId], deepVisibleId);
  assert.ok(!memberFolders.agentOrder.includes(hiddenBot.id));
  assert.ok(!memberFolders.agentOrder.includes(hiddenChannelId));

  const memberLegacy = await readLegacy(memberToken);
  assertAbsentFromWire(memberLegacy, forbidden, "legacy read");
  assert.deepEqual(sectionNames(memberLegacy), sectionNames(memberFolders));
  assert.deepEqual(memberLegacy.order, memberFolders.order);
  assert.deepEqual(memberLegacy.agentAssignments, memberFolders.agentAssignments);
  assert.deepEqual(memberLegacy.agentOrder, memberFolders.agentOrder);
  assert.ok(memberFolders.agentOrder.includes(sharedBot.id));
  assert.ok(memberLegacy.sections.every((section) => section.parentId === undefined));
  assert.ok(
    memberFolders.sections.some((section) => section.name === "Outer Open Child" && section.parentId === outerId),
  );
  assert.ok(
    memberFolders.sections.some((section) => section.name === "Deep Visible" && section.parentId === outerOpenChildId),
  );

  const ownerView = await readFolders(ownerToken);
  assert.ok(ownerView.sections.some((section) => section.id === emptyAdminId));
  assert.ok(ownerView.sections.some((section) => section.id === privateId));
  assert.ok(ownerView.sections.some((section) => section.id === outerHiddenChildId));
  assert.equal(ownerView.agentAssignments[hiddenBot.id], privateCatsId);
  assert.equal(ownerView.agentAssignments[hiddenChannelId], privateId);

  const nextFolderEvent = () =>
    withTimeout(
      nextMessage(memberFolderSocket, (value) => sidebarFoldersEvent(value)),
      "sidebar-folders-changed",
    );
  const nextLegacyEvent = () =>
    withTimeout(
      nextMessage(memberLegacySocket, (value) =>
        isDynamicRecord(value) && value.type === "sidebar-layout-changed" ? value : null,
      ),
      "sidebar-layout-changed",
    );
  const nextSyncUpdate = () =>
    withTimeout(
      nextMessage(memberFolderSocket, (value) =>
        isDynamicRecord(value) &&
        value.type === "sync-changes" &&
        value.collection === SIDEBAR_LAYOUT_SYNC_COLLECTION.name
          ? value
          : null,
      ),
      "sync update",
    );

  const revealFolders = nextFolderEvent();
  const revealLegacy = nextLegacyEvent();
  const revealSync = nextSyncUpdate();
  await setLevels({
    [hiddenBot.id]: "chat",
    [sharedBot.id]: "chat",
    [toggleBot.id]: "chat",
    [channelBot.id]: "chat",
  });
  const [revealedFolderEvent, revealedLegacyEvent, revealedSync] = await Promise.all([
    revealFolders,
    revealLegacy,
    revealSync,
  ]);
  assert.ok(revealedFolderEvent.layout.sections.some((section) => section.id === privateCatsId));
  assert.ok(revealedFolderEvent.layout.sections.some((section) => section.id === privateId));
  const revealedLegacyLayout = decodeSidebarLayoutSnapshot(revealedLegacyEvent.layout);
  assert.ok(revealedLegacyLayout.sections.some((section) => section.id === privateId));
  assert.ok(JSON.stringify(revealedSync).includes(privateId));

  const hideFolders = nextFolderEvent();
  const hideSync = nextSyncUpdate();
  await setLevels({
    [hiddenBot.id]: "none",
    [sharedBot.id]: "chat",
    [toggleBot.id]: "chat",
    [channelBot.id]: "chat",
  });
  const [hiddenFolderEvent, hiddenSync] = await Promise.all([hideFolders, hideSync]);
  assertAbsentFromWire(hiddenFolderEvent, forbidden, "revoked sidebar-folders-changed");
  assertAbsentFromWire(hiddenSync, forbidden, "revoked sync");

  const hideAgentEvent = nextFolderEvent();
  await runCauseEffect(agents.setAgentHidden({ agentId: toggleBot.id, hidden: true }));
  const afterHideAgent = await hideAgentEvent;
  assert.ok(!afterHideAgent.layout.sections.some((section) => section.id === visibleBId));
  assertAbsentFromWire(afterHideAgent, forbidden, "hidden-agent event");

  const showAgentEvent = nextFolderEvent();
  await runCauseEffect(agents.setAgentHidden({ agentId: toggleBot.id, hidden: false }));
  const afterShowAgent = await showAgentEvent;
  assert.ok(afterShowAgent.layout.sections.some((section) => section.id === visibleBId));

  const channelRevealEvent = nextFolderEvent();
  await saveChannel(hiddenChannelId, "Hidden Channel", [hiddenBot.id, channelBot.id], true);
  const afterChannelReveal = await channelRevealEvent;
  assert.ok(afterChannelReveal.layout.sections.some((section) => section.id === privateId));

  const channelHideEvent = nextFolderEvent();
  await saveChannel(hiddenChannelId, "Hidden Channel", [hiddenBot.id], true);
  const afterChannelHide = await channelHideEvent;
  assertAbsentFromWire(afterChannelHide, forbidden, "channel hide event");

  const ownerBeforeMove = await readFolders(ownerToken);
  const hiddenIds = [privateId, emptyAdminId, hiddenMidId, privateCatsId, outerHiddenChildId, hiddenOnlyChildId];
  const hiddenOrderBefore = ownerBeforeMove.order.filter((id) => hiddenIds.includes(id));
  const memberBeforeMove = await readFolders(memberToken);
  const mixedPos = memberBeforeMove.order.indexOf(mixedId);
  const visibleBPos = memberBeforeMove.order.indexOf(visibleBId);
  assert.ok(mixedPos >= 0 && visibleBPos > mixedPos);

  const moveReply = await memberMutate({
    type: "move",
    sectionId: visibleBId,
    direction: "up",
    steps: visibleBPos - mixedPos,
  });
  assert.equal(moveReply.status, 200);
  assertAbsentFromWire(moveReply.body, forbidden, "move reply");
  const movedLayout = decodeSidebarLayoutSnapshot(moveReply.body);
  assert.ok(movedLayout.order.indexOf(visibleBId) < movedLayout.order.indexOf(mixedId));

  const ownerAfterMove = await readFolders(ownerToken);
  const hiddenOrderAfter = ownerAfterMove.order.filter((id) => hiddenIds.includes(id));
  assert.deepEqual(hiddenOrderAfter, hiddenOrderBefore);

  const legacyMoveReply = await memberMutate(
    { type: "move", sectionId: visibleBId, direction: "down", steps: 10 },
    true,
  );
  assert.equal(legacyMoveReply.status, 200);
  assertAbsentFromWire(legacyMoveReply.body, forbidden, "legacy move reply");

  const mixedChildOwner = await ownerMutate({ type: "create", name: "Hidden Child", parentId: mixedId });
  const hiddenChildId = sectionIdByName(mixedChildOwner, "Hidden Child");
  await ownerMutate({ type: "assign", agentId: hiddenBot.id, sectionId: hiddenChildId });
  assert.equal((await memberMutate({ type: "delete", sectionId: mixedId })).status, 403);
  assert.equal((await memberMutate({ type: "delete", sectionId: outerId })).status, 403);
  assert.equal((await memberMutate({ type: "delete", sectionId: privateId })).status, 404);
  assert.equal((await memberMutate({ type: "rename", sectionId: privateId, name: "Renamed" })).status, 404);
  assert.equal(
    (await memberMutate({ type: "nest", sectionId: visibleBId, parentId: privateId, beforeSectionId: null })).status,
    404,
  );
  assert.equal(
    (await memberMutate({ type: "nest", sectionId: visibleBId, parentId: null, beforeSectionId: privateId })).status,
    404,
  );
  assert.equal((await memberMutate({ type: "assign", agentId: hiddenBot.id, sectionId: visibleBId })).status, 404);
  assert.equal((await memberMutate({ type: "assign", agentId: hiddenChannelId, sectionId: visibleBId })).status, 404);
  assert.equal((await memberMutate({ type: "assign", agentId: sharedBot.id, sectionId: privateId })).status, 404);
  assert.equal(
    (
      await memberMutate({
        type: "move-agent",
        agentId: sharedBot.id,
        sectionId: visibleBId,
        beforeAgentId: hiddenBot.id,
      })
    ).status,
    404,
  );

  const createReply = await memberMutate({ type: "create", name: "Member Own" });
  assert.equal(createReply.status, 200);
  assertAbsentFromWire(createReply.body, [...forbidden, "Hidden Child", hiddenChildId], "create reply");
  const createdLayout = decodeSidebarLayoutSnapshot(createReply.body);
  const memberOwnId = sectionIdByName(createdLayout, "Member Own");

  const peerLayout = await readFolders(peerToken);
  assertAbsentFromWire(
    peerLayout,
    [...forbidden, "Hidden Child", hiddenChildId, "Member Own", memberOwnId],
    "peer layout",
  );

  const ownerWithMemberOwn = await readFolders(ownerToken);
  assert.ok(ownerWithMemberOwn.sections.some((section) => section.id === memberOwnId));

  const reloaded = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
  await runCauseEffect(reloaded.initialize());
  const memberRecord = team.listMembers().find((member) => member.username === MEMBER.username);
  assert.ok(memberRecord);
  assert.ok(reloaded.sectionsCreatedBy(memberRecord.id).has(memberOwnId));

  await ownerMutate({ type: "assign", agentId: hiddenBot.id, sectionId: memberOwnId });
  const afterHiddenIntoOwn = await readFolders(memberToken);
  assertAbsentFromWire(
    afterHiddenIntoOwn,
    [...forbidden, "Hidden Child", hiddenChildId, "Member Own", memberOwnId],
    "own category with hidden agent",
  );

  process.stdout.write(
    `${JSON.stringify({
      passed: true,
      ownerSections: orderedSectionNames(ownerWithMemberOwn).length,
      memberSections: sectionNames(memberFolders),
    })}\n`,
  );
} finally {
  for (const socket of sockets) socket.close();
  if (server && agents && database) {
    await stopTeamApiHost({ server, agents, database });
  }
  await rm(root, { recursive: true, force: true });
}
