import type { AccountUsage, AccountUsageWindow, AgentReportingLine } from "@openbot/contracts/ipc";
import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import type { TeamChartSource } from "@openbot/ui/features/team/team-chart";
import { type TeamAgent, teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { currentText } from "@openbot/ui/text";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const NOW = Date.UTC(2026, 11, 9, 2, 0);
const hours = (count: number) => Math.round(NOW / 1_000 + count * 3_600);

function window(usedPercent: number, windowDurationMins: number, resetInHours: number): AccountUsageWindow {
  return { usedPercent, windowDurationMins, resetsAt: hours(resetInHours) };
}

function agent(id: string, name: string, title: string, fields: Partial<TeamAgent>): TeamAgent {
  return {
    id,
    name,
    title,
    provider: "claude",
    model: "claude-opus-5-5",
    reasoningEffort: "high",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
    ...fields,
  };
}

const AGENTS: TeamAgent[] = [
  agent("lead", "Ada", "Lead builder", {
    providerAccountId: "work",
    backupModels: { automatic: true, order: [{ provider: "antigravity", model: "gemini-4-carbon" }] },
  }),
  agent("review", "Ben", "Code review", {
    model: "claude-sonnet-5-5",
    reasoningEffort: "xhigh",
    usageLimitReturn: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "xhigh" },
    backupModels: {
      automatic: true,
      order: [
        { provider: "claude", model: "claude-sonnet-5-5" },
        { provider: "antigravity", model: "gemini-4-hydrogen" },
      ],
    },
  }),
  agent("ops", "Cleo", "Operations", {
    provider: "codex",
    model: "gpt-6-astra",
    reasoningEffort: "medium",
    pendingRuntime: { provider: "codex", model: "gpt-6", reasoningEffort: "medium" },
  }),
  agent("search", "Dev", "Code search", {
    provider: "antigravity",
    model: "gemini-4-hydrogen",
    reasoningEffort: "low",
  }),
  agent("helper", "Eli", "Helper", { model: "claude-haiku-5-5", reasoningEffort: "low" }),
];

const USAGE: AccountUsage = {
  limits: [
    { id: "claude", primary: window(96, 300, 2), secondary: window(71, 10_080, 30) },
    { id: "claude", accountId: "work", primary: window(38, 300, 3), secondary: window(55, 10_080, 50) },
    { id: "codex", primary: window(12, 300, 4), secondary: window(40, 10_080, 90) },
    {
      id: "antigravity",
      primary: null,
      secondary: null,
      groups: [
        {
          name: "Gemini",
          models: ["gemini-4-carbon", "gemini-4-hydrogen"],
          primary: window(20, 300, 1),
          secondary: null,
        },
      ],
    },
  ],
};

const LINES: AgentReportingLine[] = [
  { agentId: "lead", placement: { kind: "top" } },
  { agentId: "review", placement: { kind: "under", managerId: "lead" } },
  { agentId: "ops", placement: { kind: "under", managerId: "lead" } },
  { agentId: "search", placement: { kind: "under", managerId: "ops" } },
  { agentId: "helper", placement: { kind: "unplaced" } },
];

function chartSource(editable: boolean): TeamChartSource {
  return {
    kind: "ready",
    lines: LINES,
    canEdit: editable,
    view: "chart",
    setView: fn(),
    save: async () => ({ status: "saved", lines: LINES }),
  };
}

function TeamStory(props: { empty?: boolean; narrow?: boolean; chart?: "view" | "edit" }) {
  const text = currentText();
  const rows = () =>
    props.empty
      ? []
      : teamMemberRows({
          agents: AGENTS,
          usage: USAGE,
          providers: [
            {
              id: "claude",
              accounts: [
                { id: "default", label: "Personal", email: null, state: "connected", message: null },
                { id: "work", label: "Work", email: null, state: "connected", message: null },
              ],
            },
          ],
          modelOptions: [
            { provider: "claude", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
            { provider: "claude", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
            { provider: "claude", id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
            { provider: "codex", id: "gpt-6-astra", name: "GPT-6 Astra" },
            { provider: "codex", id: "gpt-6", name: "GPT-6" },
            { provider: "antigravity", id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
            { provider: "antigravity", id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
          ],
          activeTurns: { lead: "turn-1", search: "turn-2" },
          usageLimits: { helper: hours(2) },
          text,
        });
  return (
    <main
      style={{
        width: props.narrow ? "721px" : "100%",
        height: "1100px",
        overflow: "hidden",
        background: "var(--openbot-bg-canvas)",
      }}
    >
      <section class="agent-usage team-page" aria-label={text.t("teamPage.page.label")}>
        <PageHeader
          class="agent-usage-header"
          title={text.t("teamPage.page.title")}
          hostName="Local host"
          onBack={fn()}
        />
        <div class="agent-usage-body team-body">
          <TeamPanel rows={rows()} now={NOW} chart={props.chart ? chartSource(props.chart === "edit") : undefined} />
        </div>
      </section>
    </main>
  );
}

const meta = {
  title: "Pages/Team",
  component: TeamStory,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof TeamStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Team: Story = {};
export const Narrow: Story = { args: { narrow: true } };
export const Empty: Story = { args: { empty: true } };
export const Chart: Story = { args: { chart: "view" } };
export const ChartAdmin: Story = { args: { chart: "edit" } };
export const ChartNarrow: Story = { args: { chart: "view", narrow: true } };
