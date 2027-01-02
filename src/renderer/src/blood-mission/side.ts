import type { BloodDecision, BloodMissionApi, BloodOutcome, BloodOutcomes } from "@openbot/contracts/blood-chat";
import type { AgentPromptQuestion } from "@openbot/contracts/ipc";
import { el, required } from "./dom";
import { icon } from "./icons";

const TABS = [
  ["open", "Open"],
  ["blocked", "Blocked"],
  ["delivered", "Delivered"],
] as const;
const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export interface SideNames {
  agent: (id: string) => string;
  channel: (id: string) => string;
}

function when(value: string): string {
  const at = Date.parse(value);
  return Number.isNaN(at) ? "" : DAY.format(at);
}

const SVG = "http://www.w3.org/2000/svg";
const DROP = "M10 1.4C13 6 18.2 10.8 18.2 16.2a8.2 8.2 0 0 1-16.4 0C1.8 10.8 7 6 10 1.4z";

// A blood drop filled to the share of passed checks.
function vial(filled: number): SVGSVGElement {
  const shape = (name: string, attributes: Record<string, string>) => {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const level = shape("path", { class: "level", d: "M-4 2c3-2 6-2 9 0s6 2 9 0 6-2 9 0v26H-4z" });
  level.style.transform = `translateY(${filled === 1 ? -3 : (1 - filled) * 22 + 1}px)`;
  const clip = shape("g", { "clip-path": "url(#bm-drop)" });
  clip.append(level);
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "vial");
  svg.setAttribute("viewBox", "0 0 20 25");
  svg.setAttribute("aria-hidden", "true");
  svg.append(clip, shape("path", { class: "out", d: DROP }));
  return svg;
}

export function passed(outcome: BloodOutcome): number {
  return outcome.checks.filter((check) => check.passed).length;
}

