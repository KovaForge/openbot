import { type BigIntStats, lstatSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { NsisUpdater } from "electron-updater";
import type { InstallOptions } from "electron-updater/out/BaseUpdater";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";
import { checkForkFeed, checkForkRelease, FORK_FEED, FORK_PUBLISHER, forkInstaller } from "./windows-fork";
import { verifyWindowsUpdateSignature } from "./windows-update-signature";

function sameFile(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.isFile() &&
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}

class ForkDownloadCache extends DownloadedUpdateHelper {
  constructor(
    cache: string,
    private readonly verify: (path: string) => Promise<string | null>,
  ) {
    super(cache);
  }

  override async validateDownloadedPath(...args: Parameters<DownloadedUpdateHelper["validateDownloadedPath"]>) {
    const path = await super.validateDownloadedPath(...args);
    if (!path) return null;
    try {
      const [expected, info] = args;
      if (
        path !== expected ||
        path !== join(this.cacheDirForPendingUpdate, forkInstaller(info.version)) ||
        this.downloadedFileInfo?.isAdminRightsRequired ||
        !(await lstat(path)).isFile()
      )
        throw new Error("Unexpected cached KovaForge installer.");
      const reason = await this.verify(path);
      if (reason !== null) throw new Error(reason);
      return path;
    } catch (error) {
      await this.clear();
      throw Object.assign(new Error("Invalid cached KovaForge installer signature.", { cause: error }), {
        code: "ERR_UPDATER_INVALID_SIGNATURE",
      });
    }
  }
}

export function createForkUpdater(
  Updater: typeof NsisUpdater,
  pin: string,
  metadata: string,
  cache: string,
  app?: ConstructorParameters<typeof NsisUpdater>[1],
) {
  checkForkFeed(metadata);
  class ForkUpdater extends Updater {
    #verified: { path: string; stats: BigIntStats } | null = null;

    constructor() {
      super(FORK_FEED, app);
      this.downloadedUpdateHelper = new ForkDownloadCache(cache, (file) => this.verifyDownloadedSignature(file));
    }

    verifyDownloadedSignature(file: string): Promise<string | null> {
      const version = this.updateInfoAndProvider?.info.version;
      if (!version) return Promise.resolve("Missing KovaForge update version.");
      return Effect.runPromise(verifyWindowsUpdateSignature([FORK_PUBLISHER], file, { pin, version }));
    }

    async verifyBeforeInstall(version: string | null): Promise<void> {
      this.#verified = null;
      try {
        const path = this.installerPath;
        if (
          !version ||
          version !== this.updateInfoAndProvider?.info.version ||
          !path ||
          path !== join(cache, "pending", forkInstaller(version)) ||
          this.installDirectory != null ||
          this.downloadedUpdateHelper?.packageFile ||
          this.downloadedUpdateHelper?.downloadedFileInfo?.isAdminRightsRequired
        )
          throw new Error("Unexpected KovaForge installer path or type.");
        const stats = await lstat(path, { bigint: true });
        if (!stats.isFile()) throw new Error("Expected a regular KovaForge installer file.");
        const reason = await this.verifyDownloadedSignature(path);
        if (reason !== null) throw new Error(reason);
        this.#verified = { path, stats };
      } catch (error) {
        await this.downloadedUpdateHelper?.clear();
        throw error;
      }
    }

    override install(silent = false, forceRun = false): boolean {
      if (!this.#verified) throw new Error("Unverified KovaForge installer.");
      try {
        return super.install(silent, forceRun);
      } finally {
        this.#verified = null;
      }
    }

    protected override doInstall(options: InstallOptions): boolean {
      const verified = this.#verified;
      this.#verified = null;
      if (
        options.isAdminRightsRequired ||
        this.installDirectory != null ||
        this.downloadedUpdateHelper?.packageFile ||
        this.downloadedUpdateHelper?.downloadedFileInfo?.isAdminRightsRequired ||
        !verified ||
        verified.path !== this.installerPath ||
        !sameFile(verified.stats, lstatSync(verified.path, { bigint: true }))
      )
        throw new Error("Unverified or changed KovaForge installer.");
      const args = ["--updated"];
      if (options.isSilent) args.push("/S");
      if (options.isForceRunAfter) args.push("--force-run");
      void this.spawnLog(verified.path, args).catch((error: unknown) => {
        this.dispatchError(error instanceof Error ? error : new Error(String(error)));
      });
      return true;
    }
  }
  Object.defineProperty(ForkUpdater.prototype, "verifySignature", {
    value(this: ForkUpdater, file: string): Promise<string | null> {
      return this.verifyDownloadedSignature(file);
    },
  });
  const updater = new ForkUpdater();
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  const supported = updater.isUpdateSupported;
  updater.isUpdateSupported = (info) => {
    checkForkRelease(info);
    return supported.call(updater, info);
  };
  updater.verifyUpdateCodeSignature = (publishers, file) => {
    if (publishers.length !== 1 || publishers[0] !== FORK_PUBLISHER)
      return Promise.resolve("Unexpected KovaForge publisher.");
    return updater.verifyDownloadedSignature(file);
  };
  return updater;
}
