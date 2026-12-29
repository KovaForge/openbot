import type { SetComputerSharingPolicyInput, TeamComputersSnapshot, TeamComputersView } from "@openbot/contracts/ipc";
import { ComputersPanel } from "@openbot/ui/features/computers/ComputersPanel";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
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
  it("deduplicates availableAgents when computing selected count and hides the row when empty", () => {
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

    const allSwitch = screen.getByRole("switch", { name: "All agents" });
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

    expect(screen.queryByRole("switch", { name: "All agents" })).toBeNull();
    expect(screen.getByText("No agents available.")).toBeTruthy();
  });
});
