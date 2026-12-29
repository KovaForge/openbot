import type {
  AgentRuntimeApproval,
  AgentRuntimePrompt,
  ApprovalInboxItem,
  ApprovalsInboxListResponse,
  ApprovalsLiveAttentionResponse,
  BrowserTakeoverRequest,
  ResolveApprovalInboxItemInput,
  RespondToApprovalInput,
  RespondToBrowserTakeoverInput,
  RespondToPromptInput,
} from "@openbot/contracts/ipc";
import { approvalEntryKey } from "@openbot/ui/features/approvals/ApprovalsPanel";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

export interface ApprovalsFeedPort {
  serverId: () => string | undefined;
  inboxSupported: () => boolean;
  ready?: (() => boolean) | undefined;
  listInbox: (serverId: string) => Promise<ApprovalsInboxListResponse>;
  resolveInboxItem: (serverId: string, input: ResolveApprovalInboxItemInput) => Promise<ApprovalInboxItem>;
  listLiveAttention: (serverId: string) => Promise<ApprovalsLiveAttentionResponse>;
  respondToPrompt: (serverId: string, input: RespondToPromptInput) => Promise<void>;
  respondToApproval: (serverId: string, input: RespondToApprovalInput) => Promise<void>;
  respondToBrowserTakeover: (serverId: string, input: RespondToBrowserTakeoverInput) => Promise<void>;
  subscribe: (serverId: string, handlers: { onInboxChanged: () => void; onLiveChanged: () => void }) => () => void;
}

export interface ApprovalsFeed {
  items: () => ApprovalInboxItem[];
  pendingPrompts: () => AgentRuntimePrompt[];
  pendingApprovals: () => AgentRuntimeApproval[];
  pendingBrowserTakeovers: () => BrowserTakeoverRequest[];
  inboxSupported: () => boolean;
  pendingCount: () => number;
  loading: () => boolean;
  error: () => string | null;
  busyKeys: () => Record<string, boolean>;
  cardErrors: () => Record<string, string>;
  refresh: () => void;
  resolveItem: (input: ResolveApprovalInboxItemInput) => void;
  respondToPrompt: (input: RespondToPromptInput) => void;
  respondToApproval: (input: RespondToApprovalInput) => void;
  respondToBrowserTakeover: (input: RespondToBrowserTakeoverInput) => void;
}

