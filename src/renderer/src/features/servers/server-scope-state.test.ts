import { createRemoteConnectionRecovery, type RemoteRecoveryStatus } from "@openbot/team-client/remote-recovery";
import { describe, expect, it } from "vitest";
import { createWorkspaceLoadCoordinator, MAX_WORKSPACE_AUTO_REFRESHES } from "./server-scope-state";

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

interface HarnessOptions {
  initialSequence: number | undefined;
  readRemote: (sequence: number | undefined, callIndex: number) => Promise<void>;
}

function createScopeHarness(options: HarnessOptions) {
  const coordinator = createWorkspaceLoadCoordinator();
  let serverId = "srv-1";
  let connectionSequence = options.initialSequence;
  let transportReady = true;
  let readCalls = 0;
  let refreshCount = 0;
  const state: {
    hasContent: boolean;
    loading: boolean;
    sequence: number | undefined;
    failed: boolean;
    recovery: RemoteRecoveryStatus;
  } = {
    hasContent: false,
    loading: true,
    sequence: undefined,
    failed: false,
    recovery: { phase: "connecting", attempt: 0, remainingSeconds: 0 },
  };

  const loaded = () =>
    state.hasContent &&
    !state.loading &&
    state.sequence === connectionSequence &&
    state.recovery.phase === "online" &&
    transportReady;

  const runSelfHeal = () => {
    if (
      coordinator.shouldAutoRefresh({
        ready: transportReady,
        loading: state.loading,
        phase: state.recovery.phase,
        hasContent: state.hasContent,
        loadedSequence: state.sequence,
        serverId,
        targetSequence: connectionSequence,
        inFlightSequence: coordinator.getLoadingSequence(),
      })
    ) {
      refreshCount += 1;
      recovery.refresh();
    }
  };

  async function loadWorkspace() {
    coordinator.setLoadingSequence(undefined);
    try {
      const generation = coordinator.nextGeneration();
      const sequence = connectionSequence;
      const isCurrent = () => generation === coordinator.currentGeneration() && sequence === connectionSequence;
      if (!isCurrent() || !transportReady) {
        if (!coordinator.hasActiveLoad()) state.loading = false;
        return;
      }
      coordinator.setLoadingSequence(sequence);
      coordinator.beginLoading(generation);
      state.failed = false;
      state.loading = true;
      try {
        readCalls += 1;
        await options.readRemote(sequence, readCalls);
        if (!isCurrent()) {
          if (
            generation === coordinator.currentGeneration() &&
            transportReady &&
            connectionSequence !== sequence &&
            coordinator.consumeAutoRefresh({ serverId, sequence: connectionSequence })
          ) {
            refreshCount += 1;
            recovery.refresh();
          }
          return;
        }
        coordinator.finishLoading(generation);
        coordinator.resetAutoRefresh();
        state.hasContent = true;
        state.loading = false;
        state.sequence = sequence;
      } finally {
        if (coordinator.finishLoading(generation)) state.loading = false;
      }
    } finally {
      coordinator.setLoadingSequence(undefined);
    }
  }

  const recovery = createRemoteConnectionRecovery(
    () => {
      coordinator.beginRun();
      return Promise.resolve()
        .then(loadWorkspace)
        .finally(() => {
          coordinator.endRun();
        });
    },
    () => {
      state.failed = true;
      state.loading = false;
    },
    (status) => {
      state.recovery = status;
      runSelfHeal();
    },
  );

  return {
    coordinator,
    state,
    loaded,
    readCalls: () => readCalls,
    refreshCount: () => refreshCount,
    setReady(ready: boolean) {
      transportReady = ready;
      if (!ready) coordinator.invalidate();
      recovery.setActive(ready);
      runSelfHeal();
    },
    setSequence(nextSequence: number | undefined) {
      connectionSequence = nextSequence;
      runSelfHeal();
    },
    requestServerLoad(nextSequence: number | undefined) {
      connectionSequence = nextSequence;
      if (nextSequence === undefined || nextSequence !== coordinator.getLoadingSequence()) {
        coordinator.resetAutoRefresh();
        recovery.refresh();
      }
      runSelfHeal();
    },
    setServer(nextServerId: string, nextSequence: number | undefined) {
      serverId = nextServerId;
      connectionSequence = nextSequence;
      runSelfHeal();
    },
    dispose() {
      coordinator.invalidate();
      recovery.dispose();
    },
  };
}

