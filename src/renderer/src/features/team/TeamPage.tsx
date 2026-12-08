import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import { teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, onCleanup } from "solid-js";
import { useTurns } from "../../turns";
import { useAuth } from "../account/account-context";
import { useAgents } from "../agents/agents-context";
import { withHostAccountUsage } from "../agents/host-provider-accounts";
import { createPageHeaderFrame } from "../window/page-header-frame";

const CLOCK_TICK_MS = 30_000;

export function TeamPage(props: { hostName: string; onBack: () => void }) {
  const text = useText();
  const auth = useAuth();
  const { agentList, agentStatus, hostAccountLimits, modelOptions } = useAgents();
  const { activeTurns, usageLimits } = useTurns();
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
  onCleanup(() => window.clearInterval(clock));
  const rows = createMemo(() =>
    teamMemberRows({
      agents: agentList(),
      usage: withHostAccountUsage(auth.accountUsage(), hostAccountLimits()),
      providers: agentStatus().providers ?? [],
      modelOptions: modelOptions(),
      activeTurns: activeTurns(),
      usageLimits: usageLimits(),
      text,
    }),
  );
  const headerFrame = createPageHeaderFrame();
  return (
    <section class="agent-usage team-page" aria-label={text.t("team.page.label")}>
      <PageHeader
        class="agent-usage-header"
        title={text.t("team.page.title")}
        hostName={props.hostName}
        onBack={props.onBack}
        frame={headerFrame()}
      />
      <div class="agent-usage-body team-body">
        <TeamPanel rows={rows()} now={now()} />
      </div>
    </section>
  );
}
