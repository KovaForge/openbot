import { createOpenBotChatUrl } from "@openbot/contracts/chat-links";
import {
  type AgentAccessLevel,
  agentAccessRank,
  type ConversationMessageSender,
  isConversationMessageSender,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Result, Semaphore } from "effect";
import { writeJsonFileAtomically } from "../atomic-json-file";
import { readVersionedJsonFile, type VersionedJsonFormat } from "../versioned-json-store";
import { type ClientComputer, type ComputerRequesters, SHARING_STEPS } from "./client-computer-tools";

export const COMPUTER_HANDOFF_WAIT_MS = 7 * 24 * 60 * 60_000;
export const CHANNEL_COMPUTER_HANDOFF_FILE = "openbot-channel-computer-handoffs-v1.json";

const CLEANUP_INTERVAL_MS = 60_000;
const STORED_VERSION = 1;
const MAX_WAITING_HANDOFFS = 500;
const MAX_STARTED_HANDOFFS = 500;
const MAX_COMPLETED_HANDOFFS = 1_000;
const MAX_DECLINED_HANDOFFS = 1_000;
const MAX_CHANNEL_WAITS = 500;
const MAX_ID_LENGTH = 128;
const MAX_KEY_LENGTH = MAX_ID_LENGTH * 2 + 1;
const MAX_TEXT_LENGTH = 200_000;

const logger = createOpenBotLogger("channel-computer-handoff");

export interface ChannelComputerHandoffRequest {
  channelId: string;
  channelTaskId: string;
  memberId: string;
  senderMember: ConversationMessageSender;
  text: string;
}

export type ChannelComputerHandoffOutcome = "moved" | "already-moved" | "ineligible";

export type ChannelComputerWorkHereOutcome = "ready" | "waiting" | "ineligible";

export type ChannelComputerHandoffOffer =
  | { status: "ineligible" }
  | { status: "already-moved" }
  | { status: "declined" }
  | { status: "here"; memberId: string }
  | { status: "waiting" }
  | {
      status: "ask";
      key: string;
      requester: ConversationMessageSender;
      workHere: () => ChannelComputerWorkHereOutcome;
      approve: () => ChannelComputerHandoffOutcome;
      decline: () => void;
    };

export interface ChannelComputerWait {
  channelId: string;
  channelTaskId: string;
  agentId: string;
  memberId: string;
  createdAt: number;
  expiresAt: number;
  grant: boolean;
}

export type ChannelComputerResumeOutcome = "resumed" | "busy" | "gone";

export interface PersistedChannelComputerHandoffEntry {
  channelId: string;
  channelTaskId: string;
  agentId: string;
  memberId: string;
  taskId: string;
  threadId: string;
  status: "waiting" | "started";
  createdAt: number;
  expiresAt: number;
  order: number;
  text: string;
  senderMember: ConversationMessageSender;
}

export interface PersistedChannelComputerHandoffs {
  version: 1;
  entries: PersistedChannelComputerHandoffEntry[];
  completedKeys: string[];
  declinedKeys?: string[];
  channelWaits?: ChannelComputerWait[];
}

export interface ChannelComputerHandoffStore {
  load(): Effect.Effect<PersistedChannelComputerHandoffs | null>;
  save(state: PersistedChannelComputerHandoffs): Effect.Effect<void, unknown>;
}

export interface ChannelComputerHandoffPorts {
  clientComputer: ClientComputer | null;
  serverId(): string | null;
  personAgentLevel(memberId: string, agentId: string): AgentAccessLevel;
  createPrivateThread(agentId: string, memberId: string, titleText: string): { taskId: string; threadId: string };
  startPrivateTurn(input: {
    agentId: string;
    taskId: string;
    threadId: string;
    text: string;
    senderMember: ConversationMessageSender;
  }): Effect.Effect<void, unknown>;
  postOfflineNote(input: { agentId: string; taskId: string; threadId: string; text: string }): void;
  postExpiredNote?(input: { agentId: string; taskId: string; threadId: string; text: string }): void;
  postChannelNote(input: {
    operationId: string;
    channelId: string;
    agentId: string;
    text: string;
  }): Effect.Effect<unknown, unknown>;
  resumeChannelRequest?(input: {
    operationId: string;
    channelId: string;
    channelTaskId: string;
    agentId: string;
    memberId: string;
  }): Effect.Effect<ChannelComputerResumeOutcome, unknown>;
  fork(work: Effect.Effect<void>): void;
  store?: ChannelComputerHandoffStore | undefined;
  now?: () => number;
  waitMs?: number;
}

