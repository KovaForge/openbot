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
bun scripts/dev-automation/blood-chat-compare.ts --arms=aa --pairs=6
bun scripts/dev-automation/blood-chat-compare.ts --pairs=12
bun scripts/dev-automation/blood-chat-compare.ts --arms=pulse --pairs=12
```

Before each run, the comparison waits for a 1-minute load below 3, and it checks focus and the frame
interval. `--exploratory` skips these checks and gives no win or loss reading. A verdict needs 12
pairs. The thresholds are in the script and were set before any counted run. Set
`OPENBOT_BLOOD_GAPS_ONLY=1` to run the scroll probe without its hit test.

## Missing against the stock window

Code block language name and Copy button, attachments, voice, search, threads, model picker, stop
button, theming, translated text, links (inert), approvals and questions (a plain notice). A blank
line splits a message, so loose lists break apart and reference links stay plain text.

## Toolchain note

The module builds with `--opt s`: Blood 0.0.28 warns that Clang 23.1.5 can miscompile loops at
`-O2` and `-O3`.
