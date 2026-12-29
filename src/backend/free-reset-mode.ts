import { existsSync, readFileSync, renameSync } from "node:fs";
import {
  AGENT_BACKUP_MODEL_LIMIT,
  AGENT_PROVIDERS,
  AGENT_REASONING_EFFORTS,
  type AgentBackupModelChoice,
  type AgentBackupModels,
  type AgentModelChoice,
  type AgentModelOption,
  type AgentProviderId,
  type AgentReasoningEffort,
  type AgentSummary,
  type AgentUsageLimitReturn,
  defaultProviderModel,
  FREE_RESET_MODE_EXCLUDED_AGENTS_MAX,
  isAgentBackupModels,
  isAgentProvider,
  isAgentUsageLimitReturn,
  isProviderAccountId,
  isReasoningEffort,
  sameAgentModelChoice,
  withoutWorkflowBuilder,
} from "@openbot/contracts/ipc";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Semaphore } from "effect";
import { z } from "zod";
import { isEmptyStoredFile, writeJsonFileAtomically } from "./atomic-json-file";
import { modelFamilyOf } from "./channel-model-families";
import { isMissingFileError } from "./file-errors";
import type { ForkRoutineRun, RoutineDueSource } from "./routine-timer";

const logger = createOpenBotLogger("free-reset-mode");

export const FREE_RESET_FAMILIES = ["google", "anthropic", "openai"] as const;
export type FreeResetFamily = (typeof FREE_RESET_FAMILIES)[number];

export const FREE_RESET_STATE_FILE = "free-reset-mode.json";
export const FREE_RESET_MAX_DURATION_MS = 8 * 86_400_000;
const RESTORE_RETRY_DELAY_MS = 60_000;
const ISO_WITH_OFFSET_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u;

const FAMILY_DEFAULT_PROVIDERS: Record<FreeResetFamily, readonly AgentProviderId[]> = {
  google: ["antigravity"],
  anthropic: ["claude"],
  openai: ["codex"],
};

export interface FreeResetDefaultModel {
  provider: AgentProviderId;
  model: string;
  reasoningEffort?: AgentReasoningEffort | undefined;
}

export interface SavedAgentNormalSettings {
  provider: AgentProviderId;
  model: string;
  reasoningEffort: AgentReasoningEffort;
  fastMode: boolean | null;
  ultrafast: boolean | null;
  providerAccountId: string | null;
  pinnedAccountId: string | null;
  backupModels: AgentBackupModels | null;
  usageLimitReturn: AgentUsageLimitReturn | null;
}

export interface AppliedFreeResetSettings {
  provider: AgentProviderId;
  model: string;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId: string | null;
  backupModels: AgentBackupModels | null;
}

export interface StoredFreeResetAgent {
  agentId: string;
  name: string;
  saved: SavedAgentNormalSettings;
  applied: AppliedFreeResetSettings | null;
  excluded?: boolean;
  startError?: string;
  restoreError?: string;
}

export interface StoredFreeResetState {
  version: 1;
  phase: "idle" | "active" | "restoring";
  family: FreeResetFamily | null;
  startedAt: string | null;
  until: string | null;
  retryAfter: string | null;
  agents: StoredFreeResetAgent[];
}

interface PickedFamilyModel {
  provider: AgentProviderId;
  model: string;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId: string | null;
}

export interface FreeResetApplyInput {
  agentId: string;
  provider: AgentProviderId;
  model: string;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId: string | null;
  backupModels: AgentBackupModels | null;
}

export interface FreeResetRestoreInput extends FreeResetApplyInput {
  fastMode: boolean | null;
  ultrafast: boolean | null;
  pinnedAccountId: string | null;
  usageLimitReturn: AgentUsageLimitReturn | null;
}

export interface FreeResetModeHooks {
  listAgents(): AgentSummary[];
  excludedAgentIds?(): readonly string[];
  agentModels(choice: Pick<AgentModelChoice, "provider" | "providerAccountId">): AgentModelOption[];
  providerReady(provider: AgentProviderId): boolean;
  defaultModelForProvider?(provider: AgentProviderId, models: AgentModelOption[]): AgentModelOption | null;
  applyAgent(input: FreeResetApplyInput): Effect.Effect<AgentSummary, { readonly cause: unknown }>;
  restoreAgent(input: FreeResetRestoreInput): Effect.Effect<AgentSummary, { readonly cause: unknown }>;
  reconcileBoard(): void;
  changed?(): void;
  armTimer(): void;
  now?: () => Date;
  errorText?: (error: unknown) => string;
}

export interface FreeResetAgentStatus {
  agentId: string;
  name: string;
  normalModel: {
    provider: AgentProviderId;
    model: string;
    reasoningEffort: AgentReasoningEffort;
    providerAccountId: string | null;
  };
  freeResetModel: {
    provider: AgentProviderId;
    model: string;
    reasoningEffort: AgentReasoningEffort;
    providerAccountId: string | null;
  } | null;
  status: "active" | "unchanged" | "excluded" | "start-failed" | "restore-failed" | "person-changed" | "deleted";
  problem?: string;
}

export interface FreeResetActionResult {
  active: boolean;
  phase: "idle" | "active" | "restoring";
  family: FreeResetFamily | null;
  startedAt: string | null;
  until: string | null;
  excludedAgentIds: string[];
  agents: FreeResetAgentStatus[];
  note?: string;
}

