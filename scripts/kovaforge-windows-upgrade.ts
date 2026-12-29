import { execFileSync, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createOpenBotLogger } from "@openbot/logging";
import {
  DEFAULT_WINDOWS_EXIT_GRACE_MS,
  DEFAULT_WINDOWS_FORCE_TIMEOUT_MS,
  DEFAULT_WINDOWS_POLL_INTERVAL_MS,
  parseWindowsPidList,
  stopPreviousWindowsProcess,
} from "./kovaforge-windows-verification";

const logger = createOpenBotLogger("kovaforge-windows-upgrade");
const EXE_ENV = "OPENBOT_WINDOWS_EXE_PATH";
const PIDS_ENV = "OPENBOT_WINDOWS_PIDS";
const LAUNCH_VERIFY_TIMEOUT_MS = 10_000;

interface UpgradeOptions {
  installerPath: string | null;
  executablePath: string;
  graceTimeoutMs: number;
  freshInstall: boolean;
  launchAfter: boolean;
}

function parseArgs(argv: readonly string[]): UpgradeOptions {
  let installerPath: string | null = null;
  let executablePath: string | null = null;
  let graceTimeoutMs = DEFAULT_WINDOWS_EXIT_GRACE_MS;
  let freshInstall = false;
  let launchAfter = true;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--installer") {
      const value = argv[index + 1];
      if (!value) throw new Error("Missing path after --installer.");
      installerPath = resolve(value);
      index += 1;
    } else if (arg === "--exe") {
      const value = argv[index + 1];
      if (!value) throw new Error("Missing path after --exe.");
      executablePath = resolve(value);
      index += 1;
    } else if (arg === "--grace-ms") {
      const value = argv[index + 1];
      if (!value) throw new Error("Missing millisecond value after --grace-ms.");
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > 60_000) {
        throw new Error(`--grace-ms must be an integer between 1000 and 60000 (got ${value}).`);
      }
      graceTimeoutMs = parsed;
      index += 1;
    } else if (arg === "--fresh") {
      freshInstall = true;
    } else if (arg === "--no-launch") {
      launchAfter = false;
    } else {
      throw new Error(`Unknown argument: ${String(arg)}`);
    }
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (!executablePath) {
    if (!localAppData) throw new Error("LOCALAPPDATA is not set; pass --exe explicitly.");
    executablePath = resolve(join(localAppData, "Programs", "OpenBot", "OpenBot.exe"));
  }

  return { installerPath, executablePath, graceTimeoutMs, freshInstall, launchAfter };
}

function runWindowsPowerShell(command: string, extraEnv: Record<string, string>): string {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  delete env.PSModulePath;
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8",
    env,
  }).trim();
}

function listOpenBotPids(executablePath: string): number[] {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$target = [System.IO.Path]::GetFullPath($env:${EXE_ENV})`,
    "$ids = @(Get-Process -Name 'OpenBot' -ErrorAction SilentlyContinue | Where-Object { $p = $null; try { $p = $_.Path } catch {}; ($null -eq $p) -or ([string]::Equals([System.IO.Path]::GetFullPath($p), $target, [System.StringComparison]::OrdinalIgnoreCase)) } | Select-Object -ExpandProperty Id)",
    "ConvertTo-Json -InputObject $ids -Compress",
  ].join("; ");
  return parseWindowsPidList(runWindowsPowerShell(command, { [EXE_ENV]: executablePath }));
}

function requestClosePids(pids: readonly number[]): void {
  if (pids.length === 0) return;
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$ids = @($env:${PIDS_ENV} -split ',' | Where-Object { $_ -match '^\\d+$' } | ForEach-Object { [int]$_ })`,
    "foreach ($id in $ids) { $proc = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($proc -and $proc.MainWindowHandle -ne 0) { [void]$proc.CloseMainWindow() } }",
  ].join("; ");
  runWindowsPowerShell(command, { [PIDS_ENV]: pids.join(",") });
}

function forceStopPids(pids: readonly number[]): void {
  for (const pid of pids) {
    try {
      execFileSync("taskkill.exe", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
    } catch {}
  }
}

function runInstaller(installerPath: string, freshInstall: boolean): Promise<number> {
  const args = freshInstall ? ["/S"] : ["--updated", "/S"];
  return new Promise((resolveExit, reject) => {
    const child = spawn(installerPath, args, { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => resolveExit(code ?? -1));
  });
}

async function waitForStartedPid(executablePath: string): Promise<number[]> {
  const deadline = Date.now() + LAUNCH_VERIFY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const pids = listOpenBotPids(executablePath);
    if (pids.length > 0) return pids;
    await sleep(DEFAULT_WINDOWS_POLL_INTERVAL_MS);
  }
  throw new Error(`Upgraded OpenBot.exe did not appear within ${LAUNCH_VERIFY_TIMEOUT_MS}ms: ${executablePath}`);
}

async function main(): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error("The KovaForge Windows upgrade helper must run on Windows.");
  }
  const options = parseArgs(process.argv.slice(2));
  const stopResult = await stopPreviousWindowsProcess({
    listPids: async () => listOpenBotPids(options.executablePath),
    requestClose: async (pids) => requestClosePids(pids),
    forceStop: async (pids) => forceStopPids(pids),
    sleep: async (ms) => {
      await sleep(ms);
    },
    now: () => Date.now(),
    graceTimeoutMs: options.graceTimeoutMs,
    forceTimeoutMs: DEFAULT_WINDOWS_FORCE_TIMEOUT_MS,
    pollIntervalMs: DEFAULT_WINDOWS_POLL_INTERVAL_MS,
  });
  logger.info(
    `Previous OpenBot.exe exited cleanly (initial: ${stopResult.initialPids.length}, forced: ${stopResult.forcedPids.length}).`,
  );

  if (options.installerPath) {
    await access(options.installerPath);
    const exitCode = await runInstaller(options.installerPath, options.freshInstall);
    if (exitCode !== 0) {
      throw new Error(`Installer exited with code ${String(exitCode)}: ${options.installerPath}`);
    }
    await stopPreviousWindowsProcess({
      listPids: async () => listOpenBotPids(options.executablePath),
      requestClose: async (pids) => requestClosePids(pids),
      forceStop: async (pids) => forceStopPids(pids),
      sleep: async (ms) => {
        await sleep(ms);
      },
      now: () => Date.now(),
      graceTimeoutMs: options.graceTimeoutMs,
      forceTimeoutMs: DEFAULT_WINDOWS_FORCE_TIMEOUT_MS,
      pollIntervalMs: DEFAULT_WINDOWS_POLL_INTERVAL_MS,
    });
  }

  if (!options.launchAfter) return;
  await access(options.executablePath);
  const launched = spawn(options.executablePath, [], { detached: true, stdio: "ignore" });
  launched.unref();
  const startedPids = await waitForStartedPid(options.executablePath);
  logger.info(`Started upgraded OpenBot.exe (PIDs: ${startedPids.join(", ")}).`);
}

if (import.meta.main) {
  await main();
}
