import type { AgentStatus } from "@openbot/contracts/ipc";

export function isComposerSendReady(input: {
  phase: AgentStatus["phase"];
  hasTarget: boolean;
  providerUpdateRequired: boolean;
}): boolean {
  if (input.providerUpdateRequired) return false;
  return input.phase === "ready" || (input.hasTarget && (input.phase === "starting" || input.phase === "restarting"));
}

export function isComposerSendDisabled(input: {
  sendReady: boolean;
  attachmentBusy: boolean;
  uploadFailed: boolean;
  submitting: boolean;
  providerUpdateRequired: boolean;
  threadVoiceBusy: boolean;
  voicePhase: string;
  readOnly?: boolean | undefined;
}): boolean {
  return (
    Boolean(input.readOnly) ||
    input.attachmentBusy ||
    input.uploadFailed ||
    input.submitting ||
    !input.sendReady ||
    input.providerUpdateRequired ||
    input.threadVoiceBusy ||
    input.voicePhase === "preparing" ||
    input.voicePhase === "requesting" ||
    input.voicePhase === "transcribing"
  );
}
