import type { ConversationUiBlock, UiBlockSpec } from "@openbot/contracts/ui-blocks";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import type { PromptAnswer } from "./conversation-types";
import { UiBlockPrompt } from "./UiBlockPrompt";

const spec: UiBlockSpec = {
  type: "form",
  title: "Deploy key",
  fields: [{ id: "key", kind: "text", label: "DEPLOY_TOKEN", required: true, secret: true }],
};
const block: ConversationUiBlock = {
  blockId: "block-1",
  spec,
  state: { status: "pending" },
  version: 1,
  handOver: true,
};

function show(shown: ConversationUiBlock, onAnswer: PromptAnswer) {
  return render(() => (
    <UiBlockPrompt block={shown} agents={[]} onSelectAgent={() => {}} onOpenLink={() => {}} onAnswer={onAnswer} />
  ));
}

describe("UiBlockPrompt hand-over", () => {
  it("hands the key job to the agent without the typed text, which is not an answer or a skip", async () => {
    const onAnswer = vi.fn<PromptAnswer>().mockResolvedValue(true);
    const { container } = show(block, onAnswer);
    const field = container.querySelector<HTMLInputElement>("input[type=password]");
    if (!field) throw new Error("the form has no key field");
    fireEvent.input(field, { target: { value: "typed-but-never-sent" } });
    fireEvent.click(screen.getByRole("button", { name: "Get it for me" }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    const [answers, options] = onAnswer.mock.calls[0] ?? [];
    expect(Object.values(answers ?? {}).flat()).toEqual([]);
    expect(options?.handOver).toBe(true);
    expect(options?.skipped).toBe(false);
    expect(await screen.findByText(/^Handed to/)).toBeVisible();
    expect(container.textContent).not.toContain("typed-but-never-sent");
  });

  it("offers no button on a card from a server without hand-over", () => {
    const { handOver: _, ...older } = block;
    show(older, vi.fn<PromptAnswer>());
    expect(screen.queryByRole("button", { name: "Get it for me" })).toBeNull();
  });
});
