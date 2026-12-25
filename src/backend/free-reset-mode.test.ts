import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentModelOption, AgentProviderId, AgentSummary } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { PROFILE_TOOL_NAMES } from "./agent/profile-tools";
import { toolGuidance } from "./agent/tool-guidance";
import { ChannelBoardService } from "./channel-board-service";
import { ChannelHistory } from "./channel-history";
import { ChannelImages } from "./channel-images";
import { ChannelMemoryStore } from "./channel-memory-store";
import {
  AWAITING_MIXED_MODELS_TAG,
  channelModelFamilyAvailability,
  freeResetFamilyTag,
  POST_FREE_RESET_REVIEW_TAG,
} from "./channel-model-families";
import { ChannelService } from "./channel-service";
import {
  FREE_RESET_STATE_FILE,
  type FreeResetApplyInput,
  FreeResetMode,
  type FreeResetRestoreInput,
  resolveExcludedAgentIds,
} from "./free-reset-mode";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";
import { OPENBOT_TOOL_DEFINITIONS } from "./openbot-tools";

const tempDirs: string[] = [];

function makeTempDir(prefix = "openbot-free-reset-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function modelOption(
  provider: AgentProviderId,
  id: string,
  defaultReasoningEffort: "low" | "medium" | "high" = "medium",
): AgentModelOption {
  return {
    provider,
    id,
    name: id,
    description: id,
    defaultReasoningEffort,
    supportedReasoningEfforts: ["low", "medium", "high"],
    reasoningEffortConfigurable: true,
  };
}

const CATALOG: AgentModelOption[] = [
  modelOption("antigravity", "gemini-4-neon", "high"),
  modelOption("antigravity", "gemini-helium", "high"),
  modelOption("antigravity", "claude-opus-5-6", "medium"),
  modelOption("claude", "claude-sonnet-5-6", "medium"),
  modelOption("claude", "claude-opus-5-6", "medium"),
  modelOption("codex", "gpt-6-2-sol", "medium"),
  modelOption("codex", "gpt-6-3-astra", "medium"),
];

function makeAgent(overrides: Partial<AgentSummary> & { id: string; name: string }): AgentSummary {
  return {
    title: "",
    description: "",
    notifications: true,
    provider: "claude",
    model: "claude-sonnet-5-6",
    reasoningEffort: "medium",
    threadId: `thread-${overrides.id}`,
    workspacePath: `/tmp/${overrides.id}`,
    preview: "",
    updatedAt: "2026-12-26T00:00:00.000Z",
    avatarSeed: "seed-1",
    avatarHue: 215,
    avatarUrl: null,
    ...overrides,
  };
}

interface HarnessOptions {
  dir?: string;
  agents: AgentSummary[];
  initialNow?: string;
  failApply?: Set<string>;
  failRestore?: Set<string>;
  busyAgents?: Set<string>;
  unavailableProviders?: Set<AgentProviderId>;
  excludedAgentIds?: () => readonly string[];
  onApply?: (agentId: string) => void;
  onRestore?: (agentId: string) => void;
}

function createHarness(options: HarnessOptions) {
  const dir = options.dir ?? makeTempDir();
  const statePath = join(dir, FREE_RESET_STATE_FILE);
  let now = new Date(options.initialNow ?? "2026-12-26T05:00:00.000Z");
  let agents = options.agents.map((agent) => structuredClone(agent));
  const failApply = options.failApply ?? new Set<string>();
  const failRestore = options.failRestore ?? new Set<string>();
  const busyAgents = options.busyAgents ?? new Set<string>();
  const unavailableProviders = options.unavailableProviders ?? new Set<AgentProviderId>();
  let reconcileCount = 0;
  let armCount = 0;

  const find = (id: string) => agents.find((agent) => agent.id === id);

  const applyInput = (agent: AgentSummary, input: FreeResetApplyInput): AgentSummary => {
    const next = structuredClone(agent);
    if (busyAgents.has(agent.id) && input.provider !== agent.provider) {
      next.pendingRuntime = {
        provider: input.provider,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        ...(input.providerAccountId ? { providerAccountId: input.providerAccountId } : {}),
      };
    } else {
      next.provider = input.provider;
      next.model = input.model;
      next.reasoningEffort = input.reasoningEffort;
      if (input.providerAccountId) next.providerAccountId = input.providerAccountId;
      else delete next.providerAccountId;
      delete next.pendingRuntime;
      if (input.provider !== agent.provider && next.fastMode) {
        next.fastMode = false;
        delete next.ultrafast;
      }
      delete next.usageLimitReturn;
    }
    if (input.backupModels === null) delete next.backupModels;
    else next.backupModels = structuredClone(input.backupModels);
    return next;
  };

  const restoreInput = (agent: AgentSummary, input: FreeResetRestoreInput): AgentSummary => {
    const next = structuredClone(agent);
    if (busyAgents.has(agent.id) && input.provider !== agent.provider && input.fastMode) {
      throw new Error("Wait for the current turn to finish before changing provider.");
    }
    if (busyAgents.has(agent.id) && input.provider !== agent.provider) {
      next.pendingRuntime = {
        provider: input.provider,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        ...(input.providerAccountId ? { providerAccountId: input.providerAccountId } : {}),
      };
    } else {
      next.provider = input.provider;
      next.model = input.model;
      next.reasoningEffort = input.reasoningEffort;
      if (input.providerAccountId) next.providerAccountId = input.providerAccountId;
      else delete next.providerAccountId;
      delete next.pendingRuntime;
    }
    if (input.fastMode === null) {
      delete next.fastMode;
      delete next.ultrafast;
    } else {
      next.fastMode = input.fastMode;
      if (input.fastMode && input.ultrafast) next.ultrafast = true;
      else delete next.ultrafast;
    }
    if (input.pinnedAccountId === null) delete next.pinnedAccountId;
    else next.pinnedAccountId = input.pinnedAccountId;
    if (input.backupModels === null) delete next.backupModels;
    else next.backupModels = structuredClone(input.backupModels);
    if (input.usageLimitReturn === null) delete next.usageLimitReturn;
    else next.usageLimitReturn = structuredClone(input.usageLimitReturn);
    return next;
  };

  const makeMode = () =>
    new FreeResetMode(statePath, {
      listAgents: () => agents.map((agent) => structuredClone(agent)),
      ...(options.excludedAgentIds ? { excludedAgentIds: options.excludedAgentIds } : {}),
      agentModels: (choice) => CATALOG.filter((model) => model.provider === choice.provider),
      providerReady: (provider) => !unavailableProviders.has(provider),
      applyAgent: (input) =>
        Effect.suspend(() => {
          options.onApply?.(input.agentId);
          if (failApply.has(input.agentId)) {
            return Effect.fail({ cause: new Error(`apply failed for ${input.agentId}`) });
          }
          const current = find(input.agentId);
          if (!current) return Effect.fail({ cause: new Error("Agent not found") });
          const updated = applyInput(current, input);
          agents = agents.map((agent) => (agent.id === input.agentId ? updated : agent));
          return Effect.succeed(updated);
        }),
      restoreAgent: (input) =>
        Effect.suspend(() => {
          options.onRestore?.(input.agentId);
          if (failRestore.has(input.agentId)) {
            return Effect.fail({ cause: new Error(`restore failed for ${input.agentId}`) });
          }
          const current = find(input.agentId);
          if (!current) return Effect.fail({ cause: new Error("Agent not found") });
          const updated = restoreInput(current, input);
          agents = agents.map((agent) => (agent.id === input.agentId ? updated : agent));
          return Effect.succeed(updated);
        }),
      reconcileBoard: () => {
        reconcileCount += 1;
      },
      armTimer: () => {
        armCount += 1;
      },
      now: () => now,
    });

  const mode = makeMode();

  return {
    dir,
    statePath,
    mode,
    makeMode,
    getAgent: (id: string) => find(id),
    setAgent: (id: string, mutate: (agent: AgentSummary) => void) => {
      agents = agents.map((agent) => {
        if (agent.id !== id) return agent;
        const next = structuredClone(agent);
        mutate(next);
        return next;
      });
    },
    deleteAgent: (id: string) => {
      agents = agents.filter((agent) => agent.id !== id);
    },
    advanceTo: (iso: string) => {
      now = new Date(iso);
    },
    failApply,
    failRestore,
    busyAgents,
    reconcileCount: () => reconcileCount,
    armCount: () => armCount,
  };
}

