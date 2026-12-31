import { Button } from "@openbot/ui";
import { Show } from "solid-js";
import { useText } from "../../text";

export function AnswerRoute(props: {
  title?: string | undefined;
  recipient: string;
  onOpen?: (() => void) | undefined;
}) {
  const { t } = useText();
  const source = () =>
    props.title === undefined
      ? t("chat.taskReport.sourceUnknown")
      : t("chat.taskReport.source", { title: props.title });
  return (
    <div class="message-answer-route">
      <Show when={props.onOpen} fallback={<span>{source()}</span>}>
        {(open) => (
          <Button variant="ghost" class="message-answer-route-source" onClick={() => open()()}>
            {source()}
          </Button>
        )}
      </Show>
      <span class="message-answer-route-arrow" aria-hidden="true">
        →
      </span>
      <span>{props.recipient}</span>
    </div>
  );
}
