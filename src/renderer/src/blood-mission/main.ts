import "@openbot/brand/blood-mission.css";
import "./mission.css";
import type { BloodDecision, BloodMissionApi, BloodMissionState, BloodOutcomes } from "@openbot/contracts/blood-chat";
import type { AgentEvent } from "@openbot/contracts/ipc";
import { createComposer } from "../blood-chat/composer";
import wasmUrl from "../blood-chat/generated/blood_chat.wasm?url";
import { rowSource } from "../blood-chat/transcript";
import { createView } from "../blood-chat/view";
import { loadTranscriptModule } from "../blood-chat/wasm";
import { el, required } from "./dom";
import { icon } from "./icons";
import { createMap } from "./map";
import { elapsed, mapSections, STATUS_WORD, type Target } from "./model";
import { type Change, channelSession, directSession, type Session } from "./sessions";
import { createSide } from "./side";

const OUTCOMES_EVERY_MS = 30_000;
const STICK_PX = 80;
const LOAD_OLDER_PX = 400;
const BLOOD_KEY = "openbot:blood-mission:blood";
const MOTION_KEY = "openbot:blood-mission:motion";
const TARGET_KEY = "openbot:blood-mission:target";
const PROVIDER_NAMES: Record<string, string> = { claude: "Claude", codex: "OpenAI", antigravity: "Gemini" };
const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

declare global {
  interface Window {
    bloodMission: BloodMissionApi;
  }
}

interface Open {
  target: Target;
  session: Session;
  composer: ReturnType<typeof createComposer>;
}

function targetKey(target: Target): string {
  return target.kind === "agent" ? `agent:${target.agentId}` : `channel:${target.channelId}`;
}

function savedTarget(agentId: string): Target | null {
  if (agentId) return { kind: "agent", agentId };
  const [kind, id] = (localStorage.getItem(TARGET_KEY) ?? "").split(":");
  if (kind === "agent" && id) return { kind: "agent", agentId: id };
  if (kind === "channel" && id) return { kind: "channel", channelId: id, agentId: null };
  return null;
}

