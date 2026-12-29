import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { RequestOptions } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { NsisUpdater } from "electron-updater/out/NsisUpdater";
import { parse as parseYaml, stringify } from "yaml";
import { UpdateService } from "../src/main/update-service";
import { FORK_CACHE, forkPin } from "../src/main/windows-fork";
import {
  FORK_DOWNLOAD_URL,
  readWindowsForkPin,
  startupDownloadUrl,
  UPSTREAM_DOWNLOAD_URL,
} from "../src/main/windows-fork-identity";
import { createForkUpdater } from "../src/main/windows-fork-updater";
import { parseSignature } from "../src/main/windows-update-signature";

import { checkSigningCertificate } from "./kovaforge-certificate.cjs";
import {
  assertDesktopTrustContext,
  buildCurrentUserTrustCheckCommand,
  parseCurrentUserCertificateContext,
  parseThumbprint,
  parseWindowsPidList,
  stopPreviousWindowsProcess,
} from "./kovaforge-windows-verification";

const output = resolve(".openbot-build/kovaforge-windows-update-e2e");
await mkdir(output, { recursive: true });
const dir = await mkdtemp(join(output, "profile-"));
const app = {
  name: "OpenBot",
  version: "0.88.1",
  isPackaged: true,
  appUpdateConfigPath: join(dir, "app-update.yml"),
  userDataPath: dir,
  baseCachePath: dir,
  whenReady: () => Promise.resolve(),
  relaunch: () => assert.fail(),
  quit: () => assert.fail(),
  onQuit: () => assert.fail(),
};
const feed = {
  provider: "github",
  owner: "KovaForge",
  repo: "openbot",
  publisherName: ["KovaForge"],
  updaterCacheDirName: "openbot-updater",
};
await writeFile(app.appUpdateConfigPath, stringify(feed));
const certificate = Buffer.from("fixture only");
const pin = createHash("sha256").update(certificate).digest("hex").toUpperCase();
const metadata = { name: "openbot", productName: app.name, kovaForgeSignerSha256: pin };
assert.equal(forkPin(metadata), pin);
assert.equal(forkPin({ name: "openbot", productName: "OpenBot" }), null);
assert.throws(() => forkPin({ ...metadata, kovaForgeSignerSha256: null }));

const startSource = await readFile(resolve("src/main/start.ts"), "utf8");
const identitySource = await readFile(resolve("src/main/windows-fork-identity.ts"), "utf8");
const startImports = [...startSource.matchAll(/\bfrom\s+["']([^"']+)["']/gu)].map((match) => match[1]);
const identityImports = [...identitySource.matchAll(/\bfrom\s+["']([^"']+)["']/gu)].map((match) => match[1]);
assert.deepEqual(startImports, ["@openbot/i18n", "electron", "./windows-fork-identity"]);
assert.ok(identityImports.length > 0 && identityImports.every((specifier) => specifier?.startsWith("node:")));

const resourcesRoot = join(dir, "resources");
const validForkResources = join(resourcesRoot, "valid-fork");
const validUpstreamResources = join(resourcesRoot, "valid-upstream");
const invalidForkResources = join(resourcesRoot, "invalid-fork");
const damagedJsonResources = join(resourcesRoot, "damaged-json");
const missingAsarResources = join(resourcesRoot, "missing-asar");
await mkdir(join(validForkResources, "app.asar"), { recursive: true });
await mkdir(join(validUpstreamResources, "app.asar"), { recursive: true });
await mkdir(join(invalidForkResources, "app.asar"), { recursive: true });
await mkdir(join(damagedJsonResources, "app.asar"), { recursive: true });
await writeFile(join(validForkResources, "app.asar", "package.json"), JSON.stringify(metadata));
await writeFile(
  join(validUpstreamResources, "app.asar", "package.json"),
  JSON.stringify({ name: "openbot", productName: "OpenBot" }),
);
await writeFile(
  join(invalidForkResources, "app.asar", "package.json"),
  JSON.stringify({ ...metadata, name: "openbot-kovaforge" }),
);
await writeFile(join(damagedJsonResources, "app.asar", "package.json"), "{damaged");