const providerSchema = z
  .string()
  .refine(isAgentProvider, "Invalid provider.")
  .transform((value): AgentProviderId => {
    if (!isAgentProvider(value)) throw new Error("Invalid provider.");
    return value;
  });
const effortSchema = z
  .string()
  .refine(isReasoningEffort, "Invalid reasoning effort.")
  .transform((value): AgentReasoningEffort => {
    if (!isReasoningEffort(value)) throw new Error("Invalid reasoning effort.");
    return value;
  });
const accountSchema = z.string().refine(isProviderAccountId, "Invalid account id.").nullable();
const backupModelsSchema = z
  .unknown()
  .nullable()
  .refine((value): value is AgentBackupModels | null => value === null || isAgentBackupModels(value), {
    message: "Invalid backup models.",
  });
const usageLimitReturnSchema = z
  .unknown()
  .nullable()
  .refine((value): value is AgentUsageLimitReturn | null => value === null || isAgentUsageLimitReturn(value), {
    message: "Invalid usage limit return model.",
  });

const savedSettingsSchema = z
  .object({
    provider: providerSchema,
    model: z.string().min(1),
    reasoningEffort: effortSchema,
    fastMode: z.boolean().nullable(),
    ultrafast: z.boolean().nullable(),
    providerAccountId: accountSchema,
    pinnedAccountId: accountSchema,
    backupModels: backupModelsSchema,
    usageLimitReturn: usageLimitReturnSchema,
  })
  .strict();

const appliedSettingsSchema = z
  .object({
    provider: providerSchema,
    model: z.string().min(1),
    reasoningEffort: effortSchema,
    providerAccountId: accountSchema,
    backupModels: backupModelsSchema,
  })
  .strict();

const storedAgentSchema = z
  .object({
    agentId: z.string().min(1),
    name: z.string(),
    saved: savedSettingsSchema,
    applied: appliedSettingsSchema.nullable(),
    excluded: z.boolean().optional(),
    startError: z.string().optional(),
    restoreError: z.string().optional(),
  })
  .strict();

const storedStateSchema = z
  .object({
    version: z.literal(1),
    phase: z.enum(["idle", "active", "restoring"]),
    family: z.enum(FREE_RESET_FAMILIES).nullable(),
    startedAt: z.string().nullable(),
    until: z.string().nullable(),
    retryAfter: z.string().nullable(),
    agents: z.array(storedAgentSchema),
  })
  .strict();

export const freeResetModeToolSchema = z
  .object({
    action: z.enum(["start", "stop", "status", "set_excluded"]),
    family: z.enum(FREE_RESET_FAMILIES).optional(),
    until: z
      .string()
      .trim()
      .min(1)
      .describe("ISO time with explicit timezone offset (e.g. 2026-12-27T07:42:00+08:00 or Z). Required for start.")
      .optional(),
    defaultModel: z
      .object({
        provider: z.enum(AGENT_PROVIDERS),
        model: z.string().trim().min(1),
        reasoningEffort: z.enum(AGENT_REASONING_EFFORTS).optional(),
      })
      .strict()
      .optional(),
    excludedAgentIds: z
      .array(z.string().trim().min(1).max(128))
      .max(FREE_RESET_MODE_EXCLUDED_AGENTS_MAX)
      .describe(
        "Full list of agent IDs excluded from free-reset switching. Used by set_excluded; changes apply on the next start.",
      )
      .optional(),
  })
  .strict();

export type FreeResetModeToolInput = z.infer<typeof freeResetModeToolSchema>;

function idleState(): StoredFreeResetState {
  return {
    version: 1,
    phase: "idle",
    family: null,
    startedAt: null,
    until: null,
    retryAfter: null,
    agents: [],
  };
}

function modelChoiceOf(value: {
  provider: AgentProviderId;
  model: string;
  providerAccountId?: string | null | undefined;
}): AgentModelChoice {
  return {
    provider: value.provider,
    model: value.model,
    ...(value.providerAccountId ? { providerAccountId: value.providerAccountId } : {}),
  };
}

function backupChoiceEqual(a: AgentBackupModelChoice, b: AgentBackupModelChoice): boolean {
  return (
    sameAgentModelChoice(modelChoiceOf(a), modelChoiceOf(b)) &&
    (a.reasoningEffort ?? null) === (b.reasoningEffort ?? null)
  );
}

function sameBackupModels(a: AgentBackupModels | null, b: AgentBackupModels | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  if (a.automatic !== b.automatic || a.order.length !== b.order.length) return false;
  return a.order.every((entry, index) => {
    const other = b.order[index];
    return other !== undefined && backupChoiceEqual(entry, other);
  });
}

function cloneBackupModels(value: AgentBackupModels | undefined | null): AgentBackupModels | null {
  return value ? { automatic: value.automatic, order: value.order.map((item) => ({ ...item })) } : null;
}

