import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TeamMemberSummary } from "@openbot/contracts/ipc";
import { CLI_SETTINGS_CAPABILITY, CLI_SETTINGS_ROUTES } from "@openbot/contracts/team-protocol/cli-settings-v1";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { CliSettingsPreferenceStore } from "../cli-settings-preference-store";
import { routeCliSettings } from "./route-cli-settings";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openbot-cli-settings-route-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function member(role: "owner" | "admin" | "member"): TeamMemberSummary {
  return {
    id: `m-${role}`,
    username: role,
    email: `${role}@example.com`,
    name: role,
    role,
    createdAt: "2026-12-26T00:00:00.000Z",
    disabled: false,
    avatarUrl: null,
  };
}

function makeRequest(pathname: string, method: string, body: unknown): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.url = pathname;
  request.method = method;
  request.headers = { "content-type": "application/json" };
  request.push(Buffer.from(JSON.stringify(body), "utf8"));
  request.push(null);
  return request;
}

async function loadStore(path: string): Promise<CliSettingsPreferenceStore> {
  const store = new CliSettingsPreferenceStore(path);
  await Effect.runPromise(store.load());
  return store;
}

describe("command line settings switch", () => {
  it("is on by default for a new server and preserves a saved off across a restart", async () => {
    const path = join(makeTempDir(), "settings.json");
    const store = await loadStore(path);
    expect(store.get()).toEqual({ enabled: true });
    await Effect.runPromise(store.set({ enabled: false }));
    expect((await loadStore(path)).get()).toEqual({ enabled: false });
    await Effect.runPromise(store.set({ enabled: true }));
    expect((await loadStore(path)).get()).toEqual({ enabled: true });
  });

  it("is on for an existing server without a saved enabled value", async () => {
    const path = join(makeTempDir(), "settings.json");
    writeFileSync(path, JSON.stringify({ version: 1 }));
    expect((await loadStore(path)).get()).toEqual({ enabled: true });
  });

  it("stays off when the saved value is unreadable or invalid", async () => {
    const dir = makeTempDir();
    const corrupt = join(dir, "corrupt.json");
    writeFileSync(corrupt, "{not json");
    expect((await loadStore(corrupt)).get()).toEqual({ enabled: false });

    const wrongVersion = join(dir, "wrong-version.json");
    writeFileSync(wrongVersion, JSON.stringify({ version: 2, enabled: true }));
    expect((await loadStore(wrongVersion)).get()).toEqual({ enabled: false });

    const badValue = join(dir, "bad-value.json");
    writeFileSync(badValue, JSON.stringify({ version: 1, enabled: "yes" }));
    expect((await loadStore(badValue)).get()).toEqual({ enabled: false });

    const unreadable = join(dir, "unreadable.json");
    mkdirSync(unreadable);
    expect((await loadStore(unreadable)).get()).toEqual({ enabled: false });
  });

  it("lets only an owner or admin with the capability change it", async () => {
    const store = await loadStore(join(makeTempDir(), "settings.json"));
    await Effect.runPromise(store.set({ enabled: false }));
    const call = async (
      pathname: string,
      options: { role?: "owner" | "admin" | "member"; capabilities?: string[]; body?: unknown } = {},
    ) => {
      let payload: unknown;
      await routeCliSettings(
        {
          method: "POST",
          url: new URL(`http://team.local${pathname}`),
          capabilities: new Set(options.capabilities ?? [CLI_SETTINGS_CAPABILITY]),
          member: member(options.role ?? "admin"),
          request: makeRequest(pathname, "POST", options.body ?? {}),
          json: (_status, value) => {
            payload = value;
            return "handled";
          },
        },
        { cliSettings: store },
      );
      return payload;
    };

    const body = { enabled: true };
    await expect(call(CLI_SETTINGS_ROUTES.update, { role: "member", body })).rejects.toThrow();
    await expect(call(CLI_SETTINGS_ROUTES.update, { capabilities: [], body })).rejects.toThrow();
    await expect(call(CLI_SETTINGS_ROUTES.update, { body: { enabled: "yes" } })).rejects.toThrow();
    expect(store.get()).toEqual({ enabled: false });
    expect(await call(CLI_SETTINGS_ROUTES.update, { role: "owner", body })).toEqual(body);
    expect(await call(CLI_SETTINGS_ROUTES.settings)).toEqual(body);
  });
});
