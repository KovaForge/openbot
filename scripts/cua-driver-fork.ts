import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { type CuaDriverLock, type CuaDriverTarget, loadCuaDriverLock } from "./cua-driver-lock";

export const CUA_DRIVER_FORK_FILE = "native-runtime.fork.json";

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u, "Must use a complete SHA-256 value.");
const forkSchema = z.object({
  cuaDriver: z.object({
    repository: z.literal("https://github.com/KovaForge/computer-use"),
    tag: z.string().regex(/^kf-cua-driver-\d+\.\d+\.\d+-\d+$/u),
    version: z.string().regex(/^\d+\.\d+\.\d+$/u),
    artifacts: z.strictObject({
      "linux-x64": z.object({
        assetSha256: sha256Schema,
        downloadBytes: z.number().int().positive(),
        executableSha256: sha256Schema,
      }),
    }),
  }),
});

/** The upstream pin, with the KovaForge build in place of the driver for the one target that has a fork build. */
export async function loadForkCuaDriverLock(sourceRoot: string, target: CuaDriverTarget): Promise<CuaDriverLock> {
  const lock = await loadCuaDriverLock(sourceRoot);
  if (target !== "linux-x64") return lock;
  const path = resolve(sourceRoot, CUA_DRIVER_FORK_FILE);
  const fork = forkSchema.parse(JSON.parse(await readFile(path, "utf8"))).cuaDriver;
  if (fork.version !== lock.version || !fork.tag.startsWith(`kf-cua-driver-${lock.version}-`)) {
    throw new Error(
      `Upstream pins cua-driver ${lock.version}, but ${CUA_DRIVER_FORK_FILE} has ${fork.tag}. Rebuild the fork patch on ${lock.version}, or remove the fork driver if upstream has the fix.`,
    );
  }
  const { assetSha256, downloadBytes, executableSha256 } = fork.artifacts[target];
  const upstream = lock.artifacts[target];
  return {
    ...lock,
    repository: fork.repository,
    tag: fork.tag,
    artifacts: {
      ...lock.artifacts,
      [target]: {
        ...upstream,
        assetSha256,
        downloadBytes,
        files: { ...upstream.files, "cua-driver": executableSha256 },
      },
    },
  };
}
