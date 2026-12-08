import type { AgentBackupModelSettings, ServerSummary } from "@openbot/contracts/ipc";
import { AGENT_BACKUP_MODELS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-backup-models-v1";
import type { AgentProfile } from "@openbot/ui/data";
import { TeamPanel } from "@openbot/ui/features/team/TeamPanel";
import { type TeamAgent, teamMemberRows } from "@openbot/ui/features/team/team-rows";
import { PageRail } from "@openbot/ui/features/window/PageRail";
import { currentText } from "@openbot/ui/text";
import { render, screen, within } from "@solidjs/testing-library";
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