async function start(): Promise<void> {
  const api = window.bloodMission;
  const scroller = required<HTMLElement>(".conversation-scroll");
  const head = required<HTMLElement>("[data-head]");
  const connection = required<HTMLElement>("[data-connection]");
  const notice = required<HTMLElement>("[data-notice]");
  const latest = required<HTMLButtonElement>("[data-latest]");
  const textarea = required<HTMLTextAreaElement>("textarea");
  const module = await loadTranscriptModule(await (await fetch(wasmUrl)).arrayBuffer());

  let state: BloodMissionState | null = null;
  let connected = true;
  let open: Open | null = null;
  let stick = true;
  let lastTop = 0;
  let frame = 0;
  let replaceAll = false;
  const deltas = new Map<string, string>();
  const heights = new Map<string, number>();

  const view = createView(
    scroller,
    required("[data-rows]"),
    required("[data-spacer=top]"),
    required("[data-spacer=bottom]"),
    decorate,
  );
  let decisions: BloodDecision[] = [];
  let outcomes: BloodOutcomes | null = null;
  const side = createSide(api, { agent: agentName, channel: channelName }, (decision) => {
    if (decision.channelId) show({ kind: "channel", channelId: decision.channelId, agentId: decision.agentId || null });
    else if (decision.agentId) show({ kind: "agent", agentId: decision.agentId });
  });
  const map = createMap({
    open: (target) => show(target),
    decide: (channelId, agentId) => {
      const decision = decisions.find((item) => item.agentId === agentId && item.channelId === channelId);
      if (!decision) {
        show(channelId ? { kind: "channel", channelId, agentId } : { kind: "agent", agentId });
        return;
      }
      openSide("need");
      side.focusDecision(decision.key);
    },
    outcome: (id) => {
      openSide("out");
      side.showOutcome(id);
    },
  });
  const observer = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      if (!(target instanceof HTMLElement)) continue;
      const id = target.dataset.chatSearchMessage;
      if (id && target.isConnected) heights.set(id, Math.round(target.offsetHeight));
    }
    schedule();
  });

  function decorate(article: HTMLElement, id: string): void {
    const byline = open?.session.byline(id);
    if (!byline) return;
    article.dataset.own = String(byline.own);
    let header = article.querySelector<HTMLElement>(":scope > .by");
    if (!header) {
      header = el("header", { class: "by" }, el("strong"), el("time"));
      // The patcher reads the first child as the content, so the byline goes last and style lifts it.
      article.append(header);
    }
    const [name, time] = header.children;
    if (name && name.textContent !== byline.name) name.textContent = byline.name;
    const at = Date.parse(byline.at);
    if (time) time.textContent = Number.isNaN(at) ? "" : TIME.format(at);
  }

  function schedule(): void {
    if (frame === 0) frame = requestAnimationFrame(render);
  }

  function render(): void {
    frame = 0;
    if (!open) return;
    const messages = open.session.messages();
    if (replaceAll) {
      replaceAll = false;
      deltas.clear();
      module.setMessages(messages.map(rowSource));
      open.composer.settle();
    }
    for (const [id, delta] of deltas) module.appendDelta(id, delta);
    deltas.clear();
    if (heights.size > 0) {
      const loaded = new Set(messages.map((message) => message.id));
      module.setHeights([...heights].filter(([id]) => loaded.has(id)).map(([id, height]) => ({ id, height })));
      heights.clear();
    }
    // A hidden pane has no size. The resize handler draws it again when it shows.
    if (!scroller.clientHeight) return;
    module.setView({ anchor: view.anchor(), scrollTop: scroller.scrollTop, height: scroller.clientHeight, stick });
    view.apply(
      module.poll(),
      stick,
      (row) => observer.observe(row),
      (row) => observer.unobserve(row),
    );
    latest.hidden = stick;
    if (stick && document.hasFocus()) open.session.markRead();
  }

  function apply(change: Change): void {
    if (change === "replace") replaceAll = true;
    else if (change) deltas.set(change.id, (deltas.get(change.id) ?? "") + change.delta);
    else return;
    schedule();
  }

  function say(text: string): void {
    notice.textContent = text;
    notice.hidden = text === "";
  }

  function channelName(channelId: string): string {
    return state?.channels.find((channel) => channel.id === channelId)?.name ?? "a channel";
  }

  function openSide(tab: "need" | "out"): void {
    document.body.dataset.tab = tab;
    document.body.setAttribute("data-drawer", "");
    syncTabs();
    map.repaint();
  }

  function readOutcomes(): void {
    if (document.hidden) return;
    api.readOutcomes().then(
      (next) => {
        outcomes = next;
        side.setOutcomes(next);
        renderMap();
      },
      () => side.setOutcomes({ available: false, items: [], deliveredTotal: 0 }),
    );
  }

  function agentName(agentId: string): string {
    return state?.agents.find((agent) => agent.id === agentId)?.name ?? "Agent";
  }

  function show(target: Target): void {
    document.body.dataset.tab = "chat";
    if (document.body.dataset.layout === "overview" && innerWidth >= 860) setLayout("mission");
    syncTabs();
    if (open && targetKey(open.target) === targetKey(target)) {
      open.target = target;
      renderHead();
      renderMap();
      return;
    }
    open?.composer.dispose();
    const session: Session =
      target.kind === "agent"
        ? directSession(
            api,
            target.agentId,
            () => agentName(target.agentId),
            () => shown(session, "replace"),
          )
        : channelSession(api, target.channelId, () => shown(session, "replace"));
    const key = targetKey(target);
    textarea.value = "";
    const composer = createComposer({
      draftKey: `openbot:blood-draft:${api.serverId}:${key}`,
      send: (text, clientMessageId) => session.send(text, clientMessageId),
      form: required("form"),
      textarea,
      pending: required("[data-pending]"),
      isShown: (messageId) => session.messages().some((message) => message.id === messageId),
      onSend: () => {
        stick = true;
        schedule();
      },
    });
    open = { target, session, composer };
    localStorage.setItem(TARGET_KEY, key);
    stick = true;
    lastTop = 0;
    deltas.clear();
    heights.clear();
    replaceAll = true;
    say("");
    renderHead();
    renderMap();
    schedule();
    read();
  }

  function shown(session: Session, change: Change): void {
    if (open?.session === session) apply(change);
  }

  function read(): void {
    const session = open?.session;
    session?.refresh().catch(() => {
      if (open?.session === session) say("This conversation could not be read. It is read again after a reconnect.");
    });
  }

  function renderHead(): void {
    if (!open) return;
    const { target } = open;
    const agentId = target.agentId;
    const agent = state?.agents.find((item) => item.id === agentId);
    const channel = target.kind === "channel" ? state?.channels.find((item) => item.id === target.channelId) : null;
    const work =
      target.kind === "agent" ? agent?.direct : (channel?.agents.find((item) => item.id === agentId) ?? channel);
    const title =
      target.kind === "agent" ? agentName(target.agentId) : [agentId && agentName(agentId), channel?.name ?? "Channel"];
    const status = work
      ? `${STATUS_WORD[work.status]}${work.startedAt ? ` ${elapsed(work.startedAt)}` : ""}${work.reason ? `: ${work.reason}` : ""}`
      : "";
    head.replaceChildren(
      el(
        "div",
        { class: "ti" },
        el("h1", {}, Array.isArray(title) ? title.filter(Boolean).join(" in ") : title),
        el("p", { class: "sub" }, [status, agent?.model].filter(Boolean).join(" · ")),
      ),
    );
  }

  function renderMap(): void {
    if (!state) return;
    map.render({ sections: mapSections(state, outcomes?.items), selected: open?.target ?? null, connected });
  }

  function renderUsage(): void {
    const lowest = new Map<string, number>();
    for (const agent of state?.agents ?? []) {
      for (const window of agent.quota) {
        const known = lowest.get(agent.provider);
        lowest.set(
          agent.provider,
          known === undefined ? window.remainingPercent : Math.min(known, window.remainingPercent),
        );
      }
    }
    const foot = required<HTMLElement>("[data-usage]");
    if (!lowest.size) {
      foot.replaceChildren(el("p", {}, "Quota is not available"));
      return;
    }
    foot.replaceChildren(
      ...[...lowest].map(([provider, percent]) => {
        const bar = el("i");
        bar.style.transform = `scaleX(${percent / 100})`;
        return el(
          "div",
          {},
          PROVIDER_NAMES[provider] ?? provider,
          el("b", {}, `${Math.round(percent)}%`),
          el("span", { class: "bar" }, bar),
        );
      }),
    );
  }

  function setLayout(layout: string): void {
    document.body.dataset.layout = layout;
    for (const button of document.querySelectorAll<HTMLElement>("[data-lay]")) {
      button.setAttribute("aria-pressed", String(button.dataset.lay === layout));
    }
    map.repaint();
    schedule();
  }

  function syncTabs(): void {
    for (const button of document.querySelectorAll<HTMLElement>("[data-tab-to]")) {
      button.setAttribute("aria-pressed", String(button.dataset.tabTo === document.body.dataset.tab));
    }
  }

  function setUpPresentation(): void {
    const drop = required<HTMLButtonElement>("[data-drop]");
    const motionButton = required<HTMLButtonElement>("[data-motion]");
    let motion = localStorage.getItem(MOTION_KEY) === "on";
    const root = document.documentElement;
    drop.setAttribute("aria-pressed", String(!root.hasAttribute("data-plain")));
    drop.addEventListener("click", () => {
      const plain = root.toggleAttribute("data-plain");
      localStorage.setItem(BLOOD_KEY, plain ? "off" : "on");
      drop.setAttribute("aria-pressed", String(!plain));
      map.repaint();
    });
    const showMotion = () => {
      motionButton.textContent = motion ? "Motion on" : "Motion off";
      motionButton.setAttribute("aria-pressed", String(motion));
      map.setMotion(motion);
    };
    motionButton.addEventListener("click", () => {
      motion = !motion;
      localStorage.setItem(MOTION_KEY, motion ? "on" : "off");
      showMotion();
    });
    showMotion();
    for (const button of document.querySelectorAll<HTMLElement>("[data-lay]")) {
      button.addEventListener("click", () => setLayout(button.dataset.lay ?? "mission"));
    }
    for (const button of document.querySelectorAll<HTMLElement>("[data-tab-to]")) {
      button.addEventListener("click", () => {
        document.body.dataset.tab = button.dataset.tabTo ?? "chat";
        syncTabs();
        map.repaint();
        schedule();
      });
    }
    document.addEventListener("keydown", (event) => {
      if (!event.ctrlKey || event.shiftKey || event.altKey || event.key.toLowerCase() !== "b") return;
      event.preventDefault();
      setLayout(document.body.dataset.layout === "focus" ? "mission" : "focus");
    });
  }

  function onEvent(event: AgentEvent): void {
    if (!open) return;
    apply(open.session.onEvent(event));
  }

  scroller.addEventListener("scroll", () => {
    const fromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const movedUp = scroller.scrollTop < lastTop;
    lastTop = scroller.scrollTop;
    stick = fromBottom <= 1 || (!movedUp && fromBottom <= STICK_PX);
    if (scroller.scrollTop < LOAD_OLDER_PX) void open?.session.loadOlder().catch(() => undefined);
    schedule();
  });
  scroller.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
  });
  latest.addEventListener("click", () => {
    stick = true;
    schedule();
  });
  window.addEventListener("focus", schedule);
  new ResizeObserver(() => schedule()).observe(scroller);
  setUpPresentation();
  required(".send").replaceChildren(icon("arrow-up"));
  required(".send").setAttribute("aria-label", "Send");

  const pill = required<HTMLButtonElement>("[data-pill]");
  pill.addEventListener("click", () => openSide("need"));
  required("[data-close]").addEventListener("click", () => {
    document.body.removeAttribute("data-drawer");
  });
  api.onDecisions((next) => {
    decisions = next;
    pill.hidden = next.length === 0;
    pill.textContent = `${next.length} ${next.length === 1 ? "needs" : "need"} you`;
    side.setDecisions(next);
  });
  readOutcomes();
  window.setInterval(readOutcomes, OUTCOMES_EVERY_MS);
  document.addEventListener("visibilitychange", readOutcomes);
  api.onEvent(onEvent);
  api.onConnection((next) => {
    const back = next && !connected;
    connected = next;
    connection.textContent = next ? "Online" : "Disconnected. Showing the last known state.";
    connection.dataset.state = next ? "online" : "offline";
    renderMap();
    if (back) read();
  });
  api.onState((next) => {
    state = next;
    if (!open) {
      const wanted = savedTarget(api.agentId);
      const known =
        wanted?.kind === "agent"
          ? next.agents.some((agent) => agent.id === wanted.agentId)
          : next.channels.some((channel) => channel.id === wanted?.channelId);
      const first = next.agents[0];
      if (wanted && known) show(wanted);
      // An empty list is only a state that has not loaded yet, so a saved channel waits for it.
      else if (first && next.activityComplete && (!wanted || next.channels.length > 0)) {
        show({ kind: "agent", agentId: first.id });
      }
    }
    renderMap();
    renderHead();
    renderUsage();
    side.refreshNames();
  });
  window.setInterval(() => {
    if (!document.hidden && head.textContent?.includes("Working ")) renderHead();
  }, 1000);
}

start().catch((error: unknown) => {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = "Mission Control could not start. Restart OpenBot Blood.";
  document.body.prepend(message);
  throw error;
});
