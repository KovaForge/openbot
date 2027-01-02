import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { NO_GOOGLE_APP_CALLS } from "@openbot/contracts/google-apps-usage";
import {
  type ConfigSyncStatus,
  DEFAULT_AGENT_DEFAULTS,
  DEFAULT_CONFIG_SYNC_SETTINGS,
  DEFAULT_FREE_RESET_MODE_SETTINGS,
  type FreeResetModeSettings,
  type HostTurnLimitsInput,
  parseAtomicCommitOwners,
  type TeamMemberSummary,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChannelImages } from "../backend/channel-images";
import { ChannelService } from "../backend/channel-service";
import { runCauseEffect } from "../backend/effect-boundary";
import { MailboxStore } from "../backend/mailbox-store";
import { OpenBotDatabase } from "../backend/openbot-database";
import { AutomationServer } from "./automation-server";
import { AutomationSettings, type AutomationSettingsSources, setMixedModelFamilies } from "./automation-settings";
import type { TransferServerPreferencePort } from "./instance-transfer-server-preferences";

const CLI = resolve(import.meta.dirname, "../../resources/cli/openbot-cli.mjs");

function unused(): never {
  throw new Error("This test does not use it.");
}

function preference<T>(initial: T) {
  let value = initial;
  return {
    get: () => value,
    set: (next: T) =>
      Effect.sync(() => {
        value = next;
      }),
  };
}

function preferencePort(): TransferServerPreferencePort {
  const owners = preference({ owners: ["example-org"] });
  return {
    timezone: preference<string | null>(null),
    personality: preference({ responseStyle: "natural" }),
    sharedInstructions: preference({ enabled: true, aboutUser: "me", rules: "the door code is 4812" }),
    atomicCommits: {
      get: owners.get,
      set: (next) => owners.set({ owners: parseAtomicCommitOwners(next.owners) }),
    },
    busyMessageMode: preference({ mode: "steer" }),
    agentDefaults: preference(DEFAULT_AGENT_DEFAULTS),
    memoryLimit: preference({ limit: 128 }),
    skillLimit: preference({ limit: 64 }),
    memoryReview: preference({ interval: 20 }),
    skillLearning: preference({ mode: "automatic" }),
    promptCacheTtl: preference("5m"),
    ownerNotificationLevel: preference(null),
    browsingMemory: preference({ enabled: false }),
    claudeUserSetup: preference(false),
    cacheExpiryCompaction: preference(true),
    backgroundCompaction: preference(false),
    appStudio: preference(false),
    promptSuggestions: preference(true),
    sideThreads: preference(true),
    mediaApprovalCredits: preference({
      agents: false,
      askWhenBlocked: true,
      credits: 100,
      imageModel: null,
      videoModel: null,
    }),
    claudeCompactWindow: preference<number | null>(null),
    contextCompactionSizes: preference([]),
    machineAlerts: preference({ diskPercent: 90, memoryPercent: 90, cpuPercent: 95, responsibleMemberId: "m-1" }),
    modelVisibility: preference([]),
    turnLimits: preference<HostTurnLimitsInput>({ turnLimit: null, agentTaskLimit: null }),
    googleAppsUsage: {
      get: () => ({ month: "2026-12", calls: NO_GOOGLE_APP_CALLS, paidCredits: 0, limitCredits: 5 }),
      set: unused,
    },
  };
}

let root: string;
let server: AutomationServer;
let enabled: boolean;
let port: TransferServerPreferencePort;
let agentsOn: boolean;
let audit: { setting: string; from: string; to: string; outcome: string }[];
let auditFails: boolean;
let mixed: boolean;
let backups: number;
let members: TeamMemberSummary[];

