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
import { Button } from "@openbot/ui";
import { ApprovalsPanel } from "@openbot/ui/features/approvals/ApprovalsPanel";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { useMockOpenBot } from "./use-mock-openbot";

const NOW = Date.parse("2026-12-29T03:30:00.000Z");

const SAMPLE_AGENTS = [
  { id: "agent-alex", name: "Alex" },
  { id: "agent-sam", name: "Sam" },
  { id: "agent-jordan", name: "Jordan" },
  { id: "agent-casey", name: "Casey" },
];

const SAMPLE_CHANNELS = [
  { id: "channel-eng", title: "Engineering" },
  { id: "channel-release", title: "Release Ops" },
];

const SAMPLE_ITEMS: ApprovalInboxItem[] = [
  {
    id: "item-gh-sign",
    dedupeKey: "gh-deploy:acme/desktop-app:v1.4.0:release-signing",
    kind: "approval",
    status: "pending",
    title: "Approve production deployment for desktop-app v1.4.0",
    summary: "GitHub Actions is paused on the production environment gate before publishing the signed installer.",
    recommendation: "Approve after confirming the v1.4.0 changelog and SHA-256 build artifact match.",
    externalUrl: "https://github.com/acme/desktop-app/actions",
    externalLabel: "Open GitHub",
    sourceAgentId: "agent-jordan",
    sourceChannelId: "channel-release",
    sourceThreadId: null,
    sourceLabel: "Release Ops",
    resolutionNote: null,
    createdAt: "2026-12-29T03:05:00.000Z",
    updatedAt: "2026-12-29T03:12:00.000Z",
    resolvedAt: null,
  },
  {
    id: "item-upstream-merge",
    dedupeKey: "deps:v2-upgrade",
    kind: "decision",
    status: "pending",
    title: "Upgrade build runtime before the weekly release?",
    summary: "The new runtime patch includes faster bundling, but adds one extra CI verification step.",
    recommendation: "Wait until after Friday's release unless you need the bundle fix immediately.",
    externalUrl: null,
    externalLabel: null,
    sourceAgentId: "agent-casey",
    sourceChannelId: "channel-eng",
    sourceThreadId: null,
    sourceLabel: "Engineering",
    resolutionNote: null,
    createdAt: "2026-12-29T01:15:00.000Z",
    updatedAt: "2026-12-29T01:15:00.000Z",
    resolvedAt: null,
  },
  {
    id: "item-resolved-ok",
    dedupeKey: "docs-site:pr-42",
    kind: "approval",
    status: "approved",
    title: "Merge acme/docs-site PR #42",
    summary: "Align API reference pages with the new authentication token lifecycle.",
    recommendation: "Merge after final copy check.",
    externalUrl: "https://github.com/acme/docs-site/pull/42",
    externalLabel: "View PR",
    sourceAgentId: "agent-alex",
    sourceChannelId: "channel-eng",
    sourceThreadId: null,
    sourceLabel: "Engineering",
    resolutionNote: "Merged cleanly into main.",
    createdAt: "2026-12-28T22:50:00.000Z",
    updatedAt: "2026-12-28T22:55:00.000Z",
    resolvedAt: "2026-12-28T22:55:00.000Z",
  },
  {
    id: "item-resolved-done",
    dedupeKey: "desktop-app:v1.3.9",
    kind: "approval",
    status: "done",
    title: "Completed v1.3.9 smoke check on staging",
    summary: "Confirmed the signed installer starts cleanly and connects to the staging host.",
    recommendation: null,
    externalUrl: null,
    externalLabel: null,
    sourceAgentId: "agent-sam",
    sourceChannelId: null,
    sourceThreadId: null,
    sourceLabel: "Sam",
    resolutionNote: "Verified live.",
    createdAt: "2026-12-28T12:20:00.000Z",
    updatedAt: "2026-12-28T12:58:00.000Z",
    resolvedAt: "2026-12-28T12:58:00.000Z",
  },
];

const SAMPLE_PROMPTS: AgentRuntimePrompt[] = [
  {
    requestId: "prompt-confirm-1",
    agentId: "agent-alex",
    threadId: "thread-1",
    turnId: "turn-1",
    questions: [
      {
        id: "confirm-deploy",
        header: "Send release announcement?",
        question: "Post the v1.4.0 release summary to the team channel now?",
        detail: "Includes desktop and web verification notes.",
        isSecret: false,
        options: [
          { label: "Approve", description: "Post the summary immediately" },
          { label: "Decline", description: "Keep as a draft" },
        ],
      },
    ],
  },
  {
    requestId: "prompt-choice-1",
    agentId: "agent-sam",
    threadId: "thread-2",
    turnId: "turn-2",
    questions: [
      {
        id: "rail-position",
        header: "Rail pin placement",
        question: "Where should Approvals sit in the left rail by default?",
        isSecret: false,
        options: [
          { label: "Below Dashboard", description: "Keep approvals near the top" },
          { label: "Below Workflows", description: "Group with automation views" },
        ],
      },
    ],
  },
  {
    requestId: "prompt-secret-1",
    agentId: "agent-jordan",
    threadId: "thread-3",
    turnId: "turn-3",
    questions: [
      {
        id: "api-token",
        header: "Connect API token",
        question: "Enter the read-only staging token to verify the metrics endpoint.",
        isSecret: true,
        options: null,
      },
    ],
  },
];

