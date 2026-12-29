import { DEFAULT_FREE_RESET_MODE_SETTINGS, type FreeResetModeStatus } from "@openbot/contracts/ipc";
import { ConversationModeBadges } from "@openbot/ui/features/conversation/ConversationModeBadges";
import { conversationModes } from "@openbot/ui/features/conversation/conversation-modes";
import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";

const active: FreeResetModeStatus = {
  settings: DEFAULT_FREE_RESET_MODE_SETTINGS,
  active: true,
  phase: "active",
  family: "google",
  startedAt: "2026-12-28T00:00:00.000Z",
  until: "2026-12-29T00:00:00.000Z",
  damaged: false,
  agentCount: 2,
  problemCount: 0,
  note: null,
};

const mixed = {
  requireMixedModelFamilies: true,
  availableFamilies: ["anthropic", "google"],
  mixedAvailable: true,
  nextResetAt: null,
};

const single = {
  requireMixedModelFamilies: true,
  availableFamilies: ["google"],
  mixedAvailable: false,
  nextResetAt: "2026-12-29T00:00:00.000Z",
};

const show = (input: Parameters<typeof conversationModes>[0]) =>
  render(() => <ConversationModeBadges modes={conversationModes(input)} />);

describe("conversation mode labels", () => {
  it("names the free-reset family and says until when", () => {
    show({ freeReset: active, agentId: "builder" });
    expect(screen.getByRole("status")).toHaveTextContent("Free reset: Google");
    expect(screen.getByRole("status").getAttribute("title")).toContain("Agents use Google models for now, until");
  });

  it("hides free reset in the direct chat of an excluded agent, but not in a channel", () => {
    const excluded = { ...active, settings: { ...active.settings, excludedAgentIds: ["builder"] } };
    expect(conversationModes({ freeReset: excluded, agentId: "builder" }).freeReset).toBeUndefined();
    expect(conversationModes({ freeReset: excluded }).freeReset?.family).toBe("google");
  });

  it("says that free reset is ending and shows the mixed-model rule again", () => {
    show({ freeReset: { ...active, active: false, phase: "restoring" }, families: mixed });
    const [ending, rule] = screen.getAllByRole("status");
    expect(ending).toHaveTextContent("Ending free reset");
    expect(rule).toHaveTextContent("Mixed models");
  });

  it("shows only free reset while it overrides the mixed-model rule", () => {
    show({ freeReset: active, families: mixed });
    expect(screen.getByRole("status")).toHaveTextContent("Free reset: Google");
  });

  it("shows both labels when free reset does not override the rule", () => {
    const kept = { ...active, settings: { ...active.settings, overrideMixedModelFamilies: false } };
    show({ freeReset: kept, families: mixed });
    expect(screen.getAllByRole("status")).toHaveLength(2);
  });

  it("lists the available families on the mixed label", () => {
    show({ freeReset: null, families: mixed });
    expect(screen.getByRole("status").getAttribute("title")).toContain("Anthropic and Google");
  });

  it("warns about one family and says when another comes back", () => {
    show({ freeReset: null, families: single });
    const badge = screen.getByRole("status");
    expect(badge).toHaveTextContent("One model family");
    expect(badge.getAttribute("title")).toContain("waits on the Board");
    expect(badge.getAttribute("title")).toContain("Expected back");
  });

  it("shows nothing without a readable status or with the rule off", () => {
    expect(conversationModes({ freeReset: undefined, families: undefined })).toEqual({});
    expect(conversationModes({ freeReset: null, families: { ...mixed, requireMixedModelFamilies: false } })).toEqual(
      {},
    );
  });
});
