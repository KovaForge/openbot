import type { BloodWorkState, BloodWorkStatus } from "@openbot/contracts/blood-chat";
import { el } from "./dom";

const SVG = "http://www.w3.org/2000/svg";
const MAX_PACKETS = 6;
const SAMPLES = 32;
const HOLD_MS = 700;

export type PacketKind = "message" | "reply" | "block" | "decision" | "resume" | "delivered" | "handoff";

/** These travel back towards the heart. */
const RETURNING: ReadonlySet<PacketKind> = new Set(["reply", "delivered", "block"]);

export function packetKind(
  before: { status: BloodWorkStatus; streaming: boolean },
  after: BloodWorkState,
): PacketKind | null {
  if (before.status === after.status) return after.streaming && !before.streaming ? "reply" : null;
  if (after.status === "blocked") return "block";
  if (after.status === "waiting") return "decision";
  if (after.status === "done") return "delivered";
  if (after.status === "working") return before.status === "waiting" ? "resume" : "message";
  return null;
}

interface Point {
  x: number;
  y: number;
}

function sample(path: string): Point[] {
  if (!path) return [];
  const line = document.createElementNS(SVG, "path");
  line.setAttribute("d", path);
  const length = line.getTotalLength();
  return Array.from({ length: SAMPLES + 1 }, (_, index) => line.getPointAtLength((length * index) / SAMPLES));
}

/** One short compositor animation per event. Nothing runs between events and no script runs per frame. */
export function createPackets(layer: HTMLElement) {
  const routes = new Map<string, { lead: string; branch: string }>();
  const running = new Set<Animation>();
  let held = false;
  let timer = 0;

  function clear(): void {
    for (const animation of running) animation.cancel();
    running.clear();
    layer.replaceChildren();
  }

  return {
    clear,
    reset(): void {
      clear();
      routes.clear();
    },
    route(key: string, lead: string, branch: string): void {
      routes.set(key, { lead, branch });
    },
    send(key: string, kind: PacketKind, from?: string): void {
      const to = routes.get(key);
      if (!to || held || running.size >= MAX_PACKETS) return;
      const source = from ? routes.get(from) : undefined;
      // A handoff goes up the sender's branch and down the receiver's. Everything else runs from the heart.
      const points = source
        ? [...sample(source.branch).reverse(), ...sample(to.branch)]
        : [...sample(to.lead), ...sample(to.branch)];
      if (!source && RETURNING.has(kind)) points.reverse();
      if (points.length < 2) return;
      const cell = el("i", { class: "cell", "data-kind": kind });
      layer.append(cell);
      const animation = cell.animate(
        points.map((point, index) => ({
          transform: `translate(${point.x}px, ${point.y}px)`,
          opacity: index === 0 || index === points.length - 1 ? 0 : 1,
        })),
        { duration: Math.min(1850, 500 + points.length * 18) },
      );
      running.add(animation);
      const done = () => {
        running.delete(animation);
        cell.remove();
      };
      animation.finished.then(done, done);
    },
    hold(): void {
      held = true;
      for (const animation of running) animation.pause();
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        held = false;
        for (const animation of running) animation.play();
      }, HOLD_MS);
    },
  };
}
