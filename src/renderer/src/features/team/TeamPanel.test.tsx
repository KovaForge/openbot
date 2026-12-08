import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import { type TeamAgent, teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { PageRail } from "@openbot/ui/features/window/PageRail";
import { currentText } from "@openbot/ui/text";
import { render, screen, within } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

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
    expect(within(aoife).getByText("Working")).toBeTruthy();
    expect(within(aoife).getByText("Claude Opus 5.5")).toBeTruthy();
    expect(within(aoife).getAllByText("41% left").length).toBeGreaterThan(0);
    expect(within(aoife).getByText("No backup models")).toBeTruthy();

    const nadia = screen.getByRole("listitem", { name: "Nadia" });
    expect(within(nadia).getByText("On backup")).toBeTruthy();
    expect(within(nadia).getByText("Claude Sonnet 5.5")).toBeTruthy();
    expect(within(nadia).getByText("Returns to Claude Opus 5.5 when its quota resets")).toBeTruthy();
    expect(within(nadia).getByText("Backup models, used automatically")).toBeTruthy();

    const summary = screen.getByLabelText("Team summary");
    expect(within(within(summary).getByRole("listitem", { name: "Members" })).getByText("2")).toBeTruthy();
    expect(within(within(summary).getByRole("listitem", { name: "On backup" })).getByText("1")).toBeTruthy();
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
