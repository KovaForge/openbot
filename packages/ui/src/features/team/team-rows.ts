import {
  type AccountUsage,
  type AccountUsageLimit,
  type AgentProviderRef,
  type AgentReasoningEffort,
  accountUsageCoversModel,
  agentProviderDescriptor,
  agentProviderName,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isAgentProvider,
  type ProviderAccountStatus,
  usageQuotaForModel,
} from "@openbot/contracts/ipc";
import {
  type PlanLimitTone,
  reportedUsageWindows,
  usageRemainingPercent,
  usageTone,
} from "@openbot/team-client/plan-limits";
import { isApiKeyAccount, providerAccountName } from "../../components/provider-accounts";
import type { AgentProfile } from "../../data";
import type { TextValue } from "../../text";
import { type AccountUsageWindowRow, formatUsageReset, usageWindowLabel } from "../account/account-usage-view";

type TeamText = Pick<TextValue, "t" | "format">;

export type TeamAgent = Pick<
  AgentProfile,
  | "id"
  | "name"
  | "title"
  | "provider"
  | "model"
  | "reasoningEffort"
  | "providerAccountId"
  | "backupModels"
  | "usageLimitReturn"
  | "pendingRuntime"
  | "avatarSeed"
  | "avatarHue"
  | "avatarColor"
  | "avatarUrl"
>;

export interface TeamModelOption {
  provider: AgentProviderRef;
  id: string;
  name: string;
}

export interface TeamProviderStatus {
  id: string;
  accounts?: readonly ProviderAccountStatus[] | undefined;
}

export interface TeamRowsInput {
  agents: readonly TeamAgent[];
  usage: AccountUsage | null;
  providers: readonly TeamProviderStatus[];
  modelOptions: readonly TeamModelOption[];
  activeTurns: Readonly<Record<string, string | null>>;
  usageLimits: Readonly<Record<string, number | null>>;
  unknownBackups?: ReadonlySet<string> | undefined;
  text: TeamText;
}

export type TeamQuota =
  | { kind: "windows"; windows: AccountUsageWindowRow[]; remainingPercent: number; tone: PlanLimitTone }
  | { kind: "apiKey" }
  | { kind: "notReported" }
  | { kind: "readFailed" }
  | { kind: "unknown" };

export interface TeamModelLine {
  provider: AgentProviderRef;
  providerName: string;
  modelName: string;
  accountName: string | null;
  effort: AgentReasoningEffort | null;
  quota: TeamQuota;
}

export type TeamMemberState =
  | { kind: "working" }
  | { kind: "idle" }
  | { kind: "limited"; resetsAtLabel: string | null }
  | { kind: "onBackup"; returnsTo: TeamModelLine };

export interface TeamMemberRow {
  agent: TeamAgent;
  current: TeamModelLine;
  state: TeamMemberState;
  working: boolean;
  next: TeamModelLine | null;
  backups: TeamModelLine[] | null;
  automaticBackups: boolean;
}

export interface TeamSummary {
  members: number;
  working: number;
  onBackup: number;
  limited: number;
  lowQuota: number;
}

interface ModelChoice {
  provider: AgentProviderRef;
  model: string;
  providerAccountId?: string | undefined;
  reasoningEffort?: AgentReasoningEffort | undefined;
}

function accountId(choice: { providerAccountId?: string | undefined }): string {
  return choice.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
}

function findLimit(usage: AccountUsage | null, provider: string, account: string): AccountUsageLimit | undefined {
  return usage?.limits.find(
    (limit) => limit.id === provider && (limit.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) === account,
  );
}

function accountsOf(provider: AgentProviderRef, input: ModelInfoInput): readonly ProviderAccountStatus[] {
  return input.providers.find((candidate) => candidate.id === provider)?.accounts ?? [];
}

