### Fixed

- A large or slow Gemini folder no longer keeps every provider at "Checking" after an update. OpenBot copies the Gemini
  sign-in and chats to its own folder once. It now waits at most 8 seconds for this copy, starts the providers, and
  finishes the copy at the next start. On a joined server, that server must also be on the new version.
