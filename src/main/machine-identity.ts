import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";

const MACHINE_HASH_DOMAIN = "openbot-machine-id-v1:";
const MACHINE_HASH_PATTERN = /^[0-9a-f]{64}$/u;
const MACHINE_ID_MIN_LENGTH = 8;
const MACHINE_ID_TIMEOUT_MS = 2_500;
const MACHINE_ID_MAX_BUFFER = 256 * 1024;
const LINUX_MACHINE_ID_PATHS = ["/etc/machine-id", "/var/lib/dbus/machine-id"] as const;

export function isMachineHash(value: unknown): value is string {
  return typeof value === "string" && MACHINE_HASH_PATTERN.test(value);
}

export function hashMachineId(raw: string): string | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized.length < MACHINE_ID_MIN_LENGTH) return null;
  if (!/[1-9a-f]/u.test(normalized)) return null;
  return createHash("sha256").update(MACHINE_HASH_DOMAIN).update(normalized).digest("hex");
}

export function machineHashesMatch(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!isMachineHash(left) || !isMachineHash(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function parseMacPlatformUuid(stdout: string): string | null {
  const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/u.exec(stdout);
  return match?.[1] ?? null;
}

function parseWindowsMachineGuid(stdout: string): string | null {
  const match = /MachineGuid\s+REG_SZ\s+(\S+)/iu.exec(stdout);
  return match?.[1] ?? null;
}

export interface OsMachineHashReaderOptions {
  platform?: NodeJS.Platform;
  readTextFile?: (path: string) => Promise<string>;
  exec?: (
    file: string,
    args: readonly string[],
    opts: { timeout: number; maxBuffer: number; windowsHide: boolean },
  ) => Promise<string>;
}

export function createOsMachineHashReader(options?: OsMachineHashReaderOptions): () => Promise<string | null> {
  const platform = options?.platform ?? process.platform;
  const readTextFile = options?.readTextFile ?? ((path: string) => readFile(path, "utf8"));
  const run =
    options?.exec ??
    ((file, args, opts) =>
      new Promise<string>((resolve, reject) => {
        execFile(file, [...args], { ...opts, shell: false, encoding: "utf8" }, (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        });
      }));
  let pending: Promise<string | null> | null = null;

  async function readRaw(): Promise<string | null> {
    if (platform === "linux") {
      for (const path of LINUX_MACHINE_ID_PATHS) {
        try {
          const text = await readTextFile(path);
          const hash = hashMachineId(text);
          if (hash) return hash;
        } catch {}
      }
      return null;
    }
    if (platform === "darwin") {
      try {
        const stdout = await run("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
          timeout: MACHINE_ID_TIMEOUT_MS,
          maxBuffer: MACHINE_ID_MAX_BUFFER,
          windowsHide: true,
        });
        const uuid = parseMacPlatformUuid(stdout);
        return uuid ? hashMachineId(uuid) : null;
      } catch {
        return null;
      }
    }
    if (platform === "win32") {
      try {
        const stdout = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], {
          timeout: MACHINE_ID_TIMEOUT_MS,
          maxBuffer: MACHINE_ID_MAX_BUFFER,
          windowsHide: true,
        });
        const guid = parseWindowsMachineGuid(stdout);
        return guid ? hashMachineId(guid) : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  return () => {
    if (!pending) pending = readRaw();
    return pending;
  };
}

export const readOsMachineHash = createOsMachineHashReader();
