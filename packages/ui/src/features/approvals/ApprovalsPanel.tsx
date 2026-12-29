import type {
  AgentRuntimeApproval,
  AgentRuntimePrompt,
  ApprovalInboxItem,
  BrowserTakeoverRequest,
  ResolveApprovalInboxItemInput,
  RespondToApprovalInput,
  RespondToBrowserTakeoverInput,
  RespondToPromptInput,
} from "@openbot/contracts/ipc";
import { isSafeApprovalExternalUrl, MCP_ELICITATION_DECISION_QUESTION_ID } from "@openbot/contracts/ipc";
import { UI_CONFIRM_ACTION_QUESTION_ID } from "@openbot/contracts/ui-blocks";
import {
  Button,
  CircleCheck,
  ExternalLink,
  Globe2,
  MessageSquare,
  MessageSquareText,
  ShieldCheck,
  Spinner,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Dynamic } from "@solidjs/web";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";

export type ApprovalsFilter = "pending" | "approvals" | "decisions" | "resolved";

export interface ApprovalChatTarget {
  agentId?: string | null | undefined;
  channelId?: string | null | undefined;
  threadId?: string | null | undefined;
}

export interface ApprovalsPanelProps {
  items: readonly ApprovalInboxItem[];
  pendingPrompts: readonly AgentRuntimePrompt[];
  pendingApprovals: readonly AgentRuntimeApproval[];
  pendingBrowserTakeovers: readonly BrowserTakeoverRequest[];
  inboxSupported?: boolean | undefined;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  busyKeys?: Readonly<Record<string, boolean>> | undefined;
  cardErrors?: Readonly<Record<string, string>> | undefined;
  agents?: readonly { id: string; name: string }[] | undefined;
  channels?: readonly { id: string; title: string }[] | undefined;
  onResolveItem?: ((input: ResolveApprovalInboxItemInput) => void) | undefined;
  onRespondToPrompt?: ((input: RespondToPromptInput) => void) | undefined;
  onRespondToApproval?: ((input: RespondToApprovalInput) => void) | undefined;
  onRespondToBrowserTakeover?: ((input: RespondToBrowserTakeoverInput) => void) | undefined;
  onOpenChat?: ((target: ApprovalChatTarget) => void) | undefined;
  onOpenExternalUrl?: ((url: string) => void) | undefined;
  now?: number | undefined;
}

type FeedEntry =
  | { key: string; entryType: "item"; sortAt: number; item: ApprovalInboxItem }
  | { key: string; entryType: "prompt"; sortAt: number; prompt: AgentRuntimePrompt }
  | { key: string; entryType: "approval"; sortAt: number; approval: AgentRuntimeApproval }
  | { key: string; entryType: "takeover"; sortAt: number; takeover: BrowserTakeoverRequest };

const CONFIRM_OPTION_PATTERN =
  /^(approve|approved|allow|accept|confirm|yes|proceed|go ahead|reject|decline|deny|cancel|no|keep draft)$/i;

function isInlineChoicePrompt(prompt: AgentRuntimePrompt): boolean {
  if (prompt.questions.length !== 1) return false;
  const question = prompt.questions[0];
  if (!question) return false;
  if (question.isSecret || question.multiSelect === true) return false;
  if (question.id === MCP_ELICITATION_DECISION_QUESTION_ID) return false;
  return (question.options?.length ?? 0) > 0;
}

function isConfirmStylePrompt(prompt: AgentRuntimePrompt): boolean {
  if (!isInlineChoicePrompt(prompt)) return false;
  const question = prompt.questions[0];
  if (!question?.options || question.options.length === 0) return false;
  if (question.id === UI_CONFIRM_ACTION_QUESTION_ID || /confirm|approval|approve/i.test(question.id)) return true;
  return question.options.length <= 3 && question.options.every((opt) => CONFIRM_OPTION_PATTERN.test(opt.label.trim()));
}

let cachedRelativeTimeFormat: Intl.RelativeTimeFormat | null = null;
let cachedDateTimeFormat: Intl.DateTimeFormat | null = null;

