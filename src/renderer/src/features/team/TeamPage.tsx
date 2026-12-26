import { PROVIDER_ACCOUNTS_CAPABILITY } from "@openbot/contracts/team-protocol/provider-accounts-v1";
import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import { teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, onCleanup } from "solid-js";
import { useTurns } from "../../turns";
import { useAuth } from "../account/account-context";
import { useAgents } from "../agents/agents-context";
import { agentsPort } from "../agents/agents-port";
import { withHostAccountUsage } from "../agents/host-provider-accounts";
import { remoteAdminServer } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { createTeamBackups } from "./team-backups";
import { createTeamReporting } from "./team-reporting";

const CLOCK_TICK_MS = 30_000;

export function TeamPage(props: { hostName: string; onBack: () => void }) {
  const text = useText();
  const auth = useAuth();
  const { activeServer } = useServers();
  const { agentList, agentStatus, hostAccountLimits, hostProviderAccounts, modelOptions } = useAgents();
  const { activeTurns, usageLimits } = useTurns();
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
  onCleanup(() => window.clearInterval(clock));
  const backups = createTeamBackups({
    server: activeServer,
    agents: agentList,
    read: (agentId, serverId) => agentsPort().agent.getAgentBackupModels(agentId, serverId),
  });
  const usage = createMemo(() => {
    const server = activeServer();
    if (server?.kind === "remote") {
      if (!remoteAdminServer(server, PROVIDER_ACCOUNTS_CAPABILITY) || hostProviderAccounts() === null) return null;
    }
    return withHostAccountUsage(auth.accountUsage(), hostAccountLimits());
  });
  const rows = createMemo(() =>
    teamMemberRows({
      agents: backups.agents(),
      usage: usage(),
      providers: agentStatus().providers ?? [],
      modelOptions: modelOptions(),
      activeTurns: activeTurns(),
      usageLimits: usageLimits(),
      unknownBackups: backups.unknown(),
      text,
    }),
  );
  const chart = createTeamReporting({
    server: activeServer,
    agentIds: () => agentList().map((agent) => agent.id),
    read: (serverId) => agentsPort().agent.readReportingLines(serverId),
    save: (changes, serverId) => agentsPort().agent.saveReportingLines({ changes }, serverId),
  });
  const headerFrame = createPageHeaderFrame();
  return (
    <section class="agent-usage team-page" aria-label={text.t("teamPage.page.label")}>
      <PageHeader
        class="agent-usage-header"
        title={text.t("teamPage.page.title")}
        hostName={props.hostName}
        onBack={props.onBack}
        frame={headerFrame()}
      />
      <div class="agent-usage-body team-body">
        <TeamPanel rows={rows()} now={now()} chart={chart()} />
      </div>
    </section>
  );
}
