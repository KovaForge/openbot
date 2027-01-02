import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentAccessLevel,
  type AgentSummary,
  agentAccessRank,
  type BoardCardStatus,
  type Channel,
  type ChannelDraft,
  type ChannelMessage,
  type ChannelRoutine,
  type ChannelTask,
  type CreateBoardCardInput,
  type CreateChannelRoutineInput,
  type DeleteChannelRoutineInput,
  isReleasedRoutineSchedule,
  MAX_BOARD_DESCRIPTION,
  MAX_BOARD_TAG,
  MAX_BOARD_TAGS,
  MAX_BOARD_TITLE,
  type UpdateChannelRoutineInput,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isBoolean, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { RoutineInputError } from "@openbot/team-client/routine-schedule";
import { Effect } from "effect";
import type { OutsideWorkAccess } from "./agent/outside-work-marks";
import {
  type RoutineToolTimezonePlace,
  routineSavedByTool,
  routineToolActive,
  routineToolArguments,
  routineToolId,
  routineToolInstruction,
  routineToolName,
  routineToolPolicies,
  routineToolSchedule,
  routineToolString,
} from "./agent/routine-tools";
import type { ChannelBoardUpdateAccess, ServiceUpdateBoardCardInput } from "./channel-board-service";
import type { ChannelModelFamilyAvailability } from "./channel-model-families";

const ROUTINE_TOOLS: ReadonlySet<string> = new Set([
  "channel_list_routines",
  "channel_create_routine",
  "channel_update_routine",
  "channel_delete_routine",
]);

const BOARD_TOOLS: ReadonlySet<string> = new Set([
  "channel_board_status",
  "channel_board_create",
  "channel_board_update",
]);

export const CHANNEL_MANAGEMENT_TOOLS: ReadonlySet<string> = new Set([
  "channel_add_member",
  "channel_remove_member",
  "channel_set_instructions",
  ...ROUTINE_TOOLS,
]);

export function isChannelRoutineTool(tool: string): boolean {
  return ROUTINE_TOOLS.has(tool);
}

export function isChannelBoardTool(tool: string): boolean {
  return BOARD_TOOLS.has(tool);
}

export const PERSON_REQUEST_REQUIRED =
  "Only a person's request in this channel can change its members, instructions or routines. This task started from a routine run or from an agent.";

export const PERSON_CANCEL_REQUIRED =
  "Only a person's request in this channel can cancel a run. This task started from a routine run or from an agent.";

export interface ChannelRoutineToolPort {
  list(channelId: string): ChannelRoutine[];
  create(input: CreateChannelRoutineInput, access: OutsideWorkAccess): ChannelRoutine;
  update(input: UpdateChannelRoutineInput, access: OutsideWorkAccess): ChannelRoutine;
  delete(input: DeleteChannelRoutineInput): void;
  timezone(): string;
}

export interface ChannelBoardToolCard {
  id: string;
  parentId: string | null;
  title: string;
  description: string;
  status: BoardCardStatus;
  released: boolean;
  tags: string[];
  startAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
  external?: boolean;
}

export interface ChannelBoardToolPort {
  status(channelId: string): {
    requireMixedModelFamilies: boolean;
    modelFamilies: ChannelModelFamilyAvailability;
    cards: ChannelBoardToolCard[];
  };
  create(
    input: CreateBoardCardInput & { channelId: string },
    actor: { personId: string; name: string },
  ): Effect.Effect<ChannelBoardToolCard, unknown>;
  update(
    channelId: string,
    input: ServiceUpdateBoardCardInput,
    actor: { personId: string; name: string },
    access?: ChannelBoardUpdateAccess,
  ): Effect.Effect<ChannelBoardToolCard, unknown>;
  canLeadCloseStopped(channelId: string, cardId: string, agentId: string): boolean;
  closeStoppedForLead(
    channelId: string,
    cardId: string,
    agentId: string,
    actor: { personId: string; name: string },
  ): Effect.Effect<ChannelBoardToolCard, unknown>;
}

export type ChannelChangeNote = (agent: string, person: string) => string;