function normalSettingsOf(agent: AgentSummary): SavedAgentNormalSettings {
  const ret = agent.usageLimitReturn;
  if (ret) {
    const sameAccount =
      (ret.providerAccountId ?? null) === (agent.providerAccountId ?? null) && ret.provider === agent.provider;
    return {
      provider: ret.provider,
      model: ret.model,
      reasoningEffort: ret.reasoningEffort,
      fastMode: ret.fastMode ?? false,
      ultrafast: ret.fastMode ? (ret.ultrafast ?? false) : false,
      providerAccountId: ret.providerAccountId ?? null,
      pinnedAccountId: sameAccount ? (agent.pinnedAccountId ?? null) : null,
      backupModels: cloneBackupModels(agent.backupModels),
      usageLimitReturn: null,
    };
  }
  return {
    provider: agent.provider,
    model: agent.model,
    reasoningEffort: agent.reasoningEffort,
    fastMode: agent.fastMode === undefined ? null : agent.fastMode,
    ultrafast: agent.ultrafast === undefined ? null : agent.ultrafast,
    providerAccountId: agent.providerAccountId ?? null,
    pinnedAccountId: agent.pinnedAccountId ?? null,
    backupModels: cloneBackupModels(agent.backupModels),
    usageLimitReturn: null,
  };
}

function validateUntil(until: string | undefined, now: Date): string {
  if (!until) throw new Error("until is required to start free-reset mode.");
  if (!ISO_WITH_OFFSET_PATTERN.test(until)) {
    throw new Error("until must be an ISO timestamp with an explicit offset (for example 2026-12-27T07:42:00+08:00).");
  }
  const parsed = Date.parse(until);
  if (!Number.isFinite(parsed)) throw new Error("until is not a valid date and time.");
  const nowMs = now.getTime();
  if (parsed <= nowMs) throw new Error("until must be in the future.");
  if (parsed > nowMs + FREE_RESET_MAX_DURATION_MS) {
    throw new Error("until must be at most 8 days from now.");
  }
  return new Date(parsed).toISOString();
}

function buildBackups(
  normal: SavedAgentNormalSettings,
  picked: { provider: AgentProviderId; model: string; providerAccountId: string | null },
): AgentBackupModels | null {
  const pickedChoice = modelChoiceOf(picked);
  const oldMainChoice = modelChoiceOf(normal);
  if (sameAgentModelChoice(oldMainChoice, pickedChoice)) {
    return cloneBackupModels(normal.backupModels);
  }
  const oldMainEntry: AgentBackupModelChoice = {
    provider: normal.provider,
    model: normal.model,
    reasoningEffort: normal.reasoningEffort,
    ...(normal.providerAccountId ? { providerAccountId: normal.providerAccountId } : {}),
  };
  const candidates: AgentBackupModelChoice[] = [oldMainEntry, ...(normal.backupModels?.order ?? [])];
  const order: AgentBackupModelChoice[] = [];
  for (const entry of candidates) {
    const choice = modelChoiceOf(entry);
    if (sameAgentModelChoice(choice, pickedChoice)) continue;
    if (order.some((existing) => sameAgentModelChoice(modelChoiceOf(existing), choice))) continue;
    order.push({ ...entry });
    if (order.length >= AGENT_BACKUP_MODEL_LIMIT) break;
  }
  if (order.length === 0) return null;
  return {
    automatic: normal.backupModels?.automatic ?? true,
    order,
  };
}

function formatError(cause: unknown, formatter?: (error: unknown) => string): string {
  if (formatter) return formatter(cause);
  return cause instanceof Error ? cause.message : String(cause);
}

function catchHookFailure<A>(
  run: () => Effect.Effect<A, { readonly cause: unknown }>,
): Effect.Effect<A, { readonly cause: unknown }> {
  return Effect.suspend(run).pipe(Effect.catchDefect((cause) => Effect.fail({ cause })));
}

function isPersonChange(current: AgentSummary, applied: AppliedFreeResetSettings): string | null {
  const appliedChoice = modelChoiceOf(applied);
  const effective = current.pendingRuntime ?? current;
  const matchesApplied = (choice: {
    provider: AgentProviderId;
    model: string;
    providerAccountId?: string | null | undefined;
  }): boolean =>
    sameAgentModelChoice(modelChoiceOf(choice), appliedChoice) ||
    (applied.providerAccountId === null &&
      !current.pinnedAccountId &&
      choice.provider === applied.provider &&
      choice.model === applied.model);
  const mainMatches = matchesApplied(effective);
  const ret = current.usageLimitReturn;
  const retMatches = ret !== undefined && matchesApplied(ret);
  if (!mainMatches && !retMatches) {
    return `main model was changed from ${applied.provider}/${applied.model} to ${effective.provider}/${effective.model}`;
  }
  const effectiveEffort = retMatches ? ret.reasoningEffort : effective.reasoningEffort;
  if (effectiveEffort !== applied.reasoningEffort) {
    return `reasoning effort was changed from ${applied.reasoningEffort} to ${effectiveEffort}`;
  }
  if (!sameBackupModels(current.backupModels ?? null, applied.backupModels)) {
    return "backup models were changed while free-reset mode was on";
  }
  return null;
}

export function resolveExcludedAgentIds(requested: readonly string[], liveAgentIds: ReadonlySet<string>): string[] {
  const unique = [...new Set(requested)];
  const unknown = unique.filter((id) => !liveAgentIds.has(id));
  if (unknown.length > 0) {
    throw new Error(`Unknown agent ID(s): ${unknown.join(", ")}. Pass exact agent IDs, not names.`);
  }
  return unique;
}

