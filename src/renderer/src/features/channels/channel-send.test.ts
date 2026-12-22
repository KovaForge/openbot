import type { ChannelCommand, ChannelMessage, ChannelPage } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { sendChannelMessage } from "./channel-send";

function makeChannelMessage(id: string, sequence: number, text: string, senderId: string): ChannelMessage {
  return {
    id,
    channelId: "ch-1",
    sequence,
    author: { kind: "member", id: senderId, name: "Mike" },
    taskId: null,
    superseded: false,
    message: {
      id,
      author: "user",
      status: "completed",
      text,
      createdAt: "2026-12-22T00:00:00.000Z",
    },
  };
}

function makePage(channelId: string, messages: ChannelMessage[], throughSequence: number): ChannelPage {
  return {
    channel: {
      id: channelId,
      name: "OpenBot Dev",
      title: "",
      instructions: "",
      members: [],
      leadAgentId: null,
      folders: [],
      archived: false,
      revision: 1,
      isolated: true,
      createdAt: "2026-12-22T00:00:00.000Z",
    },
    messages,
    tasks: [],
    olderCursor: null,
    throughSequence,
  };
}

describe("sendChannelMessage", () => {
  it("attempts send and nudges reconnect even when connectionReady is false", async () => {
    const sent: Array<Extract<ChannelCommand, { type: "send" }>> = [];
    let reconnectCalls = 0;

    const result = await sendChannelMessage({
      channelId: "ch-1",
      body: "hello during reconnect",
      attachmentDraftIds: [],
      replyToMessageId: null,
      clientMessageId: "op-1",
      baseline: 10,
      connectionReady: () => false,
      onReconnect: () => {
        reconnectCalls += 1;
      },
      readOnly: false,
      archivedError: "Channel archived",
      sendErrorFallback: "Send failed",
      isOwnSender: (senderId) => senderId === "mike",
      send: async (input) => {
        sent.push(input);
        return makePage("ch-1", [makeChannelMessage("msg-11", 11, "hello during reconnect", "mike")], 11);
      },
      laterSentMessage: async () => null,
      errorDetails: (_error, fallback) => ({ message: fallback, reference: null }),
    });

    expect(reconnectCalls).toBe(1);
    expect(sent).toEqual([
      {
        type: "send",
        operationId: "op-1",
        channelId: "ch-1",
        text: "hello during reconnect",
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
    ]);
    expect(result).toEqual({ messageId: "msg-11" });
  });

  it("does not nudge reconnect when connectionReady is true", async () => {
    let reconnectCalls = 0;

    const result = await sendChannelMessage({
      channelId: "ch-1",
      body: "hello online",
      attachmentDraftIds: [],
      replyToMessageId: null,
      clientMessageId: "op-2",
      baseline: 11,
      connectionReady: () => true,
      onReconnect: () => {
        reconnectCalls += 1;
      },
      readOnly: false,
      archivedError: "Channel archived",
      sendErrorFallback: "Send failed",
      isOwnSender: (senderId) => senderId === "mike",
      send: async () => makePage("ch-1", [makeChannelMessage("msg-12", 12, "hello online", "mike")], 12),
      laterSentMessage: async () => null,
      errorDetails: (_error, fallback) => ({ message: fallback, reference: null }),
    });

    expect(reconnectCalls).toBe(0);
    expect(result).toEqual({ messageId: "msg-12" });
  });

  it("returns the real transport error when offline send fails", async () => {
    let reconnectCalls = 0;

    const result = await sendChannelMessage({
      channelId: "ch-1",
      body: "hello offline",
      attachmentDraftIds: [],
      replyToMessageId: null,
      clientMessageId: "op-3",
      baseline: 12,
      connectionReady: () => false,
      onReconnect: () => {
        reconnectCalls += 1;
      },
      readOnly: false,
      archivedError: "Channel archived",
      sendErrorFallback: "Send failed",
      isOwnSender: (senderId) => senderId === "mike",
      send: async () => {
        throw new Error("transport offline");
      },
      laterSentMessage: async () => null,
      errorDetails: (error) => ({
        message: error instanceof Error ? error.message : "unknown",
        reference: "ref-1",
      }),
    });

    expect(reconnectCalls).toBe(1);
    expect(result).toEqual({ error: "transport offline", reference: "ref-1" });
  });

  it("blocks sending in archived read-only channels without calling send or reconnect", async () => {
    let sendCalls = 0;
    let reconnectCalls = 0;

    const result = await sendChannelMessage({
      channelId: "ch-1",
      body: "blocked",
      attachmentDraftIds: [],
      replyToMessageId: null,
      clientMessageId: "op-4",
      baseline: 12,
      connectionReady: () => false,
      onReconnect: () => {
        reconnectCalls += 1;
      },
      readOnly: true,
      archivedError: "Channel archived",
      sendErrorFallback: "Send failed",
      isOwnSender: (senderId) => senderId === "mike",
      send: async () => {
        sendCalls += 1;
        return makePage("ch-1", [], 12);
      },
      laterSentMessage: async () => null,
      errorDetails: (_error, fallback) => ({ message: fallback, reference: null }),
    });

    expect(sendCalls).toBe(0);
    expect(reconnectCalls).toBe(0);
    expect(result).toEqual({ error: "Channel archived" });
  });
});
