import { createHash } from "node:crypto";
import type {
  AgentPlacement,
  AgentSummary,
  Channel,
  ChannelRoutine,
  CustomAgentSummary,
  CustomProviderSummary,
  EventRoutine,
  EventRoutineOwner,
  McpServerConfig,
  Routine,
  RoutineFlowLink,
  RoutineFlowPosition,
  SidebarLayoutSnapshot,
} from "@openbot/contracts/ipc";
import { withoutMcpAccountFragment } from "@openbot/contracts/mcp-accounts";
import { redactSecretsIgnoringShortSavedValues, toSecretSafeValueIgnoringShortSavedValues } from "@openbot/logging";
import { type ConfigJson, PREFERENCE_DOCUMENTS, scrubValue, shapePreferenceDocument } from "./config-sync-preferences";
import type { TransferServerPreferences } from "./instance-transfer-server-preferences";
import { createRedaction } from "./instance-transfer-service";
import { exportWorkflows, type StoredTransferWorkflow } from "./instance-transfer-workflows";

export const CONFIG_SYNC_FORMAT = "openbot-config-sync";
export const CONFIG_SYNC_VERSION = 1;
export const CONFIG_SYNC_AREA = "settings";
export const CONFIG_SYNC_MANIFEST = "manifest.json";
export const CONFIG_SYNC_FILE_LIMIT = 400;
export const CONFIG_SYNC_FILE_BYTES = 256 * 1024;

export interface ConfigSnapshotSource {
  serverPreferences(): TransferServerPreferences;
  agents(): readonly AgentSummary[];
  routines(agentId: string): readonly Routine[];
  channels(): readonly Channel[];
  channelRoutines(channelId: string): readonly ChannelRoutine[];
  mcpServers(): readonly McpServerConfig[];
  listedMcpServers(): readonly { name: string; url: string }[];
  customProviders(): readonly CustomProviderSummary[];
  customAgents(): Promise<readonly CustomAgentSummary[]>;
  sidebar(): SidebarLayoutSnapshot;
  routineFlowCanvas(agentId: string): Promise<RoutineFlowShape>;
  reportingLines(): readonly { agentId: string; placement: AgentPlacement }[];
  agentSkillIds(agentId: string): Promise<readonly string[]>;
  agentInstructions(agentId: string): Promise<string | null>;
  webhookRoutines(owner: EventRoutineOwner): Promise<readonly EventRoutine[]>;
  preferenceDocument(name: string): Promise<ConfigJson>;
  themes(): Promise<readonly { id: string; value: ConfigJson }[]>;
  workflows(): Promise<readonly StoredTransferWorkflow[]>;
}

export interface RoutineFlowShape {
  links: readonly RoutineFlowLink[];
  positions: readonly RoutineFlowPosition[];
  placedAgentIds: readonly string[];
}

export interface ConfigSnapshotFile {
  path: string;
  content: string;
  sha256: string;
}

export interface ConfigSnapshot {
  files: ConfigSnapshotFile[];
  hash: string;
  blocked: string[];
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function canonical(value: unknown): Json {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") return value;
  return null;
}

const LIMIT_NUMBER = String.raw`(?:\d{1,3}(?:[_,]\d{3}){1,2}|\d{1,8})[km]?`;
const TOKEN_LIMIT_NAME = new RegExp(
  "((?:max|min|budget|context|input|output|completion|prompt|total|thinking|reasoning)[_-]?(?:(?:input|output|completion|prompt|context|thinking|new)[_-]?)?)token(s|[_-]?(?:limit|budget))" +
    String.raw`(?=["'\x60]?[ \t]*[:=][ \t]*(?:(["'\x60])${LIMIT_NUMBER}\3|${LIMIT_NUMBER}(?=$|[\s,;)}\]]|\.(?:\s|$)|["'\x60](?:$|[\s,;.:)}\]]))))`,
  "giu",
);

function textForm(value: Json, parent = ""): Json {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value.replace(TOKEN_LIMIT_NAME, "$1size$2");
  if (Array.isArray(value)) return value.map((item) => textForm(item, parent));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const isSize = key === "tokens" && parent === "contextCompactionSizes";
      const name = isSize && (item === null || typeof item === "number") ? "size" : key;
      return [name, textForm(item, key)];
    }),
  );
}

