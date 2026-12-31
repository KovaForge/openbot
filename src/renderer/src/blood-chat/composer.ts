interface ComposerOptions {
  draftKey: string;
  /** Resolves with the ids under which the sent message can appear in the transcript. */
  send: (text: string, clientMessageId: string) => Promise<string[]>;
  form: HTMLFormElement;
  textarea: HTMLTextAreaElement;
  pending: HTMLElement;
  isShown: (messageId: string) => boolean;
  onSend: () => void;
}

export function createComposer({ draftKey, send, form, textarea, pending, isShown, onSend }: ComposerOptions) {
  const sent = new Map<HTMLElement, string[]>();
  textarea.value = localStorage.getItem(draftKey) ?? "";

  async function deliver(row: HTMLElement, text: string, clientMessageId: string): Promise<void> {
    row.replaceChildren(text);
    try {
      const ids = await send(text, clientMessageId);
      if (localStorage.getItem(draftKey) === text) localStorage.removeItem(draftKey);
      sent.set(row, ids);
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

  const listening = new AbortController();
  const { signal } = listening;
  const save = () => localStorage.setItem(draftKey, textarea.value);
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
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
