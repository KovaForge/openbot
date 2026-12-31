import type { BloodMissionApi } from "@openbot/contracts/blood-chat";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { el } from "./dom";
import { icon } from "./icons";

function copyButton(label: string, text: () => string): HTMLButtonElement {
  const button = el("button", { type: "button", class: "copy" }, label);
  button.addEventListener("click", () => {
    navigator.clipboard.writeText(text()).then(
      () => {
        button.textContent = "Copied";
        setTimeout(() => {
          button.textContent = label;
        }, 1500);
      },
      () => {
        button.textContent = "Not copied";
      },
    );
  });
  return button;
}

function cells(row: HTMLTableRowElement): string[] {
  return [...row.cells].map((cell) => cell.textContent?.trim() ?? "");
}

function markdown(table: HTMLTableElement): string {
  const [head = [], ...body] = [...table.rows].map((row) => cells(row).map((text) => text.replaceAll("|", "\\|")));
  return [head, head.map(() => "---"), ...body].map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function csv(table: HTMLTableElement): string {
  return [...table.rows]
    .map((row) =>
      cells(row)
        // A leading =, +, - or @ is a formula to a spreadsheet, so it is quoted as text.
        .map((text) => `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`)
        .join(","),
    )
    .join("\n");
}

function addTableTools(table: HTMLTableElement): void {
  const headers = table.tHead?.rows[0]?.cells;
  const body = table.tBodies[0];
  if (headers && body) {
    for (const [index, header] of [...headers].entries()) {
      const sort = el("button", { type: "button", class: "sort" });
      sort.append(...header.childNodes);
      header.append(sort);
      sort.addEventListener("click", () => {
        const ascending = header.getAttribute("aria-sort") !== "ascending";
        for (const other of headers) other.removeAttribute("aria-sort");
        header.setAttribute("aria-sort", ascending ? "ascending" : "descending");
        const value = (row: HTMLTableRowElement) => row.cells[index]?.textContent?.trim() ?? "";
        const sorted = [...body.rows].sort((left, right) =>
          value(left).localeCompare(value(right), undefined, { numeric: true }),
        );
        body.append(...(ascending ? sorted : sorted.reverse()));
      });
    }
  }
  table.before(
    el(
      "div",
      { class: "blockbar" },
      copyButton("Copy Markdown", () => markdown(table)),
      copyButton("Copy CSV", () => csv(table)),
    ),
  );
}

function addCodeTools(block: HTMLPreElement): void {
  const code = block.querySelector("code");
  if (!code) return;
  block.before(
    el(
      "div",
      { class: "blockbar" },
      el("span", {}, block.dataset.lang ?? ""),
      copyButton("Copy", () => code.textContent ?? ""),
    ),
  );
}

/** Adds the controls the transcript markup does not carry. Only blocks that changed are touched. */
export function addBlockTools(article: HTMLElement): void {
  const content = article.querySelector(":scope > .message-content-blocks");
  for (const block of content?.children ?? []) {
    if (!(block instanceof HTMLElement) || block.dataset.tools) continue;
    block.dataset.tools = "true";
    for (const code of block.querySelectorAll("pre")) addCodeTools(code);
    for (const table of block.querySelectorAll("table")) addTableTools(table);
  }
}

export function addFiles(api: BloodMissionApi, article: HTMLElement, message: ConversationMessage): void {
  const files = [...(message.attachments ?? []), ...(message.voiceRecording ? [message.voiceRecording] : [])];
  if (!files.length || article.querySelector(":scope > .files")) return;
  article.append(
    el(
      "div",
      { class: "files" },
      ...files.map((file) => {
        const open = el("button", { type: "button", class: "file" }, icon("paperclip"), file.name);
        open.addEventListener("click", () => void api.openAttachment(file.id, file.name).catch(() => undefined));
        return open;
      }),
    ),
  );
}
