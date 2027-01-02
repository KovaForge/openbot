// @vitest-environment node

import { EventEmitter } from "node:events";
import { Effect } from "effect";
import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import { BrowserCdpEngine } from "./browser-cdp";

const nextTask = () => new Promise<void>((resolve) => setImmediate(resolve));

function createTab() {
  let attached = false;
  let destroyed = false;
  const pageDebugger = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: vi.fn(() => {
      attached = true;
    }),
    detach: vi.fn(() => {
      attached = false;
      pageDebugger.emit("detach", {}, "target closed");
    }),
    sendCommand: vi.fn(() => Promise.resolve({})),
  });
  const contents = Object.assign(new EventEmitter(), {
    id: 1,
    debugger: pageDebugger,
    isDestroyed: () => destroyed,
    isCrashed: () => false,
  });
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: a fake tab with only the parts these paths read
  const engine = new BrowserCdpEngine(contents as unknown as WebContents);
  const message = (method: string, params: { sessionId?: string; type?: string; message?: string }) =>
    pageDebugger.emit("message", {}, method, params, "");
  return {
    engine,
    pageDebugger,
    openDialog: () => message("Page.javascriptDialogOpening", { type: "alert", message: "Hello" }),
    closeDialog: () => message("Page.javascriptDialogClosed", {}),
    duringDetachedFromTarget(action: () => void) {
      pageDebugger.once("message", () => {
        action();
        expect(pageDebugger.detach).not.toHaveBeenCalled();
      });
      message("Target.detachedFromTarget", { sessionId: "frame-session" });
    },
    destroy: () => {
      destroyed = true;
    },
  };
}

type Tab = ReturnType<typeof createTab>;

const attachAndKeep = (tab: Tab) =>
  Effect.runPromise(tab.engine.setLocation({ latitude: 0, longitude: 0, accuracyMeters: 1 }));

const paths: Array<{ name: string; prepare: (tab: Tab) => Promise<void>; run: (tab: Tab) => void }> = [
  {
    name: "released dialogs",
    prepare: async (tab) => {
      await attachAndKeep(tab);
      tab.openDialog();
    },
    run: (tab) => tab.engine.releaseDialogs(),
  },
  {
    name: "a dialog after release",
    prepare: async (tab) => {
      await attachAndKeep(tab);
      tab.engine.releaseDialogs();
    },
    run: (tab) => tab.openDialog(),
  },
  {
    name: "a closed dialog",
    prepare: async (tab) => {
      await Effect.runPromise(tab.engine.pageAnswers());
      tab.openDialog();
    },
    run: (tab) => tab.closeDialog(),
  },
  {
    name: "cancelled commands",
    prepare: attachAndKeep,
    run: (tab) => {
      tab.engine.cancelPendingCommands();
    },
  },
  {
    name: "tab close",
    prepare: attachAndKeep,
    run: (tab) => {
      void Effect.runPromise(tab.engine.destroy());
    },
  },
];

describe("debugger detach", () => {
  it.each(paths)("detaches in the next task for $name", async ({ prepare, run }) => {
    const tab = createTab();
    await prepare(tab);

    tab.duringDetachedFromTarget(() => run(tab));
    await nextTask();
    await nextTask();

    expect(tab.pageDebugger.detach).toHaveBeenCalledTimes(1);
  });

  it.each(paths)("does nothing for $name when the tab is gone", async ({ prepare, run }) => {
    const tab = createTab();
    await prepare(tab);

    tab.duringDetachedFromTarget(() => run(tab));
    tab.destroy();
    await nextTask();
    await nextTask();

    expect(tab.pageDebugger.detach).not.toHaveBeenCalled();
  });

  it("attaches again after a pending detach, not before it", async () => {
    const tab = createTab();
    await attachAndKeep(tab);

    tab.engine.cancelPendingCommands();
    await Effect.runPromise(tab.engine.setFrozen(true));

    expect(tab.pageDebugger.detach).toHaveBeenCalledTimes(1);
    expect(tab.pageDebugger.attach.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      tab.pageDebugger.detach.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(tab.pageDebugger.isAttached()).toBe(true);
  });

  it.each([
    { name: "freezing", wait: (tab: Tab) => tab.engine.setFrozen(true) },
    { name: "a page check", wait: (tab: Tab) => tab.engine.pageAnswers().pipe(Effect.asVoid) },
  ])("does not attach again for $name when the tab closes during a pending detach", async ({ wait }) => {
    const tab = createTab();
    await attachAndKeep(tab);

    tab.engine.cancelPendingCommands();
    const waiting = Effect.runPromise(wait(tab));
    await Effect.runPromise(tab.engine.destroy());
    await waiting;

    expect(tab.pageDebugger.attach).toHaveBeenCalledTimes(1);
    expect(tab.pageDebugger.isAttached()).toBe(false);
  });
});
