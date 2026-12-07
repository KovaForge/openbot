### Added

- A side task can get its own copy of a git repository. When an agent starts a task with a repository,
  OpenBot makes a git worktree on a new branch in the `worktrees` folder of the agent's working
  directory, and the task works and commits only there. Two tasks on one repository no longer change
  the same files. When the task ends, OpenBot deletes the copy and its branch if nothing in it would be
  lost; a copy with changes or commits that no other branch has stays.
  For an agent limited to its folders, git runs in a sandbox (bubblewrap on Linux, sandbox-exec on macOS)
  that can write only the repository's git folder and the task copies.
