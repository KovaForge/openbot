import { describe, expect, it } from "vitest";
import { forwardedMessageText } from "./send-to-channel";

describe("forwardedMessageText", () => {
  it("puts the note above the forwarded message", () => {
    expect(forwardedMessageText("  Do like this in ShareX-Canary: \n", "Ship it.")).toBe(
      "Do like this in ShareX-Canary:\n\nShip it.",
    );
  });

  it("sends the message alone when the note is empty", () => {
    expect(forwardedMessageText("   ", "Ship it.\n")).toBe("Ship it.");
  });
});
