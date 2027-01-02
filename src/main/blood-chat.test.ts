import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addDefaultBloodMissionSwitch, readBloodChatSwitch } from "./blood-chat";
import {
  buildBloodChatPolicy,
  buildContentSecurityPolicy,
  selectContentSecurityPolicy,
} from "./content-security-policy";

const stock = buildContentSecurityPolicy(true);
const page = "openbot-app://app/blood-chat.html?window=chat&server=local&agent=a";

describe("Blood chat launch switch", () => {
  it("is off without the switch", () => {
    expect(readBloodChatSwitch(["openbot", "--blood-chatter"])).toBeNull();
  });

  it("reads an optional agent id and drops an invalid one", () => {
    expect(readBloodChatSwitch(["--blood-chat"])).toEqual({ agentId: null });
    expect(readBloodChatSwitch(["--blood-chat=agent-1"])).toEqual({ agentId: "agent-1" });
    expect(readBloodChatSwitch(["--blood-chat=../x"])).toEqual({ agentId: null });
  });
});

describe("Blood chat content security policy", () => {
  it("gives only the exact page Wasm compilation, only with the switch on", () => {
    expect(selectContentSecurityPolicy(page, stock, true)).toBe(buildBloodChatPolicy());
    expect(selectContentSecurityPolicy(page, stock, false)).toBe(stock);
    for (const near of [
      "openbot-app://app/index.html?window=chat",
      "openbot-app://app/index.html?page=/blood-chat.html",
      "openbot-app://app/x/blood-chat.html",
      "openbot-app://app/blood-chat.htm",
      "openbot-app://app/blood-chat.html/x",
    ]) {
      expect(selectContentSecurityPolicy(near, stock, true)).toBe(stock);
    }
  });

  it("never allows eval, and the stock policy stays without Wasm", () => {
    expect(buildBloodChatPolicy()).not.toContain("'unsafe-eval'");
    expect(buildBloodChatPolicy()).not.toContain("'unsafe-inline'");
    expect(stock).not.toContain("wasm");
  });
});

describe("Blood mission default", () => {
  it("adds the switch only with the marker file and no other Blood switch", () => {
    const userData = mkdtempSync(join(tmpdir(), "openbot-blood-"));
    try {
      const add = (argv: string[]) => {
        addDefaultBloodMissionSwitch(argv, userData);
        return argv;
      };
      expect(add(["openbot"])).toEqual(["openbot"]);
      writeFileSync(join(userData, "blood-mission-default"), "");
      expect(add(["openbot", "openbot://join/x"])).toEqual(["openbot", "openbot://join/x", "--blood-mission"]);
      expect(add(["openbot", "--blood-mission=a"])).toEqual(["openbot", "--blood-mission=a"]);
      expect(add(["openbot", "--blood-chat"])).toEqual(["openbot", "--blood-chat"]);
      expect(add(["openbot", "--no-blood-mission"])).toEqual(["openbot", "--no-blood-mission"]);
    } finally {
      rmSync(userData, { recursive: true, force: true });
    }
  });
});