describe("FreeResetMode", () => {
  it("switches agents by family priority, excludes workflow builder, ignores Claude-on-Antigravity, saves 0600 before first write, and restores exact settings", async () => {
    let sawSavedBeforeFirstApply = false;
    const h = createHarness({
      agents: [
        makeAgent({
          id: "workflow-builder",
          name: "Workflow Builder",
          setupGuide: true,
          provider: "claude",
          model: "claude-sonnet-5-6",
        }),
        makeAgent({
          id: "a-google",
          name: "Agent Alpha",
          provider: "antigravity",
          model: "gemini-helium",
          reasoningEffort: "high",
          backupModels: {
            automatic: true,
            order: [{ provider: "claude", model: "claude-sonnet-5-6", reasoningEffort: "medium" }],
          },
        }),
        makeAgent({
          id: "a-backup",
          name: "Agent Beta",
          provider: "claude",
          model: "claude-opus-5-6",
          reasoningEffort: "medium",
          fastMode: true,
          ultrafast: true,
          providerAccountId: "acct-claude-1",
          pinnedAccountId: "acct-claude-1",
          backupModels: {
            automatic: false,
            order: [
              { provider: "antigravity", model: "claude-opus-5-6", reasoningEffort: "medium" },
              { provider: "antigravity", model: "gemini-helium", reasoningEffort: "high" },
              { provider: "codex", model: "gpt-6-2-sol", reasoningEffort: "medium" },
            ],
          },
        }),
        makeAgent({
          id: "a-none",
          name: "Agent Gamma",
          provider: "codex",
          model: "gpt-6-2-sol",
          reasoningEffort: "medium",
          // No backups at all (must restore to absent/null).
        }),
      ],
      onApply: () => {
        if (!sawSavedBeforeFirstApply && existsSync(h.statePath)) {
          const mode = statSync(h.statePath).mode & 0o777;
          const stored: {
            phase: string;
            agents: Array<{ agentId: string; saved: { model: string } }>;
          } = JSON.parse(readFileSync(h.statePath, "utf8"));
          expect(mode).toBe(0o600);
          expect(stored.phase).toBe("active");
          expect(
            stored.agents.some((entry) => entry.agentId === "a-backup" && entry.saved.model === "claude-opus-5-6"),
          ).toBe(true);
          sawSavedBeforeFirstApply = true;
        }
      },
    });

    const until = "2026-12-27T07:42:00+08:00";
    const started = await Effect.runPromise(h.mode.start({ family: "google", until }));
    expect(started.active).toBe(true);
    expect(started.family).toBe("google");
    expect(sawSavedBeforeFirstApply).toBe(true);
    expect(h.reconcileCount()).toBeGreaterThanOrEqual(1);
    expect(h.mode.nextDueAt()).toBe(new Date(until).toISOString());

    // Already in Google family -> untouched.
    expect(h.getAgent("a-google")?.provider).toBe("antigravity");
    expect(h.getAgent("a-google")?.model).toBe("gemini-helium");
    expect(h.getAgent("a-google")?.backupModels?.order).toHaveLength(1);

    // Picked Google backup (skipping Claude-on-Antigravity!), put old main first, dropped used backup.
    const beta = h.getAgent("a-backup");
    expect(beta?.provider).toBe("antigravity");
    expect(beta?.model).toBe("gemini-helium");
    expect(beta?.reasoningEffort).toBe("high");
    expect(beta?.backupModels).toEqual({
      automatic: false,
      order: [
        { provider: "claude", model: "claude-opus-5-6", reasoningEffort: "medium", providerAccountId: "acct-claude-1" },
        { provider: "antigravity", model: "claude-opus-5-6", reasoningEffort: "medium" },
        { provider: "codex", model: "gpt-6-2-sol", reasoningEffort: "medium" },
      ],
    });

    // No family model or backup -> used provider default for Google (antigravity / gemini-4-neon).
    const gamma = h.getAgent("a-none");
    expect(gamma?.provider).toBe("antigravity");
    expect(gamma?.model).toBe("gemini-4-neon");
    expect(gamma?.backupModels?.automatic).toBe(true);
    expect(gamma?.backupModels?.order).toEqual([
      { provider: "codex", model: "gpt-6-2-sol", reasoningEffort: "medium" },
    ]);

    // Stop restores exact saved settings, including pin, fast/ultrafast, and absent backups.
    const stopped = await Effect.runPromise(h.mode.stop());
    expect(stopped.active).toBe(false);
    expect(h.getAgent("a-backup")?.provider).toBe("claude");
    expect(h.getAgent("a-backup")?.model).toBe("claude-opus-5-6");
    expect(h.getAgent("a-backup")?.fastMode).toBe(true);
    expect(h.getAgent("a-backup")?.ultrafast).toBe(true);
    expect(h.getAgent("a-backup")?.providerAccountId).toBe("acct-claude-1");
    expect(h.getAgent("a-backup")?.pinnedAccountId).toBe("acct-claude-1");
    expect(h.getAgent("a-backup")?.backupModels?.order).toHaveLength(3);
    expect(h.getAgent("a-none")?.provider).toBe("codex");
    expect(h.getAgent("a-none")?.model).toBe("gpt-6-2-sol");
    expect(h.getAgent("a-none")?.backupModels).toBeUndefined();
    expect(h.mode.nextDueAt()).toBeNull();
  });

  it("queues busy agents via pendingRuntime, isolates one failing agent, and respects defaultModel", async () => {
    const h = createHarness({
      agents: [
        makeAgent({ id: "busy", name: "Busy Agent", provider: "codex", model: "gpt-6-2-sol" }),
        makeAgent({ id: "fail", name: "Fail Agent", provider: "claude", model: "claude-sonnet-5-6" }),
      ],
      busyAgents: new Set(["busy"]),
      failApply: new Set(["fail"]),
    });

    const res = await Effect.runPromise(
      h.mode.start({
        family: "google",
        until: "2026-12-27T00:00:00Z",
        defaultModel: { provider: "antigravity", model: "gemini-helium", reasoningEffort: "high" },
      }),
    );

    expect(res.active).toBe(true);
    // Busy agent kept its running provider/model and queued the change.
    const busy = h.getAgent("busy");
    expect(busy?.provider).toBe("codex");
    expect(busy?.pendingRuntime).toEqual({
      provider: "antigravity",
      model: "gemini-helium",
      reasoningEffort: "high",
    });

    // Failing agent reported its error without stopping the other.
    const failEntry = res.agents.find((entry) => entry.agentId === "fail");
    expect(failEntry?.status).toBe("start-failed");
    expect(failEntry?.problem).toContain("apply failed for fail");
  });

  it("moves until for same family without overwriting saved models and refuses another family", async () => {
    const h = createHarness({
      agents: [makeAgent({ id: "a1", name: "One", provider: "claude", model: "claude-sonnet-5-6" })],
    });

    await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-27T00:00:00Z" }));
    const extended = await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-28T00:00:00Z" }));
    expect(extended.until).toBe("2026-12-28T00:00:00.000Z");
    expect(extended.agents[0]?.normalModel.model).toBe("claude-sonnet-5-6");

    const refused = await Effect.runPromise(
      Effect.result(h.mode.start({ family: "openai", until: "2026-12-28T00:00:00Z" })),
    );
    expect(refused._tag).toBe("Failure");
    if (refused._tag === "Failure") {
      expect(String(refused.failure.cause)).toContain("Stop it first");
    }
  });

  it("validates until (offset, future, max 8 days) and defaultModel family", async () => {
    const h = createHarness({
      agents: [makeAgent({ id: "a1", name: "One" })],
    });

    const missingOffset = await Effect.runPromise(
      Effect.result(h.mode.start({ family: "google", until: "2026-12-27T00:00:00" })),
    );
    expect(missingOffset._tag).toBe("Failure");
    const pastUntil = await Effect.runPromise(
      Effect.result(h.mode.start({ family: "google", until: "2026-12-25T00:00:00Z" })),
    );
    expect(pastUntil._tag).toBe("Failure");
    const tooFar = await Effect.runPromise(
      Effect.result(h.mode.start({ family: "google", until: "2027-01-10T00:00:00Z" })),
    );
    expect(tooFar._tag).toBe("Failure");
    const wrongFamily = await Effect.runPromise(
      Effect.result(
        h.mode.start({
          family: "google",
          until: "2026-12-27T00:00:00Z",
          defaultModel: { provider: "antigravity", model: "claude-opus-5-6" },
        }),
      ),
    );
    expect(wrongFamily._tag).toBe("Failure");
  });

  it("survives restart in the middle and ends automatically at until", async () => {
    const h = createHarness({
      agents: [makeAgent({ id: "a1", name: "One", provider: "claude", model: "claude-sonnet-5-6" })],
    });

    await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-26T08:00:00Z" }));

    // Simulate restart before expiry.
    const restarted = h.makeMode();
    expect(restarted.isActive()).toBe(true);
    expect(restarted.family()).toBe("google");
    expect(restarted.nextDueAt()).toBe("2026-12-26T08:00:00.000Z");

    // Advance past until and trigger timer check.
    h.advanceTo("2026-12-26T08:00:01Z");
    await Effect.runPromise(restarted.processDue(new Date("2026-12-26T08:00:01Z"), () => true));
    expect(restarted.isActive()).toBe(false);
    expect(h.getAgent("a1")?.provider).toBe("claude");
    expect(h.getAgent("a1")?.model).toBe("claude-sonnet-5-6");
  });

  it("keeps person changes, still restores usage-limit moves, skips deleted agents, and retries failed restores", async () => {
    const h = createHarness({
      agents: [
        makeAgent({
          id: "person-main",
          name: "Person Main",
          provider: "claude",
          model: "claude-sonnet-5-6",
        }),
        makeAgent({
          id: "person-backup",
          name: "Person Backup",
          provider: "claude",
          model: "claude-sonnet-5-6",
        }),
        makeAgent({
          id: "limit-moved",
          name: "Limit Moved",
          provider: "claude",
          model: "claude-opus-5-6",
          reasoningEffort: "medium",
        }),
        makeAgent({
          id: "gone",
          name: "Deleted",
          provider: "codex",
          model: "gpt-6-2-sol",
        }),
        makeAgent({
          id: "retry-me",
          name: "Retry Me",
          provider: "codex",
          model: "gpt-6-2-sol",
        }),
      ],
    });

    await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-27T00:00:00Z" }));

    // Person changed main model on person-main.
    h.setAgent("person-main", (agent) => {
      agent.provider = "codex";
      agent.model = "gpt-6-3-astra";
    });
    // Person changed backups on person-backup.
    h.setAgent("person-backup", (agent) => {
      agent.backupModels = {
        automatic: true,
        order: [{ provider: "codex", model: "gpt-6-3-astra", reasoningEffort: "medium" }],
      };
    });
    // Usage limit moved limit-moved off Google back to its backup, recording usageLimitReturn = applied Google model.
    h.setAgent("limit-moved", (agent) => {
      agent.provider = "claude";
      agent.model = "claude-opus-5-6";
      agent.usageLimitReturn = {
        provider: "antigravity",
        model: "gemini-4-neon",
        reasoningEffort: "high",
      };
    });
    // Deleted agent.
    h.deleteAgent("gone");
    // Fail restore once for retry-me.
    h.failRestore.add("retry-me");

    const stopped = await Effect.runPromise(h.mode.stop());
    expect(stopped.active).toBe(false);
    expect(stopped.phase).toBe("restoring");
    expect(stopped.agents.find((entry) => entry.agentId === "person-main")?.status).toBe("person-changed");
    expect(h.getAgent("person-main")?.model).toBe("gpt-6-3-astra");
    expect(stopped.agents.find((entry) => entry.agentId === "person-backup")?.status).toBe("person-changed");
    expect(h.getAgent("person-backup")?.backupModels?.order[0]?.model).toBe("gpt-6-3-astra");
    expect(h.getAgent("limit-moved")?.provider).toBe("claude");
    expect(h.getAgent("limit-moved")?.model).toBe("claude-opus-5-6");
    expect(h.getAgent("limit-moved")?.usageLimitReturn).toBeUndefined();
    expect(stopped.agents.find((entry) => entry.agentId === "gone")?.status).toBe("deleted");
    expect(stopped.agents.find((entry) => entry.agentId === "retry-me")?.status).toBe("restore-failed");
    const reconcilesBeforeRetry = h.reconcileCount();

    // Retry on the next timer tick after clearing the failure.
    h.failRestore.clear();
    const retryAt = h.mode.nextDueAt();
    expect(retryAt).not.toBeNull();
    h.advanceTo(retryAt ?? "2026-12-26T05:02:00Z");
    await Effect.runPromise(h.mode.processDue(new Date(retryAt ?? "2026-12-26T05:02:00Z"), () => true));
    expect(h.mode.status().phase).toBe("idle");
    expect(h.reconcileCount()).toBe(reconcilesBeforeRetry + 1);
    expect(h.getAgent("retry-me")?.provider).toBe("codex");
    expect(h.getAgent("retry-me")?.model).toBe("gpt-6-2-sol");
  });

  it("saves usageLimitReturn as the normal model when starting during a limit backup", async () => {
    const h = createHarness({
      agents: [
        makeAgent({
          id: "on-backup",
          name: "On Backup",
          provider: "codex",
          model: "gpt-6-2-sol",
          reasoningEffort: "medium",
          usageLimitReturn: {
            provider: "claude",
            model: "claude-opus-5-6",
            reasoningEffort: "medium",
          },
        }),
      ],
    });

    const started = await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-27T00:00:00Z" }));
    expect(started.agents[0]?.normalModel).toMatchObject({ provider: "claude", model: "claude-opus-5-6" });
    await Effect.runPromise(h.mode.stop());
    expect(h.getAgent("on-backup")?.provider).toBe("claude");
    expect(h.getAgent("on-backup")?.model).toBe("claude-opus-5-6");
    expect(h.getAgent("on-backup")?.usageLimitReturn).toBeUndefined();
  });

  it("reports unchanged instead of person-changed after a crash mid-start or mid-restore", async () => {
    const h = createHarness({
      agents: [
        makeAgent({
          id: "crashed-agent",
          name: "Crashed Agent",
          provider: "claude",
          model: "claude-sonnet-5-6",
          reasoningEffort: "medium",
          backupModels: {
            automatic: true,
            order: [{ provider: "codex", model: "gpt-6-2-sol", reasoningEffort: "medium" }],
          },
        }),
      ],
    });

    await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-27T00:00:00Z" }));

    // Simulate crash before SQLite write on start (or after SQLite restore on stop before final persist).
    h.setAgent("crashed-agent", (agent) => {
      agent.provider = "claude";
      agent.model = "claude-sonnet-5-6";
      agent.reasoningEffort = "medium";
      agent.backupModels = {
        automatic: true,
        order: [{ provider: "codex", model: "gpt-6-2-sol", reasoningEffort: "medium" }],
      };
    });

    const stopped = await Effect.runPromise(h.mode.stop());
    expect(stopped.phase).toBe("idle");
    expect(stopped.agents.find((entry) => entry.agentId === "crashed-agent")?.status).toBe("unchanged");
  });

  it("allows unpinned pooled-account shifts on the same model and still preserves explicit person pins", async () => {
    const dir = makeTempDir();
    const statePath = join(dir, FREE_RESET_STATE_FILE);
    let agents: AgentSummary[] = [
      makeAgent({
        id: "pool-agent",
        name: "Pool Agent",
        provider: "claude",
        model: "claude-sonnet-5-6",
        reasoningEffort: "medium",
      }),
      makeAgent({
        id: "pinned-by-person",
        name: "Pinned By Person",
        provider: "claude",
        model: "claude-sonnet-5-6",
        reasoningEffort: "medium",
      }),
    ];
    const mode = new FreeResetMode(statePath, {
      listAgents: () => agents.map((agent) => structuredClone(agent)),
      agentModels: (choice) => CATALOG.filter((model) => model.provider === choice.provider),
      providerReady: () => true,
      applyAgent: (input) =>
        Effect.sync(() => {
          agents = agents.map((agent) => {
            if (agent.id !== input.agentId) return agent;
            const next = structuredClone(agent);
            next.provider = input.provider;
            next.model = input.model;
            next.reasoningEffort = input.reasoningEffort;
            // Simulate #applyAgentUpdate choosing an unpinned pooled account.
            next.providerAccountId = "pool-acct-1";
            delete next.pinnedAccountId;
            if (input.backupModels === null) delete next.backupModels;
            else next.backupModels = structuredClone(input.backupModels);
            return next;
          });
          const updated = agents.find((agent) => agent.id === input.agentId);
          if (!updated) throw new Error("Agent missing");
          return updated;
        }),
      restoreAgent: (input) =>
        Effect.sync(() => {
          agents = agents.map((agent) => {
            if (agent.id !== input.agentId) return agent;
            const next = structuredClone(agent);
            next.provider = input.provider;
            next.model = input.model;
            next.reasoningEffort = input.reasoningEffort;
            if (input.providerAccountId) next.providerAccountId = input.providerAccountId;
            else delete next.providerAccountId;
            if (input.pinnedAccountId) next.pinnedAccountId = input.pinnedAccountId;
            else delete next.pinnedAccountId;
            if (input.backupModels === null) delete next.backupModels;
            else next.backupModels = structuredClone(input.backupModels);
            if (input.usageLimitReturn === null) delete next.usageLimitReturn;
            else next.usageLimitReturn = structuredClone(input.usageLimitReturn);
            return next;
          });
          const updated = agents.find((agent) => agent.id === input.agentId);
          if (!updated) throw new Error("Agent missing");
          return updated;
        }),
      reconcileBoard: () => {},
      armTimer: () => {},
      now: () => new Date("2026-12-26T05:00:00.000Z"),
    });

    await Effect.runPromise(mode.start({ family: "google", until: "2026-12-27T00:00:00Z" }));

    // Simulate unpinned pool rotation (move: "pool") on pool-agent.
    agents = agents.map((agent) =>
      agent.id === "pool-agent" ? { ...agent, providerAccountId: "pool-acct-2" } : agent,
    );
    // Simulate a person explicitly pinning another account on pinned-by-person.
    agents = agents.map((agent) =>
      agent.id === "pinned-by-person"
        ? { ...agent, providerAccountId: "personal-acct-9", pinnedAccountId: "personal-acct-9" }
        : agent,
    );

    const stopped = await Effect.runPromise(mode.stop());
    expect(stopped.agents.find((entry) => entry.agentId === "pool-agent")?.status).toBe("unchanged");
    expect(agents.find((agent) => agent.id === "pool-agent")).toMatchObject({
      provider: "claude",
      model: "claude-sonnet-5-6",
    });
    expect(stopped.agents.find((entry) => entry.agentId === "pinned-by-person")?.status).toBe("person-changed");
    expect(agents.find((agent) => agent.id === "pinned-by-person")).toMatchObject({
      providerAccountId: "personal-acct-9",
      pinnedAccountId: "personal-acct-9",
    });
  });

  it("keeps a damaged state file untouched and does not crash", () => {
    const dir = makeTempDir();
    const statePath = join(dir, FREE_RESET_STATE_FILE);
    writeFileSync(statePath, "{not valid json", { mode: 0o600 });

    const h = createHarness({ dir, agents: [makeAgent({ id: "a1", name: "One" })] });
    expect(h.mode.isActive()).toBe(false);
    expect(h.mode.isDamaged()).toBe(true);
    expect(readFileSync(statePath, "utf8")).toBe("{not valid json");
    expect(h.mode.status().note).toContain("damaged");
  });

  it("disables mixed-family rule, prompt text, and Board holds while active without changing saved channel settings", async () => {
    const root = makeTempDir("openbot-free-reset-board-");
    const db = new OpenBotDatabase(root);
    await Effect.runPromise(db.initialize());
    try {
      const alpha = makeAgent({ id: "a1", name: "Alpha", provider: "antigravity", model: "gemini-4-neon" });
      const beta = makeAgent({ id: "a2", name: "Beta", provider: "antigravity", model: "gemini-helium" });
      const agents = [alpha, beta];
      let freeResetActive = false;
      const mailbox = new MailboxStore(root, root, db);
      const images = new ChannelImages(root);
      const channels = new ChannelService(db, mailbox, images, {
        agents: () => agents,
        generate: () => Effect.succeed(""),
        schedule: () => {},
        interrupt: () => Effect.void,
        busy: () => false,
        usageLimited: () => false,
        changed: () => {},
        error: () => {},
        localActor: () => ({ id: "p1", name: "User" }),
        freeResetActive: () => freeResetActive,
      });
      await Effect.runPromise(
        channels.command(
          {
            type: "save",
            operationId: "create-1",
            channelId: "ch-1",
            draft: {
              name: "Dev",
              title: "",
              instructions: "",
              members: [{ agentId: "a1" }, { agentId: "a2" }],
              leadAgentId: "a1",
              requireMixedModelFamilies: true,
            },
          },
          { id: "p1", name: "User" },
        ),
      );
      const channel = channels.store.get("ch-1");
      const noHold = { quotaHold: () => null };

      expect(channelModelFamilyAvailability(channel, agents, noHold).requireMixedModelFamilies).toBe(true);
      expect(
        channelModelFamilyAvailability(channel, agents, noHold, { freeResetActive: true }).requireMixedModelFamilies,
      ).toBe(false);
      expect(channels.store.get("ch-1").requireMixedModelFamilies).toBe(true);

      const memories = new ChannelMemoryStore(db);
      freeResetActive = true;
      const history = new ChannelHistory(
        channels.store,
        () => Effect.succeed(""),
        memories,
        () => freeResetActive,
      );
      const task = {
        id: "t1",
        channelId: "ch-1",
        parentTaskId: null,
        rootTaskId: "t1",
        ownerAgentId: "a1",
        requestMessageId: "m1",
        instruction: "Check mixed models",
        expectedResult: "Done",
        attachmentDraftIds: [],
        sourceMessageIds: [],
        dependencies: [],
        resources: [],
        state: "queued" as const,
        revision: 0,
        assignmentCount: 0,
        error: null,
      };
      const onPacket = await Effect.runPromise(history.prepare(task, alpha, null, []));
      expect(onPacket.channelFacts).toContain('"requireMixedModelFamilies":false');
      expect(onPacket.text).toContain("mixed-model deferral guard is off");

      freeResetActive = false;
      const offPacket = await Effect.runPromise(history.prepare(task, alpha, null, []));
      expect(offPacket.channelFacts).toContain('"requireMixedModelFamilies":true');
      expect(offPacket.text).toContain("awaiting-mixed-models");

      const board = new ChannelBoardService({
        channels,
        hooks: {
          changed: () => {},
          emitError: () => {},
          timeZone: () => "UTC",
          canAccessChannel: () => true,
          quotaHold: () => ({ waiting: false, resetsAt: null }),
          requireMixedModelFamilies: () =>
            !freeResetActive && (channels.store.get("ch-1").requireMixedModelFamilies ?? true),
          mixedModelFamiliesAvailable: () => false,
        },
      });
      await Effect.runPromise(
        board.create(
          {
            title: "Parked task",
            description: "Deferred while single-family.",
            channelId: "ch-1",
            startAt: "2026-12-26T05:00:00.000Z",
            tags: [AWAITING_MIXED_MODELS_TAG],
            released: false,
          },
          { personId: "p1", name: "User" },
        ),
      );

      freeResetActive = true;
      await Effect.runPromise(board.reconcileMixedModelDeferrals("ch-1"));
      const cards = board.listChannelCards("ch-1", { personId: "p1", name: "User" });
      expect(cards[0]?.released).toBe(true);
      expect(cards[0]?.tags).not.toContain(AWAITING_MIXED_MODELS_TAG);
      expect(channels.store.get("ch-1").requireMixedModelFamilies).toBe(true);
    } finally {
      db.close();
    }
  });

  it("registers free_reset_mode in tool definitions, profile tool names, and guidance", () => {
    expect(OPENBOT_TOOL_DEFINITIONS.some((tool) => tool.name === "free_reset_mode")).toBe(true);
    expect(PROFILE_TOOL_NAMES.has("free_reset_mode")).toBe(true);
    const guidance = toolGuidance("openbot", "free_reset_mode").join(" ");
    expect(guidance).toContain("openbot.free_reset_mode");
    expect(guidance).toContain("do not change agents one by one");
  });

  it("holds post-free-reset review cards until idle and another family is available, deduplicates, and avoids review loops", async () => {
    const root = makeTempDir("openbot-free-reset-review-");
    const db = new OpenBotDatabase(root);
    await Effect.runPromise(db.initialize());
    try {
      const alpha = makeAgent({ id: "a1", name: "Alpha", provider: "antigravity", model: "gemini-4-neon" });
      const beta = makeAgent({ id: "a2", name: "Beta", provider: "antigravity", model: "gemini-helium" });
      let phase: "idle" | "active" | "restoring" = "active";
      let availableFamilies: string[] = ["google"];
      const mailbox = new MailboxStore(root, root, db);
      const images = new ChannelImages(root);
      const channels = new ChannelService(db, mailbox, images, {
        agents: () => [alpha, beta],
        generate: () => Effect.succeed(""),
        schedule: () => {},
        interrupt: () => Effect.void,
        busy: () => false,
        usageLimited: () => false,
        changed: () => {},
        error: () => {},
        localActor: () => ({ id: "p1", name: "User" }),
        freeResetActive: () => phase === "active",
      });
      await Effect.runPromise(
        channels.command(
          {
            type: "save",
            operationId: "create-review-ch",
            channelId: "ch-r1",
            draft: {
              name: "Review",
              title: "",
              instructions: "",
              members: [{ agentId: "a1" }, { agentId: "a2" }],
              leadAgentId: "a1",
              requireMixedModelFamilies: true,
            },
          },
          { id: "p1", name: "User" },
        ),
      );
      const board = new ChannelBoardService({
        channels,
        hooks: {
          changed: () => {},
          emitError: () => {},
          timeZone: () => "UTC",
          canAccessChannel: () => true,
          quotaHold: () => ({ waiting: false, resetsAt: null }),
          requireMixedModelFamilies: () =>
            phase !== "active" && (channels.store.get("ch-r1").requireMixedModelFamilies ?? true),
          mixedModelFamiliesAvailable: () => availableFamilies.length >= 2,
          availableModelFamilies: () => availableFamilies,
          freeResetPhase: () => phase,
        },
      });

      channels.store.update(
        channels.store.get("ch-r1"),
        {
          messages: [
            {
              id: "msg-101",
              channelId: "ch-r1",
              sequence: 1,
              author: { kind: "member", id: "p1", name: "User" },
              taskId: "task-101",
              superseded: false,
              message: {
                id: "msg-101",
                author: "user",
                text: "Add persistent free-reset settings",
                createdAt: "2026-12-26T04:55:00.000Z",
                status: "completed",
              },
            },
            {
              id: "msg-remote-1",
              channelId: "ch-r1",
              sequence: 2,
              author: { kind: "member", id: "remote-p2", name: "Remote Member" },
              taskId: "task-remote-1",
              superseded: false,
              message: {
                id: "msg-remote-1",
                author: "user",
                text: "Remote member task",
                createdAt: "2026-12-26T04:56:00.000Z",
                status: "completed",
              },
            },
            {
              id: "msg-agent-1",
              channelId: "ch-r1",
              sequence: 3,
              author: { kind: "member", id: "agent:a1", name: "Alpha" },
              taskId: "task-agent-1",
              superseded: false,
              message: {
                id: "msg-agent-1",
                author: "user",
                text: "Agent handoff task",
                createdAt: "2026-12-26T04:57:00.000Z",
                status: "completed",
              },
            },
          ],
        },
        "seed-review-msgs",
      );

      const missingAttempt = board.queuePostFreeResetReview({
        channelId: "ch-r1",
        rootTaskId: "task-missing",
        requestMessageId: "msg-missing",
        producedByAgentName: "Alpha",
        producedFamily: "google",
        summary: "Missing request message",
      });
      expect(missingAttempt.created).toBe(false);
      expect(missingAttempt.cardId).toBeNull();

      const agentAttempt = board.queuePostFreeResetReview({
        channelId: "ch-r1",
        rootTaskId: "task-agent-1",
        requestMessageId: "msg-agent-1",
        producedByAgentName: "Alpha",
        producedFamily: "google",
        summary: "Agent handoff task",
      });
      expect(agentAttempt.created).toBe(false);
      expect(agentAttempt.cardId).toBeNull();

      const first = board.queuePostFreeResetReview({
        channelId: "ch-r1",
        rootTaskId: "task-101",
        requestMessageId: "msg-101",
        producedByAgentName: "Alpha",
        producedFamily: "google",
        summary: "Add persistent free-reset settings",
      });
      const dup = board.queuePostFreeResetReview({
        channelId: "ch-r1",
        rootTaskId: "task-101",
        requestMessageId: "msg-101",
        producedByAgentName: "Alpha",
        producedFamily: "google",
        summary: "Add persistent free-reset settings",
      });
      expect(first.created).toBe(true);
      expect(dup.created).toBe(false);
      expect(dup.cardId).toBe(first.cardId);

      const remoteCard = board.queuePostFreeResetReview({
        channelId: "ch-r1",
        rootTaskId: "task-remote-1",
        requestMessageId: "msg-remote-1",
        producedByAgentName: "Alpha",
        producedFamily: "google",
        summary: "Remote member task",
      });
      expect(remoteCard.created).toBe(true);

      await Effect.runPromise(board.reconcileMixedModelDeferrals("ch-r1"));
      let cards = board.listChannelCards("ch-r1", { personId: "p1", name: "User" });
      expect(cards).toHaveLength(2);
      const localCardView = cards.find((card) => card.id === first.cardId);
      const remoteCardView = cards.find((card) => card.id === remoteCard.cardId);
      expect(localCardView?.createdByPersonId).toBe("p1");
      expect(localCardView?.createdByName).toBe("User");
      expect(remoteCardView?.createdByPersonId).toBe("remote-p2");
      expect(remoteCardView?.createdByName).toBe("Remote Member");
      expect(localCardView?.released).toBe(false);
      expect(localCardView?.tags).toEqual([
        AWAITING_MIXED_MODELS_TAG,
        POST_FREE_RESET_REVIEW_TAG,
        freeResetFamilyTag("google"),
      ]);
      expect(localCardView?.description).toContain("task-101");
      expect(localCardView?.description).toContain("google");

      phase = "restoring";
      availableFamilies = ["anthropic", "google"];
      await Effect.runPromise(board.reconcileMixedModelDeferrals("ch-r1"));
      cards = board.listChannelCards("ch-r1", { personId: "p1", name: "User" });
      expect(cards.every((card) => !card.released)).toBe(true);

      phase = "idle";
      availableFamilies = ["google"];
      await Effect.runPromise(board.reconcileMixedModelDeferrals("ch-r1"));
      cards = board.listChannelCards("ch-r1", { personId: "p1", name: "User" });
      expect(cards.every((card) => !card.released)).toBe(true);

      availableFamilies = ["anthropic", "google"];
      await Effect.runPromise(board.reconcileMixedModelDeferrals("ch-r1"));
      cards = board.listChannelCards("ch-r1", { personId: "p1", name: "User" });
      const releasedLocal = cards.find((card) => card.id === first.cardId);
      const releasedRemote = cards.find((card) => card.id === remoteCard.cardId);
      expect(releasedLocal?.released).toBe(true);
      expect(releasedLocal?.tags).not.toContain(AWAITING_MIXED_MODELS_TAG);
      expect(releasedLocal?.tags).toContain(POST_FREE_RESET_REVIEW_TAG);
      expect(releasedLocal?.tags).toContain(freeResetFamilyTag("google"));
      expect(releasedRemote?.released).toBe(true);
      if (releasedRemote?.requestMessageId) {
        const dispatchedMessage = channels.store.message("ch-r1", releasedRemote.requestMessageId);
        expect(dispatchedMessage?.author).toEqual({
          kind: "member",
          id: "remote-p2",
          name: "Remote Member",
        });
      }

      const dispatchedRequestId = releasedLocal?.requestMessageId;
      if (dispatchedRequestId) {
        const loopAttempt = board.queuePostFreeResetReview({
          channelId: "ch-r1",
          rootTaskId: "task-review-loop",
          requestMessageId: dispatchedRequestId,
          producedByAgentName: "Beta",
          producedFamily: "anthropic",
          summary: "Review follow-up",
        });
        expect(loopAttempt.created).toBe(false);
        expect(loopAttempt.cardId).toBeNull();
      }

      // Routine-originated root tasks must not create post-free-reset review cards.
      channels.store.update(
        channels.store.get("ch-r1"),
        {
          messages: [
            {
              id: "msg-routine-1",
              channelId: "ch-r1",
              sequence: 4,
              author: { kind: "member", id: "routine:daily-check", name: "Daily Check" },
              taskId: "task-routine-1",
              superseded: false,
              message: {
                id: "msg-routine-1",
                author: "user",
                text: "Run scheduled check",
                createdAt: "2026-12-26T05:00:00.000Z",
                status: "completed",
              },
            },
          ],
        },
        "seed-routine-msg",
      );
      const routineAttempt = board.queuePostFreeResetReview({
        channelId: "ch-r1",
        rootTaskId: "task-routine-1",
        requestMessageId: "msg-routine-1",
        producedByAgentName: "Alpha",
        producedFamily: "google",
        summary: "Run scheduled check",
      });
      expect(routineAttempt.created).toBe(false);
      expect(routineAttempt.cardId).toBeNull();
      expect(board.listChannelCards("ch-r1", { personId: "p1", name: "User" })).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it("isolates synchronous throws and Effect defects from applyAgent and restoreAgent hooks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-free-reset-defect-"));
    tempDirs.push(dir);
    let agents: AgentSummary[] = [
      makeAgent({ id: "a1", name: "Alpha", provider: "claude", model: "claude-sonnet-5-6", reasoningEffort: "medium" }),
      makeAgent({ id: "a2", name: "Beta", provider: "claude", model: "claude-sonnet-5-6", reasoningEffort: "medium" }),
    ];
    let armCount = 0;
    const now = new Date("2026-12-26T04:00:00.000Z");
    const mode = new FreeResetMode(join(dir, FREE_RESET_STATE_FILE), {
      listAgents: () => agents.map((agent) => structuredClone(agent)),
      agentModels: (choice) => CATALOG.filter((model) => model.provider === choice.provider),
      providerReady: () => true,
      applyAgent: (input) => {
        if (input.agentId === "a1") throw new Error("sync apply throw");
        agents = agents.map((agent) =>
          agent.id === input.agentId
            ? {
                ...agent,
                provider: input.provider,
                model: input.model,
                reasoningEffort: input.reasoningEffort,
                ...(input.backupModels ? { backupModels: input.backupModels } : {}),
              }
            : agent,
        );
        const updated = agents.find((agent) => agent.id === input.agentId);
        return updated ? Effect.succeed(updated) : Effect.fail({ cause: new Error("missing") });
      },
      restoreAgent: (input) => {
        if (input.agentId === "a2") return Effect.die(new Error("defect restore failure"));
        return Effect.fail({ cause: new Error("unexpected") });
      },
      reconcileBoard: () => {},
      armTimer: () => {
        armCount += 1;
      },
      now: () => now,
    });

    const started = await Effect.runPromise(mode.start({ family: "google", until: "2026-12-26T12:00:00.000Z" }));
    expect(started.phase).toBe("active");
    expect(started.agents.find((a) => a.agentId === "a1")?.status).toBe("start-failed");
    expect(started.agents.find((a) => a.agentId === "a1")?.problem).toContain("sync apply throw");
    expect(started.agents.find((a) => a.agentId === "a2")?.status).toBe("active");
    expect(armCount).toBe(1);

    const stopped = await Effect.runPromise(mode.stop());
    expect(stopped.phase).toBe("restoring");
    expect(stopped.agents.find((a) => a.agentId === "a2")?.status).toBe("restore-failed");
    expect(stopped.agents.find((a) => a.agentId === "a2")?.problem).toContain("defect restore failure");
    expect(armCount).toBe(2);
  });

  it("treats effort-only manual edits as person-changed and re-reads agents inside restoreAll", async () => {
    const h = createHarness({
      agents: [
        makeAgent({
          id: "a1",
          name: "Alpha",
          provider: "claude",
          model: "claude-sonnet-5-6",
          reasoningEffort: "medium",
        }),
        makeAgent({
          id: "a2",
          name: "Beta",
          provider: "claude",
          model: "claude-sonnet-5-6",
          reasoningEffort: "medium",
        }),
      ],
      onRestore: (agentId) => {
        if (agentId === "a1") {
          h.setAgent("a2", (agent) => {
            agent.reasoningEffort = "low";
          });
        }
      },
    });
    await Effect.runPromise(h.mode.start({ family: "google", until: "2026-12-26T12:00:00.000Z" }));
    const stopped = await Effect.runPromise(h.mode.stop());
    expect(stopped.phase).toBe("idle");
    expect(stopped.agents.find((a) => a.agentId === "a1")?.status).toBe("unchanged");
    expect(stopped.agents.find((a) => a.agentId === "a2")?.status).toBe("person-changed");
    expect(stopped.agents.find((a) => a.agentId === "a2")?.problem).toContain("reasoning effort");
    expect(h.getAgent("a2")?.reasoningEffort).toBe("low");
  });

  it("re-checks until inside the lock when processDue races with start extending the session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openbot-free-reset-race-"));
    tempDirs.push(dir);
    let agents: AgentSummary[] = [
      makeAgent({ id: "a1", name: "Alpha", provider: "claude", model: "claude-sonnet-5-6", reasoningEffort: "medium" }),
    ];
    let now = new Date("2026-12-26T04:00:00.000Z");
    let restoreCalls = 0;
    const finishRef: { current: (() => void) | null } = { current: null };
    let signalFirstApply!: () => void;
    const firstApplyStarted = new Promise<void>((resolve) => {
      signalFirstApply = resolve;
    });
    const mode = new FreeResetMode(join(dir, FREE_RESET_STATE_FILE), {
      listAgents: () => agents.map((agent) => structuredClone(agent)),
      agentModels: (choice) => CATALOG.filter((model) => model.provider === choice.provider),
      providerReady: () => true,
      applyAgent: (input) =>
        Effect.promise(
          () =>
            new Promise<AgentSummary>((resolve) => {
              finishRef.current = () => {
                agents = agents.map((agent) =>
                  agent.id === input.agentId
                    ? {
                        ...agent,
                        provider: input.provider,
                        model: input.model,
                        reasoningEffort: input.reasoningEffort,
                        ...(input.backupModels ? { backupModels: input.backupModels } : {}),
                      }
                    : agent,
                );
                const updated = agents.find((agent) => agent.id === input.agentId);
                if (!updated) throw new Error("missing");
                resolve(updated);
              };
              signalFirstApply();
            }),
        ),
      restoreAgent: () => {
        restoreCalls += 1;
        return Effect.fail({ cause: new Error("should not restore") });
      },
      reconcileBoard: () => {},
      armTimer: () => {},
      now: () => now,
    });

    const firstStart = Effect.runPromise(mode.start({ family: "google", until: "2026-12-26T05:00:00.000Z" }));
    await firstApplyStarted;
    now = new Date("2026-12-26T05:00:00.000Z");
    const extendPromise = Effect.runPromise(mode.start({ family: "google", until: "2026-12-26T09:00:00.000Z" }));
    const duePromise = Effect.runPromise(mode.processDue(new Date("2026-12-26T05:00:00.000Z"), () => true));
    finishRef.current?.();
    await Promise.all([firstStart, extendPromise, duePromise]);
    expect(mode.isActive()).toBe(true);
    expect(mode.until()).toBe("2026-12-26T09:00:00.000Z");
    expect(restoreCalls).toBe(0);
  });

  it("skips excluded agents across start, stop, restart, and prunes deleted IDs from status", async () => {
    const dir = makeTempDir();
    let excludedIds = ["opus-reserve", "deleted-agent"];
    const applied: string[] = [];
    const restored: string[] = [];
    const opusBackups = {
      automatic: false,
      order: [{ provider: "codex" as const, model: "gpt-6-3-astra", reasoningEffort: "medium" as const }],
    };
    const harness = createHarness({
      dir,
      agents: [
        makeAgent({
          id: "worker",
          name: "Worker",
          provider: "claude",
          model: "claude-sonnet-5-6",
          reasoningEffort: "medium",
        }),
        makeAgent({
          id: "opus-reserve",
          name: "Opus",
          provider: "claude",
          model: "claude-opus-5-6",
          reasoningEffort: "medium",
          backupModels: opusBackups,
        }),
      ],
      excludedAgentIds: () => excludedIds,
      onApply: (id) => applied.push(id),
      onRestore: (id) => restored.push(id),
    });

    const started = await Effect.runPromise(
      harness.mode.start({ family: "google", until: "2026-12-27T07:42:00+08:00" }),
    );
    expect(started.active).toBe(true);
    expect(started.excludedAgentIds).toEqual(["opus-reserve"]);
    expect(applied).toEqual(["worker"]);
    expect(harness.getAgent("worker")?.provider).toBe("antigravity");
    expect(harness.getAgent("opus-reserve")).toMatchObject({
      provider: "claude",
      model: "claude-opus-5-6",
      reasoningEffort: "medium",
      backupModels: opusBackups,
    });
    expect(started.agents.find((agent) => agent.agentId === "opus-reserve")).toMatchObject({
      status: "excluded",
      freeResetModel: null,
    });
    expect(started.agents.find((agent) => agent.agentId === "worker")?.status).toBe("active");

    // Changing excludedAgentIds mid-session does not alter the in-flight session until next start.
    excludedIds = ["opus-reserve", "worker"];
    const midStatus = harness.mode.status();
    expect(midStatus.agents.find((agent) => agent.agentId === "worker")?.status).toBe("active");
    expect(midStatus.agents.find((agent) => agent.agentId === "opus-reserve")?.status).toBe("excluded");

    // Simulate restart mid-session: excluded flag persists in free-reset-mode.json.
    const reloaded = harness.makeMode();
    expect(reloaded.status().agents.find((agent) => agent.agentId === "opus-reserve")).toMatchObject({
      status: "excluded",
      freeResetModel: null,
    });

    // Stop restores worker only; opus-reserve is untouched and reported excluded.
    const stopped = await Effect.runPromise(reloaded.stop());
    expect(stopped.phase).toBe("idle");
    expect(restored).toEqual(["worker"]);
    expect(stopped.agents.find((agent) => agent.agentId === "opus-reserve")).toMatchObject({
      status: "excluded",
      freeResetModel: null,
    });
    expect(harness.getAgent("opus-reserve")).toMatchObject({
      provider: "claude",
      model: "claude-opus-5-6",
      backupModels: opusBackups,
    });

    // Next start uses the updated excludedAgentIds, so both agents are now skipped.
    applied.length = 0;
    const secondStart = await Effect.runPromise(
      reloaded.start({ family: "google", until: "2026-12-28T07:42:00+08:00" }),
    );
    expect(applied).toEqual([]);
    expect(secondStart.agents.find((agent) => agent.agentId === "opus-reserve")?.status).toBe("excluded");
    expect(secondStart.agents.find((agent) => agent.agentId === "worker")?.status).toBe("excluded");
    expect(secondStart.excludedAgentIds).toEqual(["opus-reserve", "worker"]);

    // Deleting an agent prunes its ID from status output.
    harness.deleteAgent("worker");
    expect(reloaded.status().excludedAgentIds).toEqual(["opus-reserve"]);
  });

  it("loads existing free-reset-mode.json files saved without an excluded field", () => {
    const dir = makeTempDir();
    const statePath = join(dir, FREE_RESET_STATE_FILE);
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        phase: "active",
        family: "google",
        startedAt: "2026-12-26T05:00:00.000Z",
        until: "2026-12-27T07:42:00.000Z",
        retryAfter: null,
        agents: [
          {
            agentId: "worker",
            name: "Worker",
            saved: {
              provider: "claude",
              model: "claude-sonnet-5-6",
              reasoningEffort: "medium",
              fastMode: null,
              ultrafast: null,
              providerAccountId: null,
              pinnedAccountId: null,
              backupModels: null,
              usageLimitReturn: null,
            },
            applied: {
              provider: "antigravity",
              model: "gemini-helium",
              reasoningEffort: "high",
              providerAccountId: null,
              backupModels: null,
            },
          },
        ],
      }),
    );
    const harness = createHarness({
      dir,
      agents: [
        makeAgent({
          id: "worker",
          name: "Worker",
          provider: "antigravity",
          model: "gemini-helium",
          reasoningEffort: "high",
        }),
      ],
    });
    expect(harness.mode.isDamaged()).toBe(false);
    expect(harness.mode.isActive()).toBe(true);
    expect(harness.mode.status().agents[0]?.status).toBe("active");
  });

  it("keeps applied settings and restores on stop when applyAgent commits then fails or throws", async () => {
    const dir = makeTempDir();
    const statePath = join(dir, FREE_RESET_STATE_FILE);
    let agents: AgentSummary[] = [
      makeAgent({
        id: "throw-after-commit",
        name: "Thrower",
        provider: "claude",
        model: "claude-sonnet-5-6",
        reasoningEffort: "medium",
      }),
      makeAgent({
        id: "fail-after-commit",
        name: "Failer",
        provider: "claude",
        model: "claude-opus-5-6",
        reasoningEffort: "medium",
      }),
    ];
    const restored: string[] = [];
    const mode = new FreeResetMode(statePath, {
      listAgents: () => agents.map((agent) => structuredClone(agent)),
      agentModels: (choice) => CATALOG.filter((model) => model.provider === choice.provider),
      providerReady: () => true,
      applyAgent: (input) => {
        agents = agents.map((agent) =>
          agent.id === input.agentId
            ? {
                ...agent,
                provider: input.provider,
                model: input.model,
                reasoningEffort: input.reasoningEffort,
                ...(input.backupModels ? { backupModels: input.backupModels } : {}),
              }
            : agent,
        );
        if (input.agentId === "throw-after-commit") {
          throw new Error("boom after commit");
        }
        return Effect.fail({ cause: new Error("typed failure after commit") });
      },
      restoreAgent: (input) =>
        Effect.sync(() => {
          restored.push(input.agentId);
          const updated: AgentSummary = {
            ...makeAgent({ id: input.agentId, name: input.agentId }),
            provider: input.provider,
            model: input.model,
            reasoningEffort: input.reasoningEffort,
            ...(input.backupModels ? { backupModels: input.backupModels } : {}),
          };
          agents = agents.map((agent) => (agent.id === input.agentId ? updated : agent));
          return updated;
        }),
      reconcileBoard: () => {},
      armTimer: () => {},
      now: () => new Date("2026-12-26T05:00:00.000Z"),
    });

    const started = await Effect.runPromise(mode.start({ family: "google", until: "2026-12-27T07:42:00+08:00" }));
    expect(started.agents).toMatchObject([
      {
        agentId: "throw-after-commit",
        status: "start-failed",
        problem: "boom after commit",
        freeResetModel: { provider: "antigravity" },
      },
      {
        agentId: "fail-after-commit",
        status: "start-failed",
        problem: "typed failure after commit",
        freeResetModel: { provider: "antigravity" },
      },
    ]);

    const stopped = await Effect.runPromise(mode.stop());
    expect(stopped.phase).toBe("idle");
    expect(restored).toEqual(["throw-after-commit", "fail-after-commit"]);
    expect(agents.find((agent) => agent.id === "throw-after-commit")).toMatchObject({
      provider: "claude",
      model: "claude-sonnet-5-6",
      reasoningEffort: "medium",
    });
    expect(agents.find((agent) => agent.id === "fail-after-commit")).toMatchObject({
      provider: "claude",
      model: "claude-opus-5-6",
      reasoningEffort: "medium",
    });
  });

  it("keeps applied settings if re-reading the agent after applyAgent failure throws", async () => {
    const dir = makeTempDir();
    const statePath = join(dir, FREE_RESET_STATE_FILE);
    let readCalls = 0;
    const restored: string[] = [];
    let agents: AgentSummary[] = [
      makeAgent({
        id: "a1",
        name: "Alpha",
        provider: "claude",
        model: "claude-sonnet-5-6",
        reasoningEffort: "medium",
      }),
    ];
    const mode = new FreeResetMode(statePath, {
      listAgents: () => {
        readCalls += 1;
        // Call 1: initial start snapshot, Call 2: loop read before apply, Call 3: re-read after apply failure.
        if (readCalls === 3) throw new Error("transient read failure");
        return agents.map((agent) => structuredClone(agent));
      },
      agentModels: (choice) => CATALOG.filter((model) => model.provider === choice.provider),
      providerReady: () => true,
      applyAgent: (input) => {
        agents = agents.map((agent) =>
          agent.id === input.agentId
            ? {
                ...agent,
                provider: input.provider,
                model: input.model,
                reasoningEffort: input.reasoningEffort,
                ...(input.backupModels ? { backupModels: input.backupModels } : {}),
              }
            : agent,
        );
        return Effect.fail({ cause: new Error("post-commit error") });
      },
      restoreAgent: (input) =>
        Effect.sync(() => {
          restored.push(input.agentId);
          const updated: AgentSummary = {
            ...makeAgent({ id: input.agentId, name: "Alpha" }),
            provider: input.provider,
            model: input.model,
            reasoningEffort: input.reasoningEffort,
          };
          agents = [updated];
          return updated;
        }),
      reconcileBoard: () => {},
      armTimer: () => {},
      now: () => new Date("2026-12-26T05:00:00.000Z"),
    });

    const started = await Effect.runPromise(mode.start({ family: "google", until: "2026-12-27T07:42:00+08:00" }));
    expect(started.agents[0]).toMatchObject({
      agentId: "a1",
      status: "start-failed",
      freeResetModel: { provider: "antigravity" },
    });
    const stopped = await Effect.runPromise(mode.stop());
    expect(stopped.phase).toBe("idle");
    expect(restored).toEqual(["a1"]);
  });

  it("does not treat a usage-limit fallback to the same model on another account with different effort as person-changed", async () => {
    const harness = createHarness({
      agents: [
        makeAgent({
          id: "a1",
          name: "Alpha",
          provider: "claude",
          model: "claude-sonnet-5-6",
          reasoningEffort: "medium",
          backupModels: {
            automatic: true,
            order: [{ provider: "antigravity", model: "gemini-4-neon", reasoningEffort: "high" }],
          },
        }),
      ],
    });

    await Effect.runPromise(harness.mode.start({ family: "google", until: "2026-12-27T07:42:00+08:00" }));
    // Simulate usage-limit fallback to the same provider+model on a different unpinned account with lower effort.
    harness.setAgent("a1", (agent) => {
      agent.providerAccountId = "acct-2";
      agent.reasoningEffort = "medium";
      agent.usageLimitReturn = {
        provider: "antigravity",
        model: "gemini-4-neon",
        reasoningEffort: "high",
        providerAccountId: "acct-1",
      };
    });

    expect(harness.mode.status().agents[0]?.status).toBe("active");
    const stopped = await Effect.runPromise(harness.mode.stop());
    expect(stopped.phase).toBe("idle");
    expect(stopped.agents[0]?.status).toBe("unchanged");
    expect(harness.getAgent("a1")).toMatchObject({
      provider: "claude",
      model: "claude-sonnet-5-6",
      reasoningEffort: "medium",
    });
  });

  it("isolates throws from providerReady/agentModels during model picking so other agents still switch", async () => {
    const dir = makeTempDir();
    const statePath = join(dir, FREE_RESET_STATE_FILE);
    const applied: string[] = [];
    let agents: AgentSummary[] = [
      makeAgent({
        id: "bad-lookup",
        name: "Bad",
        provider: "claude",
        model: "claude-sonnet-5-6",
        reasoningEffort: "medium",
        backupModels: {
          automatic: true,
          order: [{ provider: "antigravity", model: "gemini-4-neon", reasoningEffort: "high" }],
        },
      }),
      makeAgent({
        id: "good",
        name: "Good",
        provider: "claude",
        model: "claude-opus-5-6",
        reasoningEffort: "medium",
      }),
    ];
    let providerCalls = 0;
    const mode = new FreeResetMode(statePath, {
      listAgents: () => agents.map((agent) => structuredClone(agent)),
      agentModels: (choice) => {
        if (choice.provider === "antigravity" && providerCalls === 1) {
          throw new Error("catalog lookup boom");
        }
        return CATALOG.filter((model) => model.provider === choice.provider);
      },
      providerReady: (provider) => {
        if (provider === "antigravity") providerCalls += 1;
        return true;
      },
      applyAgent: (input) =>
        Effect.sync(() => {
          applied.push(input.agentId);
          const updated: AgentSummary = {
            ...makeAgent({ id: input.agentId, name: input.agentId }),
            provider: input.provider,
            model: input.model,
            reasoningEffort: input.reasoningEffort,
            ...(input.backupModels ? { backupModels: input.backupModels } : {}),
          };
          agents = agents.map((agent) => (agent.id === input.agentId ? updated : agent));
          return updated;
        }),
      restoreAgent: () => Effect.fail({ cause: new Error("unused") }),
      reconcileBoard: () => {},
      armTimer: () => {},
      now: () => new Date("2026-12-26T05:00:00.000Z"),
    });

    const started = await Effect.runPromise(mode.start({ family: "google", until: "2026-12-27T07:42:00+08:00" }));
    expect(started.active).toBe(true);
    expect(applied).toEqual(["good"]);
    expect(started.agents.find((agent) => agent.agentId === "bad-lookup")).toMatchObject({
      status: "start-failed",
      problem: "catalog lookup boom",
    });
    expect(started.agents.find((agent) => agent.agentId === "good")?.status).toBe("active");
  });

  it("rejects unknown agent IDs in resolveExcludedAgentIds instead of silently dropping them", () => {
    const liveIds = new Set(["agent-1", "agent-2"]);
    expect(resolveExcludedAgentIds(["agent-1", "agent-1", "agent-2"], liveIds)).toEqual(["agent-1", "agent-2"]);
    expect(() => resolveExcludedAgentIds(["Opus", "agent-1"], liveIds)).toThrow(/Unknown agent ID.*Opus/u);
    expect(() => resolveExcludedAgentIds(["ghost-1", "ghost-2"], liveIds)).toThrow(/ghost-1, ghost-2/u);
  });
});
