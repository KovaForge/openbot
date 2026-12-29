import type { ChannelModelFamilyStatus, FreeResetModeStatus } from "@openbot/contracts/ipc";
import { conversationModes } from "@openbot/ui/features/conversation/conversation-modes";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { ConversationProps } from "../conversation-types";

const REFRESH_DELAY_MS = 500;
const REFRESH_INTERVAL_MS = 60_000;

interface ModesReading {
  target: string;
  freeReset: FreeResetModeStatus | null;
  families: ChannelModelFamilyStatus | null;
}

export function createConversationModesStore(deps: { props: ConversationProps }) {
  const [reading, setReading] = createSignal<ModesReading>({ target: "", freeReset: null, families: null });
  const channelId = () => deps.props.channel?.parentId ?? deps.props.channel?.id;
  const agentId = () => deps.props.agent?.id;
  const target = createMemo(() => {
    const source = deps.props.modes;
    const subject = channelId() ?? agentId();
    return source && subject ? `${source.key}\n${subject}` : "";
  });
  createEffect(
    () => target(),
    (current) => {
      const source = untrack(() => deps.props.modes);
      if (!current || !source) return;
      const channel = untrack(channelId);
      let generation = 0;
      let delayed: ReturnType<typeof setTimeout> | undefined;
      const read = () => {
        const own = ++generation;
        void Promise.all([
          source.freeReset().catch(() => null),
          channel ? source.channelFamilies(channel).catch(() => null) : null,
        ]).then(([freeReset, families]) => {
          if (own === generation) setReading({ target: current, freeReset, families });
        });
      };
      const soon = () => {
        delayed ??= setTimeout(() => {
          delayed = undefined;
          read();
        }, REFRESH_DELAY_MS);
      };
      read();
      const stop = source.subscribe(soon);
      const interval = setInterval(read, REFRESH_INTERVAL_MS);
      return () => {
        generation += 1;
        stop();
        clearInterval(interval);
        clearTimeout(delayed);
      };
    },
  );
  return () => {
    const current = reading();
    if (!current.target || current.target !== target()) return undefined;
    return conversationModes({
      freeReset: current.freeReset,
      families: current.families,
      agentId: channelId() ? undefined : agentId(),
    });
  };
}