const winElectron = { platform: "win32" as const, electron: "35.0.0", defaultApp: false };
assert.equal(readWindowsForkPin({ ...winElectron, resourcesPath: validForkResources }), pin);
assert.equal(readWindowsForkPin({ ...winElectron, resourcesPath: validUpstreamResources }), null);
assert.throws(
  () => readWindowsForkPin({ ...winElectron, resourcesPath: invalidForkResources }),
  /Invalid KovaForge package identity/,
);
assert.throws(() => readWindowsForkPin({ ...winElectron, resourcesPath: damagedJsonResources }), SyntaxError);
assert.throws(() => readWindowsForkPin({ ...winElectron, resourcesPath: missingAsarResources }));
assert.equal(
  startupDownloadUrl({ ...winElectron, resourcesPath: validForkResources, execPath: "C:\\Apps\\OpenBot.exe" }),
  FORK_DOWNLOAD_URL,
);
assert.equal(
  startupDownloadUrl({
    ...winElectron,
    resourcesPath: validUpstreamResources,
    execPath: "C:\\Apps\\Other.exe",
  }),
  UPSTREAM_DOWNLOAD_URL,
);
assert.equal(
  startupDownloadUrl({
    ...winElectron,
    resourcesPath: damagedJsonResources,
    execPath: "C:\\Apps\\OpenBot.exe",
  }),
  FORK_DOWNLOAD_URL,
);
assert.equal(
  startupDownloadUrl({
    ...winElectron,
    resourcesPath: missingAsarResources,
    execPath: "C:\\Apps\\Other.exe",
  }),
  UPSTREAM_DOWNLOAD_URL,
);

const requests: string[] = [];
const version = "0.88.2";
const tag = "kf-win-0.88.2";
const installer = "OpenBot-KovaForge-0.88.2-x64.exe";
const payload = Buffer.from("unsigned cached file");
const sha512 = createHash("sha512").update(payload).digest("base64");
const release = { version, files: [{ url: installer, sha512, size: payload.length }] };
let manifest = stringify(release);
let allowFreshDownload = false;
let freshDownloadCount = 0;
const launches: { file: string; args: string[] }[] = [];
let launchError: string | null = null;
class OfflineUpdater extends NsisUpdater {
  constructor(...[options, application]: ConstructorParameters<typeof NsisUpdater>) {
    super(null, application);
    this.logger = null;
    Object.assign(this, {
      _testOnlyOptions: { platform: "win32" },
      httpExecutor: {
        request: async (request: RequestOptions) => {
          assert.equal(request.hostname, "github.com");
          assert.equal(request.protocol, "https:");
          const path = request.path?.split("?")[0] ?? "";
          requests.push(path);
          switch (path) {
            case "/KovaForge/openbot/releases.atom":
              return `<feed><entry><title>Test</title><link href="https://github.com/KovaForge/openbot/releases/tag/${tag}"/></entry></feed>`;
            case "/KovaForge/openbot/releases/latest":
              return JSON.stringify({ tag_name: tag });
            case "/KovaForge/openbot/releases/download/kf-win-0.88.2/latest.yml":
              return manifest;
            default:
              throw new Error("Unexpected route");
          }
        },
        download: async (url: URL, destination: string) => {
          if (!allowFreshDownload) assert.fail("Expected the cached installer");
          assert.equal(url.hostname, "github.com");
          assert.equal(url.protocol, "https:");
          assert.equal(url.pathname, `/KovaForge/openbot/releases/download/${tag}/${installer}`);
          freshDownloadCount += 1;
          await writeFile(destination, payload);
        },
      },
    });
    assert.ok(options);
    this.setFeedURL(options);
  }
  protected override async spawnLog(file: string, args: string[] = []): Promise<boolean> {
    launches.push({ file, args });
    if (launchError) throw Object.assign(new Error(launchError), { code: launchError });
    return true;
  }

  override quitAndInstall(silent = false, force = false) {
    assert.equal(this.install(silent, force), true);
  }

  tryAdminInstall() {
    return this.doInstall({ isSilent: true, isForceRunAfter: true, isAdminRightsRequired: true });
  }
}
const cache = join(dir, FORK_CACHE);
const make = (overrides: Partial<typeof feed> & { host?: string }) =>
  createForkUpdater(OfflineUpdater, pin, stringify({ ...feed, ...overrides }), cache, app);