describe("workspace load coordinator", () => {
  it("recovers to loaded() when connectionSequence advances mid-flight", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const harness = createScopeHarness({
      initialSequence: 1,
      readRemote: (_sequence, callIndex) => (callIndex === 1 ? first.promise : second.promise),
    });

    harness.setReady(true);
    await flushMicrotasks();
    expect(harness.readCalls()).toBe(1);
    expect(harness.state.loading).toBe(true);

    harness.setSequence(2);
    first.resolve();
    await flushMicrotasks();

    expect(harness.readCalls()).toBe(2);
    expect(harness.state.loading).toBe(true);
    expect(harness.state.sequence).toBeUndefined();
    expect(harness.loaded()).toBe(false);

    second.resolve();
    await flushMicrotasks();

    expect(harness.state.loading).toBe(false);
    expect(harness.state.sequence).toBe(2);
    expect(harness.state.recovery.phase).toBe("online");
    expect(harness.loaded()).toBe(true);
    expect(harness.refreshCount()).toBe(1);

    harness.dispose();
  });

  it("clears stale loading and reloads cleanly when transportReady flickers false then true mid-load", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const harness = createScopeHarness({
      initialSequence: 1,
      readRemote: (_sequence, callIndex) => (callIndex === 1 ? first.promise : second.promise),
    });

    harness.setReady(true);
    await flushMicrotasks();
    expect(harness.readCalls()).toBe(1);
    expect(harness.state.loading).toBe(true);

    harness.setReady(false);
    harness.setReady(true);
    first.resolve();
    await flushMicrotasks();

    expect(harness.readCalls()).toBe(2);
    expect(harness.state.loading).toBe(true);
    expect(harness.loaded()).toBe(false);

    second.resolve();
    await flushMicrotasks();

    expect(harness.state.loading).toBe(false);
    expect(harness.state.sequence).toBe(1);
    expect(harness.state.recovery.phase).toBe("online");
    expect(harness.loaded()).toBe(true);

    harness.dispose();
  });

  it("clears stale loading when transportReady goes false and stays false until recovery resumes", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const harness = createScopeHarness({
      initialSequence: 3,
      readRemote: (_sequence, callIndex) => (callIndex === 1 ? first.promise : second.promise),
    });

    harness.setReady(true);
    await flushMicrotasks();
    harness.setReady(false);
    first.resolve();
    await flushMicrotasks();

    expect(harness.state.loading).toBe(false);
    expect(harness.state.sequence).toBeUndefined();
    expect(harness.loaded()).toBe(false);

    harness.setReady(true);
    await flushMicrotasks();
    expect(harness.readCalls()).toBe(2);

    second.resolve();
    await flushMicrotasks();
    expect(harness.state.loading).toBe(false);
    expect(harness.state.sequence).toBe(3);
    expect(harness.loaded()).toBe(true);

    harness.dispose();
  });

  it("does not allow a superseded generation to clear a newer load's loading flag", () => {
    const coordinator = createWorkspaceLoadCoordinator();
    const first = coordinator.nextGeneration();
    coordinator.beginLoading(first);

    const second = coordinator.nextGeneration();
    coordinator.beginLoading(second);

    expect(coordinator.finishLoading(first)).toBe(false);
    expect(coordinator.hasActiveLoad()).toBe(true);
    expect(coordinator.finishLoading(second)).toBe(true);
    expect(coordinator.hasActiveLoad()).toBe(false);
  });

  it("caps auto-refresh retries per sequence so repeated early exits cannot spin infinitely", () => {
    const coordinator = createWorkspaceLoadCoordinator();
    let refreshes = 0;

    for (let index = 0; index < MAX_WORKSPACE_AUTO_REFRESHES + 3; index += 1) {
      if (
        coordinator.shouldAutoRefresh({
          ready: true,
          loading: false,
          phase: "online",
          hasContent: false,
          loadedSequence: undefined,
          serverId: "srv-1",
          targetSequence: 5,
          inFlightSequence: undefined,
        })
      ) {
        refreshes += 1;
      }
    }

    expect(refreshes).toBe(MAX_WORKSPACE_AUTO_REFRESHES);

    expect(
      coordinator.shouldAutoRefresh({
        ready: true,
        loading: false,
        phase: "online",
        hasContent: true,
        loadedSequence: 5,
        serverId: "srv-1",
        targetSequence: 5,
        inFlightSequence: undefined,
      }),
    ).toBe(false);

    expect(
      coordinator.shouldAutoRefresh({
        ready: true,
        loading: false,
        phase: "online",
        hasContent: false,
        loadedSequence: 5,
        serverId: "srv-1",
        targetSequence: 6,
        inFlightSequence: undefined,
      }),
    ).toBe(true);
  });

  it("self-heals when recovery settles online with a stale sequence", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const harness = createScopeHarness({
      initialSequence: 1,
      readRemote: (_sequence, callIndex) => (callIndex === 1 ? first.promise : second.promise),
    });

    harness.setReady(true);
    await flushMicrotasks();
    first.resolve();
    await flushMicrotasks();

    expect(harness.loaded()).toBe(true);
    expect(harness.state.sequence).toBe(1);

    harness.setSequence(2);
    await flushMicrotasks();

    expect(harness.readCalls()).toBe(2);
    expect(harness.state.loading).toBe(true);
    expect(harness.loaded()).toBe(false);

    second.resolve();
    await flushMicrotasks();

    expect(harness.state.loading).toBe(false);
    expect(harness.state.sequence).toBe(2);
    expect(harness.state.recovery.phase).toBe("online");
    expect(harness.loaded()).toBe(true);
    expect(harness.refreshCount()).toBe(1);

    harness.dispose();
  });

  it("clears initial loading on early exit when transportReady is false", async () => {
    const harness = createScopeHarness({
      initialSequence: 1,
      readRemote: async () => undefined,
    });

    harness.setReady(true);
    harness.setReady(false);
    await flushMicrotasks();

    expect(harness.state.loading).toBe(false);
    expect(harness.loaded()).toBe(false);

    harness.setReady(true);
    await flushMicrotasks();

    expect(harness.state.loading).toBe(false);
    expect(harness.state.sequence).toBe(1);
    expect(harness.state.recovery.phase).toBe("online");
    expect(harness.loaded()).toBe(true);

    harness.dispose();
  });

  it("does not trigger a duplicate reload when serverLoadRequest coincides with self-heal while online", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const harness = createScopeHarness({
      initialSequence: 1,
      readRemote: (_sequence, callIndex) => (callIndex === 1 ? first.promise : second.promise),
    });

    harness.setReady(true);
    await flushMicrotasks();
    first.resolve();
    await flushMicrotasks();

    expect(harness.loaded()).toBe(true);
    expect(harness.readCalls()).toBe(1);

    harness.requestServerLoad(2);
    expect(harness.coordinator.isRunning()).toBe(true);
    expect(harness.refreshCount()).toBe(0);

    await flushMicrotasks();
    expect(harness.readCalls()).toBe(2);

    second.resolve();
    await flushMicrotasks();

    expect(harness.coordinator.isRunning()).toBe(false);
    expect(harness.readCalls()).toBe(2);
    expect(harness.refreshCount()).toBe(0);
    expect(harness.state.sequence).toBe(2);
    expect(harness.loaded()).toBe(true);

    harness.dispose();
  });

  it("does not trigger a duplicate reload when transportReady resumes with a new sequence while online", async () => {
    const first = createDeferred();
    const second = createDeferred();
    const harness = createScopeHarness({
      initialSequence: 1,
      readRemote: (_sequence, callIndex) => (callIndex === 1 ? first.promise : second.promise),
    });

    harness.setReady(true);
    await flushMicrotasks();
    first.resolve();
    await flushMicrotasks();

    expect(harness.loaded()).toBe(true);
    expect(harness.readCalls()).toBe(1);

    harness.setReady(false);
    harness.setSequence(2);
    harness.setReady(true);
    expect(harness.refreshCount()).toBe(0);

    await flushMicrotasks();
    expect(harness.readCalls()).toBe(2);

    second.resolve();
    await flushMicrotasks();

    expect(harness.coordinator.isRunning()).toBe(false);
    expect(harness.readCalls()).toBe(2);
    expect(harness.refreshCount()).toBe(0);
    expect(harness.state.sequence).toBe(2);
    expect(harness.loaded()).toBe(true);

    harness.dispose();
  });
});
