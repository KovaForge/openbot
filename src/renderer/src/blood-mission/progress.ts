import type { AgentEvent } from "@openbot/contracts/ipc";
import { cleanAgentMessageText } from "@openbot/team-client/agent-message-text";
import { shownTurnProgress } from "@openbot/team-client/turn-progress";

export function createProgress() {
  let turnId = "";
  let text = "";

  return {
    text: (): string => text,
    clear: (): void => {
      turnId = text = "";
    },
    onEvent(event: AgentEvent, threadId: string | null): boolean {
      if (event.type === "turn-progress") {
        if (event.threadId !== threadId) return false;
        const next = cleanAgentMessageText(shownTurnProgress(event).detail).trim().split("\n")[0] ?? "";
        if (!next || next === text) return false;
        turnId = event.turnId;
        text = next;
        return true;
      }
      if (event.type !== "turn-completed" || event.turnId !== turnId) return false;
      turnId = text = "";
      return true;
    },
  };
}
