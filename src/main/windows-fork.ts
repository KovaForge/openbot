import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { parse } from "yaml";
import { FORK_PRODUCT, FORK_TAG, forkPin, getWindowsForkPin } from "./windows-fork-identity";

export { FORK_PRODUCT, FORK_TAG, forkPin };
export const FORK_CACHE = "openbot-kovaforge-updater";
export const FORK_PUBLISHER = "KovaForge";
export const FORK_FEED = { provider: "github", owner: "KovaForge", repo: "openbot" } as const;

export const windowsForkPin = getWindowsForkPin();

export function checkForkFeed(contents: string): void {
  const feed = parse(contents);
  if (
    !isDynamicRecord(feed) ||
    feed.provider !== FORK_FEED.provider ||
    feed.owner !== FORK_FEED.owner ||
    feed.repo !== FORK_FEED.repo ||
    feed.updaterCacheDirName !== FORK_CACHE ||
    !Array.isArray(feed.publisherName) ||
    feed.publisherName.length !== 1 ||
    feed.publisherName[0] !== FORK_PUBLISHER ||
    Object.keys(feed).some(
      (key) => !["provider", "owner", "repo", "updaterCacheDirName", "publisherName"].includes(key),
    )
  ) {
    throw new Error("Unexpected KovaForge update source, cache or publisher.");
  }
}

export function forkInstaller(version: string): string {
  return `OpenBot-KovaForge-${version}-x64.exe`;
}

export function checkForkRelease(info: unknown): void {
  if (
    !isDynamicRecord(info) ||
    typeof info.version !== "string" ||
    !/^\d+\.\d+\.\d+$/u.test(info.version) ||
    info.tag !== FORK_TAG + info.version ||
    !Array.isArray(info.files) ||
    info.files.length !== 1 ||
    !isDynamicRecord(info.files[0]) ||
    info.files[0].url !== forkInstaller(info.version) ||
    typeof info.files[0].sha512 !== "string" ||
    !/^[A-Za-z0-9+/]{86}==$/u.test(info.files[0].sha512) ||
    info.packages != null ||
    info.files[0].isAdminRightsRequired
  )
    throw new Error("Unexpected KovaForge Windows release.");
}
