import {
  parseSendShortcutMode,
  resolveSendShortcut,
  type SendShortcut,
  submitsOnEnter,
} from "@openbot/ui/features/conversation/send-shortcut";

export function readSendShortcut(
  stored = localStorage.getItem("openbot:send-shortcut-mode"),
  platform = navigator.platform,
): SendShortcut {
  const device = /mac/i.test(platform) ? "darwin" : /win/i.test(platform) ? "win32" : "linux";
  return resolveSendShortcut(parseSendShortcutMode(stored), device);
}

const sendTitles: Record<SendShortcut, string> = {
  enter: "Send (Enter)",
  "ctrl-enter": "Send (Ctrl+Enter)",
  "meta-enter": "Send (⌘+Enter)",
};

export function sendTitle(shortcut = readSendShortcut()): string {
  return sendTitles[shortcut];
}

interface ComposerOptions {
  draftKey: string;
  send: (text: string, clientMessageId: string, attachmentDraftIds: string[]) => Promise<string[]>;
  takeAttachments?: (() => string[]) | undefined;
  form: HTMLFormElement;
  textarea: HTMLTextAreaElement;
  pending: HTMLElement;
  isShown: (messageId: string) => boolean;
  onSend: () => void;
}

export function createComposer(options: ComposerOptions) {
  const { draftKey, send, form, textarea, pending, isShown, onSend } = options;
  const sent = new Map<HTMLElement, string[]>();
  textarea.value = localStorage.getItem(draftKey) ?? "";

  async function deliver(row: HTMLElement, text: string, clientMessageId: string, files: string[]): Promise<void> {
    row.replaceChildren(text || "Attachment");
    try {
      const ids = await send(text, clientMessageId, files);
      if (localStorage.getItem(draftKey) === text) localStorage.removeItem(draftKey);
      sent.set(row, ids);
      settle();
    } catch {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Not sent. Retry";
      retry.addEventListener("click", () => void deliver(row, text, clientMessageId, files));
      row.append(" ", retry);
    }
  }

  function settle(): void {
    for (const [row, ids] of sent) {
      if (!ids.some(isShown)) continue;
      row.remove();
      sent.delete(row);
    }
  }

  function submit(): void {
    const text = textarea.value.trim();
    const files = options.takeAttachments?.() ?? [];
    if (!text && !files.length) return;
    localStorage.setItem(draftKey, text);
    textarea.value = "";
    const row = document.createElement("article");
    row.className = "pending";
    row.dataset.author = "user";
    pending.append(row);
    onSend();
    void deliver(row, text, crypto.randomUUID(), files);
  }

  const listening = new AbortController();
  const { signal } = listening;
  const save = () => localStorage.setItem(draftKey, textarea.value);
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || !submitsOnEnter(event, readSendShortcut())) return;
    event.preventDefault();
    submit();
  };
  textarea.addEventListener("input", save, { signal });
  textarea.addEventListener("keydown", keydown, { signal });
  form.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      submit();
    },
    { signal },
  );
  return {
    settle,
    dispose(): void {
      listening.abort();
      pending.replaceChildren();
      sent.clear();
    },
  };
}
