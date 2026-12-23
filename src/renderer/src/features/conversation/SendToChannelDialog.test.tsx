import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { SendToChannelDialog } from "./SendToChannelDialog";
import type { SendToChannelRequest } from "./send-to-channel";

const request: SendToChannelRequest = { channelId: "canary", channelName: "ShareX-Canary", text: "Ship it." };

describe("SendToChannelDialog", () => {
  it("sends the note above the message and reuses the operation id on a retry", async () => {
    const onClose = vi.fn();
    const onSend = vi
      .fn<(channelId: string, text: string, operationId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    render(() => <SendToChannelDialog request={request} onSend={onSend} onClose={onClose} />);

    fireEvent.input(await screen.findByRole("textbox"), { target: { value: "Do like this:" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    expect(onClose).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

    const [first, second] = onSend.mock.calls;
    expect(first?.slice(0, 2)).toEqual(["canary", "Do like this:\n\nShip it."]);
    expect(second?.[2]).toBe(first?.[2]);
  });
});
