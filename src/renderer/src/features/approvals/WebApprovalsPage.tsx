import { isSafeApprovalExternalUrl } from "@openbot/contracts/ipc";
import { Button } from "@openbot/ui";
import { type ApprovalChatTarget, ApprovalsPanel } from "@openbot/ui/features/approvals/ApprovalsPanel";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import type { ApprovalsFeed } from "./approvals-feed";

export function WebApprovalsPage(props: {
  serverId: string;
  hostName: string;
  feed: ApprovalsFeed;
  agents: readonly { id: string; name: string }[];
  channels: readonly { id: string; title: string }[];
  onOpenChat: (target: ApprovalChatTarget) => void;
  onBack: () => void;
}) {
  const { t } = useText();

  function openExternalUrl(url: string) {
    if (!isSafeApprovalExternalUrl(url)) return;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  return (
    <section class="agent-usage approvals-page" aria-label={t("approvals.page.label")}>
      <PageHeader
        class="agent-usage-header"
        title={t("approvals.page.title")}
        hostName={props.hostName}
        onBack={props.onBack}
      >
        <Button variant="outline" size="sm" type="button" disabled={props.feed.loading()} onClick={props.feed.refresh}>
          {t("approvals.page.refresh")}
        </Button>
      </PageHeader>
      <div class="agent-usage-body approvals-body">
        <ApprovalsPanel
          items={props.feed.items()}
          pendingPrompts={props.feed.pendingPrompts()}
          pendingApprovals={props.feed.pendingApprovals()}
          pendingBrowserTakeovers={props.feed.pendingBrowserTakeovers()}
          inboxSupported={props.feed.inboxSupported()}
          loading={props.feed.loading()}
          error={props.feed.error()}
          onRetry={props.feed.refresh}
          busyKeys={props.feed.busyKeys()}
          cardErrors={props.feed.cardErrors()}
          agents={props.agents}
          channels={props.channels}
          onResolveItem={props.feed.resolveItem}
          onRespondToPrompt={props.feed.respondToPrompt}
          onRespondToApproval={props.feed.respondToApproval}
          onRespondToBrowserTakeover={props.feed.respondToBrowserTakeover}
          onOpenChat={props.onOpenChat}
          onOpenExternalUrl={openExternalUrl}
        />
      </div>
    </section>
  );
}
