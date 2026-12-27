import { Button } from "@openbot/ui";
import { createEffect, createSignal } from "solid-js";
import { useText } from "../../text";
import { ComposerNotice } from "./ComposerNotice";

const CARD_SELECTOR = "[data-waiting-card]";
const QUESTION_CARD_SELECTOR = '[data-waiting-card="question"]';
const SEEN_CARD_PX = 96;
const SHOWN_CARD_INSET_PX = 12;
const ACTION_ROW_SELECTOR = ".ui-block-card-footer, .question-prompt-footer";
const RECHECK_EVENTS = ["scroll", "transitionend", "animationend"] as const;

/** The part that must be on the screen: the buttons, so that a tall card at a large zoom still counts as away. */
function cardSeen(card: Element, view: DOMRect): boolean {
  const rect = (card.querySelector(ACTION_ROW_SELECTOR) ?? card).getBoundingClientRect();
  const seen = Math.min(rect.bottom, view.bottom) - Math.max(rect.top, view.top);
  return rect.height > 0 && seen >= Math.min(SEEN_CARD_PX, rect.height);
}

export function waitingCardsOutOfView(container: HTMLElement, selector = CARD_SELECTOR): boolean {
  const view = container.getBoundingClientRect();
  if (view.height <= 0) return false;
  const cards = Array.from(container.querySelectorAll(selector));
  return cards.length === 0 || cards.some((card) => !cardSeen(card, view));
}

export function scrollToWaitingCard(container: HTMLElement): boolean {
  const card = Array.from(container.querySelectorAll(CARD_SELECTOR)).at(-1);
  if (!card) return false;
  const view = container.getBoundingClientRect();
  const toTop = card.getBoundingClientRect().top - view.top - SHOWN_CARD_INSET_PX;
  const row = card.querySelector(ACTION_ROW_SELECTOR);
  const toButtons = row ? row.getBoundingClientRect().bottom - view.bottom + SHOWN_CARD_INSET_PX : toTop;
  container.scrollTop += Math.max(toTop, toButtons);
  return true;
}

export function createWaitingCardView() {
  const [container, watch] = createSignal<HTMLElement>();
  const [away, setAway] = createSignal(false);
  const [questionAway, setQuestionAway] = createSignal(false);
  createEffect(container, (element) => {
    if (!element) return;
    let frame: number | undefined;
    const check = () => {
      frame = undefined;
      setAway(waitingCardsOutOfView(element));
      setQuestionAway(waitingCardsOutOfView(element, QUESTION_CARD_SELECTOR));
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
  return { watch, away, questionAway, container };
}

export function WaitingCardsNotice(props: { count: number; onShow: () => void }) {
  const { t } = useText();
  return (
    <ComposerNotice
      tone="info"
      class="waiting-cards-notice"
      body={t("chat.waitingCards.body", { count: props.count })}
      action={
        <Button variant="outline" size="sm" type="button" onClick={() => props.onShow()}>
          {t("chat.waitingCards.show")}
        </Button>
      }
    />
  );
}
