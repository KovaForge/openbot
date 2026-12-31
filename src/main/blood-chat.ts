export const BLOOD_CHAT_PATH = "/blood-chat.html";
export const BLOOD_CHAT_PRELOAD = "blood-chat.cjs";

export const BLOOD_MISSION_PATH = "/blood-mission.html";
export const BLOOD_MISSION_PRELOAD = "blood-mission.cjs";

const SWITCH = "--blood-chat";
const MISSION_SWITCH = "--blood-mission";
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

function readSwitch(name: string, argv: readonly string[]): BloodChatSwitch | null {
  for (const argument of argv) {
    if (argument === name) return { agentId: null };
    if (!argument.startsWith(`${name}=`)) continue;
    const agentId = argument.slice(name.length + 1);
    return { agentId: AGENT_ID.test(agentId) ? agentId : null };
  }
  return null;
}
