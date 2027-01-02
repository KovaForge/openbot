import { describe, expect, it } from "vitest";
import { missionPageEvent } from "./blood-chat-events";

describe("missionPageEvent", () => {
  it("lets the running step reach the mission page", () => {
    const event = { type: "turn-progress" as const, agentId: "a", threadId: "t", turnId: "u", detail: "Reading" };
    expect(missionPageEvent(event)).toBe(true);
  });
});