function sources(): AutomationSettingsSources {
  let freeReset: FreeResetModeSettings = DEFAULT_FREE_RESET_MODE_SETTINGS;
  const status = () => ({
    settings: freeReset,
    active: false,
    phase: "idle" as const,
    family: null,
    startedAt: null,
    until: null,
    damaged: false,
    agentCount: 0,
    problemCount: 0,
    note: null,
  });
  const backup = (): ConfigSyncStatus => ({
    settings: { ...DEFAULT_CONFIG_SYNC_SETTINGS, enabled: true, repositoryUrl: "https://github.com/o/private-repo" },
    state: "idle",
    error: null,
    pending: false,
    lastSyncedAt: null,
    lastCommit: null,
    fileCount: null,
    installUrl: null,
  });
  return {
    preferences: port,
    freeReset: {
      status,
      update: (next) =>
        Effect.sync(() => {
          freeReset = next;
          return status();
        }),
    },
    agents: () => [{ id: "agent-ada", name: "Ada" }],
    turnLimits: {
      get: () => ({ turnLimit: null, agentTaskLimit: null }),
      channelTaskRecovery: () => "reassign",
      set: () => Effect.void,
    },
    channels: () => [{ id: "channel-1", name: "Dev", requireMixedModelFamilies: mixed }],
    setMixedModelFamilies: async (_id, required) => {
      mixed = required;
    },
    backup: {
      status: backup,
      syncNow: async () => {
        backups += 1;
        return backup();
      },
    },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-cli-settings-"));
  enabled = false;
  agentsOn = true;
  port = preferencePort();
  audit = [];
  auditFails = false;
  mixed = true;
  backups = 0;
  members = [
    {
      id: "m-owner",
      username: "op_owner@example.com",
      email: "op_owner@example.com",
      name: "Owner",
      role: "owner",
      createdAt: "2026-12-28T00:00:00.000Z",
      disabled: false,
    },
    {
      id: "m-user",
      username: "op_sam.lee@example.com",
      email: "op_sam.lee@example.com",
      name: null,
      role: "member",
      createdAt: "2026-12-28T00:00:00.000Z",
      disabled: false,
    },
  ];
  const access = new AutomationSettings(sources());
  server = new AutomationServer({
    root,
    serverName: () => null,
    listAgents: () => [
      {
        id: "agent-ada",
        name: "Ada",
        allowAutomation: agentsOn,
        provider: "claude",
        model: "claude-sonnet-5-5",
        reasoningEffort: "medium",
        avatarSeed: "ada",
        avatarHue: 185,
        avatarUrl: null,
      },
    ],
    renderAvatar: unused,
    agentActivity: () => new Map(),
    agentDefaults: () => DEFAULT_AGENT_DEFAULTS,
    listRoutines: () => [],
    agentModels: unused,
    poolModel: unused,
    providerStatuses: unused,
    createRoutine: unused,
    updateRoutine: unused,
    deleteRoutine: unused,
    readInstructions: unused,
    saveInstructions: unused,
    createTeammate: unused,
    runRoutine: unused,
    sendMessage: unused,
    getLocalAttention: () => ({ prompts: [], approvals: [], browserTakeovers: [] }),
    respondToLocalAttention: unused,
    delivery: unused,
    turnAnswer: unused,
    updateAgent: unused,
    clearAgentContext: unused,
    board: { channels: () => [], importCards: unused, importedCards: unused, activity: unused, withDetails: unused },
    settings: {
      enabled: () => enabled,
      access: () => access,
      audit: async (change) => {
        if (auditFails) throw new Error("disk full");
        const entry = { ...change, outcome: "requested" };
        audit.push(entry);
        return async (outcome) => {
          entry.outcome = outcome;
        };
      },
      members: {
        list: () => members,
        setName: async (memberId, serverDisplayName) => {
          const target = members.find((candidate) => candidate.id === memberId);
          if (!target) throw new Error("Team member not found.");
          if (target.role === "owner") throw new Error("The owner account cannot be changed.");
          const updated: TeamMemberSummary = {
            ...target,
            ...(serverDisplayName ? { serverDisplayName, name: serverDisplayName } : { name: null }),
          };
          if (!serverDisplayName) delete updated.serverDisplayName;
          members = members.map((candidate) => (candidate.id === memberId ? updated : candidate));
          audit.push({
            setting: `member:${memberId}`,
            from: target.serverDisplayName ?? "",
            to: serverDisplayName ?? "",
            outcome: "applied",
          });
          return updated;
        },
      },
    },
  });
  await Effect.runPromise(server.sync());
});

afterEach(async () => {
  await Effect.runPromise(server.stop());
  await rm(root, { recursive: true, force: true });
});

async function turn(on: boolean) {
  enabled = on;
  await Effect.runPromise(server.sync());
}

function cli(...args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { env: { ...process.env, OPENBOT_AUTOMATION_DIR: root } },
      (error, stdout, stderr) => done({ code: typeof error?.code === "number" ? error.code : 0, out: stdout + stderr }),
    );
  });
}

