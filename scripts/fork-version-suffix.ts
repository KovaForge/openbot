import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isValidVersionSuffix } from "../packages/contracts/src/release-version";
import { isDynamicRecord, isString } from "../packages/contracts/src/runtime-values";

export interface ForkVersionSuffixOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  version?: string;
}

const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;

export function resolveForkVersionSuffix(options: ForkVersionSuffixOptions = {}): string {
  const env = options.env ?? process.env;
  const override = env.OPENBOT_FORK_VERSION_SUFFIX?.trim();
  if (override !== undefined) {
    if (override === "") return "";
    if (!isValidVersionSuffix(override)) {
      throw new Error(`Invalid OPENBOT_FORK_VERSION_SUFFIX: ${override}`);
    }
    return override;
  }

  const cwd = options.cwd ?? process.cwd();
  const version = options.version ?? readPackageVersion(cwd);
  if (!version || !RELEASE_VERSION_PATTERN.test(version)) return "";

  try {
    const raw = execFileSync("git", ["rev-list", "--first-parent", "--ancestry-path", "--count", `v${version}..HEAD`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const count = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(count) || count <= 0) return "";
    return `+kovaforge.${count}`;
  } catch {
    return "";
  }
}

function readPackageVersion(cwd: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf8"));
    return isDynamicRecord(parsed) && isString(parsed.version) ? parsed.version : null;
  } catch {
    return null;
  }
}
