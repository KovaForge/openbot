import { type AgentSummary, DEFAULT_AGENT_DEFAULTS } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { type DeveloperInstructionOptions, developerInstructionParts } from "./developer-instructions";

const TEST_AGENT: AgentSummary = {
  id: "agent-claude",
  name: "Mina",
  title: "Design",
  description: "Checks screens.",
  notifications: false,
  provider: "claude",
  model: "test-model",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: "/workspace",
  preview: "",
  updatedAt: null,
  avatarSeed: "mina",
  avatarHue: null,
  avatarUrl: null,
};

function instructions(computerUse: boolean, options: DeveloperInstructionOptions): string {
  return developerInstructionParts(
    { ...TEST_AGENT, computerUse },
    "/shared",
    [],
    "/automation",
    DEFAULT_AGENT_DEFAULTS,
    options,
  ).instructions;
}

const UI_CHECK_RULE = "For UI checks (visual checks, UI review, and testing an app that you start), use hypr-computer";

describe("agent screen for UI checks", () => {
  it("comes before Computer Use when the agent has the server", () => {
    const text = instructions(true, { agentScreen: true });
    expect(text).toContain(UI_CHECK_RULE);
    expect(text).toContain("Use computer_use for every other GUI task outside the embedded browser");
  });

  it("stays usable while Computer Use is not ready", () => {
    const text = instructions(true, { agentScreen: true, computerUseNotReady: true });
    expect(text).toContain("another desktop-control plugin except hypr-computer.");
    expect(text).toContain(UI_CHECK_RULE);
  });

  it("changes nothing for an agent without the server", () => {
    const text = instructions(true, {});
    expect(text).not.toContain("hypr-computer");
    expect(text).toContain("Use computer_use for every GUI task outside the embedded browser");
  });

  it("does not override Computer Use turned off", () => {
    expect(instructions(false, { agentScreen: true })).not.toContain("hypr-computer");
  });
});
