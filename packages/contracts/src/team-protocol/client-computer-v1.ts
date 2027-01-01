import { type DynamicRecord, isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "../runtime-values";
import { adminRoute, empty, type OptionalRouteCodec } from "./admin-wire";

export const CLIENT_COMPUTER_CAPABILITY = "client-computer-v1";
export const CLIENT_COMPUTER_USE_CAPABILITY = "client-computer-use-v1";
export const CLIENT_COMPUTER_UNATTENDED_CAPABILITY = "client-computer-unattended-v1";

export const CLIENT_COMPUTER_ROUTES = {
  presence: "/v1/client-computer/presence",
  result: "/v1/client-computer/result",
} as const;

export const CLIENT_COMPUTER_EVENT = "client-computer-command";

export const CLIENT_COMPUTER_PRESENCE_TTL_MS = 75_000;
export const CLIENT_COMPUTER_APPROVAL_MS = 120_000;
export const CLIENT_COMPUTER_ANSWER_MARGIN_MS = 15_000;

export const CLIENT_COMPUTER_LIMITS = {
  computerId: 128,
  name: 80,
  hostName: 255,
  tailscaleIps: 8,
  tailscaleIp: 100,
  path: 4_096,
  shell: 200,
  agentId: 128,
  agentName: 200,
  unattendedAgents: 1_000,
  commandId: 128,
  command: 20_000,
  runMinMs: 1_000,
  runDefaultMs: 120_000,
  runMaxMs: 600_000,
  writeText: 500_000,
  target: 8_192,
  resultText: 200_000,
  image: 700_000,
  error: 2_000,
  toolName: 64,
  toolArguments: 200_000,
} as const;

export const CLIENT_COMPUTER_PLATFORMS = ["darwin", "win32", "linux"] as const;
export type ClientComputerPlatform = (typeof CLIENT_COMPUTER_PLATFORMS)[number];

export const CLIENT_COMPUTER_ACCESS = ["ask", "full"] as const;
export type ClientComputerAccess = (typeof CLIENT_COMPUTER_ACCESS)[number];

export type ClientComputerUnattended = "all" | string[];

export type ClientComputerInfo = {
  id: string;
  name: string;
  platform: ClientComputerPlatform;
  home: string;
  shell: string;
  access: ClientComputerAccess;
  computerUse?: true;
  unattended?: ClientComputerUnattended;
};

export type ClientComputerPresence =
  | { sharing: false }
  | { sharing: true; computer: ClientComputerInfo; machineHash?: string; hostName?: string; tailscaleIps?: string[] };

export type ClientComputerCommand =
  | { kind: "run"; command: string; cwd: string | null; timeoutMs: number }
  | { kind: "read_file"; path: string }
  | { kind: "write_file"; path: string; text: string; append: boolean }
  | { kind: "list_directory"; path: string }
  | { kind: "open"; target: string }
  | { kind: "screenshot" }
  | { kind: "rename"; name: string }
  | { kind: "computer_use"; tool: string; arguments: DynamicRecord }
  | { kind: "computer_tools"; tool: string | null };

export type ClientComputerCommandEvent = {
  type: typeof CLIENT_COMPUTER_EVENT;
  id: string;
  agentId: string;
  agentName: string;
  agentColor: string | null;
  command: ClientComputerCommand;
  unattended?: true;
};

export type ClientComputerCancelEvent = {
  type: typeof CLIENT_COMPUTER_EVENT;
  id: string;
  cancel: true;
};

export type ClientComputerEvent = ClientComputerCommandEvent | ClientComputerCancelEvent;

export type ClientComputerResult = { text: string; image: string | null };

export const CLIENT_COMPUTER_FAILURE_CODES = ["denied", "not-shared", "not-found", "timeout", "failed"] as const;
export type ClientComputerFailureCode = (typeof CLIENT_COMPUTER_FAILURE_CODES)[number];

export type ClientComputerAnswer =
  | { id: string; ok: true; result: ClientComputerResult }
  | { id: string; ok: false; error: string; code: ClientComputerFailureCode };

export function clientComputerWaitMs(command: ClientComputerCommand): number {
  return (
    CLIENT_COMPUTER_APPROVAL_MS +
    CLIENT_COMPUTER_ANSWER_MARGIN_MS +
    (command.kind === "run" ? command.timeoutMs : command.kind === "computer_use" ? 90_000 : 60_000)
  );
}

export function clientComputerNeedsComputerUse(command: ClientComputerCommand): boolean {
  return command.kind === "computer_use" || command.kind === "computer_tools";
}

function invalid(): never {
  throw new Error("Invalid client computer value.");
}

function text(value: unknown, maximum: number, minimum = 0): string {
  return isString(value) && value.length >= minimum && value.length <= maximum ? value : invalid();
}

export function clientComputerName(value: unknown): string {
  if (!isString(value)) return invalid();
  const name = value
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  return name.length >= 1 && name.length <= CLIENT_COMPUTER_LIMITS.name ? name : invalid();
}

function visibleText(value: unknown, maximum: number): string {
  const result = text(value, maximum, 1);
  return /[\0\p{Cf}]/u.test(result) ? invalid() : result;
}

function writtenText(value: unknown): string {
  const result = text(value, CLIENT_COMPUTER_LIMITS.writeText);
  return result.includes("\0") ? invalid() : result;
}

function whole(value: unknown, minimum: number, maximum: number): number {
  return isNumber(value) && Number.isInteger(value) && value >= minimum && value <= maximum ? value : invalid();
}

function openTarget(value: unknown): string {
  const target = visibleText(value, CLIENT_COMPUTER_LIMITS.target);
  if (!URL.canParse(target)) return target;
  const protocol = new URL(target).protocol;
  if (protocol === "http:" || protocol === "https:" || protocol === "mailto:") return target;
  return /^[A-Za-z]:[\\/]/u.test(target) ? target : invalid();
}

export function decodeClientComputerUnattended(value: unknown): ClientComputerUnattended {
  if (value === "all") return "all";
  if (!Array.isArray(value) || value.length > CLIENT_COMPUTER_LIMITS.unattendedAgents) return invalid();
  return [...new Set(value.map((agentId) => text(agentId, CLIENT_COMPUTER_LIMITS.agentId, 1)))];
}

export function clientComputerAllowsUnattended(
  unattended: ClientComputerUnattended | undefined,
  agentId: string,
): boolean {
  return unattended === "all" || unattended?.includes(agentId) === true;
}

export function decodeClientComputerInfo(value: unknown): ClientComputerInfo {
  if (!isDynamicRecord(value) || !isOneOf(CLIENT_COMPUTER_PLATFORMS, value.platform)) return invalid();
  if (!isOneOf(CLIENT_COMPUTER_ACCESS, value.access)) return invalid();
  return {
    id: text(value.id, CLIENT_COMPUTER_LIMITS.computerId, 1),
    name: clientComputerName(value.name),
    platform: value.platform,
    home: text(value.home, CLIENT_COMPUTER_LIMITS.path),
    shell: text(value.shell, CLIENT_COMPUTER_LIMITS.shell),
    access: value.access,
    ...(value.computerUse === true ? { computerUse: true as const } : {}),
    ...(value.unattended === undefined ? {} : { unattended: decodeClientComputerUnattended(value.unattended) }),
  };
}

function isTailscaleIpv6(value: string): boolean {
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const leftRaw = halves[0] ?? "";
  const rightRaw = halves[1] ?? "";
  const left = leftRaw ? leftRaw.split(":") : [];
  const right = rightRaw ? rightRaw.split(":") : [];
  const isHextet = (part: string) => /^[0-9a-f]{1,4}$/u.test(part);
  if (!left.every(isHextet) || !right.every(isHextet)) return false;
  if (halves.length === 1) {
    if (left.length !== 8) return false;
  } else if (left.length + right.length >= 8) {
    return false;
  }
  const expanded =
    halves.length === 1 ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  const g0 = Number.parseInt(expanded[0] ?? "", 16);
  const g1 = Number.parseInt(expanded[1] ?? "", 16);
  const g2 = Number.parseInt(expanded[2] ?? "", 16);
  return g0 === 0xfd7a && g1 === 0x115c && g2 === 0xa1e0;
}

export function normalizeTailscaleIp(value: unknown): string | null {
  if (!isString(value)) return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > CLIENT_COMPUTER_LIMITS.tailscaleIp) return null;
  const unwrapped = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
  const ipv4Parts = unwrapped.split(".");
  if (ipv4Parts.length === 4) {
    const octets: number[] = [];
    for (const part of ipv4Parts) {
      if (!/^(?:0|[1-9]\d{0,2})$/u.test(part)) return null;
      const numberValue = Number(part);
      if (numberValue < 0 || numberValue > 255) return null;
      octets.push(numberValue);
    }
    const [a, b, c, d] = octets;
    if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
    return a === 100 && b >= 64 && b <= 127 ? `${a}.${b}.${c}.${d}` : null;
  }
  return isTailscaleIpv6(trimmed) ? trimmed : null;
}

