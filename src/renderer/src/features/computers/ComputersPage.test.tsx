import type { SetComputerSharingPolicyInput, TeamComputersSnapshot, TeamComputersView } from "@openbot/contracts/ipc";
import { ComputersPanel } from "@openbot/ui/features/computers/ComputersPanel";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputersPage } from "./ComputersPage";
import { WebComputersPage } from "./WebComputersPage";

vi.mock("../servers/server-settings", () => ({
  useServerSettings: () => ({ openServerSettings: vi.fn() }),
}));

vi.mock("../window/page-header-frame", () => ({
  createPageHeaderFrame: () => () => undefined,
}));

const AGENTS = [
  { id: "agent-1", name: "Atlas" },
  { id: "agent-2", name: "Bram" },
  { id: "agent-3", name: "Cleo" },
];

function createSnapshot(continueAgentIds: string[], shareWithOwner = true): TeamComputersSnapshot {
  return {
    availableAgents: AGENTS,
    server: {
      name: "studio-desktop",
      platform: "linux",
      online: true,
      sharedComputerId: null,
      tailscaleName: "studio-desktop",
      tailscaleIp: "100.64.0.10",
    },
    shared: [
      {
        id: "comp-laptop",
        memberId: "owner-1",
        memberName: "Alex",
        name: "field-laptop",
        platform: "linux",
        online: true,
        lastSeenAt: null,
        access: "ask",
        isOwn: true,
        computerUse: true,
        shareWithOwner,
        continueAgentIds,
        recentUsage: [],
        tailscaleName: "field-laptop",
        tailscaleIp: "100.64.0.12",
      },
      {
        id: "comp-notebook",
        memberId: "member-1",
        memberName: "Sam",
        name: "win-notebook",
        platform: "win32",
        online: false,
        lastSeenAt: "2026-12-27T08:15:00.000Z",
        access: "full",
        isOwn: false,
        tailscaleName: "win-notebook",
        tailscaleIp: "100.64.0.15",
      },
    ],
    network: [
      {
        id: "net-nas",
        name: "home-nas",
        platform: "linux",
        online: true,
        lastSeenAt: null,
        address: "100.64.0.21",
      },
    ],
  };
}

function createView(continueAgentIds: string[], shareWithOwner = true): TeamComputersView {
  return {
    currentComputerId: "comp-laptop",
    canEditPolicy: true,
    snapshot: createSnapshot(continueAgentIds, shareWithOwner),
  };
}

async function expandKeepWorkingDrawer(): Promise<HTMLElement> {
  const drawerButton = await screen.findByRole("button", { name: /Keep working on my request/i });
  if (drawerButton.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(drawerButton);
    await waitFor(() => expect(drawerButton).toHaveAttribute("aria-expanded", "true"));
  }
  return drawerButton;
}

let originalOpenBot: PropertyDescriptor | undefined;

function stubOpenBot(api: {
  getComputers: (serverId: string) => Promise<TeamComputersView>;
  setComputerSharingPolicy: (input: SetComputerSharingPolicyInput, serverId: string) => Promise<void>;
}) {
  originalOpenBot = Object.getOwnPropertyDescriptor(window, "openbot");
  Object.defineProperty(window, "openbot", {
    configurable: true,
    writable: true,
    value: {
      agent: api,
    },
  });
}

afterEach(() => {
  if (originalOpenBot) {
    Object.defineProperty(window, "openbot", originalOpenBot);
    originalOpenBot = undefined;
  } else if ("openbot" in window) {
    Reflect.deleteProperty(window, "openbot");
  }
  vi.restoreAllMocks();
});

