import { AgentThreadView } from "@openbot/ui/features/conversation/threads/AgentThreadView";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import type { ConversationProps, RoutineRequest } from "./conversation-types";
import { RoutineRequestCards } from "./RoutineRequestCards";

const agent = {
  id: "agent-1",
  name: "Vladislava Kova",
  avatarSeed: "vladislava",
  title: "",
  time: "",
};

const request: RoutineRequest = {
  taskId: "task-1",
  routineId: "routine-1",
  agentId: agent.id,
  threadId: "thread-1",
  prompt: {
    type: "prompt",
    requestId: "request-1",
    agentId: agent.id,
    threadId: "thread-1",
    turnId: "turn-1",
    questions: [
      {
        id: "choice",
        header: "Next step",
        question: "Which card should I act on first?",
        options: [
          { label: "The game names", description: "Rename g007." },
          { label: "The password", description: "Walk through the change." },
        ],
        isSecret: false,
      },
    ],
  },
  approval: undefined,
  messages: [],
  load: () => {},
  answer: async () => true,
};

// The card reads only these parts of the chat.
const view = {
  threads: { routineRequests: [request] },
  routines: [{ id: "routine-1", name: "Needs You action cards", runIn: "chat" }],
  agents: [agent],
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: a story holds only the parts under review
} as unknown as ConversationProps;

const meta = { title: "Conversation/Routine chat", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;

type Story = StoryObj<typeof meta>;

export const QuestionInMainChat: Story = {
  render: () => (
    <div style={{ padding: "16px", "max-width": "760px" }}>
      <RoutineRequestCards view={view} onOpenLink={() => {}} />
    </div>
  ),
};

export const ThreadBar: Story = {
  render: () => {
    const [inThread, setInThread] = createSignal(false);
    const [draft, setDraft] = createSignal("");
    return (
      <div style={{ height: "100vh", display: "flex", "flex-direction": "column" }}>
        <AgentThreadView
          task={null}
          limit={1}
          // biome-ignore lint/nursery/noUnsafeTypeAssertion: a story agent holds only what the header reads
          agent={agent as never}
          agents={[]}
          messages={[]}
          draft={draft()}
          onDraftChange={setDraft}
          onSend={async () => true}
          onPreview={() => {}}
          onAttachmentAction={() => {}}
          onRespondApproval={async () => true}
          onStop={() => {}}
          onOpenLink={() => {}}
          routineReply={{
            name: "Needs You action cards",
            inThread: inThread(),
            onInThreadChange: setInThread,
            onGoMain: () => {},
          }}
        />
      </div>
    );
  },
};
