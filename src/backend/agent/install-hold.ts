import type { InstallHoldStatus } from "@openbot/contracts/ipc";
import { createOpenBotLogger } from "@openbot/logging";

// The install script renews a short lease. The hold ends when the lease ends (the script died), at the time
// limit, on release (the switch failed) or on cancel. It lives in memory only, so a restart clears it.
export const INSTALL_HOLD_MAX_SECONDS = 2 * 60 * 60;
export const INSTALL_HOLD_MAX_LEASE_SECONDS = 10 * 60;
export const INSTALL_HOLD_COOLDOWN_MS = 60 * 60_000;

export interface InstallHoldRequest {
  leaseSeconds: number;
  limitSeconds: number;
  version: string | null;
}

export type InstallHoldAnswer = { held: true; until: number } | { held: false; retryAt: number };

const logger = createOpenBotLogger("install-hold");

export class InstallHold {
  readonly #released: () => void;
  #hold: { since: number; limit: number; until: number; version: string | null } | null = null;
  #cooldownUntil = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(released: () => void) {
    this.#released = released;
  }

  active(): boolean {
    if (this.#hold && Date.now() >= this.#hold.until) this.#end("The time of the hold ran out.");
    return this.#hold !== null;
  }

  status(): InstallHoldStatus {
    if (!this.active() || !this.#hold) return { hold: null };
    const { since, limit, version } = this.#hold;
    return { hold: { since, until: limit, version } };
  }

  request(request: InstallHoldRequest): InstallHoldAnswer {
    const now = Date.now();
    this.active();
    if (!this.#hold && now < this.#cooldownUntil) return { held: false, retryAt: this.#cooldownUntil };
    const since = this.#hold?.since ?? now;
    const limit = this.#hold?.limit ?? now + Math.min(request.limitSeconds, INSTALL_HOLD_MAX_SECONDS) * 1000;
    const until = Math.min(limit, now + Math.min(request.leaseSeconds, INSTALL_HOLD_MAX_LEASE_SECONDS) * 1000);
    if (!this.#hold) logger.info("New agent and routine turns wait for an install.", { version: request.version });
    this.#hold = { since, limit, until, version: request.version };
    this.#clearTimer();
    this.#timer = setTimeout(() => this.#end("The time of the hold ran out."), until - now);
    this.#timer.unref?.();
    return { held: true, until };
  }

  release(): void {
    this.#end("The install released the hold.");
  }

  cancel(): void {
    this.#end("A person cancelled the hold.");
  }

  dispose(): void {
    this.#clearTimer();
    this.#hold = null;
  }

  // The pause after a hold keeps work from being held again and again.
  #end(reason: string): void {
    if (!this.#hold) return;
    this.#clearTimer();
    this.#hold = null;
    this.#cooldownUntil = Date.now() + INSTALL_HOLD_COOLDOWN_MS;
    logger.info("Held work starts again.", { reason });
    this.#released();
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
