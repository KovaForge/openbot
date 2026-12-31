import type { ConversationMessage } from "@openbot/contracts/ipc";
import { type RowSource, rowSource } from "../blood-chat/transcript";

export function missionRow(message: ConversationMessage): RowSource {
  const prompt = message.questionPrompt;
  const row = rowSource({ ...message, attachments: undefined, voiceRecording: undefined, questionPrompt: undefined });
  if (!prompt) return row;
  const asked = prompt.questions.map((question) => question.question).filter((text) => !row.text.includes(text));
  const note = prompt.resolution ? "_Question closed._" : "_Answer it under Needs you._";
  return { ...row, text: [row.text, ...asked, note].filter(Boolean).join("\n\n") };
}