export function channelRequester(
  task: ChannelTask,
  tasks: readonly ChannelTask[],
  message: (messageId: string) => ChannelMessage | null,
): { id: string; name: string } | null {
  const root = tasks.find((item) => item.id === task.rootTaskId);
  return requestPerson(root ? message(root.requestMessageId) : null);
}

export function requestPerson(request: ChannelMessage | null): { id: string; name: string } | null {
  if (
    request?.author.kind !== "member" ||
    request.author.id.startsWith("routine:") ||
    request.author.id.startsWith("agent:") ||
    request.author.id.startsWith("outside-board:")
  )
    return null;
  return { id: request.author.id, name: request.author.name };
}

export function channelTaskLineage(task: ChannelTask, tasks: readonly ChannelTask[]): ChannelTask[] {
  const lineage = new Map<string, ChannelTask>();
  for (let item: ChannelTask | undefined = task; item && !lineage.has(item.id); ) {
    lineage.set(item.id, item);
    const parentId: string | null = item.parentTaskId;
    item = parentId ? tasks.find((candidate) => candidate.id === parentId) : undefined;
  }
  return [...lineage.values()];
}

export function channelWorkOwners(task: ChannelTask, tasks: readonly ChannelTask[]): Set<string> {
  return new Set(channelTaskLineage(task, tasks).flatMap((item) => (item.ownerAgentId ? [item.ownerAgentId] : [])));
}

export function channelDraftChange(
  channel: Channel,
  tool: string,
  args: DynamicRecord,
  callerAgentId: string,
  agents: readonly AgentSummary[],
  access: { level(agentId: string): AgentAccessLevel },
  workOwners: ReadonlySet<string>,
): { draft: ChannelDraft; note: ChannelChangeNote } {
  const draft: ChannelDraft = {
    name: channel.name,
    title: channel.title,
    instructions: channel.instructions,
    members: channel.members,
    leadAgentId: channel.leadAgentId,
  };
  if (tool === "channel_set_instructions") {
    if (!isString(args.instructions) || args.instructions.length > INPUT_LIMITS.agentDescription)
      throw new Error(`Provide instructions of at most ${INPUT_LIMITS.agentDescription} characters.`);
    return {
      draft: { ...draft, instructions: args.instructions },
      note: (agent, person) => sourceText("status.agent.channelInstructionsChanged", { agent, person }),
    };
  }
  if (!isString(args.agentId) || !args.agentId) throw new Error("Provide the agentId of the member.");
  const agentId = args.agentId;
  const member = channel.members.some((item) => item.agentId === agentId);
  const name = agents.find((agent) => agent.id === agentId)?.name ?? agentId;
  if (tool === "channel_add_member") {
    if (member) throw new Error(`${name} is already a member of this channel.`);
    if (!agents.some((agent) => agent.id === agentId))
      throw new Error("No agent has that id. Get the id from openbot.list_agents.");
    if (agentAccessRank(access.level(agentId)) < agentAccessRank("chat"))
      throw new Error(`The person who asked cannot chat with ${name}, so it stays out.`);
    if (channel.members.length >= INPUT_LIMITS.hostAgents)
      throw new Error(`A channel has at most ${INPUT_LIMITS.hostAgents} members.`);
    return {
      draft: { ...draft, members: [...channel.members, { agentId }] },
      note: (agent, person) => sourceText("status.agent.channelMemberAdded", { agent, member: name, person }),
    };
  }
  if (tool !== "channel_remove_member") throw new Error("Unknown channel tool.");
  if (!member || access.level(agentId) === "none") throw new Error(`${name} is not a member of this channel.`);
  if (agentId === callerAgentId) throw new Error("You cannot remove yourself. Ask a person to do it.");
  if (workOwners.has(agentId))
    throw new Error(`${name} owns the work that this task is part of. Ask a person to remove ${name} after it ends.`);
  return {
    draft: {
      ...draft,
      members: channel.members.filter((item) => item.agentId !== agentId),
      leadAgentId: channel.leadAgentId === agentId ? null : channel.leadAgentId,
    },
    note: (agent, person) => sourceText("status.agent.channelMemberRemoved", { agent, member: name, person }),
  };
}