function relativeTimeFormat(): Intl.RelativeTimeFormat {
  cachedRelativeTimeFormat ??= new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  return cachedRelativeTimeFormat;
}

function dateTimeFormat(): Intl.DateTimeFormat {
  cachedDateTimeFormat ??= new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  return cachedDateTimeFormat;
}

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatRelativeTime(value: string | null | undefined, nowMs: number, justNowLabel: string): string | null {
  if (!value) return null;
  const timestamp = parseTimestamp(value);
  if (timestamp <= 0) return null;
  const diffSeconds = Math.round((timestamp - nowMs) / 1000);
  const absSeconds = Math.abs(diffSeconds);
  if (absSeconds < 45) return justNowLabel;
  const rtf = relativeTimeFormat();
  if (absSeconds < 3600) return rtf.format(Math.round(diffSeconds / 60), "minute");
  if (absSeconds < 86400) return rtf.format(Math.round(diffSeconds / 3600), "hour");
  if (absSeconds < 86400 * 7) return rtf.format(Math.round(diffSeconds / 86400), "day");
  return dateTimeFormat().format(new Date(timestamp));
}

function formatPermissionsSummary(
  approval: AgentRuntimeApproval,
  readLabel: string,
  writeLabel: string,
  networkLabel: string,
): string | null {
  const perms = approval.permissions;
  if (!perms) return null;
  const parts: string[] = [];
  if (perms.fileSystem.read.length > 0) parts.push(`${readLabel}: ${perms.fileSystem.read.join(", ")}`);
  if (perms.fileSystem.write.length > 0) parts.push(`${writeLabel}: ${perms.fileSystem.write.join(", ")}`);
  if (perms.network) parts.push(networkLabel);
  return parts.length > 0 ? parts.join(" | ") : null;
}

export function approvalEntryKey(entry: {
  kind: "item" | "prompt" | "approval" | "takeover";
  id: string | number;
}): string {
  return `${entry.kind}:${String(entry.id)}`;
}

function StatusBadge(props: { status: ApprovalInboxItem["status"] }) {
  const { t } = useText();
  const label = () => {
    switch (props.status) {
      case "approved":
        return t("approvals.status.approved");
      case "declined":
        return t("approvals.status.declined");
      case "done":
        return t("approvals.status.done");
      default:
        return t("approvals.status.pending");
    }
  };
  return (
    <span class="approvals-badge" data-status={props.status}>
      {label()}
    </span>
  );
}

