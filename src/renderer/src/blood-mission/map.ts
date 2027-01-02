import type { BloodWorkStatus } from "@openbot/contracts/blood-chat";
import { el, required } from "./dom";
import { paintHeart } from "./heart";
import { type IconName, icon } from "./icons";
import { DIRECT_SECTION, elapsed, type MapSection, rowDetail, STATUS_WORD, type Target } from "./model";
import { createPackets, packetKind } from "./packets";

const SVG = "http://www.w3.org/2000/svg";
const BEATS_PER_WORKER = 7;
const RESTING_BEATS = 48;

const STATUS_ICON: Record<BloodWorkStatus, IconName> = {
  idle: "moon",
  working: "activity",
  blocked: "octagon-alert",
  waiting: "bell",
  done: "circle-check",
};

const VESSEL_STATE: Record<BloodWorkStatus, string> = {
  idle: "idle",
  working: "live",
  blocked: "block",
  waiting: "wait",
  done: "done",
};

const COUNTS: [BloodWorkStatus, string][] = [
  ["working", "working"],
  ["waiting", "need you"],
  ["blocked", "blocked"],
  ["done", "done"],
];

export interface MapView {
  sections: MapSection[];
  selected: Target | null;
  connected: boolean;
  handoffs: { id: string; from: string; to: string }[];
}

export const rowKey = (section: string, agent: string) => `${section}\n${agent}`;

export interface MapActions {
  open: (target: Target) => void;
  decide: (channelId: string | null, agentId: string) => void;
  outcome: (id: string) => void;
}