const badFeeds = [
  { owner: "nightly-labs" },
  { repo: "other" },
  { host: "example.invalid" },
  { publisherName: [] },
  { publisherName: ["KovaForge", "other"] },
  { updaterCacheDirName: "openbot-kovaforge-updater" },
  { provider: "generic" },
];
for (const bad of badFeeds) assert.throws(() => make(bad), /Unexpected KovaForge/);

const pending = join(cache, "pending");
const file = join(pending, installer);

const invalidSignature = { code: "ERR_UPDATER_INVALID_SIGNATURE" };
assert.equal(await make({}).verifyDownloadedSignature(file), "Missing KovaForge update version.");
allowFreshDownload = true;
for (const metadata of [stringify({ ...feed, publisherName: undefined, updaterCacheDirName: "redirected" }), null]) {
  const cold = make({});
  if (metadata === null) await rm(app.appUpdateConfigPath);
  else await writeFile(app.appUpdateConfigPath, metadata);
  await cold.checkForUpdates();
  await assert.rejects(cold.downloadUpdate(), invalidSignature);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(join(dir, "redirected")), false);
}
assert.equal(freshDownloadCount, 2);
allowFreshDownload = false;
await writeFile(app.appUpdateConfigPath, stringify(feed));
requests.length = 0;

async function seedCache() {
  await mkdir(pending, { recursive: true });
  await writeFile(file, payload);
  await writeFile(
    join(pending, "update-info.json"),
    JSON.stringify({ fileName: installer, sha512, isAdminRightsRequired: false }),
  );
}

const updater = make({});
assert.equal((await updater.checkForUpdates())?.isUpdateAvailable, true);
assert.equal(requests.length, 3);
let readyEvents = 0;
updater.on("update-downloaded", () => {
  readyEvents += 1;
});
for (const wrongSigner of [false, true]) {
  await seedCache();
  if (wrongSigner) updater.verifyDownloadedSignature = async () => "Incorrect test signer.";
  await assert.rejects(updater.downloadUpdate(), invalidSignature);
  assert.equal(readyEvents, 0);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(join(pending, "update-info.json")), false);
  assert.throws(() => updater.install(), /Unverified/);
}

async function verifiedFixture() {
  await seedCache();
  const fixture = make({});
  fixture.verifyDownloadedSignature = async () => null;
  await fixture.checkForUpdates();
  assert.deepEqual(await fixture.downloadUpdate(), [file]);
  await fixture.verifyBeforeInstall(version);
  return fixture;
}
const elevated = await verifiedFixture();
assert.ok(elevated instanceof OfflineUpdater);
assert.throws(() => elevated.tryAdminInstall(), /Unverified/);
const relocated = await verifiedFixture();
relocated.installDirectory = dir;
assert.equal(relocated.install(), false);
const changed = await verifiedFixture();
await writeFile(file, "changed");
assert.equal(changed.install(), false);
assert.equal(launches.length, 0);

