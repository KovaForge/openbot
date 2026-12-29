import { ConversationHeader } from "@openbot/ui/features/conversation/ConversationHeader";
import type { ConversationModes } from "@openbot/ui/features/conversation/conversation-modes";
import { For } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENT, STORY_AGENT_STATUS, STORY_MODELS, storyRuntimeSettings } from "./fixtures";

const UNTIL = "2026-12-29T09:00:00.000Z";

const STATES: readonly { name: string; modes: ConversationModes; afterTurn?: boolean }[] = [
  { name: "Free reset", modes: { freeReset: { family: "google", until: UNTIL, restoring: false } } },
  { name: "Ending free reset", modes: { freeReset: { family: "google", until: UNTIL, restoring: true } } },
  {
    name: "Mixed models",
    modes: { mixedModels: { availableFamilies: ["anthropic", "google"], mixedAvailable: true, nextResetAt: null } },
  },
  {
    name: "One model family",
    modes: { mixedModels: { availableFamilies: ["google"], mixedAvailable: false, nextResetAt: UNTIL } },
  },
  {
    name: "Free reset with After this turn",
    modes: { freeReset: { family: "openai", until: UNTIL, restoring: false } },
    afterTurn: true,
  },
];

function HeaderModesStory(props: { width: number }) {
  return (
    <div
      style={{
        display: "grid",
        "grid-template-columns": "minmax(0, 1fr)",
        gap: "16px",
        padding: "16px",
        width: `${props.width}px`,
      }}
    >
      <For each={STATES}>
        {(state) => (
          <section>
            <p>{state.name}</p>
            <ConversationHeader
              agent={STORY_AGENT}
              modes={state.modes}
              pendingModel={state.afterTurn ? { running: "Sonnet", next: "Opus" } : undefined}
              onSettingsIntent={fn()}
              onOpenSettings={fn()}
              modelPicker={{
                provider: storyRuntimeSettings(STORY_AGENT).provider,
                value: STORY_AGENT.model,
                reasoningEffort: STORY_AGENT.reasoningEffort,
                modelOptions: STORY_MODELS,
                agentStatus: STORY_AGENT_STATUS,
                onChange: fn(),
                onReasoningEffortChange: fn(),
              }}
            />
          </section>
        )}
      </For>
    </div>
  );
}

const meta = {
  title: "Conversation/Header mode labels",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Wide: Story = { render: () => <HeaderModesStory width={900} /> };

export const Narrow: Story = { render: () => <HeaderModesStory width={340} /> };
