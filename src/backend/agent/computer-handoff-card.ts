import { normalizeUiBlockSpec, type UiBlockSpec } from "@openbot/contracts/ui-blocks";
import { sourceText } from "@openbot/i18n/source";

export const COMPUTER_HANDOFF_ACTION_ID = "continue-privately";
export const COMPUTER_WORK_HERE_ACTION_ID = "work-here";
export const MAX_COMPUTER_HANDOFF_ASKS = 500;
const MAX_NAME_LENGTH = 60;

export const COMPUTER_HANDOFF_APPROVED =
  "The person approved. OpenBot sent their original request to a private thread and posted the link in this channel. It posts one more note when that step ends. Do not announce the move, repeat the link, or ask them to send the request again. Finish any part that does not need their computer here.";
export const COMPUTER_WORK_HERE_APPROVED =
  "The person allowed you to work on their own computer in this channel. Nothing ran yet: call the tool again now. All channel members can read what you report here, so report only what the request needs.";
export const COMPUTER_WORK_HERE_WAITING =
  "Nothing ran, because the person's computer is not connected. OpenBot saved this request and continues it in this channel when the computer connects, within 7 days. Say that in this channel. Do not ask the person to send the request again, and finish the parts that do not need their computer.";
export const COMPUTER_HANDOFF_ALREADY_MOVED =
  "The person already approved, and the step on their computer has its own private thread. OpenBot posts the notes about it in this channel. Do not repeat them, and do not ask the person to send the request again.";
export const COMPUTER_HANDOFF_WAITING =
  "A card in this channel already asks the person for approval. Nothing moved. Do not ask again; continue with the parts that do not need their computer.";
export const COMPUTER_HANDOFF_DECLINED =
  "The person chose not to use their computer. Nothing ran, and their computer is not available for this request. Continue here without it, and do not ask again for this request.";
export const COMPUTER_HANDOFF_NOT_APPROVED =
  "Nothing moved. Only the person's answer on the card approves the step on their computer; a message does not. If they declined, continue here without their computer and do not ask again for this request. If a message closed the card and they still want this step, you can call the tool again to show a new card.";
export const COMPUTER_HANDOFF_EXPIRED =
  "The person did not answer the approval card in time. Nothing moved. Say in this channel that the step on their own computer still needs their approval, and continue with the other parts here.";

export function computerHandoffCardSpec(name: string): UiBlockSpec | null {
  return normalizeUiBlockSpec({
    type: "confirm",
    title: sourceText("status.agent.computerHandoff.title", {
      name: name.replace(/\s+/gu, " ").trim().slice(0, MAX_NAME_LENGTH),
    }),
    preview: sourceText("status.agent.computerHandoff.preview"),
    actions: [
      {
        id: COMPUTER_WORK_HERE_ACTION_ID,
        label: sourceText("status.agent.computerHandoff.workHere"),
        style: "primary",
      },
      { id: COMPUTER_HANDOFF_ACTION_ID, label: sourceText("status.agent.computerHandoff.approve") },
      { id: "stay", label: sourceText("status.agent.computerHandoff.stay") },
    ],
  });
}
