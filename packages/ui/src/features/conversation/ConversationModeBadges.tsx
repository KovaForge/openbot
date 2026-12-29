import { Badge, CircleAlert, RotateCcw, Shuffle } from "@openbot/ui";
import type {
  ConversationFreeResetMode,
  ConversationMixedModels,
  ConversationModes,
} from "@openbot/ui/features/conversation/conversation-modes";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

const FAMILY_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  google: "Google",
  openai: "OpenAI",
};

const familyName = (family: string) => FAMILY_NAMES[family] ?? family;

function useTime() {
  const { format } = useText();
  return (value: string | null) => {
    const date = value ? new Date(value) : null;
    if (!date || !Number.isFinite(date.getTime())) return undefined;
    return format.date(date, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };
}

function ModeBadge(props: {
  variant: "info-light" | "warning-light";
  icon: JSX.Element;
  label: string;
  detail: string;
}) {
  return (
    <Badge variant={props.variant} class="conversation-mode-badge" role="status" title={props.detail}>
      {props.icon}
      <span class="conversation-mode-label">{props.label}</span>
      <span class="sr-only">{props.detail}</span>
    </Badge>
  );
}

function FreeResetBadge(props: { mode: ConversationFreeResetMode }) {
  const { t } = useText();
  const time = useTime();
  const family = () => familyName(props.mode.family);
  const label = () =>
    props.mode.restoring
      ? t("conversation.header.freeResetEnding")
      : t("conversation.header.freeReset", { family: family() });
  const detail = () => {
    if (props.mode.restoring) return t("conversation.header.freeResetEndingDetail");
    const until = time(props.mode.until);
    return until
      ? t("conversation.header.freeResetDetail", { family: family(), time: until })
      : t("conversation.header.freeResetOpenDetail", { family: family() });
  };
  return <ModeBadge variant="info-light" icon={<RotateCcw aria-hidden="true" />} label={label()} detail={detail()} />;
}

function MixedModelsBadge(props: { mode: ConversationMixedModels }) {
  const { t, format } = useText();
  const time = useTime();
  const mixedDetail = () =>
    t("conversation.header.mixedModelsDetail", {
      families: format.list(props.mode.availableFamilies.map(familyName)),
    });
  const singleDetail = () => {
    const back = time(props.mode.nextResetAt);
    return back
      ? t("conversation.header.oneModelFamilyUntilDetail", { time: back })
      : t("conversation.header.oneModelFamilyDetail");
  };
  return (
    <Show
      when={props.mode.mixedAvailable}
      fallback={
        <ModeBadge
          variant="warning-light"
          icon={<CircleAlert aria-hidden="true" />}
          label={t("conversation.header.oneModelFamily")}
          detail={singleDetail()}
        />
      }
    >
      <ModeBadge
        variant="info-light"
        icon={<Shuffle aria-hidden="true" />}
        label={t("conversation.header.mixedModels")}
        detail={mixedDetail()}
      />
    </Show>
  );
}

export function ConversationModeBadges(props: { modes: ConversationModes }) {
  return (
    <>
      <Show when={props.modes.freeReset}>{(mode) => <FreeResetBadge mode={mode()} />}</Show>
      <Show when={props.modes.mixedModels}>{(mode) => <MixedModelsBadge mode={mode()} />}</Show>
    </>
  );
}