const HIDDEN_PAIR_HINT =
  /header|\b(?:name|key)\b["']?\s*[:=]\s*["'`][^"'`]*(?:token|secret|passw|api.?key|auth|cookie|credential)/iu;

function hasUnreadHeaders(value: Json): boolean {
  if (typeof value === "string")
    return HIDDEN_PAIR_HINT.test(value) && redactSecretsIgnoringShortSavedValues(value) !== value;
  if (value === null || typeof value !== "object") return false;
  return Object.values(value).some(hasUnreadHeaders);
}

function looksSecret(value: Json): boolean {
  const checked = textForm(value);
  return (
    JSON.stringify(toSecretSafeValueIgnoringShortSavedValues(checked)) !== JSON.stringify(checked) ||
    hasUnreadHeaders(checked)
  );
}

export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function safeName(id: string): string {
  return /^[A-Za-z0-9_-]{1,128}$/u.test(id) ? id : sha256(id).slice(0, 32);
}

function byId<T extends { id: string }>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

function routineDefinition(routine: Routine | ChannelRoutine) {
  return {
    id: routine.id,
    name: routine.name,
    instruction: routine.instruction,
    active: routine.active,
    timezone: routine.timezone,
    schedule: routine.trigger,
    limitPolicy: routine.limitPolicy,
    missedPolicy: routine.missedPolicy,
    runIn: "runIn" in routine ? routine.runIn : undefined,
    checkScript: routine.checkScript,
  };
}

export const INSTRUCTIONS_LIMIT = 100_000;

function webhookDefinition(routine: EventRoutine) {
  if (routine.trigger.kind !== "webhook") return [];
  return [
    scrubValue({
      id: routine.id,
      name: routine.name,
      instruction: routine.instruction,
      active: routine.active,
      timezone: routine.timezone,
      eventType: routine.trigger.eventType,
      filters: routine.trigger.filters,
      limitPolicy: routine.limitPolicy,
      missedPolicy: routine.missedPolicy,
      runIn: routine.runIn,
    }),
  ];
}

async function webhooks(source: ConfigSnapshotSource, owner: EventRoutineOwner) {
  const routines = await source.webhookRoutines(owner);
  return [...routines]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .flatMap(webhookDefinition);
}

async function instructionsOf(source: ConfigSnapshotSource, agentId: string) {
  const text = await source.agentInstructions(agentId);
  if (!text) return { instructions: null, instructionsOmitted: null };
  if (text.length > INSTRUCTIONS_LIMIT)
    throw new Error(`Agent instructions exceed size limit (${INSTRUCTIONS_LIMIT} chars) for ${agentId}.`);
  if (looksSecret(text)) return { instructions: null, instructionsOmitted: "secret-like" };
  return { instructions: text, instructionsOmitted: null };
}

function agentDefinition(
  agent: AgentSummary,
  routines: readonly Routine[],
  flow: RoutineFlowShape,
  extra: {
    placement: AgentPlacement;
    skillIds: readonly string[];
    webhookRoutines: readonly unknown[];
    instructions: { instructions: string | null; instructionsOmitted: string | null };
  },
) {
  return {
    id: agent.id,
    name: agent.name,
    title: agent.title,
    description: agent.description,
    notifications: agent.notifications,
    provider: agent.provider,
    model: agent.model,
    reasoningEffort: agent.reasoningEffort,
    sessionSettingOverrides: scrubValue(agent.sessionSettingOverrides),
    sessionSettingResets: agent.sessionSettingResets ? [...agent.sessionSettingResets].sort() : undefined,
    access: agent.access,
    additionalFolders: agent.additionalFolders,
    excludedFolders: agent.excludedFolders,
    reportsTo: extra.placement,
    providerAccountId: agent.providerAccountId,
    pinnedAccountId: agent.pinnedAccountId,
    hidden: agent.hiddenAt !== undefined,
    marketplaceSource: agent.marketplaceSource,
    skillIds: [...extra.skillIds].sort(),
    ...extra.instructions,
    webhookRoutines: extra.webhookRoutines,
    computerUse: agent.computerUse,
    memory: agent.memory,
    memorySource: agent.memorySource,
    allowAutomation: agent.allowAutomation,
    allowNewChat: agent.allowNewChat,
    quickAcknowledgement: agent.quickAcknowledgement,
    ownBrowserSession: agent.ownBrowserSession,
    fastMode: agent.fastMode,
    ultrafast: agent.ultrafast,
    busyMessageMode: agent.busyMessageMode,
    taskLimit: agent.taskLimit,
    backupModels: agent.backupModels,
    usageLimitReturn: agent.usageLimitReturn,
    avatarSeed: agent.avatarSeed,
    avatarHue: agent.avatarHue,
    avatarColor: agent.avatarColor,
    chatColor: agent.chatColor,
    liveVoice: agent.liveVoice,
    spokenVoice: agent.spokenVoice,
    routines: byId(routines).map(routineDefinition),
    routineFlows: byId(flow.links).map(({ id, routineId, fromAgentId, toAgentId, instruction }) => ({
      id,
      routineId,
      fromAgentId,
      toAgentId,
      instruction,
    })),
    routineFlowPositions: [...flow.positions]
      .sort((left, right) => (left.nodeKey < right.nodeKey ? -1 : left.nodeKey > right.nodeKey ? 1 : 0))
      .map(({ nodeKey, x, y }) => ({ nodeKey, x, y })),
    placedAgentIds: [...flow.placedAgentIds].sort(),
  };
}

function channelDefinition(channel: Channel, routines: readonly ChannelRoutine[], webhookRoutines: readonly unknown[]) {
  return {
    id: channel.id,
    name: channel.name,
    title: channel.title,
    instructions: channel.instructions,
    members: channel.members,
    leadAgentId: channel.leadAgentId,
    isolated: channel.isolated,
    browser: channel.browser,
    folders: channel.folders ? [...channel.folders].sort() : undefined,
    icon: channel.icon,
    archived: channel.archived,
    routines: byId(routines).map(routineDefinition),
    webhookRoutines,
  };
}

function integrations(source: ConfigSnapshotSource, agents: readonly CustomAgentSummary[]) {
  const redact = createRedaction();
  const listed = source.listedMcpServers();
  const isListed = (url: string): boolean => {
    const address = withoutMcpAccountFragment(url);
    return address !== "" && listed.some((server) => server.url === address);
  };
  return {
    mcpServers: [...source.mcpServers()]
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      .map((server) => ({
        name: server.name,
        transport: server.transport,
        enabled: server.enabled,
        command: server.command,
        args: redact.args(server.name, server.args),
        url: isListed(server.url) ? server.url : redact.origin(server.name, server.url),
        envNames: server.env.map(({ key }) => key).sort(),
        envPassthrough: [...server.envPassthrough].sort(),
        headerNames: server.headers.map(({ key }) => key).sort(),
      })),
    customProviders: byId(source.customProviders()).map((provider) => ({
      id: provider.id,
      name: provider.name,
      baseUrl: redact.url(provider.name, provider.baseUrl),
      needsApiKey: provider.hasApiKey,
      headerNames: [...(provider.headerNames ?? [])].sort(),
      harness: provider.harness,
      models: provider.models,
    })),
    customAgents: byId(agents).map((agent) => ({
      id: agent.id,
      name: agent.name,
      command: agent.command,
      args: redact.args(agent.name, agent.args),
      envNames: [...agent.envNames].sort(),
    })),
  };
}

function shapeServerPreferences(preferences: TransferServerPreferences) {
  const { googleAppsUsage, ...rest } = preferences;
  return {
    ...rest,
    ...(googleAppsUsage !== undefined ? { googleAppsUsage: { limitCredits: googleAppsUsage.limitCredits } } : {}),
  };
}

export async function buildConfigSnapshot(source: ConfigSnapshotSource): Promise<ConfigSnapshot> {
  const files = new Map<string, unknown>();
  files.set("server-preferences.json", shapeServerPreferences(source.serverPreferences()));
  const agents = byId(source.agents());
  const lines = new Map(source.reportingLines().map(({ agentId, placement }) => [agentId, placement]));
  for (const agent of agents) {
    const flow = await source.routineFlowCanvas(agent.id);
    files.set(
      `agents/${safeName(agent.id)}.json`,
      agentDefinition(agent, source.routines(agent.id), flow, {
        placement: lines.get(agent.id) ?? { kind: "unplaced" },
        skillIds: await source.agentSkillIds(agent.id),
        webhookRoutines: await webhooks(source, { kind: "agent", id: agent.id }),
        instructions: await instructionsOf(source, agent.id),
      }),
    );
  }
  const channels = byId(source.channels());
  for (const channel of channels)
    files.set(
      `channels/${safeName(channel.id)}.json`,
      channelDefinition(
        channel,
        source.channelRoutines(channel.id),
        await webhooks(source, { kind: "channel", id: channel.id }),
      ),
    );
  files.set("integrations.json", integrations(source, await source.customAgents()));
  const layout = source.sidebar();
  files.set("sidebar.json", {
    sections: layout.sections,
    order: layout.order,
    agentAssignments: layout.agentAssignments,
    agentOrder: layout.agentOrder,
  });
  const identity = (items: readonly { id: string }[]) => new Map(items.map(({ id }) => [id, id]));
  const stored = await source.workflows();
  files.set("workflows.json", {
    workflows: scrubValue(exportWorkflows(stored, identity(agents), identity(channels), [])),
  });
  for (const document of PREFERENCE_DOCUMENTS) {
    const value = await source.preferenceDocument(document.name);
    if (value === null || value === undefined) continue;
    files.set(
      `${document.scope === "desktop" ? "desktop" : "preferences"}/${document.name}.json`,
      shapePreferenceDocument(document.name, value),
    );
  }
  const themes = await source.themes();
  if (themes.length > 0)
    files.set("desktop/themes.json", {
      themes: [...themes]
        .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .map(({ id, value }) => ({ id, palette: scrubValue(value) })),
    });

  const rendered = [...files]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, value]) => {
      const content = canonicalJson(value);
      return { path, content, sha256: sha256(content) };
    });
  const oversized = rendered.find((file) => Buffer.byteLength(file.content, "utf8") > CONFIG_SYNC_FILE_BYTES);
  if (oversized) throw new Error(`Snapshot file exceeds size limit: ${oversized.path}`);
  const blocked = rendered.filter((file) => looksSecret(JSON.parse(file.content))).map((file) => file.path);
  const manifest = canonicalJson({
    format: CONFIG_SYNC_FORMAT,
    version: CONFIG_SYNC_VERSION,
    files: rendered.map(({ path, sha256: digest }) => ({ path, sha256: digest })),
  });
  const all = [...rendered, { path: CONFIG_SYNC_MANIFEST, content: manifest, sha256: sha256(manifest) }];
  if (all.length > CONFIG_SYNC_FILE_LIMIT)
    throw new Error(`Snapshot file count exceeds limit (${CONFIG_SYNC_FILE_LIMIT}).`);
  return {
    files: all,
    hash: sha256(manifest),
    blocked,
  };
}