export function createApprovalsFeed(port: ApprovalsFeedPort): ApprovalsFeed {
  const { t, errorMessage } = useText();
  const [items, setItems] = createSignal<ApprovalInboxItem[]>([]);
  const [pendingPrompts, setPendingPrompts] = createSignal<AgentRuntimePrompt[]>([]);
  const [pendingApprovals, setPendingApprovals] = createSignal<AgentRuntimeApproval[]>([]);
  const [pendingBrowserTakeovers, setPendingBrowserTakeovers] = createSignal<BrowserTakeoverRequest[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [busyKeys, setBusyKeys] = createSignal<Record<string, boolean>>({});
  const [cardErrors, setCardErrors] = createSignal<Record<string, string>>({});

  let inboxGeneration = 0;
  let liveGeneration = 0;
  let scopeGeneration = 0;

  const isReady = () => port.ready?.() ?? true;

  function setCardBusy(key: string, busy: boolean) {
    setBusyKeys((current) => {
      if (busy) return { ...current, [key]: true };
      const { [key]: _removed, ...rest } = current;
      return rest;
    });
  }

  function setCardError(key: string, message: string | null) {
    setCardErrors((current) => {
      if (message !== null) return { ...current, [key]: message };
      if (!(key in current)) return current;
      const { [key]: _removed, ...rest } = current;
      return rest;
    });
  }

  function loadInbox(serverId: string, showSpinner = false) {
    const current = ++inboxGeneration;
    if (!port.inboxSupported()) {
      setItems([]);
      if (showSpinner) setLoading(false);
      return;
    }
    if (showSpinner) setLoading(true);
    port.listInbox(serverId).then(
      (response) => {
        if (current !== inboxGeneration || port.serverId() !== serverId) return;
        setItems(response.items);
        setError(null);
        setLoading(false);
      },
      (cause: unknown) => {
        if (current !== inboxGeneration || port.serverId() !== serverId) return;
        setError(errorMessage(cause, t("approvals.page.loadFailed")));
        setLoading(false);
      },
    );
  }

  function loadLive(serverId: string) {
    const current = ++liveGeneration;
    port.listLiveAttention(serverId).then(
      (response) => {
        if (current !== liveGeneration || port.serverId() !== serverId) return;
        setPendingPrompts(response.pendingPrompts);
        setPendingApprovals(response.pendingApprovals);
        setPendingBrowserTakeovers(response.pendingBrowserTakeovers);
        setLoading(false);
      },
      (cause: unknown) => {
        if (current !== liveGeneration || port.serverId() !== serverId) return;
        if (!port.inboxSupported()) {
          setError(errorMessage(cause, t("approvals.page.loadFailed")));
        }
        setLoading(false);
      },
    );
  }

  function refreshAll(serverId: string, showSpinner = true) {
    if (!isReady()) return;
    if (showSpinner) {
      setError(null);
      setLoading(true);
    }
    loadInbox(serverId, showSpinner);
    loadLive(serverId);
  }

  createEffect(
    () => ({ serverId: port.serverId(), ready: isReady(), supported: port.inboxSupported() }),
    ({ serverId, ready }) => {
      scopeGeneration += 1;
      inboxGeneration += 1;
      liveGeneration += 1;
      setItems([]);
      setPendingPrompts([]);
      setPendingApprovals([]);
      setPendingBrowserTakeovers([]);
      setBusyKeys({});
      setCardErrors({});
      setError(null);
      if (!serverId || !ready) {
        setLoading(false);
        return;
      }
      untrack(() => refreshAll(serverId, true));
      return port.subscribe(serverId, {
        onInboxChanged: () => {
          if (port.serverId() === serverId && isReady()) loadInbox(serverId, false);
        },
        onLiveChanged: () => {
          if (port.serverId() === serverId && isReady()) loadLive(serverId);
        },
      });
    },
  );

  function runCardAction(key: string, action: (serverId: string) => Promise<void>, fallbackMessage: string) {
    const serverId = port.serverId();
    if (!serverId || busyKeys()[key]) return;
    const scope = scopeGeneration;
    setCardBusy(key, true);
    setCardError(key, null);
    action(serverId).then(
      () => {
        if (scope !== scopeGeneration) return;
        setCardBusy(key, false);
      },
      (cause: unknown) => {
        if (scope !== scopeGeneration) return;
        setCardBusy(key, false);
        setCardError(key, errorMessage(cause, fallbackMessage));
      },
    );
  }

  const pendingCount = createMemo(
    () =>
      items().filter((item) => item.status === "pending").length +
      pendingPrompts().length +
      pendingApprovals().length +
      pendingBrowserTakeovers().length,
  );

  return {
    items,
    pendingPrompts,
    pendingApprovals,
    pendingBrowserTakeovers,
    inboxSupported: port.inboxSupported,
    pendingCount,
    loading,
    error,
    busyKeys,
    cardErrors,
    refresh: () => {
      const serverId = port.serverId();
      if (serverId) refreshAll(serverId, true);
    },
    resolveItem: (input) => {
      const key = approvalEntryKey({ kind: "item", id: input.id });
      runCardAction(
        key,
        async (serverId) => {
          const updated = await port.resolveInboxItem(serverId, input);
          if (port.serverId() !== serverId) return;
          setItems((current) => current.map((entry) => (entry.id === updated.id ? updated : entry)));
        },
        t("approvals.action.failed"),
      );
    },
    respondToPrompt: (input) => {
      const key = approvalEntryKey({ kind: "prompt", id: input.requestId });
      runCardAction(
        key,
        async (serverId) => {
          await port.respondToPrompt(serverId, input);
          if (port.serverId() !== serverId) return;
          setPendingPrompts((current) =>
            current.filter((prompt) => String(prompt.requestId) !== String(input.requestId)),
          );
        },
        t("app.errorStatus.answer"),
      );
    },
    respondToApproval: (input) => {
      const key = approvalEntryKey({ kind: "approval", id: input.requestId });
      runCardAction(
        key,
        async (serverId) => {
          await port.respondToApproval(serverId, input);
          if (port.serverId() !== serverId) return;
          setPendingApprovals((current) =>
            current.filter((approval) => String(approval.requestId) !== String(input.requestId)),
          );
        },
        t("app.errorStatus.approval"),
      );
    },
    respondToBrowserTakeover: (input) => {
      const key = approvalEntryKey({ kind: "takeover", id: input.requestId });
      runCardAction(
        key,
        async (serverId) => {
          await port.respondToBrowserTakeover(serverId, input);
          if (port.serverId() !== serverId) return;
          setPendingBrowserTakeovers((current) =>
            current.filter((takeover) => String(takeover.requestId) !== String(input.requestId)),
          );
        },
        t("app.errorStatus.browserTakeover"),
      );
    },
  };
}
