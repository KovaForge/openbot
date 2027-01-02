// @vitest-environment node

import { describe, expect, it } from "vitest";
import { stallStackEpisodes } from "./main-stall-stack-episodes";

const settings = {
  stallMs: 1_000,
  stalledRssBytes: 0,
  runawayRssBytes: 100,
  stallSamples: 2,
  stallSampleGapMs: 250,
  memorySamples: 5,
  memorySampleGapMs: 1_000,
  stallEpisodeGapMs: 30_000,
  memoryEpisodeGapMs: 600_000,
  maxEpisodes: 3,
};

describe("stall stack episodes", () => {
  it("records a 1 s stall with two samples", () => {
    const next = stallStackEpisodes(settings);

    expect(next(0, 999, 1)).toBeNull();
    expect(next(0, 1_000, 1)).toEqual({ trigger: "stall", samples: 2, sampleGapMs: 250 });
  });

  it("waits 10 minutes between recordings that only high memory starts", () => {
    const next = stallStackEpisodes(settings);

    expect(next(0, 0, 100)?.trigger).toBe("memory");
    expect(next(599_999, 0, 100)).toBeNull();
    expect(next(600_000, 0, 100)?.trigger).toBe("memory");
  });

  it("does not let a memory recording delay or use up stall recordings", () => {
    const next = stallStackEpisodes(settings);
    for (const at of [0, 600_000, 1_200_000]) next(at, 0, 100);

    expect(next(1_200_001, 1_000, 100)?.trigger).toBe("stall");
    expect(next(1_230_000, 1_000, 100)).toBeNull();
    expect(next(1_230_001, 1_000, 100)?.trigger).toBe("stall");
    expect(next(1_800_000, 0, 100)).toBeNull();
  });
});
