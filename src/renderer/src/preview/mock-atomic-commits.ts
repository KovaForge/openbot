import { type AtomicCommitSettings, type OpenBotDesktopApi, parseAtomicCommitSettings } from "@openbot/contracts/ipc";

export function createMockAtomicCommits(): Pick<
  OpenBotDesktopApi["hostAdmin"],
  "getAtomicCommits" | "setAtomicCommits"
> {
  let settings: AtomicCommitSettings = { owners: [] };
  return {
    getAtomicCommits: async () => ({ owners: [...settings.owners] }),
    setAtomicCommits: async (input) => {
      settings = parseAtomicCommitSettings(input);
      return { owners: [...settings.owners] };
    },
  };
}