export function createMap({ open, decide, outcome }: MapActions) {
  const map = required<HTMLElement>("[data-map]");
  const page = required<HTMLElement>("[data-map-page]");
  const rows = required<HTMLElement>("[data-map-rows]");
  const vitals = required<HTMLElement>("[data-vitals]");
  const vessels = required<SVGSVGElement>("[data-vessels]");
  const serverHit = required<HTMLElement>("[data-server-hit]");
  const heart = required<HTMLElement>("[data-heart]");
  const ventricles = required<HTMLCanvasElement>("[data-ventricles]");
  const atria = required<HTMLCanvasElement>("[data-atria]");
  const light = matchMedia("(prefers-color-scheme: light)");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  // The theme chosen in the window wins over the system one.
  const isLight = () => (document.documentElement.style.colorScheme || (light.matches ? "light" : "dark")) === "light";

  const packets = createPackets(required<HTMLElement>("[data-cells]"));
  const shown = new Map<string, { status: BloodWorkStatus; streaming: boolean }>();
  let pending: (() => void)[] = [];
  let view: MapView = { sections: [], selected: null, connected: false, handoffs: [] };
  let structure = "";
  let geometry = "";
  let painted = "";
  let filter: BloodWorkStatus | null = null;
  let motion = false;
  let heartSeen = true;
  let beats: Animation[] = [];
  let beating = 0;
  let frame = 0;
  let clock = 0;
  const routes = new Map<string, SVGElement[]>();
  const handoffs = new Set<string>();
  let handoffsSeen = false;

  const count = (status: BloodWorkStatus) =>
    view.sections.reduce(
      (total, section) => total + section.rows.filter((row) => row.work.status === status).length,
      0,
    );
  const cadence = () => RESTING_BEATS + BEATS_PER_WORKER * count("working");
  function select(sectionId: string, agentId: string | null): void {
    const row = view.sections.find((item) => item.id === sectionId)?.rows.find((item) => item.agentId === agentId);
    if (agentId && row?.work.status === "waiting") {
      decide(sectionId === DIRECT_SECTION ? null : sectionId, agentId);
      return;
    }
    if (sectionId === DIRECT_SECTION) {
      if (agentId) open({ kind: "agent", agentId });
      return;
    }
    open({ kind: "channel", channelId: sectionId, agentId });
  }

  function build(): void {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    rows.replaceChildren(
      ...view.sections.map((section) => {
        const header = el(
          "button",
          { type: "button", class: "ch", "data-key": section.id, "data-section": section.id },
          el("i", { class: "oi", "aria-hidden": "true" }),
          el("span", {}, section.name),
          section.rows.length > 1 && el("span", { class: "cnt" }, String(section.rows.length)),
        );
        header.querySelector("i")?.append(icon(section.id === DIRECT_SECTION ? "heart" : "messages-square"));
        if (section.id !== DIRECT_SECTION) header.addEventListener("click", () => select(section.id, null));
        const branches = section.rows.map((row) => {
          const button = el(
            "button",
            {
              type: "button",
              class: "ag",
              "data-key": rowKey(section.id, row.agentId),
              "data-section": section.id,
              "data-agent": row.agentId,
            },
            el(
              "span",
              { class: "l1" },
              el("span", { class: "nm" }, row.name),
              el("span", { class: "st" }, el("span", { "data-glyph": "" }), el("span", { "data-word": "" })),
              el("time", { "data-clock": "" }),
            ),
            el("span", { class: "l2" }),
          );
          button.addEventListener("click", () => select(section.id, row.agentId));
          const linked = row.outcome;
          if (!linked) return el("div", { class: "branch" }, button);
          const word = linked.state === "blocked" ? "Blocked outcome" : "Outcome";
          const vessel = el("i");
          vessel.style.transform = `scaleX(${linked.total ? linked.passed / linked.total : 0})`;
          const link = el(
            "button",
            { type: "button", class: "outbranch", "data-state": linked.state },
            el("span", { class: "capillary", "aria-hidden": "true" }, vessel),
            `${word} · ${linked.passed}/${linked.total}`,
          );
          link.addEventListener("click", () => outcome(linked.id));
          return el("div", { class: "branch" }, button, link);
        });
        return el("section", { class: "org", "data-id": section.id }, header, ...branches);
      }),
    );
    if (focused) rows.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    geometry = "";
  }

  function patch(): void {
    for (const section of view.sections) {
      const header = rows.querySelector<HTMLElement>(`.ch[data-key="${CSS.escape(section.id)}"]`);
      const selected = view.selected;
      const current = selected?.kind === "channel" && selected.channelId === section.id && !selected.agentId;
      header?.setAttribute("aria-current", String(current));
      header?.toggleAttribute(
        "data-hit",
        section.rows.some((row) => row.work.status === filter),
      );
      for (const row of section.rows) {
        const button = rows.querySelector<HTMLElement>(`[data-key="${CSS.escape(rowKey(section.id, row.agentId))}"]`);
        if (!button) continue;
        const { status, startedAt } = row.work;
        if (button.dataset.s !== status) {
          button.dataset.s = status;
          button.querySelector("[data-glyph]")?.replaceChildren(icon(STATUS_ICON[status]));
        }
        const word = button.querySelector("[data-word]");
        if (word) word.textContent = STATUS_WORD[status];
        const time = button.querySelector<HTMLElement>("[data-clock]");
        if (time) {
          if (startedAt === undefined) delete time.dataset.run;
          else time.dataset.run = String(startedAt);
          time.textContent = startedAt === undefined ? "" : elapsed(startedAt);
        }
        const detail = button.querySelector<HTMLElement>(".l2");
        if (detail) {
          detail.textContent = rowDetail(row.work);
          detail.hidden = detail.textContent === "";
        }
        const shown =
          selected?.kind === "agent"
            ? section.id === DIRECT_SECTION && selected.agentId === row.agentId
            : selected?.kind === "channel" && selected.channelId === section.id && selected.agentId === row.agentId;
        button.setAttribute("aria-current", String(shown));
        button.toggleAttribute("data-hit", status === filter);
      }
    }
    if (filter) map.dataset.filter = filter;
    else delete map.dataset.filter;
  }

  function renderVitals(): void {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.count : undefined;
    const label = view.connected ? `Online · ${cadence()} bpm from workload` : "Not connected";
    vitals.replaceChildren(
      el("p", { class: "server" }, el("strong", {}, "OpenBot server"), el("span", {}, label)),
      ...COUNTS.map(([status, word]) => {
        const total = count(status);
        const button = el(
          "button",
          { type: "button", class: "vit", "data-s": status, "data-count": status },
          el("b", {}, String(total)),
          ` ${status === "waiting" && total === 1 ? "needs you" : word}`,
        );
        button.prepend(icon(STATUS_ICON[status]));
        button.setAttribute("aria-pressed", String(filter === status));
        button.toggleAttribute("data-on", total > 0);
        button.addEventListener("click", () => {
          filter = filter === status ? null : status;
          renderVitals();
          patch();
        });
        return button;
      }),
    );
    if (focused) vitals.querySelector<HTMLElement>(`[data-count="${focused}"]`)?.focus({ preventScroll: true });
  }

  function top(element: HTMLElement | null): number {
    let y = 0;
    for (let node = element; node && node !== page; ) {
      y += node.offsetTop;
      node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
    }
    return y;
  }

  function shape(tag: string, attributes: Record<string, string>): SVGElement {
    const element = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  }

  function route(id: string, ...elements: SVGElement[]): void {
    const known = routes.get(id);
    if (known) known.push(...elements);
    else routes.set(id, elements);
  }

  function vessel(path: string, kind: string, id: string, onClick?: () => void): void {
    const group = shape("g", { class: `vessel ${kind}` });
    group.append(shape("path", { class: "wall", d: path }), shape("path", { class: "core", d: path }));
    if (onClick) {
      const hit = shape("path", { class: "vessel-hit", d: path });
      hit.addEventListener("click", onClick);
      group.append(hit);
    }
    vessels.append(group);
    route(id, group);
  }

  function terminal(x: number, y: number, id: string, onClick: () => void): void {
    const group = shape("g", { class: "terminal", transform: `translate(${x} ${y})` });
    const hit = shape("circle", { class: "endpoint-hit", r: "15" });
    hit.addEventListener("click", onClick);
    group.append(
      hit,
      shape("circle", { class: "pool", r: "8" }),
      shape("path", { class: "clot", d: "M-11 0l2-4 4-1 4 3 1 4-3 3-5-1z" }),
      shape("path", { class: "sealed", d: "M-4 0l3 3 5-6" }),
      shape("circle", { class: "tip", r: "3" }),
    );
    vessels.append(group);
    route(id, group);
  }

  function paint(): void {
    frame = 0;
    if (!map.offsetWidth) {
      geometry = "";
      stopBeat();
      return;
    }
    const layout = innerWidth < 860 ? "mission" : (document.body.dataset.layout ?? "mission");
    const overview = layout === "overview";
    const spine = layout === "focus";
    const width = map.clientWidth;
    const band = overview ? Math.max(320, Math.min(500, width * 0.4)) : 96;
    map.style.setProperty("--band", `${band}px`);
    const tops = [...rows.querySelectorAll<HTMLElement>(".ch, .ag")].map((element) => element.offsetTop);
    const key = [width, page.offsetHeight, devicePixelRatio, isLight(), layout, ...tops].join();
    const scale = overview ? (band > 415 ? 1.4 : 1.2) : spine ? 0.3 : 0.78;
    const hx = overview ? 25 : 5;
    const hy = overview ? 98 : spine ? 17 : 6;
    heart.style.width = `${220 * scale}px`;
    heart.style.height = `${240 * scale}px`;
    heart.style.transform = `translate(${hx}px, ${hy}px)`;
    serverHit.style.left = `${hx + 28 * scale}px`;
    serverHit.style.top = `${hy + 30 * scale}px`;
    serverHit.style.width = `${132 * scale}px`;
    serverHit.style.height = `${143 * scale}px`;
    const art = [scale, isLight(), devicePixelRatio].join();
    if (art !== painted) {
      painted = art;
      paintHeart(scale, ventricles, atria, isLight());
    }
    if (key === geometry) {
      recolor();
      return;
    }
    geometry = key;
    routes.clear();
    packets.reset();
    vessels.replaceChildren();
    const sections = [...rows.querySelectorAll<HTMLElement>(".org")];
    const height = page.offsetHeight;
    vessels.setAttribute("viewBox", `0 0 ${width} ${height}`);
    vessels.setAttribute("width", String(width));
    vessels.setAttribute("height", String(height));
    const sx = overview ? band : spine ? 38 : 71;
    const tx = overview ? hx + 183 * scale : spine ? 38 : hx + 37 * scale;
    const ty = hy + 76 * scale;
    const last = sections.at(-1);
    if (last && !overview) {
      const end = top(last.querySelector<HTMLElement>(".ch")) + (spine ? 22 : 16) - (spine ? 0 : 42);
      vessel(`M${tx} ${ty - 18 * scale}V${end}`, "trunk", "trunk");
    }
    for (const section of sections) {
      const id = section.dataset.id ?? "";
      const y = top(section.querySelector<HTMLElement>(".ch")) + (spine ? 22 : 16);
      const joint = spine ? y : y - 42;
      const openSection = () => select(id, null);
      if (overview) {
        vessel(
          `M${tx} ${ty - 15}C${tx + 14} ${ty + (y - ty) * 0.76} ${sx - 75} ${y} ${sx} ${y}`,
          "channel",
          id,
          openSection,
        );
      } else if (!spine) {
        vessel(`M${tx} ${joint}C${tx} ${y - 14} ${tx + 11} ${y} ${sx} ${y}`, "channel", id, openSection);
      }
      const node = shape("circle", { class: "channel-node", cx: String(sx), cy: String(y), r: "14" });
      vessels.append(node);
      route(id, node);
      const lead = overview
        ? `M${tx} ${ty - 15}C${tx + 14} ${ty + (y - ty) * 0.76} ${sx - 75} ${y} ${sx} ${y}`
        : spine
          ? `M${tx} ${ty}V${y}H${sx}`
          : `M${tx} ${ty - 18 * scale}V${joint}C${tx} ${y - 14} ${tx + 11} ${y} ${sx} ${y}`;
      if (spine) {
        for (const row of view.sections.find((item) => item.id === id)?.rows ?? []) {
          packets.route(rowKey(id, row.agentId), lead, "");
        }
        continue;
      }
      const branches = [...section.querySelectorAll<HTMLElement>(".ag")];
      const lowest = branches.at(-1);
      if (!lowest) continue;
      vessel(`M${sx} ${y}V${top(lowest) + 15 - 13}`, "stem", id);
      for (const branch of branches) {
        const agent = branch.dataset.agent ?? "";
        const ey = top(branch) + 15;
        const ex = sx + 31;
        const keyed = rowKey(id, agent);
        vessel(`M${sx} ${ey - 13}C${sx} ${ey - 2} ${sx + 12} ${ey} ${ex} ${ey}`, "arteriole", keyed);
        terminal(ex, ey, keyed, () => select(id, agent));
        packets.route(keyed, lead, `M${sx} ${y}V${ey - 13}C${sx} ${ey - 2} ${sx + 12} ${ey} ${ex} ${ey}`);
      }
    }
    recolor();
  }

  function recolor(): void {
    for (const section of view.sections) {
      const order: BloodWorkStatus[] = ["working", "waiting", "blocked", "done", "idle"];
      const state = order.find((status) => section.rows.some((row) => row.work.status === status)) ?? "idle";
      for (const element of routes.get(section.id) ?? []) element.dataset.state = VESSEL_STATE[state];
      for (const row of section.rows) {
        for (const element of routes.get(rowKey(section.id, row.agentId)) ?? []) {
          element.dataset.state = VESSEL_STATE[row.work.status];
        }
      }
    }
    for (const element of routes.get("trunk") ?? []) element.dataset.state = view.connected ? "live" : "idle";
    beat();
  }

  const flowing = () => motion && view.connected && !calm.matches && !document.hidden && map.offsetWidth > 0;

  function record(): void {
    if (!view.connected) {
      shown.clear();
      return;
    }
    for (const section of view.sections) {
      for (const row of section.rows) {
        const key = rowKey(section.id, row.agentId);
        const before = shown.get(key);
        const { status, streaming } = row.work;
        shown.set(key, { status, streaming });
        const kind = before && packetKind(before, row.work);
        if (kind) pending.push(() => packets.send(key, kind));
      }
    }
    for (const handoff of view.handoffs) {
      if (handoffs.has(handoff.id)) continue;
      handoffs.add(handoff.id);
      if (handoffsSeen) pending.push(() => packets.send(handoff.to, "handoff", handoff.from));
    }
    handoffsSeen = true;
  }

  function release(): void {
    const sending = pending;
    pending = [];
    if (flowing()) for (const send of sending) send();
  }

  function stopBeat(): void {
    for (const animation of beats) animation.cancel();
    beats = [];
    beating = 0;
  }

  function beat(): void {
    if (!flowing()) packets.clear();
    const wanted = flowing() && heartSeen;
    const next = wanted ? cadence() : 0;
    if (next === beating) return;
    stopBeat();
    if (!next) return;
    beating = next;
    const timing = { duration: 60_000 / next, iterations: Number.POSITIVE_INFINITY };
    beats = [
      atria.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1.022)", offset: 0.16 },
          { transform: "scale(1)", offset: 0.4 },
          { transform: "scale(1)" },
        ],
        timing,
      ),
      ventricles.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1.05)", offset: 0.22 },
          { transform: "scale(0.98)", offset: 0.36 },
          { transform: "scale(1)", offset: 0.61 },
          { transform: "scale(1)" },
        ],
        timing,
      ),
    ];
  }

  function timedPaint(): void {
    const start = performance.now();
    paint();
    if (!document.body.hasAttribute("data-timing")) return;
    void document.body.offsetHeight;
    performance.measure("blood:map-paint", { start });
  }

  function queuePaint(): void {
    if (!frame) frame = requestAnimationFrame(timedPaint);
  }

  function tick(): void {
    for (const time of rows.querySelectorAll<HTMLElement>("[data-run]")) {
      if (time.dataset.run) time.textContent = elapsed(Number(time.dataset.run));
    }
  }

  function watchClock(): void {
    const needed = !document.hidden && view.sections.some((section) => section.rows.some((row) => row.work.startedAt));
    if (needed && !clock) clock = window.setInterval(tick, 1000);
    if (!needed && clock) {
      clearInterval(clock);
      clock = 0;
    }
  }

  new ResizeObserver(queuePaint).observe(map);
  new ResizeObserver(queuePaint).observe(rows);
  new IntersectionObserver((entries) => {
    heartSeen = entries.at(-1)?.isIntersecting ?? true;
    beat();
  }).observe(heart);
  document.addEventListener("visibilitychange", () => {
    tick();
    watchClock();
    beat();
  });
  light.addEventListener("change", queuePaint);
  calm.addEventListener("change", beat);

  return {
    render(next: MapView): void {
      view = next;
      const shape = JSON.stringify(
        view.sections.map((section) => [
          section.id,
          section.name,
          section.rows.map((row) => [row.agentId, row.name, row.outcome]),
        ]),
      );
      if (shape !== structure) {
        structure = shape;
        build();
      }
      patch();
      renderVitals();
      watchClock();
      queuePaint();
      record();
      if (pending.length) requestAnimationFrame(release);
    },
    setMotion(on: boolean): void {
      motion = on;
      beat();
    },
    repaint: queuePaint,
    hold: packets.hold,
  };
}
