import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { ConfirmDialog } from "@openbot/ui/confirm-dialog";
import { Textarea } from "@openbot/ui/form";
import { Hash } from "@openbot/ui/icons";
import { useText } from "@openbot/ui/text";
import { createSignal, Show } from "solid-js";
import { forwardedMessageText, type SendToChannelRequest } from "./send-to-channel";
import "./send-to-channel.css";

export function SendToChannelDialog(props: {
  request: SendToChannelRequest | null;
  onSend: (channelId: string, text: string, operationId: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t, errorMessage } = useText();
  const [note, setNote] = createSignal("");
  const [error, setError] = createSignal<string | undefined>();
  // A retry of the same text keeps its operation id, so a send that did arrive is not posted twice.
  let attempt: { text: string; operationId: string } | undefined;
  const close = () => {
    attempt = undefined;
    setNote("");
    setError(undefined);
    props.onClose();
  };
  const send = async () => {
    const request = props.request;
    if (!request) return;
    const text = forwardedMessageText(note(), request.text);
    if (text.length > INPUT_LIMITS.messageText) {
      setError(t("chat.sendToChannel.tooLong"));
      return;
    }
    setError(undefined);
    if (attempt?.text !== text) attempt = { text, operationId: crypto.randomUUID() };
    try {
      await props.onSend(request.channelId, text, attempt.operationId);
      close();
    } catch (failure) {
      setError(errorMessage(failure, t("chat.errorStatus.send")));
    }
  };
  return (
    <ConfirmDialog
      open={props.request !== null}
      onCancel={close}
      onConfirm={send}
      tone="default"
      icon={<Hash />}
      title={t("chat.sendToChannel.title", { channel: props.request?.channelName ?? "" })}
      confirmLabel={t("chat.sendToChannel.send")}
      pendingLabel={t("common.sending")}
      error={error()}
      initialFocus="field"
      class="send-to-channel-dialog"
    >
      <Textarea
        class="send-to-channel-note"
        rows="3"
        aria-label={t("chat.sendToChannel.note")}
        placeholder={t("chat.sendToChannel.note")}
        value={note()}
        onValueChange={setNote}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
          event.preventDefault();
          void send();
        }}
      />
      <Show when={props.request}>
        {(request) => <blockquote class="send-to-channel-preview">{request().text}</blockquote>}
      </Show>
    </ConfirmDialog>
  );
}