export function channelRoutineTool(
  routines: ChannelRoutineToolPort,
  channelId: string,
  tool: string,
  value: unknown,
  remotePerson: boolean,
  outsideWork: () => boolean,
): { result: unknown; note?: ChannelChangeNote } {
  const all = routines.list(channelId);
  const visible = remotePerson ? all.filter((routine) => isReleasedRoutineSchedule(routine.trigger.schedule)) : all;
  const schedule = (input: unknown, timezonePlace: RoutineToolTimezonePlace) => {
    const parsed = routineToolSchedule(input, timezonePlace);
    if (remotePerson && !isReleasedRoutineSchedule(parsed))
      throw new RoutineInputError(
        "The person who asked uses OpenBot on another computer, which cannot show a one-time channel routine. Use a repeating schedule.",
      );
    return parsed;
  };
  if (tool === "channel_list_routines") {
    routineToolArguments(value, ["channelId"]);
    return { result: { routines: visible } };
  }
  if (tool === "channel_create_routine") {
    const args = routineToolArguments(value, [
      "channelId",
      "name",
      "instruction",
      "schedule",
      "active",
      "timezone",
      "limitPolicy",
      "missedPolicy",
    ]);
    const active = routineToolActive(args.active ?? true);
    const name = routineToolName(args);
    requireFreeName(all, name);
    const routine = routines.create(
      {
        channelId,
        name,
        instruction: routineToolInstruction(args),
        active,
        timezone:
          args.timezone === undefined
            ? routines.timezone()
            : routineToolString(args.timezone, "timezone", 128, "A routine timezone is required."),
        schedule: schedule(args.schedule, "beside-schedule"),
        ...routineToolPolicies(args),
      },
      { outsideWork: outsideWork() },
    );
    return {
      result: routineSavedByTool(routine, args),
      note: (agent, person) =>
        sourceText("status.agent.channelRoutineCreated", { agent, routine: routine.name, person }),
    };
  }
  const args = routineToolArguments(
    value,
    tool === "channel_update_routine"
      ? ["channelId", "routineId", "name", "instruction", "schedule", "active", "limitPolicy", "missedPolicy"]
      : ["channelId", "routineId"],
  );
  const routineId = routineToolId(args);
  const current = visible.find((routine) => routine.id === routineId);
  if (!current)
    throw new RoutineInputError(
      `This channel has no scheduled routine with routineId ${routineId}. Call channel_list_routines.`,
    );
  if (tool === "channel_delete_routine") {
    routines.delete({ channelId, routineId });
    return {
      result: { deleted: true, routineId },
      note: (agent, person) =>
        sourceText("status.agent.channelRoutineDeleted", { agent, routine: current.name, person }),
    };
  }
  if (tool !== "channel_update_routine") throw new Error("Unknown channel tool.");
  const input: UpdateChannelRoutineInput = { channelId, routineId, ...routineToolPolicies(args) };
  if (args.name !== undefined) {
    input.name = routineToolName(args);
    if (input.name.trim().toLowerCase() !== current.name.trim().toLowerCase()) requireFreeName(all, input.name);
  }
  if (args.instruction !== undefined) input.instruction = routineToolInstruction(args);
  if (args.active !== undefined) {
    input.active = routineToolActive(args.active);
  }
  if (args.schedule !== undefined) input.schedule = schedule(args.schedule, "saved-on-routine");
  if (Object.keys(input).length === 2) throw new RoutineInputError("At least one routine update is required.");
  const routine = routines.update(input, { outsideWork: outsideWork() });
  return {
    result: routineSavedByTool(routine, args),
    note: (agent, person) => sourceText("status.agent.channelRoutineUpdated", { agent, routine: routine.name, person }),
  };
}

function requireFreeName(routines: readonly ChannelRoutine[], name: string): void {
  const key = name.trim().toLowerCase();
  const existing = routines.find((routine) => routine.name.trim().toLowerCase() === key);
  if (existing)
    throw new RoutineInputError(
      `Routine "${existing.name}" already exists with routineId ${existing.id}. Call channel_update_routine to change it instead of creating another.`,
    );
}

function parseBoardTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_BOARD_TAGS)
    throw new Error(`tags must be an array of at most ${MAX_BOARD_TAGS} strings.`);
  return value.map((item) => {
    if (!isString(item) || !item.trim() || item.length > MAX_BOARD_TAG)
      throw new Error(`Each tag must be a non-empty string of at most ${MAX_BOARD_TAG} characters.`);
    return item.trim();
  });
}

