import { readFileSync } from "node:fs";
import { join, win32 } from "node:path";

// The fork client takes the upstream identity (name, profile, app id). Only the signing pin marks it.
const FORK_PACKAGE = "openbot";

export const FORK_PRODUCT = "OpenBot";
export const FORK_TAG = "kf-win-";
export const FORK_RELEASES_URL = "https://github.com/KovaForge/openbot/releases";
export const FORK_DOWNLOAD_URL = `${FORK_RELEASES_URL}/latest`;
export const UPSTREAM_RELEASES_URL = "https://github.com/openbot-hub/openbot/releases";
export const UPSTREAM_DOWNLOAD_URL = "https://openbot.run/download";

interface PackageMetadataRecord {
  readonly [key: string]: unknown;
}

interface ForkRuntimeEnvironment {
  readonly platform?: NodeJS.Platform;
  readonly electron?: string;
  readonly defaultApp?: boolean;
  readonly resourcesPath?: string;
  readonly execPath?: string;
}

function isRecord(value: unknown): value is PackageMetadataRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function forkPin(metadata: unknown): string | null {
  if (!isRecord(metadata)) throw new Error("Invalid application metadata.");
  if (!("kovaForgeSignerSha256" in metadata)) return null;
  const pin = metadata.kovaForgeSignerSha256;
  if (
    metadata.name !== FORK_PACKAGE ||
    metadata.productName !== FORK_PRODUCT ||
    typeof pin !== "string" ||
    !/^[A-F0-9]{64}$/u.test(pin)
  )
    throw new Error("Invalid KovaForge package identity.");
  return pin;
}

export function readWindowsForkPin(environment: ForkRuntimeEnvironment = {}): string | null {
  const platform = environment.platform ?? process.platform;
  const electron = "electron" in environment ? environment.electron : process.versions.electron;
  const defaultApp = "defaultApp" in environment ? environment.defaultApp : process.defaultApp;
  if (platform !== "win32" || !electron || defaultApp) return null;
  const resourcesPath = environment.resourcesPath ?? process.resourcesPath;
  if (!resourcesPath) throw new Error("Missing Electron resources path.");
  return forkPin(JSON.parse(readFileSync(join(resourcesPath, "app.asar", "package.json"), "utf8")));
}

let cachedWindowsForkPin: string | null | undefined;

export function getWindowsForkPin(): string | null {
  if (cachedWindowsForkPin === undefined) cachedWindowsForkPin = readWindowsForkPin();
  return cachedWindowsForkPin;
}

export function startupDownloadUrl(environment: ForkRuntimeEnvironment = {}): string {
  try {
    return readWindowsForkPin(environment) ? FORK_DOWNLOAD_URL : UPSTREAM_DOWNLOAD_URL;
  } catch {
    const platform = environment.platform ?? process.platform;
    const execPath = environment.execPath ?? process.execPath;
    return platform === "win32" && win32.basename(execPath).toLowerCase() === `${FORK_PRODUCT.toLowerCase()}.exe`
      ? FORK_DOWNLOAD_URL
      : UPSTREAM_DOWNLOAD_URL;
  }
}
