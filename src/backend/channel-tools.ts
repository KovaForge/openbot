import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { MAX_BOARD_DESCRIPTION, MAX_BOARD_TAG, MAX_BOARD_TAGS, MAX_BOARD_TITLE } from "@openbot/contracts/ipc";
import { z } from "zod";
import { channelHistoryScopeShape } from "./channel-history-scope";
import { CHANNEL_REPLY_CHARACTERS, CHANNEL_REPLY_LIMIT } from "./channel-replies";
import {
  advertisedRoutineScheduleZodSchema,
  routineInstructionZodSchema,
  routineLimitPolicyZodSchema,
  routineMissedPolicyUpdateZodSchema,
  routineMissedPolicyZodSchema,
  routineScheduleZodSchema,
} from "./routine-tool-schema";

const handoff = {
  recipientAgentId: z.string(),
  task: z.string().min(1).max(INPUT_LIMITS.messageText),
  expectedResult: z.string().min(1).max(INPUT_LIMITS.messageText),
  sourceMessageIds: z.array(z.string()).min(1),
  resources: z
    .array(z.string())
    .describe('Optional locks: "browser" or "workspace:<abs path>" to serialize overlapping tasks.')
    .optional(),
  dependencies: z.array(z.string()).optional(),
};

const PERSON_ONLY = "This channel only; person-started tasks only.";

const ROUTINE_PERSON_ONLY =
  "It changes only the target channel, and only for a person's request (in that channel task, or from a direct chat with channelId from openbot.list_channels), not a routine run or an agent message.";

const ROUTINE_CHANNEL_ID = z
  .string()
  .trim()
  .min(1)
  .max(INPUT_LIMITS.identifier)
  .describe("Optional inside a channel task. Required from a direct chat (use an id from openbot.list_channels).")
  .optional();

export const channelStopToolShape = {
  channelId: z.string().trim().min(1).max(INPUT_LIMITS.identifier).describe("Channel id from openbot.list_channels."),
  taskId: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.identifier)
    .describe("Task id of the active channel run to stop. Omit to list active runs in the channel.")
    .optional(),
};

export const channelStopToolSchema = z.strictObject(channelStopToolShape);

