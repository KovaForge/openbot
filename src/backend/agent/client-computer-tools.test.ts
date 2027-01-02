import type { ClientComputerInfo } from "@openbot/contracts/team-protocol/client-computer-v1";
import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import { type ClientComputer, ClientComputerFailed, runUserComputerTool } from "./client-computer-tools";

const info = (id: string, name: string): ClientComputerInfo => ({
  id,
  name,
  platform: "linux",
  home: "/home/m",
  shell: "bash",
  access: "full",
});

describe("another member's shared computer", () => {
  test.each([
    ["command", { action: "run", command: "pwd" }, false],
    ["Computer Use call", { action: "computer_use", tool: "get_window_state", arguments: {} }, true],
  ])("a dropped %s does not name the member's unshared computers", async (_, args, hadComputerUse) => {
    const shared = info("shared", "Shared box");
    const computer: ClientComputer = {
      computers: (memberId) => (memberId === "member" ? [info("private", "Private laptop")] : []),
      accessibleComputers: () => [{ ownerMemberId: "member", ownerName: "Sam", isOwn: false, computer: shared }],
      lostComputers: (memberId) => (memberId === "member" ? [{ id: "old", name: "Old phone", lostAt: 0 }] : []),
      hadComputerUse: () => hadComputerUse,
      waitForComputerUse: () => Effect.void,
      call: () => Effect.fail(new ClientComputerFailed({ code: "not-shared", message: "" })),
    };
    const result = await Effect.runPromise(runUserComputerTool(computer, ["owner"], { id: "a", name: "Agent" }, args));
    const text = JSON.stringify(result);
    expect(result.success).toBe(false);
    expect(text).toContain("Shared box");
    expect(text).not.toMatch(/Private laptop|Old phone/u);
  });
});
