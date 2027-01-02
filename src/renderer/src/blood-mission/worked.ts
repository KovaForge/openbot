import type { ConversationMessage } from "@openbot/contracts/ipc";
import { el } from "./dom";

function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function stepsOf(message: ConversationMessage): string[] {
  return (message.trace?.steps ?? [])
    .filter((step) => step.kind !== "message")
    .map((step) => step.text || step.toolName || (step.kind === "tool" ? "Used a tool" : "Thought"));
}

export function newestStep(message: ConversationMessage | undefined): string {
  return message?.trace?.steps.findLast((step) => step.kind !== "message" && step.text)?.text ?? "";
}

export function addWorked(article: HTMLElement, message: ConversationMessage): void {
  let row = article.querySelector<HTMLDetailsElement>(":scope > .worked");
  const trace = message.trace;
  const steps = stepsOf(message);
  const took = trace?.endedAt ? Date.parse(trace.endedAt) - Date.parse(trace.startedAt) : Number.NaN;
  if (steps.length === 0 || Number.isNaN(took)) {
    row?.remove();
    return;
  }
  if (!row) {
    row = el("details", { class: "worked" }, el("summary"), el("ol"));
    article.append(row);
  }
  const [summary, list] = row.children;
  const label = `Worked ${duration(took)}, ${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  if (summary && summary.textContent !== label) summary.textContent = label;
  if (list && list.childElementCount !== steps.length) list.replaceChildren(...steps.map((step) => el("li", {}, step)));
}
