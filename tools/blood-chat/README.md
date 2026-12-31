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

## Check

```sh
bun scripts/blood-chat-e2e.ts
bun run dev:bench --scenario=s22-blood-parity --runs=1
bun scripts/dev-automation/blood-chat-compare.ts --arms=aa --pairs=6 --label=noise-aa
bun scripts/dev-automation/blood-chat-compare.ts --pairs=12 --noise=noise-aa --label=ab-12
bun scripts/dev-automation/blood-chat-compare.ts --arms=pulse --pairs=12 --label=pulse-12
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

## Missing against the stock window

Code block language name and Copy button, attachments, voice, search, threads, model picker, stop
button, theming, translated text, links (inert), approvals and questions (a plain notice). A blank
line splits a message, so loose lists break apart and reference links stay plain text. A code fence
opened on a list marker line with a blank line inside, or indented four spaces after a blank line,
swallows following text as code.

## Toolchain note

The module builds with `--opt s`: Blood 0.0.28 warns that Clang 23.1.5 can miscompile loops at
`-O2` and `-O3`.
