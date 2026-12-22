export const MAX_WORKSPACE_AUTO_REFRESHES = 2;

export interface WorkspaceLoadTarget {
  serverId: string;
  sequence: number | undefined;
}

export interface WorkspaceSyncSnapshot {
  ready: boolean;
  loading: boolean;
  phase: "connecting" | "waiting" | "cooldown" | "online" | "suspended";
  hasContent: boolean;
  loadedSequence: number | undefined;
  serverId: string;
  targetSequence: number | undefined;
  inFlightSequence: number | undefined;
}

function targetKey(serverId: string, sequence: number | undefined): string {
  return `${serverId}\0${sequence === undefined ? "none" : String(sequence)}`;
}

export function createWorkspaceLoadCoordinator(maxAutoRefreshes = MAX_WORKSPACE_AUTO_REFRESHES) {
  let generation = 0;
  let activeGeneration: number | undefined;
  let activeRuns = 0;
  let loadingSequence: number | undefined;
  let autoRefresh: { key: string; count: number } | undefined;

  function consumeAutoRefresh(target: WorkspaceLoadTarget): boolean {
    const key = targetKey(target.serverId, target.sequence);
    if (autoRefresh?.key === key) {
      if (autoRefresh.count >= maxAutoRefreshes) return false;
      autoRefresh = { key, count: autoRefresh.count + 1 };
      return true;
    }
    autoRefresh = { key, count: 1 };
    return true;
  }

  return {
    nextGeneration(): number {
      generation += 1;
      return generation;
    },
    invalidate(): void {
      generation += 1;
    },
    currentGeneration(): number {
      return generation;
    },
    beginLoading(loadGeneration: number): void {
      activeGeneration = loadGeneration;
    },
    finishLoading(loadGeneration: number): boolean {
      if (activeGeneration !== loadGeneration) return false;
      activeGeneration = undefined;
      return true;
    },
    hasActiveLoad(): boolean {
      return activeGeneration !== undefined;
    },
    beginRun(): void {
      activeRuns += 1;
    },
    endRun(): void {
      activeRuns = Math.max(0, activeRuns - 1);
    },
    isRunning(): boolean {
      return activeRuns > 0;
    },
    setLoadingSequence(sequence: number | undefined): void {
      loadingSequence = sequence;
    },
    getLoadingSequence(): number | undefined {
      return loadingSequence;
    },
    resetAutoRefresh(): void {
      autoRefresh = undefined;
    },
    consumeAutoRefresh,
    shouldAutoRefresh(snapshot: WorkspaceSyncSnapshot): boolean {
      if (!snapshot.ready || snapshot.loading || activeRuns > 0 || snapshot.phase !== "online") return false;
      if (snapshot.hasContent && snapshot.loadedSequence === snapshot.targetSequence) {
        autoRefresh = undefined;
        return false;
      }
      if (snapshot.targetSequence !== undefined && snapshot.targetSequence === snapshot.inFlightSequence) return false;
      return consumeAutoRefresh({ serverId: snapshot.serverId, sequence: snapshot.targetSequence });
    },
  };
}
