// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { NotificationPreferenceStore } from "./notification-preference-store";

describe("NotificationPreferenceStore", () => {
  it("turns Board notifications on for an older file and keeps them off after a change", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-notification-preference-"));
    const path = join(root, "notifications.json");
    await writeFile(path, JSON.stringify({ version: 1, desktopNotifications: true, messagePreview: false }));
    const store = new NotificationPreferenceStore(path);
    await Effect.runPromise(store.load());
    expect(store.get().boardNotifications).toBe(true);
    await Effect.runPromise(store.set({ ...store.get(), boardNotifications: false }));
    const reloaded = new NotificationPreferenceStore(path);
    await Effect.runPromise(reloaded.load());
    expect(reloaded.get().boardNotifications).toBe(false);
    await rm(root, { recursive: true, force: true });
  });
});