function quotaFor(choice: ModelChoice, input: ModelInfoInput): TeamQuota {
  const { provider } = choice;
  if (!isAgentProvider(provider)) return { kind: "unknown" };
  const account = accountId(choice);
  const status = accountsOf(provider, input).find((candidate) => candidate.id === account);
  if (status?.usesApiKey === true || isApiKeyAccount(account, provider)) return { kind: "apiKey" };
  if (!agentProviderDescriptor(provider).reportsUsage) return { kind: "notReported" };
  if (provider === "opencode" && !accountUsageCoversModel(provider, choice.model)) return { kind: "notReported" };
  const own = findLimit(input.usage, provider, account);
  const limit =
    own?.sharedQuotaWith && reportedUsageWindows(own).length === 0
      ? (findLimit(input.usage, own.sharedQuotaWith, DEFAULT_PROVIDER_ACCOUNT_ID) ?? own)
      : own;
  if (!limit) return { kind: "unknown" };
  const quota = usageQuotaForModel(limit, choice.model);
  if ((quota === limit || !quota) && !accountUsageCoversModel(provider, choice.model)) {
    return limit.readFailed ? { kind: "readFailed" } : { kind: "notReported" };
  }
  const windows = (quota ? reportedUsageWindows(quota) : []).map((window): AccountUsageWindowRow => {
    const remainingPercent = usageRemainingPercent(window.usedPercent);
    return {
      label: usageWindowLabel(window.windowDurationMins, input.text),
      remainingPercent,
      tone: usageTone(remainingPercent),
      durationMins: window.windowDurationMins,
      resetsAt: window.resetsAt,
      resetsAtLabel: formatUsageReset(window.resetsAt, input.text),
    };
  });
  if (windows.length > 0) {
    const remainingPercent = Math.min(...windows.map((window) => window.remainingPercent));
    return { kind: "windows", windows, remainingPercent, tone: usageTone(remainingPercent) };
  }
  return limit.readFailed ? { kind: "readFailed" } : { kind: "unknown" };
}

function modelLine(choice: ModelChoice, input: ModelInfoInput): TeamModelLine {
  const { provider } = choice;
  const accounts = accountsOf(provider, input);
  const account = accountId(choice);
  return {
    provider,
    providerName: isAgentProvider(provider) ? agentProviderName(provider) : provider,
    modelName:
      input.modelOptions.find((option) => option.provider === provider && option.id === choice.model)?.name ??
      accounts.flatMap((candidate) => candidate.models ?? []).find((option) => option.id === choice.model)?.name ??
      choice.model,
    accountName: accounts.length > 1 ? providerAccountName(input.text.t, accounts, account) : null,
    effort: choice.reasoningEffort ?? null,
    quota: quotaFor(choice, input),
  };
}

export type ModelInfoInput = Pick<TeamRowsInput, "usage" | "providers" | "modelOptions" | "text">;

export function agentModelHint(choice: ModelChoice, input: ModelInfoInput): string {
  const { providerName, accountName, modelName, quota } = modelLine(choice, input);
  const lines = [[providerName, accountName, modelName].filter(Boolean).join(" · ")];
  if (quota.kind === "windows") {
    const { t } = input.text;
    for (const window of quota.windows) {
      const left = t("account.usage.row.window", { window: window.label, percent: window.remainingPercent });
      const reset = window.resetsAtLabel;
      lines.push(reset ? [left, t("account.usage.row.resets", { time: reset })].join(" · ") : left);
    }
  }
  return lines.join("\n");
}

export function teamMemberRows(input: TeamRowsInput): TeamMemberRow[] {
  return input.agents.map((agent) => {
    const current = modelLine(agent, input);
    const working = Boolean(input.activeTurns[agent.id]);
    const backupsKnown = !input.unknownBackups?.has(agent.id);
    const limitedAt = agent.id in input.usageLimits ? (input.usageLimits[agent.id] ?? null) : undefined;
    const state: TeamMemberState =
      limitedAt !== undefined
        ? { kind: "limited", resetsAtLabel: formatUsageReset(limitedAt, input.text) }
        : backupsKnown && agent.usageLimitReturn
          ? { kind: "onBackup", returnsTo: modelLine(agent.usageLimitReturn, input) }
          : { kind: working ? "working" : "idle" };
    return {
      agent,
      current,
      state,
      working,
      next: agent.pendingRuntime ? modelLine(agent.pendingRuntime, input) : null,
      backups: backupsKnown ? (agent.backupModels?.order ?? []).map((choice) => modelLine(choice, input)) : null,
      automaticBackups: agent.backupModels?.automatic === true,
    };
  });
}

export const TEAM_LOW_QUOTA_PERCENT = 10;

export function teamSummary(rows: readonly TeamMemberRow[]): TeamSummary {
  return {
    members: rows.length,
    working: rows.filter((row) => row.working).length,
    onBackup: rows.filter((row) => row.state.kind === "onBackup").length,
    limited: rows.filter((row) => row.state.kind === "limited").length,
    lowQuota: rows.filter(
      (row) => row.current.quota.kind === "windows" && row.current.quota.remainingPercent < TEAM_LOW_QUOTA_PERCENT,
    ).length,
  };
}
