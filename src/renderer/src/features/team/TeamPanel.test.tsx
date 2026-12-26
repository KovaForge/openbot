import type {
  AgentBackupModelSettings,
  AgentReportingLine,
  AgentReportingResult,
  ServerSummary,
} from "@openbot/contracts/ipc";
import { AGENT_BACKUP_MODELS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-backup-models-v1";
import type { AgentProfile } from "@openbot/ui/data";
import { TeamChart } from "@openbot/ui/features/team/TeamChart";
import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import { buildTeamChart, type TeamChartNode, type TeamChartSource } from "@openbot/ui/features/team/team-chart";
import { type TeamAgent, type TeamMemberRow, teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { PageRail } from "@openbot/ui/features/window/PageRail";
import { currentText } from "@openbot/ui/text";
import { render, screen, waitFor, within } from "@solidjs/testing-library";
import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createTeamBackups } from "./team-backups";

const RESET = 1_900_000_000;

function agent(id: string, fields: Partial<TeamAgent> = {}): TeamAgent {
  return {
    id,
    name: id,
    title: `${id} title`,
    provider: "claude",
    model: "claude-opus-5-5",
    reasoningEffort: "high",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
    ...fields,
  };
}

describe("Team page", () => {
  it("shows every agent with its model, quota left, state and backups", () => {
    const rows = teamMemberRows({
      agents: [
        agent("Aoife"),
        agent("Nadia", {
          model: "claude-sonnet-5-5",
          usageLimitReturn: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "high" },
          backupModels: { automatic: true, order: [{ provider: "claude", model: "claude-opus-5-5" }] },
        }),
      ],
      usage: {
        limits: [
          {
            id: "claude",
            primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: RESET },
            secondary: { usedPercent: 59, windowDurationMins: 10_080, resetsAt: RESET },
          },
        ],
      },
      providers: [],
      modelOptions: [
        { provider: "claude", id: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { provider: "claude", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      ],
      activeTurns: { Aoife: "turn-1" },
      usageLimits: {},
      text: currentText(),
    });
    render(() => <TeamPanel rows={rows} now={RESET * 1_000 - 3_600_000} />);

    const aoife = screen.getByRole("listitem", { name: "Aoife" });
    expect(within(aoife).getByRole("heading", { level: 2, name: "Aoife" })).toBeTruthy();
    expect(within(aoife).getByText("Working")).toBeTruthy();
    expect(within(aoife).getByText("Claude Opus 5.5")).toBeTruthy();
    expect(within(aoife).getAllByText("41% left").length).toBeGreaterThan(0);
    expect(within(aoife).getByText("No backup models")).toBeTruthy();

    const nadia = screen.getByRole("listitem", { name: "Nadia" });
    expect(within(nadia).getByText("On backup")).toBeTruthy();
    expect(within(nadia).getByText("Claude Sonnet 5.5")).toBeTruthy();
    expect(within(nadia).getByText("Returns to Claude Opus 5.5 when its quota resets")).toBeTruthy();
    expect(within(nadia).getByRole("heading", { level: 3, name: "Backup models, used automatically" })).toBeTruthy();

    const summary = screen.getByLabelText("Team summary");
    expect(within(summary).getByRole("listitem", { name: "2 Members" })).toBeTruthy();
    expect(within(summary).getByRole("listitem", { name: "1 On backup" })).toBeTruthy();
  });

  it("hides the backups section when backup settings are unknown", () => {
    const rows = teamMemberRows({
      agents: [agent("Aoife")],
      usage: null,
      providers: [],
      modelOptions: [],
      activeTurns: {},
      usageLimits: {},
      unknownBackups: new Set(["Aoife"]),
      text: currentText(),
    });
    render(() => <TeamPanel rows={rows} now={0} />);
    const aoife = screen.getByRole("listitem", { name: "Aoife" });
    expect(within(aoife).queryByText("No backup models")).toBeNull();
  });

  it("says when the server has no agents", () => {
    render(() => <TeamPanel rows={[]} now={0} />);
    expect(screen.getByText("This server has no agents yet.")).toBeTruthy();
  });
});

describe("Team in the side rail", () => {
  function rail(onTeam?: (button: HTMLElement) => void) {
    return render(() => (
      <PageRail
        hidden={false}
        current={null}
        pinned={["team", "usage"]}
        onPinChange={vi.fn()}
        usageRows={[]}
        onAgents={vi.fn()}
        onTeam={onTeam}
        onUsage={vi.fn()}
        onSettings={vi.fn()}
        help={<span />}
      />
    ));
  }

  it("sits just above Usage and opens the Team page", () => {
    const onTeam = vi.fn();
    rail(onTeam);
    const team = screen.getByRole("button", { name: "Team" });
    const usage = screen.getByRole("button", { name: "Usage" });
    const buttons = screen.getAllByRole("button");
    expect(buttons.indexOf(usage)).toBe(buttons.indexOf(team) + 1);
    team.click();
    expect(onTeam).toHaveBeenCalledOnce();
  });

  it("is left out where no Team page is wired", () => {
    rail();
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
    expect(screen.getByRole("button", { name: "Usage" })).toBeTruthy();
  });
});

describe("Team backup loading on joined servers", () => {
  function remoteServer(role: ServerSummary["role"]): ServerSummary {
    return {
      id: "srv-1",
      name: "Joined host",
      kind: "remote",
      state: "online",
      apiUrl: "https://host.example",
      remoteDesktopAvailable: false,
      logoUrl: null,
      role,
      active: true,
      notificationsMuted: false,
      notificationsMutedUntil: null,
      notificationLevel: "all",
      compatibility: {
        localAppVersion: "0.85.0",
        hostAppVersion: "0.85.0",
        localProtocol: { minimum: 1, maximum: 10 },
        hostProtocol: { minimum: 1, maximum: 10 },
        negotiatedProtocol: 10,
        capabilities: [AGENT_BACKUP_MODELS_CAPABILITY],
      },
    };
  }

  function profile(id: string, updatedAt = "2026-12-09T00:00:00Z"): AgentProfile {
    return {
      ...agent(id),
      description: "",
      notifications: true,
      threadId: null,
      time: "",
      preview: "",
      updatedAt,
    };
  }

  it("fetches backup settings for remote admins and hides them for non-admin members", async () => {
    const read = vi.fn<(agentId: string, serverId: string) => Promise<AgentBackupModelSettings>>().mockResolvedValue({
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: "gemini-4-carbon" }] },
      usageLimitReturn: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "high" },
    });
    const [server, setServer] = createSignal<ServerSummary | undefined>(remoteServer("member"));
    const [agents, setAgents] = createSignal<AgentProfile[]>([profile("Sofia")]);

    let dispose!: () => void;
    const backups = createRoot((cleanup) => {
      dispose = cleanup;
      return createTeamBackups({ server, agents, read });
    });

    try {
      expect(backups.unknown().has("Sofia")).toBe(true);
      expect(read).not.toHaveBeenCalled();

      setServer(remoteServer("owner"));
      await vi.waitFor(() => expect(backups.unknown().has("Sofia")).toBe(false));
      expect(read).toHaveBeenCalledWith("Sofia", "srv-1");
      expect(backups.agents()[0]?.backupModels?.automatic).toBe(true);
      expect(backups.agents()[0]?.usageLimitReturn?.model).toBe("claude-opus-5-5");

      setAgents([profile("Sofia", "2026-12-09T01:00:00Z")]);
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    } finally {
      dispose();
    }
  });
});

