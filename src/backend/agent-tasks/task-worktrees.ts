import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Effect, Result, Schema } from "effect";
import { isPathInside } from "../path-containment";

const GIT_TIMEOUT_MS = 60_000;
const SAFE_GIT_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never"];

export const TASK_WORKTREE_FOLDER = "worktrees";

export class TaskWorktreeFailed extends Schema.TaggedError<TaskWorktreeFailed>()("TaskWorktreeFailed", {
  reason: Schema.Literals(["not-a-repository", "not-allowed", "runs-programs", "git-failed"]),
  cause: Schema.Defect(),
}) {}

export interface TaskWorktree {
  repository: string;
  path: string;
  branch: string;
  base: string;
}

export type TaskWorktreeEnd = "removed" | "kept" | "missing";

// Settings in a repository's own config that make the git commands here start another program. OpenBot runs
// git outside the agent's sandbox, so an agent that may write the repository could otherwise run code through them.
const RUNS_PROGRAMS =
  /^(?:filter\.|core\.(?:sshcommand|gitproxy|askpass|alternaterefscommand)$|diff\.(?:external$|.+\.(?:command|textconv)$)|merge\..+\.driver$|uploadpack\.|gpg\.)/iu;

export function taskWorktreePath(workspacePath: string, taskId: string): string {
  return join(workspacePath, TASK_WORKTREE_FOLDER, taskId);
}

export function taskWorktreeBranch(taskId: string): string {
  return `openbot/task-${taskId.replace(/[^a-zA-Z0-9]/gu, "").slice(-12)}`;
}

function git(args: readonly string[]): Effect.Effect<string, TaskWorktreeFailed> {
  return Effect.callback<string, TaskWorktreeFailed>((resume) => {
    const child = execFile(
      "git",
      [...SAFE_GIT_CONFIG, ...args],
      {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout) => {
        if (error) resume(Effect.fail(new TaskWorktreeFailed({ reason: "git-failed", cause: error })));
        else resume(Effect.succeed(stdout.trim()));
      },
    );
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

export const repositoryRoot = Effect.fn("TaskWorktrees.repositoryRoot")(function* (repository: string) {
  if (!isAbsolute(repository))
    return yield* new TaskWorktreeFailed({ reason: "not-a-repository", cause: new Error("Not absolute.") });
  const given = yield* realPathOf(repository);
  const top = yield* git(["-C", given, "rev-parse", "--show-toplevel"]).pipe(
    Effect.mapError((failure) => new TaskWorktreeFailed({ reason: "not-a-repository", cause: failure.cause })),
  );
  return yield* realPathOf(top);
});

const checkConfigRunsNoPrograms = Effect.fn("TaskWorktrees.checkConfigRunsNoPrograms")(function* (path: string) {
  const keys = yield* git(["-C", path, "config", "--list", "--includes", "--show-scope", "--name-only"]);
  const unsafe = keys.split("\n").some((line) => {
    const [scope, key] = line.split("\t");
    return (scope === "local" || scope === "worktree") && key !== undefined && RUNS_PROGRAMS.test(key);
  });
  if (unsafe)
    return yield* new TaskWorktreeFailed({
      reason: "runs-programs",
      cause: new Error("The repository config names a program."),
    });
});

export const checkRepositoryAllowed = Effect.fn("TaskWorktrees.checkRepositoryAllowed")(function* (
  root: string,
  writableRoots: readonly string[] | null,
  excludedFolders: readonly string[],
) {
  if (writableRoots === null) return;
  const roots = yield* Effect.forEach(writableRoots, (path) =>
    Effect.tryPromise(() => realpath(path)).pipe(Effect.orElseSucceed(() => null)),
  );
  const excluded = yield* Effect.forEach(excludedFolders, (path) =>
    Effect.tryPromise(() => realpath(path)).pipe(Effect.orElseSucceed(() => path)),
  );
  const inside = roots.some((allowed) => allowed !== null && isPathInside(allowed, root));
  const blocked = excluded.some((folder) => isPathInside(folder, root) || isPathInside(root, folder));
  if (!inside || blocked)
    return yield* new TaskWorktreeFailed({ reason: "not-allowed", cause: new Error("Outside the agent's folders.") });
});

export const createTaskWorktree = Effect.fn("TaskWorktrees.create")(function* (input: {
  root: string;
  workspacePath: string;
  taskId: string;
}) {
  const path = taskWorktreePath(input.workspacePath, input.taskId);
  const branch = taskWorktreeBranch(input.taskId);
  yield* checkConfigRunsNoPrograms(input.root);
  const base = yield* git(["-C", input.root, "rev-parse", "--verify", "HEAD^{commit}"]);
  yield* git(["-C", input.root, "worktree", "add", "-b", branch, path, base]);
  return { repository: input.root, path, branch, base } satisfies TaskWorktree;
});

const isWorktreeFolder = (path: string) =>
  Effect.tryPromise(() => stat(join(path, ".git"))).pipe(
    Effect.map((stats) => stats.isFile()),
    Effect.orElseSucceed(() => false),
  );

export const endTaskWorktree = Effect.fn("TaskWorktrees.end")(function* (workspacePath: string, taskId: string) {
  const path = taskWorktreePath(workspacePath, taskId);
  if (!(yield* isWorktreeFolder(path))) return "missing" satisfies TaskWorktreeEnd;
  const branch = taskWorktreeBranch(taskId);
  const safe = yield* checkConfigRunsNoPrograms(path).pipe(Effect.result);
  if (Result.isFailure(safe)) return "kept" satisfies TaskWorktreeEnd;
  const current = yield* git(["-C", path, "rev-parse", "--abbrev-ref", "HEAD"]);
  const changes = yield* git(["-C", path, "status", "--porcelain", "--untracked-files=all"]);
  const ownRef = `refs/heads/${current}`;
  const otherRefs = (yield* git([
    "-C",
    path,
    "for-each-ref",
    "--format=%(refname)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]))
    .split("\n")
    .filter((ref) => ref !== "" && ref !== ownRef);
  const onlyHere = yield* git([
    "-C",
    path,
    "rev-list",
    "--count",
    "HEAD",
    ...(otherRefs.length > 0 ? ["--not", ...otherRefs] : []),
  ]);
  if (changes !== "" || onlyHere !== "0") return "kept" satisfies TaskWorktreeEnd;
  const common = yield* git(["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  yield* git(["--git-dir", common, "worktree", "remove", path]);
  if (current === branch) yield* git(["--git-dir", common, "branch", "-D", branch]).pipe(Effect.ignore);
  return "removed" satisfies TaskWorktreeEnd;
});
