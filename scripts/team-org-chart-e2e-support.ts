import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { accessSync, constants, mkdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import type { Page } from "playwright-core";
import { developmentUserDataName, readDevelopmentInstanceId } from "../src/main/development-profile";
import { writeSetupState } from "../src/main/setup-store";
import { argument, type ChannelE2e } from "./channel-e2e-support";
import { matchesFakeCodex, writeFakeCodex } from "./dev-automation/bench-fake-codex";
import { assertMutationAllowed, connectToDevApp, findBrowserProcessId } from "./dev-automation/cdp-client";
import { type DevInstanceService, readDevInstanceRecords, selectDevInstance } from "./dev-automation/instance-registry";
import { resolvePackageBin } from "./package-bin";

const projectRoot = realpathSync(resolve(import.meta.dirname, ".."));
const fixtures = join(projectRoot, ".openbot-build", "obip005", "fixtures");
const directories = [
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "OPENBOT_DEV_REGISTRY_DIR",
  "OPENBOT_DEV_AUTH_STATE_DIR",
] as const;

export function fixtureId(flag: string): string {
  const id = argument(flag);
  assert.ok(id && readDevelopmentInstanceId(id) === id, `Pass --${flag}=<named dev instance ID>.`);
  assert.equal(process.argv.filter((arg) => arg.startsWith(`--${flag}=`)).length, 1);
  return id;
}

function fixtureEnvironment(instanceId: string) {
  assert.equal(process.platform, "linux", "These checks verify Linux development processes through /proc.");
  const fixture = join(fixtures, instanceId);
  return {
    OPENBOT_DEV_INSTANCE_ID: instanceId,
    OPENBOT_DEV_HOST_EMAIL: `org-chart-${createHash("sha256").update(fixture).digest("hex").slice(0, 20)}@example.com`,
    OPENBOT_DEV_REGISTRY_DIR: join(fixture, "registry"),
    OPENBOT_DEV_AUTH_STATE_DIR: join(fixture, "auth"),
    XDG_CONFIG_HOME: join(fixture, "config"),
    XDG_DATA_HOME: join(fixture, "data"),
    XDG_CACHE_HOME: join(fixture, "cache"),
    XDG_STATE_HOME: join(fixture, "state"),
    OPENBOT_CODEX_PATH: join(fixture, "fake-codex", "codex"),
    CODEX_HOME: join(fixture, "fake-codex", "codex-home"),
    OPENBOT_BENCH_CODEX_LOG: join(fixture, "fake-codex", "codex.jsonl"),
    OPENBOT_BENCH_CODEX_DELTA_MS: "0",
    OPENBOT_BENCH_CODEX_DELTAS: "1",
  };
}

function verifyFixture(environment: ReturnType<typeof fixtureEnvironment>): void {
  for (const key of directories) {
    const path = environment[key];
    assert.ok(path && realpathSync(path) === path, "Expected an isolated fixture directory.");
  }
  const executable = environment.OPENBOT_CODEX_PATH;
  assert.ok(
    executable && realpathSync(executable) === executable && matchesFakeCodex(executable),
    "The fixture Codex must be the repository fake provider.",
  );
  accessSync(executable, constants.X_OK);
}

export async function connectChartFixture(
  command: string,
  service: DevInstanceService,
  instanceId: string,
  paired: boolean,
): Promise<ChannelE2e & { browserPid: number }> {
  assertMutationAllowed({
    command,
    allowMutations: process.argv.includes("--allow-mutations"),
    instanceNamed: true,
    target: instanceId,
  });
  const environment = fixtureEnvironment(instanceId);
  verifyFixture(environment);
  const selected = selectDevInstance(readDevInstanceRecords(environment.OPENBOT_DEV_REGISTRY_DIR), {
    projectRoot,
    instanceId,
    service,
  });
  assert.ok(selected.kind === "selected", `Start exactly one named ${service} fixture for this check.`);
  const instance = selected.record;
  const profile = developmentUserDataName(service, instanceId);
  assert.equal(realpathSync(instance.projectRoot), projectRoot);
  assert.equal(instance.profile, profile);
  const profilePath = join(environment.XDG_CONFIG_HOME, profile);
  assert.equal(realpathSync(profilePath), profilePath);

  const session = await connectToDevApp(instance.remoteDebuggingPort, createOpenBotLogger(command), {
    expectedRendererPort: instance.rendererPort,
    ownerPid: instance.pid,
  });
  try {
    const probe = await session.browser.newBrowserCDPSession();
    const browserPid = await probe
      .send("SystemInfo.getProcessInfo")
      .then(({ processInfo }) => findBrowserProcessId(processInfo))
      .finally(() => probe.detach());
    assert.ok(browserPid, "Could not identify the Electron main process.");
    assert.ok(
      readlinkSync(join(profilePath, "SingletonLock")).endsWith(`-${browserPid}`),
      "The Electron process does not own the fixture profile.",
    );
    const settings = new Set(readFileSync(`/proc/${instance.pid}/environ`, "utf8").split("\0"));
    const expected = {
      ...environment,
      OPENBOT_DEV_PROFILE: service,
      OPENBOT_DEV_REMOTE_ROLE: service === "app" ? "host" : "client",
      OPENBOT_DEV_TEST_CLIENT_ENABLED: paired ? "1" : "0",
      OPENBOT_DEV_CLIENT_TRANSPORT: "http",
    };
    for (const [key, value] of Object.entries(expected)) {
      assert.ok(settings.has(`${key}=${value}`), `The Electron launcher does not use the fixture setting ${key}.`);
    }
    assert.ok(
      [...settings].some((item) => /^OPENBOT_AUTH_API_URL=http:\/\/127\.0\.0\.1:\d+$/u.test(item)),
      "The Electron launcher must use the local development account API.",
    );
    const switches = readFileSync(`/proc/${instance.pid}/cmdline`, "utf8").split("\0");
    assert.ok(!switches.some((arg) => /^--(?:user-data-dir|connect-daemon)(?:=|$)/u.test(arg)));
    assert.ok(!settings.has("OPENBOT_DAEMON_CLIENT=1"));
    await clearFixtureBrowserCache(session.page);
    await session.page.setViewportSize({ width: 1280, height: 900 });
    return { page: session.page, instance, browserPid, close: session.close };
  } catch (error) {
    await session.close();
    throw error;
  }
}

async function clearFixtureBrowserCache(page: Page): Promise<void> {
  const devTools = await page.context().newCDPSession(page);
  try {
    await devTools.send("Network.clearBrowserCache");
  } finally {
    await devTools.detach();
  }
}

const chartReadCall = "agentsPort().agent.readReportingLines(serverId)";

export async function routeChartRead(
  page: Page,
  fixtureSource: string,
  replacement: string,
  serverOverride?: string,
): Promise<() => Promise<void>> {
  const pattern = "**/features/team/TeamPage.tsx*";
  await page.route(pattern, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const withRead = source.replace(chartReadCall, replacement.replace("READ_CHART", chartReadCall));
    const body = serverOverride
      ? withRead.replace(/(createTeamReporting\(\{\s*server: )activeServer,/u, `$1${serverOverride},`)
      : withRead;
    await route.fulfill({
      response,
      headers: { ...response.headers(), "cache-control": "no-store" },
      body: `${fixtureSource}\n${body}`,
    });
  });
  return async () => {
    await page.unroute(pattern);
    await clearFixtureBrowserCache(page);
  };
}

if (import.meta.main) {
  const instanceId = fixtureId("instance");
  const environment = fixtureEnvironment(instanceId);
  if (process.argv.includes("--prepare")) {
    mkdirSync(fixtures, { recursive: true, mode: 0o700 });
    assert.equal(realpathSync(fixtures), fixtures);
    mkdirSync(join(fixtures, instanceId), { mode: 0o700 });
    await writeFakeCodex(join(fixtures, instanceId, "fake-codex"), { deltaMs: 0, deltas: 1 });
    for (const key of directories) mkdirSync(environment[key], { mode: 0o700 });
    for (const service of ["app", "test-client"] as const) {
      const profilePath = join(environment.XDG_CONFIG_HOME, developmentUserDataName(service, instanceId));
      mkdirSync(profilePath, { mode: 0o700 });
      await Effect.runPromise(
        writeSetupState(join(profilePath, "openbot-setup-v2.json"), {
          preferredProvider: "codex",
          preferredModel: null,
        }),
      );
    }

    const wrangler = resolvePackageBin(projectRoot, "wrangler");
    for (const database of ["openbot-auth", "openbot-signin"]) {
      const result = Bun.spawnSync(
        [
          wrangler,
          "d1",
          "migrations",
          "apply",
          database,
          "--local",
          "--persist-to",
          environment.OPENBOT_DEV_AUTH_STATE_DIR,
        ],
        { cwd: join(projectRoot, "apps", "auth-api"), stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
      assert.ok(
        result.success,
        `Could not initialise the fixture account database ${database}: ${result.stderr.toString()}`,
      );
    }
  } else {
    const target = argument("launch");
    assert.ok(target === "app" || target === "test-client", "Pass --prepare or --launch=app|test-client.");
    verifyFixture(environment);
    const launchEnvironment = { ...process.env };
    delete launchEnvironment.OPENBOT_AUTH_API_URL;
    delete launchEnvironment.OPENBOT_DEV_REMOTE_ROLE;
    delete launchEnvironment.OPENBOT_DAEMON_CLIENT;
    const child = Bun.spawn([process.execPath, "scripts/dev-services.ts", target], {
      cwd: projectRoot,
      env: { ...launchEnvironment, ...environment, OPENBOT_DEV_CLIENT_TRANSPORT: "http" },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    process.once("SIGINT", () => child.kill("SIGTERM"));
    process.once("SIGTERM", () => child.kill("SIGTERM"));
    process.exitCode = await child.exited;
  }
}
