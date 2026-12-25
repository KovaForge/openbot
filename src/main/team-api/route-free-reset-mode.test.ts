import { mkdtempSync, rmSync } from "node:fs";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_FREE_RESET_MODE_SETTINGS,
  decodeFreeResetModeStatus,
  type FreeResetModeSettings,
  type FreeResetModeStatus,
  type TeamMemberSummary,
} from "@openbot/contracts/ipc";
import {
  FREE_RESET_MODE_CAPABILITY,
  FREE_RESET_MODE_ROUTES,
} from "@openbot/contracts/team-protocol/free-reset-mode-v1";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { FreeResetModePreferenceStore } from "../free-reset-mode-preference-store";
import { routeFreeResetMode } from "./route-free-reset-mode";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openbot-free-reset-route-"));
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

describe("FreeResetModePreferenceStore and routeFreeResetMode", () => {
  it("defaults both settings to true and persists updates across reloads", async () => {
    const path = join(makeTempDir(), "settings.json");
    const store = new FreeResetModePreferenceStore(path);
    await Effect.runPromise(store.load());
    expect(store.get()).toEqual(DEFAULT_FREE_RESET_MODE_SETTINGS);
    expect(store.overrideMixedModelFamilies()).toBe(true);
    expect(store.autoScheduleCrossModelReview()).toBe(true);
    expect(store.excludedAgentIds()).toEqual([]);

    await Effect.runPromise(
      store.set({
        overrideMixedModelFamilies: false,
        autoScheduleCrossModelReview: true,
        excludedAgentIds: [" opus-1 ", "opus-1", "neon-2"],
      }),
    );
    const reloaded = new FreeResetModePreferenceStore(path);
    await Effect.runPromise(reloaded.load());
    expect(reloaded.get()).toEqual({
      overrideMixedModelFamilies: false,
      autoScheduleCrossModelReview: true,
      excludedAgentIds: ["opus-1", "neon-2"],
    });

    await Effect.runPromise(reloaded.setExcludedAgentIds(["opus-1"]));
    expect(reloaded.excludedAgentIds()).toEqual(["opus-1"]);
  });

  it("gates Team API routes on capability and admin role and validates payloads", async () => {
    const path = join(makeTempDir(), "settings.json");
    const store = new FreeResetModePreferenceStore(path);
    await Effect.runPromise(store.load());
    let active = true;
    let phase: "idle" | "active" | "restoring" = "active";

    const status = (): FreeResetModeStatus => ({
      settings: store.get(),
      active,
      phase,
      family: active ? "google" : null,
      startedAt: active ? "2026-12-26T05:00:00.000Z" : null,
      until: active ? "2026-12-27T07:42:00.000Z" : null,
      damaged: false,
      agentCount: active ? 4 : 0,
      problemCount: 0,
      note: null,
    });

    const admin = {
      freeResetMode: {
        status,
        update: (settings: FreeResetModeSettings) => store.set(settings).pipe(Effect.map(status)),
        stop: () =>
          Effect.sync(() => {
            active = false;
            phase = "idle";
            return status();
          }),
      },
    };

    const call = async (
      pathname: string,
      opts: { role?: "owner" | "admin" | "member"; caps?: string[]; body?: unknown; method?: string } = {},
    ) => {
      const captured: { status: number; payload: unknown } = { status: 0, payload: undefined };
      const outcome = await routeFreeResetMode(
        {
          method: opts.method ?? "POST",
          url: new URL(`http://team.local${pathname}`),
          capabilities: new Set(opts.caps ?? [FREE_RESET_MODE_CAPABILITY]),
          member: member(opts.role ?? "admin"),
          request: makeRequest(pathname, opts.method ?? "POST", opts.body ?? {}),
          json: (statusCode, payload) => {
            captured.status = statusCode;
            captured.payload = payload;
            return "handled";
          },
        },
        admin,
      );
      return { outcome, captured };
    };

    expect((await call("/v1/admin/host/other")).outcome).toBe("unmatched");
    expect((await call(FREE_RESET_MODE_ROUTES.status, { method: "GET" })).outcome).toBe("unmatched");

    await expect(call(FREE_RESET_MODE_ROUTES.status, { caps: [] })).rejects.toThrow();
    await expect(call(FREE_RESET_MODE_ROUTES.status, { role: "member" })).rejects.toThrow();

    const readRes = await call(FREE_RESET_MODE_ROUTES.status);
    expect(readRes.outcome).toBe("handled");
    expect(decodeFreeResetModeStatus(readRes.captured.payload)).toMatchObject({
      active: true,
      family: "google",
      settings: { overrideMixedModelFamilies: true, autoScheduleCrossModelReview: true, excludedAgentIds: [] },
    });

    await expect(
      call(FREE_RESET_MODE_ROUTES.update, { body: { overrideMixedModelFamilies: "yes" } }),
    ).rejects.toThrow();
    await expect(
      call(FREE_RESET_MODE_ROUTES.update, {
        body: {
          overrideMixedModelFamilies: true,
          autoScheduleCrossModelReview: true,
          excludedAgentIds: [""],
        },
      }),
    ).rejects.toThrow();

    const updateRes = await call(FREE_RESET_MODE_ROUTES.update, {
      body: {
        overrideMixedModelFamilies: false,
        autoScheduleCrossModelReview: false,
        excludedAgentIds: ["opus-reserve", "neon-reserve"],
      },
    });
    expect(decodeFreeResetModeStatus(updateRes.captured.payload).settings).toEqual({
      overrideMixedModelFamilies: false,
      autoScheduleCrossModelReview: false,
      excludedAgentIds: ["opus-reserve", "neon-reserve"],
    });

    // Omitting excludedAgentIds preserves existing exclusions for older clients.
    const legacyUpdateRes = await call(FREE_RESET_MODE_ROUTES.update, {
      body: { overrideMixedModelFamilies: true, autoScheduleCrossModelReview: false },
    });
    expect(decodeFreeResetModeStatus(legacyUpdateRes.captured.payload).settings).toEqual({
      overrideMixedModelFamilies: true,
      autoScheduleCrossModelReview: false,
      excludedAgentIds: ["opus-reserve", "neon-reserve"],
    });

    const stopRes = await call(FREE_RESET_MODE_ROUTES.stop);
    expect(decodeFreeResetModeStatus(stopRes.captured.payload)).toMatchObject({
      active: false,
      phase: "idle",
      family: null,
    });
  });
});
