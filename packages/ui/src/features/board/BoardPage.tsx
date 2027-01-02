import type {
  BoardActiveSubtask,
  BoardCard,
  BoardCardDetails,
  BoardCardSource,
  BoardCardStatus,
  BoardSnapshot,
  CancelBoardCardInput,
  CancelBoardCardResult,
  CreateBoardCardInput,
  ReorderBoardCardsInput,
  RetryBoardCardInput,
  SetBoardCardMyDayInput,
  StopBoardCardInput,
  UpdateBoardCardInput,
} from "@openbot/contracts/ipc";
import {
  ArrowDown,
  ArrowUp,
  Badge,
  Button,
  Checkbox,
  Dialog,
  ExternalLink,
  Input,
  NativeSelect,
  Pencil,
  Plus,
  RotateCcw,
  Spinner,
  Square,
  Star,
  StarOff,
  Sun,
  Textarea,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, For, Show } from "solid-js";
import { BoardOutsideStartButton, type BoardOutsideStartProps, BoardSafetyRecord } from "./BoardOutsideStart";

export interface BoardChannelOption {
  id: string;
  title: string;
}

export interface BoardAgentOption {
  id: string;
  name: string;
}

export interface BoardPageProps {
  snapshot: BoardSnapshot | null;
  loading: boolean;
  error: string | null;
  channels: readonly BoardChannelOption[];
  agents: readonly BoardAgentOption[];
  doneTotalCount?: number | null;
  doneHasMore?: boolean;
  loadingMoreDone?: boolean;
  onLoadMoreDone?: () => void;
  onLoadCardDetails?: (cardId: string) => Promise<BoardCardDetails | null>;
  onCreate: (input: CreateBoardCardInput) => Promise<void>;
  onUpdate: (input: UpdateBoardCardInput) => Promise<void>;
  onReorder: (input: ReorderBoardCardsInput) => Promise<void>;
  onSetMyDay: (input: SetBoardCardMyDayInput) => Promise<void>;
  onCancel: (input: CancelBoardCardInput) => Promise<CancelBoardCardResult>;
  onStop: (input: StopBoardCardInput) => Promise<void>;
  onRetry: (input: RetryBoardCardInput) => Promise<void>;
  onOpenChannel: (channelId: string) => void;
  /** Absent when the host has no such setting or this person cannot change it. */
  outsideStart?: BoardOutsideStartProps | undefined;
}

type BoardViewMode = "all" | "my_day";

const ACTIVE_COLUMNS: readonly BoardCardStatus[] = ["backlog", "scheduled", "ready", "in_progress", "needs_you"];

const COLUMN_LABEL_KEYS = {
  backlog: "board.column.backlog",
  scheduled: "board.column.scheduled",
  ready: "board.column.ready",
  in_progress: "board.column.in_progress",
  needs_you: "board.column.needs_you",
  done: "board.column.done",
  cancelled: "board.column.cancelled",
} as const;

const NEEDS_YOU_KEYS = {
  approval: "board.needsYou.approval",
  question: "board.needsYou.question",
  failure: "board.needsYou.failure",
  channel_unavailable: "board.needsYou.channel_unavailable",
  stopped: "board.needsYou.stopped",
} as const;

function datePartsInTimeZone(date: Date, timeZone: string): { date: string; time: string } {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
    const hour = value("hour") === "24" ? "00" : value("hour");
    return {
      date: `${value("year")}-${value("month")}-${value("day")}`,
      time: `${hour}:${value("minute")}`,
    };
  } catch {
    return {
      date: date.toISOString().slice(0, 10),
      time: date.toISOString().slice(11, 16),
    };
  }
}

function zonedDateTimeToIso(dateStr: string, timeStr: string, endOfDay: boolean, timeZone: string): string {
  const effectiveTime = timeStr.trim() || (endOfDay ? "23:59" : "00:00");
  const seconds = timeStr.trim() ? "00" : endOfDay ? "59" : "00";
  const [year = 2026, month = 1, day = 1] = dateStr.split("-").map(Number);
  const [hour = 0, minute = 0] = effectiveTime.split(":").map(Number);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, Number(seconds));
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const parts = formatter.formatToParts(new Date(utcGuess));
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
    const asUtc = Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour") === 24 ? 0 : get("hour"),
      get("minute"),
      get("second"),
    );
    const offset = asUtc - utcGuess;
    return new Date(utcGuess - offset).toISOString();
  } catch {
    return new Date(utcGuess).toISOString();
  }
}

