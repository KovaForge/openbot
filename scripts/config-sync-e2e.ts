import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgentSummary,
  DEFAULT_CONFIG_SYNC_SETTINGS,
  type NotificationRules,
  type Routine,
  type TeamRole,
} from "@openbot/contracts/ipc";
import { CONFIG_SYNC_CAPABILITY, CONFIG_SYNC_ROUTES } from "@openbot/contracts/team-protocol/config-sync-v1";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger, registerSecretValue, replaceSecretValueGroup } from "@openbot/logging";
import { encodeLiveActivityBytes, LIVE_ACTIVITY_SECRET_BYTES } from "@openbot/team-client/live-activity-seal";
import { Effect } from "effect";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { ConfigSyncGitHub } from "../src/main/config-sync-github";
import { configSyncNoticeAllowed, configSyncNoticeContent } from "../src/main/config-sync-notifications";
import {
  type ConfigJson,
  PREFERENCE_DOCUMENTS,
  readConfigSyncInstructions,
  readPreferenceDocument,
  readThemeDocuments,
  resolveConfigSyncDesktopDirectory,
} from "../src/main/config-sync-preferences";
import {
  CONFIG_SYNC_FAILURE_NOTICE_MS,
  CONFIG_SYNC_FAILURE_REPEAT_MS,
  CONFIG_SYNC_MIN_GAP_MS,
  CONFIG_SYNC_SETTLE_MS,
  type ConfigSyncNotice,
  ConfigSyncService,
} from "../src/main/config-sync-service";
import { buildConfigSnapshot, type ConfigSnapshotSource, INSTRUCTIONS_LIMIT } from "../src/main/config-sync-snapshot";
import { parseConfigSyncTarget } from "../src/main/config-sync-target";
import { type NotificationRelayRequest, PushNotificationService } from "../src/main/push-notifications";
import { HttpError } from "../src/main/team-api/http-error";
import { routeConfigSync } from "../src/main/team-api/route-config-sync";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, ".openbot-build/config-sync");
const TOKEN = "e2e-token";
const REPO_URL = "https://github.com/example-org/example-config.git";
const FOLDER = "area/openbot";
const FAKE_SECRET = `ghp_${"aB3dE5gH7jK9mN1pQ3sT5vX7zA9cD1fG3hJ5"}`;

type Tree = Map<string, string>;

interface FakeRepository {
  id: number;
  fullName: string;
  private: boolean;
  visibility: string;
  head: string;
}

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

class FakeGitHub {
  repository: FakeRepository = {
    id: 41,
    fullName: "example-org/example-config",
    private: true,
    visibility: "private",
    head: "",
  };
  readonly trees = new Map<string, Tree>();
  readonly commits = new Map<string, { tree: string; parent: string | null }>();
  readonly writes: string[] = [];
  readonly authorizations = new Set<string>();
  rejectRefUpdates = false;
  onRejectedRef: (() => void) | null = null;
  gate: Promise<void> | null = null;
  reachGate: (() => void) | null = null;
  hidden = false;
  permissions: { admin?: boolean; maintain?: boolean; push: boolean; triage?: boolean; pull: boolean } = {
    pull: true,
    push: true,
  };
  commitCount = 0;

  constructor() {
    this.reset({ "README.md": "# repository\n", [`${FOLDER}/README.md`]: "keep me\n" });
  }

  reset(files: Record<string, string>): void {
    this.trees.clear();
    this.commits.clear();
    this.writes.length = 0;
    this.commitCount = 0;
    const tree = new Map(Object.entries(files));
    const treeSha = this.storeTree(tree);
    const commit = sha(`root${treeSha}`);
    this.commits.set(commit, { tree: treeSha, parent: null });
    this.repository.head = commit;
  }

  storeTree(tree: Tree): string {
    const treeSha = sha(JSON.stringify([...tree].sort(([left], [right]) => (left < right ? -1 : 1))));
    this.trees.set(treeSha, tree);
    return treeSha;
  }

  headTree(): Tree {
    const commit = this.commits.get(this.repository.head);
    assert(commit);
    const tree = this.trees.get(commit.tree);
    assert(tree);
    return tree;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.authorizations.add(request.headers.get("authorization") ?? "");
    const json = (status: number, body: unknown) => Response.json(body, { status });
    const prefix = "/repos/example-org/example-config";
    if (this.hidden) return json(404, { message: "Not Found" });
    if (request.method !== "GET") this.writes.push(`${request.method} ${url.pathname}`);
    if (request.method === "GET" && url.pathname === prefix)
      return json(200, {
        id: this.repository.id,
        full_name: this.repository.fullName,
        private: this.repository.private,
        visibility: this.repository.visibility,
        archived: false,
        default_branch: "main",
        permissions: this.permissions,
      });
    if (request.method === "GET" && url.pathname === `${prefix}/git/ref/heads/main`)
      return json(200, { object: { sha: this.repository.head } });
    const commitMatch = url.pathname.match(/\/git\/commits\/([0-9a-f]+)$/u);
    if (request.method === "GET" && commitMatch) {
      const commit = this.commits.get(commitMatch[1] ?? "");
      return commit ? json(200, { tree: { sha: commit.tree } }) : json(404, {});
    }
    if (request.method === "GET" && url.pathname.startsWith(`${prefix}/contents/`)) {
      const path = decodeURIComponent(url.pathname.slice(`${prefix}/contents/`.length));
      const content = this.headTree().get(path);
      return content === undefined
        ? json(404, {})
        : json(200, { encoding: "base64", content: Buffer.from(content).toString("base64") });
    }
    if (request.method === "POST" && url.pathname === `${prefix}/git/trees`) {
      const body: { base_tree: string; tree: { path: string; content?: string; sha?: null }[] } = await request.json();
      if (this.gate) {
        this.reachGate?.();
        await this.gate;
      }
      const base = this.trees.get(body.base_tree);
      if (!base) return json(422, {});
      const next = new Map(base);
      for (const entry of body.tree) {
        if (entry.sha === null) next.delete(entry.path);
        else if (typeof entry.content === "string") next.set(entry.path, entry.content);
      }
      return json(201, { sha: this.storeTree(next) });
    }
    if (request.method === "POST" && url.pathname === `${prefix}/git/commits`) {
      const body: { tree: string; parents: string[]; message: string } = await request.json();
      const created = sha(`${body.tree}${body.parents.join(",")}${this.commitCount}`);
      this.commits.set(created, { tree: body.tree, parent: body.parents[0] ?? null });
      return json(201, { sha: created });
    }
    if (request.method === "PATCH" && url.pathname === `${prefix}/git/refs/heads/main`) {
      const body: { sha: string; force: boolean } = await request.json();
      assert.equal(body.force, false);
      const commit = this.commits.get(body.sha);
      if (this.rejectRefUpdates || !commit || commit.parent !== this.repository.head) {
        this.onRejectedRef?.();
        return json(422, { message: "Update is not a fast forward" });
      }
      this.repository.head = body.sha;
      this.commitCount += 1;
      return json(200, {});
    }
    return json(404, {});
  }
}