const SAMPLE_APPROVALS: AgentRuntimeApproval[] = [
  {
    requestId: "appr-cmd-1",
    agentId: "agent-sam",
    threadId: "thread-4",
    turnId: "turn-4",
    kind: "command",
    command: "bun run build",
    cwd: "/workspace/desktop-app",
    reason: "Build the release bundle to verify the staged changes.",
    grantRoot: null,
    permissions: null,
    truncated: false,
  },
];

const SAMPLE_TAKEOVERS: BrowserTakeoverRequest[] = [
  {
    requestId: "takeover-1",
    agentId: "agent-jordan",
    threadId: "thread-5",
    turnId: "turn-5",
    tabId: "tab-1",
    reason: "sign-in-blocked",
  },
];

type ApprovalsStoryMode = "full" | "empty" | "loading" | "error" | "unsupported";

function ApprovalsStoryView(props: { mode: ApprovalsStoryMode; width?: number }) {
  useMockOpenBot();
  const { t } = useText();
  const [items, setItems] = createSignal<ApprovalInboxItem[]>(props.mode === "empty" ? [] : SAMPLE_ITEMS);
  const [prompts, setPrompts] = createSignal<AgentRuntimePrompt[]>(
    props.mode === "full" || props.mode === "unsupported" ? SAMPLE_PROMPTS : [],
  );
  const [approvals, setApprovals] = createSignal<AgentRuntimeApproval[]>(
    props.mode === "full" || props.mode === "unsupported" ? SAMPLE_APPROVALS : [],
  );
  const [takeovers, setTakeovers] = createSignal<BrowserTakeoverRequest[]>(
    props.mode === "full" || props.mode === "unsupported" ? SAMPLE_TAKEOVERS : [],
  );

  const onResolveItem = (input: ResolveApprovalInboxItemInput) => {
    setItems((current) =>
      current.map((item) =>
        item.id === input.id
          ? {
              ...item,
              status: input.status,
              resolutionNote: input.note ?? null,
              updatedAt: new Date(NOW).toISOString(),
              resolvedAt: new Date(NOW).toISOString(),
            }
          : item,
      ),
    );
  };

  const onRespondToPrompt = (input: RespondToPromptInput) => {
    setPrompts((current) => current.filter((prompt) => String(prompt.requestId) !== String(input.requestId)));
  };

  const onRespondToApproval = (input: RespondToApprovalInput) => {
    setApprovals((current) => current.filter((approval) => String(approval.requestId) !== String(input.requestId)));
  };

  const onRespondToBrowserTakeover = (input: RespondToBrowserTakeoverInput) => {
    setTakeovers((current) => current.filter((takeover) => String(takeover.requestId) !== String(input.requestId)));
  };

  return (
    <div style={{ width: props.width ? `${props.width}px` : "100%", "max-width": "100%", padding: "12px" }}>
      <section class="agent-usage approvals-page" aria-label={t("approvals.page.label")}>
        <PageHeader class="agent-usage-header" title={t("approvals.page.title")} hostName="Studio server">
          <Button variant="outline" size="sm" type="button" onClick={fn()}>
            {t("approvals.page.refresh")}
          </Button>
        </PageHeader>
        <div class="agent-usage-body approvals-body">
          <ApprovalsPanel
            items={props.mode === "unsupported" ? [] : items()}
            pendingPrompts={props.mode === "empty" ? [] : prompts()}
            pendingApprovals={props.mode === "empty" ? [] : approvals()}
            pendingBrowserTakeovers={props.mode === "empty" ? [] : takeovers()}
            inboxSupported={props.mode !== "unsupported"}
            loading={props.mode === "loading"}
            error={props.mode === "error" ? "Could not reach the host server." : null}
            onRetry={fn()}
            agents={SAMPLE_AGENTS}
            channels={SAMPLE_CHANNELS}
            onResolveItem={onResolveItem}
            onRespondToPrompt={onRespondToPrompt}
            onRespondToApproval={onRespondToApproval}
            onRespondToBrowserTakeover={onRespondToBrowserTakeover}
            onOpenChat={fn()}
            onOpenExternalUrl={fn()}
            now={NOW}
          />
        </div>
      </section>
    </div>
  );
}

const meta = {
  title: "Approvals/Page",
  component: ApprovalsStoryView,
} satisfies Meta<typeof ApprovalsStoryView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const PendingFeed: Story = {
  args: { mode: "full" },
};

export const NarrowPending: Story = {
  args: { mode: "full", width: 390 },
};

export const EmptyInbox: Story = {
  args: { mode: "empty" },
};

export const Loading: Story = {
  args: { mode: "loading" },
};

export const ErrorState: Story = {
  args: { mode: "error" },
};

export const OlderServer: Story = {
  args: { mode: "unsupported" },
};
