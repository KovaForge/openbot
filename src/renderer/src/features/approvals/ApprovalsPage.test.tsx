import type {
  AgentRuntimeApproval,
  AgentRuntimePrompt,
  ApprovalInboxItem,
  ApprovalsLiveAttentionResponse,
  BrowserTakeoverRequest,
} from "@openbot/contracts/ipc";
import { UI_CONFIRM_ACTION_QUESTION_ID } from "@openbot/contracts/ui-blocks";
import { ApprovalsPanel } from "@openbot/ui/features/approvals/ApprovalsPanel";
import { PageRail } from "@openbot/ui/features/window/PageRail";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createApprovalsFeed } from "./approvals-feed";

const NOW = Date.parse("2026-12-29T03:30:00.000Z");

const AGENTS = [
  { id: "agent-vladislava", name: "Vladislava" },
  { id: "agent-mikhail", name: "Mikhail" },
];

const CHANNELS = [{ id: "channel-release", title: "Release Ops" }];

function createItem(overrides: Partial<ApprovalInboxItem> = {}): ApprovalInboxItem {
  return {
    id: "item-1",
    dedupeKey: null,
    kind: "approval",
    status: "pending",
    title: "Approve windows-signing for ShareX-Lite v0.4.0",
    summary: "Waiting on the GitHub environment gate.",
    recommendation: "Approve after confirming checksums.",
    externalUrl: "https://github.com/fiscava/ShareX-Lite/actions",
    externalLabel: "Open GitHub",
    sourceAgentId: "agent-vladislava",
    sourceChannelId: "channel-release",
    sourceThreadId: "thread-9",
    sourceLabel: "Release Ops",
    resolutionNote: null,
    createdAt: "2026-12-29T03:00:00.000Z",
    updatedAt: "2026-12-29T03:10:00.000Z",
    resolvedAt: null,
    ...overrides,
  };
}

function createPrompt(overrides: Partial<AgentRuntimePrompt> = {}): AgentRuntimePrompt {
  return {
    requestId: "prompt-1",
    agentId: "agent-mikhail",
    threadId: "thread-1",
    turnId: "turn-1",
    questions: [
      {
        id: "confirm-release",
        header: "Publish release?",
        question: "Publish the staged release now?",
        isSecret: false,
        options: [
          { label: "Approve", description: "Publish now" },
          { label: "Decline", description: "Hold release" },
        ],
      },
    ],
    ...overrides,
  };
}

function createApproval(overrides: Partial<AgentRuntimeApproval> = {}): AgentRuntimeApproval {
  return {
    requestId: "appr-1",
    agentId: "agent-mikhail",
    threadId: "thread-2",
    turnId: "turn-2",
    kind: "command",
    command: "bun run dist:linux",
    cwd: "/home/mike/Work/KovaForge/openbot",
    reason: "Stage Linux AppImage.",
    grantRoot: null,
    permissions: null,
    truncated: false,
    ...overrides,
  };
}

function createTakeover(overrides: Partial<BrowserTakeoverRequest> = {}): BrowserTakeoverRequest {
  return {
    requestId: "takeover-1",
    agentId: "agent-vladislava",
    threadId: "thread-3",
    turnId: "turn-3",
    tabId: "tab-1",
    reason: "sign-in-blocked",
    ...overrides,
  };
}

function requireCard(title: string): HTMLElement {
  const card = screen.getByText(title).closest("li");
  if (!(card instanceof HTMLElement)) throw new Error(`Expected card element for "${title}"`);
  return card;
}