export function ApprovalsPanel(props: ApprovalsPanelProps) {
  const { t } = useText();
  const [filter, setFilter] = createSignal<ApprovalsFilter>("pending");
  const nowMs = () => props.now ?? Date.now();
  const agentNameById = createMemo(() => new Map((props.agents ?? []).map((agent) => [agent.id, agent.name])));
  const channelTitleById = createMemo(
    () => new Map((props.channels ?? []).map((channel) => [channel.id, channel.title])),
  );

  const resolveSourceLabel = (target: {
    sourceChannelId?: string | null | undefined;
    sourceAgentId?: string | null | undefined;
    sourceLabel?: string | null | undefined;
  }): string | null => {
    if (target.sourceChannelId) {
      const channelTitle = channelTitleById().get(target.sourceChannelId);
      if (channelTitle) return `#${channelTitle}`;
    }
    if (target.sourceAgentId) {
      const agentName = agentNameById().get(target.sourceAgentId);
      if (agentName) return agentName;
    }
    return target.sourceLabel ?? null;
  };

  const pendingItems = createMemo(() => props.items.filter((item) => item.status === "pending"));
  const resolvedItems = createMemo(() =>
    props.items
      .filter((item) => item.status !== "pending")
      .sort((a, b) => parseTimestamp(b.resolvedAt ?? b.updatedAt) - parseTimestamp(a.resolvedAt ?? a.updatedAt)),
  );

  const pendingEntries = createMemo<FeedEntry[]>(() => {
    const entries: FeedEntry[] = [];
    for (const takeover of props.pendingBrowserTakeovers) {
      entries.push({
        key: approvalEntryKey({ kind: "takeover", id: takeover.requestId }),
        entryType: "takeover",
        sortAt: Number.MAX_SAFE_INTEGER,
        takeover,
      });
    }
    for (const approval of props.pendingApprovals) {
      entries.push({
        key: approvalEntryKey({ kind: "approval", id: approval.requestId }),
        entryType: "approval",
        sortAt: Number.MAX_SAFE_INTEGER - 1,
        approval,
      });
    }
    for (const prompt of props.pendingPrompts) {
      entries.push({
        key: approvalEntryKey({ kind: "prompt", id: prompt.requestId }),
        entryType: "prompt",
        sortAt: Number.MAX_SAFE_INTEGER - 2,
        prompt,
      });
    }
    for (const item of pendingItems()) {
      entries.push({
        key: approvalEntryKey({ kind: "item", id: item.id }),
        entryType: "item",
        sortAt: parseTimestamp(item.updatedAt),
        item,
      });
    }
    return entries;
  });

  const approvalEntries = createMemo(() =>
    pendingEntries().filter((entry) => {
      if (entry.entryType === "approval" || entry.entryType === "takeover") return true;
      if (entry.entryType === "prompt") return isConfirmStylePrompt(entry.prompt);
      return entry.item.kind === "approval";
    }),
  );

  const decisionEntries = createMemo(() =>
    pendingEntries().filter((entry) => {
      if (entry.entryType === "prompt") return !isConfirmStylePrompt(entry.prompt);
      if (entry.entryType === "item") return entry.item.kind === "decision";
      return false;
    }),
  );

  const resolvedEntries = createMemo<FeedEntry[]>(() =>
    resolvedItems().map((item) => ({
      key: approvalEntryKey({ kind: "item", id: item.id }),
      entryType: "item",
      sortAt: parseTimestamp(item.resolvedAt ?? item.updatedAt),
      item,
    })),
  );

  const visibleEntries = createMemo(() => {
    switch (filter()) {
      case "approvals":
        return approvalEntries();
      case "decisions":
        return decisionEntries();
      case "resolved":
        return resolvedEntries();
      default:
        return pendingEntries();
    }
  });

  const counts = createMemo(() => ({
    pending: pendingEntries().length,
    approvals: approvalEntries().length,
    decisions: decisionEntries().length,
    resolved: resolvedEntries().length,
  }));

  const isBusy = (key: string) => props.busyKeys?.[key] === true;
  const cardError = (key: string) => props.cardErrors?.[key] ?? null;

  const emptyCopy = () => {
    switch (filter()) {
      case "approvals":
        return {
          title: t("approvals.empty.approvalsTitle"),
          description: t("approvals.empty.approvalsDescription"),
        };
      case "decisions":
        return {
          title: t("approvals.empty.decisionsTitle"),
          description: t("approvals.empty.decisionsDescription"),
        };
      case "resolved":
        return {
          title: t("approvals.empty.resolvedTitle"),
          description: t("approvals.empty.resolvedDescription"),
        };
      default:
        return {
          title: t("approvals.empty.pendingTitle"),
          description: t("approvals.empty.pendingDescription"),
        };
    }
  };

  return (
    <div class="approvals-panel">
      <div class="approvals-topbar">
        <p class="approvals-subtitle">{t("approvals.page.subtitle")}</p>
        <fieldset class="approvals-filters" aria-label={t("approvals.filter.label")}>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="approvals-filter-pill"
            aria-pressed={filter() === "pending" ? "true" : "false"}
            onClick={() => setFilter("pending")}
          >
            {t("approvals.filter.pending", { count: counts().pending })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="approvals-filter-pill"
            aria-pressed={filter() === "approvals" ? "true" : "false"}
            onClick={() => setFilter("approvals")}
          >
            {t("approvals.filter.approvals", { count: counts().approvals })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="approvals-filter-pill"
            aria-pressed={filter() === "decisions" ? "true" : "false"}
            onClick={() => setFilter("decisions")}
          >
            {t("approvals.filter.decisions", { count: counts().decisions })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            class="approvals-filter-pill"
            aria-pressed={filter() === "resolved" ? "true" : "false"}
            onClick={() => setFilter("resolved")}
          >
            {t("approvals.filter.resolved", { count: counts().resolved })}
          </Button>
        </fieldset>
      </div>

      <Show when={props.inboxSupported === false}>
        <div class="approvals-notice" role="status">
          {t("approvals.page.inboxUnsupported")}
        </div>
      </Show>

      <Show when={props.error}>
        {(message) => (
          <div class="approvals-error" role="alert">
            <span>{message()}</span>
            <Button variant="outline" size="sm" type="button" onClick={props.onRetry}>
              {t("approvals.page.retry")}
            </Button>
          </div>
        )}
      </Show>

      <Show
        when={!props.loading || pendingEntries().length > 0 || resolvedEntries().length > 0}
        fallback={
          <div class="approvals-state" role="status">
            <Spinner />
            <span>{t("approvals.page.loading")}</span>
          </div>
        }
      >
        <Show
          when={visibleEntries().length > 0}
          fallback={
            <div class="approvals-empty" role="status">
              <div class="approvals-empty-icon" aria-hidden="true">
                <CircleCheck class="approvals-icon" />
              </div>
              <h3 class="approvals-empty-title">{emptyCopy().title}</h3>
              <p class="approvals-empty-description">{emptyCopy().description}</p>
            </div>
          }
        >
          <ul class="approvals-grid">
            <For each={visibleEntries()} keyed={(entry) => entry.key}>
              {(entry) => {
                const busy = () => isBusy(entry().key);
                const error = () => cardError(entry().key);
                const itemEntry = () => {
                  const current = entry();
                  return current.entryType === "item" ? current.item : undefined;
                };
                const approvalEntry = () => {
                  const current = entry();
                  return current.entryType === "approval" ? current.approval : undefined;
                };
                const takeoverEntry = () => {
                  const current = entry();
                  return current.entryType === "takeover" ? current.takeover : undefined;
                };
                const promptEntry = () => {
                  const current = entry();
                  return current.entryType === "prompt" ? current.prompt : undefined;
                };

                return (
                  <Switch>
                    <Match when={itemEntry()}>
                      {(item) => {
                        const source = () =>
                          resolveSourceLabel({
                            sourceChannelId: item().sourceChannelId,
                            sourceAgentId: item().sourceAgentId,
                            sourceLabel: item().sourceLabel,
                          });
                        const safeUrl = () =>
                          isSafeApprovalExternalUrl(item().externalUrl) ? item().externalUrl : null;
                        const relativeTime = () =>
                          formatRelativeTime(
                            item().status === "pending" ? item().updatedAt : (item().resolvedAt ?? item().updatedAt),
                            nowMs(),
                            t("approvals.time.justNow"),
                          );
                        const hasChatTarget = () => Boolean(item().sourceChannelId || item().sourceAgentId);
                        return (
                          <li
                            class="approvals-card"
                            data-kind={item().kind}
                            data-status={item().status}
                            data-live="false"
                          >
                            <div class="approvals-card-top">
                              <div class="approvals-card-pills">
                                <span
                                  class="approvals-badge"
                                  data-tone={item().kind === "approval" ? "accent" : "neutral"}
                                >
                                  <Dynamic
                                    component={item().kind === "approval" ? ShieldCheck : MessageSquareText}
                                    class="approvals-badge-icon"
                                    aria-hidden="true"
                                  />
                                  {item().kind === "approval"
                                    ? t("approvals.kind.approval")
                                    : t("approvals.kind.decision")}
                                </span>
                                <Show when={item().status !== "pending"}>
                                  <StatusBadge status={item().status} />
                                </Show>
                                <Show when={source()}>{(name) => <span class="approvals-source">{name()}</span>}</Show>
                              </div>
                              <Show when={relativeTime()}>
                                {(time) => <span class="approvals-time">{time()}</span>}
                              </Show>
                            </div>

                            <div class="approvals-card-body">
                              <h3 class="approvals-card-title">{item().title}</h3>
                              <p class="approvals-card-summary">{item().summary}</p>
                              <Show when={item().recommendation}>
                                {(rec) => (
                                  <div class="approvals-recommendation">
                                    <span class="approvals-recommendation-label">
                                      {t("approvals.field.recommendation")}
                                    </span>
                                    <p class="approvals-recommendation-text">{rec()}</p>
                                  </div>
                                )}
                              </Show>
                              <Show when={item().status !== "pending" && item().resolutionNote}>
                                {(note) => (
                                  <div class="approvals-resolution-note">
                                    <span class="approvals-recommendation-label">{t("approvals.field.note")}</span>
                                    <p class="approvals-recommendation-text">{note()}</p>
                                  </div>
                                )}
                              </Show>
                            </div>

                            <Show when={error()}>
                              {(message) => (
                                <p class="approvals-card-error" role="alert">
                                  {message()}
                                </p>
                              )}
                            </Show>

                            <div class="approvals-card-actions">
                              <Show when={item().status === "pending" && props.onResolveItem}>
                                {(resolve) => (
                                  <>
                                    <Button
                                      variant="default"
                                      size="sm"
                                      type="button"
                                      disabled={busy()}
                                      onClick={() => resolve()({ id: item().id, status: "approved" })}
                                    >
                                      <Show when={busy()}>
                                        <Spinner />
                                      </Show>
                                      {t("approvals.action.approve")}
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      type="button"
                                      disabled={busy()}
                                      onClick={() => resolve()({ id: item().id, status: "declined" })}
                                    >
                                      {t("approvals.action.decline")}
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      type="button"
                                      disabled={busy()}
                                      onClick={() => resolve()({ id: item().id, status: "done" })}
                                    >
                                      {t("approvals.action.markDone")}
                                    </Button>
                                  </>
                                )}
                              </Show>
                              <Show when={props.onOpenExternalUrl ? safeUrl() : null}>
                                {(url) => (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    type="button"
                                    onClick={() => props.onOpenExternalUrl?.(url())}
                                  >
                                    <ExternalLink class="approvals-btn-icon" aria-hidden="true" />
                                    {item().externalLabel || t("approvals.action.openLink")}
                                  </Button>
                                )}
                              </Show>
                              <Show when={hasChatTarget() && props.onOpenChat}>
                                {(openChat) => (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    type="button"
                                    onClick={() =>
                                      openChat()({
                                        agentId: item().sourceAgentId,
                                        channelId: item().sourceChannelId,
                                        threadId: item().sourceThreadId,
                                      })
                                    }
                                  >
                                    <MessageSquare class="approvals-btn-icon" aria-hidden="true" />
                                    {t("approvals.action.openChat")}
                                  </Button>
                                )}
                              </Show>
                            </div>
                          </li>
                        );
                      }}
                    </Match>

                    <Match when={approvalEntry()}>
                      {(approval) => {
                        const source = () => resolveSourceLabel({ sourceAgentId: approval().agentId });
                        const title = () => {
                          switch (approval().kind) {
                            case "command":
                              return t("approvals.live.commandTitle");
                            case "file-change":
                              return t("approvals.live.fileChangeTitle");
                            default:
                              return t("approvals.live.permissionsTitle");
                          }
                        };
                        const perms = () =>
                          formatPermissionsSummary(
                            approval(),
                            t("approvals.field.read"),
                            t("approvals.field.write"),
                            t("approvals.field.network"),
                          );
                        return (
                          <li
                            class="approvals-card is-live"
                            data-kind="approval"
                            data-status="pending"
                            data-live="true"
                          >
                            <div class="approvals-card-top">
                              <div class="approvals-card-pills">
                                <span class="approvals-badge" data-tone="accent">
                                  <ShieldCheck class="approvals-badge-icon" aria-hidden="true" />
                                  {t("approvals.kind.toolApproval")}
                                </span>
                                <span class="approvals-badge" data-tone="live">
                                  {t("approvals.badge.live")}
                                </span>
                                <Show when={source()}>{(name) => <span class="approvals-source">{name()}</span>}</Show>
                              </div>
                            </div>

                            <div class="approvals-card-body">
                              <h3 class="approvals-card-title">{title()}</h3>
                              <Show when={approval().reason}>
                                {(reason) => <p class="approvals-card-summary">{reason()}</p>}
                              </Show>
                              <Show when={approval().command}>
                                {(command) => <pre class="approvals-code">{command()}</pre>}
                              </Show>
                              <Show when={approval().cwd}>
                                {(cwd) => (
                                  <p class="approvals-meta-line">
                                    <span class="approvals-meta-label">{t("approvals.field.directory")}:</span>{" "}
                                    <code class="approvals-mono">{cwd()}</code>
                                  </p>
                                )}
                              </Show>
                              <Show when={perms()}>{(text) => <p class="approvals-meta-line">{text()}</p>}</Show>
                            </div>

                            <Show when={error()}>
                              {(message) => (
                                <p class="approvals-card-error" role="alert">
                                  {message()}
                                </p>
                              )}
                            </Show>

                            <div class="approvals-card-actions">
                              <Show when={props.onRespondToApproval}>
                                {(respond) => (
                                  <>
                                    <Button
                                      variant="default"
                                      size="sm"
                                      type="button"
                                      disabled={busy()}
                                      onClick={() => respond()({ requestId: approval().requestId, decision: "accept" })}
                                    >
                                      <Show when={busy()}>
                                        <Spinner />
                                      </Show>
                                      {t("approvals.action.allow")}
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      type="button"
                                      disabled={busy()}
                                      onClick={() =>
                                        respond()({ requestId: approval().requestId, decision: "decline" })
                                      }
                                    >
                                      {t("approvals.action.deny")}
                                    </Button>
                                  </>
                                )}
                              </Show>
                              <Show when={props.onOpenChat}>
                                {(openChat) => (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    type="button"
                                    onClick={() =>
                                      openChat()({ agentId: approval().agentId, threadId: approval().threadId })
                                    }
                                  >
                                    <MessageSquare class="approvals-btn-icon" aria-hidden="true" />
                                    {t("approvals.action.openChat")}
                                  </Button>
                                )}
                              </Show>
                            </div>
                          </li>
                        );
                      }}
                    </Match>

                    <Match when={takeoverEntry()}>
                      {(takeover) => {
                        const source = () => resolveSourceLabel({ sourceAgentId: takeover().agentId });
                        const description = () =>
                          takeover().reason === "sign-in-blocked"
                            ? t("approvals.live.takeoverSignInBlocked")
                            : t("approvals.live.takeoverDescription");
                        return (
                          <li
                            class="approvals-card is-live"
                            data-kind="approval"
                            data-status="pending"
                            data-live="true"
                          >
                            <div class="approvals-card-top">
                              <div class="approvals-card-pills">
                                <span class="approvals-badge" data-tone="warning">
                                  <Globe2 class="approvals-badge-icon" aria-hidden="true" />
                                  {t("approvals.kind.browserTakeover")}
                                </span>
                                <span class="approvals-badge" data-tone="live">
                                  {t("approvals.badge.live")}
                                </span>
                                <Show when={source()}>{(name) => <span class="approvals-source">{name()}</span>}</Show>
                              </div>
                            </div>

                            <div class="approvals-card-body">
                              <h3 class="approvals-card-title">{t("approvals.live.takeoverTitle")}</h3>
                              <p class="approvals-card-summary">{description()}</p>
                            </div>

                            <Show when={error()}>
                              {(message) => (
                                <p class="approvals-card-error" role="alert">
                                  {message()}
                                </p>
                              )}
                            </Show>

                            <div class="approvals-card-actions">
                              <Show when={props.onOpenChat}>
                                {(openChat) => (
                                  <Button
                                    variant="default"
                                    size="sm"
                                    type="button"
                                    onClick={() =>
                                      openChat()({ agentId: takeover().agentId, threadId: takeover().threadId })
                                    }
                                  >
                                    <MessageSquare class="approvals-btn-icon" aria-hidden="true" />
                                    {t("approvals.action.openChat")}
                                  </Button>
                                )}
                              </Show>
                              <Show when={props.onRespondToBrowserTakeover}>
                                {(respond) => (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    type="button"
                                    disabled={busy()}
                                    onClick={() => respond()({ requestId: takeover().requestId, decision: "cancel" })}
                                  >
                                    <Show when={busy()}>
                                      <Spinner />
                                    </Show>
                                    {t("approvals.action.cancelTakeover")}
                                  </Button>
                                )}
                              </Show>
                            </div>
                          </li>
                        );
                      }}
                    </Match>

                    <Match when={promptEntry()}>
                      {(prompt) => {
                        const source = () => resolveSourceLabel({ sourceAgentId: prompt().agentId });
                        const firstQuestion = () => prompt().questions[0];
                        const inline = () => isInlineChoicePrompt(prompt());
                        const confirmStyle = () => isConfirmStylePrompt(prompt());
                        const hasSecret = () => prompt().questions.some((q) => q.isSecret);
                        return (
                          <li
                            class="approvals-card is-live"
                            data-kind={confirmStyle() ? "approval" : "decision"}
                            data-status="pending"
                            data-live="true"
                          >
                            <div class="approvals-card-top">
                              <div class="approvals-card-pills">
                                <span class="approvals-badge" data-tone={confirmStyle() ? "accent" : "neutral"}>
                                  <Dynamic
                                    component={confirmStyle() ? ShieldCheck : MessageSquareText}
                                    class="approvals-badge-icon"
                                    aria-hidden="true"
                                  />
                                  {confirmStyle() ? t("approvals.kind.approval") : t("approvals.kind.question")}
                                </span>
                                <span class="approvals-badge" data-tone="live">
                                  {t("approvals.badge.live")}
                                </span>
                                <Show when={source()}>{(name) => <span class="approvals-source">{name()}</span>}</Show>
                              </div>
                            </div>

                            <div class="approvals-card-body">
                              <h3 class="approvals-card-title">
                                {firstQuestion()?.header || t("approvals.live.questionTitle")}
                              </h3>
                              <Show when={firstQuestion()}>
                                {(q) => (
                                  <>
                                    <p class="approvals-card-summary">{q().question}</p>
                                    <Show when={q().detail}>
                                      {(detail) => <p class="approvals-meta-line">{detail()}</p>}
                                    </Show>
                                  </>
                                )}
                              </Show>
                              <Show when={prompt().questions.length > 1}>
                                <p class="approvals-meta-line">
                                  {t("approvals.live.moreQuestions", {
                                    count: prompt().questions.length - 1,
                                  })}
                                </p>
                              </Show>
                              <Show when={!inline()}>
                                <p class="approvals-meta-line">
                                  {hasSecret() ? t("approvals.live.secretHint") : t("approvals.live.openChatHint")}
                                </p>
                              </Show>
                            </div>

                            <Show when={error()}>
                              {(message) => (
                                <p class="approvals-card-error" role="alert">
                                  {message()}
                                </p>
                              )}
                            </Show>

                            <div class="approvals-card-actions">
                              <Show when={inline() && props.onRespondToPrompt && firstQuestion()}>
                                {(q) => (
                                  <For each={q().options ?? []}>
                                    {(option, index) => (
                                      <Button
                                        variant={index() === 0 ? "default" : "outline"}
                                        size="sm"
                                        type="button"
                                        disabled={busy()}
                                        title={option.description || undefined}
                                        onClick={() =>
                                          props.onRespondToPrompt?.({
                                            requestId: prompt().requestId,
                                            answers: { [q().id]: [option.label] },
                                          })
                                        }
                                      >
                                        <Show when={busy() && index() === 0}>
                                          <Spinner />
                                        </Show>
                                        {option.label}
                                      </Button>
                                    )}
                                  </For>
                                )}
                              </Show>
                              <Show when={props.onOpenChat}>
                                {(openChat) => (
                                  <Button
                                    variant={inline() ? "ghost" : "default"}
                                    size="sm"
                                    type="button"
                                    onClick={() =>
                                      openChat()({ agentId: prompt().agentId, threadId: prompt().threadId })
                                    }
                                  >
                                    <MessageSquare class="approvals-btn-icon" aria-hidden="true" />
                                    {t("approvals.action.openChat")}
                                  </Button>
                                )}
                              </Show>
                            </div>
                          </li>
                        );
                      }}
                    </Match>
                  </Switch>
                );
              }}
            </For>
          </ul>
        </Show>
      </Show>
    </div>
  );
}
