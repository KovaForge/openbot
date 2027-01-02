import type { ChangeMarkerActions } from "@openbot/ui/features/conversation/ChatActionMarker";
import { createMemo } from "solid-js";
import { serverCanAdminister } from "../servers/server-capabilities";
import { agentInstructionsCalls } from "./agent-folders-port";
import type { ConversationProps } from "./conversation-types";
import { agentSkillsMode } from "./installed-skills-source";
import { chatRoutineRequests, showRoutineRequest } from "./routine-requests";

export function createChangeMarkerActions(
  props: Pick<ConversationProps, "server" | "runtime" | "threads" | "availableRoutineIds" | "routines">,
  channel: boolean,
  open: {
    skill: (skill: { skillId: string }) => void;
    instructions: (agentId: string) => void;
    routine: (routine: { routineId: string; name: string }) => void;
  },
): ChangeMarkerActions {
  const localInstructions = agentInstructionsCalls();
  const webInstructionsApi = createMemo(() => props.runtime?.agentInstructions);
  const instructionsServerId = createMemo(() => {
    if (props.runtime) return webInstructionsApi() ? props.server?.id : undefined;
    return props.server?.kind === "remote" && serverCanAdminister(props.server, "agent-instructions-v1")
      ? props.server.id
      : undefined;
  });
  const instructions = createMemo(() => {
    if (!props.runtime && props.server?.kind === "local") return localInstructions;
    const serverId = instructionsServerId();
    return serverId === undefined ? undefined : agentInstructionsCalls(serverId, webInstructionsApi());
  });
  return {
    hasRoutine: (marker) => "routineId" in marker && props.availableRoutineIds?.includes(marker.routineId) === true,
    onOpenRoutine: channel ? undefined : open.routine,
    get routineCard() {
      const card = channel ? undefined : props.threads?.routineCard;
      if (!card) return undefined;
      return (run: Parameters<typeof card>[0]) => {
        const controls = card(run);
        const request = chatRoutineRequests(props.threads, props.routines).find(
          (entry) => entry.routineId === run.routineId,
        );
        // A run that waits in the main chat is answered there. Its thread stays in the row's menu.
        return request && controls.request
          ? { ...controls, answerInChat: () => showRoutineRequest(request.taskId) }
          : controls;
      };
    },
    get onOpenSkill() {
      return agentSkillsMode(props.server, props.runtime) === "hidden" ? undefined : open.skill;
    },
    get instructions() {
      return instructions();
    },
    get onOpenInstructions() {
      return channel || !instructions() ? undefined : open.instructions;
    },
  };
}