for (const code of ["EACCES", "UNKNOWN", "ENOENT"]) {
  const failed = await verifiedFixture();
  launchError = code;
  const error = new Promise<Error>((resolve) => failed.once("error", resolve));
  assert.equal(failed.install(true, true), true);
  assert.equal((await error).message, code);
  assert.deepEqual(launches.splice(0), [{ file, args: ["--updated", "/S", "--force-run"] }]);
}
launchError = null;
let shutdownStarted = false;
let signerMatches = true;
const retry = make({});
retry.verifyDownloadedSignature = async () => (signerMatches ? null : "Incorrect test signer.");
const service = new UpdateService(retry, {
  currentVersion: app.version,
  enabled: true,
  autoDownload: false,
  platform: "win32",
  beforeInstall: async () => {
    shutdownStarted = true;
  },
});
service.start(false);
try {
  await seedCache();
  assert.equal((await Effect.runPromise(service.checkForUpdates())).phase, "available");
  assert.equal((await Effect.runPromise(service.downloadUpdate())).phase, "ready");
  signerMatches = false;
  await assert.rejects(Effect.runPromise(service.installUpdate()));
  assert.equal(service.getStatus().errorCode, "install_failed");
  assert.equal(service.installHandedOff(), false);
  assert.equal(shutdownStarted, false);
  assert.equal(existsSync(file), false);
  assert.equal(launches.length, 0);
  signerMatches = true;
  await seedCache();
  assert.equal((await Effect.runPromise(service.checkForUpdates())).phase, "available");
  assert.equal((await Effect.runPromise(service.downloadUpdate())).phase, "ready");
  await Effect.runPromise(service.installUpdate());
  assert.equal(service.installHandedOff(), true);
  assert.equal(shutdownStarted, true);
  assert.deepEqual(launches, [{ file, args: ["--updated", "--force-run"] }]);
} finally {
  await Effect.runPromise(service.stop());
}
for (const bad of [
  { files: [{ url: "../OpenBot.exe", sha512 }] },
  { version: "0.88.3" },
  { packages: {} },
  { files: [{ url: installer, sha512: "" }] },
]) {
  manifest = stringify({ ...release, ...bad });
  await assert.rejects(make({}).checkForUpdates(), /Unexpected KovaForge Windows release/);
}
const signingFields = {
  subject: "CN=KovaForge",
  ca: false,
  keyUsage: ["1.3.6.1.5.5.7.3.3"],
  validFromDate: new Date(Date.now() - 86_400_000),
  validToDate: new Date(Date.now() + 86_400_000),
};
checkSigningCertificate(signingFields);
for (const fields of [
  { subject: "CN=Other" },
  { ca: true },
  { keyUsage: [] },
  { keyUsage: ["1.3.6.1.5.5.7.3.1"] },
  { keyUsage: [...signingFields.keyUsage, "1.3.6.1.5.5.7.3.1"] },
  { validFromDate: signingFields.validToDate },
  { validToDate: signingFields.validFromDate },
])
  assert.throws(() => checkSigningCertificate({ ...signingFields, ...fields }), /code signing only/);
const signature = {
  Status: 0,
  Path: file,
  Subject: "CN=KovaForge",
  Certificate: certificate.toString("hex").toUpperCase(),
  Product: app.name,
  Version: version,
};
const verify = (fields: { [K in keyof typeof signature]?: (typeof signature)[K] | null }) =>
  Effect.runPromise(parseSignature(JSON.stringify({ ...signature, ...fields }), file, { pin, version }));
assert.equal(await verify({}), signature.Subject);
const unsigned = await Effect.runPromise(
  Effect.result(
    parseSignature(
      JSON.stringify({
        Status: 2,
        Path: file,
        Subject: null,
        Certificate: null,
        Product: null,
        Version: null,
      }),
      file,
      { pin, version },
    ),
  ),
);
assert.equal(unsigned._tag, "Failure");
assert.equal(unsigned.failure.reason, "The signature status is 2.");
for (const bad of [
  { Certificate: Buffer.from("other").toString("hex").toUpperCase() },
  { Certificate: `${signature.Certificate}0` },
  { Certificate: `${signature.Certificate}GG` },
  { Certificate: null },
  { Product: null },
  { Version: null },
  { Version: "0.88.1" },
  { Product: "OpenBot KovaForge" },
  { Status: 1 },
  { Path: null },
])
  await assert.rejects(verify(bad));

