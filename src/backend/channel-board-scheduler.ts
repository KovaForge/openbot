export const SAME_CHANNEL_GAP_MS = 90 * 60_000;
export const OTHER_CHANNEL_GAP_MS = 30 * 60_000;
export const QUOTA_BUFFER_MS = 5 * 60_000;
export const DUE_BUFFER_MS = 30 * 60_000;
export const AUTO_SCHEDULE_STEP_MS = 5 * 60_000;

export interface BoardScheduleQuotaHold {
  waiting: boolean;
  resetsAt: string | null;
}

export interface BoardScheduleCandidate {
  id: string;
  channelId: string;
  startAt: string | null;
  released: boolean;
  active: boolean;
  waitingForQuota: boolean;
  quotaResetAt: string | null;
}

export interface AutoScheduleParams {
  now: Date;
  channelId: string;
  dueAt: string | null;
  quotaHold: BoardScheduleQuotaHold;
  existing: readonly BoardScheduleCandidate[];
}

interface ScheduleAnchor {
  atMs: number;
  sameChannel: boolean;
}

function ceilToStep(ms: number): number {
  return Math.ceil(ms / AUTO_SCHEDULE_STEP_MS) * AUTO_SCHEDULE_STEP_MS;
}

function parseFiniteMs(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function quotaFloorMs(params: AutoScheduleParams, nowMs: number): number {
  let floorMs = nowMs;
  const holdResetMs = params.quotaHold.waiting ? parseFiniteMs(params.quotaHold.resetsAt) : null;
  if (holdResetMs !== null && holdResetMs > nowMs) {
    floorMs = Math.max(floorMs, ceilToStep(holdResetMs + QUOTA_BUFFER_MS));
  }
  for (const item of params.existing) {
    if (item.channelId !== params.channelId || !item.waitingForQuota) continue;
    const resetMs = parseFiniteMs(item.quotaResetAt);
    if (resetMs !== null && resetMs > nowMs) {
      floorMs = Math.max(floorMs, ceilToStep(resetMs + QUOTA_BUFFER_MS));
    }
  }
  return floorMs;
}

function buildAnchors(params: AutoScheduleParams, nowMs: number): ScheduleAnchor[] {
  const anchors: ScheduleAnchor[] = [];
  for (const item of params.existing) {
    const sameChannel = item.channelId === params.channelId;
    if (item.active) {
      anchors.push({ atMs: nowMs, sameChannel });
      continue;
    }
    if (!item.released) continue;
    const startMs = parseFiniteMs(item.startAt);
    if (startMs !== null) {
      anchors.push({ atMs: startMs, sameChannel });
    }
  }
  return anchors;
}

function findStaggeredSlot(
  floorMs: number,
  nowMs: number,
  anchors: readonly ScheduleAnchor[],
  sameChannelGapMs: number,
  otherChannelGapMs: number,
): number {
  let candidateMs = floorMs;
  for (let step = 0; step <= anchors.length; step += 1) {
    let nextPushMs: number | null = null;
    for (const anchor of anchors) {
      const gapMs = anchor.sameChannel ? sameChannelGapMs : otherChannelGapMs;
      if (Math.abs(candidateMs - anchor.atMs) < gapMs) {
        const pushed = ceilToStep(anchor.atMs + gapMs);
        if (nextPushMs === null || pushed > nextPushMs) nextPushMs = pushed;
      }
    }
    if (nextPushMs === null) break;
    candidateMs = nextPushMs > nowMs ? ceilToStep(nextPushMs) : nextPushMs;
  }
  return candidateMs;
}

export function computeAutoScheduleStartAt(params: AutoScheduleParams): string {
  const nowMs = params.now.getTime();
  const floorMs = quotaFloorMs(params, nowMs);
  const anchors = buildAnchors(params, nowMs);
  const dueMs = parseFiniteMs(params.dueAt);

  let candidateMs = findStaggeredSlot(floorMs, nowMs, anchors, SAME_CHANNEL_GAP_MS, OTHER_CHANNEL_GAP_MS);

  if (dueMs !== null) {
    if (dueMs > floorMs) {
      const latestIdealMs = dueMs - DUE_BUFFER_MS;
      if (candidateMs > latestIdealMs) {
        if (latestIdealMs < floorMs) {
          candidateMs = floorMs;
        } else {
          const relaxedMs = findStaggeredSlot(floorMs, nowMs, anchors, OTHER_CHANNEL_GAP_MS, OTHER_CHANNEL_GAP_MS);
          candidateMs = relaxedMs <= latestIdealMs ? relaxedMs : floorMs;
        }
      }
    }
    if (candidateMs > dueMs) candidateMs = dueMs;
  }

  return candidateMs === nowMs ? params.now.toISOString() : new Date(candidateMs).toISOString();
}
