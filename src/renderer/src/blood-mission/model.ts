import type {
  BloodMissionState,
  BloodOutcome,
  BloodOutcomeState,
  BloodWorkState,
  BloodWorkStatus,
} from "@openbot/contracts/blood-chat";

export const DIRECT_SECTION = "direct";

/** What the conversation pane shows. A channel target can single out one agent's assignment. */
export type Target =
  | { kind: "agent"; agentId: string; taskId?: string | undefined }
  /** A side thread is a channel of its own, named by the channel it belongs to. */
  | { kind: "channel"; channelId: string; agentId: string | null; parentId?: string | undefined };

export interface MapOutcome {
  id: string;
  passed: number;
  total: number;
  state: BloodOutcomeState;
}

export interface MapRow {
  agentId: string;
  name: string;
  work: BloodWorkState;
  outcome?: MapOutcome | undefined;
}

export interface MapSection {
  id: string;
  name: string;
  rows: MapRow[];
}

export const STATUS_WORD: Record<BloodWorkStatus, string> = {
  idle: "Resting",
  working: "Working",
  blocked: "Blocked",
  waiting: "Needs you",
  done: "Done",
};

/** An outcome hangs under the assignment whose agent and channel carry its owner's and channel's names. */
function outcomeFor(outcomes: readonly BloodOutcome[], owner: string, channel: string): MapOutcome | undefined {
  const match = outcomes.find(
    (item) =>
      item.state !== "delivered" && item.owner === owner && item.channel.toLowerCase() === channel.toLowerCase(),
  );
  return (
    match && {
      id: match.id,
      passed: match.checks.filter((check) => check.passed).length,
      total: match.checks.length,
      state: match.state,
    }
  );
}

export function mapSections(state: BloodMissionState, outcomes: readonly BloodOutcome[] = []): MapSection[] {
  const names = new Map(state.agents.map((agent) => [agent.id, agent.name]));
  return [
    {
      id: DIRECT_SECTION,
      name: "Direct chats",
      rows: state.agents.map((agent) => ({
        agentId: agent.id,
        name: agent.name,
        work: agent.direct,
        outcome: outcomeFor(outcomes, agent.name, "direct"),
      })),
    },
    ...state.channels.map((channel) => ({
      id: channel.id,
      name: channel.name,
      rows: channel.agents.map((row) => {
        const name = names.get(row.id) ?? "Former agent";
        return { agentId: row.id, name, work: row, outcome: outcomeFor(outcomes, name, channel.name) };
      }),
    })),
  ];
}

export function elapsed(since: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export function rowDetail(work: BloodWorkState): string {
  if (work.status === "blocked") return work.reason ?? "Reason not reported";
  if (work.status === "waiting") {
    const parts = [
      work.approvals > 0 && `${work.approvals} approval${work.approvals === 1 ? "" : "s"}`,
      work.questions > 0 && `${work.questions} question${work.questions === 1 ? "" : "s"}`,
    ].filter(Boolean);
    return parts.join(", ") || "Waiting for you in OpenBot";
  }
  return work.streaming ? "Streaming a reply" : "";
}
