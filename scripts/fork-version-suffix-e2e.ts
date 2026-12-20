import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodeHostUpdateStatus } from "../packages/contracts/src/ipc-host-update";
import { formatDisplayVersion, isValidVersionSuffix } from "../packages/contracts/src/release-version";
import { HOST_UPDATE_CODECS, HOST_UPDATE_ROUTES } from "../packages/contracts/src/team-protocol/host-update-v1";
import { resolveForkVersionSuffix } from "./fork-version-suffix";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

const tempDir = mkdtempSync(join(tmpdir(), "openbot-fork-version-"));
try {
  git(tempDir, "init", "-b", "main");
  writeFileSync(join(tempDir, "package.json"), JSON.stringify({ version: "0.92.0" }));
  git(tempDir, "add", "package.json");
  git(tempDir, "commit", "-m", "upstream base");
  git(tempDir, "tag", "v0.92.0");

  assert.equal(resolveForkVersionSuffix({ cwd: tempDir, env: {} }), "");

  git(tempDir, "checkout", "-b", "fork-main", "v0.92.0");
  writeFileSync(join(tempDir, "fork.txt"), "one\n");
  git(tempDir, "add", "fork.txt");
  git(tempDir, "commit", "-m", "fork commit before merge");

  git(tempDir, "checkout", "main");
  writeFileSync(join(tempDir, "package.json"), JSON.stringify({ version: "0.93.0" }));
  git(tempDir, "add", "package.json");
  git(tempDir, "commit", "-m", "upstream 0.93.0");
  git(tempDir, "tag", "v0.93.0");

  git(tempDir, "checkout", "fork-main");
  git(tempDir, "merge", "--no-ff", "v0.93.0", "-m", "chore: merge upstream v0.93.0");
  assert.equal(resolveForkVersionSuffix({ cwd: tempDir, env: {} }), "+kovaforge.1");

  writeFileSync(join(tempDir, "fork.txt"), "two\n");
  git(tempDir, "add", "fork.txt");
  git(tempDir, "commit", "-m", "fork fix 1");
  assert.equal(resolveForkVersionSuffix({ cwd: tempDir, env: {} }), "+kovaforge.2");

  assert.equal(
    resolveForkVersionSuffix({ cwd: tempDir, env: { OPENBOT_FORK_VERSION_SUFFIX: "+kovaforge.99" } }),
    "+kovaforge.99",
  );
  assert.equal(resolveForkVersionSuffix({ cwd: tempDir, env: { OPENBOT_FORK_VERSION_SUFFIX: "" } }), "");
  assert.throws(() => resolveForkVersionSuffix({ cwd: tempDir, env: { OPENBOT_FORK_VERSION_SUFFIX: "bad" } }));

  const repoSuffix = resolveForkVersionSuffix({ cwd: process.cwd(), env: {} });
  assert.ok(isValidVersionSuffix(repoSuffix), `Expected valid suffix on fork repo, got: ${repoSuffix}`);

  assert.equal(formatDisplayVersion("0.92.0", "+kovaforge.6"), "0.92.0+kovaforge.6");
  assert.equal(formatDisplayVersion("0.92.0+kovaforge.6", "+kovaforge.6"), "0.92.0+kovaforge.6");
  assert.equal(formatDisplayVersion("0.92.0", ""), "0.92.0");
  assert.equal(formatDisplayVersion("0.92.0", "invalid"), "0.92.0");

  const statusRoute = HOST_UPDATE_CODECS.get(HOST_UPDATE_ROUTES.status);
  assert.ok(statusRoute);
  const wirePayload = {
    phase: "unsupported",
    currentVersion: "0.92.0",
    versionSuffix: "+kovaforge.6",
    availableVersion: null,
    progress: null,
    errorCode: null,
    remoteUpdates: "disabled",
    autoDownload: false,
    autoInstall: false,
    restart: null,
  };
  const wireDecoded = statusRoute.response(200, wirePayload);
  const hostDecoded = decodeHostUpdateStatus(wireDecoded);
  assert.equal(hostDecoded.currentVersion, "0.92.0");
  assert.equal(hostDecoded.versionSuffix, "+kovaforge.6");

  const { versionSuffix: _, ...stockPayload } = wirePayload;
  const stockDecoded = decodeHostUpdateStatus(statusRoute.response(200, stockPayload));
  assert.equal(stockDecoded.versionSuffix, undefined);

  assert.throws(() => decodeHostUpdateStatus({ ...wirePayload, versionSuffix: "not-a-suffix" }));

  const outDir = resolve(process.cwd(), ".openbot-build");
  mkdirSync(outDir, { recursive: true });
  const report = { passed: true, repoSuffix, checkedAt: new Date().toISOString() };
  writeFileSync(join(outDir, "fork-version-suffix-e2e.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`fork-version-suffix-e2e passed (${repoSuffix})\n`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
