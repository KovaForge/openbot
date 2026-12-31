import type { BloodMissionApi } from "@openbot/contracts/blood-chat";
import type { AgentEvent, ChannelMessage, ConversationMessage } from "@openbot/contracts/ipc";
import { createTranscript } from "../blood-chat/transcript";

const PAGE_SIZE = 50;

/** What one event changed: every row, or one streaming message that only grew. */
export type Change = "replace" | { id: string; delta: string } | null;

export interface Byline {
  name: string;
  own: boolean;
  at: string;
}

export interface Session {
  messages: () => readonly ConversationMessage[];
  byline: (id: string) => Byline | undefined;
  hasOlder: () => boolean;
  /** Reads the newest page and resolves once it is merged. */
  refresh: () => Promise<void>;
  loadOlder: () => Promise<void>;
  onEvent: (event: AgentEvent) => Change;
  send: (text: string, clientMessageId: string) => Promise<string[]>;
  markRead: () => void;
}

/** Runs one read at a time and reads once more when something changed meanwhile. */
function coalesced(read: () => Promise<boolean>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        if (!(await read())) again = true;
      } while (again);
    })().finally(() => {
      running = null;
    });
    return running;
  };
}

export function directSession(api: BloodMissionApi, agentId: string, name: () => string, changed: () => void): Session {
  const transcript = createTranscript(agentId);
  let older: Promise<void> | null = null;
  let lastRead = "";

  const refresh = coalesced(async () => {
    const page = await api.readDirect(agentId, { type: "latest" }, PAGE_SIZE);
    const applied = transcript.applyPage(page, transcript.messages().length ? "latest" : "replace");
    if (applied) changed();
    return applied;
  });

  return {
    messages: () => transcript.messages(),
    byline: (id) => {
      const message = transcript.messages().find((item) => item.id === id);
      if (!message) return undefined;
      const own = message.author === "user";
      return { name: own ? "You" : name(), own, at: message.createdAt };
    },
    hasOlder: () => transcript.pageInfo().hasOlder,
    refresh,
    loadOlder: () => {
      const { hasOlder, olderCursor } = transcript.pageInfo();
      if (older || !hasOlder || !olderCursor) return older ?? Promise.resolve();
      older = api
        .readDirect(agentId, { type: "before", cursor: olderCursor }, PAGE_SIZE)
        .then((page) => {
          transcript.applyPage(page, "older");
          changed();
        })
        .finally(() => {
          older = null;
        });
      return older;
    },
    onEvent: (event) => {
      if (event.type === "conversation-delta") {
        if (event.agentId !== agentId) return null;
        const change = transcript.applyDelta(event);
        if (!change) return null;
        return change.added ? "replace" : { id: change.message.id, delta: event.delta };
      }
      if (event.type === "conversation") {
        return event.snapshot.agentId === agentId && transcript.applySnapshot(event) ? "replace" : null;
      }
      if (event.type === "conversation-page") {
        return event.page.agentId === agentId && transcript.applyPage(event.page, "latest") ? "replace" : null;
      }
      if ((event.type === "conversation-invalidated" || event.type === "turn-completed") && event.agentId === agentId) {
        void refresh().catch(() => undefined);
      }
      return null;
    },
    send: async (text, clientMessageId) => {
      const receipt = await api.sendDirect(agentId, text, clientMessageId);
      return [receipt.messageId, ...receipt.deliveries.map((delivery) => delivery.id)];
    },
    markRead: () => {
      const last = transcript.messages().at(-1);
      if (!last || last.status === "streaming" || last.id === lastRead) return;
      lastRead = last.id;
      api.markDirectRead(agentId, last.id).catch(() => {
        lastRead = "";
      });
    },
  };
}

export function channelSession(api: BloodMissionApi, channelId: string, changed: () => void): Session {
  const rows = new Map<string, ChannelMessage>();
  let ordered: ConversationMessage[] = [];
  let olderCursor: number | null = null;
  let through = 0;
  let loaded = false;
  let older: Promise<void> | null = null;
  let lastRead = 0;

  function merge(messages: readonly ChannelMessage[]): void {
    for (const row of messages) {
      if (row.superseded) rows.delete(row.id);
      else rows.set(row.id, row);
    }
    // The row id is the channel's, so a message keeps one identity across pages.
    ordered = [...rows.values()]
      .sort((left, right) => left.sequence - right.sequence)
      .map((row) => ({ ...row.message, id: row.id }));
    changed();
  }

  const refresh = coalesced(async () => {
    const page = await api.readChannel(channelId);
    // A later, older-than-known answer must not move the conversation backwards.
    if (page.throughSequence < through) return true;
    through = page.throughSequence;
    if (!loaded) olderCursor = page.olderCursor;
    loaded = true;
    merge(page.messages);
    return true;
  });

  return {
    messages: () => ordered,
    byline: (id) => {
      const row = rows.get(id);
      if (!row) return undefined;
      return { name: row.author.name, own: row.author.kind === "member", at: row.message.createdAt };
    },
    hasOlder: () => olderCursor !== null,
    refresh,
    loadOlder: () => {
      if (older || olderCursor === null) return older ?? Promise.resolve();
      older = api
        .readChannel(channelId, olderCursor)
        .then((page) => {
          olderCursor = page.olderCursor;
          merge(page.messages);
        })
        .finally(() => {
          older = null;
        });
      return older;
    },
    onEvent: (event) => {
      if (event.type === "channels-changed" && (event.channelId === undefined || event.channelId === channelId)) {
        void refresh().catch(() => undefined);
      }
      return null;
    },
    send: async (text, clientMessageId) => {
      await api.sendChannel(channelId, text, clientMessageId);
      await refresh();
      // The host gives the message its own id, so the pending copy goes once the send is accepted.
      return rows.size ? [[...rows.keys()].at(-1) ?? ""] : [];
    },
    markRead: () => {
      if (through <= lastRead) return;
      lastRead = through;
      api.markChannelRead(channelId, through, crypto.randomUUID()).catch(() => {
        lastRead = 0;
      });
    },
  };
}
