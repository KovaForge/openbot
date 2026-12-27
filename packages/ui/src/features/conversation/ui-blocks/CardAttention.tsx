import { useText } from "../../../text";

/** The strip on top of a card that waits for the person. Its colors are in card-attention.css. */
export function CardAttention() {
  const { t } = useText();
  return <p class="card-attention">{t("uiBlock.status.needsAnswer")}</p>;
}
