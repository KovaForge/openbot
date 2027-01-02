import { describe, expect, test } from "vitest";
import { readSendShortcut, sendTitle } from "./composer";

describe("Blood window send key", () => {
  test("names Enter when no send key is stored", () => {
    expect(sendTitle(readSendShortcut(null, "Linux x86_64"))).toBe("Send (Enter)");
  });

  test("follows the modified send key of the device", () => {
    expect(sendTitle(readSendShortcut("mod-enter", "Linux x86_64"))).toBe("Send (Ctrl+Enter)");
    expect(sendTitle(readSendShortcut("mod-enter", "Win32"))).toBe("Send (Ctrl+Enter)");
    expect(sendTitle(readSendShortcut("mod-enter", "MacIntel"))).toBe("Send (⌘+Enter)");
  });
});
