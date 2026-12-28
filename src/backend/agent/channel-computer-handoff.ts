import { createOpenBotChatUrl } from "@openbot/contracts/chat-links";
import { type AgentAccessLevel, agentAccessRank, type ConversationMessageSender } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { type ClientComputer, type ComputerRequesters, SHARING_STEPS } from "./client-computer-tools";

export const COMPUTER_HANDOFF_WAIT_MS = 30 * 60_000;
const CLEANUP_INTERVAL_MS = 60_000;
const MAX_COMPLETED_HANDOFFS = 1_000;

export interface ChannelComputerHandoffRequest {
  channelId: string;
  channelTaskId: string;
  memberId: string;
  senderMember: ConversationMessageSender;
  text: string;
}

export type ChannelComputerHandoffOutcome = "moved" | "already-moved" | "ineligible";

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
  postChannelNote(input: {
    operationId: string;
    channelId: string;
    agentId: string;
    text: string;
  }): Effect.Effect<unknown, unknown>;
  fork(work: Effect.Effect<void>): void;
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
  reported: boolean;
}

interface WaitingHandoff {
  entry: HandoffEntry;
  text: string;
  senderMember: ConversationMessageSender;
  expiresAt: number;
}

export function resolveChannelHandoffRequesters(
  requesters: ComputerRequesters,
  channelHandoffPeople: readonly string[] | null | undefined,
  request: ChannelComputerHandoffRequest | null,
): ComputerRequesters {
  if (!request) return [];
  if (Array.isArray(requesters) && requesters.length === 0) {
    if (channelHandoffPeople === undefined || channelHandoffPeople === null) return [];
    if (channelHandoffPeople.length === 1 && channelHandoffPeople[0] !== request.memberId) return null;
    if (channelHandoffPeople.length > 1) return null;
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
  if (!serverId) return "Continuing in your direct chat.";
  try {
    const link = createOpenBotChatUrl({ serverId, agentId, threadId: taskId });
    return `Continuing in your direct chat: [Open direct chat](${link})`;
  } catch {
    return "Continuing in your direct chat.";
  }
}

export function offlineComputerNote(): string {
  return `Your computer is not shared or is offline, so I cannot run this yet. To connect it, ${SHARING_STEPS} I will continue this automatically once it connects within the next 30 minutes.`;
}

export class ChannelComputerHandoff {
  readonly #ports: ChannelComputerHandoffPorts;
  readonly #now: () => number;
  readonly #waitMs: number;
  readonly #byChannelTask = new Map<string, HandoffEntry>();
  readonly #byPrivateThread = new Map<string, HandoffEntry>();
  readonly #waiting = new Map<string, WaitingHandoff>();
  #unsubscribeOnline: (() => void) | null = null;
  #cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ports: ChannelComputerHandoffPorts) {
    this.#ports = ports;
    this.#now = ports.now ?? Date.now;
    this.#waitMs = ports.waitMs ?? COMPUTER_HANDOFF_WAIT_MS;
    if (ports.clientComputer?.onComputerOnline) {
      this.#unsubscribeOnline = ports.clientComputer.onComputerOnline((memberId) => this.#computerOnline(memberId));
    }
    this.#cleanupTimer = setInterval(() => this.#expireWaiting(), CLEANUP_INTERVAL_MS);
    this.#cleanupTimer.unref?.();
  }

  dispose(): void {
    this.#unsubscribeOnline?.();
    this.#unsubscribeOnline = null;
    if (this.#cleanupTimer) clearInterval(this.#cleanupTimer);
    this.#cleanupTimer = null;
    this.#waiting.clear();
  }

  tryHandoff(
    agentId: string,
    requesters: ComputerRequesters,
    request: ChannelComputerHandoffRequest | null,
  ): ChannelComputerHandoffOutcome {
    if (!eligibleComputerHandoffRequester(requesters, request, agentId, this.#ports.personAgentLevel))
      return "ineligible";
    const key = `${request.channelId}:${request.channelTaskId}`;
    if (this.#byChannelTask.has(key)) return "already-moved";
    const computer = this.#ports.clientComputer;
    const online = (computer?.computers(request.memberId).length ?? 0) > 0;
    const { taskId, threadId } = this.#ports.createPrivateThread(agentId, request.memberId, request.text);
    const entry: HandoffEntry = {
      channelId: request.channelId,
      channelTaskId: request.channelTaskId,
      agentId,
      memberId: request.memberId,
      taskId,
      threadId,
      reported: false,
    };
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
    if (online) {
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
            Effect.catch(() =>
              Effect.sync(() => {
                this.finish(threadId, "failed");
              }),
            ),
          ),
      );
      return "moved";
    }
    this.#ports.postOfflineNote({ agentId, taskId, threadId, text: offlineComputerNote() });
    this.#waiting.set(threadId, {
      entry,
      text: request.text,
      senderMember: structuredClone(request.senderMember),
      expiresAt: this.#now() + this.#waitMs,
    });
    return "moved";
  }

  finish(threadId: string, status: "completed" | "failed"): void {
    const entry = this.#byPrivateThread.get(threadId);
    if (!entry || entry.reported) return;
    entry.reported = true;
    this.#byPrivateThread.delete(threadId);
    this.#waiting.delete(threadId);
    this.#pruneCompleted();
    const text = status === "completed" ? "Done in your direct chat." : "Could not finish in your direct chat.";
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
  }

  #pruneCompleted(): void {
    let completed = 0;
    for (const entry of this.#byChannelTask.values()) {
      if (entry.reported) completed += 1;
    }
    if (completed <= MAX_COMPLETED_HANDOFFS) return;
    for (const [key, entry] of this.#byChannelTask) {
      if (completed <= MAX_COMPLETED_HANDOFFS) break;
      if (!entry.reported) continue;
      this.#byChannelTask.delete(key);
      completed -= 1;
    }
  }

  waitingCount(): number {
    return this.#waiting.size;
  }

  #computerOnline(memberId: string): void {
    const now = this.#now();
    const ready: WaitingHandoff[] = [];
    for (const [threadId, pending] of this.#waiting) {
      if (pending.expiresAt <= now) {
        this.#waiting.delete(threadId);
        this.finish(threadId, "failed");
        continue;
      }
      if (pending.entry.memberId === memberId) {
        this.#waiting.delete(threadId);
        ready.push(pending);
      }
    }
    for (const pending of ready) {
      const { entry } = pending;
      if (agentAccessRank(this.#ports.personAgentLevel(entry.memberId, entry.agentId)) < agentAccessRank("chat")) {
        this.finish(entry.threadId, "failed");
        continue;
      }
      this.#ports.fork(
        this.#ports
          .startPrivateTurn({
            agentId: entry.agentId,
            taskId: entry.taskId,
            threadId: entry.threadId,
            text: pending.text,
            senderMember: pending.senderMember,
          })
          .pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                this.finish(entry.threadId, "failed");
              }),
            ),
          ),
      );
    }
  }

  #expireWaiting(): void {
    const now = this.#now();
    for (const [threadId, pending] of this.#waiting) {
      if (pending.expiresAt <= now) {
        this.#waiting.delete(threadId);
        this.finish(threadId, "failed");
      }
    }
  }
}
