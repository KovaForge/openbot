import { symlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  switches: new Set<string>(),
  userData: "",
  lockFree: false,
}));
const started = vi.hoisted(() => vi.fn());

vi.mock("@openbot/i18n", () => ({ resolveLocale: () => "en", translateFor: () => (key: string) => key }));
vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    commandLine: { hasSwitch: (name: string) => electron.switches.has(name) },
    getPath: () => electron.userData,
    requestSingleInstanceLock: () => electron.lockFree,
    releaseSingleInstanceLock: () => {},
  },
  dialog: {},
  shell: {},
}));

describe.skipIf(process.platform !== "linux")("start with an open owner of the data folder", () => {
  let root = "";
  const cleanups: Array<() => Promise<unknown>> = [];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-start-"));
    electron.userData = join(root, "OpenBot");
    electron.switches.clear();
    electron.lockFree = false;
    started.mockClear();
    await mkdir(electron.userData);
    vi.stubGlobal("__OPENBOT_PERF_PROBES__", false);
    vi.stubEnv("XDG_RUNTIME_DIR", join(root, "runtime"));
    vi.stubEnv("OPENBOT_SERVER_CONTROL_DIR", join(root, "control"));
    vi.stubEnv("OPENBOT_SERVER", "");
    vi.stubEnv("OPENBOT_HOSTED_SERVER", "");
    vi.stubEnv("OPENBOT_DAEMON_CLIENT", "");
    vi.stubEnv("APPIMAGE_SILENT_INSTALL", "");
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    while (cleanups.length > 0) await cleanups.pop()?.();
    await rm(root, { recursive: true, force: true });
  });

  const holdDataFolder = () => symlinkSync(`${hostname()}-${process.pid}`, join(electron.userData, "SingletonLock"));

  async function runServer(dataFolder: string, answerAfterMs = 0) {
    const directory = join(root, "control");
    const socketPath = join(directory, "control.sock");
    await mkdir(directory, { mode: 0o700 });
    const server = createServer((_request, response) => {
      setTimeout(() => response.end(`user_data=${dataFolder}\n`), answerAfterMs);
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    await chmod(socketPath, 0o600);
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  }

  async function start() {
    vi.resetModules();
    vi.doMock("./index", () => {
      started();
      return {};
    });
    await import("./start");
  }

  it("starts when a server without a window holds the data folder", async () => {
    holdDataFolder();
    await runServer(electron.userData);
    await start();
    expect(started).toHaveBeenCalledOnce();
  });

  it("waits for a busy server that answers late", { timeout: 20_000 }, async () => {
    holdDataFolder();
    await runServer(electron.userData, 3_000);
    await start();
    expect(started).toHaveBeenCalledOnce();
  });

  it("starts the Blood mission window beside that server", async () => {
    holdDataFolder();
    await runServer(electron.userData);
    electron.switches.add("blood-mission");
    await start();
    expect(started).toHaveBeenCalledOnce();
  });

  it("starts when the daemon connection is asked for by name", async () => {
    holdDataFolder();
    await runServer(join(root, "server-data"));
    electron.switches.add("connect-daemon");
    await start();
    expect(started).toHaveBeenCalledOnce();
  });

  it("hands over when an open window holds the data folder", async () => {
    holdDataFolder();
    await expect(start()).rejects.toThrow("exit 0");
    expect(started).not.toHaveBeenCalled();
  });

  it("hands over when the server that answers uses another data folder", async () => {
    holdDataFolder();
    await runServer(join(root, "server-data"));
    await expect(start()).rejects.toThrow("exit 0");
    expect(started).not.toHaveBeenCalled();
  });

  it("starts when nothing holds the data folder and no server runs", async () => {
    await start();
    expect(started).toHaveBeenCalledOnce();
  });
});