interface HandoffEntry {
  channelId: string;
  channelTaskId: string;
  agentId: string;
  memberId: string;
  taskId: string;
  threadId: string;
  createdAt: number;
  expiresAt: number;
  order: number;
  started: boolean;
  reported: boolean;
}

interface WaitingHandoff {
  entry: HandoffEntry;
  text: string;
  senderMember: ConversationMessageSender;
}

function entryKey(channelId: string, channelTaskId: string): string {
  return `${channelId}:${channelTaskId}`;
}

function boundedId(value: unknown): string | null {
  return isString(value) && value.length > 0 && value.length <= MAX_ID_LENGTH ? value : null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function decodePersistedEntry(value: unknown): PersistedChannelComputerHandoffEntry | null {
  if (!isDynamicRecord(value)) return null;
  const channelId = boundedId(value.channelId);
  const channelTaskId = boundedId(value.channelTaskId);
  const agentId = boundedId(value.agentId);
  const memberId = boundedId(value.memberId);
  const taskId = boundedId(value.taskId);
  const threadId = boundedId(value.threadId);
  if (!channelId || !channelTaskId || !agentId || !memberId || !taskId || !threadId) return null;
  const status = value.status === "waiting" || value.status === "started" ? value.status : null;
  if (!status) return null;
  const createdAt = positiveInt(value.createdAt);
  const expiresAt = positiveInt(value.expiresAt);
  const order = nonNegativeInt(value.order);
  if (createdAt === null || expiresAt === null || order === null) return null;
  if (expiresAt < createdAt || expiresAt > createdAt + COMPUTER_HANDOFF_WAIT_MS) return null;
  if (!isString(value.text) || value.text.length > MAX_TEXT_LENGTH) return null;
  if (status === "waiting" && value.text.trim().length === 0) return null;
  if (!isConversationMessageSender(value.senderMember) || value.senderMember.id !== memberId) return null;
  return {
    channelId,
    channelTaskId,
    agentId,
    memberId,
    taskId,
    threadId,
    status,
    createdAt,
    expiresAt,
    order,
    text: status === "waiting" ? value.text : "",
    senderMember: { id: value.senderMember.id, name: value.senderMember.name },
  };
}

function decodeKeys(value: unknown, taken: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) return [];
  const keys = value.filter(
    (item): item is string => isString(item) && item.length > 0 && item.length <= MAX_KEY_LENGTH && !taken.has(item),
  );
  return [...new Set(keys)];
}

function decodeChannelWait(value: unknown): ChannelComputerWait | null {
  if (!isDynamicRecord(value)) return null;
  const channelId = boundedId(value.channelId);
  const channelTaskId = boundedId(value.channelTaskId);
  const agentId = boundedId(value.agentId);
  const memberId = boundedId(value.memberId);
  const createdAt = positiveInt(value.createdAt);
  const expiresAt = positiveInt(value.expiresAt);
  if (!channelId || !channelTaskId || !agentId || !memberId || createdAt === null || expiresAt === null) return null;
  if (expiresAt < createdAt || expiresAt > createdAt + COMPUTER_HANDOFF_WAIT_MS) return null;
  return { channelId, channelTaskId, agentId, memberId, createdAt, expiresAt, grant: value.grant === true };
}

function decodeChannelWaits(value: unknown): ChannelComputerWait[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item) => {
      const wait = decodeChannelWait(item);
      return wait ? [wait] : [];
    })
    .slice(-MAX_CHANNEL_WAITS);
}