const github = new FakeGitHub();
const server = Bun.serve({ port: 0, fetch: (request) => github.handle(request) });
const apiUrl = `http://127.0.0.1:${server.port}`;

let timezone = "Australia/Sydney";
let rules = "Be concise.";
const source: ConfigSnapshotSource = {
  serverPreferences: () => ({
    timezone,
    sharedInstructions: { enabled: true, aboutUser: "", rules },
    busyMessageMode: { mode: "steer" },
  }),
  agents: () => [],
  routines: () => [],
  channels: () => [],
  channelRoutines: () => [],
  mcpServers: () => [],
  listedMcpServers: () => [],
  customProviders: () => [],
  customAgents: async () => [],
  sidebar: () => ({ revision: 1, sections: [], order: [], agentAssignments: {}, agentOrder: [] }),
  routineFlowCanvas: async () => ({ links: [], positions: [], placedAgentIds: [] }),
  reportingLines: () => [],
  agentSkillIds: async () => [],
  agentInstructions: async () => null,
  webhookRoutines: async () => [],
  preferenceDocument: async () => null,
  themes: async () => [],
  workflows: async () => [],
};

const agentFixture: AgentSummary = {
  id: "agent-one",
  name: "One",
  title: "Builder",
  description: "Builds things",
  notifications: true,
  provider: "pi",
  model: "model-a",
  reasoningEffort: "medium",
  additionalFolders: ["/data/shared"],
  excludedFolders: ["/data/private"],
  providerAccountId: "account-1",
  pinnedAccountId: "account-2",
  threadId: null,
  workspacePath: "/home/someone/workspace",
  preview: "last message preview",
  updatedAt: "2026-12-19T00:00:00.000Z",
  avatarSeed: "seed",
  avatarHue: null,
  avatarUrl: null,
};

const documents: Record<string, ConfigJson> = {
  "sidebar-pins": {
    version: 1,
    members: {
      owner: { items: [{ kind: "agent", id: "agent-one" }], updatedAt: "2026-12-19T00:00:00.000Z" },
      "member-two": { items: [{ kind: "agent", id: "private-agent" }] },
    },
  },
  "agent-access": {
    version: 1,
    revision: 4,
    everyone: {},
    roles: [{ id: "role-1", name: "Reviewers", agents: { "agent-one": "use" }, memberIds: ["member-two"] }],
  },
  "provider-environment": {
    version: 1,
    providers: {
      claude: [
        { name: "REGION", sensitive: false, value: "au" },
        { name: "KEY_REF", sensitive: true, value: "should-never-appear" },
        { name: "NOTE", sensitive: false, value: FAKE_SECRET },
      ],
    },
  },
  "provider-use": { version: 1, off: ["codex"], nested: { apiKey: "dropped-key", keep: true } },
  appearance: { version: 1, theme: "dark" },
};

const routineFixture: Routine = {
  id: "routine-one",
  agentId: "agent-one",
  name: "Check",
  instruction: "Check the board.",
  active: true,
  timezone: "Australia/Perth",
  trigger: {
    id: "trigger-one",
    routineId: "routine-one",
    schedule: { kind: "daily", time: "09:00" },
    nextRunAt: "2026-12-20T01:00:00.000Z",
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  },
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
};

const richSource: ConfigSnapshotSource = {
  ...source,
  agents: () => [agentFixture],
  reportingLines: () => [{ agentId: "agent-one", placement: { kind: "under", managerId: "boss" } }],
  agentSkillIds: async () => ["local-skill-b", "skill-a"],
  agentInstructions: async () => "Work carefully.",
  routineFlowCanvas: async () => ({
    links: [],
    positions: [{ nodeKey: "agent:agent-one", x: 12, y: 34 }],
    placedAgentIds: ["agent-one"],
  }),
  webhookRoutines: async (owner) =>
    owner.kind === "agent"
      ? [
          {
            id: "hook-1",
            owner,
            name: "On push",
            instruction: "Review it",
            active: true,
            timezone: "UTC",
            trigger: {
              kind: "webhook",
              url: "https://hooks.example.test/in/very-private-path",
              eventType: "push",
              filters: [{ pointer: "/ref", value: "main" }],
            },
            createdAt: "2026-12-19T00:00:00.000Z",
            updatedAt: "2026-12-19T00:00:00.000Z",
          },
        ]
      : [],
  preferenceDocument: async (name) => documents[name] ?? null,
  themes: async () => [{ id: "ocean", value: { name: "Ocean", appearance: "dark", colors: { canvas: "#001122" } } }],
};

const results: { name: string; ok: boolean; detail?: string }[] = [];
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
}

