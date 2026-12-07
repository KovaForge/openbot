import { execFile } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Effect, Result, Schema } from "effect";
import { canSandboxCommands, sandboxedCommand } from "../command-sandbox";
import { isPathInside } from "../path-containment";

const GIT_TIMEOUT_MS = 60_000;
const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024;
const LINK_FILE_LIMIT = 4096;
const SAFE_GIT_CONFIG = [
  "--no-pager",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.allow=never",
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
  "-c",
  "worktree.useRelativePaths=false",
  ...["post-checkout", "reference-transaction", "post-index-change", "pre-auto-gc"].flatMap((event) => [
    "-c",
    `hook.${event}.enabled=false`,
  ]),
];

export const TASK_WORKTREE_FOLDER = "worktrees";

export class TaskWorktreeFailed extends Schema.TaggedError<TaskWorktreeFailed>()("TaskWorktreeFailed", {
  reason: Schema.Literals(["not-a-repository", "not-allowed", "unconfined", "git-failed"]),
  cause: Schema.Defect(),
}) {}

export interface TaskWorktree {
  repository: string;
  path: string;
  branch: string;
}

export type TaskWorktreeEnd = "removed" | "kept" | "missing";

export interface GitConfinement {
  readonly writableRoots: readonly string[];
  readonly excludedFolders: readonly string[];
}

interface GitRun {
  readonly confinement: GitConfinement | null;
  readonly writable: readonly string[];
  readonly readable?: readonly string[];
  readonly input?: string;
}

const READ_ONLY = (confinement: GitConfinement | null, readable: readonly string[]): GitRun => ({
  confinement,
  writable: [],
  readable,
});

interface TaskWorktreeLink {
  path: string;
  realPath: string;
  gitDir: string;
  commonDir: string;
}

const failed = (reason: TaskWorktreeFailed["reason"], message: string) =>
  new TaskWorktreeFailed({ reason, cause: new Error(message) });

export function taskWorktreePath(workspacePath: string, taskId: string): string {
  return join(workspacePath, TASK_WORKTREE_FOLDER, taskId);
}

export function taskWorktreeBranch(taskId: string): string {
  return `openbot/task-${taskId.replace(/[^a-zA-Z0-9]/gu, "").slice(-12)}`;
}

