import type { BloodMissionApi } from "@openbot/contracts/blood-chat";
import type { AgentEvent, ChannelMessage, ChannelTask, ConversationMessage } from "@openbot/contracts/ipc";
import { createTranscript } from "../blood-chat/transcript";
import { streamingMessage } from "../features/conversation/live-text";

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
  send: (text: string, clientMessageId: string, attachmentDraftIds: string[]) => Promise<string[]>;
  markRead: () => void;
  /** Loads the message when it is older than what is shown. Resolves false when it cannot be found. */
  reveal: (id: string) => Promise<boolean>;
  /** Returns to the newest messages after reveal moved away from them. */
  latest: () => Promise<void>;
  /** The running tasks of a channel, which Stop cancels. Empty for other conversations. */
  runningTasks: () => readonly ChannelTask[];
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
  // True while the shown window was read around an old message and may not reach the newest one.
  let windowed = false;

  const refresh = coalesced(async () => {
    if (windowed) return true;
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
    reveal: async (id) => {
      if (transcript.messages().some((message) => message.id === id)) return true;
      const page = await api.readDirect(agentId, { type: "around", messageId: id }, PAGE_SIZE);
      windowed = true;
      transcript.applyPage(page, "replace");
      changed();
      return transcript.messages().some((message) => message.id === id);
    },
    latest: () => {
      if (!windowed) return Promise.resolve();
      windowed = false;
      return api.readDirect(agentId, { type: "latest" }, PAGE_SIZE).then((page) => {
        transcript.applyPage(page, "replace");
        changed();
      });
    },
    runningTasks: () => [],
    onEvent: (event) => {
      if (windowed) return null;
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
    send: async (text, clientMessageId, attachmentDraftIds) => {
      const receipt = await api.sendDirect(agentId, text, clientMessageId, { attachmentDraftIds });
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
  let running: ChannelTask[] = [];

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
    running = page.tasks.filter((task) => task.state === "running");
    merge(page.messages);
    return true;
  });

  function loadOlder(): Promise<void> {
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
  }

  return {
    messages: () => ordered,
    byline: (id) => {
      const row = rows.get(id);
      if (!row) return undefined;
      return { name: row.author.name, own: row.author.kind === "member", at: row.message.createdAt };
    },
    hasOlder: () => olderCursor !== null,
    refresh,
    loadOlder,
    reveal: async (id) => {
      while (!rows.has(id) && olderCursor !== null) await loadOlder();
      return rows.has(id);
    },
    latest: () => Promise.resolve(),
    runningTasks: () => running,
    onEvent: (event) => {
      if (event.type === "channels-changed" && (event.channelId === undefined || event.channelId === channelId)) {
        void refresh().catch(() => undefined);
      }
      return null;
    },
    send: async (text, clientMessageId, attachmentDraftIds) => {
      await api.sendChannel(channelId, text, clientMessageId, attachmentDraftIds);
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

/** A side thread of a direct chat. The host sends it whole, so there is nothing older to page. */
export function taskSession(
  api: BloodMissionApi,
  agentId: string,
  taskId: string,
  name: () => string,
  changed: () => void,
): Session {
  let messages: ConversationMessage[] = [];
  let revision = -1;

  const refresh = coalesced(async () => {
    const snapshot = await api.readTask(agentId, taskId);
    if (snapshot.revision < revision) return false;
    revision = snapshot.revision;
    messages = [...snapshot.messages];
    changed();
    return true;
  });

  return {
    messages: () => messages,
    byline: (id) => {
      const message = messages.find((item) => item.id === id);
      if (!message) return undefined;
      const own = message.author === "user";
      return { name: own ? "You" : name(), own, at: message.createdAt };
    },
    hasOlder: () => false,
    refresh,
    loadOlder: () => Promise.resolve(),
    reveal: (id) => Promise.resolve(messages.some((message) => message.id === id)),
    latest: () => Promise.resolve(),
    runningTasks: () => [],
    onEvent: (event) => {
      if (event.type === "agent-task-conversation") {
        if (event.taskId !== taskId || event.snapshot.revision < revision) return null;
        revision = event.snapshot.revision;
        messages = [...event.snapshot.messages];
        return "replace";
      }
      if (event.type === "agent-task-conversation-delta") {
        if (event.taskId !== taskId || event.revision <= revision) return null;
        revision = event.revision;
        const index = messages.findLastIndex((message) => message.id === event.messageId);
        const existing = messages[index];
        if (!existing) {
          messages.push(streamingMessage({ ...event, type: "conversation-delta" }));
          return "replace";
        }
        messages[index] = { ...existing, text: existing.text + event.delta, status: "streaming" };
        return { id: existing.id, delta: event.delta };
      }
      if (event.type === "turn-completed" && event.agentId === agentId) void refresh().catch(() => undefined);
      return null;
    },
    send: async (text, clientMessageId, attachmentDraftIds) => {
      const receipt = await api.sendDirect(agentId, text, clientMessageId, { taskId, attachmentDraftIds });
      await refresh();
      return [receipt.messageId, ...receipt.deliveries.map((delivery) => delivery.id)];
    },
    markRead: () => undefined,
  };
}
