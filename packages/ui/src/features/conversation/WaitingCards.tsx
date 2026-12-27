import { Button } from "@openbot/ui";
import { createEffect, createSignal } from "solid-js";
import { useText } from "../../text";
import { ComposerNotice } from "./ComposerNotice";

const CARD_SELECTOR = "[data-waiting-card]";
const SEEN_CARD_PX = 96;
const SHOWN_CARD_INSET_PX = 12;
const RECHECK_EVENTS = ["scroll", "transitionend", "animationend"] as const;

export function waitingCardsOutOfView(container: HTMLElement): boolean {
  const view = container.getBoundingClientRect();
  if (view.height <= 0) return false;
  return !Array.from(container.querySelectorAll(CARD_SELECTOR)).some((card) => {
    const rect = card.getBoundingClientRect();
    const seen = Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top);
    return rect.height > 0 && seen >= Math.min(SEEN_CARD_PX, rect.height);
  });
}

export function scrollToWaitingCard(container: HTMLElement): boolean {
  const card = Array.from(container.querySelectorAll(CARD_SELECTOR)).at(-1);
  if (!card) return false;
  container.scrollTop += card.getBoundingClientRect().top - container.getBoundingClientRect().top - SHOWN_CARD_INSET_PX;
  return true;
}

export function createWaitingCardView() {
  const [container, watch] = createSignal<HTMLElement>();
  const [away, setAway] = createSignal(false);
  createEffect(container, (element) => {
    if (!element) return;
    let frame: number | undefined;
    const check = () => {
      frame = undefined;
      setAway(waitingCardsOutOfView(element));
    };
    const schedule = () => {
      frame ??= requestAnimationFrame(check);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    const mutations = new MutationObserver(schedule);
    mutations.observe(element, { childList: true, subtree: true });
    for (const name of RECHECK_EVENTS) element.addEventListener(name, schedule, { passive: true, capture: true });
    schedule();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      for (const name of RECHECK_EVENTS) element.removeEventListener(name, schedule, { capture: true });
    };
  });
  return { watch, away, container };
}

export function WaitingCardsNotice(props: { count: number; onShow: () => void }) {
  const { t } = useText();
  return (
    <ComposerNotice
      tone="info"
      body={t("chat.waitingCards.body", { count: props.count })}
      action={
        <Button variant="outline" size="sm" type="button" onClick={() => props.onShow()}>
          {t("chat.waitingCards.show")}
        </Button>
      }
    />
  );
}
