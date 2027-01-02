import { existsSync } from "node:fs";
import { join } from "node:path";

export const BLOOD_CHAT_PATH = "/blood-chat.html";
export const BLOOD_CHAT_PRELOAD = "blood-chat.cjs";

export const BLOOD_MISSION_PATH = "/blood-mission.html";
export const BLOOD_MISSION_PRELOAD = "blood-mission.cjs";

const SWITCH = "--blood-chat";
const MISSION_SWITCH = "--blood-mission";
/** Starts without Blood mission control even when the marker file is present. */
const NO_MISSION_SWITCH = "--no-blood-mission";
/** A file with this name in the user data folder makes every window start open Blood mission control. */
const MISSION_DEFAULT_FILE = "blood-mission-default";
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/u;

export interface BloodChatSwitch {
  agentId: string | null;
}

export function readBloodChatSwitch(argv: readonly string[] = process.argv): BloodChatSwitch | null {
  return readSwitch(SWITCH, argv);
}

export function readBloodMissionSwitch(argv: readonly string[] = process.argv): BloodChatSwitch | null {
  return readSwitch(MISSION_SWITCH, argv);
}

/**
 * The app writes its own login entry and app menu entry without arguments, so a default cannot live in them.
 */
export function addDefaultBloodMissionSwitch(argv: string[], userDataPath: string): void {
  if (argv.includes(NO_MISSION_SWITCH) || readBloodMissionSwitch(argv) || readBloodChatSwitch(argv)) return;
  if (existsSync(join(userDataPath, MISSION_DEFAULT_FILE))) argv.push(MISSION_SWITCH);
}

function readSwitch(name: string, argv: readonly string[]): BloodChatSwitch | null {
  for (const argument of argv) {
    if (argument === name) return { agentId: null };
    if (!argument.startsWith(`${name}=`)) continue;
    const agentId = argument.slice(name.length + 1);
    return { agentId: AGENT_ID.test(agentId) ? agentId : null };
  }
  return null;
}
