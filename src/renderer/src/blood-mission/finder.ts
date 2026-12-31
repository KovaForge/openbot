import { el, required } from "./dom";

export interface Hit {
  title: string;
  detail: string;
  choose: () => void;
}

type Scope = "here" | "everywhere";

const SEARCH_DELAY_MS = 150;

/** One search box for this conversation (Ctrl+F) and for the whole workspace (Ctrl+K). */
export function createFinder(search: (scope: Scope, query: string) => Promise<Hit[]>): void {
  const dialog = required<HTMLDialogElement>("dialog");
  const input = required<HTMLInputElement>("dialog input");
  const list = required<HTMLElement>("[data-hits]");
  let scope: Scope = "everywhere";
  let timer = 0;
  let asked = 0;

  function choose(hit: Hit): void {
    dialog.close();
    hit.choose();
  }

  function run(): void {
    const ticket = ++asked;
    search(scope, input.value.trim()).then(
      (hits) => {
        if (ticket !== asked) return;
        list.replaceChildren(
          ...hits.map((hit) => {
            const button = el("button", { type: "button" }, el("strong", {}, hit.title), el("span", {}, hit.detail));
            button.addEventListener("click", () => choose(hit));
            return button;
          }),
        );
        if (!hits.length) list.replaceChildren(el("p", {}, input.value.trim() ? "Nothing found" : "Type to search"));
      },
      () => {
        if (ticket === asked) list.replaceChildren(el("p", {}, "Search is not available"));
      },
    );
  }

  function openFinder(next: Scope): void {
    scope = next;
    input.setAttribute("aria-label", next === "here" ? "Search this conversation" : "Search the workspace");
    input.placeholder = next === "here" ? "Search this conversation" : "Go to an agent, channel or message";
    input.value = "";
    if (!dialog.open) dialog.showModal();
    input.focus();
    run();
  }

  input.addEventListener("input", () => {
    clearTimeout(timer);
    // The hits belong to the earlier words, so Enter must not open one of them.
    asked += 1;
    list.replaceChildren();
    timer = window.setTimeout(run, SEARCH_DELAY_MS);
  });
  dialog.addEventListener("keydown", (event) => {
    const buttons = [...list.querySelectorAll("button")];
    const at = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === "Enter" && document.activeElement === input) {
      event.preventDefault();
      buttons[0]?.click();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = buttons[at + (event.key === "ArrowDown" ? 1 : -1)];
    (next ?? input).focus();
  });
  document.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.shiftKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key !== "k" && key !== "f") return;
    event.preventDefault();
    openFinder(key === "f" ? "here" : "everywhere");
  });
  required("[data-search]").addEventListener("click", () => openFinder("everywhere"));
}
