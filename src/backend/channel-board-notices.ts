import type { BoardCard } from "@openbot/contracts/ipc";
import type {
  BoardNoticeEvent,
  BoardNoticeOutcome,
  BoardNoticeReason,
} from "@openbot/contracts/team-protocol/board-notices-v1";

type Phase = BoardNoticeOutcome | null;

interface BoardNoticesOptions {
  cards(includeDetails: boolean): readonly BoardCard[];
  notify(event: BoardNoticeEvent): void;
  emitError(error: unknown): void;
  now?: () => Date;
}

export class BoardNotices {
  readonly #options: BoardNoticesOptions;
  readonly #phases = new Map<string, Phase>();
  #since: string | null = null;

  constructor(options: BoardNoticesOptions) {
    this.#options = options;
  }

  start(): void {
    this.#attempt(() => {
      this.#phases.clear();
      const since = (this.#options.now?.() ?? new Date()).toISOString();
      for (const card of this.#options.cards(true)) {
        if (card.parentId === null) this.#phases.set(card.id, baselinePhase(card));
      }
      this.#since = since;
    });
  }

  check(): void {
    const since = this.#since;
    if (since === null) return;
    this.#attempt(() => {
      for (const card of this.#options.cards(false)) {
        if (card.parentId === null) this.#compare(card, since);
      }
    });
  }

  dispose(): void {
    this.#since = null;
    this.#phases.clear();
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
    this.#attempt(() =>
      this.#options.notify({
        type: "board-notice",
        cardId: card.id,
        title: card.title,
        channelId: card.channelId,
        channelTitle: card.channelTitle ?? "",
        outcome: next,
        reason: next === "stuck" ? stuckReason(card) : null,
      }),
    );
  }

  #attempt(run: () => void): void {
    try {
      run();
    } catch (error) {
      this.#options.emitError(error);
    }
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