function decodePersistedFile(file: DynamicRecord): PersistedChannelComputerHandoffs {
  if (file.version !== STORED_VERSION || !Array.isArray(file.entries)) {
    throw new Error("Invalid channel computer handoff file.");
  }
  const entries: PersistedChannelComputerHandoffEntry[] = [];
  const seenKeys = new Set<string>();
  const seenThreads = new Set<string>();
  let waitingCount = 0;
  let startedCount = 0;
  for (const item of file.entries) {
    const decoded = decodePersistedEntry(item);
    if (!decoded) continue;
    const key = entryKey(decoded.channelId, decoded.channelTaskId);
    if (seenKeys.has(key) || seenThreads.has(decoded.threadId)) continue;
    if (decoded.status === "waiting") {
      if (waitingCount >= MAX_WAITING_HANDOFFS) continue;
      waitingCount += 1;
    } else {
      if (startedCount >= MAX_STARTED_HANDOFFS) continue;
      startedCount += 1;
    }
    seenKeys.add(key);
    seenThreads.add(decoded.threadId);
    entries.push(decoded);
  }
  const completedKeys = decodeKeys(file.completedKeys, seenKeys);
  return {
    version: STORED_VERSION,
    entries,
    completedKeys: completedKeys.slice(-MAX_COMPLETED_HANDOFFS),
    declinedKeys: decodeKeys(file.declinedKeys, seenKeys).slice(-MAX_DECLINED_HANDOFFS),
    channelWaits: decodeChannelWaits(file.channelWaits),
  };
}

const HANDOFF_FORMAT: VersionedJsonFormat<PersistedChannelComputerHandoffs> = {
  current: STORED_VERSION,
  releases: { [STORED_VERSION]: decodePersistedFile },
};

export function createChannelComputerHandoffFileStore(path: string): ChannelComputerHandoffStore {
  let writePath = path;
  return {
    load: () =>
      readVersionedJsonFile(path, HANDOFF_FORMAT).pipe(
        Effect.map((loaded) => {
          writePath = loaded.writePath;
          return loaded.value;
        }),
      ),
    save: (state) => writeJsonFileAtomically(writePath, state, { createDirectory: true }),
  };
}

export function resolveChannelHandoffRequesters(
  requesters: ComputerRequesters,
  channelHandoffPeople: readonly string[] | null | undefined,
  request: ChannelComputerHandoffRequest | null,
): ComputerRequesters {
  if (!request) return [];
  if (channelHandoffPeople && channelHandoffPeople.some((id) => id !== request.memberId)) return null;
  if (channelHandoffPeople === null && Array.isArray(requesters) && requesters.length > 0) return null;
  if (Array.isArray(requesters) && requesters.length === 0) {
    if (channelHandoffPeople === undefined || channelHandoffPeople === null) return [];
    return [request.memberId];
  }
  return requesters;
}

export function eligibleComputerHandoffRequester(
  requesters: ComputerRequesters,
  request: ChannelComputerHandoffRequest | null,
  agentId: string,
  personAgentLevel: (memberId: string, agentId: string) => AgentAccessLevel,
): request is ChannelComputerHandoffRequest {
  if (!request || !Array.isArray(requesters) || requesters.length !== 1) return false;
  const [requesterId] = requesters;
  if (!requesterId || requesterId !== request.memberId) return false;
  if (!request.text.trim()) return false;
  return agentAccessRank(personAgentLevel(requesterId, agentId)) >= agentAccessRank("chat");
}

function channelMovedNote(serverId: string | null, agentId: string, taskId: string): string {
  const note = "Approved. The step on your own computer continues in a private thread";
  if (!serverId) return `${note}. This channel gets a note when it ends.`;
  try {
    const link = createOpenBotChatUrl({ serverId, agentId, threadId: taskId });
    return `${note}: [Open private thread](${link}). This channel gets a note when it ends.`;
  } catch {
    return `${note}. This channel gets a note when it ends.`;
  }
}

export const HANDOFF_DONE_NOTE =
  "The private step on your computer is finished. The details are in the private thread.";
export const HANDOFF_FAILED_NOTE =
  "The private step on your computer could not be finished. The details are in the private thread.";

export const CHANNEL_COMPUTER_REVOKED_NOTE =
  "The step that needed your computer did not run, because this agent is no longer allowed to do it.";

export const CHANNEL_COMPUTER_GONE_NOTE =
  "The step that needed your computer did not run, because its task can no longer continue. Send the request again in this channel.";

export function offlineComputerNote(): string {
  return `Your computer is not shared or is offline, so I cannot run this yet. To connect it, ${SHARING_STEPS} I will continue this automatically once it connects within the next 7 days.`;
}

export function expiredComputerNote(): string {
  return "This request expired after 7 days while your computer was offline or not shared. Send it again when your computer is connected.";
}

export function expiredChannelNote(): string {
  return "Expired after 7 days waiting for your computer.";
}

