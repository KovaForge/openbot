import { isSafeApprovalExternalUrl } from "@openbot/contracts/ipc";
import { Button } from "@openbot/ui";
import { type ApprovalChatTarget, ApprovalsPanel } from "@openbot/ui/features/approvals/ApprovalsPanel";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createMemo } from "solid-js";
import { appPort } from "../../app-port";
import { useNavigation } from "../../navigation";
import { useAgentThreads } from "../agent-threads/agent-threads-context";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { useWindowPage } from "../window/window-page-context";
import { useApprovals } from "./approvals-context";

export function ApprovalsPage(props: { serverId: string; hostName: string; onBack: () => void }) {
  const { t } = useText();
  const approvals = useApprovals();
  const { agentList } = useAgents();
  const agentThreads = useAgentThreads();
  const channels = useChannels();
  const navigation = useNavigation();
  const windowPage = useWindowPage();
  const headerFrame = createPageHeaderFrame();

  const agentOptions = createMemo(() => agentList().map((agent) => ({ id: agent.id, name: agent.name })));
  const channelOptions = createMemo(() =>
    channels.state.channels
      .filter((channel) => !channel.archived)
      .map((channel) => ({ id: channel.id, title: channel.name.trim() || channel.title.trim() || channel.id })),
  );

  function openChat(target: ApprovalChatTarget) {
    windowPage.showAgents();
    if (target.channelId) {
      void channels.open(target.channelId);
      return;
    }
    if (target.agentId) {
      navigation.selectAgent(target.agentId);
      if (target.threadId) {
        void agentThreads.openConversation(target.agentId, target.threadId);
      }
    }
  }

  function openExternalUrl(url: string) {
    if (!isSafeApprovalExternalUrl(url)) return;
    appPort().openUrl(url);
  }

  return (
    <section class="agent-usage approvals-page" aria-label={t("approvals.page.label")}>
      <PageHeader
        class="agent-usage-header"
        title={t("approvals.page.title")}
        hostName={props.hostName}
        onBack={props.onBack}
        frame={headerFrame()}
      >
        <Button variant="outline" size="sm" type="button" disabled={approvals.loading()} onClick={approvals.refresh}>
          {t("approvals.page.refresh")}
        </Button>
      </PageHeader>
      <div class="agent-usage-body approvals-body">
        <ApprovalsPanel
          items={approvals.items()}
          pendingPrompts={approvals.pendingPrompts()}
          pendingApprovals={approvals.pendingApprovals()}
          pendingBrowserTakeovers={approvals.pendingBrowserTakeovers()}
          inboxSupported={approvals.inboxSupported()}
          loading={approvals.loading()}
          error={approvals.error()}
          onRetry={approvals.refresh}
          busyKeys={approvals.busyKeys()}
          cardErrors={approvals.cardErrors()}
          agents={agentOptions()}
          channels={channelOptions()}
          onResolveItem={approvals.resolveItem}
          onRespondToPrompt={approvals.respondToPrompt}
          onRespondToApproval={approvals.respondToApproval}
          onRespondToBrowserTakeover={approvals.respondToBrowserTakeover}
          onOpenChat={openChat}
          onOpenExternalUrl={openExternalUrl}
        />
      </div>
    </section>
  );
}