const testCertPath = join(dir, "kovaforge-test.cer");
const testKeyPath = join(dir, "kovaforge-test.key");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-384",
    "-nodes",
    "-days",
    "2",
    "-subj",
    "/CN=KovaForge",
    "-addext",
    "basicConstraints=critical,CA:FALSE",
    "-addext",
    "keyUsage=critical,digitalSignature",
    "-addext",
    "extendedKeyUsage=critical,codeSigning",
    "-keyout",
    testKeyPath,
    "-out",
    testCertPath,
  ],
  { stdio: "ignore" },
);
const testCert = new X509Certificate(await readFile(testCertPath));
const previousCertEnv = process.env.KOVAFORGE_PUBLIC_CERT;
const configPath = resolve("electron-builder.kovaforge.cjs");
const nodeRequire = createRequire(import.meta.url);
let builderConfig: {
  forceCodeSigning?: boolean;
  extraMetadata?: { kovaForgeSignerSha256?: string };
  beforePack?: (context: { electronPlatformName: string }) => void;
  win?: {
    signExts?: string[];
    verifyUpdateCodeSignature?: boolean;
    signtoolOptions?: {
      certificateSha1?: string;
      signingHashAlgorithms?: string[];
      publisherName?: string[];
    };
  };
};
try {
  process.env.KOVAFORGE_PUBLIC_CERT = testCertPath;
  delete nodeRequire.cache[configPath];
  builderConfig = nodeRequire(configPath);
} finally {
  delete nodeRequire.cache[configPath];
  if (previousCertEnv === undefined) delete process.env.KOVAFORGE_PUBLIC_CERT;
  else process.env.KOVAFORGE_PUBLIC_CERT = previousCertEnv;
}
const upstreamSigningConfig = parseYaml(await readFile(resolve("electron-builder.windows-signing.yml"), "utf8"));
const upstreamSignExts = Array.isArray(upstreamSigningConfig?.win?.signExts) ? upstreamSigningConfig.win.signExts : [];
assert.ok(upstreamSignExts.length > 0);
assert.equal(builderConfig.forceCodeSigning, true);
assert.equal(builderConfig.win?.verifyUpdateCodeSignature, true);
assert.deepEqual(builderConfig.win?.signExts, [".dll", ".node"]);
for (const ext of upstreamSignExts) {
  assert.ok(builderConfig.win?.signExts?.includes(ext), `Missing upstream win.signExts entry: ${String(ext)}`);
}
assert.deepEqual(builderConfig.win?.signtoolOptions?.publisherName, ["KovaForge"]);
assert.deepEqual(builderConfig.win?.signtoolOptions?.signingHashAlgorithms, ["sha256"]);
assert.equal(builderConfig.win?.signtoolOptions?.certificateSha1, testCert.fingerprint.replaceAll(":", ""));
assert.equal(builderConfig.extraMetadata?.kovaForgeSignerSha256, testCert.fingerprint256.replaceAll(":", ""));
builderConfig.beforePack?.({ electronPlatformName: "win32" });
assert.throws(() => builderConfig.beforePack?.({ electronPlatformName: "linux" }), /Windows only/);

const validThumbprint = testCert.fingerprint.replaceAll(":", "").toUpperCase();
assert.equal(parseThumbprint(testCert.fingerprint.toLowerCase()), validThumbprint);
assert.throws(() => parseThumbprint("not-a-thumbprint"), /Invalid Windows certificate SHA-1 thumbprint/);
const trustCommand = buildCurrentUserTrustCheckCommand(validThumbprint);
assert.ok(trustCommand.includes(`Cert:\\CurrentUser\\Root\\${validThumbprint}`));
assert.ok(trustCommand.includes(`Cert:\\CurrentUser\\My\\${validThumbprint}`));
assert.deepEqual(
  parseCurrentUserCertificateContext('{"trustedInCurrentUserRoot":true,"hasPrivateKeyInCurrentUserMy":false}'),
  { trustedInCurrentUserRoot: true, hasPrivateKeyInCurrentUserMy: false },
);
assert.throws(() => parseCurrentUserCertificateContext("{"), /Invalid Windows certificate trust output/);
assert.throws(
  () => parseCurrentUserCertificateContext('{"trustedInCurrentUserRoot":"yes","hasPrivateKeyInCurrentUserMy":false}'),
  /Unexpected Windows certificate trust output/,
);
assertDesktopTrustContext({ trustedInCurrentUserRoot: true, hasPrivateKeyInCurrentUserMy: false }, validThumbprint);
assert.throws(
  () =>
    assertDesktopTrustContext({ trustedInCurrentUserRoot: false, hasPrivateKeyInCurrentUserMy: true }, validThumbprint),
  /signing account/,
);
assert.throws(
  () =>
    assertDesktopTrustContext({ trustedInCurrentUserRoot: true, hasPrivateKeyInCurrentUserMy: true }, validThumbprint),
  /signing account/,
);
assert.throws(
  () =>
    assertDesktopTrustContext(
      { trustedInCurrentUserRoot: false, hasPrivateKeyInCurrentUserMy: false },
      validThumbprint,
    ),
  /Cert:\\CurrentUser\\Root/,
);

