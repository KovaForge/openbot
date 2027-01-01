import type { RoutineFields } from "@openbot/contracts/ipc";
import type { ConversationThreads, RoutineRequest } from "./conversation-types";

/**
 * The routine requests that the main chat answers itself: questions and cards, and command or file approvals, of
 * routines that report in the chat. Permission approvals can be payments with their own card, so those, and routines
 * that run in their own thread, stay in the thread.
 */
export function chatRoutineRequests(
  threads: ConversationThreads | undefined,
  routines: readonly Pick<RoutineFields, "id" | "runIn">[] | undefined,
): RoutineRequest[] {
  return (threads?.routineRequests ?? []).filter((request) => {
    const routine = routines?.find((candidate) => candidate.id === request.routineId);
    if (!routine || routine.runIn === "thread") return false;
    return request.prompt !== undefined || request.approval?.kind !== "permissions";
  });
}

export function showRoutineRequest(taskId: string): void {
  document
    .querySelector(`[data-routine-request="${CSS.escape(taskId)}"]`)
    ?.scrollIntoView({ block: "center", behavior: "smooth" });
}