export const CHANNEL_TOOL_DEFINITIONS: readonly {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  advertisedSchema?: z.ZodType;
}[] = [
  {
    name: "channel_history",
    description:
      "Read earlier channel messages newest-first (filter via after/before/taskIds/excludeTaskIds; page via olderCursor as beforeSequence). Read-only.",
    shape: {
      beforeSequence: z.number().int().min(0).optional(),
      attachmentId: z.string().optional(),
      messageId: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      ...channelHistoryScopeShape,
    },
  },
  {
    name: "channel_assign",
    description:
      "Delegate a channel subtask to another member (you remain owner and integrate results; end turn to wait). Channel tasks only.",
    shape: { ...handoff, replacesTaskIds: z.array(z.string()).optional() },
  },
  {
    name: "channel_transfer",
    description: "Transfer this whole channel task to another member and end your turn.",
    shape: handoff,
  },
  {
    name: "channel_result",
    description: "Publish final task result once in the shared chat and end your turn.",
    shape: { text: z.string().min(1).max(INPUT_LIMITS.messageText) },
  },
  {
    name: "channel_reply",
    description: `Short reply to another channel member to ask/clarify/correct (grants 1 turn; end turn to wait; max ${CHANNEL_REPLY_LIMIT} per request; no ack-only replies).`,
    shape: {
      messageId: z.string().min(1).max(INPUT_LIMITS.identifier),
      text: z.string().min(1).max(CHANNEL_REPLY_CHARACTERS),
    },
  },
  {
    name: "channel_cancel",
    description: `Cancel another channel run you own by taskId (stops queued/running subtasks). ${PERSON_ONLY}`,
    shape: { taskId: z.string().min(1).max(INPUT_LIMITS.identifier) },
  },
  {
    name: "channel_stop",
    description:
      "Pause an active run in a channel from a direct chat on a person's request (reuses the channel Stop control so Continue still works; does not cancel). Pass channelId (from openbot.list_channels) and optional taskId. Omit taskId (or pass an unknown taskId) to stop nothing and list up to 10 active stoppable runs in that channel. Only for a person's own direct message when they can access the channel and you are a member; refused for routine runs, agent turns, hidden triggers, relayed approvals, and finished runs.",
    shape: channelStopToolShape,
  },
  {
    name: "channel_remember",
    description: `Save one durable channel fact (<= ${INPUT_LIMITS.agentMemoryText} chars; immediate).`,
    shape: {
      text: z.string().min(1).max(INPUT_LIMITS.agentMemoryText),
      forgetMemoryIds: z
        .array(z.string().min(1).max(INPUT_LIMITS.identifier))
        .max(INPUT_LIMITS.channelMemories)
        .optional(),
    },
  },
  {
    name: "channel_forget_memory",
    description: "Delete one saved channel memory by memoryId when asked.",
    shape: { memoryId: z.string().max(INPUT_LIMITS.agentMemoryText).optional() },
  },
  {
    name: "channel_add_member",
    description: `Add an agent (id from list_agents) to this channel when asked. ${PERSON_ONLY}`,
    shape: { agentId: z.string().min(1).max(INPUT_LIMITS.identifier) },
  },
  {
    name: "channel_remove_member",
    description: `Remove another agent from this channel when asked (stops its open tasks). ${PERSON_ONLY}`,
    shape: { agentId: z.string().min(1).max(INPUT_LIMITS.identifier) },
  },
  {
    name: "channel_set_instructions",
    description: `Replace channel instructions (empty clears). ${PERSON_ONLY}`,
    shape: { instructions: z.string().max(INPUT_LIMITS.agentDescription) },
  },
  {
    name: "channel_list_routines",
    description: `List the scheduled routines of this channel (or channelId from openbot.list_channels in a direct chat) before changing/deleting. ${ROUTINE_PERSON_ONLY}`,
    shape: {
      channelId: ROUTINE_CHANNEL_ID,
    },
  },
  {
    name: "channel_create_routine",
    description: `Create an active scheduled routine for the target channel (server timezone by default; >=3 min). ${ROUTINE_PERSON_ONLY}`,
    shape: {
      channelId: ROUTINE_CHANNEL_ID,
      name: z.string().min(1).max(INPUT_LIMITS.routineName),
      instruction: routineInstructionZodSchema,
      schedule: routineScheduleZodSchema,
      active: z.boolean().optional(),
      timezone: z.string().min(1).max(128).describe("IANA timezone.").optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      missedPolicy: routineMissedPolicyZodSchema.optional(),
    },
    advertisedSchema: z.strictObject({
      name: z.string(),
      instruction: z.string().describe("Self-contained task."),
      schedule: advertisedRoutineScheduleZodSchema,
      active: z.boolean().optional(),
      timezone: z.string().optional().describe("IANA timezone."),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      missedPolicy: routineMissedPolicyZodSchema.optional(),
    }),
  },
  {
    name: "channel_update_routine",
    description: `Update, pause, or resume a target channel routine (omitted fields stay). ${ROUTINE_PERSON_ONLY}`,
    shape: {
      channelId: ROUTINE_CHANNEL_ID,
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier),
      name: z.string().min(1).max(INPUT_LIMITS.routineName).optional(),
      instruction: routineInstructionZodSchema.describe("New text").optional(),
      schedule: routineScheduleZodSchema.optional(),
      active: z.boolean().optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      missedPolicy: routineMissedPolicyUpdateZodSchema.optional(),
    },
    advertisedSchema: z.strictObject({
      routineId: z.string(),
      name: z.string().optional(),
      instruction: z.string().optional(),
      schedule: advertisedRoutineScheduleZodSchema.optional(),
      active: z.boolean().optional(),
      limitPolicy: routineLimitPolicyZodSchema.optional(),
      missedPolicy: routineMissedPolicyUpdateZodSchema.optional(),
    }),
  },
  {
    name: "channel_delete_routine",
    description: `Delete a scheduled routine of the target channel. ${ROUTINE_PERSON_ONLY}`,
    shape: {
      channelId: ROUTINE_CHANNEL_ID,
      routineId: z.string().min(1).max(INPUT_LIMITS.identifier),
    },
  },
  {
    name: "channel_board_status",
    description:
      "Read this channel's mixed-model-family setting, currently available model families across members, and non-cancelled Board cards for this channel. Works in person tasks and routine runs.",
    shape: {},
  },
  {
    name: "channel_board_create",
    description:
      "Create a Board card in this channel. Defaults to unreleased Backlog (released: false) with no start time until released. Omit or pass null for startAt to leave Backlog cards unscheduled and auto-schedule on release. Tag deferred single-family tasks with awaiting-mixed-models. Person tasks may pass released: true; scheduled routine runs may only create unreleased Backlog cards (released must be false or omitted). Agent-initiated tasks cannot create cards.",
    shape: {
      title: z.string().min(1).max(MAX_BOARD_TITLE),
      description: z.string().max(MAX_BOARD_DESCRIPTION).optional(),
      tags: z.array(z.string().min(1).max(MAX_BOARD_TAG)).max(MAX_BOARD_TAGS).optional(),
      released: z.boolean().optional(),
      startAt: z.string().min(1).max(64).nullable().optional(),
      dueAt: z.string().min(1).max(64).nullable().optional(),
    },
  },
  {
    name: "channel_board_update",
    description:
      "Update an unreleased Backlog card in this channel, or pass completed: true to mark an unreleased Backlog or not-yet-dispatched Scheduled card done (scheduled cards need a person turn or lead routine; outside cards need a local person turn). The channel lead may also pass only completed: true on a channel-stopped card with nothing running, which cancels its stopped tasks. Rejects other channels, other dispatched cards, and routine releases.",
    shape: {
      cardId: z.string().min(1).max(INPUT_LIMITS.identifier),
      title: z.string().min(1).max(MAX_BOARD_TITLE).optional(),
      description: z.string().max(MAX_BOARD_DESCRIPTION).optional(),
      tags: z.array(z.string().min(1).max(MAX_BOARD_TAG)).max(MAX_BOARD_TAGS).optional(),
      released: z.boolean().optional(),
      startAt: z.string().min(1).max(64).nullable().optional(),
      dueAt: z.string().min(1).max(64).nullable().optional(),
      completed: z.boolean().optional(),
    },
  },
];