function git(args: readonly string[], run: GitRun): Effect.Effect<string, TaskWorktreeFailed> {
  const plain = [...SAFE_GIT_CONFIG, ...args];
  const target =
    run.confinement === null
      ? { command: "git", args: plain }
      : sandboxedCommand("git", plain, {
          writable: run.writable,
          readable: run.readable,
          hidden: run.confinement.excludedFolders,
        });
  if (target === null)
    return Effect.fail(
      canSandboxCommands()
        ? failed("git-failed", "A sandbox folder is a link or moved.")
        : failed("unconfined", "No sandbox for git on this computer."),
    );
  return Effect.callback<string, TaskWorktreeFailed>((resume) => {
    const child = execFile(
      target.command,
      [...target.args],
      {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_OUTPUT_LIMIT,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout) => {
        if (error) resume(Effect.fail(new TaskWorktreeFailed({ reason: "git-failed", cause: error })));
        else resume(Effect.succeed(stdout.trim()));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(run.input ?? "");
    return Effect.sync(() => {
      child.kill();
    });
  });
}

const realPathOf = (path: string) =>
  Effect.tryPromise({
    try: () => realpath(path),
    catch: (cause) => new TaskWorktreeFailed({ reason: "not-a-repository", cause }),
  });

export function canConfineGit(): boolean {
  return canSandboxCommands();
}

const realPaths = (paths: readonly string[]) =>
  Effect.forEach(paths, (path) => Effect.tryPromise(() => realpath(path)).pipe(Effect.orElseSucceed(() => null)));

const checkInsideAgentFolders = Effect.fn("TaskWorktrees.checkInsideAgentFolders")(function* (
  path: string,
  confinement: GitConfinement | null,
) {
  if (confinement === null) return;
  const roots = yield* realPaths(confinement.writableRoots);
  const excluded = yield* Effect.forEach(confinement.excludedFolders, (folder) =>
    Effect.tryPromise(() => realpath(folder)).pipe(Effect.orElseSucceed(() => folder)),
  );
  const inside = roots.some((root) => root !== null && isPathInside(root, path));
  const blocked = excluded.some((folder) => isPathInside(folder, path) || isPathInside(path, folder));
  if (!inside || blocked) return yield* failed("not-allowed", "Outside the agent's folders.");
});

export const repositoryRoot = Effect.fn("TaskWorktrees.repositoryRoot")(function* (
  repository: string,
  confinement: GitConfinement | null,
) {
  if (!isAbsolute(repository)) return yield* failed("not-a-repository", "Not absolute.");
  if (confinement !== null && !canSandboxCommands()) return yield* failed("unconfined", "No sandbox for git.");
  const given = yield* realPathOf(repository);
  const top = yield* git(["-C", given, "rev-parse", "--show-toplevel"], READ_ONLY(confinement, [given])).pipe(
    Effect.mapError((failure) => new TaskWorktreeFailed({ reason: "not-a-repository", cause: failure.cause })),
  );
  const root = yield* realPathOf(top);
  yield* checkInsideAgentFolders(root, confinement);
  return root;
});

const commonDirOf = Effect.fn("TaskWorktrees.commonDirOf")(function* (
  path: string,
  confinement: GitConfinement | null,
) {
  const common = yield* git(
    ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    READ_ONLY(confinement, [path]),
  );
  const real = yield* realPathOf(common);
  yield* checkInsideAgentFolders(real, confinement);
  return real;
});

const worktreeFolder = Effect.fn("TaskWorktrees.worktreeFolder")(function* (workspacePath: string) {
  const folder = join(workspacePath, TASK_WORKTREE_FOLDER);
  yield* Effect.tryPromise({
    try: () => mkdir(folder, { recursive: true }),
    catch: (cause) => new TaskWorktreeFailed({ reason: "git-failed", cause }),
  });
  const stats = yield* Effect.tryPromise({
    try: () => lstat(folder),
    catch: (cause) => new TaskWorktreeFailed({ reason: "git-failed", cause }),
  });
  if (stats.isSymbolicLink() || !stats.isDirectory()) return yield* failed("git-failed", "The folder is a link.");
  const workspace = yield* realPathOf(workspacePath);
  const real = yield* realPathOf(folder);
  if (real !== join(workspace, TASK_WORKTREE_FOLDER)) return yield* failed("git-failed", "The folder moved.");
  return real;
});

export const createTaskWorktree = Effect.fn("TaskWorktrees.create")(function* (input: {
  root: string;
  workspacePath: string;
  taskId: string;
  confinement: GitConfinement | null;
}) {
  const common = yield* commonDirOf(input.root, input.confinement);
  const folder = yield* worktreeFolder(input.workspacePath);
  const path = join(folder, input.taskId);
  const taken = yield* Effect.tryPromise(() => lstat(path)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (taken) return yield* failed("git-failed", "The worktree folder exists.");
  const branch = taskWorktreeBranch(input.taskId);
  const run: GitRun = { confinement: input.confinement, writable: [common, folder], readable: [input.root] };
  const base = yield* git(["-C", input.root, "rev-parse", "--verify", "HEAD^{commit}"], run);
  yield* git(["-C", input.root, "worktree", "add", "-b", branch, path, base], run);
  return { repository: input.root, path: taskWorktreePath(input.workspacePath, input.taskId), branch };
});

function readLinkFile(path: string): string | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || stats.size > LINK_FILE_LIMIT) return null;
    const buffer = Buffer.alloc(stats.size);
    const read = readSync(descriptor, buffer, 0, stats.size, 0);
    return buffer.subarray(0, read).toString("utf8").trim();
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

function isRealFolder(path: string): boolean | null {
  try {
    const stats = lstatSync(path);
    return !stats.isSymbolicLink() && stats.isDirectory();
  } catch {
    return null;
  }
}

function taskWorktreeLink(workspacePath: string, taskId: string): TaskWorktreeLink | "missing" | "unsafe" {
  const folder = join(workspacePath, TASK_WORKTREE_FOLDER);
  const path = join(folder, taskId);
  const folderReal = isRealFolder(folder);
  if (folderReal === null) return "missing";
  if (!folderReal) return "unsafe";
  const pathReal = isRealFolder(path);
  if (pathReal === null) return "missing";
  if (!pathReal) return "unsafe";
  try {
    const realPath = realpathSync(path);
    if (realPath !== join(realpathSync(workspacePath), TASK_WORKTREE_FOLDER, taskId)) return "unsafe";
    const gitDir = readLinkFile(join(path, ".git"))?.match(/^gitdir: (.+)$/u)?.[1];
    if (!gitDir || !isAbsolute(gitDir)) return "unsafe";
    if (readLinkFile(join(gitDir, "gitdir")) !== join(realPath, ".git")) return "unsafe";
    const common = readLinkFile(join(gitDir, "commondir"));
    if (!common) return "unsafe";
    return { path, realPath, gitDir, commonDir: resolve(gitDir, common) };
  } catch {
    return "unsafe";
  }
}

export function readTaskWorktree(workspacePath: string, taskId: string): TaskWorktree | null {
  const link = taskWorktreeLink(workspacePath, taskId);
  if (typeof link === "string") return null;
  return {
    repository: basename(link.commonDir) === ".git" ? dirname(link.commonDir) : link.commonDir,
    path: link.path,
    branch: taskWorktreeBranch(taskId),
  };
}

export const endTaskWorktree = Effect.fn("TaskWorktrees.end")(function* (
  workspacePath: string,
  taskId: string,
  confinement: GitConfinement | null,
) {
  const link = taskWorktreeLink(workspacePath, taskId);
  if (link === "missing") return "missing" satisfies TaskWorktreeEnd;
  if (link === "unsafe") return "kept" satisfies TaskWorktreeEnd;
  const path = link.realPath;
  const common = yield* realPathOf(link.commonDir).pipe(
    Effect.tap((real) => checkInsideAgentFolders(real, confinement)),
    Effect.result,
  );
  if (Result.isFailure(common)) return "kept" satisfies TaskWorktreeEnd;
  const run: GitRun = { confinement, writable: [common.success, dirname(path)] };
  const branch = taskWorktreeBranch(taskId);
  const current = yield* git(["-C", path, "rev-parse", "--abbrev-ref", "HEAD"], run);
  const changes = yield* git(["-C", path, "status", "--porcelain", "--untracked-files=all"], run);
  const ownRef = `refs/heads/${current}`;
  const otherRefs = (yield* git(
    ["-C", path, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"],
    run,
  ))
    .split("\n")
    .filter((ref) => ref !== "" && ref !== ownRef);
  const onlyHere = yield* git(["-C", path, "rev-list", "--count", "--stdin"], {
    ...run,
    input: ["HEAD", ...(otherRefs.length > 0 ? ["--not", ...otherRefs] : []), ""].join("\n"),
  });
  if (changes !== "" || onlyHere !== "0") return "kept" satisfies TaskWorktreeEnd;
  yield* git(["--git-dir", common.success, "worktree", "remove", path], run);
  if (current === branch) yield* git(["--git-dir", common.success, "branch", "-D", branch], run).pipe(Effect.ignore);
  return "removed" satisfies TaskWorktreeEnd;
});