function decodeMachineHash(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return isString(value) && /^[0-9a-f]{64}$/u.test(value) ? value : invalid();
}

function decodeHostName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = text(value, CLIENT_COMPUTER_LIMITS.hostName, 1).trim();
  if (!trimmed.length || /[\0\p{Cc}\p{Cf}]/u.test(trimmed)) return invalid();
  return trimmed;
}

function decodeTailscaleIps(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > CLIENT_COMPUTER_LIMITS.tailscaleIps) return invalid();
  const normalized = new Set<string>();
  for (const item of value) {
    const ip = normalizeTailscaleIp(item);
    if (!ip) return invalid();
    normalized.add(ip);
  }
  return normalized.size > 0 ? [...normalized] : undefined;
}

export function decodeClientComputerPresence(value: unknown): ClientComputerPresence {
  if (!isDynamicRecord(value) || !isBoolean(value.sharing)) return invalid();
  if (!value.sharing) return { sharing: false };
  const machineHash = decodeMachineHash(value.machineHash);
  const hostName = decodeHostName(value.hostName);
  const tailscaleIps = decodeTailscaleIps(value.tailscaleIps);
  return {
    sharing: true,
    computer: decodeClientComputerInfo(value.computer),
    ...(machineHash ? { machineHash } : {}),
    ...(hostName ? { hostName } : {}),
    ...(tailscaleIps ? { tailscaleIps } : {}),
  };
}

