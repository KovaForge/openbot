import { CONFIG_SYNC_ERRORS, type ConfigSyncError } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Schema } from "effect";
import {
  CONFIG_SYNC_AREA,
  CONFIG_SYNC_FORMAT,
  CONFIG_SYNC_MANIFEST,
  type ConfigSnapshot,
} from "./config-sync-snapshot";
import type { ConfigSyncTarget } from "./config-sync-target";
import { GITHUB_REQUEST_TIMEOUT_MS, type GitHubFetch } from "./github-device-flow";

const API = "https://api.github.com";
const ATTEMPTS = 3;
const MANAGED_PATH = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.json$/u;
const COMMIT_MESSAGE = "Update OpenBot settings snapshot";

export class ConfigSyncFailure extends Schema.TaggedError<ConfigSyncFailure>()("ConfigSyncFailure", {
  code: Schema.Literals(CONFIG_SYNC_ERRORS),
}) {}

function fail(code: ConfigSyncError): never {
  throw new ConfigSyncFailure({ code });
}

export interface ConfigSyncGitHubOptions {
  fetch: GitHubFetch;
  token: (fullName: string) => Promise<string | null>;
  apiUrl?: string;
}

export interface ConfigSyncGuard {
  current: () => boolean;
  pin: (repositoryId: number) => Promise<void>;
}

export interface ConfigSyncPush {
  repositoryId: number;
  commit: string | null;
  fileCount: number;
}

