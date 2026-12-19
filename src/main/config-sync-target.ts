import {
  CONFIG_SYNC_BRANCH_MAX,
  CONFIG_SYNC_FOLDER_MAX,
  CONFIG_SYNC_URL_MAX,
  type ConfigSyncSettings,
} from "@openbot/contracts/ipc";

export interface ConfigSyncTarget {
  owner: string;
  repository: string;
  fullName: string;
  folder: string;
  branch: string | null;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/u;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const BRANCH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/u;
const FOLDER_DEPTH = 6;

function parseRepository(value: string): { owner: string; repository: string } | null {
  if (!value || value.length > CONFIG_SYNC_URL_MAX) return null;
  let path: string;
  if (value.startsWith("git@github.com:")) path = value.slice("git@github.com:".length);
  else {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== "github.com" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    path = url.pathname.slice(1);
  }
  const parts = path.replace(/\/+$/u, "").split("/");
  const owner = parts[0] ?? "";
  const name = (parts[1] ?? "").replace(/\.git$/iu, "");
  if (parts.length !== 2 || !OWNER.test(owner) || !REPOSITORY.test(name) || name === "." || name === "..") return null;
  return { owner, repository: name };
}

function parseFolder(value: string): string | null {
  if (!value || value.length > CONFIG_SYNC_FOLDER_MAX) return null;
  const segments = value.replace(/^\/+|\/+$/gu, "").split("/");
  if (segments.length === 0 || segments.length > FOLDER_DEPTH) return null;
  if (!segments.every((segment) => SEGMENT.test(segment) && !segment.endsWith(".") && segment.toLowerCase() !== ".git"))
    return null;
  return segments.join("/");
}

function parseBranch(value: string): string | null | false {
  if (!value) return null;
  if (value.length > CONFIG_SYNC_BRANCH_MAX || value.endsWith(".lock") || value.includes("..")) return false;
  const segments = value.split("/");
  return segments.every((segment) => BRANCH_SEGMENT.test(segment) && !segment.endsWith(".")) ? value : false;
}

export function parseConfigSyncTarget(settings: ConfigSyncSettings): ConfigSyncTarget | null {
  const repository = parseRepository(settings.repositoryUrl.trim());
  const folder = parseFolder(settings.folder.trim());
  const branch = parseBranch(settings.branch.trim());
  if (!repository || !folder || branch === false) return null;
  return { ...repository, fullName: `${repository.owner}/${repository.repository}`, folder, branch };
}
