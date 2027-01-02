import { resolveLocale, translateFor } from "@openbot/i18n";
import { app, dialog, shell } from "electron";
import { leaveUnusableWorkingDirectory } from "./launch-working-directory";
import { singleInstanceExitMessage, singleInstanceOwnerPid } from "./single-instance-owner";
import { startupDownloadUrl } from "./windows-fork-identity";

performance.mark("openbot:main-entry");

function isDamagedInstallation(error: unknown): boolean {
  if (!app.isPackaged || !(error instanceof Error)) return false;
  if (error instanceof SyntaxError) return true;
  const code = "code" in error ? error.code : undefined;
  return code === "ERR_INVALID_PACKAGE_CONFIG" || code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND";
}

function runsAsServer(): boolean {
  return (
    process.platform === "linux" && (process.env.OPENBOT_SERVER === "1" || process.env.OPENBOT_HOSTED_SERVER === "1")
  );
}

function report(message: string, error: unknown): void {
  process.stderr.write(`${message} ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
}

function startedByUpdateOfClosingApp(): boolean {
  return process.env.APPIMAGE_SILENT_INSTALL === "true";
}

async function belongsToWindowlessServer(userDataPath: string): Promise<boolean> {
  const { detectLocalDaemonClient } = await import("./local-daemon-client");
  const server = await detectLocalDaemonClient({
    environment: process.env,
    platform: process.platform,
    targetUserDataPath: userDataPath,
    // A busy server can answer late. A closed socket still fails at once.
    timeoutMs: 15_000,
    explicitConnect: app.commandLine.hasSwitch("connect-daemon") || process.env.OPENBOT_DAEMON_CLIENT === "1",
  });
  return server !== null;
}

async function handOverToOpenApp(): Promise<void> {
  if (!app.isPackaged || process.platform !== "linux") return;
  if (runsAsServer() || startedByUpdateOfClosingApp() || app.commandLine.hasSwitch("user-data-dir")) return;
  const ownerPid = singleInstanceOwnerPid(app.getPath("userData"));
  if (ownerPid === null || (await belongsToWindowlessServer(app.getPath("userData")))) return;
  leaveUnusableWorkingDirectory();
  if (app.requestSingleInstanceLock()) {
    app.releaseSingleInstanceLock();
    return;
  }
  process.stderr.write(`${singleInstanceExitMessage(ownerPid)}\n`);
  process.exit(0);
}

async function showDamagedInstallation(): Promise<void> {
  const translate = translateFor(resolveLocale("system", app.getLocale()));
  const { response } = await dialog.showMessageBox({
    type: "error",
    message: translate("startup.failedTitle"),
    detail: translate("startup.filesDamagedBody"),
    buttons: [translate("startup.archiveChangedDownload"), translate("common.close")],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await shell.openExternal(startupDownloadUrl());
}

if (__OPENBOT_PERF_PROBES__ && !app.isPackaged && process.env.OPENBOT_PERF_PROBES === "1") {
  const { installPerfProbes } = await import("./perf-probes-install");
  installPerfProbes();
}

await handOverToOpenApp();

try {
  await import("./index");
} catch (error) {
  if (!isDamagedInstallation(error)) throw error;
  report("OpenBot cannot start: a program file is damaged or missing.", error);
  if (runsAsServer()) {
    app.exit(1);
  } else {
    app
      .whenReady()
      .then(showDamagedInstallation)
      .catch((dialogError: unknown) => report("Could not show the damaged installation dialog.", dialogError))
      .finally(() => app.exit(1));
  }
}
