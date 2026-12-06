import {
  AGENT_TASK_LIMIT_DEFAULT,
  type ChannelTaskRecovery,
  DEFAULT_CHANNEL_TASK_RECOVERY,
  type HostTurnLimit,
  type HostTurnLimits,
  type HostTurnLimitsInput,
  isChannelTaskRecovery,
  isHostAgentTaskLimit,
  isHostTurnLimit,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

const logger = createOpenBotLogger("host-turn-limits");

function savedLimit<T>(name: string, value: unknown, isValid: (value: unknown) => value is T): T | null {
  if (isValid(value)) return value;
  if (value !== null && value !== undefined)
    logger.warn(`The saved ${name} is not valid. OpenBot uses the default.`, { value });
  return null;
}

export class HostTurnLimitsPreferenceStore {
  readonly #store: PreferenceStore<HostTurnLimitsInput>;
  readonly #automaticTurnLimit: () => number | null;
  readonly #listeners = new Set<(limits: HostTurnLimits) => void>();

  constructor(path: string, automaticTurnLimit: () => number | null) {
    this.#store = new PreferenceStore<HostTurnLimitsInput>({
      path,
      defaultValue: { turnLimit: null, agentTaskLimit: null },
      decode: (parsed) =>
        isDynamicRecord(parsed) && parsed.version === 1
          ? {
              turnLimit: savedLimit("turn limit", parsed.turnLimit, isHostTurnLimit),
              agentTaskLimit: savedLimit("agent task limit", parsed.agentTaskLimit, isHostAgentTaskLimit),
              ...(isChannelTaskRecovery(parsed.channelTaskRecovery)
                ? { channelTaskRecovery: parsed.channelTaskRecovery }
                : {}),
            }
          : null,
    });
    this.#automaticTurnLimit = automaticTurnLimit;
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): HostTurnLimits {
    const { turnLimit, agentTaskLimit } = this.#store.get();
    return {
      turnLimit,
      agentTaskLimit,
      automaticTurnLimit: this.#automaticTurnLimit(),
      defaultAgentTaskLimit: AGENT_TASK_LIMIT_DEFAULT,
      channelTaskRecovery: this.channelTaskRecovery(),
    };
  }

  /** What a channel does when an agent's task fails. Not saved means the default, reassign. */
  channelTaskRecovery(): ChannelTaskRecovery {
    return this.#store.get().channelTaskRecovery ?? DEFAULT_CHANNEL_TASK_RECOVERY;
  }

  turnLimit(): HostTurnLimit | null {
    return this.#store.get().turnLimit;
  }

  agentTaskLimit(): number {
    return this.#store.get().agentTaskLimit ?? AGENT_TASK_LIMIT_DEFAULT;
  }

  readonly set = Effect.fn("HostTurnLimitsPreference.set")((input: HostTurnLimitsInput) =>
    this.#store
      .update((current) => {
        // A client that does not know the recovery choice sends none: keep the saved one.
        const channelTaskRecovery = input.channelTaskRecovery ?? current.channelTaskRecovery;
        return {
          turnLimit: input.turnLimit,
          agentTaskLimit: input.agentTaskLimit,
          ...(channelTaskRecovery ? { channelTaskRecovery } : {}),
        };
      })
      .pipe(
        Effect.map(() => {
          const saved = this.get();
          for (const listener of this.#listeners) listener(saved);
          return saved;
        }),
      ),
  );

  onChange(listener: (limits: HostTurnLimits) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