export function decodeClientComputerResult(value: unknown): ClientComputerResult {
  if (!isDynamicRecord(value)) return invalid();
  const image = value.image === null ? null : text(value.image, CLIENT_COMPUTER_LIMITS.image, 1);
  if (image !== null && !/^[A-Za-z0-9+/]+={0,2}$/u.test(image)) return invalid();
  return { text: text(value.text, CLIENT_COMPUTER_LIMITS.resultText), image };
}

export function decodeClientComputerAnswer(value: unknown): ClientComputerAnswer {
  if (!isDynamicRecord(value)) return invalid();
  const id = text(value.id, CLIENT_COMPUTER_LIMITS.commandId, 1);
  if (value.ok === true) return { id, ok: true, result: decodeClientComputerResult(value.result) };
  if (value.ok !== false || !isOneOf(CLIENT_COMPUTER_FAILURE_CODES, value.code)) return invalid();
  return { id, ok: false, error: text(value.error, CLIENT_COMPUTER_LIMITS.error), code: value.code };
}

function toolName(value: unknown): string {
  return isString(value) && new RegExp(`^[a-z][a-z0-9_]{0,${CLIENT_COMPUTER_LIMITS.toolName - 1}}$`, "u").test(value)
    ? value
    : invalid();
}

function toolArguments(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) return invalid();
  return JSON.stringify(value).length <= CLIENT_COMPUTER_LIMITS.toolArguments ? value : invalid();
}

export function clientComputerAgentColor(value: unknown): string | null {
  return isString(value) && /^#[0-9a-f]{6}$/iu.test(value) ? value.toLowerCase() : null;
}

export function decodeClientComputerCommand(value: unknown): ClientComputerCommand {
  if (!isDynamicRecord(value)) return invalid();
  switch (value.kind) {
    case "run":
      return {
        kind: "run",
        command: visibleText(value.command, CLIENT_COMPUTER_LIMITS.command),
        cwd: value.cwd === null ? null : visibleText(value.cwd, CLIENT_COMPUTER_LIMITS.path),
        timeoutMs: whole(value.timeoutMs, CLIENT_COMPUTER_LIMITS.runMinMs, CLIENT_COMPUTER_LIMITS.runMaxMs),
      };
    case "read_file":
    case "list_directory":
      return { kind: value.kind, path: visibleText(value.path, CLIENT_COMPUTER_LIMITS.path) };
    case "write_file":
      if (!isBoolean(value.append)) return invalid();
      return {
        kind: "write_file",
        path: visibleText(value.path, CLIENT_COMPUTER_LIMITS.path),
        text: writtenText(value.text),
        append: value.append,
      };
    case "open":
      return { kind: "open", target: openTarget(value.target) };
    case "screenshot":
      return { kind: "screenshot" };
    case "rename":
      return { kind: "rename", name: clientComputerName(value.name) };
    case "computer_use":
      return { kind: "computer_use", tool: toolName(value.tool), arguments: toolArguments(value.arguments) };
    case "computer_tools":
      return { kind: "computer_tools", tool: value.tool === null ? null : toolName(value.tool) };
    default:
      return invalid();
  }
}

export function clientComputerEvent(value: unknown): ClientComputerEvent | null {
  if (!isDynamicRecord(value) || value.type !== CLIENT_COMPUTER_EVENT) return null;
  if (value.cancel === true)
    return { type: CLIENT_COMPUTER_EVENT, id: text(value.id, CLIENT_COMPUTER_LIMITS.commandId, 1), cancel: true };
  return {
    type: CLIENT_COMPUTER_EVENT,
    id: text(value.id, CLIENT_COMPUTER_LIMITS.commandId, 1),
    agentId: text(value.agentId, CLIENT_COMPUTER_LIMITS.agentId, 1),
    agentName: text(value.agentName, CLIENT_COMPUTER_LIMITS.agentName),
    agentColor: clientComputerAgentColor(value.agentColor),
    command: decodeClientComputerCommand(value.command),
    ...(value.unattended === true ? { unattended: true as const } : {}),
  };
}

export const CLIENT_COMPUTER_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [CLIENT_COMPUTER_ROUTES.presence, adminRoute(decodeClientComputerPresence, empty)],
  [CLIENT_COMPUTER_ROUTES.result, adminRoute(decodeClientComputerAnswer, empty)],
]);
