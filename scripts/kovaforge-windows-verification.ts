import { isDynamicRecord } from "@openbot/contracts/runtime-values";

export const DEFAULT_WINDOWS_EXIT_GRACE_MS = 8_000;
export const DEFAULT_WINDOWS_FORCE_TIMEOUT_MS = 5_000;
export const DEFAULT_WINDOWS_POLL_INTERVAL_MS = 250;

export interface CurrentUserCertificateContext {
  trustedInCurrentUserRoot: boolean;
  hasPrivateKeyInCurrentUserMy: boolean;
}

export interface StopWindowsProcessDependencies {
  listPids: () => Promise<readonly number[]>;
  requestClose: (pids: readonly number[]) => Promise<void>;
  forceStop: (pids: readonly number[]) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  graceTimeoutMs?: number;
  forceTimeoutMs?: number;
  pollIntervalMs?: number;
}

export interface StopWindowsProcessResult {
  initialPids: number[];
  forcedPids: number[];
  remainingPids: number[];
}

export function parseThumbprint(thumbprint: string): string {
  const normalized = thumbprint.replaceAll(":", "").trim().toUpperCase();
  if (!/^[0-9A-F]{40}$/u.test(normalized)) {
    throw new Error(`Invalid Windows certificate SHA-1 thumbprint: ${thumbprint}`);
  }
  return normalized;
}

export function buildCurrentUserTrustCheckCommand(thumbprint: string): string {
  const normalized = parseThumbprint(thumbprint);
  return (
    "$ErrorActionPreference = 'Stop'; " +
    `$root = Get-Item -LiteralPath 'Cert:\\CurrentUser\\Root\\${normalized}' -ErrorAction SilentlyContinue; ` +
    `$my = Get-Item -LiteralPath 'Cert:\\CurrentUser\\My\\${normalized}' -ErrorAction SilentlyContinue; ` +
    "@{ trustedInCurrentUserRoot = [bool]$root; hasPrivateKeyInCurrentUserMy = [bool]($my -and $my.HasPrivateKey) } | ConvertTo-Json -Compress"
  );
}

export function parseCurrentUserCertificateContext(stdout: string): CurrentUserCertificateContext {
  let parsed: ReturnType<typeof JSON.parse>;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`Invalid Windows certificate trust output: ${stdout.slice(0, 200)}`);
  }
  if (
    !isDynamicRecord(parsed) ||
    typeof parsed.trustedInCurrentUserRoot !== "boolean" ||
    typeof parsed.hasPrivateKeyInCurrentUserMy !== "boolean"
  ) {
    throw new Error(`Unexpected Windows certificate trust output: ${stdout.slice(0, 200)}`);
  }
  return {
    trustedInCurrentUserRoot: parsed.trustedInCurrentUserRoot,
    hasPrivateKeyInCurrentUserMy: parsed.hasPrivateKeyInCurrentUserMy,
  };
}

export function assertDesktopTrustContext(context: CurrentUserCertificateContext, thumbprint: string): void {
  const normalized = parseThumbprint(thumbprint);
  if (context.hasPrivateKeyInCurrentUserMy) {
    throw new Error(
      `Do not run verify:package:win --kovaforge under the signing account (${normalized} has a private key in Cert:\\CurrentUser\\My). Run it under a desktop or standard user context that trusts only the public .cer in Cert:\\CurrentUser\\Root.`,
    );
  }
  if (!context.trustedInCurrentUserRoot) {
    throw new Error(
      `The KovaForge public certificate (${normalized}) is not trusted in Cert:\\CurrentUser\\Root for this account. Run verify:package:win --kovaforge under a desktop or standard user context that trusts the public .cer (not KovaForgeSign).`,
    );
  }
}

export function parseWindowsPidList(stdout: string): number[] {
  const trimmed = stdout.trim();
  if (trimmed.length === 0 || trimmed === "null") return [];
  let parsed: ReturnType<typeof JSON.parse>;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`Invalid Windows PID list output: ${trimmed.slice(0, 200)}`);
  }
  const values = Array.isArray(parsed) ? parsed : [parsed];
  const pids: number[] = [];
  for (const value of values) {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      throw new Error(`Unexpected Windows PID value: ${String(value)}`);
    }
    if (!pids.includes(value)) pids.push(value);
  }
  return pids;
}

function uniquePositivePids(pids: readonly number[]): number[] {
  const unique: number[] = [];
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new Error(`Invalid Windows process ID: ${String(pid)}`);
    }
    if (!unique.includes(pid)) unique.push(pid);
  }
  return unique;
}

function assertTimeout(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ${label}: ${String(value)}`);
  }
}

async function waitForProcessesToExit(
  listPids: () => Promise<readonly number[]>,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<number[]> {
  const deadline = now() + timeoutMs;
  let running = uniquePositivePids(await listPids());
  while (running.length > 0 && now() < deadline) {
    const remainingMs = deadline - now();
    await sleep(Math.min(pollIntervalMs, Math.max(1, remainingMs)));
    running = uniquePositivePids(await listPids());
  }
  return running;
}

export async function stopPreviousWindowsProcess(
  dependencies: StopWindowsProcessDependencies,
): Promise<StopWindowsProcessResult> {
  const graceTimeoutMs = dependencies.graceTimeoutMs ?? DEFAULT_WINDOWS_EXIT_GRACE_MS;
  const forceTimeoutMs = dependencies.forceTimeoutMs ?? DEFAULT_WINDOWS_FORCE_TIMEOUT_MS;
  const pollIntervalMs = dependencies.pollIntervalMs ?? DEFAULT_WINDOWS_POLL_INTERVAL_MS;
  assertTimeout(graceTimeoutMs, "graceTimeoutMs");
  assertTimeout(forceTimeoutMs, "forceTimeoutMs");
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new Error(`Invalid pollIntervalMs: ${String(pollIntervalMs)}`);
  }
  const initialPids = uniquePositivePids(await dependencies.listPids());
  if (initialPids.length === 0) {
    return { initialPids: [], forcedPids: [], remainingPids: [] };
  }
  await dependencies.requestClose(initialPids);
  const afterGrace = await waitForProcessesToExit(
    dependencies.listPids,
    dependencies.sleep,
    dependencies.now,
    graceTimeoutMs,
    pollIntervalMs,
  );
  if (afterGrace.length === 0) {
    return { initialPids, forcedPids: [], remainingPids: [] };
  }
  await dependencies.forceStop(afterGrace);
  const remainingPids = await waitForProcessesToExit(
    dependencies.listPids,
    dependencies.sleep,
    dependencies.now,
    forceTimeoutMs,
    pollIntervalMs,
  );
  if (remainingPids.length > 0) {
    throw new Error(
      `Previous OpenBot.exe did not exit after force-stop (PIDs: ${remainingPids.join(", ")}); refusing to launch the upgraded binary.`,
    );
  }
  return { initialPids, forcedPids: afterGrace, remainingPids: [] };
}
