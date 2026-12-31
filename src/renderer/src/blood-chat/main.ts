import "./blood-chat.css";
import type { BloodChatApi } from "@openbot/contracts/blood-chat";
import type { AgentEvent } from "@openbot/contracts/ipc";
import { composerDraftKey } from "../features/conversation/conversation-keys";
import { createComposer } from "./composer";
import wasmUrl from "./generated/blood_chat.wasm?url";
import { createTranscript, rowSource } from "./transcript";
import { createView } from "./view";
import { createVitals } from "./vitals";
import { loadTranscriptModule } from "./wasm";

const PAGE_SIZE = 50;
const STICK_PX = 80;
const LOAD_OLDER_PX = 400;

declare global {
  interface Window {
    bloodChat: BloodChatApi;
  }
}

function element<Type extends Element>(selector: string): Type {
  const found = document.querySelector<Type>(selector);
  if (!found) throw new Error(`The chat page has no ${selector}.`);
  return found;
}

async function start(): Promise<void> {
  const api = window.bloodChat;
  const scroller = element<HTMLElement>(".conversation-scroll");
  const status = element<HTMLElement>("[data-status]");
  createVitals(element("[data-vitals]"), element("[data-vitals-toggle]"));
  const module = await loadTranscriptModule(await (await fetch(wasmUrl)).arrayBuffer());
  const transcript = createTranscript(api.agentId);
  const view = createView(
    scroller,
    element("[data-rows]"),
    element("[data-spacer=top]"),
    element("[data-spacer=bottom]"),
  );
  const composer = createComposer({
    draftKey: `openbot:blood-draft:${composerDraftKey(api)}`,
    send: async (text, clientMessageId) => {
      const receipt = await api.send(text, clientMessageId);
      return [receipt.messageId, ...receipt.deliveries.map((delivery) => delivery.id)];
    },
    form: element("form"),
    textarea: element("textarea"),
    pending: element("[data-pending]"),
    isShown: (messageId) => transcript.messages().some((message) => message.id === messageId),
    onSend: () => {
      stick = true;
      schedule();
    },
  });

  let stick = true;
  let lastTop = 0;
  let frame = 0;
  let replaceAll = false;
  let loadingOlder = false;
  let reading: Promise<void> | null = null;
  let readAgain = false;
  let lastRead = "";
  const deltas = new Map<string, string>();
  const heights = new Map<string, number>();

  const observer = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      if (!(target instanceof HTMLElement)) continue;
      const row = target;
      const id = row.dataset.chatSearchMessage;
      if (id && row.isConnected) heights.set(id, Math.round(row.offsetHeight));
    }
    schedule();
  });

  function schedule(): void {
    if (frame === 0) frame = requestAnimationFrame(render);
  }

  function render(): void {
    frame = 0;
    if (replaceAll) {
      replaceAll = false;
      deltas.clear();
      module.setMessages(transcript.messages().map(rowSource));
      composer.settle();
    }
    for (const [id, delta] of deltas) module.appendDelta(id, delta);
    deltas.clear();
    if (heights.size > 0) {
      const loaded = new Set(transcript.messages().map((message) => message.id));
      module.setHeights([...heights].filter(([id]) => loaded.has(id)).map(([id, height]) => ({ id, height })));
      heights.clear();
    }
    module.setView({ anchor: view.anchor(), scrollTop: scroller.scrollTop, height: scroller.clientHeight, stick });
    view.apply(
      module.poll(),
      stick,
      (row) => observer.observe(row),
      (row) => observer.unobserve(row),
    );
    markRead();
  }

  function replace(): void {
    replaceAll = true;
    schedule();
  }

  function markRead(): void {
    const last = transcript.messages().at(-1);
    if (!last || !stick || !document.hasFocus() || last.status === "streaming" || last.id === lastRead) return;
    lastRead = last.id;
    api.markRead(last.id).catch(() => {
      lastRead = "";
    });
  }

  function readLatest(): Promise<void> {
    if (reading) {
      readAgain = true;
      return reading;
    }
    reading = (async () => {
      do {
        readAgain = false;
        const page = await api.readPage({ type: "latest" }, PAGE_SIZE);
        if (transcript.applyPage(page, transcript.messages().length ? "latest" : "replace")) replace();
        else readAgain = true;
      } while (readAgain);
    })().finally(() => {
      reading = null;
    });
    return reading;
  }

  async function loadOlder(): Promise<void> {
    const { hasOlder, olderCursor } = transcript.pageInfo();
    if (loadingOlder || !hasOlder || !olderCursor) return;
    loadingOlder = true;
    try {
      transcript.applyPage(await api.readPage({ type: "before", cursor: olderCursor }, PAGE_SIZE), "older");
      replace();
    } finally {
      loadingOlder = false;
    }
  }

  function onEvent(event: AgentEvent): void {
    if (event.type === "conversation-delta") {
      const change = transcript.applyDelta(event);
      if (!change) return;
      if (change.added) replace();
      else {
        deltas.set(change.message.id, (deltas.get(change.message.id) ?? "") + event.delta);
        schedule();
      }
    } else if (event.type === "conversation") {
      if (transcript.applySnapshot(event)) replace();
    } else if (event.type === "conversation-page") {
      if (transcript.applyPage(event.page, "latest")) replace();
    } else if (event.type === "conversation-invalidated") {
      void readLatest();
    } else if (event.type === "turn-completed") {
      status.textContent = "Reply finished";
      void readLatest();
    } else if (event.type === "turn-started") {
      status.textContent = "";
    } else if (event.type === "approval" || event.type === "prompt" || event.type === "browser-takeover-requested") {
      status.textContent = "Open the main window for this.";
      status.classList.remove("visually-hidden");
    }
  }

  scroller.addEventListener("scroll", () => {
    const fromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const movedUp = scroller.scrollTop < lastTop;
    lastTop = scroller.scrollTop;
    stick = fromBottom <= 1 || (!movedUp && fromBottom <= STICK_PX);
    if (scroller.scrollTop < LOAD_OLDER_PX) void loadOlder();
    schedule();
  });
  scroller.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
  });
  window.addEventListener("focus", markRead);
  window.addEventListener("resize", schedule);
  api.onEvent(onEvent);
  await readLatest();
}

start().catch(() => {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = "This prototype chat could not start. Restart OpenBot without --blood-chat.";
  document.body.prepend(message);
});