function settingsEqualToSaved(current: AgentSummary, saved: SavedAgentNormalSettings): boolean {
  const effective = current.pendingRuntime ?? current;
  if (!sameAgentModelChoice(modelChoiceOf(effective), modelChoiceOf(saved))) return false;
  if (effective.reasoningEffort !== saved.reasoningEffort) return false;
  if (!sameBackupModels(current.backupModels ?? null, saved.backupModels)) return false;
  return true;
}

function fastModeDiffers(current: AgentSummary, saved: SavedAgentNormalSettings): boolean {
  const savedFast = saved.fastMode ?? false;
  const currentFast = current.fastMode ?? false;
  if (savedFast !== currentFast) return true;
  if (!savedFast) return false;
  return (saved.ultrafast ?? false) !== (current.ultrafast ?? false);
}

function isValidStoredState(value: unknown): StoredFreeResetState | null {
  const parsed = storedStateSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (data.phase === "active") {
    if (!data.family || !data.until || !Number.isFinite(Date.parse(data.until))) return null;
  }
  if (data.phase === "restoring") {
    if (!data.retryAfter || !Number.isFinite(Date.parse(data.retryAfter))) return null;
  }
  return {
    version: 1,
    phase: data.phase,
    family: data.family,
    startedAt: data.startedAt,
    until: data.until,
    retryAfter: data.retryAfter,
    agents: data.agents.map((entry) => ({
      agentId: entry.agentId,
      name: entry.name,
      saved: entry.saved,
      applied: entry.applied,
      ...(entry.excluded !== undefined ? { excluded: entry.excluded } : {}),
      ...(entry.startError !== undefined ? { startError: entry.startError } : {}),
      ...(entry.restoreError !== undefined ? { restoreError: entry.restoreError } : {}),
    })),
  };
}

export class FreeResetMode implements RoutineDueSource {
  readonly #path: string;
  readonly #hooks: FreeResetModeHooks;
  readonly #lock = Semaphore.makeUnsafe(1);
  #state: StoredFreeResetState = idleState();
  #damaged = false;

  constructor(path: string, hooks: FreeResetModeHooks) {
    this.#path = path;
    this.#hooks = hooks;
    this.#loadSync();
  }

