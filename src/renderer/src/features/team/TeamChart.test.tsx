import type { AgentPlacement, AgentReportingChange, AgentReportingLine } from "@openbot/contracts/ipc";
import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import type { TeamChartSaveResult, TeamChartSource } from "@openbot/ui/features/team/team-chart";
import { type TeamAgent, type TeamMemberRow, teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { currentText } from "@openbot/ui/text";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

const ID = {
  vladislava: "agent-9c1f",
  aoife: "agent-41b7",
  nadia: "agent-77d0",
  mikhail: "agent-02aa",
  milena: "agent-5e19",
  sofia: "agent-b3c8",
  viktor: "agent-d604",
  declan: "agent-18fe",
};

const NAMES: Record<keyof typeof ID, string> = {
  vladislava: "Vladislava",
  aoife: "Aoife",
  nadia: "Nadia",
  mikhail: "Mikhail",
  milena: "Milena",
  sofia: "Sofia",
  viktor: "Viktor",
  declan: "Declan",
};

function agent(id: string, name: string, title = `${name} title`): TeamAgent {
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
  };
}

function rowsOf(agents: readonly TeamAgent[], active: Record<string, string | null> = {}): TeamMemberRow[] {
  return teamMemberRows({
    agents,
    usage: null,
    providers: [],
    modelOptions: [{ provider: "claude", id: "claude-opus-5-5", name: "Claude Opus 5.5" }],
    activeTurns: active,
    usageLimits: {},
    text: currentText(),
  });
}

const under = (key: keyof typeof ID): AgentPlacement => ({ kind: "under", managerId: ID[key] });
const TOP: AgentPlacement = { kind: "top" };
const UNPLACED: AgentPlacement = { kind: "unplaced" };

function line(key: keyof typeof ID, placement: AgentPlacement): AgentReportingLine {
  return { agentId: ID[key], placement };
}

const EIGHT: AgentReportingLine[] = [
  line("vladislava", TOP),
  line("aoife", under("vladislava")),
  line("nadia", under("vladislava")),
  line("mikhail", under("aoife")),
  line("milena", under("aoife")),
  line("sofia", under("aoife")),
  line("viktor", under("aoife")),
  line("declan", under("nadia")),
];

const SHUFFLED_AGENTS = (
  ["declan", "viktor", "sofia", "nadia", "mikhail", "vladislava", "milena", "aoife"] as const
).map((key) => agent(ID[key], NAMES[key]));