export function createSide(api: BloodMissionApi, names: SideNames, open: (decision: BloodDecision) => void) {
  const needs = required<HTMLElement>("[data-needs]");
  const outs = required<HTMLElement>("[data-outcomes]");
  let decisions: BloodDecision[] = [];
  let outcomes: BloodOutcomes = { available: false, items: [], deliveredTotal: 0 };
  let loaded = false;
  let tab: BloodOutcome["state"] = "open";
  let expanded = "";
  const cards = new Map<string, HTMLElement>();

  function source(decision: BloodDecision): string {
    const agent = decision.agentId ? names.agent(decision.agentId) : "OpenBot";
    if (decision.kind === "inbox" && decision.sourceLabel) return decision.sourceLabel;
    return decision.channelId ? `${agent} in ${names.channel(decision.channelId)}` : agent;
  }

  function answer(card: HTMLElement, send: () => Promise<void>): void {
    const controls = [...card.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")];
    const status = card.querySelector<HTMLElement>(".sending");
    for (const control of controls) control.disabled = true;
    if (status) status.textContent = "Sending";
    send().then(
      () => {
        if (status) status.textContent = "Sent. Waiting for the agent to continue.";
      },
      () => {
        for (const control of controls) control.disabled = false;
        if (status) status.textContent = "Not sent. Try again.";
      },
    );
  }

  function choice(card: HTMLElement, label: string, send: () => Promise<void>, main = false): HTMLButtonElement {
    const button = el("button", { type: "button", class: main ? "btn go" : "btn" }, label);
    button.addEventListener("click", () => answer(card, send));
    return button;
  }

  function questionFields(question: AgentPromptQuestion, picked: Map<string, string[]>, changed: () => void) {
    const type = question.multiSelect ? "checkbox" : "radio";
    const typed = el("input", { type: "text", "aria-label": question.question, placeholder: "Your own answer" });
    const boxes = (question.options ?? []).map((option) => {
      const input = el("input", { type, name: question.id, value: option.label });
      return el("label", { class: "option" }, input, el("span", {}, option.label, el("small", {}, option.description)));
    });
    const read = () => {
      const chosen = boxes.flatMap((box) => {
        const input = box.querySelector("input");
        return input?.checked ? [input.value] : [];
      });
      const own = typed.value.trim();
      picked.set(question.id, own ? (question.multiSelect ? [...chosen, own] : [own]) : chosen);
      changed();
    };
    for (const box of boxes) box.addEventListener("change", read);
    typed.addEventListener("input", read);
    return el("fieldset", {}, el("legend", {}, question.question), ...boxes, typed);
  }

  function body(card: HTMLElement, decision: BloodDecision): (Node | false)[] {
    const stock = el("p", {}, "Answer this one in the OpenBot window, which shows the whole request.");
    if (decision.kind === "takeover") return [el("h3", { tabindex: "-1" }, "An agent needs you in its browser"), stock];
    if (decision.kind === "inbox") {
      const done = decision.choice === "decision";
      return [
        el("h3", { tabindex: "-1" }, decision.title),
        el("p", {}, decision.summary),
        decision.recommendation !== null && el("p", {}, `Recommended: ${decision.recommendation}`),
        el(
          "div",
          { class: "actions" },
          choice(
            card,
            done ? "Mark done" : "Approve",
            () => api.resolveInbox(decision.id, done ? "done" : "approved"),
            true,
          ),
          choice(card, "Decline", () => api.resolveInbox(decision.id, "declined")),
        ),
      ];
    }
    if (decision.kind === "approval") {
      const title =
        decision.what === "command"
          ? "Run this command?"
          : decision.what === "file-change"
            ? "Change files?"
            : "Give more access?";
      return [
        el("h3", { tabindex: "-1" }, title),
        decision.command !== null && el("code", { class: "cmd" }, decision.command),
        decision.folder !== null && el("p", {}, `Folder: ${decision.folder}`),
        decision.reason !== null && el("p", {}, decision.reason),
        decision.answerable
          ? el(
              "div",
              { class: "actions" },
              choice(card, "Approve", () => api.respondApproval(decision.requestId, "accept"), true),
              choice(card, "Decline", () => api.respondApproval(decision.requestId, "decline")),
            )
          : stock,
      ];
    }
    const first = decision.questions[0];
    const title = el("h3", { tabindex: "-1" }, first?.header || "A question for you");
    if (!decision.answerable) return [title, stock];
    const picked = new Map<string, string[]>();
    const send = el("button", { type: "button", class: "btn go" }, "Send answer");
    const ready = () => {
      send.disabled = !decision.questions.every((question) => (picked.get(question.id)?.length ?? 0) > 0);
    };
    send.addEventListener("click", () =>
      answer(card, () => api.respondPrompt(decision.requestId, Object.fromEntries(picked))),
    );
    ready();
    return [
      title,
      ...decision.questions.map((question) => questionFields(question, picked, ready)),
      el("div", { class: "actions" }, send),
    ];
  }

  function card(decision: BloodDecision): HTMLElement {
    const known = cards.get(decision.key);
    const from = source(decision);
    if (known) {
      const link = known.querySelector(".src button");
      if (link && link.textContent !== from) link.textContent = from;
      return known;
    }
    const element = el("article", { class: "dec", "data-decision": decision.key });
    const link = el("button", { type: "button" }, from);
    link.addEventListener("click", () => open(decision));
    element.append(
      el("p", { class: "src" }, icon("bell"), link),
      ...body(element, decision).filter((node): node is Node => node !== false),
      el("p", { class: "sending", role: "status" }),
    );
    cards.set(decision.key, element);
    return element;
  }

  function renderNeeds(): void {
    const keys = new Set(decisions.map((decision) => decision.key));
    for (const [key, element] of cards) {
      if (keys.has(key)) continue;
      element.remove();
      cards.delete(key);
    }
    const list = needs.querySelector<HTMLElement>("[data-list]");
    if (!list) return;
    for (const decision of decisions) {
      const element = card(decision);
      if (element.parentElement !== list) list.append(element);
    }
    const count = needs.querySelector("[data-need-count]");
    if (count) count.textContent = String(decisions.length);
    const calm = needs.querySelector<HTMLElement>(".calm");
    if (calm) calm.hidden = decisions.length > 0;
  }

  function outcomeRow(outcome: BloodOutcome): HTMLElement {
    const done = passed(outcome);
    const total = outcome.checks.length;
    const filled = outcome.state === "delivered" ? 1 : total ? done / total : 0;
    const status =
      outcome.state === "delivered"
        ? `${outcome.owner}, delivered ${when(outcome.deliveredAt ?? outcome.updatedAt)}`
        : `${outcome.owner}, ${done} of ${total} checks, updated ${when(outcome.updatedAt)}`;
    const button = el(
      "button",
      { type: "button", "data-outcome": outcome.id, "aria-expanded": String(expanded === outcome.id) },
      vial(filled),
      el(
        "span",
        {},
        el("strong", {}, outcome.title),
        el("small", {}, status),
        outcome.blocker !== null && el("small", { class: "why" }, outcome.blocker),
      ),
    );
    button.addEventListener("click", () => {
      expanded = expanded === outcome.id ? "" : outcome.id;
      renderOutcomes();
    });
    const details =
      expanded === outcome.id &&
      el(
        "div",
        { class: "more" },
        el("b", {}, "Done when"),
        total
          ? el(
              "ul",
              {},
              ...outcome.checks.map((check) =>
                el(
                  "li",
                  {},
                  icon(check.passed ? "circle-check" : "circle"),
                  `${check.passed ? "Passed: " : "Not yet: "}${check.label}`,
                ),
              ),
            )
          : el("p", {}, "No checks recorded."),
        outcome.evidence.length > 0 && el("b", {}, "Evidence"),
        ...outcome.evidence.map((entry) => el("p", {}, `${entry.actor}, ${when(entry.at)}: ${entry.summary}`)),
      );
    return el("article", { class: "oc", "data-state": outcome.state }, button, details);
  }

  function renderOutcomes(): void {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.outcome : undefined;
    const tabs = TABS.map(([state, word]) => {
      const total =
        state === "delivered" ? outcomes.deliveredTotal : outcomes.items.filter((item) => item.state === state).length;
      const button = el("button", { type: "button", "aria-pressed": String(tab === state) }, `${word} ${total}`);
      button.addEventListener("click", () => {
        tab = state;
        renderOutcomes();
      });
      return button;
    });
    const shown = outcomes.items.filter((item) => item.state === tab);
    const empty = !loaded
      ? "Reading the ledger"
      : outcomes.available
        ? "Nothing here."
        : "The outcomes ledger is not available.";
    const scroll = outs.scrollTop;
    outs.replaceChildren(
      el("h2", {}, "Outcomes"),
      el("nav", { class: "seg", "aria-label": "Outcomes to show" }, ...tabs),
      ...(shown.length ? shown.map(outcomeRow) : [el("p", { class: "calm" }, empty)]),
    );
    outs.scrollTop = scroll;
    if (focused)
      outs.querySelector<HTMLElement>(`[data-outcome="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  needs.replaceChildren(
    el("h2", {}, "Needs you ", el("span", { "data-need-count": "" }, "0")),
    el("div", { "data-list": "" }),
    el("p", { class: "calm" }, "Nothing is waiting for you. New decisions show up here."),
  );
  renderOutcomes();

  return {
    setDecisions(next: BloodDecision[]): void {
      decisions = next;
      renderNeeds();
    },
    refreshNames: renderNeeds,
    setOutcomes(next: BloodOutcomes): void {
      const changed = !loaded || JSON.stringify(next) !== JSON.stringify(outcomes);
      loaded = true;
      outcomes = next;
      if (changed) renderOutcomes();
    },
    focusDecision(key: string): void {
      const element = cards.get(key);
      element?.scrollIntoView({ block: "nearest" });
      element?.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
    },
    showOutcome(id: string): void {
      const outcome = outcomes.items.find((item) => item.id === id);
      if (!outcome) return;
      tab = outcome.state;
      expanded = id;
      renderOutcomes();
      const row = outs.querySelector<HTMLElement>(`[data-outcome="${CSS.escape(id)}"]`);
      row?.scrollIntoView({ block: "nearest" });
      row?.focus({ preventScroll: true });
    },
  };
}
