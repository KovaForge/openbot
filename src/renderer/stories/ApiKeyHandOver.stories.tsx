import { type ConversationUiBlock, UI_API_KEY_SCOPE_FIELD_ID, type UiBlockState } from "@openbot/contracts/ui-blocks";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { UiBlockPrompt } from "../src/features/conversation/UiBlockPrompt";

const meta = {
  title: "Conversation/ApiKeyHandOver",
  parameters: { a11y: { test: "error" } },
  decorators: [
    (Story) => (
      <main class="foundation-story">
        <Story />
      </main>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function card(state: UiBlockState): ConversationUiBlock {
  return {
    blockId: "block-handover",
    version: 1,
    state,
    apiKey: true,
    handOver: true,
    spec: {
      type: "form",
      title: "Token for the DNS change",
      submit: "Submit",
      fields: [
        { id: "key", kind: "text", label: "EXAMPLE_DNS_TOKEN", required: true, secret: true },
        {
          id: UI_API_KEY_SCOPE_FIELD_ID,
          kind: "segmented",
          label: "Save for",
          options: ["All agents (Vault)", "Only this agent"],
          value: "All agents (Vault)",
        },
      ],
    },
  };
}

function Card(props: { state: UiBlockState }) {
  return (
    <UiBlockPrompt
      block={card(props.state)}
      agents={[]}
      onSelectAgent={() => {}}
      onOpenLink={() => {}}
      onAnswer={() => Promise.resolve(true)}
    />
  );
}

export const Waiting: Story = { render: () => <Card state={{ status: "pending" }} /> };

export const HandedToAgent: Story = {
  render: () => <Card state={{ status: "closed", outcome: "Handed to Vladislava Kova" }} />,
};

export const ClosedByAgent: Story = {
  render: () => <Card state={{ status: "closed", outcome: "Closed by Vladislava Kova: Done another way" }} />,
};

export const ClosedBySave: Story = {
  render: () => <Card state={{ status: "closed", outcome: "Saved to Vault: EXAMPLE_DNS_TOKEN" }} />,
};