describe("ApprovalsPanel", () => {
  it("computes filter counts and switches between pending, approvals, decisions, and resolved", async () => {
    const items: ApprovalInboxItem[] = [
      createItem({ id: "item-approval", kind: "approval", status: "pending", title: "GH signing gate" }),
      createItem({
        id: "item-decision",
        kind: "decision",
        status: "pending",
        title: "Merge upstream commits?",
        externalUrl: null,
        externalLabel: null,
      }),
      createItem({
        id: "item-resolved",
        kind: "approval",
        status: "approved",
        title: "Old approved PR",
        resolvedAt: "2026-12-28T22:55:00.000Z",
        resolutionNote: "Merged cleanly.",
      }),
    ];
    const confirmPrompt = createPrompt({ requestId: "p-confirm" });
    const choicePrompt = createPrompt({
      requestId: "p-choice",
      questions: [
        {
          id: "pin-spot",
          header: "Rail order",
          question: "Where should Approvals sit?",
          isSecret: false,
          options: [
            { label: "Top", description: "Near Dashboard" },
            { label: "Middle", description: "Near Board" },
          ],
        },
      ],
    });

    render(() => (
      <ApprovalsPanel
        items={items}
        pendingPrompts={[confirmPrompt, choicePrompt]}
        pendingApprovals={[createApproval()]}
        pendingBrowserTakeovers={[createTakeover()]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        agents={AGENTS}
        channels={CHANNELS}
        now={NOW}
      />
    ));

    expect(screen.getByRole("button", { name: "Pending (6)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Approvals (4)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decisions (2)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resolved (1)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Decisions (2)" }));
    await waitFor(() => {
      expect(screen.getByText("Merge upstream commits?")).toBeTruthy();
      expect(screen.getByText("Rail order")).toBeTruthy();
      expect(screen.queryByText("GH signing gate")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "Resolved (1)" }));
    await waitFor(() => {
      expect(screen.getByText("Old approved PR")).toBeTruthy();
      expect(screen.getByText("Merged cleanly.")).toBeTruthy();
      expect(screen.queryByText("Merge upstream commits?")).toBeNull();
    });
  });

  it("resolves persistent items, live prompts, and live tool approvals inline", () => {
    const onResolveItem = vi.fn();
    const onRespondToPrompt = vi.fn();
    const onRespondToApproval = vi.fn();
    const onOpenChat = vi.fn();
    const onOpenExternalUrl = vi.fn();

    render(() => (
      <ApprovalsPanel
        items={[createItem({ id: "item-gh" })]}
        pendingPrompts={[createPrompt({ requestId: "p-1" })]}
        pendingApprovals={[createApproval({ requestId: "a-1" })]}
        pendingBrowserTakeovers={[]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        agents={AGENTS}
        channels={CHANNELS}
        onResolveItem={onResolveItem}
        onRespondToPrompt={onRespondToPrompt}
        onRespondToApproval={onRespondToApproval}
        onOpenChat={onOpenChat}
        onOpenExternalUrl={onOpenExternalUrl}
        now={NOW}
      />
    ));

    const itemCard = requireCard("Approve windows-signing for ShareX-Lite v0.4.0");
    fireEvent.click(within(itemCard).getByRole("button", { name: "Mark done" }));
    expect(onResolveItem).toHaveBeenCalledWith({ id: "item-gh", status: "done" });

    fireEvent.click(within(itemCard).getByRole("button", { name: "Open GitHub" }));
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://github.com/fiscava/ShareX-Lite/actions");

    fireEvent.click(within(itemCard).getByRole("button", { name: "Open chat" }));
    expect(onOpenChat).toHaveBeenCalledWith({
      agentId: "agent-vladislava",
      channelId: "channel-release",
      threadId: "thread-9",
    });

    const promptCard = requireCard("Publish release?");
    fireEvent.click(within(promptCard).getByRole("button", { name: "Approve" }));
    expect(onRespondToPrompt).toHaveBeenCalledWith({
      requestId: "p-1",
      answers: { "confirm-release": ["Approve"] },
    });

    const approvalCard = requireCard("Command permission requested");
    fireEvent.click(within(approvalCard).getByRole("button", { name: "Allow" }));
    expect(onRespondToApproval).toHaveBeenCalledWith({
      requestId: "a-1",
      decision: "accept",
    });
  });

  it("hides unsafe external URLs and routes secret prompts to Open chat only", () => {
    const onOpenExternalUrl = vi.fn();
    const onRespondToPrompt = vi.fn();
    const items: ApprovalInboxItem[] = [
      createItem({ id: "bad-js", title: "Bad JS link", externalUrl: "javascript:alert(1)", externalLabel: "Run JS" }),
      createItem({ id: "bad-file", title: "Bad file link", externalUrl: "file:///etc/passwd", externalLabel: "Read" }),
      createItem({ id: "bad-data", title: "Bad data link", externalUrl: "data:text/html,hi", externalLabel: "Data" }),
    ];
    const secretPrompt = createPrompt({
      requestId: "p-secret",
      questions: [
        {
          id: "token",
          header: "Enter secret token",
          question: "Provide the API token in chat.",
          isSecret: true,
          options: [{ label: "Skip", description: "Do not answer" }],
        },
      ],
    });

    render(() => (
      <ApprovalsPanel
        items={items}
        pendingPrompts={[secretPrompt]}
        pendingApprovals={[]}
        pendingBrowserTakeovers={[]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onOpenExternalUrl={onOpenExternalUrl}
        onRespondToPrompt={onRespondToPrompt}
        onOpenChat={vi.fn()}
        now={NOW}
      />
    ));

    expect(screen.queryByRole("button", { name: "Run JS" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Read" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Data" })).toBeNull();
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    const secretCard = requireCard("Enter secret token");
    expect(within(secretCard).queryByRole("button", { name: "Skip" })).toBeNull();
    expect(within(secretCard).getByRole("button", { name: "Open chat" })).toBeTruthy();
  });

  it("renders calm inbox-zero empty state when nothing is pending", () => {
    render(() => (
      <ApprovalsPanel
        items={[]}
        pendingPrompts={[]}
        pendingApprovals={[]}
        pendingBrowserTakeovers={[]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        now={NOW}
      />
    ));

    expect(screen.getByText("All caught up")).toBeTruthy();
    expect(screen.getByText("Nothing is waiting for your approval or decision right now.")).toBeTruthy();
  });

  it("classifies real ask_ui confirm cards (question id 'action') under Approvals regardless of option labels", () => {
    const confirmCard = createPrompt({
      requestId: "prompt-ui-confirm",
      questions: [
        {
          id: UI_CONFIRM_ACTION_QUESTION_ID,
          header: "Send email draft",
          question: "Send this email to the team?",
          isSecret: false,
          options: [
            { label: "Send", description: "" },
            { label: "Edit", description: "" },
            { label: "Keep draft", description: "" },
          ],
        },
      ],
    });

    render(() => (
      <ApprovalsPanel
        items={[]}
        pendingPrompts={[confirmCard]}
        pendingApprovals={[]}
        pendingBrowserTakeovers={[]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        now={NOW}
      />
    ));

    expect(screen.getByRole("button", { name: "Approvals (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decisions (0)" })).toBeTruthy();
  });
});

describe("createApprovalsFeed efficiency", () => {
  it("applies complete live snapshots directly with zero extra fetches and coalesces bursts", async () => {
    const state: {
      handlers: {
        onInboxChanged: () => void;
        onLiveChanged: () => void;
        onLiveSnapshot?: ((snapshot: ApprovalsLiveAttentionResponse) => void) | undefined;
      } | null;
      resolveSecondLive: ((value: ApprovalsLiveAttentionResponse) => void) | null;
    } = { handlers: null, resolveSecondLive: null };
    const listInbox = vi.fn(async () => ({ items: [] }));
    const listLiveAttention = vi.fn(async () => {
      if (listLiveAttention.mock.calls.length === 1) {
        return { pendingPrompts: [], pendingApprovals: [], pendingBrowserTakeovers: [] };
      }
      return new Promise<ApprovalsLiveAttentionResponse>((resolve) => {
        state.resolveSecondLive = resolve;
      });
    });

    let dispose: (() => void) | undefined;
    let feedRef: ReturnType<typeof createApprovalsFeed> | undefined;
    createRoot((cleanup) => {
      dispose = cleanup;
      feedRef = createApprovalsFeed({
        serverId: () => "srv-1",
        inboxSupported: () => true,
        listInbox,
        resolveInboxItem: vi.fn(),
        listLiveAttention,
        respondToPrompt: vi.fn(),
        respondToApproval: vi.fn(),
        respondToBrowserTakeover: vi.fn(),
        subscribe: (_serverId, next) => {
          state.handlers = next;
          return () => {
            state.handlers = null;
          };
        },
      });
    });

    await waitFor(() => expect(listLiveAttention).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(feedRef?.loading()).toBe(false));
    const snapshotPrompt = createPrompt({ requestId: "snap-1" });
    state.handlers?.onLiveSnapshot?.({
      pendingPrompts: [snapshotPrompt],
      pendingApprovals: [],
      pendingBrowserTakeovers: [],
    });
    await waitFor(() => expect(feedRef?.pendingCount()).toBe(1));
    expect(listLiveAttention).toHaveBeenCalledTimes(1);

    state.handlers?.onLiveChanged();
    state.handlers?.onLiveChanged();
    state.handlers?.onLiveChanged();
    expect(listLiveAttention).toHaveBeenCalledTimes(2);
    state.resolveSecondLive?.({ pendingPrompts: [], pendingApprovals: [], pendingBrowserTakeovers: [] });
    await waitFor(() => expect(listLiveAttention).toHaveBeenCalledTimes(3));
    dispose?.();
  });
});

describe("PageRail Approvals badge", () => {
  it("hides badge at 0, shows count at 3, and caps overflow at 99+", () => {
    const baseProps = {
      hidden: false,
      current: null,
      pinned: ["approvals"] as const,
      onPinChange: vi.fn(),
      usageRows: [],
      onAgents: vi.fn(),
      onApprovals: vi.fn(),
      onUsage: vi.fn(),
      onSettings: vi.fn(),
      help: <div />,
    };

    const first = render(() => <PageRail {...baseProps} approvalsBadgeCount={0} />);
    const zeroButton = screen.getByRole("button", { name: "Approvals" });
    expect(zeroButton.textContent?.trim()).toBe("");
    first.unmount();

    const second = render(() => <PageRail {...baseProps} approvalsBadgeCount={3} />);
    const threeButton = screen.getByRole("button", { name: "Approvals (3 waiting)" });
    expect(threeButton.textContent?.trim()).toBe("3");
    second.unmount();

    const third = render(() => <PageRail {...baseProps} approvalsBadgeCount={142} />);
    const overflowButton = screen.getByRole("button", { name: "Approvals (99+ waiting)" });
    expect(overflowButton.textContent?.trim()).toBe("99+");
    third.unmount();
  });
});