describe("Team chart layout", () => {
  const CHART_NAMES = ["Viktor", "Aoife", "Bruno", "Chen", "Nadia", "Dara", "Emil"];

  const CHART_LINES: AgentReportingLine[] = [
    { agentId: "viktor", placement: { kind: "top" } },
    { agentId: "aoife", placement: { kind: "under", managerId: "viktor" } },
    { agentId: "nadia", placement: { kind: "under", managerId: "viktor" } },
    { agentId: "bruno", placement: { kind: "under", managerId: "aoife" } },
    { agentId: "chen", placement: { kind: "under", managerId: "aoife" } },
    { agentId: "dara", placement: { kind: "under", managerId: "nadia" } },
    { agentId: "emil", placement: { kind: "under", managerId: "nadia" } },
  ];

  function chartRows(): TeamMemberRow[] {
    return teamMemberRows({
      agents: CHART_NAMES.map((name) => agent(name.toLowerCase(), { name })),
      usage: null,
      providers: [],
      modelOptions: [],
      activeTurns: {},
      usageLimits: {},
      text: currentText(),
    });
  }

  function findNode(node: TeamChartNode, agentId: string): TeamChartNode | undefined {
    if (node.row.agent.id === agentId) return node;
    for (const report of node.reports) {
      const found = findNode(report, agentId);
      if (found) return found;
    }
    return undefined;
  }

  function chartNode(tree: ReturnType<typeof buildTeamChart>, agentId: string): TeamChartNode | undefined {
    for (const root of [...tree.tops, ...tree.unplaced]) {
      const found = findNode(root, agentId);
      if (found) return found;
    }
    return undefined;
  }

  it("gives a leaf one column and a manager the sum of the columns of its reports", () => {
    const tree = buildTeamChart(chartRows(), CHART_LINES);
    expect(chartNode(tree, "bruno")?.columns).toBe(1);
    expect(chartNode(tree, "chen")?.columns).toBe(1);
    expect(chartNode(tree, "emil")?.columns).toBe(1);
    expect(chartNode(tree, "aoife")?.columns).toBe(2);
    expect(chartNode(tree, "nadia")?.columns).toBe(2);
    expect(chartNode(tree, "viktor")?.columns).toBe(4);
  });

  it("shrinks a folded manager to one column and takes that room from its parent", () => {
    const tree = buildTeamChart(chartRows(), CHART_LINES, new Set(["aoife"]));
    expect(chartNode(tree, "aoife")?.columns).toBe(1);
    expect(chartNode(tree, "nadia")?.columns).toBe(2);
    expect(chartNode(tree, "viktor")?.columns).toBe(3);
  });

  it("folds nested managers one level at a time", () => {
    const leafFolded = buildTeamChart(chartRows(), CHART_LINES, new Set(["dara"]));
    expect(chartNode(leafFolded, "dara")?.columns).toBe(1);
    expect(chartNode(leafFolded, "nadia")?.columns).toBe(2);
    expect(chartNode(leafFolded, "viktor")?.columns).toBe(4);

    const bothFolded = buildTeamChart(chartRows(), CHART_LINES, new Set(["aoife", "nadia"]));
    expect(chartNode(bothFolded, "viktor")?.columns).toBe(2);

    const rootFolded = buildTeamChart(chartRows(), CHART_LINES, new Set(["viktor", "aoife"]));
    expect(chartNode(rootFolded, "viktor")?.columns).toBe(1);
    expect(chartNode(rootFolded, "aoife")?.columns).toBe(1);
  });

  it("puts the column count on every node and folds a branch away", async () => {
    const chart: Extract<TeamChartSource, { kind: "ready" }> = {
      kind: "ready",
      lines: CHART_LINES,
      canEdit: true,
      view: "chart",
      setView: vi.fn(),
      save: vi.fn(async (): Promise<AgentReportingResult> => ({ status: "saved", lines: CHART_LINES })),
    };
    render(() => <TeamChart rows={chartRows()} chart={chart} />);

    const columnsOf = (name: string): string =>
      screen.getByRole("listitem", { name }).style.getPropertyValue("--team-columns");
    expect(columnsOf("Viktor")).toBe("4");
    expect(columnsOf("Aoife")).toBe("2");
    expect(columnsOf("Bruno")).toBe("1");

    screen.getByRole("button", { name: "Hide 2 reports of Aoife" }).click();

    await waitFor(() => {
      expect(columnsOf("Viktor")).toBe("3");
      expect(columnsOf("Aoife")).toBe("1");
    });
    expect(screen.queryByRole("listitem", { name: "Bruno" })).toBeNull();
    expect(screen.queryByRole("listitem", { name: "Chen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show 2 reports of Aoife" })).toBeTruthy();
  });

  it("orders solid reports before dotted reports and marks mixed and dotted branches", () => {
    const mixedLines: AgentReportingLine[] = [
      { agentId: "vladislava", placement: { kind: "top" } },
      { agentId: "astra", placement: { kind: "under", managerId: "vladislava", style: "dotted" } },
      { agentId: "nadia", placement: { kind: "under", managerId: "vladislava" } },
      { agentId: "neon", placement: { kind: "under", managerId: "vladislava", style: "dotted" } },
      { agentId: "aoife", placement: { kind: "under", managerId: "vladislava" } },
      { agentId: "opus", placement: { kind: "under", managerId: "vladislava", style: "dotted" } },
      { agentId: "solo", placement: { kind: "under", managerId: "aoife", style: "dotted" } },
    ];
    const names = ["Vladislava", "Aoife", "Nadia", "Astra", "Neon", "Opus", "Solo"];
    const rows = teamMemberRows({
      agents: names.map((name) => agent(name.toLowerCase(), { name })),
      usage: null,
      providers: [],
      modelOptions: [],
      activeTurns: {},
      usageLimits: {},
      text: currentText(),
    });
    const tree = buildTeamChart(rows, mixedLines);
    const root = tree.tops[0];
    expect(root?.reports.map((node) => node.row.agent.name)).toEqual(["Aoife", "Nadia", "Astra", "Neon", "Opus"]);
    expect(root?.reports.map((node) => node.dotted)).toEqual([false, false, true, true, true]);
    expect(root?.columns).toBe(5);

    const chart: Extract<TeamChartSource, { kind: "ready" }> = {
      kind: "ready",
      lines: mixedLines,
      canEdit: true,
      view: "chart",
      setView: vi.fn(),
      save: vi.fn(async (): Promise<AgentReportingResult> => ({ status: "saved", lines: mixedLines })),
    };
    render(() => <TeamChart rows={rows} chart={chart} />);
    const vladislava = screen.getByRole("listitem", { name: "Vladislava" });
    expect(within(vladislava).getAllByRole("list")[0]?.getAttribute("data-branch-style")).toBe("mixed");
    const aoife = screen.getByRole("listitem", { name: "Aoife" });
    expect(within(aoife).getByRole("list").getAttribute("data-branch-style")).toBe("dotted");
    const astra = screen.getByRole("listitem", { name: "Astra" });
    expect(astra.hasAttribute("data-dotted")).toBe(true);
    expect(within(astra).getByText("Dotted line to Vladislava")).toBeTruthy();
    expect(aoife.hasAttribute("data-dotted")).toBe(false);
    expect(within(aoife).getByText("Reports to Vladislava")).toBeTruthy();
  });
});