function formatBoardTimestamp(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function boardSourceLabel(source: BoardCardSource): string {
  if (!source.repo) return source.url;
  return source.number === null ? source.repo : `${source.repo}#${source.number}`;
}

function isSameCalendarDay(iso: string, now: Date, timeZone: string): boolean {
  const target = datePartsInTimeZone(new Date(iso), timeZone).date;
  const today = datePartsInTimeZone(now, timeZone).date;
  return target === today;
}

export function BoardPage(props: BoardPageProps) {
  const { t } = useText();
  const [viewMode, setViewMode] = createSignal<BoardViewMode>("all");
  const [channelFilter, setChannelFilter] = createSignal("");
  const [agentFilter, setAgentFilter] = createSignal("");
  const [tagFilter, setTagFilter] = createSignal("");
  const [needsYouOnly, setNeedsYouOnly] = createSignal(false);
  const [overdueOnly, setOverdueOnly] = createSignal(false);
  const [showCompleted, setShowCompleted] = createSignal(false);
  const [expandedParents, setExpandedParents] = createSignal<ReadonlySet<string>>(new Set());
  const [draggingCardId, setDraggingCardId] = createSignal<string | null>(null);

  const [editorOpen, setEditorOpen] = createSignal(false);
  const [editingCard, setEditingCard] = createSignal<BoardCard | null>(null);
  const [subtaskParent, setSubtaskParent] = createSignal<BoardCard | null>(null);
  const [formTitle, setFormTitle] = createSignal("");
  const [formDescription, setFormDescription] = createSignal("");
  const [formChannelId, setFormChannelId] = createSignal("");
  const [formStartDate, setFormStartDate] = createSignal("");
  const [formStartTime, setFormStartTime] = createSignal("");
  const [formDueDate, setFormDueDate] = createSignal("");
  const [formDueTime, setFormDueTime] = createSignal("");
  const [formTags, setFormTags] = createSignal("");
  const [formError, setFormError] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);

  const [cancelConfirm, setCancelConfirm] = createSignal<{
    cardId: string;
    activeSubtasks: readonly BoardActiveSubtask[];
  } | null>(null);

  const [openedCardId, setOpenedCardId] = createSignal<string | null>(null);
  const [openedDetails, setOpenedDetails] = createSignal<BoardCardDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = createSignal(false);
  const [detailsError, setDetailsError] = createSignal<string | null>(null);
  let detailsGeneration = 0;

  const timeZone = () => props.snapshot?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
  const allCards = () => props.snapshot?.cards ?? [];
  const openedCard = createMemo<BoardCard | null>(() => {
    const id = openedCardId();
    if (!id) return null;
    const detailed = openedDetails();
    if (detailed && detailed.card.id === id) return detailed.card;
    return allCards().find((card) => card.id === id) ?? null;
  });
  const openedSubtasks = createMemo<readonly BoardCard[]>(() => {
    const id = openedCardId();
    if (!id) return [];
    const detailed = openedDetails();
    if (detailed && detailed.card.id === id) return detailed.subtasks;
    return subtasksByParent().get(id) ?? [];
  });

  async function openCardDetails(card: BoardCard) {
    setOpenedCardId(card.id);
    setOpenedDetails(null);
    setDetailsError(null);
    if (!props.onLoadCardDetails) {
      setDetailsLoading(false);
      return;
    }
    const current = ++detailsGeneration;
    setDetailsLoading(true);
    try {
      const details = await props.onLoadCardDetails(card.id);
      if (current !== detailsGeneration) return;
      setOpenedDetails(details);
      setDetailsLoading(false);
    } catch (error) {
      if (current !== detailsGeneration) return;
      setDetailsError(error instanceof Error ? error.message : t("common.refreshFailed"));
      setDetailsLoading(false);
    }
  }

  function closeCardDetails() {
    detailsGeneration += 1;
    setOpenedCardId(null);
    setOpenedDetails(null);
    setDetailsLoading(false);
    setDetailsError(null);
  }
  const topLevelCards = createMemo(() =>
    allCards()
      .filter((card) => card.parentId === null)
      .sort((a, b) => a.rank - b.rank),
  );
  const subtasksByParent = createMemo(() => {
    const map = new Map<string, BoardCard[]>();
    for (const card of allCards()) {
      if (!card.parentId) continue;
      const list = map.get(card.parentId) ?? [];
      list.push(card);
      map.set(card.parentId, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.rank - b.rank);
    return map;
  });

  const agentNameById = createMemo(() => new Map(props.agents.map((agent) => [agent.id, agent.name])));
  const allTags = createMemo(() => {
    const tags = new Set<string>();
    for (const card of allCards()) {
      for (const tag of card.tags) tags.add(tag);
    }
    return [...tags].sort();
  });

  const hasActiveFilters = () =>
    Boolean(channelFilter() || agentFilter() || tagFilter() || needsYouOnly() || overdueOnly());

  function clearFilters() {
    setChannelFilter("");
    setAgentFilter("");
    setTagFilter("");
    setNeedsYouOnly(false);
    setOverdueOnly(false);
  }

  function matchesFilters(card: BoardCard): boolean {
    if (channelFilter() && card.channelId !== channelFilter()) return false;
    if (agentFilter() && !card.assignedAgentIds.includes(agentFilter())) return false;
    if (tagFilter() && !card.tags.includes(tagFilter())) return false;
    if (needsYouOnly() && card.status !== "needs_you") return false;
    if (overdueOnly() && !card.overdue) return false;
    return true;
  }

  const visibleColumns = createMemo<readonly BoardCardStatus[]>(() =>
    showCompleted() ? [...ACTIVE_COLUMNS, "done"] : ACTIVE_COLUMNS,
  );

  const filteredTopLevel = createMemo(() =>
    topLevelCards().filter((card) => {
      if (card.status === "cancelled" && !showCompleted()) return false;
      if (card.status === "done" && !showCompleted()) return false;
      return matchesFilters(card);
    }),
  );

  const myDayActive = createMemo(() =>
    allCards()
      .filter((card) => card.inMyDay && card.status !== "done" && card.status !== "cancelled" && matchesFilters(card))
      .sort((a, b) => a.rank - b.rank),
  );

  const myDayCompletedToday = createMemo(() => {
    const now = new Date();
    const tz = timeZone();
    return allCards().filter(
      (card) =>
        card.inMyDay &&
        card.status === "done" &&
        card.completedAt !== null &&
        isSameCalendarDay(card.completedAt, now, tz) &&
        matchesFilters(card),
    );
  });

  function openCreateDialog(parent: BoardCard | null = null) {
    const tz = timeZone();
    setEditingCard(null);
    setSubtaskParent(parent);
    setFormTitle("");
    setFormDescription("");
    setFormChannelId(parent?.channelId ?? props.channels[0]?.id ?? "");
    if (parent?.startAt) {
      const startParts = datePartsInTimeZone(new Date(parent.startAt), tz);
      setFormStartDate(startParts.date);
      setFormStartTime(startParts.time);
    } else {
      setFormStartDate("");
      setFormStartTime("");
    }
    if (parent?.dueAt) {
      const dueParts = datePartsInTimeZone(new Date(parent.dueAt), tz);
      setFormDueDate(dueParts.date);
      setFormDueTime(dueParts.time);
    } else {
      setFormDueDate("");
      setFormDueTime("");
    }
    setFormTags(parent ? parent.tags.join(", ") : "");
    setFormError(null);
    setEditorOpen(true);
  }

  function openEditDialog(card: BoardCard) {
    const tz = timeZone();
    setEditingCard(card);
    setSubtaskParent(null);
    setFormTitle(card.title);
    setFormDescription(card.description);
    setFormChannelId(card.channelId);
    if (card.startAt) {
      const startParts = datePartsInTimeZone(new Date(card.startAt), tz);
      setFormStartDate(startParts.date);
      setFormStartTime(startParts.time);
    } else {
      setFormStartDate("");
      setFormStartTime("");
    }
    if (card.dueAt) {
      const dueParts = datePartsInTimeZone(new Date(card.dueAt), tz);
      setFormDueDate(dueParts.date);
      setFormDueTime(dueParts.time);
    } else {
      setFormDueDate("");
      setFormDueTime("");
    }
    setFormTags(card.tags.join(", "));
    setFormError(null);
    setEditorOpen(true);
  }

  async function submitEditor(release: boolean) {
    const title = formTitle().trim();
    const channelId = formChannelId();
    const startDate = formStartDate().trim();
    const startTime = formStartTime().trim();
    const existing = editingCard();
    if (!title || !channelId) return;
    if ((startTime && !startDate) || (existing?.released && !startDate)) {
      setFormError(t("board.dialog.startDateRequiredError"));
      return;
    }
    const tz = timeZone();
    const startAt = startDate ? zonedDateTimeToIso(startDate, startTime, false, tz) : null;
    const dueDate = formDueDate().trim();
    const dueAt = dueDate ? zonedDateTimeToIso(dueDate, formDueTime(), true, tz) : null;
    if (dueAt !== null && startAt !== null && Date.parse(dueAt) < Date.parse(startAt)) {
      setFormError(t("board.dialog.dueBeforeStartError"));
      return;
    }
    const tags = formTags()
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    setSubmitting(true);
    setFormError(null);
    try {
      if (existing) {
        await props.onUpdate({
          cardId: existing.id,
          title,
          description: formDescription(),
          channelId,
          startAt,
          dueAt,
          tags,
        });
      } else {
        await props.onCreate({
          title,
          description: formDescription(),
          channelId,
          startAt,
          dueAt,
          tags,
          released: release,
          parentId: subtaskParent()?.id ?? null,
          addToMyDay: viewMode() === "my_day",
        });
      }
      setEditorOpen(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function moveSibling(card: BoardCard, direction: -1 | 1) {
    const siblings = card.parentId === null ? topLevelCards() : (subtasksByParent().get(card.parentId) ?? []);
    const ids = siblings.map((item) => item.id);
    const index = ids.indexOf(card.id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= ids.length) return;
    const reordered = [...ids];
    const [moved] = reordered.splice(index, 1);
    if (!moved) return;
    reordered.splice(nextIndex, 0, moved);
    await props.onReorder({ parentId: card.parentId, cardIds: reordered });
  }

  async function dropBefore(target: BoardCard) {
    const draggedId = draggingCardId();
    setDraggingCardId(null);
    if (!draggedId || draggedId === target.id) return;
    const dragged = allCards().find((item) => item.id === draggedId);
    if (!dragged || dragged.parentId !== target.parentId) return;
    const siblings = target.parentId === null ? topLevelCards() : (subtasksByParent().get(target.parentId) ?? []);
    const ids = siblings.map((item) => item.id).filter((id) => id !== draggedId);
    const targetIndex = ids.indexOf(target.id);
    if (targetIndex < 0) return;
    ids.splice(targetIndex, 0, draggedId);
    await props.onReorder({ parentId: target.parentId, cardIds: ids });
  }

  async function handleCancel(card: BoardCard) {
    const result = await props.onCancel({ cardId: card.id });
    if (result.requiresConfirmation) {
      setCancelConfirm({ cardId: card.id, activeSubtasks: result.activeSubtasks });
    }
  }

  async function confirmCancel() {
    const pending = cancelConfirm();
    if (!pending) return;
    setCancelConfirm(null);
    await props.onCancel({ cardId: pending.cardId, confirmStopRunning: true });
  }

  function toggleExpanded(cardId: string) {
    setExpandedParents((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }

  function renderCard(card: BoardCard, isSubtask = false) {
    const tz = timeZone();
    const subs = isSubtask ? [] : (subtasksByParent().get(card.id) ?? []);
    const expanded = () => expandedParents().has(card.id);
    const siblings = card.parentId === null ? topLevelCards() : (subtasksByParent().get(card.parentId) ?? []);
    const siblingIndex = () => siblings.findIndex((item) => item.id === card.id);

    return (
      <li
        class={`list-none rounded-xl border border-border bg-card p-3 shadow-xs transition-colors ${
          draggingCardId() === card.id ? "opacity-60" : ""
        }`}
        draggable={card.status !== "done" && card.status !== "cancelled" ? "true" : "false"}
        onDragStart={() => setDraggingCardId(card.id)}
        onDragEnd={() => setDraggingCardId(null)}
        onDragOver={(event) => {
          if (draggingCardId() && draggingCardId() !== card.id) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          void dropBefore(card);
        }}
      >
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0 flex-1">
            <Button
              variant="ghost"
              size="xs"
              class="h-auto justify-start whitespace-normal px-0 py-0 text-left font-medium text-sm text-foreground break-words hover:bg-transparent hover:underline"
              onClick={() => void openCardDetails(card)}
            >
              {card.title}
            </Button>
            <Show when={card.description.trim().length > 0}>
              <p class="mt-1 line-clamp-2 text-xs text-muted-foreground">{card.description}</p>
            </Show>
          </div>
          <div class="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={card.inMyDay ? t("board.card.removeFromMyDay") : t("board.card.addToMyDay")}
              title={card.inMyDay ? t("board.card.removeFromMyDay") : t("board.card.addToMyDay")}
              onClick={() => void props.onSetMyDay({ cardId: card.id, inMyDay: !card.inMyDay })}
            >
              <Show when={card.inMyDay} fallback={<Star class="size-3.5" />}>
                <StarOff class="size-3.5 text-amber-500" />
              </Show>
            </Button>
            <Show when={card.status !== "done" && card.status !== "cancelled"}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("board.card.moveUp")}
                title={t("board.card.moveUp")}
                disabled={siblingIndex() <= 0}
                onClick={() => void moveSibling(card, -1)}
              >
                <ArrowUp class="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("board.card.moveDown")}
                title={t("board.card.moveDown")}
                disabled={siblingIndex() < 0 || siblingIndex() >= siblings.length - 1}
                onClick={() => void moveSibling(card, 1)}
              >
                <ArrowDown class="size-3.5" />
              </Button>
            </Show>
          </div>
        </div>

        <div class="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge variant={card.channelAccessible ? "secondary" : "destructive-light"}>
            {card.channelTitle ?? t("board.card.channelDeleted")}
          </Badge>
          <Show when={card.external}>
            <Badge variant="warning-light">{t("board.flag.external")}</Badge>
          </Show>
          <Show when={card.overdue}>
            <Badge variant="destructive-light">{t("board.flag.overdue")}</Badge>
          </Show>
          <Show when={card.atRisk}>
            <Badge variant="warning-light">{t("board.flag.atRisk")}</Badge>
          </Show>
          <Show when={card.waitingForQuota}>
            <Badge variant="info-light">
              {card.quotaResetAt
                ? t("board.flag.quotaResetsAt", { time: formatBoardTimestamp(card.quotaResetAt, tz) })
                : card.quotaResetUnknown
                  ? t("board.flag.quotaResetUnknown")
                  : t("board.flag.waitingForQuota")}
            </Badge>
          </Show>
          <Show when={card.needsYouKind}>
            {(kind) => <Badge variant="warning-light">{t(NEEDS_YOU_KEYS[kind()])}</Badge>}
          </Show>
          <For each={card.tags}>{(tag) => <Badge variant="outline">{tag}</Badge>}</For>
        </div>

        <Show when={card.needsYouReason}>
          {(reason) => <p class="mt-1.5 text-xs text-amber-600 dark:text-amber-400">{reason()}</p>}
        </Show>

        <div class="mt-2 space-y-1 text-[11px] text-muted-foreground">
          <Show when={card.effectiveStartAt}>
            {(startAt) => <div>{t("board.card.startLabel", { time: formatBoardTimestamp(startAt(), tz) })}</div>}
          </Show>
          <Show when={card.dueAt}>
            {(dueAt) => <div>{t("board.card.dueLabel", { time: formatBoardTimestamp(dueAt(), tz) })}</div>}
          </Show>
          <Show when={card.completedAt}>
            {(completedAt) => (
              <div>{t("board.card.completedLabel", { time: formatBoardTimestamp(completedAt(), tz) })}</div>
            )}
          </Show>
          <div>
            <Show when={card.assignedAgentIds.length > 0} fallback={<span>{t("board.card.unassigned")}</span>}>
              <span>{card.assignedAgentIds.map((id) => agentNameById().get(id) ?? id).join(", ")}</span>
            </Show>
          </div>
        </div>

        <Show when={card.lastUpdate}>
          {(update) => (
            <p class="mt-2 line-clamp-2 rounded-md bg-muted/50 px-2 py-1 text-xs text-muted-foreground">{update()}</p>
          )}
        </Show>

        <Show when={card.safetyCheck}>
          {(check) => <BoardSafetyRecord check={check()} time={formatBoardTimestamp(check().checkedAt, timeZone())} />}
        </Show>

        <Show when={card.source}>
          {(source) => (
            <a
              href={source().url}
              target="_blank"
              rel="noreferrer"
              title={source().url}
              class="mt-2 inline-flex max-w-full items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
            >
              <ExternalLink class="size-3 shrink-0" />
              <span class="truncate">{boardSourceLabel(source())}</span>
            </a>
          )}
        </Show>

        <Show when={card.evidenceLinks.length > 0}>
          <div class="mt-2 flex flex-wrap gap-1.5">
            <For each={card.evidenceLinks}>
              {(link) => (
                <a
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  class="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
                >
                  <ExternalLink class="size-3" />
                  <span>{link.label}</span>
                </a>
              )}
            </For>
          </div>
        </Show>

        <Show when={card.parts.length > 1}>
          <div class="mt-2 space-y-1 border-t border-border/60 pt-2">
            <div class="text-[11px] font-medium text-muted-foreground">{t("board.card.parts")}</div>
            <For each={card.parts}>
              {(part) => (
                <div class="flex items-center justify-between gap-2 text-xs">
                  <span class="truncate">
                    {part.agentId ? (agentNameById().get(part.agentId) ?? part.agentId) : t("board.card.unassigned")} ·{" "}
                    {part.state}
                  </span>
                  <Show when={part.state === "failed" || part.state === "paused"}>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => void props.onRetry({ cardId: card.id, taskId: part.taskId })}
                    >
                      <RotateCcw class="size-3" />
                      <span>{t("board.card.retry")}</span>
                    </Button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>

        <Show when={!isSubtask && card.subtaskCount > 0}>
          <div class="mt-2 border-t border-border/60 pt-2">
            <Button variant="ghost" size="xs" onClick={() => toggleExpanded(card.id)}>
              <span>
                {t("board.card.subtaskProgress", {
                  done: card.completedSubtaskCount,
                  total: card.subtaskCount,
                })}
              </span>
            </Button>
            <Show when={expanded()}>
              <div class="mt-2 space-y-2 pl-2 border-l-2 border-border">
                <For each={subs}>{(sub) => renderCard(sub, true)}</For>
              </div>
            </Show>
          </div>
        </Show>

        <div class="mt-2.5 flex flex-wrap items-center gap-1 border-t border-border/60 pt-2">
          <Button variant="ghost" size="xs" onClick={() => void openCardDetails(card)}>
            <span>{t("server.connection.details")}</span>
          </Button>
          <Show when={card.channelAccessible}>
            <Button variant="ghost" size="xs" onClick={() => props.onOpenChannel(card.channelId)}>
              <ExternalLink class="size-3" />
              <span>{t("board.card.openChannel")}</span>
            </Button>
          </Show>
          <Show when={card.canEdit}>
            <Button variant="ghost" size="xs" onClick={() => openEditDialog(card)}>
              <Pencil class="size-3" />
              <span>{t("board.card.edit")}</span>
            </Button>
          </Show>
          <Show when={card.status === "backlog" && card.canEdit}>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => void props.onUpdate({ cardId: card.id, released: true })}
            >
              <span>{t("board.card.release")}</span>
            </Button>
          </Show>
          <Show when={card.released && card.requestMessageId === null && card.canEdit}>
            <Button variant="ghost" size="xs" onClick={() => void props.onUpdate({ cardId: card.id, released: false })}>
              <span>{t("board.card.moveToBacklog")}</span>
            </Button>
          </Show>
          <Show
            when={!isSubtask && card.requestMessageId === null && card.status !== "done" && card.status !== "cancelled"}
          >
            <Button variant="ghost" size="xs" onClick={() => openCreateDialog(card)}>
              <Plus class="size-3" />
              <span>{t("board.card.addSubtask")}</span>
            </Button>
          </Show>
          <Show when={card.canStop}>
            <Button variant="ghost" size="xs" onClick={() => void props.onStop({ cardId: card.id })}>
              <Square class="size-3" />
              <span>{t("board.card.stop")}</span>
            </Button>
          </Show>
          <Show when={card.canRetry}>
            <Button variant="secondary" size="xs" onClick={() => void props.onRetry({ cardId: card.id })}>
              <RotateCcw class="size-3" />
              <span>{t("board.card.retry")}</span>
            </Button>
          </Show>
          <Show when={card.status !== "done" && card.status !== "cancelled"}>
            <Button variant="destructive-ghost" size="xs" onClick={() => void handleCancel(card)}>
              <span>{t("board.card.cancel")}</span>
            </Button>
          </Show>
        </div>
      </li>
    );
  }

  return (
    <div class="flex h-full min-h-0 flex-col bg-background">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
        <div>
          <h1 class="text-lg font-semibold text-foreground">{t("board.page.title")}</h1>
          <p class="text-xs text-muted-foreground">
            {t("board.page.subtitle")} · {t("board.page.timeZone", { timeZone: timeZone() })}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
            <Button variant={viewMode() === "all" ? "secondary" : "ghost"} size="xs" onClick={() => setViewMode("all")}>
              {t("board.page.allCards")}
            </Button>
            <Button
              variant={viewMode() === "my_day" ? "secondary" : "ghost"}
              size="xs"
              onClick={() => setViewMode("my_day")}
            >
              <Sun class="size-3.5" />
              <span>{t("board.page.myDay")}</span>
            </Button>
          </div>
          <Show when={(props.snapshot?.overdueOutsideMyDayCount ?? 0) > 0}>
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setViewMode("all");
                setOverdueOnly(true);
              }}
            >
              <Badge variant="destructive-light">
                {t("board.page.overdueOutsideMyDay", { count: props.snapshot?.overdueOutsideMyDayCount ?? 0 })}
              </Badge>
            </Button>
          </Show>
          <Show when={props.outsideStart}>{(options) => <BoardOutsideStartButton {...options()} />}</Show>
          <Button size="sm" onClick={() => openCreateDialog(null)} disabled={props.channels.length === 0}>
            <Plus class="size-4" />
            <span>{t("board.page.newCard")}</span>
          </Button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 border-b border-border px-6 py-2.5">
        <div class="w-44">
          <NativeSelect
            size="sm"
            value={channelFilter()}
            onChange={(event) => setChannelFilter(event.currentTarget.value)}
            aria-label={t("board.filter.channel")}
            class="text-xs"
          >
            <option value="" selected={channelFilter() === ""}>
              {t("board.filter.channel")}
            </option>
            <For each={props.channels}>
              {(channel) => (
                <option value={channel.id} selected={channel.id === channelFilter()}>
                  {channel.title}
                </option>
              )}
            </For>
          </NativeSelect>
        </div>
        <div class="w-44">
          <NativeSelect
            size="sm"
            value={agentFilter()}
            onChange={(event) => setAgentFilter(event.currentTarget.value)}
            aria-label={t("board.filter.agent")}
            class="text-xs"
          >
            <option value="" selected={agentFilter() === ""}>
              {t("board.filter.agent")}
            </option>
            <For each={props.agents}>
              {(agent) => (
                <option value={agent.id} selected={agent.id === agentFilter()}>
                  {agent.name}
                </option>
              )}
            </For>
          </NativeSelect>
        </div>
        <Show when={allTags().length > 0}>
          <div class="w-36">
            <NativeSelect
              size="sm"
              value={tagFilter()}
              onChange={(event) => setTagFilter(event.currentTarget.value)}
              aria-label={t("board.filter.tag")}
              class="text-xs"
            >
              <option value="" selected={tagFilter() === ""}>
                {t("board.filter.tag")}
              </option>
              <For each={allTags()}>
                {(tag) => (
                  <option value={tag} selected={tag === tagFilter()}>
                    {tag}
                  </option>
                )}
              </For>
            </NativeSelect>
          </div>
        </Show>
        <label
          for="board-filter-needs-you"
          class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground"
        >
          <Checkbox
            id="board-filter-needs-you"
            checked={needsYouOnly()}
            onChange={(event) => setNeedsYouOnly(event.currentTarget.checked)}
          />
          <span>{t("board.filter.needsYou")}</span>
        </label>
        <Show when={viewMode() === "all"}>
          <label
            for="board-filter-show-completed"
            class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground"
          >
            <Checkbox
              id="board-filter-show-completed"
              checked={showCompleted()}
              onChange={(event) => setShowCompleted(event.currentTarget.checked)}
            />
            <span>{t("board.page.showCompleted")}</span>
          </label>
        </Show>
        <Show when={hasActiveFilters()}>
          <Button variant="ghost" size="xs" onClick={clearFilters}>
            {t("board.filter.clear")}
          </Button>
        </Show>
      </div>

      <Show when={props.error}>
        {(error) => (
          <div class="mx-6 mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error()}
          </div>
        )}
      </Show>

      <div class="min-h-0 flex-1 overflow-auto p-6">
        <Show
          when={!props.loading || props.snapshot !== null}
          fallback={
            <div class="flex h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              <span>{t("board.page.loading")}</span>
            </div>
          }
        >
          <Show
            when={viewMode() === "all"}
            fallback={
              <div class="mx-auto max-w-3xl space-y-6">
                <Show
                  when={myDayActive().length > 0 || myDayCompletedToday().length > 0}
                  fallback={<p class="text-sm text-muted-foreground">{t("board.page.myDayEmpty")}</p>}
                >
                  <div class="space-y-3">
                    <For each={myDayActive()}>{(card) => renderCard(card)}</For>
                  </div>
                  <Show when={myDayCompletedToday().length > 0}>
                    <div class="space-y-2 border-t border-border pt-4">
                      <h2 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {t("board.page.completedToday")}
                      </h2>
                      <div class="space-y-3">
                        <For each={myDayCompletedToday()}>{(card) => renderCard(card)}</For>
                      </div>
                    </div>
                  </Show>
                </Show>
              </div>
            }
          >
            <div
              class={`grid min-h-full min-w-[900px] gap-4 ${visibleColumns().length === 6 ? "grid-cols-6" : "grid-cols-5"}`}
            >
              <For each={visibleColumns()}>
                {(column) => {
                  const columnCards = createMemo(() => filteredTopLevel().filter((card) => card.status === column));
                  const showDoneTotal = () =>
                    column === "done" &&
                    !hasActiveFilters() &&
                    props.doneTotalCount != null &&
                    props.doneTotalCount > columnCards().length;
                  const doneBadgeText = () =>
                    showDoneTotal()
                      ? t("chat.table.filterMatches", {
                          shown: columnCards().length,
                          total: props.doneTotalCount ?? columnCards().length,
                        })
                      : String(columnCards().length);
                  return (
                    <section class="flex min-h-[240px] flex-col rounded-xl border border-border/70 bg-muted/20 p-3">
                      <header class="mb-3 flex items-center justify-between">
                        <h2 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          {t(COLUMN_LABEL_KEYS[column])}
                        </h2>
                        <Badge variant="secondary">{doneBadgeText()}</Badge>
                      </header>
                      <div class="flex-1 space-y-2.5">
                        <For each={columnCards()}>{(card) => renderCard(card)}</For>
                      </div>
                      <Show when={column === "done" && props.doneHasMore && props.onLoadMoreDone}>
                        <Button
                          variant="outline"
                          size="xs"
                          class="mt-3 w-full"
                          disabled={props.loadingMoreDone}
                          onClick={() => props.onLoadMoreDone?.()}
                        >
                          <Show when={props.loadingMoreDone} fallback={<span>{t("marketplace.loadMore")}</span>}>
                            <Spinner />
                            <span>{t("common.loading")}</span>
                          </Show>
                        </Button>
                      </Show>
                    </section>
                  );
                }}
              </For>
            </div>
          </Show>
        </Show>
      </div>

      <Dialog.Root open={editorOpen()} onOpenChange={setEditorOpen}>
        <Dialog.Portal>
          <Dialog.Overlay class="ui-dialog-overlay">
            <Dialog.Content as="section" class="ui-dialog-content ui-confirm-dialog w-full max-w-lg">
              <div class="overflow-y-auto p-5">
                <Dialog.Title class="text-base font-semibold text-foreground">
                  {editingCard()
                    ? t("board.dialog.editTitle")
                    : subtaskParent()
                      ? t("board.dialog.createSubtaskTitle")
                      : t("board.dialog.createTitle")}
                </Dialog.Title>
                <div class="mt-4 space-y-3">
                  <div>
                    <label for="board-card-title" class="mb-1 block text-xs font-medium text-foreground">
                      {t("board.dialog.titleLabel")}
                    </label>
                    <Input
                      id="board-card-title"
                      value={formTitle()}
                      onInput={(event) => setFormTitle(event.currentTarget.value)}
                      placeholder={t("board.dialog.titlePlaceholder")}
                    />
                  </div>
                  <div>
                    <label for="board-card-description" class="mb-1 block text-xs font-medium text-foreground">
                      {t("board.dialog.descriptionLabel")}
                    </label>
                    <Textarea
                      id="board-card-description"
                      value={formDescription()}
                      onInput={(event) => setFormDescription(event.currentTarget.value)}
                      placeholder={t("board.dialog.descriptionPlaceholder")}
                      rows={3}
                    />
                  </div>
                  <div>
                    <label for="board-card-channel" class="mb-1 block text-xs font-medium text-foreground">
                      {t("board.dialog.channelLabel")}
                    </label>
                    <NativeSelect
                      id="board-card-channel"
                      value={formChannelId()}
                      onChange={(event) => setFormChannelId(event.currentTarget.value)}
                    >
                      <For each={props.channels}>
                        {(channel) => (
                          <option value={channel.id} selected={channel.id === formChannelId()}>
                            {channel.title}
                          </option>
                        )}
                      </For>
                    </NativeSelect>
                  </div>
                  <div class="grid grid-cols-2 gap-3">
                    <div>
                      <label for="board-card-start-date" class="mb-1 block text-xs font-medium text-foreground">
                        {t("board.dialog.startDateLabel")}
                      </label>
                      <Input
                        id="board-card-start-date"
                        type="date"
                        value={formStartDate()}
                        onInput={(event) => setFormStartDate(event.currentTarget.value)}
                      />
                    </div>
                    <div>
                      <label for="board-card-start-time" class="mb-1 block text-xs font-medium text-foreground">
                        {t("board.dialog.startTimeLabel")}
                      </label>
                      <Input
                        id="board-card-start-time"
                        type="time"
                        value={formStartTime()}
                        onInput={(event) => setFormStartTime(event.currentTarget.value)}
                      />
                    </div>
                  </div>
                  <p class="-mt-1.5 text-[11px] text-muted-foreground">{t("board.dialog.startHint")}</p>
                  <div class="grid grid-cols-2 gap-3">
                    <div>
                      <label for="board-card-due-date" class="mb-1 block text-xs font-medium text-foreground">
                        {t("board.dialog.dueDateLabel")}
                      </label>
                      <Input
                        id="board-card-due-date"
                        type="date"
                        value={formDueDate()}
                        onInput={(event) => setFormDueDate(event.currentTarget.value)}
                      />
                    </div>
                    <div>
                      <label for="board-card-due-time" class="mb-1 block text-xs font-medium text-foreground">
                        {t("board.dialog.dueTimeLabel")}
                      </label>
                      <Input
                        id="board-card-due-time"
                        type="time"
                        value={formDueTime()}
                        onInput={(event) => setFormDueTime(event.currentTarget.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <label for="board-card-tags" class="mb-1 block text-xs font-medium text-foreground">
                      {t("board.dialog.tagsLabel")}
                    </label>
                    <Input
                      id="board-card-tags"
                      value={formTags()}
                      onInput={(event) => setFormTags(event.currentTarget.value)}
                      placeholder={t("board.dialog.tagsPlaceholder")}
                    />
                  </div>
                  <Show when={formError()}>{(error) => <p class="text-xs text-destructive">{error()}</p>}</Show>
                </div>
                <div class="mt-5 flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setEditorOpen(false)}>
                    {t("board.dialog.cancel")}
                  </Button>
                  <Show
                    when={editingCard()}
                    fallback={
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={submitting() || !formTitle().trim() || !formChannelId()}
                          onClick={() => void submitEditor(false)}
                        >
                          {t("board.dialog.saveBacklog")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={submitting() || !formTitle().trim() || !formChannelId()}
                          onClick={() => void submitEditor(true)}
                        >
                          {t("board.dialog.saveSchedule")}
                        </Button>
                      </>
                    }
                  >
                    <Button
                      size="sm"
                      disabled={
                        submitting() ||
                        !formTitle().trim() ||
                        !formChannelId() ||
                        (editingCard()?.released === true && !formStartDate().trim())
                      }
                      onClick={() => void submitEditor(false)}
                    >
                      {t("board.dialog.saveChanges")}
                    </Button>
                  </Show>
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={openedCardId() !== null}
        onOpenChange={(open: boolean) => {
          if (!open) closeCardDetails();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay class="ui-dialog-overlay">
            <Dialog.Content as="section" class="ui-dialog-content ui-confirm-dialog w-full max-w-xl">
              <Show when={openedCard()}>
                {(card) => {
                  const channelVariant = () => (card().channelAccessible ? "secondary" : "destructive-light");
                  const tz = () => timeZone();
                  return (
                    <div class="max-h-[80vh] overflow-y-auto p-5">
                      <Dialog.Title class="text-base font-semibold text-foreground break-words">
                        {card().title}
                      </Dialog.Title>
                      <div class="mt-2 flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary">{t(COLUMN_LABEL_KEYS[card().status])}</Badge>
                        <Badge variant={channelVariant()}>
                          {card().channelTitle ?? t("board.card.channelDeleted")}
                        </Badge>
                        <Show when={card().external}>
                          <Badge variant="warning-light">{t("board.flag.external")}</Badge>
                        </Show>
                        <Show when={card().overdue}>
                          <Badge variant="destructive-light">{t("board.flag.overdue")}</Badge>
                        </Show>
                        <Show when={card().atRisk}>
                          <Badge variant="warning-light">{t("board.flag.atRisk")}</Badge>
                        </Show>
                        <Show when={card().needsYouKind}>
                          {(kind) => <Badge variant="warning-light">{t(NEEDS_YOU_KEYS[kind()])}</Badge>}
                        </Show>
                        <For each={card().tags}>{(tag) => <Badge variant="outline">{tag}</Badge>}</For>
                      </div>

                      <Show when={card().description.trim().length > 0}>
                        <p class="mt-3 whitespace-pre-wrap break-words text-xs text-foreground">{card().description}</p>
                      </Show>

                      <Show when={card().needsYouReason}>
                        {(reason) => <p class="mt-2 text-xs text-amber-600 dark:text-amber-400">{reason()}</p>}
                      </Show>

                      <div class="mt-3 space-y-1 text-xs text-muted-foreground">
                        <Show when={card().effectiveStartAt}>
                          {(startAt) => (
                            <div>{t("board.card.startLabel", { time: formatBoardTimestamp(startAt(), tz()) })}</div>
                          )}
                        </Show>
                        <Show when={card().dueAt}>
                          {(dueAt) => (
                            <div>{t("board.card.dueLabel", { time: formatBoardTimestamp(dueAt(), tz()) })}</div>
                          )}
                        </Show>
                        <Show when={card().completedAt}>
                          {(completedAt) => (
                            <div>
                              {t("board.card.completedLabel", { time: formatBoardTimestamp(completedAt(), tz()) })}
                            </div>
                          )}
                        </Show>
                        <div>
                          <Show
                            when={card().assignedAgentIds.length > 0}
                            fallback={<span>{t("board.card.unassigned")}</span>}
                          >
                            <span>
                              {card()
                                .assignedAgentIds.map((id) => agentNameById().get(id) ?? id)
                                .join(", ")}
                            </span>
                          </Show>
                        </div>
                      </div>

                      <Show when={card().source}>
                        {(source) => (
                          <a
                            href={source().url}
                            target="_blank"
                            rel="noreferrer"
                            title={source().url}
                            class="mt-3 inline-flex max-w-full items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
                          >
                            <ExternalLink class="size-3 shrink-0" />
                            <span class="truncate">{boardSourceLabel(source())}</span>
                          </a>
                        )}
                      </Show>

                      <div class="mt-4 space-y-2 border-t border-border/60 pt-3">
                        <div class="text-xs font-medium text-foreground">{t("sitePage.site.latest")}</div>
                        <Show
                          when={!detailsLoading()}
                          fallback={
                            <div class="flex items-center gap-2 text-xs text-muted-foreground">
                              <Spinner />
                              <span>{t("skill.loadingDetails")}</span>
                            </div>
                          }
                        >
                          <Show
                            when={!detailsError()}
                            fallback={
                              <div class="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                                <span>{detailsError()}</span>
                                <Button variant="ghost" size="xs" onClick={() => void openCardDetails(card())}>
                                  <RotateCcw class="size-3" />
                                  <span>{t("board.card.retry")}</span>
                                </Button>
                              </div>
                            }
                          >
                            <Show
                              when={card().lastUpdate}
                              fallback={
                                <p class="text-xs text-muted-foreground">{t("common.statusMessages.noAnswer")}</p>
                              }
                            >
                              {(update) => (
                                <p class="whitespace-pre-wrap break-words rounded-md bg-muted/50 px-2.5 py-2 text-xs text-foreground">
                                  {update()}
                                </p>
                              )}
                            </Show>
                            <Show when={card().evidenceLinks.length > 0}>
                              <div class="pt-1">
                                <div class="mb-1 text-xs font-medium text-foreground">{t("email.signature.links")}</div>
                                <div class="flex flex-wrap gap-2">
                                  <For each={card().evidenceLinks}>
                                    {(link) => (
                                      <a
                                        href={link.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        class="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
                                      >
                                        <ExternalLink class="size-3 shrink-0" />
                                        <span>{link.label}</span>
                                      </a>
                                    )}
                                  </For>
                                </div>
                              </div>
                            </Show>
                          </Show>
                        </Show>
                      </div>

                      <Show when={card().parts.length > 0}>
                        <div class="mt-4 space-y-1.5 border-t border-border/60 pt-3">
                          <div class="text-xs font-medium text-foreground">{t("board.card.parts")}</div>
                          <For each={card().parts}>
                            {(part) => (
                              <div class="flex items-center justify-between gap-2 text-xs">
                                <span class="truncate">
                                  {part.agentId
                                    ? (agentNameById().get(part.agentId) ?? part.agentId)
                                    : t("board.card.unassigned")}{" "}
                                  · {part.state}
                                </span>
                                <Show when={part.state === "failed" || part.state === "paused"}>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => void props.onRetry({ cardId: card().id, taskId: part.taskId })}
                                  >
                                    <RotateCcw class="size-3" />
                                    <span>{t("board.card.retry")}</span>
                                  </Button>
                                </Show>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>

                      <Show when={openedSubtasks().length > 0}>
                        <div class="mt-4 space-y-2 border-t border-border/60 pt-3">
                          <div class="text-xs font-medium text-foreground">
                            {t("board.card.subtaskProgress", {
                              done: card().completedSubtaskCount,
                              total: card().subtaskCount,
                            })}
                          </div>
                          <div class="space-y-2">
                            <For each={openedSubtasks()}>
                              {(sub) => (
                                <div class="rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs">
                                  <div class="flex items-center justify-between gap-2">
                                    <span class="font-medium text-foreground">{sub.title}</span>
                                    <Badge variant="secondary">{t(COLUMN_LABEL_KEYS[sub.status])}</Badge>
                                  </div>
                                  <Show when={sub.lastUpdate}>
                                    {(update) => (
                                      <p class="mt-1.5 whitespace-pre-wrap break-words text-muted-foreground">
                                        {update()}
                                      </p>
                                    )}
                                  </Show>
                                  <Show when={sub.evidenceLinks.length > 0}>
                                    <div class="mt-1.5 flex flex-wrap gap-1.5">
                                      <For each={sub.evidenceLinks}>
                                        {(link) => (
                                          <a
                                            href={link.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            class="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                                          >
                                            <ExternalLink class="size-3 shrink-0" />
                                            <span>{link.label}</span>
                                          </a>
                                        )}
                                      </For>
                                    </div>
                                  </Show>
                                </div>
                              )}
                            </For>
                          </div>
                        </div>
                      </Show>

                      <div class="mt-5 flex flex-wrap justify-end gap-2 border-t border-border/60 pt-3">
                        <Show when={card().channelAccessible}>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              const channelId = card().channelId;
                              closeCardDetails();
                              props.onOpenChannel(channelId);
                            }}
                          >
                            <ExternalLink class="size-3.5" />
                            <span>{t("board.card.openChannel")}</span>
                          </Button>
                        </Show>
                        <Show when={card().canEdit}>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              const target = card();
                              closeCardDetails();
                              openEditDialog(target);
                            }}
                          >
                            <Pencil class="size-3.5" />
                            <span>{t("board.card.edit")}</span>
                          </Button>
                        </Show>
                        <Button variant="ghost" size="sm" onClick={closeCardDetails}>
                          {t("common.close")}
                        </Button>
                      </div>
                    </div>
                  );
                }}
              </Show>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={cancelConfirm() !== null} onOpenChange={(open: boolean) => !open && setCancelConfirm(null)}>
        <Dialog.Portal>
          <Dialog.Overlay class="ui-dialog-overlay">
            <Dialog.Content as="section" class="ui-dialog-content ui-confirm-dialog w-full max-w-md">
              <div class="p-5">
                <Dialog.Title class="text-base font-semibold text-foreground">
                  {t("board.dialog.cancelConfirmTitle")}
                </Dialog.Title>
                <p class="mt-2 text-xs text-muted-foreground">{t("board.dialog.cancelConfirmBody")}</p>
                <ul class="mt-2 list-disc pl-5 text-xs text-foreground">
                  <For each={cancelConfirm()?.activeSubtasks ?? []}>{(sub) => <li>{sub.title}</li>}</For>
                </ul>
                <div class="mt-5 flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setCancelConfirm(null)}>
                    {t("board.dialog.keepRunning")}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => void confirmCancel()}>
                    {t("board.dialog.cancelConfirmAction")}
                  </Button>
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
