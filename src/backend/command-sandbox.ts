import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { confineSpawnTarget } from "./process-confinement";

export interface CommandSandbox {
  readonly writable: readonly string[];
  readonly hidden: readonly string[];
}

export interface SandboxedCommand {
  readonly command: string;
  readonly args: readonly string[];
}

const BUBBLEWRAP_FOLDERS = ["/usr/bin", "/usr/sbin", "/bin", "/sbin", "/usr/local/bin"];

function bubblewrapPath(env: NodeJS.ProcessEnv): string | null {
  const folders = [...BUBBLEWRAP_FOLDERS, ...(env.PATH ?? "").split(delimiter).filter(Boolean)];
  return folders.map((folder) => join(folder, "bwrap")).find((path) => existsSync(path)) ?? null;
}

function byDepth(paths: readonly string[]): string[] {
  return [...new Set(paths)].sort((left, right) => left.length - right.length);
}

function hiddenMount(path: string): string[] {
  try {
    return statSync(path).isDirectory() ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path];
  } catch {
    return [];
  }
}

function bubblewrapCommand(
  bubblewrap: string,
  command: string,
  args: readonly string[],
  sandbox: CommandSandbox,
): SandboxedCommand {
  return {
    command: bubblewrap,
    args: [
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--unshare-net",
      "--unshare-pid",
      "--die-with-parent",
      "--new-session",
      ...byDepth(sandbox.writable).flatMap((path) => ["--bind", path, path]),
      ...byDepth(sandbox.hidden).flatMap(hiddenMount),
      "--",
      command,
      ...args,
    ],
  };
}

export function canSandboxCommands(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform === "linux") return bubblewrapPath(env) !== null;
  if (platform === "darwin") return existsSync("/usr/bin/sandbox-exec");
  return false;
}

export function sandboxedCommand(
  command: string,
  args: readonly string[],
  sandbox: CommandSandbox,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): SandboxedCommand | null {
  if (platform === "linux") {
    const bubblewrap = bubblewrapPath(env);
    return bubblewrap === null ? null : bubblewrapCommand(bubblewrap, command, args, sandbox);
  }
  if (platform === "darwin") {
    try {
      const target = confineSpawnTarget(
        { command, args: [...args], windowsVerbatimArguments: false },
        { writableRoots: sandbox.writable, excludedFolders: sandbox.hidden },
        { writable: [], protected: [] },
        platform,
      );
      return { command: target.command, args: target.args };
    } catch {
      return null;
    }
  }
  return null;
}