assert.deepEqual(parseWindowsPidList(""), []);
assert.deepEqual(parseWindowsPidList("null"), []);
assert.deepEqual(parseWindowsPidList("[]"), []);
assert.deepEqual(parseWindowsPidList("42"), [42]);
assert.deepEqual(parseWindowsPidList("[42, 99, 42]"), [42, 99]);
assert.throws(() => parseWindowsPidList("[0]"), /Unexpected Windows PID value/);
assert.throws(() => parseWindowsPidList("not-json"), /Invalid Windows PID list output/);

{
  let closeCalls = 0;
  let forceCalls = 0;
  const emptyResult = await stopPreviousWindowsProcess({
    listPids: async () => [],
    requestClose: async () => {
      closeCalls += 1;
    },
    forceStop: async () => {
      forceCalls += 1;
    },
    sleep: async () => {},
    now: () => 0,
  });
  assert.deepEqual(emptyResult, { initialPids: [], forcedPids: [], remainingPids: [] });
  assert.equal(closeCalls, 0);
  assert.equal(forceCalls, 0);
}

{
  let clock = 0;
  let closePids: number[] = [];
  let forceCalls = 0;
  let polls = 0;
  const cleanResult = await stopPreviousWindowsProcess({
    listPids: async () => {
      polls += 1;
      return polls <= 2 ? [101, 102] : [];
    },
    requestClose: async (pids) => {
      closePids = [...pids];
    },
    forceStop: async () => {
      forceCalls += 1;
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    graceTimeoutMs: 8_000,
    pollIntervalMs: 250,
  });
  assert.deepEqual(closePids, [101, 102]);
  assert.equal(forceCalls, 0);
  assert.deepEqual(cleanResult, { initialPids: [101, 102], forcedPids: [], remainingPids: [] });
}

{
  let clock = 0;
  let forced = false;
  let forcedPids: number[] = [];
  const escalatedResult = await stopPreviousWindowsProcess({
    listPids: async () => (forced ? [] : [201, 202]),
    requestClose: async () => {},
    forceStop: async (pids) => {
      forced = true;
      forcedPids = [...pids];
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    graceTimeoutMs: 5_000,
    forceTimeoutMs: 2_000,
    pollIntervalMs: 500,
  });
  assert.equal(clock, 5_000);
  assert.deepEqual(forcedPids, [201, 202]);
  assert.deepEqual(escalatedResult, { initialPids: [201, 202], forcedPids: [201, 202], remainingPids: [] });
}

{
  let clock = 0;
  await assert.rejects(
    stopPreviousWindowsProcess({
      listPids: async () => [301],
      requestClose: async () => {},
      forceStop: async () => {},
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      graceTimeoutMs: 1_000,
      forceTimeoutMs: 1_000,
      pollIntervalMs: 250,
    }),
    /refusing to launch the upgraded binary/,
  );
}

await assert.rejects(
  stopPreviousWindowsProcess({
    listPids: async () => [],
    requestClose: async () => {},
    forceStop: async () => {},
    sleep: async () => {},
    now: () => 0,
    graceTimeoutMs: -1,
  }),
  /Invalid graceTimeoutMs/,
);

await writeFile(
  join(output, "report.json"),
  JSON.stringify(
    {
      requests,
      badFeeds: badFeeds.length,
      strippedPublisherDownloadRejected: true,
      removedConfigDownloadRejected: true,
      freshDownloadCount,
      startBoundaryVerified: true,
      unsignedCacheRejected: true,
      wrongSignerCacheRejected: true,
      retryWithoutRestart: true,
      shutdownOnRejection: false,
      simulatedLaunchOnly: true,
      noLaunchFallback: true,
      missingVersionRejected: true,
      signatureFixtures: true,
      certificatePolicyFixtures: true,
      builderSignExtsVerified: true,
      desktopTrustContextFixtures: true,
      cleanProcessExitFixtures: true,
      liveWindowsSigning: false,
    },
    null,
    2,
  ),
);
