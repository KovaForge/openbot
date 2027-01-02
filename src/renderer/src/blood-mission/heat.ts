// Blood Mode is automatic (design SPEC, "Automatic Blood Mode"): the window deepens with the number of
// working assignments, one level at a time, and calms down only after a quiet spell.
export const HEAT_NAMES = ["Calm", "Warming", "Rising", "Deep", "Full Blood Mode"] as const;
export const HEAT_STEP_MS = 900;
export const HEAT_COOL_MS = 60_000;
export const HEAT_TYPING_MS = 700;
const CALM_WORKERS = 2;
const FULL_LEVEL = HEAT_NAMES.length - 1;

export const heatFor = (working: number) => Math.max(0, Math.min(FULL_LEVEL, working - CALM_WORKERS));

export function createHeat(apply: (level: number) => void, reducedMotion: () => boolean) {
  let level = 0;
  let goal = 0;
  let fresh = true;
  let lowSince: number | null = null;
  let steppedAt = Number.NEGATIVE_INFINITY;
  let typedAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function set(next: number): void {
    level = next;
    steppedAt = Date.now();
    apply(level);
  }

  function tick(): void {
    clearTimeout(timer);
    const now = Date.now();
    if (goal >= level) lowSince = null;
    else lowSince ??= now;
    if (goal === level) return;
    const wait = Math.max(
      typedAt + HEAT_TYPING_MS - now,
      steppedAt + HEAT_STEP_MS - now,
      lowSince === null ? 0 : lowSince + HEAT_COOL_MS - now,
    );
    if (wait > 0) {
      timer = setTimeout(tick, wait);
      return;
    }
    set(reducedMotion() ? goal : level + Math.sign(goal - level));
    if (level !== goal) timer = setTimeout(tick, HEAT_STEP_MS);
  }

  return {
    // The first complete snapshot, at start and after a reconnect, is taken without steps.
    update(working: number, complete: boolean): void {
      goal = heatFor(working);
      if (!fresh) {
        tick();
        return;
      }
      if (!complete) return;
      fresh = false;
      lowSince = null;
      set(goal);
      steppedAt = Number.NEGATIVE_INFINITY;
    },
    // A disconnected window keeps its last level until a new snapshot arrives.
    lost(): void {
      clearTimeout(timer);
      fresh = true;
    },
    typed(): void {
      typedAt = Date.now();
    },
  };
}
