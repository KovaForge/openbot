# Blood chat window prototype

Opt-in experiment. Blood (pinned 0.0.28) keeps the transcript, picks the rows near the viewport and
returns changed blocks. The browser keeps the DOM, scrolling, selection and a native textarea.

## Build and run

```sh
tools/blood-chat/build.sh        # module, app, narrow preload
electron . --blood-chat          # the chat window uses the prototype
electron . --blood-chat=<agentId>  # also opens that chat
```

## Heartbeat presentation

The `Heartbeat` button shows a small heart with branching arteries above the transcript. It is off by
default and the choice stays on this computer. It uses CSS `transform` and `opacity` only, so no
script runs for each frame. It stays still with reduced motion, and stops when the window is hidden.

## Mission control state feed

`window.bloodChat.onMissionState(listener)` sends an initial state and then sends changed states.
Call its returned function to stop the feed. No layout subscribes yet. The feed uses the desktop
bridge for the server that owns the Blood window and reads the active channel pages and changed
channels. It returns state, approval and question counts, visible channel task handoffs, and quota
windows when the provider reports them. It sends no transcript text, question text, approval
commands, or workspace paths.

- `waiting` means the bridge reported a pending human input, approval, or browser takeover.
  A channel dependency or queue hold is `blocked`.
- Direct streaming is available for the open chat. Channel streaming comes from visible reply
  messages. Other direct chats and private side threads have no live reply stream here.
- Channel handoffs require a task and its request author or parent assignment in the visible
  page. The bridge does not supply an independent handoff log or partial replies that have not
  yet reached channel history. Direct completion is available after a turn ends during the
  subscription.
- Quota windows reflect readings the desktop bridge received for the matching provider and
  account. An empty set means no usable reading. Some quotas cover a shared provider pool.
- `activityComplete` records receipt of a runtime snapshot. `attentionComplete` reports whether
  the host included all pending attention items in that snapshot.

## Check

```sh
bun scripts/blood-chat-e2e.ts
bun scripts/blood-mission-feed-e2e.ts
bun run dev:bench --scenario=s22-blood-parity --runs=1
bun scripts/dev-automation/blood-chat-compare.ts --arms=aa --pairs=6 --label=noise-aa
bun scripts/dev-automation/blood-chat-compare.ts --pairs=12 --noise=noise-aa --label=ab-12
bun scripts/dev-automation/blood-chat-compare.ts --arms=pulse --pairs=12 --label=pulse-12
bun scripts/dev-automation/blood-chat-compare.ts --arms=motion --pairs=12 --label=mission-motion-12
bun scripts/dev-automation/blood-chat-compare.ts --arms=mission --pairs=12 --noise=noise-aa --label=mission-stock-12
```

Before each counted run, the comparison waits for a 1-minute load below 3, and after each run it
checks that 1-minute load stayed at or below 5.5 (allowing up to 2.5 for the app's own load), focus
held, the frame interval stayed at 16.7 ± 0.5 ms, and all 300 keys were sampled. Precondition
failures are logged and the pair is retried; each completed pair is saved immediately so `--resume`
with the same `--label` can continue or extend 12 pairs to 20. `--exploratory` skips these checks
and gives no win, loss, or noise reading. A stock-vs-stock noise gate needs at least 6 quiet pairs,
with each metric's 95% paired-difference half-width below half of its effective win threshold
(`max(winMs, median(A) * winShare) / 2`), recorded here before any counted run. A GO verdict needs
12 quiet pairs, a passed stock-vs-stock noise gate (`--noise=<label>`), parity passing, and an
`EventLatency` cross-check (`OPENBOT_BLOOD_TRACE=1`) within 8 ms. Set `OPENBOT_BLOOD_GAPS_ONLY=1`
to run the scroll probe without its hit test (blank frames are not measured in that mode).

## Mission Control window

`electron . --blood-mission` opens the mission window: the map, the conversation, decisions and
outcomes. The conversation has paging, streaming, Stop, attachments, dictation, model and effort,
thread switching, approvals, search (Ctrl+F for the conversation, Ctrl+K for the workspace), links,
code Copy and table sorting with Markdown and CSV copy.

`bun run dev:bench --scenario=s23-blood-mission --runs=1` checks it against a test server.

## Missing against the stock window

In both Blood windows: translated text, the app theme, and the rich rows (generated images and
video, interactive blocks, payments and skill suggestions), which show a notice. In the chat window
also: attachments, voice, search, threads, model picker, stop button, links, approvals and
questions. Reference links whose definition is in another paragraph stay plain text, and syntax
colours are not applied to a code fence inside a list.

## Toolchain note

The module builds with `--opt s`: Blood 0.0.28 warns that Clang 23.1.5 can miscompile loops at
`-O2` and `-O3`.
