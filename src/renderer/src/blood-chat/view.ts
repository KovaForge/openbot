import type { Anchor, Patch, RowPatch } from "./wasm";

export function createView(
  scroller: HTMLElement,
  rows: HTMLElement,
  top: HTMLElement,
  bottom: HTMLElement,
  decorate?: (article: HTMLElement, id: string) => void,
) {
  const mounted = new Map<string, HTMLElement>();

  function update(article: HTMLElement, patch: RowPatch): void {
    article.dataset.author = patch.author;
    article.dataset.status = patch.status;
    const content = article.firstElementChild;
    if (!content) return;
    while (content.children.length > patch.keep) content.lastElementChild?.remove();
    for (const html of patch.html) {
      const block = document.createElement("div");
      block.innerHTML = html;
      content.append(block);
    }
  }

  function create(id: string): HTMLElement {
    const article = document.createElement("article");
    article.dataset.chatSearchMessage = id;
    const content = document.createElement("div");
    content.className = "message-content-blocks";
    article.append(content);
    return article;
  }

  function firstVisible(): { row: HTMLElement; offset: number } | null {
    const view = scroller.getBoundingClientRect();
    for (const row of rows.querySelectorAll<HTMLElement>(":scope > article")) {
      const box = row.getBoundingClientRect();
      if (box.bottom <= view.top) continue;
      return box.top < view.bottom ? { row, offset: box.top - view.top } : null;
    }
    return null;
  }

  return {
    anchor(): Anchor | null {
      const first = firstVisible();
      const id = first?.row.dataset.chatSearchMessage;
      return first && id ? { id, offset: first.offset } : null;
    },
    apply(
      patch: Patch,
      stick: boolean,
      resized: (row: HTMLElement) => void,
      removed: (row: HTMLElement) => void,
    ): void {
      const anchor = stick ? null : firstVisible();
      const wanted = new Set(patch.rows.map((row) => row.id));
      for (const [id, article] of mounted) {
        if (wanted.has(id)) continue;
        article.remove();
        mounted.delete(id);
        removed(article);
      }
      let next = rows.firstElementChild;
      for (const row of patch.rows) {
        let article = mounted.get(row.id);
        if (!article) {
          article = create(row.id);
          mounted.set(row.id, article);
          resized(article);
        }
        update(article, row);
        decorate?.(article, row.id);
        if (article === next) next = article.nextElementSibling;
        else rows.insertBefore(article, next);
      }
      top.style.height = `${patch.top}px`;
      bottom.style.height = `${patch.bottom}px`;
      if (stick) {
        if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1) {
          scroller.scrollTop = scroller.scrollHeight;
        }
      } else if (anchor?.row.isConnected) {
        const offset = anchor.row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        if (Math.abs(offset - anchor.offset) >= 1) scroller.scrollTop += offset - anchor.offset;
      }
    },
  };
}
