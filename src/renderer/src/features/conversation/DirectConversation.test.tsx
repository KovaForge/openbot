import type { TeamPresenceMember } from "@openbot/contracts/ipc";
import { DirectConversation } from "@openbot/ui/features/conversation/DirectConversation";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

const member: TeamPresenceMember = {
  id: "member-2",
  name: "Alex",
  username: "alex",
  email: "alex@example.com",
  avatarUrl: null,
  role: "member",
  createdAt: "2026-12-22T00:00:00.000Z",
  disabled: false,
  online: true,
  typingAgentId: null,
};

describe("DirectConversation", () => {
  it("keeps Send enabled and attempts onSend when connectionReady is false", async () => {
    const onSend = vi.fn(async (text: string, clientMessageId: string) => ({
      message: {
        id: "dm-1",
        threadId: "thread-1",
        senderMemberId: "member-1",
        recipientMemberId: "member-2",
        text,
        sequence: 1,
        clientMessageId,
        createdAt: "2026-12-22T00:00:00.000Z",
      },
    }));

    render(() => (
      <DirectConversation
        member={member}
        currentMemberId="member-1"
        snapshot={{
          threadId: "thread-1",
          otherMemberId: "member-2",
          messages: [],
          revision: 0,
          readState: { unreadCount: 0, firstUnreadMessageId: null, throughSequence: 0 },
        }}
        loading={false}
        loadError={null}
        typing={false}
        connectionReady={false}
        onSend={onSend}
        onMarkRead={vi.fn(async () => undefined)}
        onTypingChange={vi.fn()}
      />
    ));

    const sendButton = screen.getByRole("button", { name: "Send direct message" });
    expect(sendButton).toBeDisabled();

    const input = screen.getByRole("textbox");
    fireEvent.input(input, { target: { value: "still sendable" } });

    await waitFor(() => expect(sendButton).not.toBeDisabled());
    fireEvent.click(sendButton);

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toBe("still sendable");
  });
});