async function main(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "config-sync-e2e-"));
  mkdirSync(OUT, { recursive: true });
  let clock = Date.UTC(2026, 11, 19, 9, 0, 0);
  const newService = (
    name: string,
    options?: {
      source?: ConfigSnapshotSource;
      checkIntervalMs?: number;
      onNotice?: (notice: ConfigSyncNotice) => void;
    },
  ) =>
    new ConfigSyncService({
      path: join(directory, `${name}.json`),
      source: options?.source ?? source,
      github: new ConfigSyncGitHub({ fetch: (url, init) => fetch(url, init), token: async () => TOKEN, apiUrl }),
      installUrl: () => "https://github.com/apps/example/installations/new",
      now: () => clock,
      ...(options?.onNotice ? { onNotice: options.onNotice } : {}),
      ...(options?.checkIntervalMs !== undefined ? { checkIntervalMs: options.checkIntervalMs } : {}),
    });
  const settings = { enabled: true, repositoryUrl: REPO_URL, folder: FOLDER, branch: "" };
  const area = `${FOLDER}/settings`;

  try {
    const service = newService("main");
    await runCauseEffect(service.load());

    await check("target parser accepts https and ssh addresses and refuses unsafe folders", async () => {
      const ok = parseConfigSyncTarget({ ...settings });
      assert.equal(ok?.fullName, "example-org/example-config");
      assert.equal(parseConfigSyncTarget({ ...settings, repositoryUrl: "git@github.com:a/b.git" })?.fullName, "a/b");
      assert.equal(parseConfigSyncTarget({ ...settings, folder: "/abs/" })?.folder, "abs");
      for (const folder of ["", "..", "a/../b", "a/.git/b", "a//b"])
        assert.equal(parseConfigSyncTarget({ ...settings, folder }), null, folder);
      assert.equal(parseConfigSyncTarget({ ...settings, repositoryUrl: "https://example.com/a/b" }), null);
      assert.equal(parseConfigSyncTarget({ ...settings, repositoryUrl: "http://github.com/a/b" }), null);
    });

    await check("backup is off by default and an invalid target is refused", async () => {
      assert.deepEqual(service.status().settings, DEFAULT_CONFIG_SYNC_SETTINGS);
      assert.equal(service.status().state, "off");
      await assert.rejects(runCauseEffect(service.update({ ...settings, repositoryUrl: "nonsense" })));
      assert.equal(service.status().state, "off");
      assert.equal(github.writes.length, 0);
    });

    await check("snapshot is deterministic and carries no timestamps", async () => {
      const first = await buildConfigSnapshot(source);
      const second = await buildConfigSnapshot(source);
      assert.equal(first.hash, second.hash);
      assert.deepEqual(first.blocked, []);
      assert(first.files.some((file) => file.path === "manifest.json"));
    });

    await check("a public repository is refused before any write", async () => {
      github.repository.private = false;
      await runCauseEffect(service.update(settings));
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.state, "error");
      assert.equal(status.error, "not-private");
      assert.equal(github.writes.filter((line) => !line.startsWith("GET")).length, 0);
      github.repository.private = true;
    });

    await check("a repository that cannot be read reports no access and writes nothing", async () => {
      github.hidden = true;
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, "no-access");
      assert.equal(github.writes.length, 0);
      github.hidden = false;
    });

    await check("a read-only user token reports no access and writes nothing", async () => {
      github.permissions = { pull: true, push: false };
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, "no-access");
      assert.equal(github.writes.length, 0);
      github.permissions = { pull: true, push: true };
    });

    await check("a GitHub App installation token with all-false permissions can still push", async () => {
      github.permissions = { admin: false, maintain: false, push: false, triage: false, pull: false };
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.state, "idle");
      assert.equal(status.error, null);
      assert(github.headTree().has(`${area}/manifest.json`));
      github.permissions = { pull: true, push: true };
      github.reset({ "README.md": "# repository\n", [`${FOLDER}/README.md`]: "keep me\n" });
    });

    await check("a secret in a setting stops the whole upload", async () => {
      rules = `Use ${FAKE_SECRET} for deploys.`;
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, "blocked-secret");
      assert.equal(github.writes.length, 0);
      for (const tree of github.trees.values())
        for (const content of tree.values()) assert(!content.includes(FAKE_SECRET));
      rules = "Be concise.";
    });

    await check("the first backup commits only inside the managed area and keeps unrelated files", async () => {
      github.reset({
        "README.md": "# repository\n",
        [`${FOLDER}/README.md`]: "keep me\n",
        [`${area}/other.json`]: "{}\n",
        [`${area}/manifest.json`]: JSON.stringify({
          format: "openbot-config-sync",
          version: 1,
          files: [{ path: "old/file.json", sha256: "x" }],
        }),
        [`${area}/old/file.json`]: "{}\n",
      });
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, null);
      assert.equal(github.commitCount, 1);
      const tree = github.headTree();
      assert.equal(tree.get("README.md"), "# repository\n");
      assert.equal(tree.get(`${FOLDER}/README.md`), "keep me\n");
      assert.equal(tree.get(`${area}/other.json`), "{}\n");
      assert(tree.has(`${area}/server-preferences.json`));
      assert(tree.has(`${area}/manifest.json`));
      assert(!tree.has(`${area}/old/file.json`));
      for (const path of tree.keys())
        assert(path === "README.md" || path.startsWith(`${FOLDER}/`), `unexpected path ${path}`);
      assert(!JSON.stringify([...tree.values()]).includes(FAKE_SECRET));
      assert(github.authorizations.size === 1 && github.authorizations.has(`Bearer ${TOKEN}`));
    });

    await check("an identical snapshot creates no new commit", async () => {
      const before = github.commitCount;
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, null);
      assert.equal(github.commitCount, before);
    });

    await check("a changed setting creates exactly one new commit", async () => {
      const before = github.commitCount;
      timezone = "Europe/Warsaw";
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, null);
      assert.equal(github.commitCount, before + 1);
      assert(github.headTree().get(`${area}/server-preferences.json`)?.includes("Europe/Warsaw"));
    });

    await check("a remote change inside the managed folder is overwritten but outside files stay", async () => {
      github.headTree().set("elsewhere.md", "x\n");
      timezone = "Asia/Tokyo";
      await runCauseEffect(service.syncNow());
      assert.equal(github.headTree().get("elsewhere.md"), "x\n");
    });

    await check("a replaced repository with a new identity is refused", async () => {
      const before = github.commitCount;
      github.repository.id = 99;
      timezone = "Asia/Seoul";
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, "repository-changed");
      assert.equal(github.commitCount, before);
      github.repository.id = 41;
    });

    await check("a diverging branch ends in a conflict without forcing", async () => {
      const before = github.commitCount;
      github.rejectRefUpdates = true;
      const status = await runCauseEffect(service.syncNow());
      assert.equal(status.error, "conflict");
      assert.equal(github.commitCount, before);
      github.rejectRefUpdates = false;
      const recovered = await runCauseEffect(service.syncNow());
      assert.equal(recovered.error, null);
      assert.equal(github.commitCount, before + 1);
    });

    await check("automatic mode waits for changes to settle and then uploads", async () => {
      const waiting = newService("waiting", { checkIntervalMs: 15 });
      await runCauseEffect(waiting.load());
      waiting.start();
      const before = github.commitCount;
      timezone = "Pacific/Auckland";
      await runCauseEffect(waiting.update(settings));
      await new Promise((done) => setTimeout(done, 80));
      assert.equal(github.commitCount, before);
      assert.equal(waiting.status().state, "pending");
      clock += CONFIG_SYNC_SETTLE_MS + CONFIG_SYNC_MIN_GAP_MS + 1_000;
      for (let wait = 0; wait < 40 && github.commitCount === before; wait += 1)
        await new Promise((done) => setTimeout(done, 25));
      assert.equal(github.commitCount, before + 1);
      assert.equal(waiting.status().state, "idle");
      assert.equal(waiting.status().error, null);
      waiting.dispose();
    });

    await check("manual backup repairs a deleted remote backup even when the local hash is unchanged", async () => {
      const before = github.commitCount;
      const unchanged = await runCauseEffect(service.syncNow());
      assert.equal(unchanged.error, null);
      assert.equal(github.commitCount, before);
      const tree = new Map(github.headTree());
      tree.delete(`${area}/server-preferences.json`);
      tree.delete(`${area}/manifest.json`);
      const treeSha = github.storeTree(tree);
      const commitSha = sha(`remote-delete-${before}`);
      github.commits.set(commitSha, { tree: treeSha, parent: github.repository.head });
      github.repository.head = commitSha;
      const repaired = await runCauseEffect(service.syncNow());
      assert.equal(repaired.error, null);
      assert.equal(github.commitCount, before + 1);
      assert(github.headTree().has(`${area}/server-preferences.json`));
      assert(github.headTree().has(`${area}/manifest.json`));
    });

    await check("failed local reads abort the snapshot and preserve remote files", async () => {
      const remoteBefore = new Map(github.headTree());
      const commitsBefore = github.commitCount;
      const failCases: { name: string; broken: ConfigSnapshotSource }[] = [
        {
          name: "workflow read failure",
          broken: { ...richSource, workflows: async () => Promise.reject(new Error("workflow db unavailable")) },
        },
        {
          name: "instruction read failure",
          broken: { ...richSource, agentInstructions: async () => Promise.reject(new Error("EACCES")) },
        },
        {
          name: "preference parse failure",
          broken: { ...richSource, preferenceDocument: async () => Promise.reject(new SyntaxError("bad json")) },
        },
        {
          name: "instruction size limit",
          broken: { ...richSource, agentInstructions: async () => "x".repeat(INSTRUCTIONS_LIMIT + 1) },
        },
      ];
      for (const item of failCases) {
        await assert.rejects(buildConfigSnapshot(item.broken), item.name);
        const failing = newService(`fail-${item.name.replace(/\s+/gu, "-")}`, { source: item.broken });
        await runCauseEffect(failing.load());
        await runCauseEffect(failing.update(settings));
        const status = await runCauseEffect(failing.syncNow());
        assert.equal(status.error, "failed", item.name);
        failing.dispose();
      }
      assert.equal(github.commitCount, commitsBefore);
      assert.deepEqual([...github.headTree().entries()], [...remoteBefore.entries()]);
    });

    await check("channel folder grants are included and volatile Google Apps usage counters are omitted", async () => {
      const channelSource: ConfigSnapshotSource = {
        ...richSource,
        serverPreferences: () => ({
          ...richSource.serverPreferences(),
          googleAppsUsage: {
            month: "2026-12",
            calls: { gmail: 12, calendar: 5, drive: 2, docs: 0, sheets: 1, slides: 0 },
            paidCredits: 3,
            limitCredits: 25,
          },
        }),
        channels: () => [
          {
            id: "chan-1",
            name: "ops",
            title: "Ops",
            instructions: "Stay calm.",
            members: [{ agentId: "agent-one" }],
            leadAgentId: "agent-one",
            isolated: false,
            folders: ["/work/z-repo", "/work/a-repo"],
            archived: false,
            revision: 1,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      };
      const snapshot = await buildConfigSnapshot(channelSource);
      const prefs = JSON.parse(snapshot.files.find((file) => file.path === "server-preferences.json")?.content ?? "{}");
      assert.deepEqual(prefs.googleAppsUsage, { limitCredits: 25 });
      const channel = JSON.parse(snapshot.files.find((file) => file.path === "channels/chan-1.json")?.content ?? "{}");
      assert.deepEqual(channel.folders, ["/work/a-repo", "/work/z-repo"]);
    });

    await check("split mode resolves paired OpenBot-client desktop preferences and themes", async () => {
      const serverDir = join(directory, "OpenBot");
      const clientDir = resolveConfigSyncDesktopDirectory(serverDir, {
        serverMode: true,
        hostedServer: false,
        localServerChild: false,
      });
      assert.equal(clientDir, `${serverDir}-client`);
      assert.equal(
        resolveConfigSyncDesktopDirectory(serverDir, {
          serverMode: false,
          hostedServer: false,
          localServerChild: false,
        }),
        serverDir,
      );
      assert.equal(
        resolveConfigSyncDesktopDirectory(serverDir, {
          serverMode: false,
          hostedServer: true,
          localServerChild: false,
        }),
        null,
      );
      mkdirSync(serverDir, { recursive: true });
      mkdirSync(join(clientDir, "themes"), { recursive: true });
      writeFileSync(
        join(serverDir, "openbot-appearance-preference-v1.json"),
        JSON.stringify({ theme: "wrong-daemon" }),
      );
      writeFileSync(
        join(clientDir, "openbot-appearance-preference-v1.json"),
        JSON.stringify({ theme: "paired-client" }),
      );
      writeFileSync(join(clientDir, "themes", "nord.json"), JSON.stringify({ name: "Nord", appearance: "dark" }));
      const appearanceDoc = PREFERENCE_DOCUMENTS.find((doc) => doc.name === "appearance");
      assert(appearanceDoc);
      const appearance = await readPreferenceDocument(
        { server: serverDir, workspace: serverDir, desktop: clientDir },
        appearanceDoc,
      );
      assert.deepEqual(appearance, { theme: "paired-client" });
      const themes = await readThemeDocuments(clientDir);
      assert.deepEqual(themes, [{ id: "nord", value: { name: "Nord", appearance: "dark" } }]);
      writeFileSync(join(clientDir, "openbot-appearance-preference-v1.json"), "{not-json");
      await assert.rejects(
        readPreferenceDocument({ server: serverDir, workspace: serverDir, desktop: clientDir }, appearanceDoc),
      );
    });

    await check("instruction symlink guard allows intentional links and refuses unexpected targets", async () => {
      const root = join(directory, "symlinks");
      const workspace = join(root, "agent-a");
      const shared = join(root, "shared");
      const outside = join(root, "outside");
      mkdirSync(workspace, { recursive: true });
      mkdirSync(shared, { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(shared, "TEAM.md"), "Shared rules.");
      writeFileSync(join(outside, "secret.txt"), "Do not read.");
      symlinkSync(join(shared, "TEAM.md"), join(workspace, "AGENTS.md"));
      assert.equal(await readConfigSyncInstructions(workspace, [shared], INSTRUCTIONS_LIMIT), "Shared rules.");
      rmSync(join(workspace, "AGENTS.md"));
      symlinkSync(join(outside, "secret.txt"), join(workspace, "AGENTS.md"));
      await assert.rejects(readConfigSyncInstructions(workspace, [shared], INSTRUCTIONS_LIMIT));
    });

    await check("disposing the service invalidates in-flight and queued uploads", async () => {
      const closing = newService("closing");
      await runCauseEffect(closing.load());
      await runCauseEffect(closing.update(settings));
      let release = () => {};
      github.gate = new Promise<void>((done) => {
        release = done;
      });
      const reached = new Promise<void>((done) => {
        github.reachGate = done;
      });
      const before = github.commitCount;
      timezone = "America/Chicago";
      const inFlight = runCauseEffect(closing.syncNow());
      await reached;
      const queued = runCauseEffect(closing.syncNow());
      closing.dispose();
      github.gate = null;
      github.reachGate = null;
      release();
      await Promise.all([inFlight, queued]);
      assert.equal(github.commitCount, before);
      assert.equal(JSON.parse(readFileSync(join(directory, "closing.json"), "utf8")).lastCommit, null);
    });

    await check("a repository that is private by flag but not by visibility is refused", async () => {
      const strict = newService("visibility");
      await runCauseEffect(strict.load());
      github.repository.visibility = "internal";
      await runCauseEffect(strict.update(settings));
      const before = github.writes.length;
      const status = await runCauseEffect(strict.syncNow());
      assert.equal(status.error, "not-private");
      assert.equal(github.writes.length, before);
      github.repository.visibility = "private";
      strict.dispose();
    });

    await check("coverage includes the audited settings and leaves out excluded data", async () => {
      const snapshot = await buildConfigSnapshot(richSource);
      assert.deepEqual(snapshot.blocked, []);
      const read = (path: string) => {
        const file = snapshot.files.find((candidate) => candidate.path === path);
        assert(file, `missing ${path}`);
        return JSON.parse(file.content);
      };
      const agent = read("agents/agent-one.json");
      assert.deepEqual(agent.reportsTo, { kind: "under", managerId: "boss" });
      assert.deepEqual(agent.additionalFolders, ["/data/shared"]);
      assert.deepEqual(agent.excludedFolders, ["/data/private"]);
      assert.equal(agent.providerAccountId, "account-1");
      assert.equal(agent.pinnedAccountId, "account-2");
      assert.deepEqual(agent.skillIds, ["local-skill-b", "skill-a"]);
      assert.deepEqual(agent.routineFlowPositions, [{ nodeKey: "agent:agent-one", x: 12, y: 34 }]);
      assert.equal(agent.instructions, "Work carefully.");
      assert.equal(agent.workspacePath, undefined);
      assert.equal(agent.preview, undefined);
      assert.equal(agent.webhookRoutines.length, 1);
      assert.equal(agent.webhookRoutines[0].eventType, "push");
      assert.deepEqual(agent.webhookRoutines[0].filters, [{ pointer: "/ref", value: "main" }]);
      assert.equal("url" in agent.webhookRoutines[0], false);
      const pins = read("preferences/sidebar-pins.json");
      assert.deepEqual(Object.keys(pins.members), ["owner"]);
      assert.equal(pins.members.owner.updatedAt, undefined);
      const access = read("preferences/agent-access.json");
      assert.equal(access.roles[0].name, "Reviewers");
      assert.equal(access.roles[0].memberIds, undefined);
      assert.equal(access.revision, undefined);
      const environment = read("preferences/provider-environment.json").providers.claude;
      assert.deepEqual(environment, [
        { name: "REGION", sensitive: false, value: "au" },
        { name: "KEY_REF", sensitive: true },
        { name: "NOTE", sensitive: false },
      ]);
      const use = read("preferences/provider-use.json");
      assert.equal(use.nested.keep, true);
      assert.equal("apiKey" in use.nested, false);
      assert.equal(read("desktop/appearance.json").theme, "dark");
      assert.equal(read("desktop/themes.json").themes[0].id, "ocean");
      const everything = snapshot.files.map((file) => `${file.path}\n${file.content}`).join("\n");
      for (const needle of [
        FAKE_SECRET,
        "should-never-appear",
        "dropped-key",
        "very-private-path",
        "member-two",
        "private-agent",
      ])
        assert(!everything.includes(needle), `leaked ${needle}`);
      for (const path of snapshot.files.map((file) => file.path))
        assert(!/credential|vault|openbot\.db|connector|oauth|\.bin$/u.test(path), `excluded data ${path}`);
    });

    await check("nested secrets stop the upload or are dropped before it", async () => {
      const leaky: ConfigSnapshotSource = {
        ...richSource,
        preferenceDocument: async (name) => (name === "provider-use" ? { version: 1, note: FAKE_SECRET } : null),
      };
      assert.deepEqual((await buildConfigSnapshot(leaky)).blocked, ["preferences/provider-use.json"]);
      const instructions: ConfigSnapshotSource = {
        ...richSource,
        agentInstructions: async () => `Deploy with ${FAKE_SECRET}.`,
      };
      const built = await buildConfigSnapshot(instructions);
      assert.deepEqual(built.blocked, []);
      const agent = built.files.find((file) => file.path === "agents/agent-one.json");
      assert(agent && !agent.content.includes(FAKE_SECRET));
      assert.equal(JSON.parse(agent.content).instructionsOmitted, "secret-like");
    });

    await check("code in braces and token counts are not secrets, but secrets beside them still are", async () => {
      const example = 'Then call board_update with {"cardId": card.id, "startAt": null}.';
      const withText = (rules: string): ConfigSnapshotSource => ({
        ...richSource,
        serverPreferences: () => ({ sharedInstructions: { enabled: true, aboutUser: "", rules } }),
        routines: () => [{ ...routineFixture, instruction: rules }],
        agentInstructions: async () => rules,
      });
      const clean = await buildConfigSnapshot({
        ...withText(example),
        serverPreferences: () => ({ contextCompactionSizes: [{ provider: "claude", tokens: null }] }),
      });
      assert.deepEqual(clean.blocked, []);
      const agent = clean.files.find((file) => file.path === "agents/agent-one.json");
      assert(agent);
      assert.equal(JSON.parse(agent.content).instructions, example);
      const sized = await buildConfigSnapshot({
        ...source,
        serverPreferences: () => ({ contextCompactionSizes: [{ provider: "claude", tokens: 200_000 }] }),
      });
      assert.deepEqual(sized.blocked, []);
      for (const hidden of [
        `${example} Use ${FAKE_SECRET}.`,
        `Send {"cardId": card.id, "password": "not-a-real-one"}`,
        `Send {"name": "apiKey", "value": "not-a-real-one", "id": card.id}`,
        `Send {"headers": {"X-Auth": "not-a-real-one"}, "id": card.id}`,
        `Send {"url": url, headers: {"X-Auth": "not-a-real-one"}}`,
        `Send {"id": card.id, name: "apiKey", value: "not-a-real-one"}`,
      ]) {
        const built = await buildConfigSnapshot(withText(hidden));
        assert.deepEqual(built.blocked, ["agents/agent-one.json", "server-preferences.json"], hidden);
      }
      const worded = await buildConfigSnapshot({
        ...source,
        serverPreferences: () =>
          JSON.parse('{"contextCompactionSizes":[{"provider":"claude","tokens":"not-a-real-one"}]}'),
      });
      assert.deepEqual(worded.blocked, ["server-preferences.json"]);
    });

    await check("numeric token limits pass in instructions, and secrets in the same places do not", async () => {
      const withText = (text: string): ConfigSnapshotSource => ({
        ...richSource,
        channels: () => [
          {
            id: "chan-1",
            name: "ops",
            title: "Ops",
            instructions: text,
            members: [{ agentId: "agent-one" }],
            leadAgentId: "agent-one",
            archived: false,
            revision: 1,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        routines: () => [{ ...routineFixture, instruction: text }],
        agentInstructions: async () => text,
      });
      for (const limit of [
        "max_tokens: 128000",
        "Set `maxOutputTokens` = 32_000.",
        "CLAUDE_CODE_MAX_OUTPUT_TOKENS=64000",
        'Send {"max_tokens": 128000, "model": "m"}',
        "Send {max_tokens: 4096, id: card.id}",
        "context_token_limit: 200k",
        'Set max_tokens: "128000".',
        "Use `max_tokens=4096`.",
      ]) {
        const built = await buildConfigSnapshot(withText(limit));
        assert.deepEqual(built.blocked, [], limit);
        assert(built.files.some((file) => file.path === "channels/chan-1.json"));
        const agent = built.files.find((file) => file.path === "agents/agent-one.json");
        assert(agent);
        assert.equal(JSON.parse(agent.content).instructions, limit);
      }
      const digits = 4_815_162_342;
      registerSecretValue(String(digits));
      for (const hidden of [
        "token: 12345678",
        "api_token=99887766",
        "password: 128000",
        "secret_max_tokens: 128000",
        "max_tokens: not-a-real-one",
        'max_tokens: "12345 not-a-real-one"',
        "max_tokens='128000 not-a-real-one'",
        'Send {"max_tokens": "128000 not-a-real-one"}',
        "max_tokens: 128000!not-a-real-one",
        'max_tokens: "128000',
        "max_tokens: 1234567890123456",
        `max_tokens: ${digits}`,
        'Send {"max_tokens": 128000, "password": "not-a-real-one"}',
      ]) {
        const built = await buildConfigSnapshot(withText(hidden));
        assert.deepEqual(built.blocked, ["agents/agent-one.json", "channels/chan-1.json"], hidden);
        const agent = built.files.find((file) => file.path === "agents/agent-one.json");
        assert(agent);
        assert.equal(JSON.parse(agent.content).instructionsOmitted, "secret-like", hidden);
      }
    });

    await check("a saved key made of digits is found where it is a number", async () => {
      const digits = 7_301_945_862_014;
      registerSecretValue(String(digits));
      for (const preferences of [
        `{"contextCompactionSizes":[{"provider":"claude","tokens":${digits}}]}`,
        `{"turnLimits":{"turnLimit":${digits},"agentTaskLimit":null}}`,
      ]) {
        const built = await buildConfigSnapshot({ ...source, serverPreferences: () => JSON.parse(preferences) });
        assert.deepEqual(built.blocked, ["server-preferences.json"]);
      }
      const elsewhere = await buildConfigSnapshot({
        ...source,
        serverPreferences: () => JSON.parse('{"agentDefaults":{"tokens":5}}'),
      });
      assert.deepEqual(elsewhere.blocked, ["server-preferences.json"]);
    });

    await check(
      "short allowShort vault passwords do not block paths or compound identifiers, while labeled short and long saved secrets still block",
      async () => {
        replaceSecretValueGroup("vault-short-test", [
          { values: ["deskapp", "long-vault-secret-88"], allowShort: true },
        ]);
        try {
          const clean = await buildConfigSnapshot({
            ...richSource,
            agents: () => [{ ...agentFixture, additionalFolders: ["/home/user/Work/deskapp"] }],
            agentInstructions: async () => "Use `deskapp-laptop` and keep the header compact.",
            routines: () => [{ ...routineFixture, instruction: "Check `deskapp-config` header status." }],
            channels: () => [
              {
                id: "chan-short",
                name: "Workspace",
                title: "Workspace",
                instructions: "Run builds on `deskapp-laptop`.",
                members: [{ agentId: "agent-one" }],
                leadAgentId: "agent-one",
                folders: ["/home/user/Work/deskapp", "/home/user/Work/deskapp-spaces"],
                archived: false,
                revision: 1,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            ],
          });
          assert.deepEqual(clean.blocked, []);
          const agent = clean.files.find((file) => file.path === "agents/agent-one.json");
          assert(agent);
          assert.equal(JSON.parse(agent.content).instructionsOmitted, null);

          const labeledShort = await buildConfigSnapshot({
            ...richSource,
            routines: () => [{ ...routineFixture, instruction: "Sign in with password: deskapp" }],
          });
          assert.deepEqual(labeledShort.blocked, ["agents/agent-one.json"]);

          const longSaved = await buildConfigSnapshot({
            ...richSource,
            routines: () => [{ ...routineFixture, instruction: "Use long-vault-secret-88 for deploys." }],
          });
          assert.deepEqual(longSaved.blocked, ["agents/agent-one.json"]);
        } finally {
          replaceSecretValueGroup("vault-short-test", []);
        }
      },
    );

    await check("a result that arrives after the target changed never updates or writes the new target", async () => {
      const racing = newService("racing");
      await runCauseEffect(racing.load());
      await runCauseEffect(racing.update(settings));
      let release = () => {};
      github.gate = new Promise<void>((done) => {
        release = done;
      });
      const reached = new Promise<void>((done) => {
        github.reachGate = done;
      });
      const before = github.commitCount;
      const writesBefore = github.writes.length;
      timezone = "Africa/Cairo";
      const pending = runCauseEffect(racing.syncNow());
      await reached;
      await runCauseEffect(racing.update({ ...settings, folder: "area/other" }));
      github.gate = null;
      github.reachGate = null;
      release();
      const status = await pending;
      assert.equal(status.settings.folder, "area/other");
      assert.equal(status.lastCommit, null);
      assert.equal(status.lastSyncedAt, null);
      assert.equal(status.error, null);
      assert.equal(github.commitCount, before);
      assert(github.writes.slice(writesBefore).every((line) => line.endsWith("/git/trees")));
      assert.equal(JSON.parse(readFileSync(join(directory, "racing.json"), "utf8")).repositoryId, null);
      const next = await runCauseEffect(racing.syncNow());
      assert.equal(next.error, null);
      assert.equal(github.commitCount, before + 1);
      assert(github.headTree().has("area/other/settings/manifest.json"));
      racing.dispose();
    });

    await check("the repository identity is pinned before the first write and kept across retries", async () => {
      const pinning = newService("pinning");
      await runCauseEffect(pinning.load());
      await runCauseEffect(pinning.update(settings));
      timezone = "Africa/Lagos";
      const before = github.commitCount;
      github.rejectRefUpdates = true;
      github.onRejectedRef = () => {
        github.repository.id = 77;
      };
      const status = await runCauseEffect(pinning.syncNow());
      assert.equal(status.error, "repository-changed");
      assert.equal(github.commitCount, before);
      assert.equal(JSON.parse(readFileSync(join(directory, "pinning.json"), "utf8")).repositoryId, 41);
      github.rejectRefUpdates = false;
      github.onRejectedRef = null;
      github.repository.id = 41;
      pinning.dispose();
    });

    await check("the status never carries secrets or access tokens", async () => {
      const text = JSON.stringify(service.status());
      assert(!text.includes(TOKEN));
      assert(!text.includes(FAKE_SECRET));
    });

    await check("team route is owner only and needs the capability", async () => {
      const calls = { status: 0 };
      const admin = {
        configSync: {
          status: () => {
            calls.status += 1;
            return service.status();
          },
          update: () => {
            throw new Error("must not be called");
          },
          syncNow: () => {
            throw new Error("must not be called");
          },
        },
      };
      const context = (role: TeamRole, capabilities: string[]) => ({
        method: "POST",
        url: new URL(`http://127.0.0.1${CONFIG_SYNC_ROUTES.status}`),
        capabilities: new Set(capabilities),
        member: {
          id: "m",
          username: "m",
          email: null,
          name: null,
          role,
          createdAt: "2026-01-01T00:00:00.000Z",
          disabled: false,
        },
        request: Object.assign(Object.create(null), { url: CONFIG_SYNC_ROUTES.status }),
        json: () => "handled" as const,
      });
      const attempt = async (role: TeamRole, capabilities: string[]) => {
        try {
          await routeConfigSync(context(role, capabilities), admin);
          return 200;
        } catch (error) {
          return error instanceof HttpError ? error.status : -1;
        }
      };
      assert.equal(await attempt("member", [CONFIG_SYNC_CAPABILITY]), 403);
      assert.equal(await attempt("admin", [CONFIG_SYNC_CAPABILITY]), 403);
      assert.equal(await attempt("owner", []), 400);
      assert.equal(calls.status, 0);
    });

    await check("no target repository or folder is hardcoded in the source", async () => {
      const files = [
        "src/main/config-sync-github.ts",
        "src/main/config-sync-notifications.ts",
        "src/main/config-sync-service.ts",
        "src/main/config-sync-snapshot.ts",
        "src/main/config-sync-target.ts",
        "src/main/team-api/route-config-sync.ts",
        "src/renderer/src/features/servers/ServerConfigSyncSetting.tsx",
        "packages/contracts/src/ipc-config-sync.ts",
        "packages/i18n/src/messages/en/server.ts",
      ];
      for (const file of files) {
        const text = readFileSync(join(ROOT, file), "utf8").toLowerCase();
        assert(!/kovaforge|\/bot-config|platforms\/openbot/u.test(text), `${file} names a fixed repository`);
      }
    });

    await check(
      "backup failure notice waits 24 hours, repeats daily, persists across restart, and notifies recovery",
      async () => {
        const notices: ConfigSyncNotice[] = [];
        let fail = true;
        const baseClock = Date.UTC(2026, 11, 20, 9, 0, 0);
        clock = baseClock;
        const noticeSource: ConfigSnapshotSource = {
          ...source,
          serverPreferences: () => ({
            timezone: "UTC",
            sharedInstructions: { enabled: true, aboutUser: "", rules: fail ? "ok" : "fixed" },
            busyMessageMode: { mode: "steer" },
          }),
        };
        const file = join(directory, "notice-failure.json");
        const make = () =>
          new ConfigSyncService({
            path: file,
            source: noticeSource,
            github: new ConfigSyncGitHub({
              fetch: (url, init) => (fail ? Promise.reject(new Error("down")) : fetch(url, init)),
              token: async () => TOKEN,
              apiUrl,
            }),
            installUrl: () => null,
            onNotice: (notice) => notices.push(notice),
            now: () => clock,
          });
        const first = make();
        await runCauseEffect(first.load());
        await runCauseEffect(first.update(settings));
        await runCauseEffect(first.syncNow());
        assert.equal(notices.length, 0);

        clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS - 1_000;
        await runCauseEffect(first.syncNow());
        assert.equal(notices.length, 0);
        first.dispose();

        const restarted = make();
        await runCauseEffect(restarted.load());
        clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS;
        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 1);
        assert.equal(notices[0]?.kind, "failed");
        if (notices[0]?.kind === "failed") {
          assert.equal(notices[0].error, "unreachable");
          const rendered = configSyncNoticeContent(notices[0], translateFor("en"));
          assert(rendered.body.includes("Server settings > General > Configuration backup"));
        }

        clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS + 60 * 60_000;
        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 1);

        clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS + CONFIG_SYNC_FAILURE_REPEAT_MS;
        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 2);
        assert.equal(notices[1]?.kind, "failed");

        fail = false;
        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 3);
        const recoveredNotice = notices[2];
        assert(recoveredNotice?.kind === "recovered");
        const recovered = configSyncNoticeContent(recoveredNotice, translateFor("en"));
        assert(recovered.title.toLowerCase().includes("working again"));

        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 3);

        fail = true;
        clock += CONFIG_SYNC_MIN_GAP_MS;
        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 3);
        fail = false;
        await runCauseEffect(restarted.syncNow());
        assert.equal(notices.length, 3);
        restarted.dispose();
      },
    );

    await check("blocked secret notice triggers after 24 hours without carrying the secret", async () => {
      const notices: ConfigSyncNotice[] = [];
      const baseClock = Date.UTC(2026, 11, 22, 9, 0, 0);
      clock = baseClock;
      let secretPresent = true;
      const secretSource: ConfigSnapshotSource = {
        ...source,
        serverPreferences: () => ({
          timezone: "UTC",
          sharedInstructions: { enabled: true, aboutUser: "", rules: secretPresent ? FAKE_SECRET : "clean" },
          busyMessageMode: { mode: "steer" },
        }),
      };
      const file = join(directory, "notice-secret.json");
      const svc = new ConfigSyncService({
        path: file,
        source: secretSource,
        github: new ConfigSyncGitHub({ fetch: (url, init) => fetch(url, init), token: async () => TOKEN, apiUrl }),
        installUrl: () => null,
        onNotice: (notice) => notices.push(notice),
        now: () => clock,
      });
      await runCauseEffect(svc.load());
      await runCauseEffect(svc.update(settings));
      await runCauseEffect(svc.syncNow());
      assert.equal(svc.status().error, "blocked-secret");
      assert.equal(notices.length, 0);

      clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS;
      await runCauseEffect(svc.syncNow());
      assert.equal(notices.length, 1);
      assert.equal(notices[0]?.kind, "failed");
      if (notices[0]?.kind === "failed") {
        assert.equal(notices[0].error, "blocked-secret");
        const rendered = configSyncNoticeContent(notices[0], translateFor("en"));
        assert(!JSON.stringify(notices).includes(FAKE_SECRET));
        assert(!rendered.title.includes(FAKE_SECRET));
        assert(!rendered.body.includes(FAKE_SECRET));
        assert(!readFileSync(file, "utf8").includes(FAKE_SECRET));
        assert(rendered.body.includes("secret"));
        assert(rendered.body.includes("Server settings > General > Configuration backup"));
      }

      secretPresent = false;
      await runCauseEffect(svc.syncNow());
      assert.equal(notices.length, 2);
      assert.equal(notices[1]?.kind, "recovered");
      svc.dispose();
    });

    await check("turning backup off clears failure tracking without a recovery notice", async () => {
      const notices: ConfigSyncNotice[] = [];
      const baseClock = Date.UTC(2026, 11, 24, 9, 0, 0);
      clock = baseClock;
      const svc = newService("notice-disable", {
        onNotice: (notice) => notices.push(notice),
      });
      github.hidden = true;
      await runCauseEffect(svc.load());
      await runCauseEffect(svc.update(settings));
      await runCauseEffect(svc.syncNow());
      clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS;
      await runCauseEffect(svc.syncNow());
      assert.equal(notices.length, 1);
      await runCauseEffect(svc.update({ ...settings, enabled: false }));
      assert.equal(notices.length, 1);
      const saved = JSON.parse(readFileSync(join(directory, "notice-disable.json"), "utf8"));
      assert.equal(saved.failingSince, null);
      assert.equal(saved.lastFailureNotifiedAt, null);
      assert.equal(saved.failureNotified, false);
      github.hidden = false;
      svc.dispose();
    });

    await check("backup notices respect owner notification level and mute state", async () => {
      assert.equal(configSyncNoticeAllowed("all", false, null, "computer", Date.now()), true);
      assert.equal(configSyncNoticeAllowed("needs-me", false, null, "computer", Date.now()), true);
      assert.equal(configSyncNoticeAllowed("nothing", false, null, "computer", Date.now()), false);
      assert.equal(configSyncNoticeAllowed("all", true, null, "computer", Date.now()), false);
      assert.equal(configSyncNoticeAllowed(null, false, null, "phone", Date.now()), true);
    });

    await check("removing a secret before the settle window skips a stale blocked-secret notice", async () => {
      const notices: ConfigSyncNotice[] = [];
      const baseClock = Date.UTC(2026, 11, 25, 9, 0, 0);
      clock = baseClock;
      let secretPresent = true;
      const secretSource: ConfigSnapshotSource = {
        ...source,
        serverPreferences: () => ({
          timezone: "UTC",
          sharedInstructions: { enabled: true, aboutUser: "", rules: secretPresent ? FAKE_SECRET : "clean" },
          busyMessageMode: { mode: "steer" },
        }),
      };
      const svc = new ConfigSyncService({
        path: join(directory, "notice-secret-settle.json"),
        source: secretSource,
        github: new ConfigSyncGitHub({ fetch: (url, init) => fetch(url, init), token: async () => TOKEN, apiUrl }),
        installUrl: () => null,
        onNotice: (notice) => notices.push(notice),
        now: () => clock,
        checkIntervalMs: 5,
      });
      await runCauseEffect(svc.load());
      await runCauseEffect(svc.update(settings));
      await runCauseEffect(svc.syncNow());
      assert.equal(svc.status().error, "blocked-secret");
      secretPresent = false;
      clock = baseClock + CONFIG_SYNC_FAILURE_NOTICE_MS;
      svc.start();
      await new Promise((done) => setTimeout(done, 40));
      assert.equal(notices.length, 0);
      svc.dispose();
    });

    await check(
      "push delivery sends backup notices only to owner, honors mutedUntil and phoneOnlyWhenAway",
      async () => {
        const configSyncNotices = new EventEmitter<{ notice: [ConfigSyncNotice] }>();
        const sent: NotificationRelayRequest[] = [];
        let ownerRules: NotificationRules | null = null;
        let nowMs = Date.UTC(2026, 11, 26, 10, 0, 0);
        let atDesktop = true;
        const phones = new PushNotificationService({
          now: () => nowMs,
          agents: {
            on: () => {},
            off: () => {},
            listAgents: () => [],
            getRuntimeSnapshot: () => ({
              agents: [],
              activeTurns: [],
              queuedTurns: [],
              pendingPrompts: [],
              pendingApprovals: [],
              pendingBrowserTakeovers: [],
              providers: [],
              threadModels: [],
              channels: [],
              work: [],
              latestMessages: [],
              attentionComplete: true,
              failedTurns: [],
            }),
            readConversationPageFor: () => Effect.die(new Error("unused")),
            listConversationReads: () => ({}),
            readTask: () => {
              throw new Error("unused");
            },
            listTaskReads: () => [],
          },
          configSyncNotices,
          ownerMemberId: () => "owner-id",
          store: { list: () => [], replace: () => Effect.void },
          send: (request) =>
            Effect.sync(() => {
              sent.push(request);
              return "sent" as const;
            }),
          hiddenAgentIds: () => new Set(),
          memberActive: () => true,
          lastUseElsewhere: () => null,
          memberRules: (memberId) => (memberId === "owner-id" ? ownerRules : null),
          atHostComputer: () => atDesktop,
          liveActivityShows: () => false,
          randomBytes: (size) => new Uint8Array(randomBytes(size)),
          logger: createOpenBotLogger("config-sync-push-e2e"),
        });
        const secret = encodeLiveActivityBytes(randomBytes(LIVE_ACTIVITY_SECRET_BYTES));
        const register = (sessionId: string, memberId: string, mutedUntil: number | null) => {
          phones.register(
            sessionId,
            { memberId, protocol: 7, capabilities: new Set() },
            {
              platform: "android",
              value: {
                serverId: "server-1",
                token: `token-${sessionId}`.padEnd(40, "x"),
                secret,
                locale: "en",
                away: true,
                level: "all",
                mutedUntil,
                preview: false,
                sound: "default",
              },
            },
          );
        };
        const flush = async () => {
          await new Promise((done) => setTimeout(done, 25));
        };
        phones.start();
        try {
          register("owner-phone", "owner-id", null);
          register("member-phone", "other-member", null);

          const failingSince = new Date(nowMs - CONFIG_SYNC_FAILURE_NOTICE_MS).toISOString();
          const notifiedAt = new Date(nowMs).toISOString();

          configSyncNotices.emit("notice", { kind: "failed", error: "blocked-secret", failingSince, notifiedAt });
          await flush();
          assert.equal(sent.length, 0);

          atDesktop = false;
          configSyncNotices.emit("notice", { kind: "failed", error: "blocked-secret", failingSince, notifiedAt });
          await flush();
          assert.deepEqual(
            sent.map((item) => item.push.sessionId),
            ["owner-phone"],
          );

          sent.length = 0;
          register("owner-phone", "owner-id", Math.floor(nowMs / 1_000) + 3_600);
          configSyncNotices.emit("notice", { kind: "failed", error: "unreachable", failingSince, notifiedAt });
          await flush();
          assert.equal(sent.length, 0);

          nowMs += 3_601 * 1_000;
          atDesktop = true;
          ownerRules = {
            saved: true,
            defaults: {
              kinds: ["reply", "failed"],
              phoneOnlyWhenAway: false,
              awayAfterSeconds: 30,
              updatedAt: nowMs,
            },
            exceptions: [],
          };
          configSyncNotices.emit("notice", { kind: "recovered", recoveredAt: new Date(nowMs).toISOString() });
          await flush();
          assert.deepEqual(
            sent.map((item) => item.push.sessionId),
            ["owner-phone"],
          );
        } finally {
          await runCauseEffect(phones.dispose());
        }
      },
    );
    service.dispose();
  } finally {
    server.stop(true);
    rmSync(directory, { recursive: true, force: true });
  }
}

await main();
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ results }, null, 2)}\n`);
for (const result of results)
  process.stdout.write(`${result.ok ? "ok  " : "FAIL"} ${result.name}${result.detail ? `: ${result.detail}` : ""}\n`);
if (results.some((result) => !result.ok)) process.exit(1);