describe("ComputersPanel unified Devices view", () => {
  it("renders server, shared computers, and network peers in one grid with merged Tailscale addresses", () => {
    const { container } = render(() => (
      <ComputersPanel
        snapshot={createSnapshot(["agent-1"], true)}
        currentComputerId="comp-laptop"
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onUpdatePolicy={vi.fn()}
      />
    ));

    const grids = container.querySelectorAll("ul.computers-grid");
    expect(grids).toHaveLength(1);
    const grid = grids.item(0);
    if (!(grid instanceof HTMLElement)) throw new Error("Expected computers grid element");
    expect(
      within(grid)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["studio-desktop", "field-laptop", "win-notebook", "home-nas"]);

    expect(screen.getByText("OpenBot server")).toBeTruthy();
    expect(screen.getByText("This computer")).toBeTruthy();
    const ddTexts = [...container.querySelectorAll("dl.computers-meta dd")].map((el) => el.textContent?.trim());
    expect(ddTexts).toContain("Yes · You");
    expect(ddTexts).toContain("Yes · Sam");
    expect(screen.getAllByText("No (Network only)")).toHaveLength(2);

    const monoValues = [...container.querySelectorAll("dd.computers-meta-mono")].map((el) => el.textContent);
    expect(monoValues).toEqual(["100.64.0.10", "100.64.0.12", "100.64.0.15", "100.64.0.21"]);

    const filterGroup = screen.getByRole("group", { name: "Filter devices" });
    expect(within(filterGroup).getByRole("button", { name: "All (4)" })).toHaveAttribute("aria-pressed", "true");
    expect(within(filterGroup).getByRole("button", { name: "Shared with agents (2)" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(within(filterGroup).getByRole("button", { name: "Network only (2)" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("filters devices accurately and counts a shared server under Shared with agents", async () => {
    const sharedServerSnapshot = createSnapshot(["agent-1"], true);
    sharedServerSnapshot.server = {
      ...sharedServerSnapshot.server,
      sharedComputerId: "comp-server",
      access: "full",
      isOwn: true,
      memberName: "Alex",
    };

    render(() => (
      <ComputersPanel
        snapshot={sharedServerSnapshot}
        currentComputerId="comp-server"
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onUpdatePolicy={vi.fn()}
      />
    ));

    const allBtn = screen.getByRole("button", { name: "All (4)" });
    const sharedBtn = screen.getByRole("button", { name: "Shared with agents (3)" });
    const networkBtn = screen.getByRole("button", { name: "Network only (1)" });

    fireEvent.click(sharedBtn);
    await waitFor(() => expect(sharedBtn).toHaveAttribute("aria-pressed", "true"));
    expect(allBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("studio-desktop")).toBeTruthy();
    expect(screen.getByText("field-laptop")).toBeTruthy();
    expect(screen.getByText("win-notebook")).toBeTruthy();
    expect(screen.queryByText("home-nas")).toBeNull();

    fireEvent.click(networkBtn);
    await waitFor(() => expect(networkBtn).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByText("studio-desktop")).toBeNull();
    expect(screen.queryByText("field-laptop")).toBeNull();
    expect(screen.getByText("home-nas")).toBeTruthy();

    fireEvent.click(allBtn);
    await waitFor(() => expect(allBtn).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("studio-desktop")).toBeTruthy();
    expect(screen.getByText("home-nas")).toBeTruthy();
  });

  it("shows empty states for Shared with agents and Network only filters", async () => {
    const openSettings = vi.fn();
    const emptySnapshot: TeamComputersSnapshot = {
      availableAgents: AGENTS,
      server: {
        name: "studio-desktop",
        platform: "linux",
        online: true,
        sharedComputerId: null,
      },
      shared: [],
    };

    const { unmount } = render(() => (
      <ComputersPanel
        snapshot={emptySnapshot}
        currentComputerId={null}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onOpenSharingSettings={openSettings}
      />
    ));

    fireEvent.click(screen.getByRole("button", { name: "Shared with agents (0)" }));
    expect(await screen.findByText("No shared computers yet")).toBeTruthy();
    const cta = screen.getByRole("button", { name: "Sharing settings" });
    fireEvent.click(cta);
    expect(openSettings).toHaveBeenCalledTimes(1);

    unmount();

    const allSharedSnapshot: TeamComputersSnapshot = {
      availableAgents: AGENTS,
      server: {
        name: "studio-desktop",
        platform: "linux",
        online: true,
        sharedComputerId: "comp-server",
        access: "full",
        isOwn: true,
      },
      shared: [],
    };

    render(() => (
      <ComputersPanel
        snapshot={allSharedSnapshot}
        currentComputerId={null}
        loading={false}
        error={null}
        onRetry={vi.fn()}
      />
    ));

    fireEvent.click(screen.getByRole("button", { name: "Network only (0)" }));
    expect(await screen.findByText("No network-only devices")).toBeTruthy();
  });

  it("keeps the Keep working on my request drawer collapsed by default and expands on click", async () => {
    render(() => (
      <ComputersPanel
        snapshot={createSnapshot(["agent-1", "agent-3"], true)}
        currentComputerId="comp-laptop"
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onUpdatePolicy={vi.fn()}
      />
    ));

    const drawerButton = screen.getByRole("button", { name: /Keep working on my request/i });
    expect(drawerButton).toHaveAttribute("aria-expanded", "false");
    expect(drawerButton.textContent).toContain("2 / 3 agents");
    expect(screen.queryByRole("switch", { name: "All agents" })).toBeNull();

    fireEvent.click(drawerButton);
    await waitFor(() => expect(drawerButton).toHaveAttribute("aria-expanded", "true"));
    expect(screen.getByRole("switch", { name: "All agents" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Atlas" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Bram" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Cleo" })).toBeChecked();

    fireEvent.click(drawerButton);
    await waitFor(() => expect(drawerButton).toHaveAttribute("aria-expanded", "false"));
    expect(screen.queryByRole("switch", { name: "All agents" })).toBeNull();
  });
});

describe("ComputersPage all-agents toggle", () => {
  it("selects and deselects all available agents in single atomic calls while preserving hidden IDs and shareWithOwner", async () => {
    let saved = ["agent-1", "agent-hidden"];
    let shareWithOwner = true;
    const getComputers = vi.fn(async () => createView([...saved], shareWithOwner));
    const setComputerSharingPolicy = vi.fn(async (input: SetComputerSharingPolicyInput) => {
      saved = input.continueAgentIds ?? [];
      shareWithOwner = input.shareWithOwner;
    });
    stubOpenBot({ getComputers, setComputerSharingPolicy });

    const { unmount } = render(() => <ComputersPage serverId="srv-1" hostName="Team" onBack={vi.fn()} />);

    expect(await screen.findByRole("heading", { level: 2, name: /Devices/ })).toBeTruthy();
    await expandKeepWorkingDrawer();

    const allSwitch = await screen.findByRole("switch", { name: "All agents" });
    expect(allSwitch).not.toBeChecked();
    expect(screen.getByText("1 / 3")).toBeTruthy();

    fireEvent.click(allSwitch);

    await waitFor(() => expect(screen.getByRole("switch", { name: "All agents" })).toBeChecked());
    expect(setComputerSharingPolicy).toHaveBeenCalledTimes(1);
    expect(setComputerSharingPolicy).toHaveBeenNthCalledWith(
      1,
      {
        computerId: "comp-laptop",
        shareWithOwner: true,
        continueAgentIds: ["agent-1", "agent-hidden", "agent-2", "agent-3"],
      },
      "srv-1",
    );
    expect(screen.getByText("3 / 3")).toBeTruthy();

    unmount();

    render(() => <ComputersPage serverId="srv-1" hostName="Team" onBack={vi.fn()} />);
    await expandKeepWorkingDrawer();
    const reloadedAll = await screen.findByRole("switch", { name: "All agents" });
    expect(reloadedAll).toBeChecked();
    expect(screen.getByText("3 / 3")).toBeTruthy();

    fireEvent.click(reloadedAll);

    await waitFor(() => expect(screen.getByRole("switch", { name: "All agents" })).not.toBeChecked());
    expect(setComputerSharingPolicy).toHaveBeenCalledTimes(2);
    expect(setComputerSharingPolicy).toHaveBeenNthCalledWith(
      2,
      {
        computerId: "comp-laptop",
        shareWithOwner: true,
        continueAgentIds: ["agent-hidden"],
      },
      "srv-1",
    );
    expect(screen.getByText("0 / 3")).toBeTruthy();
  });

  it("updates the master switch and count when individual agent switches change", async () => {
    let saved = ["agent-1", "agent-2"];
    const getComputers = vi.fn(async () => createView([...saved], false));
    const setComputerSharingPolicy = vi.fn(async (input: SetComputerSharingPolicyInput) => {
      saved = input.continueAgentIds ?? [];
    });
    stubOpenBot({ getComputers, setComputerSharingPolicy });

    render(() => <ComputersPage serverId="srv-1" hostName="Team" onBack={vi.fn()} />);

    await expandKeepWorkingDrawer();
    const allSwitch = await screen.findByRole("switch", { name: "All agents" });
    const cleoSwitch = screen.getByRole("switch", { name: "Cleo" });
    expect(allSwitch).not.toBeChecked();
    expect(screen.getByText("2 / 3")).toBeTruthy();

    fireEvent.click(cleoSwitch);

    await waitFor(() => expect(screen.getByRole("switch", { name: "All agents" })).toBeChecked());
    expect(screen.getByText("3 / 3")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Cleo" })).toBeChecked();

    fireEvent.click(screen.getByRole("switch", { name: "Cleo" }));

    await waitFor(() => expect(screen.getByRole("switch", { name: "All agents" })).not.toBeChecked());
    expect(screen.getByText("2 / 3")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Cleo" })).not.toBeChecked();
  });

  it("keeps cards visible, rolls switches back, and clears the inline error on the next successful update", async () => {
    let saved = ["agent-1"];
    let failNext = true;
    const getComputers = vi.fn(async () => createView([...saved], true));
    const setComputerSharingPolicy = vi.fn(async (input: SetComputerSharingPolicyInput) => {
      if (failNext) {
        failNext = false;
        throw new Error("Permission denied");
      }
      saved = input.continueAgentIds ?? [];
    });
    stubOpenBot({ getComputers, setComputerSharingPolicy });

    render(() => <ComputersPage serverId="srv-1" hostName="Team" onBack={vi.fn()} />);

    await expandKeepWorkingDrawer();
    const allSwitch = await screen.findByRole("switch", { name: "All agents" });
    expect(allSwitch).not.toBeChecked();
    expect(screen.getByText("1 / 3")).toBeTruthy();

    fireEvent.click(allSwitch);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Permission denied");
    expect(screen.getByText("field-laptop")).toBeTruthy();
    expect(allSwitch).not.toBeChecked();
    expect(allSwitch).not.toBeDisabled();
    expect(screen.getByText("1 / 3")).toBeTruthy();

    fireEvent.click(allSwitch);

    await waitFor(() => expect(screen.getByRole("switch", { name: "All agents" })).toBeChecked());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("3 / 3")).toBeTruthy();
  });
});

describe("WebComputersPage all-agents toggle", () => {
  it("handles atomic select-all and keeps cards visible on policy update error", async () => {
    let saved = ["agent-1"];
    let failNext = true;
    const load = vi.fn(async () => createSnapshot([...saved], false));
    const updatePolicy = vi.fn(async (_serverId: string, input: SetComputerSharingPolicyInput) => {
      if (failNext) {
        failNext = false;
        throw new Error("Network failure");
      }
      saved = input.continueAgentIds ?? [];
    });

    render(() => (
      <WebComputersPage serverId="srv-1" hostName="Team" load={load} updatePolicy={updatePolicy} onBack={vi.fn()} />
    ));

    expect(await screen.findByRole("heading", { level: 2, name: /Devices/ })).toBeTruthy();
    await expandKeepWorkingDrawer();
    const allSwitch = await screen.findByRole("switch", { name: "All agents" });
    expect(screen.getByText("1 / 3")).toBeTruthy();

    fireEvent.click(allSwitch);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Network failure");
    expect(screen.getByText("field-laptop")).toBeTruthy();
    expect(allSwitch).not.toBeChecked();
    expect(allSwitch).not.toBeDisabled();

    fireEvent.click(allSwitch);

    await waitFor(() => expect(screen.getByRole("switch", { name: "All agents" })).toBeChecked());
    expect(updatePolicy).toHaveBeenCalledTimes(2);
    expect(updatePolicy).toHaveBeenNthCalledWith(2, "srv-1", {
      computerId: "comp-laptop",
      shareWithOwner: false,
      continueAgentIds: ["agent-1", "agent-2", "agent-3"],
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("3 / 3")).toBeTruthy();
  });
});

describe("ComputersPanel edge cases", () => {
  it("deduplicates availableAgents when computing selected count and hides the row when empty", async () => {
    const duplicateSnapshot = createSnapshot(["agent-1", "agent-2"], true);
    duplicateSnapshot.availableAgents = [
      { id: "agent-1", name: "Atlas" },
      { id: "agent-1", name: "Atlas" },
      { id: "agent-2", name: "Bram" },
    ];
    const onUpdatePolicy = vi.fn();
    const { unmount } = render(() => (
      <ComputersPanel
        snapshot={duplicateSnapshot}
        currentComputerId="comp-laptop"
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onUpdatePolicy={onUpdatePolicy}
      />
    ));

    await expandKeepWorkingDrawer();
    const allSwitch = await screen.findByRole("switch", { name: "All agents" });
    expect(allSwitch).toBeChecked();
    expect(screen.getByText("2 / 2")).toBeTruthy();

    fireEvent.click(allSwitch);
    expect(onUpdatePolicy).toHaveBeenCalledWith({
      computerId: "comp-laptop",
      shareWithOwner: true,
      continueAgentIds: [],
    });

    unmount();

    const emptySnapshot = createSnapshot([], false);
    emptySnapshot.availableAgents = [];
    render(() => (
      <ComputersPanel
        snapshot={emptySnapshot}
        currentComputerId="comp-laptop"
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onUpdatePolicy={vi.fn()}
      />
    ));

    const emptyDrawer = screen.getByRole("button", { name: /Keep working on my request/i });
    expect(emptyDrawer.textContent).toContain("0 / 0 agents");
    await expandKeepWorkingDrawer();
    expect(screen.queryByRole("switch", { name: "All agents" })).toBeNull();
    expect(screen.getByText("No agents available.")).toBeTruthy();
  });
});
