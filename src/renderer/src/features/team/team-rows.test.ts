import type { AccountUsage, AccountUsageWindow, ProviderAccountStatus } from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_ACCOUNT_ID } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import {
  agentModelHint,
  type TeamAgent,
  type TeamRowsInput,
  teamMemberRows,
  teamSummary,
} from "@openbot/ui/features/team/team-rows";
import { currentText } from "@openbot/ui/text";
import { describe, expect, it } from "vitest";

const HOUR = 60;
const RESET = 1_900_000_000;

function window(usedPercent: number, windowDurationMins: number): AccountUsageWindow {
  return { usedPercent, windowDurationMins, resetsAt: RESET };
}

function agent(id: string, fields: Partial<TeamAgent> = {}): TeamAgent {
  return {
    id,
    name: id,
    title: `${id} title`,
    provider: "claude",
    model: "claude-opus-5-5",
    reasoningEffort: "high",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
    ...fields,
  };
}

function account(id: string, label: string): ProviderAccountStatus {
  return { id, label, email: null, state: "connected", message: null };
}

function input(fields: Partial<TeamRowsInput>): TeamRowsInput {
  return {
    agents: [],
    usage: null,
    providers: [],
    modelOptions: [
      {
        provider: "claude",
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
      },
      {
        provider: "claude",
        id: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
      },
    ],
    activeTurns: {},
    usageLimits: {},
    text: currentText(),
    ...fields,
  };
}

