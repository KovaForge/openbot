export const BLOOD_CHAT_PATH = "/blood-chat.html";
export const BLOOD_CHAT_PRELOAD = "blood-chat.cjs";

const SWITCH = "--blood-chat";
const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/u;

export interface BloodChatSwitch {
  agentId: string | null;
}

export function readBloodChatSwitch(argv: readonly string[] = process.argv): BloodChatSwitch | null {
  for (const argument of argv) {
    if (argument === SWITCH) return { agentId: null };
    if (!argument.startsWith(`${SWITCH}=`)) continue;
    const agentId = argument.slice(SWITCH.length + 1);
    return { agentId: AGENT_ID.test(agentId) ? agentId : null };
  }
  return null;
}
