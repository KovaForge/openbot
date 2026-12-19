import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_INSTRUCTION_FILE_NAMES } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { redactSecrets } from "@openbot/logging";
import { isMissingFileError } from "../backend/file-errors";
import { isPathInside } from "../backend/path-containment";
import { localDaemonClientUserDataPath } from "./local-daemon-client";
import { THEME_PALETTE_DIRECTORY } from "./theme-palette-files";

export type PreferenceLocation = "server" | "workspace";

export interface PreferenceDocument {
  name: string;
  file: string;
  location: PreferenceLocation;
  scope: "server" | "desktop";
}

const document = (
  name: string,
  file: string,
  scope: PreferenceDocument["scope"],
  location: PreferenceLocation = "server",
): PreferenceDocument => ({ name, file, location, scope });

export const PREFERENCE_DOCUMENTS: readonly PreferenceDocument[] = [
  document("setup", "openbot-setup-v2.json", "server"),
  document("host-agent-limit", "openbot-host-agent-limit-v1.json", "server"),
  document("host-turn-limits", "openbot-host-turn-limits-v1.json", "server"),
  document("approval-automation", "openbot-approval-automation-v3.json", "server"),
  document("notification-rules", "openbot-notification-rules-v1.json", "server"),
  document("agent-notification-levels", "openbot-agent-notification-levels-v1.json", "server"),
  document("sidebar-pins", "openbot-sidebar-pins-v1.json", "server"),
  document("agent-access", "openbot-agent-access-v1.json", "server", "workspace"),
  document("mcp-access", "openbot-mcp-access-v1.json", "server"),
  document("webhook-domain", "openbot-webhook-domain-v1.json", "server"),
  document("remote-control-policy", "openbot-remote-control-policy-v1.json", "server"),
  document("remote-network-route", "openbot-remote-network-route-v1.json", "server"),
  document("remote-session-reuse", "openbot-remote-session-reuse-preference-v1.json", "server"),
  document("remote-chat-content", "openbot-remote-chat-content-v1.json", "server"),
  document("provider-use", "openbot-provider-use-v1.json", "server"),
  document("provider-detection", "openbot-provider-detection-v1.json", "server"),
  document("provider-environment", "openbot-provider-environment-v1.json", "server"),
  document("provider-accounts", "openbot-provider-accounts-v1.json", "server"),
  document("model-visibility", "openbot-model-visibility-v1.json", "server"),
  document("agent-defaults", "openbot-agent-defaults-v1.json", "server"),
  document("language", "openbot-language-preference-v1.json", "desktop"),
  document("logo-color", "openbot-logo-color-preference-v1.json", "desktop"),
  document("appearance", "openbot-appearance-preference-v1.json", "desktop"),
  document("interface-size", "openbot-interface-size-preference-v1.json", "desktop"),
  document("notification", "openbot-notification-preference-v1.json", "desktop"),
  document("app-behavior", "openbot-app-behavior-preference-v1.json", "desktop"),
  document("external-link", "openbot-external-link-preference-v1.json", "desktop"),
  document("dynamic-island", "openbot-dynamic-island-preference-v1.json", "desktop"),
  document("voice-audio", "openbot-voice-audio-v1.json", "desktop"),
  document("voice", "voice-preference.json", "desktop"),
  document("speech", "speech-preference.json", "desktop"),
  document("update", "openbot-update-preference-v1.json", "desktop"),
  document("analytics", "openbot-analytics-preference-v1.json", "desktop"),
];

const OWNER_KEY = "owner";
const MAX_DEPTH = 10;
const MAX_ENTRIES = 2000;
const MAX_DOCUMENT_BYTES = 256 * 1024;
const MAX_THEMES = 32;
const MAX_THEME_BYTES = 64 * 1024;
const SENSITIVE_KEY =
  /(secret|token|password|passphrase|passwd|api[-_]?key|private[-_]?key|credential|authorization|bearer|cookie|session[-_]?id|signing)/iu;
const VOLATILE_KEY = /(^revision$|At$)/u;
const MEMBER_MAPS = new Set(["members"]);
const MEMBER_LISTS = new Set(["memberIds"]);

export type ConfigJson = null | boolean | number | string | ConfigJson[] | { [key: string]: ConfigJson };
type Json = ConfigJson;

function scrub(value: unknown, depth: number, budget: { left: number }): Json {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string")
    return value;
  if (depth >= MAX_DEPTH || budget.left <= 0) return null;
  budget.left -= 1;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1, budget));
  if (!isDynamicRecord(value)) return null;
  const entries: [string, Json][] = [];
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key) || VOLATILE_KEY.test(key) || MEMBER_LISTS.has(key)) continue;
    if (MEMBER_MAPS.has(key) && isDynamicRecord(item)) {
      entries.push([
        key,
        Object.hasOwn(item, OWNER_KEY) ? { [OWNER_KEY]: scrub(item[OWNER_KEY], depth + 2, budget) } : {},
      ]);
      continue;
    }
    entries.push([key, scrub(item, depth + 1, budget)]);
  }
  return Object.fromEntries(entries);
}