function ready(
  lines: AgentReportingLine[],
  fields: Partial<Extract<TeamChartSource, { kind: "ready" }>> = {},
): Extract<TeamChartSource, { kind: "ready" }> {
  return {
    kind: "ready",
    lines,
    canEdit: false,
    view: "chart",
    setView: vi.fn(),
    save: vi.fn(async (): Promise<TeamChartSaveResult> => ({ status: "saved", lines })),
    ...fields,
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function names(): string[] {
  return Array.from(document.querySelectorAll(".team-chart .team-member-name")).map((node) => node.textContent ?? "");
}

describe("Team chart", () => {
  it("shows the eight lines as one tree, siblings sorted by name, with the reading order as tab order", () => {
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={ready(EIGHT)} />);
    const chart = screen.getByRole("list", { name: "Team chart" });
    expect(within(chart).getAllByRole("listitem", { name: "Vladislava" })).toHaveLength(1);
    expect(names()).toEqual(["Vladislava", "Aoife", "Mikhail", "Milena", "Sofia", "Viktor", "Nadia", "Declan"]);
    const vladislava = within(chart).getByRole("listitem", { name: "Vladislava" });
    const direct = Array.from(vladislava.querySelectorAll(":scope > ul > li")).map((item) =>
      item.getAttribute("aria-label"),
    );
    expect(direct).toEqual(["Aoife", "Nadia"]);
    const aoife = within(chart).getByRole("listitem", { name: "Aoife" });
    const reports = Array.from(aoife.querySelectorAll(":scope > ul > li")).map((item) =>
      item.getAttribute("aria-label"),
    );
    expect(reports).toEqual(["Mikhail", "Milena", "Sofia", "Viktor"]);
    expect(screen.queryByRole("heading", { name: "Unplaced" })).toBeNull();
    const folds = within(chart).getAllByRole("button");
    expect(folds.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Hide 2 reports of Vladislava",
      "Hide 4 reports of Aoife",
      "Hide 1 report of Nadia",
    ]);
  });

  it("shows plain names, the title or Title not set, the state in words, and never a raw id", () => {
    const agents = SHUFFLED_AGENTS.map((entry) => (entry.id === ID.sofia ? { ...entry, title: "" } : entry));
    render(() => <TeamPanel rows={rowsOf(agents, { [ID.aoife]: "turn-1" })} now={0} chart={ready(EIGHT)} />);
    const sofia = screen.getByRole("listitem", { name: "Sofia" });
    expect(within(sofia).getByText("Title not set")).toBeTruthy();
    const aoife = screen.getByRole("listitem", { name: "Aoife" });
    expect(within(aoife).getAllByText("Working").length).toBeGreaterThan(0);
    for (const id of Object.values(ID)) expect(document.body.textContent).not.toContain(id);
    expect(within(screen.getByRole("listitem", { name: "Mikhail" })).getByText("Reports to Aoife")).toBeTruthy();
  });

  it("folds and unfolds a branch with a button that reports its state", async () => {
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={ready(EIGHT)} />);
    const hide = screen.getByRole("button", { name: "Hide 4 reports of Aoife" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(hide);
    await settle();
    expect(screen.queryByRole("listitem", { name: "Mikhail" })).toBeNull();
    const show = screen.getByRole("button", { name: "Show 4 reports of Aoife" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(show);
    await settle();
    expect(screen.getByRole("listitem", { name: "Mikhail" })).toBeTruthy();
  });

  it("moves focus to the fold button when a branch that holds focus is folded", async () => {
    const chain = [
      line("vladislava", TOP),
      line("aoife", under("vladislava")),
      line("nadia", under("aoife")),
      line("declan", under("nadia")),
    ];
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={ready(chain)} />);
    const inner = screen.getByRole("button", { name: "Hide 1 report of Aoife" });
    inner.focus();
    expect(inner).toHaveFocus();
    const outer = screen.getByRole("button", { name: "Hide 1 report of Vladislava" });
    fireEvent.click(outer);
    await settle();
    expect(screen.getByRole("button", { name: "Show 1 report of Vladislava" })).toHaveFocus();
  });

  it("puts unplaced agents in their own group at the end", () => {
    const lines = [
      line("vladislava", TOP),
      line("aoife", under("vladislava")),
      line("nadia", UNPLACED),
      line("declan", under("nadia")),
      line("mikhail", UNPLACED),
    ];
    const agents = [ID.vladislava, ID.aoife, ID.nadia, ID.declan, ID.mikhail].map((id) =>
      agent(id, Object.entries(ID).find(([, value]) => value === id)?.[0] ?? id),
    );
    render(() => <TeamPanel rows={rowsOf(agents)} now={0} chart={ready(lines)} />);
    const group = screen.getByRole("region", { name: "Unplaced" });
    expect(within(group).getByRole("listitem", { name: "declan" })).toBeTruthy();
    expect(names()).toEqual(["vladislava", "aoife", "mikhail", "nadia", "declan"]);
  });

  it("shows a report of an agent that is not on this page as unplaced, with no id", () => {
    const lines = [line("vladislava", TOP), line("aoife", under("declan"))];
    const agents = [agent(ID.vladislava, "Vladislava"), agent(ID.aoife, "Aoife")];
    render(() => <TeamPanel rows={rowsOf(agents)} now={0} chart={ready(lines)} />);
    const group = screen.getByRole("region", { name: "Unplaced" });
    expect(within(group).getByRole("listitem", { name: "Aoife" })).toBeTruthy();
    expect(document.body.textContent).not.toContain(ID.declan);
  });
});

describe("Team chart fallbacks and the toggle", () => {
  it("shows the list when no agent has a valid link, and says so", () => {
    const lines = SHUFFLED_AGENTS.map((entry) => ({ agentId: entry.id, placement: UNPLACED }));
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={ready(lines)} />);
    expect(screen.queryByRole("list", { name: "Team chart" })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(8);
    expect(screen.getByText("Nobody has a reporting line yet. The list is shown.")).toBeTruthy();
  });

  it("shows only today's list for a host without the capability, with no toggle and no Edit", () => {
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={{ kind: "unavailable" }} />);
    expect(screen.queryByRole("group", { name: "Team view" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit chart" })).toBeNull();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(8);
  });

  it("shows the list with Retry when the read failed", () => {
    const retry = vi.fn();
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={{ kind: "failed", retry }} />);
    expect(screen.getByText("The chart could not be loaded. The list is shown.")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps today's empty message for zero agents", () => {
    render(() => <TeamPanel rows={[]} now={0} chart={ready([])} />);
    expect(screen.getByText("This server has no agents yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit chart" })).toBeNull();
  });

  it("switches between Chart and List with buttons that report which view is on", () => {
    const setView = vi.fn();
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={ready(EIGHT, { view: "list", setView })} />);
    const group = screen.getByRole("group", { name: "Team view" });
    expect(within(group).getByRole("button", { name: "List" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "Chart" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("list", { name: "Team chart" })).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Chart" }));
    expect(setView).toHaveBeenCalledWith("chart");
  });

  it("gives a member viewer the chart and no Edit button", () => {
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={ready(EIGHT, { canEdit: false })} />);
    expect(screen.getByRole("list", { name: "Team chart" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit chart" })).toBeNull();
  });
});

describe("Team chart editor", () => {
  function open(fields: Partial<Extract<TeamChartSource, { kind: "ready" }>> = {}) {
    const chart = ready(EIGHT, { canEdit: true, ...fields });
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={chart} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit chart" }));
    return chart;
  }

  async function moveViktorUnderNadia() {
    const picker = await screen.findByRole("combobox", { name: "Viktor reports to" });
    fireEvent.change(picker, { target: { value: `under:${ID.nadia}` } });
    await settle();
  }

  it("moves Viktor under Nadia: one row in the preview, then Save sends one change with the old placement", async () => {
    const saved: AgentReportingLine[] = EIGHT.map((entry) =>
      entry.agentId === ID.viktor ? { agentId: ID.viktor, placement: under("nadia") } : entry,
    );
    const save = vi.fn(
      async (_changes: AgentReportingChange[]): Promise<TeamChartSaveResult> => ({ status: "saved", lines: saved }),
    );
    open({ save });
    await screen.findByRole("group", { name: "Edit the team chart" });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await moveViktorUnderNadia();
    const preview = screen.getByRole("region", { name: "Changes to save" });
    const rows = within(preview).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["Viktor: Under Aoife to Under Nadia"]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(save).toHaveBeenCalledWith([{ agentId: ID.viktor, expected: under("aoife"), next: under("nadia") }]);
    expect(screen.queryByRole("group", { name: "Edit the team chart" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit chart" })).toHaveFocus();
  });

  it("does not offer a loop: no self and none of an agent's own reports in its picker", async () => {
    open();
    const picker = await screen.findByRole("combobox", { name: "Aoife reports to" });
    const options = within(picker)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options[0]).toBe("Top");
    expect(options.at(-1)).toBe("Unplaced");
    expect(options).not.toContain("Under Aoife");
    for (const report of ["Mikhail", "Milena", "Sofia", "Viktor"]) expect(options).not.toContain(`Under ${report}`);
    expect(options).toContain("Under Nadia");
  });

  it("shows current against proposed on a conflict, makes the admin start again, and retries nothing", async () => {
    const current: AgentReportingLine[] = EIGHT.map((entry) =>
      entry.agentId === ID.viktor ? { agentId: ID.viktor, placement: under("milena") } : entry,
    );
    const save = vi.fn(
      async (_changes: AgentReportingChange[]): Promise<TeamChartSaveResult> => ({
        status: "conflict",
        lines: current,
      }),
    );
    open({ save });
    await moveViktorUnderNadia();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    const alert = screen.getByRole("alert", { name: "The chart changed while you were editing" });
    expect(within(alert).getByText("Viktor: now Under Milena. Your change: Under Nadia.")).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start again from the current chart" }));
    await settle();
    const picker = screen.getByRole("combobox", { name: "Viktor reports to" });
    expect(picker instanceof HTMLSelectElement && picker.value).toBe(`under:${ID.milena}`);
    expect(screen.getByText("No changes yet.")).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps the editor open with a plain message when the save fails", async () => {
    const save = vi.fn(async (_changes: AgentReportingChange[]) => ({ status: "failed" as const }));
    open({ save });
    await moveViktorUnderNadia();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("The chart was not saved. Try again.");
    expect(screen.getByRole("group", { name: "Edit the team chart" })).toBeTruthy();
  });

  it("closes on Escape and returns focus to the Edit button without saving", async () => {
    const chart = open();
    const editor = await screen.findByRole("group", { name: "Edit the team chart" });
    fireEvent.keyDown(within(editor).getByRole("combobox", { name: "Viktor reports to" }), { key: "Escape" });
    await settle();
    expect(screen.queryByRole("group", { name: "Edit the team chart" })).toBeNull();
    expect(chart.save).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Edit chart" })).toHaveFocus();
  });

  it("leaves the editor when the chart stops being available, such as after a server switch", async () => {
    const [source, setSource] = (await import("solid-js")).createSignal<TeamChartSource>(
      ready(EIGHT, { canEdit: true }),
    );
    render(() => <TeamPanel rows={rowsOf(SHUFFLED_AGENTS)} now={0} chart={source()} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit chart" }));
    await screen.findByRole("group", { name: "Edit the team chart" });
    setSource({ kind: "loading" });
    await settle();
    expect(screen.queryByRole("group", { name: "Edit the team chart" })).toBeNull();
    setSource(ready(EIGHT, { canEdit: true }));
    await settle();
    expect(screen.queryByRole("group", { name: "Edit the team chart" })).toBeNull();
  });
});