describe("team member rows", () => {
  it("shows only the selected account's reported quota and reset in channel hints", () => {
    const choice = agent("Aoife", { providerAccountId: "second" });
    const usage: AccountUsage = { limits: [{ id: "claude", primary: window(90, 5 * HOUR), secondary: null }] };
    const singleAccountHint = agentModelHint(choice, input({ usage }));
    expect(singleAccountHint).toBe("Claude · Claude Opus 5.5 · High");
    const providers = [{ id: "claude", accounts: [account("default", "Personal"), account("second", "Work")] }];
    const hint = agentModelHint(choice, input({ usage, providers }));
    expect(hint).toContain("Claude · Work · Claude Opus 5.5 · High");
    expect(hint).not.toContain("%");
    const reported = agentModelHint(agent("Aoife"), input({ usage, providers }));
    expect(reported).toContain("Claude · Personal · Claude Opus 5.5 · High");
    expect(reported).toContain("10% left");
    expect(reported).toMatch(/reset/i);
  });

  it("shows effort level in channel hints only when supported by the model", () => {
    const modelOptions = [
      {
        provider: "codex" as const,
        id: "gpt-6.3-astra",
        name: "GPT-6.3-Astra",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] as const,
      },
      {
        provider: "antigravity" as const,
        id: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
        supportedReasoningEfforts: ["medium"] as const,
        reasoningEffortConfigurable: false,
      },
      {
        provider: "opencode" as const,
        id: "google-ai-plan/gemini-4-neon/medium",
        name: "Gemini 4 Neon (medium)",
        supportedReasoningEfforts: ["medium"] as const,
      },
    ];
    expect(
      agentModelHint(
        agent("Declan", { provider: "codex", model: "gpt-6.3-astra", reasoningEffort: "medium" }),
        input({ modelOptions }),
      ),
    ).toBe("ChatGPT · GPT-6.3-Astra · Medium");
    expect(
      agentModelHint(
        agent("Declan", { provider: "codex", model: "gpt-6.3-astra", reasoningEffort: "xhigh" }),
        input({ modelOptions }),
      ),
    ).toBe("ChatGPT · GPT-6.3-Astra · Extra high");
    expect(
      agentModelHint(
        agent("Declan", { provider: "codex", model: "gpt-6.3-astra", reasoningEffort: "ultra" }),
        input({ modelOptions }),
      ),
    ).toBe("ChatGPT · GPT-6.3-Astra");
    expect(
      agentModelHint(
        agent("Orch", { provider: "antigravity", model: "gemini-pro-orchestrator-neon", reasoningEffort: "medium" }),
        input({ modelOptions }),
      ),
    ).toBe("Gemini · Orchestrator (Neon)");
    expect(
      agentModelHint(
        agent("Mikhail", {
          provider: "opencode",
          model: "google-ai-plan/gemini-4-neon/medium",
          reasoningEffort: "medium",
        }),
        input({ modelOptions }),
      ),
    ).toBe("OpenCode · Gemini 4 Neon (medium)");
    expect(
      agentModelHint(
        agent("Unknown", { provider: "grok", model: "grok-4.7", reasoningEffort: "high" }),
        input({ modelOptions }),
      ),
    ).toBe("Grok · grok-4.7");
    expect(
      agentModelHint(
        agent("Cursor", { provider: "cursor", model: "composer[effort=low]", reasoningEffort: "medium" }),
        input({ modelOptions }),
      ),
    ).toBe("Cursor · composer[effort=low] · Low");
    const providers = [
      {
        id: "antigravity",
        accounts: [
          {
            ...account("default", "Main"),
            models: [
              {
                provider: "antigravity" as const,
                id: "gemini-helium",
                name: "Gemini Helium",
                description: "",
                defaultReasoningEffort: "high" as const,
                supportedReasoningEfforts: ["low" as const, "medium" as const, "high" as const],
              },
            ],
          },
        ],
      },
    ];
    expect(
      agentModelHint(
        agent("Milena", { provider: "antigravity", model: "gemini-helium", reasoningEffort: "low" }),
        input({ modelOptions: [], providers }),
      ),
    ).toBe("Gemini · Gemini Helium · Low");
    const [orchRow] = teamMemberRows(
      input({
        agents: [
          agent("Orch", { provider: "antigravity", model: "gemini-pro-orchestrator-neon", reasoningEffort: "medium" }),
        ],
        modelOptions,
      }),
    );
    expect(orchRow?.current.effort).toBeNull();
  });

  it("shows each agent's model, its account and the quota left on that account", () => {
    const usage: AccountUsage = {
      limits: [
        { id: "claude", primary: window(90, 5 * HOUR), secondary: window(10, 7 * 24 * HOUR) },
        { id: "claude", accountId: "second", primary: window(38, 5 * HOUR), secondary: window(59, 7 * 24 * HOUR) },
      ],
    };
    const [row] = teamMemberRows(
      input({
        agents: [agent("Aoife", { providerAccountId: "second" })],
        usage,
        providers: [{ id: "claude", accounts: [account("default", "First"), account("second", "Second")] }],
      }),
    );
    expect(row?.current).toMatchObject({ modelName: "Claude Opus 5.5", accountName: "Second", effort: "high" });
    expect(row?.current.quota).toMatchObject({ kind: "windows", remainingPercent: 41, tone: "neutral" });
    const quota = row?.current.quota;
    expect(quota?.kind === "windows" ? quota.windows.map((item) => item.remainingPercent) : []).toEqual([62, 41]);
  });

  it("reads the quota pool of the agent's own model on a provider with several pools", () => {
    const usage: AccountUsage = {
      limits: [
        {
          id: "antigravity",
          primary: null,
          secondary: null,
          groups: [
            { name: "Gemini", models: ["gemini-4-carbon"], primary: window(20, 5 * HOUR), secondary: null },
            { name: "Claude", models: ["claude-opus-5-5"], primary: window(95, 5 * HOUR), secondary: null },
          ],
        },
      ],
    };
    const rows = teamMemberRows(
      input({
        agents: [
          agent("gemini", { provider: "antigravity", model: "gemini-4-carbon" }),
          agent("claude", { provider: "antigravity", model: "claude-opus-5-5" }),
        ],
        usage,
      }),
    );
    expect(
      rows.map((row) => (row.current.quota.kind === "windows" ? row.current.quota.remainingPercent : null)),
    ).toEqual([80, 5]);
    expect(rows[1]?.current.quota).toMatchObject({ tone: "critical" });
  });

  it("says why a model has no quota reading", () => {
    const rows = teamMemberRows(
      input({
        agents: [
          agent("key", { providerAccountId: CLAUDE_API_KEY_ACCOUNT_ID }),
          agent("defaultKey", { provider: "codex", model: "gpt-6" }),
          agent("cline", { provider: "cline", model: "any" }),
          agent("opencodeFree", { provider: "opencode", model: "opencode/big-pickle" }),
          agent("antigravityThirdParty", { provider: "antigravity", model: "claude-opus-5-5" }),
          agent("failed"),
          agent("unread", { provider: "grok", model: "grok-4.7" }),
        ],
        providers: [
          {
            id: "codex",
            accounts: [{ ...account("default", "Default"), usesApiKey: true }],
          },
        ],
        usage: {
          limits: [
            { id: "claude", primary: null, secondary: null, readFailed: true },
            { id: "opencode", primary: window(25, 5 * HOUR), secondary: null },
            { id: "antigravity", primary: window(20, 5 * HOUR), secondary: null },
          ],
        },
      }),
    );
    expect(rows.map((row) => row.current.quota.kind)).toEqual([
      "apiKey",
      "apiKey",
      "notReported",
      "notReported",
      "notReported",
      "readFailed",
      "unknown",
    ]);
    expect(rows[6]?.current.modelName).toBe("grok-4.7");
  });

  it("leaves backups unknown until a joined server supplies them", () => {
    const [row] = teamMemberRows(
      input({
        agents: [
          agent("remote", {
            usageLimitReturn: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "high" },
          }),
        ],
        unknownBackups: new Set(["remote"]),
      }),
    );
    expect(row?.backups).toBeNull();
    expect(row?.state.kind).toBe("idle");
  });

  it("shows working, limited and backup states, the next model and the backup chain with its quota", () => {
    const usage: AccountUsage = { limits: [{ id: "claude", primary: window(70, 5 * HOUR), secondary: null }] };
    const rows = teamMemberRows(
      input({
        agents: [
          agent("busy"),
          agent("limited"),
          agent("backup", {
            model: "claude-sonnet-5-5",
            usageLimitReturn: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "high" },
            pendingRuntime: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "medium" },
            backupModels: {
              automatic: true,
              order: [{ provider: "antigravity", model: "gemini-4-carbon" }],
            },
          }),
        ],
        usage,
        activeTurns: { busy: "turn-1", limited: null },
        usageLimits: { limited: RESET },
      }),
    );
    expect(rows.map((row) => row.state.kind)).toEqual(["working", "limited", "onBackup"]);
    expect(rows[1]?.state).toMatchObject({ kind: "limited", resetsAtLabel: expect.any(String) });
    const backup = rows[2];
    expect(backup?.state.kind === "onBackup" ? backup.state.returnsTo.modelName : null).toBe("Claude Opus 5.5");
    expect(backup?.next).toMatchObject({ modelName: "Claude Opus 5.5", effort: "medium" });
    expect(backup?.automaticBackups).toBe(true);
    expect(backup?.backups).toMatchObject([
      { modelName: "gemini-4-carbon", providerName: "Gemini", quota: { kind: "unknown" } },
    ]);
    expect(backup?.current.quota).toMatchObject({ kind: "windows", remainingPercent: 30 });
  });

  it("names an account only when the provider has more than one", () => {
    const [row] = teamMemberRows(
      input({ agents: [agent("solo")], providers: [{ id: "claude", accounts: [account("default", "Only")] }] }),
    );
    expect(row?.current.accountName).toBeNull();
  });

  it("counts working, backup, limited and low-quota members", () => {
    const usage: AccountUsage = {
      limits: [
        { id: "claude", primary: window(95, 5 * HOUR), secondary: null },
        { id: "codex", primary: window(10, 5 * HOUR), secondary: null },
      ],
    };
    const rows = teamMemberRows(
      input({
        agents: [
          agent("low"),
          agent("fine", { provider: "codex", model: "gpt-6" }),
          agent("limited", { provider: "codex", model: "gpt-6" }),
          agent("backup", {
            provider: "codex",
            model: "gpt-6",
            usageLimitReturn: { provider: "claude", model: "claude-opus-5-5", reasoningEffort: "high" },
          }),
        ],
        usage,
        activeTurns: { fine: "turn" },
        usageLimits: { limited: null },
      }),
    );
    expect(teamSummary(rows)).toEqual({ members: 4, working: 1, onBackup: 1, limited: 1, lowQuota: 1 });
  });
});
