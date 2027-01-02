import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INSTALL_HOLD_COOLDOWN_MS, InstallHold } from "./install-hold";

const request = { leaseSeconds: 180, limitSeconds: 2_700, version: "0.99.0" };

describe("InstallHold", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends when the script stops renewing it", () => {
    const released = vi.fn();
    const hold = new InstallHold(released);
    hold.request(request);
    vi.advanceTimersByTime(179_000);
    expect(hold.active()).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(hold.active()).toBe(false);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("ends at the time limit although the script renews it, then pauses", () => {
    const released = vi.fn();
    const hold = new InstallHold(released);
    const first = hold.request(request);
    for (let minute = 1; minute < 45; minute += 1) {
      vi.advanceTimersByTime(60_000);
      expect(hold.request(request).held).toBe(true);
    }
    expect(first.held).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(released).toHaveBeenCalledTimes(1);
    expect(hold.request(request).held).toBe(false);
    vi.advanceTimersByTime(INSTALL_HOLD_COOLDOWN_MS);
    expect(hold.request(request).held).toBe(true);
  });

  it("stays off after a person cancels it or the install releases it", () => {
    for (const end of ["cancel", "release"] as const) {
      const released = vi.fn();
      const hold = new InstallHold(released);
      hold.request(request);
      hold[end]();
      expect(released).toHaveBeenCalledTimes(1);
      expect(hold.request(request).held).toBe(false);
      expect(hold.status()).toEqual({ hold: null });
    }
  });
});
