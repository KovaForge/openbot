declare const __OPENBOT_FORK_VERSION_SUFFIX__: string | undefined;

export function forkVersionSuffix(): string {
  return typeof __OPENBOT_FORK_VERSION_SUFFIX__ === "string" ? __OPENBOT_FORK_VERSION_SUFFIX__ : "";
}
