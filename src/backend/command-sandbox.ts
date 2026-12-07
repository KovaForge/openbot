import { existsSync, lstatSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import { isPathInside } from "./path-containment";
import { confineSpawnTarget } from "./process-confinement";

export interface CommandSandbox {
  readonly writable: readonly string[];
  readonly readable?: readonly string[];
  readonly hidden: readonly string[];
}

export interface SandboxedCommand {
  readonly command: string;
  readonly args: readonly string[];
}

const BUBBLEWRAP_FOLDERS = ["/usr/bin", "/usr/sbin", "/bin", "/sbin", "/usr/local/bin"];
const SOCKET_FOLDERS = ["/tmp", "/run"];

function bubblewrapPath(env: NodeJS.ProcessEnv): string | null {
  const folders = [...BUBBLEWRAP_FOLDERS, ...(env.PATH ?? "").split(delimiter).filter(Boolean)];
  return folders.map((folder) => join(folder, "bwrap")).find((path) => existsSync(path)) ?? null;
}

function realPathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function pinned(path: string): boolean {
  try {
    return !lstatSync(path).isSymbolicLink() && realpathSync(path) === path;
  } catch {
    return false;
  }
}

function hiddenMount(path: string): string[] {
  try {
    return lstatSync(path).isDirectory() ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path];
  } catch {
    return [];
  }
}

interface ResolvedSandbox {
  writable: string[];
  readable: string[];
  hidden: string[];
}

function resolveSandbox(sandbox: CommandSandbox): ResolvedSandbox | null {
  if (!sandbox.writable.every(pinned)) return null;
  const writable = [...new Set(sandbox.writable)];
  const readable = [...new Set((sandbox.readable ?? []).flatMap((path) => realPathOrNull(path) ?? []))].filter(
    (path) => !writable.some((root) => isPathInside(root, path)),
  );
  const hidden = [...new Set(sandbox.hidden.flatMap((path) => realPathOrNull(path) ?? []))];
  return { writable, readable, hidden };
}

function bubblewrapCommand(
  bubblewrap: string,
  command: string,
  args: readonly string[],
  sandbox: ResolvedSandbox,
): SandboxedCommand {
  const visible = [
    ...sandbox.readable.map((path) => ({ path, mount: "--ro-bind" })),
    ...sandbox.writable.map((path) => ({ path, mount: "--bind" })),
  ].sort((left, right) => left.path.length - right.path.length);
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
      ...SOCKET_FOLDERS.flatMap((folder) => ["--tmpfs", folder]),
      "--unshare-net",
      "--unshare-pid",
      "--unshare-ipc",
      "--unshare-user",
      "--disable-userns",
      "--die-with-parent",
      "--new-session",
      ...visible.flatMap(({ path, mount }) => [mount, path, path]),
      ...[...sandbox.hidden].sort((left, right) => left.length - right.length).flatMap(hiddenMount),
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
  const resolved = resolveSandbox(sandbox);
  if (resolved === null) return null;
  if (platform === "linux") {
    const bubblewrap = bubblewrapPath(env);
    return bubblewrap === null ? null : bubblewrapCommand(bubblewrap, command, args, resolved);
  }
  if (platform === "darwin") {
    try {
      const target = confineSpawnTarget(
        { command, args: [...args], windowsVerbatimArguments: false },
        { writableRoots: resolved.writable, excludedFolders: resolved.hidden },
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
