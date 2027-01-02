import type { ConversationQuestionPrompt } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { shownCardText, skippedFormLine } from "./finish-check";

const questions: ConversationQuestionPrompt["questions"] = [
  { id: "plan", header: "Plan", question: "Which plan?", isSecret: false, options: null },
];
const card = (resolution: NonNullable<ConversationQuestionPrompt["resolution"]>) => ({
  questionPrompt: { requestId: 1, questions, resolution },
});

describe("a question card that the agent closed", () => {
  it("is not something that the user skipped or dismissed", () => {
    const closed = card({ status: "cancelled", closedNote: "Closed by Coder: Done another way" });
    expect(skippedFormLine(closed)).toBeNull();
    expect(shownCardText(closed)).toBeNull();
  });

  it("stays apart from a card that the user closed", () => {
    const dismissed = card({ status: "cancelled" });
    expect(skippedFormLine(dismissed)).toBe('question "Plan"');
    expect(shownCardText(dismissed)).toContain("The user closed it without an answer.");
  });
});
