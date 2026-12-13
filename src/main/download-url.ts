import {
  FORK_DOWNLOAD_URL,
  FORK_RELEASES_URL,
  FORK_TAG,
  getWindowsForkPin,
  UPSTREAM_DOWNLOAD_URL,
  UPSTREAM_RELEASES_URL,
} from "./windows-fork-identity";

const windowsFork = getWindowsForkPin() !== null;

export const RELEASES_URL = windowsFork ? FORK_RELEASES_URL : UPSTREAM_RELEASES_URL;
export const DOWNLOAD_URL = windowsFork ? FORK_DOWNLOAD_URL : UPSTREAM_DOWNLOAD_URL;
export const RELEASE_TAG_PREFIX = windowsFork ? FORK_TAG : "v";
