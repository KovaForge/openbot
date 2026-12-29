import { Button, CircleCheck, Hash, Popover } from "@openbot/ui";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import { prefersReducedMotion } from "../../utils";
import { AgentAvatar } from "../agents/AgentAvatar";
import {
  clampActivityIndex,
  type GlobalActivityEntry,
  type GlobalActivityLocation,
  nextActivityIndex,
} from "./sidebar-activity-status";

export const ACTIVITY_ROTATION_INTERVAL_MS = 3800;

export interface SidebarActivityStatusProps {
  entries: readonly GlobalActivityEntry[];
  compact: boolean;
  onSelect?: ((entry: GlobalActivityEntry) => void) | undefined;
  rotationIntervalMs?: number | undefined;
}

function isDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function compactCountLabel(count: number): string {
  return count > 99 ? "99+" : `${count}`;
}

export function SidebarActivityStatus(props: SidebarActivityStatusProps) {
  const { t } = useText();
  const [open, setOpen] = createSignal(false);
  const [hovered, setHovered] = createSignal(false);
  const [focused, setFocused] = createSignal(false);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [visible, setVisible] = createSignal(isDocumentVisible());
  const [reducedMotion, setReducedMotion] = createSignal(prefersReducedMotion());

  const count = createMemo(() => props.entries.length);
  const active = createMemo(() => count() > 0);
  const rotatable = createMemo(() => !props.compact && count() > 1);
  const displayIndex = createMemo(() => clampActivityIndex(activeIndex(), count()));
  const currentEntry = createMemo<GlobalActivityEntry | undefined>(() => props.entries[displayIndex()]);
  const heldEntry = createMemo<GlobalActivityEntry | undefined>((previous) => currentEntry() ?? previous);
  const paused = createMemo(() => hovered() || focused() || open());
  const intervalMs = () => props.rotationIntervalMs ?? ACTIVITY_ROTATION_INTERVAL_MS;
  const rotationMs = createMemo(() =>
    rotatable() && visible() && !paused() && !reducedMotion() ? intervalMs() : null,
  );
  const placement = () => (props.compact ? "right-end" : "top-start");

  createEffect(count, (total) => {
    if (total === 0) {
      setActiveIndex(0);
      setOpen(false);
      setHovered(false);
      setFocused(false);
      return;
    }
    setActiveIndex((current) => clampActivityIndex(current, total));
  });

  createEffect(rotatable, (multiple) => {
    if (!multiple || typeof document === "undefined") return;
    setVisible(isDocumentVisible());
    const onVisibilityChange = () => {
      setVisible(isDocumentVisible());
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  });

  createEffect(rotatable, (multiple) => {
    if (!multiple || typeof window === "undefined") return;
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    setReducedMotion(query.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    query.addEventListener("change", onChange);
    return () => {
      query.removeEventListener("change", onChange);
    };
  });

  createEffect(rotationMs, (ms) => {
    if (ms === null) return;
    const timer = window.setInterval(() => {
      setActiveIndex((current) => nextActivityIndex(current, count()));
    }, ms);
    return () => {
      window.clearInterval(timer);
    };
  });

  function locationLabel(location: GlobalActivityLocation): string {
    switch (location.kind) {
      case "direct":
        return t("sidebar.activity.directChat");
      case "subagent":
        return t("sidebar.activity.subagent");
      case "background":
        return t("sidebar.activity.background");
      case "thread":
        return location.title;
      case "channel":
        return location.name;
      case "channel-thread":
        return location.title ? `${location.channelName} · ${location.title}` : location.channelName;
      case "channel-tasks":
        return t("sidebar.activity.channelTasks", { count: location.count });
    }
  }

  function feedSummary(entry: GlobalActivityEntry): string {
    return t("sidebar.activity.feedLabel", {
      agent: entry.agentName,
      location: locationLabel(entry.location),
    });
  }

  const triggerLabel = createMemo(() => {
    const entry = currentEntry();
    if (!entry) return t("sidebar.activity.allCaughtUp");
    const summary = feedSummary(entry);
    if (count() > 1) {
      return t("sidebar.activity.openListMultiple", {
        summary,
        current: displayIndex() + 1,
        total: count(),
      });
    }
    return t("sidebar.activity.openList", { summary });
  });

  const triggerTooltip = createMemo(() => {
    const entry = currentEntry();
    if (!entry) return t("sidebar.activity.allCaughtUp");
    const summary = feedSummary(entry);
    if (count() > 1) {
      return `${summary} · ${t("sidebar.activity.feedPosition", { current: displayIndex() + 1, total: count() })}`;
    }
    return summary;
  });

  function selectEntry(entry: GlobalActivityEntry): void {
    setOpen(false);
    props.onSelect?.(entry);
  }

  function handleFocusOut(event: FocusEvent & { currentTarget: HTMLElement }): void {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setFocused(false);
  }

  return (
    <div class={["sidebar-activity-bar", { "sidebar-activity-bar-compact": props.compact }]}>
      <Show
        when={active()}
        fallback={
          <div
            class={["sidebar-activity-pill", { "sidebar-activity-pill-compact": props.compact }]}
            data-state="idle"
            role="status"
            aria-live="polite"
            aria-label={t("sidebar.activity.allCaughtUp")}
            title={props.compact ? t("sidebar.activity.allCaughtUp") : undefined}
          >
            <CircleCheck class="sidebar-activity-idle-icon" aria-hidden="true" />
            <Show when={!props.compact}>
              <span class="sidebar-activity-idle-label">{t("sidebar.activity.allCaughtUp")}</span>
            </Show>
          </div>
        }
      >
        <Popover.Root open={open()} onOpenChange={setOpen} placement={placement()} gutter={8} modal={false}>
          <Popover.Trigger
            as="button"
            type="button"
            class={["sidebar-activity-pill", { "sidebar-activity-pill-compact": props.compact }]}
            data-state="active"
            aria-label={triggerLabel()}
            title={triggerTooltip()}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocusIn={() => setFocused(true)}
            onFocusOut={handleFocusOut}
          >
            <span class="sidebar-activity-dot" aria-hidden="true" />
            <Show
              when={!props.compact}
              fallback={<span class="sidebar-activity-compact-count">{compactCountLabel(count())}</span>}
            >
              <Show when={heldEntry()}>
                {(entry) => (
                  <span class="sidebar-activity-feed">
                    <span class="sidebar-activity-agent" dir="auto">
                      {entry().agentName}
                    </span>
                    <span class="sidebar-activity-sep" aria-hidden="true">
                      ·
                    </span>
                    <span class="sidebar-activity-location" dir="auto">
                      {locationLabel(entry().location)}
                    </span>
                  </span>
                )}
              </Show>
              <Show when={count() > 1}>
                <span class="sidebar-activity-position">
                  {t("sidebar.activity.feedPosition", { current: displayIndex() + 1, total: count() })}
                </span>
              </Show>
            </Show>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content class="sidebar-activity-popover" aria-label={t("sidebar.activity.popoverTitle")}>
              <div class="sidebar-activity-popover-header">
                <Popover.Title class="sidebar-activity-popover-title">
                  {t("sidebar.activity.popoverTitle")}
                </Popover.Title>
                <span class="sidebar-activity-popover-count">
                  {t("sidebar.activity.activeCount", { count: count() })}
                </span>
              </div>
              <div class="sidebar-activity-popover-list">
                <For each={props.entries}>
                  {(entry, index) => {
                    const current = () => count() > 1 && index() === displayIndex();
                    const currentAttr = () => (current() ? "true" : undefined);
                    const rowLocation = () => locationLabel(entry.location);
                    const rowLabel = () =>
                      t("sidebar.activity.jumpTo", {
                        agent: entry.agentName,
                        location: rowLocation(),
                      });
                    const avatarSeed = () => entry.avatarSeed ?? entry.agentName;
                    const avatarHue = () => entry.avatarHue ?? null;
                    const avatarColor = () => entry.avatarColor ?? null;
                    const avatarUrl = () => entry.avatarUrl ?? null;
                    return (
                      <Button
                        variant="ghost"
                        type="button"
                        class="sidebar-activity-row"
                        data-current={currentAttr()}
                        aria-label={rowLabel()}
                        onClick={() => selectEntry(entry)}
                      >
                        <span class="sidebar-activity-row-avatar-wrap" aria-hidden="true">
                          <Show
                            when={entry.agentId !== null}
                            fallback={
                              <span class="sidebar-activity-row-channel-icon">
                                <Hash aria-hidden="true" />
                              </span>
                            }
                          >
                            <AgentAvatar
                              seed={avatarSeed()}
                              hue={avatarHue()}
                              color={avatarColor()}
                              url={avatarUrl()}
                              mood="working"
                              motion="idle"
                              class="sidebar-activity-row-avatar"
                            />
                          </Show>
                        </span>
                        <span class="sidebar-activity-row-copy">
                          <span class="sidebar-activity-row-agent" dir="auto">
                            {entry.agentName}
                          </span>
                          <span class="sidebar-activity-row-location" dir="auto">
                            {rowLocation()}
                          </span>
                        </span>
                        <span class="sidebar-activity-row-dot" aria-hidden="true" />
                      </Button>
                    );
                  }}
                </For>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </Show>
    </div>
  );
}
