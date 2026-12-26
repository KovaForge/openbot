import type { BoardCard } from "@openbot/contracts/ipc";
import type {
  BoardNoticeEvent,
  BoardNoticeOutcome,
  BoardNoticeReason,
} from "@openbot/contracts/team-protocol/board-notices-v1";

const SETTLE_MS = 1_000;

type Phase = BoardNoticeOutcome | null;

interface BoardNoticesOptions {
  cards(): readonly BoardCard[];
  notify(event: BoardNoticeEvent): void;
  emitError(error: unknown): void;
  now?: () => Date;
}

export class BoardNotices {
  readonly #options: BoardNoticesOptions;
  readonly #phases = new Map<string, Phase>();
  #since: string | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: BoardNoticesOptions) {
    this.#options = options;
  }

  start(): void {
    this.#attempt(() => {
      const since = (this.#options.now?.() ?? new Date()).toISOString();
      for (const card of this.#options.cards()) {
        if (card.parentId === null) this.#phases.set(card.id, baselinePhase(card));
      }
      this.#since = since;
    });
  }

  check(): void {
    if (this.#since === null || this.#timer !== null) return;
    this.#timer = setTimeout(() => this.flush(), SETTLE_MS);
    this.#timer.unref?.();
  }

  flush(): void {
    this.#clearTimer();
    const since = this.#since;
    if (since === null) return;
    this.#attempt(() => {
      for (const card of this.#options.cards()) {
        if (card.parentId === null) this.#compare(card, since);
      }
    });
  }

  dispose(): void {
    this.#clearTimer();
    this.#since = null;
  }

  #compare(card: BoardCard, since: string): void {
    const known = this.#phases.get(card.id);
    if (known === undefined && card.createdAt < since) {
      this.#phases.set(card.id, baselinePhase(card));
      return;
    }
    const previous = known ?? null;
    const next = cardPhase(card);
    this.#phases.set(card.id, next === undefined ? previous : next);
    if (!next || next === previous) return;
    this.#options.notify({
      type: "board-notice",
      cardId: card.id,
      title: card.title,
      channelId: card.channelId,
      channelTitle: card.channelTitle ?? "",
      outcome: next,
      reason: next === "stuck" ? stuckReason(card) : null,
    });
  }

  #attempt(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.#options.emitError(error);
    }
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }
}

function stuckReason(card: BoardCard): BoardNoticeReason | null {
  const kind = card.needsYouKind;
  return kind === "failure" || kind === "stopped" || kind === "channel_unavailable" ? kind : null;
}

function cardPhase(card: BoardCard): Phase | undefined {
  switch (card.status) {
    case "in_progress":
      return "started";
    case "done":
      return "done";
    case "needs_you":
      return stuckReason(card) ? "stuck" : undefined;
    case "backlog":
    case "cancelled":
      return null;
    case "scheduled":
      return card.isRollup ? undefined : null;
    case "ready":
      return undefined;
  }
}

function baselinePhase(card: BoardCard): Phase {
  const phase = cardPhase(card);
  if (phase !== undefined) return phase;
  const worked = card.status === "needs_you" || card.lastUpdate !== null || card.completedSubtaskCount > 0;
  return worked ? "started" : null;
}
