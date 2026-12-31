import { describe, expect, it } from "vitest";
import { readBloodChatSwitch } from "./blood-chat";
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