function compareWaiting(left: WaitingHandoff, right: WaitingHandoff): number {
  if (left.entry.createdAt !== right.entry.createdAt) return left.entry.createdAt - right.entry.createdAt;
  return left.entry.order - right.entry.order;
}

export class ChannelComputerHandoff {
  readonly #ports: ChannelComputerHandoffPorts;
  readonly #now: () => number;
  readonly #waitMs: number;
  readonly #store: ChannelComputerHandoffStore | null;
  readonly #writeLock = Semaphore.makeUnsafe(1);
  readonly #byChannelTask = new Map<string, HandoffEntry>();
  readonly #byPrivateThread = new Map<string, HandoffEntry>();
  readonly #waiting = new Map<string, WaitingHandoff>();
  readonly #completedKeys = new Set<string>();
  readonly #declinedKeys = new Set<string>();
  readonly #channelWaits = new Map<string, ChannelComputerWait>();
  readonly #resuming = new Set<string>();
  readonly #activeByMember = new Map<string, string>();
  readonly #pendingOnlineMembers = new Set<string>();
  #nextOrder = 1;
  #restored: boolean;
  #dirty = false;
  #unsubscribeOnline: (() => void) | null = null;
  #cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ports: ChannelComputerHandoffPorts) {
    this.#ports = ports;
    this.#now = ports.now ?? Date.now;
    this.#waitMs = Math.min(ports.waitMs ?? COMPUTER_HANDOFF_WAIT_MS, COMPUTER_HANDOFF_WAIT_MS);
    this.#store = ports.store ?? null;
    this.#restored = this.#store === null;
    if (ports.clientComputer?.onComputerOnline) {
      this.#unsubscribeOnline = ports.clientComputer.onComputerOnline((memberId) => this.#computerOnline(memberId));
    }
    this.#cleanupTimer = setInterval(() => {
      this.#expireWaiting();
      this.#drainChannelWaits();
    }, CLEANUP_INTERVAL_MS);
    this.#cleanupTimer.unref?.();
  }

  restore(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (!this.#store) return;
      const loaded = yield* this.#store.load();
      if (loaded) {
        const now = this.#now();
        const orderedEntries = [...loaded.entries].sort((left, right) => left.order - right.order);
        for (const item of orderedEntries) {
          const key = entryKey(item.channelId, item.channelTaskId);
          if (this.#byChannelTask.has(key) || this.#byPrivateThread.has(item.threadId) || this.#completedKeys.has(key))
            continue;
          const clampedCreatedAt = Math.min(item.createdAt, now);
          const clampedExpiresAt = Math.min(item.expiresAt, clampedCreatedAt + this.#waitMs, now + this.#waitMs);
          if (clampedCreatedAt !== item.createdAt || clampedExpiresAt !== item.expiresAt) {
            this.#dirty = true;
          }
          const order = this.#nextOrder;
          this.#nextOrder += 1;
          if (order !== item.order) this.#dirty = true;
          const entry: HandoffEntry = {
            channelId: item.channelId,
            channelTaskId: item.channelTaskId,
            agentId: item.agentId,
            memberId: item.memberId,
            taskId: item.taskId,
            threadId: item.threadId,
            createdAt: clampedCreatedAt,
            expiresAt: clampedExpiresAt,
            order,
            started: item.status === "started",
            reported: false,
          };
          this.#byChannelTask.set(key, entry);
          this.#byPrivateThread.set(item.threadId, entry);
          if (item.status === "waiting") {
            this.#waiting.set(item.threadId, {
              entry,
              text: item.text,
              senderMember: { id: item.senderMember.id, name: item.senderMember.name },
            });
          }
        }
        for (const key of loaded.completedKeys) {
          if (!this.#byChannelTask.has(key)) this.#completedKeys.add(key);
        }
        this.#pruneCompleted();
        for (const key of loaded.declinedKeys ?? []) this.#declinedKeys.add(key);
        for (const wait of loaded.channelWaits ?? []) {
          const key = entryKey(wait.channelId, wait.channelTaskId);
          if (!this.#channelWaits.has(key)) this.#channelWaits.set(key, { ...wait });
        }
      }
      this.#restored = true;
      this.#expireWaiting();
      const onlineMembers = new Set<string>(this.#pendingOnlineMembers);
      this.#pendingOnlineMembers.clear();
      for (const pending of this.#waiting.values()) {
        if ((this.#ports.clientComputer?.computers(pending.entry.memberId).length ?? 0) > 0) {
          onlineMembers.add(pending.entry.memberId);
        }
      }
      for (const memberId of onlineMembers) this.#drainMember(memberId);
      this.#drainChannelWaits();
      if (this.#dirty) yield* this.flush();
    });
  }

  flush(): Effect.Effect<void> {
    if (!this.#store) return Effect.void;
    const store = this.#store;
    return this.#writeLock.withPermit(
      Effect.gen({ self: this }, function* () {
        if (!this.#restored || !this.#dirty) return;
        this.#dirty = false;
        const snapshot = this.#snapshot();
        const saved = yield* Effect.result(store.save(snapshot));
        if (Result.isFailure(saved)) {
          this.#dirty = true;
          logger.warn("Waiting computer requests could not be saved.", toLogValue(saved.failure));
        }
      }),
    );
  }

  dispose(): void {
    this.#unsubscribeOnline?.();
    this.#unsubscribeOnline = null;
    if (this.#cleanupTimer) clearInterval(this.#cleanupTimer);
    this.#cleanupTimer = null;
    this.#waiting.clear();
    this.#channelWaits.clear();
    this.#activeByMember.clear();
    this.#pendingOnlineMembers.clear();
  }

  offer(
    agentId: string,
    requesters: ComputerRequesters,
    request: ChannelComputerHandoffRequest | null,
  ): ChannelComputerHandoffOffer {
    if (!eligibleComputerHandoffRequester(requesters, request, agentId, this.#ports.personAgentLevel))
      return { status: "ineligible" };
    const key = entryKey(request.channelId, request.channelTaskId);
    if (this.#byChannelTask.has(key)) return { status: "already-moved" };
    if (this.#channelWaits.get(key)?.grant) return { status: "waiting" };
    const computer = this.#ports.clientComputer;
    if (computer?.hasContinueAgent?.(request.memberId, agentId) === true) {
      if (this.#hasAllowedComputer(request.memberId, agentId)) {
        if (this.#channelWaits.delete(key)) this.#markDirty();
        return { status: "here", memberId: request.memberId };
      }
      if (computer.computers(request.memberId).length === 0) {
        this.#waitInChannel(agentId, request, false);
        return { status: "waiting" };
      }
    }
    if (this.#completedKeys.has(key)) return { status: "already-moved" };
    if (this.#declinedKeys.has(key)) return { status: "declined" };
    return {
      status: "ask",
      key,
      requester: { id: request.memberId, name: request.senderMember.name },
      workHere: () => this.#workHere(agentId, requesters, request),
      approve: () => this.tryHandoff(agentId, requesters, request),
      decline: () => this.#decline(key),
    };
  }

  #workHere(
    agentId: string,
    requesters: ComputerRequesters,
    request: ChannelComputerHandoffRequest,
  ): ChannelComputerWorkHereOutcome {
    if (!eligibleComputerHandoffRequester(requesters, request, agentId, this.#ports.personAgentLevel))
      return "ineligible";
    const computer = this.#ports.clientComputer;
    if (!computer?.addContinueAgent) return "ineligible";
    const online = computer.computers(request.memberId);
    for (const entry of online) computer.addContinueAgent(request.memberId, entry.id, agentId);
    if (this.#hasAllowedComputer(request.memberId, agentId)) return "ready";
    if (online.length > 0) return "ineligible";
    this.#waitInChannel(agentId, request, true);
    return "waiting";
  }

  #hasAllowedComputer(memberId: string, agentId: string): boolean {
    const computer = this.#ports.clientComputer;
    return (
      computer
        ?.computers(memberId)
        .some((entry) => computer.canContinueWithAgent?.(memberId, entry.id, agentId) === true) === true
    );
  }

  #waitInChannel(agentId: string, request: ChannelComputerHandoffRequest, grant: boolean): void {
    const key = entryKey(request.channelId, request.channelTaskId);
    const waiting = this.#channelWaits.get(key);
    if (waiting) {
      if (grant && !waiting.grant) {
        this.#channelWaits.set(key, { ...waiting, grant });
        this.#markDirty();
      }
      return;
    }
    const now = this.#now();
    this.#channelWaits.set(key, {
      channelId: request.channelId,
      channelTaskId: request.channelTaskId,
      agentId,
      memberId: request.memberId,
      createdAt: now,
      expiresAt: now + this.#waitMs,
      grant,
    });
    for (const oldest of this.#channelWaits.keys()) {
      if (this.#channelWaits.size <= MAX_CHANNEL_WAITS) break;
      this.#channelWaits.delete(oldest);
    }
    this.#markDirty();
  }

  channelWaitCount(): number {
    return this.#channelWaits.size;
  }

  #endChannelWait(key: string, wait: ChannelComputerWait, note: string | null): void {
    this.#channelWaits.delete(key);
    this.#markDirty();
    if (note === null) return;
    this.#ports.fork(
      this.#ports
        .postChannelNote({
          operationId: `computer-wait-ended:${wait.channelTaskId}:${wait.createdAt}`,
          channelId: wait.channelId,
          agentId: wait.agentId,
          text: note,
        })
        .pipe(Effect.catch(() => Effect.void)),
    );
  }

  #drainChannelWaits(memberId?: string): void {
    if (!this.#restored) return;
    for (const [key, wait] of this.#channelWaits) {
      if (memberId !== undefined && wait.memberId !== memberId) continue;
      if (this.#resuming.has(key)) continue;
      if (wait.expiresAt <= this.#now()) {
        this.#endChannelWait(key, wait, expiredChannelNote());
        continue;
      }
      const computer = this.#ports.clientComputer;
      const resume = this.#ports.resumeChannelRequest;
      const online = computer?.computers(wait.memberId) ?? [];
      if (!computer || !resume || online.length === 0) continue;
      if (agentAccessRank(this.#ports.personAgentLevel(wait.memberId, wait.agentId)) < agentAccessRank("chat")) {
        this.#endChannelWait(key, wait, CHANNEL_COMPUTER_REVOKED_NOTE);
        continue;
      }
      if (wait.grant) {
        for (const entry of online) computer.addContinueAgent?.(wait.memberId, entry.id, wait.agentId);
        wait.grant = false;
        this.#markDirty();
      }
      if (computer.hasContinueAgent?.(wait.memberId, wait.agentId) !== true) {
        this.#endChannelWait(key, wait, CHANNEL_COMPUTER_REVOKED_NOTE);
        continue;
      }
      if (!this.#hasAllowedComputer(wait.memberId, wait.agentId)) continue;
      this.#resuming.add(key);
      this.#ports.fork(
        resume({
          operationId: `computer-resume:${wait.channelTaskId}:${wait.createdAt}`,
          channelId: wait.channelId,
          channelTaskId: wait.channelTaskId,
          agentId: wait.agentId,
          memberId: wait.memberId,
        }).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              if (outcome !== "busy" && this.#channelWaits.get(key) === wait)
                this.#endChannelWait(key, wait, outcome === "gone" ? CHANNEL_COMPUTER_GONE_NOTE : null);
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.sync(() => logger.warn("A waiting channel computer request could not resume.", toLogValue(cause))),
          ),
          Effect.ensuring(Effect.sync(() => this.#resuming.delete(key))),
        ),
      );
    }
  }

  #decline(key: string): void {
    this.#channelWaits.delete(key);
    this.#declinedKeys.add(key);
    for (const oldest of this.#declinedKeys) {
      if (this.#declinedKeys.size <= MAX_DECLINED_HANDOFFS) break;
      this.#declinedKeys.delete(oldest);
    }
    this.#markDirty();
  }

  tryHandoff(
    agentId: string,
    requesters: ComputerRequesters,
    request: ChannelComputerHandoffRequest | null,
  ): ChannelComputerHandoffOutcome {
    if (!eligibleComputerHandoffRequester(requesters, request, agentId, this.#ports.personAgentLevel))
      return "ineligible";
    const key = entryKey(request.channelId, request.channelTaskId);
    if (this.#byChannelTask.has(key) || this.#completedKeys.has(key)) return "already-moved";
    if (this.#channelWaits.delete(key)) this.#markDirty();
    const now = this.#now();
    const computer = this.#ports.clientComputer;
    const online = (computer?.computers(request.memberId).length ?? 0) > 0;
    const queueBehind = this.#activeByMember.has(request.memberId) || this.#hasWaitingFor(request.memberId);
    const { taskId, threadId } = this.#ports.createPrivateThread(agentId, request.memberId, request.text);
    const entry: HandoffEntry = {
      channelId: request.channelId,
      channelTaskId: request.channelTaskId,
      agentId,
      memberId: request.memberId,
      taskId,
      threadId,
      createdAt: now,
      expiresAt: now + this.#waitMs,
      order: this.#nextOrder,
      started: false,
      reported: false,
    };
    this.#nextOrder += 1;
    this.#byChannelTask.set(key, entry);
    this.#byPrivateThread.set(threadId, entry);
    const note = channelMovedNote(this.#ports.serverId(), agentId, taskId);
    this.#ports.fork(
      this.#ports
        .postChannelNote({
          operationId: `computer-handoff:${request.channelTaskId}`,
          channelId: request.channelId,
          agentId,
          text: note,
        })
        .pipe(Effect.catch(() => Effect.void)),
    );
    if (online && !queueBehind) {
      entry.started = true;
      this.#activeByMember.set(request.memberId, threadId);
      this.#markDirty();
      this.#ports.fork(
        this.#ports
          .startPrivateTurn({
            agentId,
            taskId,
            threadId,
            text: request.text,
            senderMember: structuredClone(request.senderMember),
          })
          .pipe(
            Effect.catchCause(() =>
              Effect.sync(() => {
                this.finish(threadId, "failed");
              }),
            ),
          ),
      );
      return "moved";
    }
    if (!online) {
      this.#postThreadNote("offline", { agentId, taskId, threadId, text: offlineComputerNote() });
    }
    this.#waiting.set(threadId, {
      entry,
      text: request.text,
      senderMember: structuredClone(request.senderMember),
    });
    this.#markDirty();
    return "moved";
  }

  finish(threadId: string, status: "completed" | "failed"): void {
    const entry = this.#byPrivateThread.get(threadId);
    if (!entry || entry.reported) return;
    entry.reported = true;
    const key = entryKey(entry.channelId, entry.channelTaskId);
    this.#byChannelTask.delete(key);
    this.#byPrivateThread.delete(threadId);
    this.#waiting.delete(threadId);
    this.#completedKeys.add(key);
    this.#pruneCompleted();
    this.#markDirty();
    const text = status === "completed" ? HANDOFF_DONE_NOTE : HANDOFF_FAILED_NOTE;
    this.#ports.fork(
      this.#ports
        .postChannelNote({
          operationId: `computer-handoff-done:${entry.channelTaskId}`,
          channelId: entry.channelId,
          agentId: entry.agentId,
          text,
        })
        .pipe(Effect.catch(() => Effect.void)),
    );
    if (this.#activeByMember.get(entry.memberId) === threadId) {
      this.#activeByMember.delete(entry.memberId);
      this.#drainMember(entry.memberId);
    }
  }

  waitingCount(): number {
    return this.#waiting.size;
  }

  #hasWaitingFor(memberId: string): boolean {
    for (const pending of this.#waiting.values()) {
      if (pending.entry.memberId === memberId) return true;
    }
    return false;
  }

  #markDirty(): void {
    if (!this.#store) return;
    this.#dirty = true;
    if (this.#restored) this.#ports.fork(this.flush());
  }

  #snapshot(): PersistedChannelComputerHandoffs {
    const entries: PersistedChannelComputerHandoffEntry[] = [];
    const orderedWaiting = [...this.#waiting.values()].sort(compareWaiting).slice(0, MAX_WAITING_HANDOFFS);
    for (const pending of orderedWaiting) {
      const { entry } = pending;
      entries.push({
        channelId: entry.channelId,
        channelTaskId: entry.channelTaskId,
        agentId: entry.agentId,
        memberId: entry.memberId,
        taskId: entry.taskId,
        threadId: entry.threadId,
        status: "waiting",
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
        order: entry.order,
        text: pending.text,
        senderMember: { id: pending.senderMember.id, name: pending.senderMember.name },
      });
    }
    const started: PersistedChannelComputerHandoffEntry[] = [];
    for (const entry of this.#byPrivateThread.values()) {
      if (entry.reported || this.#waiting.has(entry.threadId)) continue;
      started.push({
        channelId: entry.channelId,
        channelTaskId: entry.channelTaskId,
        agentId: entry.agentId,
        memberId: entry.memberId,
        taskId: entry.taskId,
        threadId: entry.threadId,
        status: "started",
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
        order: entry.order,
        text: "",
        senderMember: { id: entry.memberId, name: "" },
      });
    }
    entries.push(...started.slice(-MAX_STARTED_HANDOFFS));
    return {
      version: STORED_VERSION,
      entries,
      completedKeys: [...this.#completedKeys].slice(-MAX_COMPLETED_HANDOFFS),
      ...(this.#declinedKeys.size > 0 ? { declinedKeys: [...this.#declinedKeys] } : {}),
      ...(this.#channelWaits.size > 0
        ? { channelWaits: [...this.#channelWaits.values()].map((wait) => ({ ...wait })) }
        : {}),
    };
  }

  #pruneCompleted(): void {
    while (this.#completedKeys.size > MAX_COMPLETED_HANDOFFS) {
      const oldest = this.#completedKeys.values().next().value;
      if (oldest === undefined) break;
      this.#completedKeys.delete(oldest);
    }
  }

  #postThreadNote(
    kind: "offline" | "expired",
    input: { agentId: string; taskId: string; threadId: string; text: string },
  ): void {
    try {
      if (kind === "expired" && this.#ports.postExpiredNote) {
        this.#ports.postExpiredNote(input);
      } else {
        this.#ports.postOfflineNote(input);
      }
    } catch (cause) {
      logger.warn("Could not post handoff status in the private thread.", toLogValue(cause));
    }
  }

  #expireEntry(pending: WaitingHandoff): void {
    const { entry } = pending;
    if (entry.reported) return;
    entry.reported = true;
    const key = entryKey(entry.channelId, entry.channelTaskId);
    this.#waiting.delete(entry.threadId);
    this.#byPrivateThread.delete(entry.threadId);
    this.#byChannelTask.delete(key);
    this.#completedKeys.add(key);
    this.#pruneCompleted();
    this.#markDirty();
    this.#postThreadNote("expired", {
      agentId: entry.agentId,
      taskId: entry.taskId,
      threadId: entry.threadId,
      text: expiredComputerNote(),
    });
    this.#ports.fork(
      this.#ports
        .postChannelNote({
          operationId: `computer-handoff-done:${entry.channelTaskId}`,
          channelId: entry.channelId,
          agentId: entry.agentId,
          text: expiredChannelNote(),
        })
        .pipe(Effect.catch(() => Effect.void)),
    );
  }

  #computerOnline(memberId: string): void {
    if (!this.#restored) {
      this.#pendingOnlineMembers.add(memberId);
      return;
    }
    this.#expireWaiting();
    this.#drainMember(memberId);
    this.#drainChannelWaits(memberId);
  }

  #drainMember(memberId: string): void {
    if (this.#activeByMember.has(memberId)) return;
    while (true) {
      if ((this.#ports.clientComputer?.computers(memberId).length ?? 0) === 0) return;
      const now = this.#now();
      const next = [...this.#waiting.values()]
        .filter((pending) => pending.entry.memberId === memberId)
        .sort(compareWaiting)[0];
      if (!next) return;
      if (next.entry.expiresAt <= now) {
        this.#expireEntry(next);
        continue;
      }
      const { entry } = next;
      if (entry.started || entry.reported) {
        this.#waiting.delete(entry.threadId);
        continue;
      }
      if (agentAccessRank(this.#ports.personAgentLevel(entry.memberId, entry.agentId)) < agentAccessRank("chat")) {
        this.finish(entry.threadId, "failed");
        continue;
      }
      this.#waiting.delete(entry.threadId);
      entry.started = true;
      this.#activeByMember.set(memberId, entry.threadId);
      this.#markDirty();
      this.#ports.fork(
        this.#ports
          .startPrivateTurn({
            agentId: entry.agentId,
            taskId: entry.taskId,
            threadId: entry.threadId,
            text: next.text,
            senderMember: next.senderMember,
          })
          .pipe(
            Effect.catchCause(() =>
              Effect.sync(() => {
                this.finish(entry.threadId, "failed");
              }),
            ),
          ),
      );
      return;
    }
  }

  #expireWaiting(): void {
    if (!this.#restored) return;
    const now = this.#now();
    const expired: WaitingHandoff[] = [];
    for (const pending of this.#waiting.values()) {
      if (pending.entry.expiresAt <= now) expired.push(pending);
    }
    for (const pending of expired) this.#expireEntry(pending);
  }
}