  #now(): Date {
    return this.#hooks.now ? this.#hooks.now() : new Date();
  }

  #loadSync(): void {
    let contents: string;
    try {
      contents = readFileSync(this.#path, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) return;
      this.#damaged = true;
      logger.warn("Could not read free-reset mode state file. Keeping it unchanged.", {
        path: this.#path,
        error: formatError(error),
      });
      return;
    }
    if (isEmptyStoredFile(contents)) {
      this.#damaged = true;
      logger.warn("Free-reset mode state file is empty or damaged. Keeping it unchanged.", { path: this.#path });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(contents.startsWith("\uFEFF") ? contents.slice(1) : contents);
    } catch {
      this.#damaged = true;
      logger.warn("Free-reset mode state file is not valid JSON. Keeping it unchanged.", { path: this.#path });
      return;
    }
    const decoded = isValidStoredState(parsed);
    if (!decoded) {
      this.#damaged = true;
      logger.warn("Free-reset mode state file has an unexpected format. Keeping it unchanged.", { path: this.#path });
      return;
    }
    this.#state = decoded;
  }

  isActive(): boolean {
    return this.#state.phase === "active";
  }

  phase(): "idle" | "active" | "restoring" {
    return this.#state.phase;
  }

  isDamaged(): boolean {
    return this.#damaged;
  }

  family(): FreeResetFamily | null {
    return this.#state.phase === "active" ? this.#state.family : null;
  }

  until(): string | null {
    return this.#state.phase === "active" ? this.#state.until : null;
  }

  nextDueAt(): string | null {
    if (this.#state.phase === "active") return this.#state.until;
    if (this.#state.phase === "restoring") return this.#state.retryAfter;
    return null;
  }

  processDue(
    now: Date,
    active: () => boolean,
    _forkRun?: ForkRoutineRun,
  ): Effect.Effect<void, { readonly cause: unknown }> {
    return Effect.suspend(() => {
      if (!active()) return Effect.void;
      if (this.#state.phase === "active" && this.#state.until && now.getTime() >= Date.parse(this.#state.until)) {
        return this.#stopIfExpired(now).pipe(Effect.asVoid);
      }
      if (
        this.#state.phase === "restoring" &&
        this.#state.retryAfter &&
        now.getTime() >= Date.parse(this.#state.retryAfter)
      ) {
        return this.#retryRestores(now).pipe(Effect.asVoid);
      }
      return Effect.void;
    }).pipe(Effect.catchDefect((cause) => Effect.fail({ cause })));
  }

  start(input: {
    family: FreeResetFamily;
    until: string | undefined;
    defaultModel?: FreeResetDefaultModel | undefined;
  }): Effect.Effect<FreeResetActionResult, { readonly cause: unknown }> {
    return this.#lock.withPermit(
      Effect.gen({ self: this }, function* () {
        const now = this.#now();
        const untilIso = validateUntil(input.until, now);
        if (this.#state.phase === "active") {
          if (this.#state.family !== input.family) {
            throw new Error(
              `Free-reset mode is already active for ${this.#state.family} until ${this.#state.until}. Stop it first.`,
            );
          }
          const updatedState: StoredFreeResetState = { ...this.#state, until: untilIso };
          yield* this.#persistState(updatedState);
          this.#state = updatedState;
          this.#hooks.armTimer();
          return {
            ...this.#buildStatus(),
            note: `Updated free-reset end time for ${input.family} to ${untilIso}. Saved normal models were kept.`,
          };
        }
        if (this.#state.phase === "restoring") {
          throw new Error(
            "Free-reset mode is still finishing restoring some agents. Wait or call stop to finish restoring them first.",
          );
        }
        if (input.defaultModel) {
          const defaultFamily = modelFamilyOf(input.defaultModel.provider, input.defaultModel.model);
          if (defaultFamily !== input.family) {
            throw new Error(
              `defaultModel ${input.defaultModel.provider}/${input.defaultModel.model} belongs to family ${defaultFamily}, not ${input.family}.`,
            );
          }
          if (!this.#hooks.providerReady(input.defaultModel.provider)) {
            throw new Error(`Provider ${input.defaultModel.provider} for defaultModel is not ready.`);
          }
          const models = this.#hooks.agentModels({
            provider: input.defaultModel.provider,
            providerAccountId: undefined,
          });
          if (
            !models.some(
              (model) => model.provider === input.defaultModel?.provider && model.id === input.defaultModel.model,
            )
          ) {
            throw new Error(
              `defaultModel ${input.defaultModel.provider}/${input.defaultModel.model} is not listed by ${input.defaultModel.provider}.`,
            );
          }
        }
        if (this.#damaged && existsSync(this.#path)) {
          const backupPath = `${this.#path}.corrupt-${now.getTime()}`;
          try {
            renameSync(this.#path, backupPath);
            logger.warn("Moved damaged free-reset mode file aside before starting a new session.", { backupPath });
          } catch (error) {
            logger.warn("Could not move damaged free-reset mode file aside.", { error: formatError(error) });
          }
          this.#damaged = false;
        }
        const excluded = new Set(this.#hooks.excludedAgentIds?.() ?? []);
        const agents = withoutWorkflowBuilder(this.#hooks.listAgents());
        const storedAgents: StoredFreeResetAgent[] = agents.map((agent) => ({
          agentId: agent.id,
          name: agent.name,
          saved: normalSettingsOf(agent),
          applied: null,
          ...(excluded.has(agent.id) ? { excluded: true } : {}),
        }));
        const nextState: StoredFreeResetState = {
          version: 1,
          phase: "active",
          family: input.family,
          startedAt: now.toISOString(),
          until: untilIso,
          retryAfter: null,
          agents: storedAgents,
        };
        yield* this.#persistState(nextState);
        this.#state = nextState;
        this.#hooks.reconcileBoard();
        this.#hooks.changed?.();

        return yield* Effect.gen({ self: this }, function* () {
          const persistEntry = (index: number, nextEntry: StoredFreeResetAgent) =>
            Effect.gen({ self: this }, function* () {
              const nextAgents = this.#state.agents.map((item, idx) => (idx === index ? nextEntry : item));
              const draftState: StoredFreeResetState = { ...this.#state, agents: nextAgents };
              yield* this.#persistState(draftState);
              this.#state = draftState;
            });

          for (let index = 0; index < this.#state.agents.length; index += 1) {
            const entry = this.#state.agents[index];
            if (!entry || entry.excluded) continue;
            const current = withoutWorkflowBuilder(this.#hooks.listAgents()).find(
              (agent) => agent.id === entry.agentId,
            );
            if (!current) {
              yield* persistEntry(index, { ...entry, startError: "Agent was deleted before it could be switched." });
              continue;
            }
            let picked: PickedFamilyModel | null;
            try {
              picked = this.#pickFamilyModel(entry.saved, input.family, input.defaultModel);
            } catch (pickError) {
              const message = formatError(pickError, this.#hooks.errorText);
              logger.warn("Could not pick a free-reset model for an agent.", {
                agentId: entry.agentId,
                family: input.family,
                error: message,
              });
              yield* persistEntry(index, { ...entry, applied: null, startError: message });
              continue;
            }
            if (!picked) {
              yield* persistEntry(index, {
                ...entry,
                startError: `No ${input.family} model is available for this agent.`,
              });
              continue;
            }
            const newBackups = buildBackups(entry.saved, picked);
            const applied: AppliedFreeResetSettings = {
              provider: picked.provider,
              model: picked.model,
              reasoningEffort: picked.reasoningEffort,
              providerAccountId: picked.providerAccountId,
              backupModels: newBackups,
            };
            const alreadyMatchingMain =
              sameAgentModelChoice(modelChoiceOf(current.pendingRuntime ?? current), modelChoiceOf(picked)) &&
              (current.pendingRuntime ?? current).reasoningEffort === picked.reasoningEffort &&
              current.usageLimitReturn === undefined;
            const alreadyMatchingBackups = sameBackupModels(current.backupModels ?? null, newBackups);
            yield* persistEntry(index, { ...entry, applied });
            if (alreadyMatchingMain && alreadyMatchingBackups) {
              continue;
            }
            const result = yield* Effect.result(
              catchHookFailure(() =>
                this.#hooks.applyAgent({
                  agentId: entry.agentId,
                  provider: picked.provider,
                  model: picked.model,
                  reasoningEffort: picked.reasoningEffort,
                  providerAccountId: picked.providerAccountId,
                  backupModels: newBackups,
                }),
              ),
            );
            if (result._tag === "Failure") {
              const message = formatError(result.failure.cause, this.#hooks.errorText);
              logger.warn("Could not switch an agent into free-reset mode.", {
                agentId: entry.agentId,
                family: input.family,
                error: message,
              });
              let afterFailure: AgentSummary | undefined;
              let readFailed = false;
              try {
                afterFailure = withoutWorkflowBuilder(this.#hooks.listAgents()).find(
                  (agent) => agent.id === entry.agentId,
                );
              } catch (readError) {
                readFailed = true;
                logger.warn("Could not re-read agent after failed free-reset switch.", {
                  agentId: entry.agentId,
                  error: formatError(readError, this.#hooks.errorText),
                });
              }
              const unchanged = !readFailed && (!afterFailure || settingsEqualToSaved(afterFailure, entry.saved));
              yield* persistEntry(index, {
                ...entry,
                applied: unchanged ? null : applied,
                startError: message,
              });
            } else {
              const updated = result.success;
              const effective = updated.pendingRuntime ?? updated;
              const refreshedApplied: AppliedFreeResetSettings = {
                provider: effective.provider,
                model: effective.model,
                reasoningEffort: effective.reasoningEffort,
                providerAccountId:
                  applied.providerAccountId === null && !updated.pinnedAccountId
                    ? null
                    : (effective.providerAccountId ?? null),
                backupModels: cloneBackupModels(updated.backupModels),
              };
              yield* persistEntry(index, { ...entry, applied: refreshedApplied });
            }
          }
          this.#hooks.reconcileBoard();
          this.#hooks.changed?.();
          return this.#buildStatus();
        }).pipe(Effect.ensuring(Effect.sync(() => this.#hooks.armTimer())));
      }).pipe(Effect.catchDefect((cause) => Effect.fail({ cause }))),
    );
  }

  stop(): Effect.Effect<FreeResetActionResult, { readonly cause: unknown }> {
    return this.#lock.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#state.phase === "idle") {
          return {
            ...this.#buildStatus(),
            note: "Free-reset mode is not active.",
          };
        }
        return yield* this.#restoreAll();
      }).pipe(Effect.catchDefect((cause) => Effect.fail({ cause }))),
    );
  }

  #stopIfExpired(now: Date): Effect.Effect<FreeResetActionResult, { readonly cause: unknown }> {
    return this.#lock.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#state.phase !== "active" || !this.#state.until) return this.#buildStatus();
        if (now.getTime() < Date.parse(this.#state.until)) return this.#buildStatus();
        return yield* this.#restoreAll();
      }).pipe(Effect.catchDefect((cause) => Effect.fail({ cause }))),
    );
  }

  #retryRestores(now: Date): Effect.Effect<FreeResetActionResult, { readonly cause: unknown }> {
    return this.#lock.withPermit(
      Effect.gen({ self: this }, function* () {
        if (this.#state.phase !== "restoring" || !this.#state.retryAfter) return this.#buildStatus();
        if (now.getTime() < Date.parse(this.#state.retryAfter)) return this.#buildStatus();
        return yield* this.#restoreAll();
      }).pipe(Effect.catchDefect((cause) => Effect.fail({ cause }))),
    );
  }

  #restoreAll() {
    return Effect.gen({ self: this }, function* () {
      const wasActive = this.#state.phase === "active";
      const family = this.#state.family;
      const startedAt = this.#state.startedAt;
      const until = this.#state.until;
      const now = this.#now();
      const report: FreeResetAgentStatus[] = [];
      const keepForRetry: StoredFreeResetAgent[] = [];

      for (const entry of this.#state.agents) {
        if (entry.excluded) {
          report.push({
            agentId: entry.agentId,
            name: this.#hooks.listAgents().find((agent) => agent.id === entry.agentId)?.name ?? entry.name,
            normalModel: {
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              providerAccountId: entry.saved.providerAccountId,
            },
            freeResetModel: null,
            status: "excluded",
          });
          continue;
        }
        if (!entry.applied) {
          report.push({
            agentId: entry.agentId,
            name: entry.name,
            normalModel: {
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              providerAccountId: entry.saved.providerAccountId,
            },
            freeResetModel: null,
            status: "start-failed",
            ...(entry.startError ? { problem: entry.startError } : {}),
          });
          continue;
        }
        const current = this.#hooks.listAgents().find((agent) => agent.id === entry.agentId);
        if (!current) {
          report.push({
            agentId: entry.agentId,
            name: entry.name,
            normalModel: {
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              providerAccountId: entry.saved.providerAccountId,
            },
            freeResetModel: {
              provider: entry.applied.provider,
              model: entry.applied.model,
              reasoningEffort: entry.applied.reasoningEffort,
              providerAccountId: entry.applied.providerAccountId,
            },
            status: "deleted",
            problem: "Agent was deleted before free-reset mode ended; skipped.",
          });
          continue;
        }
        const alreadyRestored =
          settingsEqualToSaved(current, entry.saved) &&
          !fastModeDiffers(current, entry.saved) &&
          (current.pinnedAccountId ?? null) === entry.saved.pinnedAccountId &&
          (current.usageLimitReturn?.provider ?? null) === (entry.saved.usageLimitReturn?.provider ?? null) &&
          (current.usageLimitReturn?.model ?? null) === (entry.saved.usageLimitReturn?.model ?? null);
        if (alreadyRestored) {
          report.push({
            agentId: entry.agentId,
            name: current.name,
            normalModel: {
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              providerAccountId: entry.saved.providerAccountId,
            },
            freeResetModel: {
              provider: entry.applied.provider,
              model: entry.applied.model,
              reasoningEffort: entry.applied.reasoningEffort,
              providerAccountId: entry.applied.providerAccountId,
            },
            status: "unchanged",
          });
          continue;
        }
        const personChange = isPersonChange(current, entry.applied);
        if (personChange !== null) {
          report.push({
            agentId: entry.agentId,
            name: current.name,
            normalModel: {
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              providerAccountId: entry.saved.providerAccountId,
            },
            freeResetModel: {
              provider: entry.applied.provider,
              model: entry.applied.model,
              reasoningEffort: entry.applied.reasoningEffort,
              providerAccountId: entry.applied.providerAccountId,
            },
            ...(entry.startError
              ? { status: "start-failed" as const, problem: entry.startError }
              : { status: "person-changed" as const, problem: `Left as-is because ${personChange}.` }),
          });
          continue;
        }
        const restoreResult = yield* Effect.result(
          catchHookFailure(() =>
            this.#hooks.restoreAgent({
              agentId: entry.agentId,
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              fastMode: entry.saved.fastMode,
              ultrafast: entry.saved.ultrafast,
              providerAccountId: entry.saved.providerAccountId,
              pinnedAccountId: entry.saved.pinnedAccountId,
              backupModels: entry.saved.backupModels,
              usageLimitReturn: entry.saved.usageLimitReturn,
            }),
          ),
        );
        if (restoreResult._tag === "Failure") {
          const message = formatError(restoreResult.failure.cause, this.#hooks.errorText);
          logger.warn("Could not restore an agent after free-reset mode ended; will retry.", {
            agentId: entry.agentId,
            error: message,
          });
          keepForRetry.push({ ...entry, restoreError: message });
          report.push({
            agentId: entry.agentId,
            name: current.name,
            normalModel: {
              provider: entry.saved.provider,
              model: entry.saved.model,
              reasoningEffort: entry.saved.reasoningEffort,
              providerAccountId: entry.saved.providerAccountId,
            },
            freeResetModel: {
              provider: entry.applied.provider,
              model: entry.applied.model,
              reasoningEffort: entry.applied.reasoningEffort,
              providerAccountId: entry.applied.providerAccountId,
            },
            status: "restore-failed",
            problem: message,
          });
          continue;
        }
        report.push({
          agentId: entry.agentId,
          name: current.name,
          normalModel: {
            provider: entry.saved.provider,
            model: entry.saved.model,
            reasoningEffort: entry.saved.reasoningEffort,
            providerAccountId: entry.saved.providerAccountId,
          },
          freeResetModel: {
            provider: entry.applied.provider,
            model: entry.applied.model,
            reasoningEffort: entry.applied.reasoningEffort,
            providerAccountId: entry.applied.providerAccountId,
          },
          status: "unchanged",
        });
      }

      const nextState: StoredFreeResetState =
        keepForRetry.length > 0
          ? {
              version: 1,
              phase: "restoring",
              family,
              startedAt,
              until,
              retryAfter: new Date(now.getTime() + RESTORE_RETRY_DELAY_MS).toISOString(),
              agents: keepForRetry,
            }
          : idleState();
      yield* this.#persistState(nextState);
      this.#state = nextState;
      if (wasActive || this.#state.phase === "idle") this.#hooks.reconcileBoard();
      this.#hooks.changed?.();

      return {
        active: false,
        phase: this.#state.phase,
        family: this.#state.phase === "restoring" ? family : null,
        startedAt: this.#state.phase === "restoring" ? startedAt : null,
        until: this.#state.phase === "restoring" ? until : null,
        excludedAgentIds: this.#liveExcludedAgentIds(),
        agents: report,
        ...(keepForRetry.length > 0
          ? {
              note: `${keepForRetry.length} agent(s) could not be restored yet and remain saved for retry on the next timer check.`,
            }
          : {}),
      } satisfies FreeResetActionResult;
    }).pipe(Effect.ensuring(Effect.sync(() => this.#hooks.armTimer())));
  }

  status(): FreeResetActionResult {
    return this.#buildStatus();
  }

  #liveExcludedAgentIds(): string[] {
    const liveIds = new Set(withoutWorkflowBuilder(this.#hooks.listAgents()).map((agent) => agent.id));
    return [...new Set(this.#hooks.excludedAgentIds?.() ?? [])].filter((id) => liveIds.has(id));
  }

  #buildStatus(): FreeResetActionResult {
    const currentById = new Map(this.#hooks.listAgents().map((agent) => [agent.id, agent]));
    const agents: FreeResetAgentStatus[] = this.#state.agents.map((entry) => {
      const current = currentById.get(entry.agentId);
      const normalModel = {
        provider: entry.saved.provider,
        model: entry.saved.model,
        reasoningEffort: entry.saved.reasoningEffort,
        providerAccountId: entry.saved.providerAccountId,
      };
      const freeResetModel = entry.applied
        ? {
            provider: entry.applied.provider,
            model: entry.applied.model,
            reasoningEffort: entry.applied.reasoningEffort,
            providerAccountId: entry.applied.providerAccountId,
          }
        : null;
      if (!current) {
        return {
          agentId: entry.agentId,
          name: entry.name,
          normalModel,
          freeResetModel,
          status: "deleted",
          problem: "Agent no longer exists.",
        };
      }
      if (entry.excluded) {
        return {
          agentId: entry.agentId,
          name: current.name,
          normalModel,
          freeResetModel: null,
          status: "excluded",
        };
      }
      if (!entry.applied) {
        return {
          agentId: entry.agentId,
          name: current.name,
          normalModel,
          freeResetModel: null,
          status: "start-failed",
          ...(entry.startError ? { problem: entry.startError } : {}),
        };
      }
      if (entry.restoreError) {
        return {
          agentId: entry.agentId,
          name: current.name,
          normalModel,
          freeResetModel,
          status: "restore-failed",
          problem: entry.restoreError,
        };
      }
      if (entry.startError) {
        return {
          agentId: entry.agentId,
          name: current.name,
          normalModel,
          freeResetModel,
          status: "start-failed",
          problem: entry.startError,
        };
      }
      const personChange = isPersonChange(current, entry.applied);
      if (personChange !== null) {
        return {
          agentId: entry.agentId,
          name: current.name,
          normalModel,
          freeResetModel,
          status: "person-changed",
          problem: personChange,
        };
      }
      return {
        agentId: entry.agentId,
        name: current.name,
        normalModel,
        freeResetModel,
        status: this.#state.phase === "active" ? "active" : "unchanged",
      };
    });
    return {
      active: this.#state.phase === "active",
      phase: this.#state.phase,
      family: this.#state.family,
      startedAt: this.#state.startedAt,
      until: this.#state.until,
      excludedAgentIds: this.#liveExcludedAgentIds(),
      agents,
      ...(this.#damaged ? { note: "The saved free-reset state file is damaged and was kept untouched." } : {}),
    };
  }

  #pickFamilyModel(
    normal: SavedAgentNormalSettings,
    family: FreeResetFamily,
    defaultModel: FreeResetDefaultModel | undefined,
  ): PickedFamilyModel | null {
    // 1. Agent's own normal main model if already in the target family.
    if (modelFamilyOf(normal.provider, normal.model) === family) {
      return {
        provider: normal.provider,
        model: normal.model,
        reasoningEffort: normal.reasoningEffort,
        providerAccountId: normal.providerAccountId,
      };
    }

    // 2. First entry in the agent's backup list matching the target family.
    for (const backup of normal.backupModels?.order ?? []) {
      if (modelFamilyOf(backup.provider, backup.model) !== family) continue;
      if (!this.#hooks.providerReady(backup.provider)) continue;
      const models = this.#hooks.agentModels({
        provider: backup.provider,
        providerAccountId: backup.providerAccountId,
      });
      const option = models.find((model) => model.provider === backup.provider && model.id === backup.model);
      if (!option) continue;
      const effort =
        backup.reasoningEffort && option.supportedReasoningEfforts.includes(backup.reasoningEffort)
          ? backup.reasoningEffort
          : option.supportedReasoningEfforts.includes(normal.reasoningEffort)
            ? normal.reasoningEffort
            : option.defaultReasoningEffort;
      return {
        provider: backup.provider,
        model: backup.model,
        reasoningEffort: effort,
        providerAccountId: backup.providerAccountId ?? null,
      };
    }

    // 3. Explicit defaultModel if supplied.
    if (defaultModel) {
      const models = this.#hooks.agentModels({
        provider: defaultModel.provider,
        providerAccountId: undefined,
      });
      const option = models.find(
        (model) => model.provider === defaultModel.provider && model.id === defaultModel.model,
      );
      if (option) {
        const effort =
          defaultModel.reasoningEffort && option.supportedReasoningEfforts.includes(defaultModel.reasoningEffort)
            ? defaultModel.reasoningEffort
            : option.supportedReasoningEfforts.includes(normal.reasoningEffort)
              ? normal.reasoningEffort
              : option.defaultReasoningEffort;
        return {
          provider: defaultModel.provider,
          model: defaultModel.model,
          reasoningEffort: effort,
          providerAccountId: null,
        };
      }
      return null;
    }

    // 4. Provider default for the family.
    for (const provider of FAMILY_DEFAULT_PROVIDERS[family]) {
      if (!this.#hooks.providerReady(provider)) continue;
      const models = this.#hooks
        .agentModels({ provider, providerAccountId: undefined })
        .filter((model) => modelFamilyOf(model.provider, model.id) === family);
      if (models.length === 0) continue;
      const preferred =
        this.#hooks.defaultModelForProvider?.(provider, models) ??
        models.find((model) => model.id === defaultProviderModel(provider)) ??
        models[0];
      if (!preferred) continue;
      return {
        provider,
        model: preferred.id,
        reasoningEffort: preferred.defaultReasoningEffort,
        providerAccountId: null,
      };
    }

    return null;
  }

  #persistState(state: StoredFreeResetState): Effect.Effect<void, { readonly cause: unknown }> {
    return writeJsonFileAtomically(this.#path, state, { createDirectory: true }).pipe(
      Effect.mapError((failure) => ({ cause: failure.cause })),
      Effect.catchDefect((cause) => Effect.fail({ cause })),
    );
  }
}
