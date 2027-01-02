# OBIP034: A switch that turns side threads off

Status: In review

## Problem

A person can end up in a side thread without meaning to, for example with one press on **Run in new
thread** beside a queued message. Later messages then go to the thread and not to the main chat or a channel.

## Change

One server setting, **Side threads**, in the Server settings of the computer that runs the server and as `openbot-cli setting set sideThreads`.
It is on by default, so nothing changes until someone turns it off.

When it is off:

- The server refuses to start a thread, to branch one, to move a queued message into one, and to take a
  typed message in an ordinary one. The refusal tells the person to use the chat.
- Agents do not get `openbot.start_task`. A message with `newThreadTitle` goes to the teammate's normal queue.
- The desktop and web apps and the Chrome extension hide the controls that start a thread, and the sidebar
  does not list threads. Old threads stay readable from the thread list in the chat header. Nothing is deleted.
- The server stops advertising the queued-message and branch features, which also hides those two controls
  in apps that read them.
- Routine and channel work run as before. The meeting thread of a live meeting is still made.

## Limits

- The phone app keeps its **New thread** entries. The server refuses the request.
- A client of another computer has no switch. It reads the setting from the two missing features when it
  connects, so an open window must reconnect to hide or show the buttons. Change the setting with
  `openbot-cli setting set sideThreads off` on the computer that runs the server. A switch for connected
  clients can follow with a fork capability.
- Outside MCP clients cannot start or continue a task. They get `side_threads_off`.
- Typing into the thread of an earlier meeting is refused like in any ordinary thread.
- Agents that use a provider with a restored session can still see the tool. The server refuses the call.
