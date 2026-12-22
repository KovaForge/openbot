import { describe, expect, it } from "vitest";
import { isComposerSendDisabled, isComposerSendReady } from "./composer-send-readiness";

const baseDisabledInput = {
  sendReady: true,
  attachmentBusy: false,
  uploadFailed: false,
  submitting: false,
  providerUpdateRequired: false,
  threadVoiceBusy: false,
  voicePhase: "idle",
  readOnly: false,
};

describe("composer send readiness", () => {
  it("allows sending during starting and restarting for an open agent or channel", () => {
    expect(isComposerSendReady({ phase: "ready", hasTarget: true, providerUpdateRequired: false })).toBe(true);
    expect(isComposerSendReady({ phase: "starting", hasTarget: true, providerUpdateRequired: false })).toBe(true);
    expect(isComposerSendReady({ phase: "restarting", hasTarget: true, providerUpdateRequired: false })).toBe(true);
  });

  it("blocks sending during starting and restarting when no target is open", () => {
    expect(isComposerSendReady({ phase: "starting", hasTarget: false, providerUpdateRequired: false })).toBe(false);
    expect(isComposerSendReady({ phase: "restarting", hasTarget: false, providerUpdateRequired: false })).toBe(false);
    expect(isComposerSendReady({ phase: "ready", hasTarget: false, providerUpdateRequired: false })).toBe(true);
  });

  it("blocks sending when provider update is required or phase is non-sendable", () => {
    expect(isComposerSendReady({ phase: "ready", hasTarget: true, providerUpdateRequired: true })).toBe(false);
    expect(isComposerSendReady({ phase: "starting", hasTarget: true, providerUpdateRequired: true })).toBe(false);
    expect(isComposerSendReady({ phase: "blocked", hasTarget: true, providerUpdateRequired: false })).toBe(false);
    expect(isComposerSendReady({ phase: "stopped", hasTarget: true, providerUpdateRequired: false })).toBe(false);
  });

  it("enables send during starting/restarting while preserving all real guards", () => {
    const startingReady = isComposerSendReady({ phase: "starting", hasTarget: true, providerUpdateRequired: false });
    expect(isComposerSendDisabled({ ...baseDisabledInput, sendReady: startingReady })).toBe(false);

    expect(isComposerSendDisabled({ ...baseDisabledInput, sendReady: false })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, providerUpdateRequired: true })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, submitting: true })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, uploadFailed: true })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, attachmentBusy: true })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, readOnly: true })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, threadVoiceBusy: true })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, voicePhase: "preparing" })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, voicePhase: "requesting" })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, voicePhase: "transcribing" })).toBe(true);
    expect(isComposerSendDisabled({ ...baseDisabledInput, voicePhase: "recording" })).toBe(false);
  });
});
