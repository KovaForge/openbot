### Added

- Workflow runs continue after an OpenBot restart. A text or condition step that the restart stopped
  runs again, and an agent step continues its turn with a note to check what already ran.
- A workflow step that fails for a passing reason (the provider is busy, offline or out of usage, the
  model timed out, or the agent could not get the step) tries again by itself after 5, 20 and 80
  minutes. The run stays open while it waits, the step shows the time of the next try, and Stop
  cancels it.
