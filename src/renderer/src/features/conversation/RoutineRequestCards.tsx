import { UI_BLOCK_PREVIEW_EDIT_CAPABILITY } from "@openbot/contracts/team-protocol/ui-block-preview-edit-v1";
import { withWholePromptText } from "@openbot/team-client/runtime-attention";
import { toast } from "@openbot/ui";
import { CardAgent } from "@openbot/ui/features/conversation/CardAgent";
import { ApprovalCard } from "@openbot/ui/features/conversation/ConversationPrompts";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, For, Loading, Show } from "solid-js";
import { findPromptMessage } from "../../app-message-projection";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { QuestionPromptBubble, UiBlockPrompt } from "./conversation-cards";
import type { ConversationProps, PromptAnswerOptions, RoutineRequest } from "./conversation-types";
import { chatRoutineRequests } from "./routine-requests";
import "./routine-requests.css";

/** The cards of routine runs that wait for the person, shown in the main chat so that they are answered there. */
export function RoutineRequestCards(props: { view: ConversationProps; onOpenLink: (url: string) => void }) {
  const requests = createMemo(() => chatRoutineRequests(props.view.threads, props.view.routines));
  const taskIds = createMemo(() => requests().map((request) => request.taskId), {
    equals: (left, right) => left.join() === right?.join(),
  });
  const request = (taskId: string) => requests().find((entry) => entry.taskId === taskId);
  return (
    <For each={taskIds()}>
      {(taskId) => (
        <Show when={request(taskId)}>
          {(current) => <RoutineRequestCard view={props.view} request={current()} onOpenLink={props.onOpenLink} />}
        </Show>
      )}
    </For>
  );
}

function RoutineRequestCard(props: {
  view: ConversationProps;
  request: RoutineRequest;
  onOpenLink: (url: string) => void;
}): JSX.Element {
  const { t, errorMessage } = useText();
  const answerOptions = (): PromptAnswerOptions => ({
    onError: (error) => toast.error(errorMessage(error, t("uiBlock.error.answerFailed"))),
  });
  createEffect(
    () => props.request.taskId,
    () => props.request.load(),
  );
  const message = createMemo(() => {
    const prompt = props.request.prompt;
    return prompt && findPromptMessage(props.request.messages, prompt);
  });
  const name = () => props.view.routines?.find((routine) => routine.id === props.request.routineId)?.name ?? "";
  const answer = (answers: Record<string, string[]>, options?: PromptAnswerOptions) =>
    props.request.answer(answers, options ?? answerOptions());
  const respond = (decision: "accept" | "decline") =>
    props.view.threads?.side.thread(props.request.taskId)?.onRespondApproval(decision, answerOptions()) ??
    Promise.resolve(false);
  return (
    <div class="routine-request" data-routine-request={props.request.taskId} data-waiting-card="">
      <div class="routine-request-title">{t("conversation.threads.routine.asks", { name: name() })}</div>
      <CardAgent agent={props.view.agents.find((agent) => agent.id === props.request.agentId)}>
        <Loading>
          <Show keyed when={props.request.prompt}>
            {(prompt) => (
              // The card needs the run's messages, to tell a plain question from a form or a panel.
              <Show when={props.request.messages}>
                <Show
                  when={message()?.uiBlock}
                  fallback={
                    <QuestionPromptBubble
                      questions={withWholePromptText(prompt, message()?.questionPrompt?.questions).questions}
                      ignoresEarlyClicks
                      onSubmit={answer}
                      onOpenLink={props.onOpenLink}
                    />
                  }
                >
                  {(block) => (
                    <UiBlockPrompt
                      block={block()}
                      agents={props.view.agents}
                      threads={props.view.threads}
                      agentId={props.request.agentId}
                      onSelectAgent={props.view.onSelectAgent}
                      onOpenLink={props.onOpenLink}
                      onAnswer={answer}
                      canEditPreview={serverSupportsCapability(props.view.server, UI_BLOCK_PREVIEW_EDIT_CAPABILITY)}
                      answersAsMember={props.view.server?.kind === "remote" && props.view.server.role === "member"}
                    />
                  )}
                </Show>
              </Show>
            )}
          </Show>
          <Show keyed when={props.request.approval}>
            {(approval) => (
              <ApprovalCard
                approval={approval}
                agentName={props.view.agents.find((agent) => agent.id === props.request.agentId)?.name ?? ""}
                sending={false}
                onApprove={() => respond("accept")}
                onReject={() => respond("decline")}
                media={props.view.mediaApproval}
                wholeApproval={props.view.wholeApproval}
              />
            )}
          </Show>
        </Loading>
      </CardAgent>
    </div>
  );
}