function environment(value: unknown): Json {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.providers)) return {};
  const providers: Record<string, Json> = {};
  for (const [provider, variables] of Object.entries(value.providers)) {
    if (!Array.isArray(variables)) continue;
    providers[provider] = variables.flatMap((variable): Json[] => {
      if (!isDynamicRecord(variable) || typeof variable.name !== "string") return [];
      const plain =
        variable.sensitive === false &&
        typeof variable.value === "string" &&
        !SENSITIVE_KEY.test(variable.name) &&
        redactSecrets(variable.value) === variable.value;
      return [
        {
          name: variable.name,
          sensitive: variable.sensitive !== false,
          ...(plain && typeof variable.value === "string" ? { value: variable.value } : {}),
        },
      ];
    });
  }
  return { providers };
}

export function scrubValue(value: unknown): Json {
  return scrub(value, 0, { left: MAX_ENTRIES });
}

export function shapePreferenceDocument(name: string, value: unknown): Json {
  if (name === "provider-environment") return environment(value);
  return scrubValue(value);
}

async function readJson(path: string, limit: number): Promise<Json> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(path);
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  if (!info.isFile()) throw new Error(`Preference path is not a regular file: ${path}`);
  if (info.size > limit) throw new Error(`Preference file exceeds size limit: ${path}`);
  const parsed = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/u, ""));
  if (!isDynamicRecord(parsed)) throw new Error(`Preference file does not contain a JSON object: ${path}`);
  return scrubValue(parsed);
}

export interface PreferenceDirectories {
  server: string;
  workspace: string;
  desktop: string | null;
}

export function resolveConfigSyncDesktopDirectory(
  userDataPath: string,
  mode: { serverMode: boolean; hostedServer: boolean; localServerChild: boolean },
): string | null {
  if (mode.hostedServer || mode.localServerChild) return null;
  if (mode.serverMode) return localDaemonClientUserDataPath(userDataPath);
  return userDataPath;
}

export function readPreferenceDocument(
  directories: PreferenceDirectories,
  document: PreferenceDocument,
): Promise<Json> {
  const base = document.scope === "desktop" ? directories.desktop : directories[document.location];
  if (base === null) return Promise.resolve(null);
  return readJson(join(base, document.file), MAX_DOCUMENT_BYTES);
}

export async function readThemeDocuments(directory: string): Promise<{ id: string; value: Json }[]> {
  const folder = join(directory, THEME_PALETTE_DIRECTORY);
  let names: string[];
  try {
    names = (await readdir(folder)).filter((name) => /^[A-Za-z0-9_-]{1,64}\.json$/u.test(name)).sort();
  } catch (error) {
    if (isMissingFileError(error)) return [];
    throw error;
  }
  if (names.length > MAX_THEMES) throw new Error(`Theme palette count exceeds limit (${MAX_THEMES}).`);
  const themes: { id: string; value: Json }[] = [];
  for (const name of names) {
    const value = await readJson(join(folder, name), MAX_THEME_BYTES);
    if (value !== null) themes.push({ id: name.slice(0, -".json".length), value });
  }
  return themes;
}

export async function readConfigSyncInstructions(
  workspace: string,
  allowedRoots: readonly string[],
  limit: number,
): Promise<string | null> {
  let root: string;
  try {
    root = await realpath(workspace);
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  const resolvedRoots: string[] = [root];
  for (const candidate of allowedRoots) {
    try {
      const resolved = await realpath(candidate);
      if (!resolvedRoots.includes(resolved)) resolvedRoots.push(resolved);
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
  }
  for (const fileName of AGENT_INSTRUCTION_FILE_NAMES) {
    const candidate = join(root, fileName);
    let entry: Awaited<ReturnType<typeof lstat>>;
    try {
      entry = await lstat(candidate);
    } catch (error) {
      if (isMissingFileError(error)) continue;
      throw error;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const targetPath = entry.isSymbolicLink() ? await realpath(candidate) : candidate;
    if (!resolvedRoots.some((allowed) => isPathInside(allowed, targetPath)))
      throw new Error(`Unexpected instruction symlink outside allowed folders: ${candidate}`);
    const target = await stat(targetPath);
    if (!target.isFile()) throw new Error(`Instruction target is not a regular file: ${candidate}`);
    if (target.size > limit) throw new Error(`Instruction file exceeds size limit: ${candidate}`);
    const handle = await open(targetPath, "r");
    try {
      const info = await handle.stat();
      if (info.size > limit) throw new Error(`Instruction file exceeds size limit: ${candidate}`);
      const buffer = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(buffer, 0, info.size, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  }
  return null;
}