function parseBoardTimestamp(value: unknown, field: "startAt" | "dueAt"): string {
  if (!isString(value) || !value.trim() || value.length > 64 || Number.isNaN(Date.parse(value)))
    throw new Error(`${field} must be a valid ISO timestamp.`);
  return value.trim();
}

function unwrapBoardError(error: unknown): Error {
  const cause = error instanceof Error && !error.message && error.cause !== undefined ? error.cause : error;
  return cause instanceof Error ? cause : new Error(String(cause));
}

export function channelBoardTool(
  board: ChannelBoardToolPort,
  channelId: string,
  tool: string,
  value: unknown,
  actor: { personId: string; name: string },
  access?: ChannelBoardUpdateAccess,
): Effect.Effect<unknown, Error> {
  if (tool === "channel_board_status") {
    return Effect.try({
      try: () => {
        routineToolArguments(value, []);
        return board.status(channelId);
      },
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    });
  }
  if (tool === "channel_board_create") {
    return Effect.try({
      try: () => {
        const args = routineToolArguments(value, ["title", "description", "tags", "released", "startAt", "dueAt"]);
        const title = routineToolString(args.title, "title", MAX_BOARD_TITLE, "A Board card title is required.");
        const description =
          args.description === undefined
            ? ""
            : isString(args.description) && args.description.length <= MAX_BOARD_DESCRIPTION
              ? args.description
              : (() => {
                  throw new Error(`description must be at most ${MAX_BOARD_DESCRIPTION} characters.`);
                })();
        const released = args.released ?? false;
        if (!isBoolean(released)) throw new Error("released must be a boolean.");
        const startAt =
          args.startAt === undefined || args.startAt === null ? null : parseBoardTimestamp(args.startAt, "startAt");
        const dueAt = args.dueAt === undefined || args.dueAt === null ? null : parseBoardTimestamp(args.dueAt, "dueAt");
        const tags = args.tags === undefined ? undefined : parseBoardTags(args.tags);
        return { title, description, channelId, released, startAt, dueAt, ...(tags === undefined ? {} : { tags }) };
      },
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    }).pipe(Effect.flatMap((input) => board.create(input, actor).pipe(Effect.mapError(unwrapBoardError))));
  }
  if (tool !== "channel_board_update") return Effect.fail(new Error("Unknown channel board tool."));
  return Effect.try({
    try: () => {
      const args = routineToolArguments(value, [
        "cardId",
        "title",
        "description",
        "tags",
        "released",
        "startAt",
        "dueAt",
        "completed",
      ]);
      const cardId = routineToolString(args.cardId, "cardId", INPUT_LIMITS.identifier, "cardId is required.");
      const input: ServiceUpdateBoardCardInput = { cardId };
      if (args.title !== undefined)
        input.title = routineToolString(args.title, "title", MAX_BOARD_TITLE, "A Board card title is required.");
      if (args.description !== undefined) {
        if (!isString(args.description) || args.description.length > MAX_BOARD_DESCRIPTION)
          throw new Error(`description must be at most ${MAX_BOARD_DESCRIPTION} characters.`);
        input.description = args.description;
      }
      if (args.tags !== undefined) input.tags = parseBoardTags(args.tags);
      if (args.released !== undefined) {
        if (!isBoolean(args.released)) throw new Error("released must be a boolean.");
        input.released = args.released;
      }
      if (args.startAt !== undefined)
        input.startAt = args.startAt === null ? null : parseBoardTimestamp(args.startAt, "startAt");
      if (args.dueAt !== undefined) input.dueAt = args.dueAt === null ? null : parseBoardTimestamp(args.dueAt, "dueAt");
      if (args.completed !== undefined) {
        if (!isBoolean(args.completed)) throw new Error("completed must be a boolean.");
        input.completed = args.completed;
      }
      if (Object.keys(input).length === 1) throw new Error("At least one Board card update is required.");
      return input;
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  }).pipe(
    Effect.flatMap((input) => board.update(channelId, input, actor, access).pipe(Effect.mapError(unwrapBoardError))),
  );
}
