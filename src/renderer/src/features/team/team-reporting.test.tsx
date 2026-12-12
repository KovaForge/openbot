import type { AgentPlacement, AgentReportingLine, AgentReportingLines, ServerSummary } from "@openbot/contracts/ipc";
import { AGENT_REPORTING_CAPABILITY } from "@openbot/contracts/team-protocol/agent-reporting-v1";
import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createTeamReporting, type TeamReportingSource } from "./team-reporting";

const TOP: AgentPlacement = { kind: "top" };

function lines(...entries: [string, AgentPlacement][]): AgentReportingLines {
  return { lines: entries.map(([agentId, placement]): AgentReportingLine => ({ agentId, placement })) };
}

const LOCAL: ServerSummary = {
  id: "local",
  name: "This computer",
  kind: "local",
  state: "online",
  apiUrl: null,
  remoteDesktopAvailable: false,
  logoUrl: null,
  role: "owner",
  active: true,
  notificationsMuted: false,
  notificationsMutedUntil: null,
  notificationLevel: "all",
};

function remote(
  role: ServerSummary["role"],
  capabilities: readonly string[] = [AGENT_REPORTING_CAPABILITY],
  id = "srv-1",
): ServerSummary {
  return {
    ...LOCAL,
    id,
    name: "Joined host",
    kind: "remote",
    apiUrl: "https://host.example",
    role,
    compatibility: {
      localAppVersion: "0.88.0",
      hostAppVersion: "0.88.0",
      localProtocol: { minimum: 1, maximum: 10 },
      hostProtocol: { minimum: 1, maximum: 10 },
      negotiatedProtocol: 10,
      capabilities: [...capabilities],
    },
  };
}

function setup(server: ServerSummary | undefined, overrides: Partial<TeamReportingSource> = {}) {
  const [current, setServer] = createSignal<ServerSummary | undefined>(server);
  const [ids, setIds] = createSignal<readonly string[]>(["a", "b"]);
  const read = vi
    .fn<TeamReportingSource["read"]>()
    .mockResolvedValue(lines(["a", TOP], ["b", { kind: "under", managerId: "a" }]));
  const save = vi.fn<TeamReportingSource["save"]>().mockResolvedValue({ status: "saved", lines: [] });
  let dispose!: () => void;
  const chart = createRoot((cleanup) => {
    dispose = cleanup;
    return createTeamReporting({ server: current, agentIds: ids, read, save, ...overrides });
  });
  return { chart, setServer, setIds, read, save, dispose };
}

describe("Team reporting source", () => {
  it("reads the local chart and lets the owner edit", async () => {
    const { chart, read, dispose } = setup(LOCAL);
    try {
      expect(chart().kind).toBe("loading");
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      expect(read).toHaveBeenCalledWith(undefined);
      const value = chart();
      expect(value.kind === "ready" && value.canEdit).toBe(true);
    } finally {
      dispose();
    }
  });

  it("never reads from a host without the capability and shows no chart", () => {
    const { chart, read, dispose } = setup(remote("owner", []));
    try {
      expect(chart().kind).toBe("unavailable");
      expect(read).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("never reads from a host that is offline", () => {
    const { chart, read, dispose } = setup({ ...remote("owner"), state: "offline" });
    try {
      expect(chart().kind).toBe("unavailable");
      expect(read).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("gives a member the chart without edit rights and an admin both", async () => {
    const member = setup(remote("member"));
    const admin = setup(remote("admin"));
    try {
      await vi.waitFor(() => expect(member.chart().kind).toBe("ready"));
      await vi.waitFor(() => expect(admin.chart().kind).toBe("ready"));
      const memberValue = member.chart();
      const adminValue = admin.chart();
      expect(memberValue.kind === "ready" && memberValue.canEdit).toBe(false);
      expect(adminValue.kind === "ready" && adminValue.canEdit).toBe(true);
    } finally {
      member.dispose();
      admin.dispose();
    }
  });

  it("drops the old chart on a server switch and reads the new host", async () => {
    const { chart, setServer, read, dispose } = setup(remote("admin"));
    try {
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      setServer(remote("admin", [AGENT_REPORTING_CAPABILITY], "srv-2"));
      flush();
      expect(chart().kind).toBe("loading");
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith("srv-2");
      setServer(remote("admin", []));
      flush();
      expect(chart().kind).toBe("unavailable");
    } finally {
      dispose();
    }
  });

  it("ignores a read that comes back after a server switch", async () => {
    let release: (value: AgentReportingLines) => void = () => undefined;
    const slow = new Promise<AgentReportingLines>((resolve) => {
      release = resolve;
    });
    const read = vi
      .fn<TeamReportingSource["read"]>()
      .mockReturnValueOnce(slow)
      .mockResolvedValue(lines(["z", TOP]));
    const { chart, setServer, dispose } = setup(remote("admin"), { read });
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      setServer(remote("admin", [AGENT_REPORTING_CAPABILITY], "srv-2"));
      flush();
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      release(lines(["old", TOP]));
      await slow;
      const value = chart();
      expect(value.kind === "ready" && value.lines.map((entry) => entry.agentId)).toEqual(["z"]);
    } finally {
      dispose();
    }
  });

  it("reads again when the agent list changes and when the window gets focus", async () => {
    const { chart, setIds, read, dispose } = setup(LOCAL);
    try {
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      setIds(["a", "b", "c"]);
      flush();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    } finally {
      dispose();
    }
  });

  it("shows a failed read with Retry, and Retry reads again", async () => {
    const read = vi
      .fn<TeamReportingSource["read"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(lines(["a", TOP]));
    const { chart, dispose } = setup(LOCAL, { read });
    try {
      await vi.waitFor(() => expect(chart().kind).toBe("failed"));
      const failed = chart();
      if (failed.kind !== "failed") throw new Error("expected a failed read");
      failed.retry();
      flush();
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      dispose();
    }
  });

  it("keeps the chart after a save and returns the result of a conflict as it is", async () => {
    const saved = lines(["a", TOP], ["b", TOP]);
    const save = vi.fn<TeamReportingSource["save"]>().mockResolvedValueOnce({ status: "saved", lines: saved.lines });
    const { chart, dispose } = setup(LOCAL, { save });
    try {
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      const value = chart();
      if (value.kind !== "ready") throw new Error("expected a ready chart");
      const result = await value.save([{ agentId: "b", expected: { kind: "under", managerId: "a" }, next: TOP }]);
      expect(result.status).toBe("saved");
      const after = chart();
      expect(after.kind === "ready" && after.lines).toEqual(saved.lines);
      expect(save).toHaveBeenCalledWith(expect.any(Array), undefined);
    } finally {
      dispose();
    }
  });

  it("reports a failed save without throwing", async () => {
    const save = vi.fn<TeamReportingSource["save"]>().mockRejectedValue(new Error("network"));
    const { chart, dispose } = setup(LOCAL, { save });
    try {
      await vi.waitFor(() => expect(chart().kind).toBe("ready"));
      const value = chart();
      if (value.kind !== "ready") throw new Error("expected a ready chart");
      expect(await value.save([])).toEqual({ status: "failed" });
    } finally {
      dispose();
    }
  });
});
