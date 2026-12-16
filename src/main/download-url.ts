import { FORK_DOWNLOAD_URL, FORK_RELEASES_URL, FORK_TAG, getWindowsForkPin } from "./windows-fork-identity";

const windowsFork = getWindowsForkPin() !== null;

export const RELEASES_URL = windowsFork ? FORK_RELEASES_URL : "https://github.com/openbot-hub/openbot/releases";
export const DOWNLOAD_URL = windowsFork ? FORK_DOWNLOAD_URL : "https://openbot.run/download";
export const RELEASE_TAG_PREFIX = windowsFork ? FORK_TAG : "v";