interface Verified {
  token: string;
  repositoryId: number;
  branch: string;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function managedPath(target: ConfigSyncTarget, file: string): string {
  return `${target.folder}/${CONFIG_SYNC_AREA}/${file}`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export class ConfigSyncGitHub {
  readonly #options: ConfigSyncGitHubOptions;

  constructor(options: ConfigSyncGitHubOptions) {
    this.#options = options;
  }

  async #call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await this.#options.fetch(`${this.#options.apiUrl ?? API}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "User-Agent": "OpenBot",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
      });
    } catch {
      return fail("unreachable");
    }
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed };
  }

  async #ok(token: string, method: string, path: string, body?: unknown): Promise<unknown> {
    const answer = await this.#call(token, method, path, body);
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    if (answer.status === 401) return fail("not-connected");
    if (answer.status === 403 || answer.status === 404) return fail("no-access");
    if (answer.status >= 500) return fail("unreachable");
    return fail("failed");
  }

  async verify(target: ConfigSyncTarget, pinned: number | null): Promise<Verified> {
    const token = await this.#options.token(target.fullName);
    if (!token) return fail("not-connected");
    const repository = await this.#ok(token, "GET", `/repos/${target.owner}/${target.repository}`);
    if (!isDynamicRecord(repository)) return fail("failed");
    const id = repository.id;
    const fullName = text(repository.full_name);
    if (typeof id !== "number" || !Number.isSafeInteger(id) || fullName === null) return fail("failed");
    if (fullName.toLowerCase() !== target.fullName.toLowerCase()) return fail("repository-changed");
    if (repository.private !== true || repository.visibility !== "private") return fail("not-private");
    if (repository.archived === true) return fail("no-access");
    if (
      isDynamicRecord(repository.permissions) &&
      repository.permissions.pull === true &&
      repository.permissions.push === false
    )
      return fail("no-access");
    if (pinned !== null && pinned !== id) return fail("repository-changed");
    const branch = target.branch ?? text(repository.default_branch);
    if (!branch) return fail("invalid-target");
    return { token, repositoryId: id, branch };
  }

  async #previousFiles(verified: Verified, target: ConfigSyncTarget, head: string): Promise<string[] | null> {
    const path = encodePath(managedPath(target, CONFIG_SYNC_MANIFEST));
    const { token } = verified;
    const answer = await this.#call(
      token,
      "GET",
      `/repos/${target.fullName}/contents/${path}?ref=${encodeURIComponent(head)}`,
    );
    if (answer.status === 404) return null;
    if (answer.status === 401) return fail("not-connected");
    if (answer.status === 403) return fail("no-access");
    if (answer.status >= 500) return fail("unreachable");
    if (answer.status !== 200 || !isDynamicRecord(answer.body)) return fail("failed");
    const encoded = text(answer.body.content);
    if (answer.body.encoding !== "base64" || !encoded) return null;
    try {
      const parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
      if (!isDynamicRecord(parsed) || parsed.format !== CONFIG_SYNC_FORMAT || !Array.isArray(parsed.files)) return null;
      return parsed.files.flatMap((entry) =>
        isDynamicRecord(entry) && typeof entry.path === "string" && MANAGED_PATH.test(entry.path) ? [entry.path] : [],
      );
    } catch {
      return null;
    }
  }

  async push(
    target: ConfigSyncTarget,
    initial: number | null,
    snapshot: ConfigSnapshot,
    guard: ConfigSyncGuard,
  ): Promise<ConfigSyncPush | null> {
    let pinned = initial;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      if (!guard.current()) return null;
      const verified = await this.verify(target, pinned);
      const { token, repositoryId, branch } = verified;
      if (pinned === null) {
        await guard.pin(repositoryId);
        pinned = repositoryId;
      }
      const base = `/repos/${target.fullName}`;
      const ref = await this.#call(token, "GET", `${base}/git/ref/heads/${encodePath(branch)}`);
      if (ref.status === 404 || ref.status === 409) return fail("invalid-target");
      if (ref.status === 401) return fail("not-connected");
      if (ref.status === 403) return fail("no-access");
      if (ref.status >= 500) return fail("unreachable");
      const head = isDynamicRecord(ref.body) && isDynamicRecord(ref.body.object) ? text(ref.body.object.sha) : null;
      if (ref.status !== 200 || !head) return fail("failed");
      const commit = await this.#ok(token, "GET", `${base}/git/commits/${head}`);
      const baseTree = isDynamicRecord(commit) && isDynamicRecord(commit.tree) ? text(commit.tree.sha) : null;
      if (!baseTree) return fail("failed");

      const previous = (await this.#previousFiles(verified, target, head)) ?? [];
      const next = new Set(snapshot.files.map((file) => file.path));
      const entries = [
        ...snapshot.files.map((file) => ({
          path: managedPath(target, file.path),
          mode: "100644",
          type: "blob",
          content: file.content,
        })),
        ...previous
          .filter((path) => !next.has(path))
          .map((path) => ({ path: managedPath(target, path), mode: "100644", type: "blob", sha: null })),
      ];
      if (!guard.current()) return null;
      const tree = await this.#ok(token, "POST", `${base}/git/trees`, { base_tree: baseTree, tree: entries });
      const treeSha = isDynamicRecord(tree) ? text(tree.sha) : null;
      if (!treeSha) return fail("failed");
      if (treeSha === baseTree) return { repositoryId, commit: null, fileCount: snapshot.files.length };

      if (!guard.current()) return null;
      const created = await this.#ok(token, "POST", `${base}/git/commits`, {
        message: COMMIT_MESSAGE,
        tree: treeSha,
        parents: [head],
      });
      const commitSha = isDynamicRecord(created) ? text(created.sha) : null;
      if (!commitSha) return fail("failed");
      if (!guard.current()) return null;
      const moved = await this.#call(token, "PATCH", `${base}/git/refs/heads/${encodePath(branch)}`, {
        sha: commitSha,
        force: false,
      });
      if (moved.status >= 200 && moved.status < 300)
        return { repositoryId, commit: commitSha, fileCount: snapshot.files.length };
      if (moved.status === 422 || moved.status === 409) {
        if (attempt === ATTEMPTS) return fail("conflict");
        continue;
      }
      if (moved.status === 401) return fail("not-connected");
      if (moved.status === 403 || moved.status === 404) return fail("no-access");
      if (moved.status >= 500) return fail("unreachable");
      return fail("failed");
    }
    return fail("conflict");
  }
}