async function call(tokenFile: string, path: string, value?: string): Promise<number> {
  const [url, token] = await Promise.all(["url", tokenFile].map((name) => readFile(join(root, name), "utf8")));
  const response = await fetch(`${url?.trim()}${path}`, {
    method: value === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token?.trim()}`, "Content-Type": "application/json" },
    ...(value === undefined ? {} : { body: JSON.stringify({ value }) }),
  });
  await response.arrayBuffer();
  return response.status;
}

const owners = () => port.atomicCommits.get().owners;

describe("server settings from the command line", () => {
  it("refuses everything while the switch is off", async () => {
    expect(existsSync(join(root, "settings-token"))).toBe(false);
    const list = await cli("setting", "list");
    expect(list.code).toBe(5);
    expect(list.out).toContain("Command line settings");
    expect((await cli("setting", "set", "atomicCommits", "other")).code).toBe(5);
    expect(owners()).toEqual(["example-org"]);
    expect(audit).toEqual([]);
  });

  it("does not open the settings to the Local scripts or Board token, on or off", async () => {
    for (const on of [false, true]) {
      await turn(on);
      for (const token of ["token", "board-token"]) {
        expect(await call(token, "/v1/settings")).toBe(403);
        expect(await call(token, "/v1/settings/atomicCommits", "other")).toBe(403);
      }
    }
    expect(owners()).toEqual(["example-org"]);
  });

  it("opens only the settings with its own token, and closes it when the switch goes off", async () => {
    await turn(true);
    expect(await call("settings-token", "/v1/agents")).toBe(403);
    const token = await readFile(join(root, "settings-token"), "utf8");
    const url = await readFile(join(root, "url"), "utf8");
    enabled = false;
    expect(await call("settings-token", "/v1/settings/atomicCommits", "other")).toBe(403);
    await turn(false);
    expect(existsSync(join(root, "settings-token"))).toBe(false);
    const stale = await fetch(`${url.trim()}/v1/settings`, { headers: { Authorization: `Bearer ${token.trim()}` } });
    expect(stale.status).toBe(401);
    expect(owners()).toEqual(["example-org"]);
  });

  it("changes a setting, prints the old and new value, and writes the audit entry", async () => {
    await turn(true);
    const set = await cli("setting", "set", "atomicCommits", "McoreD, ShareX");
    expect(set).toEqual({
      code: 0,
      out: 'atomicCommits: {"owners":["example-org"]} -> {"owners":["McoreD","ShareX"]}\n',
    });
    expect(owners()).toEqual(["McoreD", "ShareX"]);
    expect(audit).toEqual([
      {
        setting: "atomicCommits",
        from: '{"owners":["example-org"]}',
        to: '{"owners":["McoreD","ShareX"]}',
        outcome: "applied",
      },
    ]);
    expect((await cli("setting", "set", "mixedModels:dev", "off")).code).toBe(0);
    expect(mixed).toBe(false);
    expect((await cli("setting", "set", "freeResetMode.excludedAgentIds", "Ada")).out).toContain('["agent-ada"]');
    expect((await cli("setting", "set", "busyMessageMode", "queue")).code).toBe(0);
    expect(port.busyMessageMode.get()).toEqual({ mode: "queue" });
    expect((await cli("setting", "backup-now")).code).toBe(0);
    expect(backups).toBe(1);
    expect(audit.map(({ setting }) => setting)).toEqual([
      "atomicCommits",
      "mixedModels:channel-1",
      "freeResetMode.excludedAgentIds",
      "busyMessageMode",
      "configBackup",
    ]);
  });

  it("refuses a bad value, a read-only setting and a name that is not on the list", async () => {
    await turn(true);
    for (const [name, value] of [
      ["atomicCommits", "not an owner!"],
      ["busyMessageMode", "later"],
      ["mixedModels:Dev", "maybe"],
      ["contextCompactionSizes", '[{"provider":"nobody","tokens":200000}]'],
      ["freeResetMode.excludedAgentIds", "Nobody"],
      ["claudeUserSetup", "on"],
      ["agentDefaults", "{}"],
      ["mediaApprovalCredits", "{}"],
      ["googleAppsUsage", "{}"],
      ["sharedInstructions", "{}"],
      ["personality", "{}"],
      ["configBackup", "{}"],
      ["cliSettings", "on"],
      ["__proto__", "on"],
    ] as const) {
      expect((await cli("setting", "set", name, value)).code, name).toBe(1);
    }
    expect(owners()).toEqual(["example-org"]);
    expect(port.claudeUserSetup.get()).toBe(false);
    expect(mixed).toBe(true);
    expect(audit).toEqual([]);
  });

  it("prints the allowed values and context sizes without the redactor hiding them", async () => {
    await turn(true);
    const sizes = '[{"provider":"claude","tokens":200000}]';
    expect(await cli("setting", "set", "contextCompactionSizes", sizes)).toMatchObject({ code: 0 });
    const { out } = await cli("setting", "list");
    expect(out).toContain("200000");
    expect(out).not.toContain("[redacted");
  });

  it("changes nothing when the audit entry is not saved", async () => {
    await turn(true);
    auditFails = true;
    for (const [name, value] of [
      ["atomicCommits", "other"],
      ["contextCompactionSizes", '[{"provider":"codex","tokens":200000}]'],
    ] as const)
      expect((await cli("setting", "set", name, value)).code, name).toBe(1);
    expect(owners()).toEqual(["example-org"]);
    expect(port.contextCompactionSizes.get()).toEqual([]);
  });

  it("keeps one audit entry, marked failed, when the change does not apply", async () => {
    await turn(true);
    port.busyMessageMode.set = () => Effect.die(new Error("no space"));
    expect((await cli("setting", "set", "busyMessageMode", "queue")).code).toBe(1);
    expect(audit).toEqual([
      { setting: "busyMessageMode", from: '{"mode":"steer"}', to: '{"mode":"queue"}', outcome: "failed" },
    ]);
  });

  it("marks the entry failed and keeps the error when the setting is gone after a failed change", async () => {
    let gone = false;
    const base = sources();
    const access = new AutomationSettings({
      ...base,
      channels: () => (gone ? [] : base.channels()),
      setMixedModelFamilies: async () => {
        gone = true;
        throw new Error("channel deleted");
      },
    });
    let outcome = "requested";
    const change = access.set(
      "mixedModels:channel-1",
      "off",
      async () => async (next) => {
        outcome = next;
      },
      () => {},
    );
    await expect(change).rejects.toThrow("channel deleted");
    expect(outcome).toBe("failed");
  });

  it("does not let turnLimits change the task recovery, and only counts hidden models", async () => {
    await turn(true);
    const limits = '{"turnLimit":4,"agentTaskLimit":null,"channelTaskRecovery":"ask"}';
    expect((await cli("setting", "set", "turnLimits", limits)).code).toBe(1);
    const hide = port.modelVisibility.set([{ provider: "codex", hidden: ["opaque-model-text"] }]);
    await runCauseEffect(hide.pipe(Effect.mapError((cause) => ({ cause }))));
    const { out } = await cli("setting", "list");
    expect(out).toContain('"hiddenModels":1');
    expect(out).not.toContain("opaque-model-text");
    expect((await cli("setting", "set", "modelVisibility", "[]")).code).toBe(1);
    expect(audit).toEqual([]);
  });

  it("refuses a change whose body arrives after the switch went off", async () => {
    await turn(true);
    const [url, token] = await Promise.all(["url", "settings-token"].map((name) => readFile(join(root, name), "utf8")));
    const body = JSON.stringify({ value: "other" });
    const pending = httpRequest(`${url?.trim()}/v1/settings/atomicCommits`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token?.trim()}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    });
    const status = new Promise<number | undefined>((done, fail) => {
      pending.on("response", (response) => done(response.resume().statusCode));
      pending.on("error", fail);
    });
    pending.write(body.slice(0, 5));
    await setTimeout(100);
    enabled = false;
    server.revokeSettingsToken();
    pending.end(body.slice(5));
    expect(await status).toBe(403);
    expect(owners()).toEqual(["example-org"]);
    expect(audit).toEqual([]);
  });

  it("refuses a rename whose body arrives after the switch went off", async () => {
    await turn(true);
    const [url, token] = await Promise.all(["url", "settings-token"].map((name) => readFile(join(root, name), "utf8")));
    const body = JSON.stringify({ name: "Casey" });
    const pending = httpRequest(`${url?.trim()}/v1/members/m-user/name`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token?.trim()}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    });
    const status = new Promise<number | undefined>((done, fail) => {
      pending.on("response", (response) => done(response.resume().statusCode));
      pending.on("error", fail);
    });
    pending.write(body.slice(0, 5));
    await setTimeout(100);
    enabled = false;
    server.revokeSettingsToken();
    pending.end(body.slice(5));
    expect(await status).toBe(403);
    expect(members.find((m) => m.id === "m-user")?.serverDisplayName).toBeUndefined();
    expect(audit).toEqual([]);
  });

  it("does not rename a disabled member", async () => {
    await turn(true);
    members = members.map((member) => (member.id === "m-user" ? { ...member, disabled: true } : member));
    expect((await cli("member", "set-name", "m-user", "Casey")).code).not.toBe(0);
    expect(members.find((m) => m.id === "m-user")?.serverDisplayName).toBeUndefined();
    expect(audit).toEqual([]);
  });

  it("writes no Local scripts or Board token when only the settings switch is on", async () => {
    agentsOn = false;
    await turn(true);
    expect(existsSync(join(root, "settings-token"))).toBe(true);
    for (const name of ["token", "headers", "board-token", "board-headers"])
      expect(existsSync(join(root, name)), name).toBe(false);
  });

  it("does not print shared instructions, the backup repository or the alert member", async () => {
    await turn(true);
    const list = await cli("setting", "list", "--json");
    expect(list.code).toBe(0);
    for (const hidden of ["door code", "private-repo", "m-1"]) expect(list.out).not.toContain(hidden);
    expect((await cli("setting", "get", "sharedInstructions")).out).toContain('"rulesCharacters":21');
  });

  it("lists members without emails and changes only non-owner names with the settings token", async () => {
    expect((await cli("member", "list")).code).toBe(5);
    await turn(true);
    expect(await call("token", "/v1/members")).toBe(403);
    expect(await call("board-token", "/v1/members")).toBe(403);
    expect(await call("settings-token", "/v1/members/m-user/role")).toBe(403);
    expect(await call("settings-token", "/v1/invites")).toBe(403);

    const listed = await cli("member", "list");
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("m-user\tmember\tSam Lee");
    expect(listed.out).not.toContain("@example.com");

    const ownerAttempt = await cli("member", "set-name", "m-owner", "Boss");
    expect(ownerAttempt.code).toBe(1);

    const url = (await readFile(join(root, "url"), "utf8")).trim();
    const token = (await readFile(join(root, "settings-token"), "utf8")).trim();
    const extraField = await fetch(`${url}/v1/members/m-user/name`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Casey", role: "admin" }),
    });
    expect(extraField.status).toBe(400);

    const renamed = await cli("member", "set-name", "Sam Lee", "Casey");
    expect(renamed.code).toBe(0);
    expect(renamed.out).toContain("m-user: Sam Lee -> Casey");
    expect(members.find((m) => m.id === "m-user")?.serverDisplayName).toBe("Casey");

    const cleared = await cli("member", "set-name", "m-user", "");
    expect(cleared.code).toBe(0);
    expect(cleared.out).toContain("m-user: cleared server name (now Sam Lee).");
    expect(members.find((m) => m.id === "m-user")?.serverDisplayName).toBeUndefined();
  });
});

describe("mixed model families from the command line", () => {
  it("keeps a member change that ran first", async () => {
    const folder = await mkdtemp(join(tmpdir(), "openbot-cli-channel-"));
    const database = new OpenBotDatabase(folder);
    await Effect.runPromise(database.initialize());
    const actor = { id: "owner", name: "Owner" };
    const channels = new ChannelService(
      database,
      new MailboxStore(folder, folder, database),
      new ChannelImages(folder),
      {
        agents: () => [],
        generate: unused,
        schedule: () => {},
        interrupt: () => Effect.void,
        busy: () => false,
        localActor: () => actor,
        changed: () => {},
        error: () => {},
      },
    );
    try {
      const draft = { name: "Dev", title: "", instructions: "", members: [], leadAgentId: null };
      await runCauseEffect(
        channels
          .command({ type: "save", operationId: "one", channelId: "dev", draft }, actor)
          .pipe(Effect.mapError((cause) => ({ cause }))),
      );
      const edit = channels.command(
        { type: "save", operationId: "two", channelId: "dev", update: true, draft: { ...draft, instructions: "new" } },
        actor,
      );
      const toggle = setMixedModelFamilies(channels, "dev", false, actor);
      await runCauseEffect(
        Effect.all([edit, toggle], { concurrency: "unbounded" }).pipe(Effect.mapError((cause) => ({ cause }))),
      );
      expect(channels.store.get("dev")).toMatchObject({ instructions: "new", requireMixedModelFamilies: false });
      let on = true;
      const late = setMixedModelFamilies(channels, "dev", true, actor, () => {
        if (!on) throw new Error("switched off");
      });
      const queued = runCauseEffect(late);
      on = false;
      await expect(queued).rejects.toThrow("switched off");
      expect(channels.store.get("dev")).toMatchObject({ requireMixedModelFamilies: false });
    } finally {
      await Effect.runPromise(channels.stop());
      database.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
