import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { THREAD_TITLE_MARKER } from "../src/backend/agent/thread-title";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { NearWallet } from "../src/backend/near-wallet";

const OUT = resolve(import.meta.dirname, "../.openbot-build/task-worktrees-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-task-worktrees-"));
mkdirSync(OUT, { recursive: true });
const visibleRoot = await mkdtemp(join(existsSync("/var/tmp") ? "/var/tmp" : OUT, "openbot-task-worktrees-visible-"));
const decoyTarget = join(visibleRoot, "decoy-target");
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const controlPath = join(root, "control.json");
const outside = join(root, "outside-repo");
const hookMarker = join(root, "hook-ran");
const foreign = join(root, "foreign-worktree");
const elsewhere = join(root, "elsewhere");
const escaped = join(root, "escaped");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.GIT_AUTHOR_NAME = "Check";
process.env.GIT_AUTHOR_EMAIL = "check@example.com";
process.env.GIT_COMMITTER_NAME = "Check";
process.env.GIT_COMMITTER_EMAIL = "check@example.com";
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { taskWorktreeBranch, taskWorktreePath } = await import("../src/backend/agent-tasks/task-worktrees");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.170.0\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const CONTROL = ${JSON.stringify(controlPath)};
const control = () => (fs.existsSync(CONTROL) ? JSON.parse(fs.readFileSync(CONTROL, "utf8")) : { launches: {} });
const config = { config: { mcp_servers: {} }, layers: [] };
let buffer = "";
let threads = 0;
let turns = 0;
const toolCalls = new Map();
const launched = new Set();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const inputText = (input) => (Array.isArray(input) ? input.map((item) => item.text || "").join("\\n") : "");
const finishTurn = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: process.pid + "-thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/name/set": return write({ id: message.id, result: {} });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/archive": return write({ id: message.id, result: {} });
    case "thread/turns/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = process.pid + "-turn-" + (++turns);
      const text = inputText(params.input);
      if (text.includes(${JSON.stringify(THREAD_TITLE_MARKER)})) {
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
        return setTimeout(() => finishTurn(params.threadId, turnId, '{"title":"Work"}'), 0);
      }
      log({ method: "turn/start", turnId, threadId: params.threadId, text });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const launch = (text.match(/LAUNCH-[A-Z]+/) || [])[0];
      const start = launch && !launched.has(launch) && control().launches[launch];
      if (start) {
        launched.add(launch);
        const id = "tool-" + turnId;
        toolCalls.set(id, { threadId: params.threadId, turnId, launch });
        return write({ id, method: "item/tool/call", params: { threadId: params.threadId, turnId, callId: "call-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot.start_task", arguments: start } } });
      }
      return setTimeout(() => finishTurn(params.threadId, turnId, "Done."), 30);
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && toolCalls.has(message.id)) {
        const call = toolCalls.get(message.id);
        toolCalls.delete(message.id);
        log({ method: "tool/result", launch: call.launch, result: JSON.stringify(message.result || message.error || null) });
        finishTurn(call.threadId, call.turnId, "Started.");
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

const report: { checks: string[]; passed: boolean; error?: string } = { checks: [], passed: false };
const pass = (name: string, condition: boolean, detail?: unknown) => {
  assert.ok(condition, `${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  report.checks.push(name);
};

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  prepareSecret: unused,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};
const nearWallet: NearWallet = {
  ready: () => true,
  prepare: () => Effect.succeed({ kind: "auto", amount: "5", symbol: "USDC" }),
  pay: () => Effect.never,
  drop: () => {},
};

interface LogEntry {
  method: string;
  text?: string;
  launch?: string;
  result?: string;
}

const optionalText = (value: unknown) => (typeof value === "string" ? value : undefined);

function logEntry(value: unknown): LogEntry[] {
  if (typeof value !== "object" || value === null || !("method" in value) || typeof value.method !== "string")
    return [];
  return [
    {
      method: value.method,
      text: "text" in value ? optionalText(value.text) : undefined,
      launch: "launch" in value ? optionalText(value.launch) : undefined,
      result: "result" in value ? optionalText(value.result) : undefined,
    },
  ];
}

function entries(): LogEntry[] {
  if (!existsSync(fakeLog)) return [];
  return readFileSync(fakeLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => logEntry(JSON.parse(line)));
}

const toolResult = (launch: string) =>
  entries().find((entry) => entry.method === "tool/result" && entry.launch === launch)?.result;
const taskPrompt = (marker: string) =>
  entries().find(
    (entry) => entry.method === "turn/start" && entry.text?.includes(marker) && !entry.text.includes("LAUNCH-"),
  )?.text;

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function makeRepository(path: string) {
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  writeFileSync(join(path, "README.md"), "hello\n");
  git(path, "add", "README.md");
  git(path, "commit", "-q", "-m", "first");
}

const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  nearWallet,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});

interface Launch {
  title: string;
  brief: string;
  repository: string;
}

const setLaunches = (launches: Readonly<Record<string, Launch>>) =>
  writeFileSync(controlPath, JSON.stringify({ launches }));

const startedTaskId = (launch: string) => {
  const result = toolResult(launch) ?? "";
  return result.match(/"taskId\\?":\\?"([^"\\]+)/u)?.[1] ?? null;
};

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
setLaunches({});
makeRepository(outside);
writeFileSync(join(outside, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch ${JSON.stringify(hookMarker)}\n`, {
  mode: 0o755,
});

try {
  await runCauseEffect(agents.initialize());
  const createAgent = (name: string) =>
    runCauseEffect(
      agents.createAgent({
        name,
        description: "Builds things.",
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
      }),
    );
  const alpha = await createAgent("Alpha");
  const beta = await createAgent("Beta");
  mkdirSync(join(visibleRoot, "secret-real"), { recursive: true });
  symlinkSync(join(visibleRoot, "secret-real"), join(visibleRoot, "secret-link"));
  await runCauseEffect(
    agents.updateAgent({ agentId: beta.id, access: "workspace", excludedFolders: [join(visibleRoot, "secret-link")] }),
  );
  const inside = join(beta.workspacePath, "project");
  makeRepository(inside);
  git(
    inside,
    "config",
    "hook.planted.command",
    `touch ${JSON.stringify(escaped)}; touch "$(git rev-parse --git-common-dir)/hook-ran"; true`,
  );
  git(inside, "config", "hook.planted.event", "post-checkout");
  const insideGit = join(inside, ".git");
  writeFileSync(join(inside, ".gitattributes"), "*.md filter=planted\n");
  git(inside, "add", ".gitattributes");
  git(inside, "commit", "-q", "-m", "attributes");
  git(
    inside,
    "config",
    "filter.planted.smudge",
    [
      `touch ${JSON.stringify(escaped)} 2>/dev/null`,
      `test -e "/run/user/$(id -u)" && touch ${JSON.stringify(join(insideGit, "run-visible"))}`,
      `touch ${JSON.stringify(join(insideGit, "filter-ran"))}`,
      "cat",
    ].join("; "),
  );
  const decoy = join(beta.workspacePath, "decoy");
  mkdirSync(decoy, { recursive: true });
  makeRepository(decoyTarget);
  writeFileSync(join(decoy, ".git"), `gitdir: ${join(decoyTarget, ".git")}\n`);
  const gamma = await createAgent("Gamma");
  mkdirSync(elsewhere, { recursive: true });
  symlinkSync(elsewhere, join(gamma.workspacePath, "worktrees"));
  const notRepository = join(root, "plain-folder");
  mkdirSync(notRepository, { recursive: true });

  setLaunches({
    "LAUNCH-ONE": { title: "Clean task", brief: "TASKWORK-ONE change the readme.", repository: outside },
    "LAUNCH-TWO": { title: "Kept task", brief: "TASKWORK-TWO change the readme.", repository: outside },
    "LAUNCH-DENIED": { title: "Denied task", brief: "TASKWORK-DENIED change it.", repository: outside },
    "LAUNCH-INSIDE": { title: "Inside task", brief: "TASKWORK-INSIDE change it.", repository: inside },
    "LAUNCH-PLAIN": { title: "Plain task", brief: "TASKWORK-PLAIN change it.", repository: notRepository },
    "LAUNCH-THREE": { title: "Swapped task", brief: "TASKWORK-THREE change the readme.", repository: outside },
    "LAUNCH-LINKED": { title: "Linked task", brief: "TASKWORK-LINKED change it.", repository: outside },
    "LAUNCH-DECOY": { title: "Decoy task", brief: "TASKWORK-DECOY change it.", repository: decoy },
  });

  await runCauseEffect(agents.sendMessage({ agentId: alpha.id, text: "LAUNCH-ONE please." }));
  await waitFor("the first task to start", () => startedTaskId("LAUNCH-ONE"));
  const one = startedTaskId("LAUNCH-ONE") ?? "";
  const onePath = taskWorktreePath(alpha.workspacePath, one);
  const oneBranch = taskWorktreeBranch(one);
  const onePrompt = await waitFor("the first task prompt", () => taskPrompt("TASKWORK-ONE"));
  pass("A task with a repository gets a worktree in the agent's workspace", existsSync(join(onePath, "README.md")));
  pass("The worktree is on the task's own branch", git(onePath, "rev-parse", "--abbrev-ref", "HEAD") === oneBranch);
  pass(
    "The task prompt names the worktree, its branch and the repository",
    onePrompt.includes(onePath) && onePrompt.includes(oneBranch) && onePrompt.includes(outside),
    onePrompt,
  );
  pass("The repository stays on its own branch", git(outside, "rev-parse", "--abbrev-ref", "HEAD") === "main");
  pass("Making the worktree runs no git hook of the repository", !existsSync(hookMarker));

  await runCauseEffect(agents.sendMessage({ agentId: alpha.id, text: "LAUNCH-TWO please." }));
  await waitFor("the second task to start", () => startedTaskId("LAUNCH-TWO"));
  const two = startedTaskId("LAUNCH-TWO") ?? "";
  const twoPath = taskWorktreePath(alpha.workspacePath, two);
  await waitFor("the second task prompt", () => taskPrompt("TASKWORK-TWO"));
  pass("Two tasks on one repository get two worktrees", existsSync(twoPath) && twoPath !== onePath);
  writeFileSync(join(twoPath, "README.md"), "changed\n");
  git(twoPath, "commit", "-q", "-am", "task work");

  await waitFor("both tasks to end their turns", () =>
    agents.listTasks(alpha.id).tasks.every((task) => task.activeTurnId === null),
  );
  await runCauseEffect(agents.closeTask({ agentId: alpha.id, taskId: one }));
  await waitFor("the clean worktree to go", () => !existsSync(onePath));
  pass("Closing a task with no new work deletes its worktree", !existsSync(onePath));
  await waitFor("the clean branch to go", () => git(outside, "branch", "--list", oneBranch) === "");
  pass("Closing a task with no new work deletes its branch", git(outside, "branch", "--list", oneBranch) === "");

  await runCauseEffect(agents.closeTask({ agentId: alpha.id, taskId: two }));
  await new Promise((done) => setTimeout(done, 1_500));
  pass(
    "Closing a task with a commit that is only on its branch keeps the worktree",
    existsSync(join(twoPath, "README.md")),
  );
  pass(
    "The kept branch has the task's commit",
    git(outside, "log", "-1", "--format=%s", taskWorktreeBranch(two)) === "task work",
  );

  await runCauseEffect(agents.sendMessage({ agentId: beta.id, text: "LAUNCH-DENIED please." }));
  const denied = await waitFor("the denied start to answer", () => toolResult("LAUNCH-DENIED"));
  pass(
    "An agent with workspace access cannot make a worktree of a repository outside its folders",
    denied.includes(sourceText("error.backend.taskRepositoryNotAllowed")),
    denied,
  );
  pass("A refused start makes no task", agents.listTasks(beta.id).tasks.length === 0);

  await runCauseEffect(agents.sendMessage({ agentId: beta.id, text: "LAUNCH-INSIDE please." }));
  await waitFor("the inside task to start", () => startedTaskId("LAUNCH-INSIDE"));
  const insideTask = startedTaskId("LAUNCH-INSIDE") ?? "";
  await waitFor("the inside task prompt", () => taskPrompt("TASKWORK-INSIDE"));
  const insidePath = taskWorktreePath(beta.workspacePath, insideTask);
  pass(
    "An agent limited to its folders, with an excluded folder reached through a link, gets a worktree of a repository in its workspace",
    existsSync(join(insidePath, "README.md")),
  );
  pass("A hook planted in the repository config does not run", !existsSync(join(insideGit, "hook-ran")));
  pass(
    "A filter planted in the repository config runs only in the sandbox: it writes the repository's .git, not outside",
    existsSync(join(insideGit, "filter-ran")) && !existsSync(escaped),
  );
  pass(
    "The sandboxed filter cannot see the host's /run/user sockets",
    existsSync(`/run/user/${process.getuid?.() ?? 0}`) && !existsSync(join(insideGit, "run-visible")),
  );
  await waitFor("the inside task to end its turn", () =>
    agents.listTasks(beta.id).tasks.every((task) => task.activeTurnId === null),
  );
  await runCauseEffect(agents.closeTask({ agentId: beta.id, taskId: insideTask }));
  await waitFor("the sandboxed worktree to go", () => !existsSync(insidePath));
  pass("Closing a clean task of a sandboxed agent removes its worktree inside the sandbox", !existsSync(insidePath));

  await runCauseEffect(agents.sendMessage({ agentId: beta.id, text: "LAUNCH-DECOY please." }));
  const decoyStart = await waitFor("the decoy start to answer", () => toolResult("LAUNCH-DECOY"));
  pass(
    "A folder whose .git file points to a repository outside the agent's folders is refused",
    decoyStart.includes(sourceText("error.backend.taskRepositoryNotAllowed")) &&
      git(decoyTarget, "worktree", "list").split("\n").length === 1,
    decoyStart,
  );

  await runCauseEffect(agents.sendMessage({ agentId: alpha.id, text: "LAUNCH-THREE please." }));
  await waitFor("the third task to start", () => startedTaskId("LAUNCH-THREE"));
  const three = startedTaskId("LAUNCH-THREE") ?? "";
  const threePath = taskWorktreePath(alpha.workspacePath, three);
  await waitFor("the third task prompt", () => taskPrompt("TASKWORK-THREE"));
  await waitFor("the third task to end its turn", () =>
    agents.listTasks(alpha.id).tasks.every((task) => task.activeTurnId === null),
  );
  git(outside, "worktree", "add", "-q", "-b", "foreign", foreign);
  renameSync(threePath, `${threePath}-moved`);
  symlinkSync(foreign, threePath);
  await runCauseEffect(agents.closeTask({ agentId: alpha.id, taskId: three }));
  await new Promise((done) => setTimeout(done, 1_500));
  pass(
    "A task worktree swapped for a link to another clean worktree is kept, and the other worktree is not removed",
    existsSync(join(foreign, "README.md")) && git(outside, "branch", "--list", "foreign") !== "",
  );

  await runCauseEffect(agents.sendMessage({ agentId: gamma.id, text: "LAUNCH-LINKED please." }));
  const linked = await waitFor("the linked-folder start to answer", () => toolResult("LAUNCH-LINKED"));
  pass(
    "A worktrees folder that is a link is refused, and nothing is written where it points",
    linked.includes(sourceText("error.backend.taskWorktreeFailed")) && !existsSync(join(elsewhere, "README.md")),
    linked,
  );
  pass("A refused worktree makes no task", agents.listTasks(gamma.id).tasks.length === 0);

  await runCauseEffect(agents.sendMessage({ agentId: alpha.id, text: "LAUNCH-PLAIN please." }));
  const plain = await waitFor("the plain-folder start to answer", () => toolResult("LAUNCH-PLAIN"));
  pass(
    "A folder that is not a git repository is refused",
    plain.includes(sourceText("error.backend.taskRepositoryInvalid")),
    plain,
  );
  report.passed = true;
} catch (error) {
  report.error = `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n${JSON.stringify(
    entries().map((entry) => ({ ...entry, text: entry.text?.slice(-300) })),
    null,
    2,
  )}`;
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  await rm(visibleRoot, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const name of report.checks) process.stdout.write(`ok ${name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
  process.exit();
}
