import type { BloodChatApi } from "@openbot/contracts/blood-chat";
import { composerDraftKey } from "../features/conversation/conversation-keys";

interface ComposerOptions {
  api: BloodChatApi;
  form: HTMLFormElement;
  textarea: HTMLTextAreaElement;
  pending: HTMLElement;
  isShown: (messageId: string) => boolean;
  onSend: () => void;
}

export function createComposer({ api, form, textarea, pending, isShown, onSend }: ComposerOptions) {
  const draftKey = `openbot:blood-draft:${composerDraftKey(api)}`;
  const sent = new Map<HTMLElement, string[]>();
  textarea.value = localStorage.getItem(draftKey) ?? "";

  async function deliver(row: HTMLElement, text: string, clientMessageId: string): Promise<void> {
    row.replaceChildren(text);
    try {
      const receipt = await api.send(text, clientMessageId);
      if (localStorage.getItem(draftKey) === text) localStorage.removeItem(draftKey);
      sent.set(row, [receipt.messageId, ...receipt.deliveries.map((delivery) => delivery.id)]);
      settle();
    } catch {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Not sent. Retry";
      retry.addEventListener("click", () => void deliver(row, text, clientMessageId));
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
    if (!text) return;
    localStorage.setItem(draftKey, text);
    textarea.value = "";
    const row = document.createElement("article");
    row.className = "pending";
    row.dataset.author = "user";
    pending.append(row);
    onSend();
    void deliver(row, text, crypto.randomUUID());
  }

  textarea.addEventListener("input", () => localStorage.setItem(draftKey, textarea.value));
  textarea.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });
  return { settle };
}
