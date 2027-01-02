export type StallStackTrigger = "stall" | "memory";

export interface StallStackEpisodeSettings {
  stallMs: number;
  stalledRssBytes: number;
  runawayRssBytes: number;
  stallSamples: number;
  stallSampleGapMs: number;
  memorySamples: number;
  memorySampleGapMs: number;
  stallEpisodeGapMs: number;
  memoryEpisodeGapMs: number;
  maxEpisodes: number;
}

export interface StallStackEpisode {
  trigger: StallStackTrigger;
  samples: number;
  sampleGapMs: number;
}

export function stallStackEpisodes(
  settings: StallStackEpisodeSettings,
): (now: number, stalledMs: number, rssBytes: number) => StallStackEpisode | null {
  const plans = {
    stall: {
      samples: settings.stallSamples,
      sampleGapMs: settings.stallSampleGapMs,
      episodeGapMs: settings.stallEpisodeGapMs,
    },
    memory: {
      samples: settings.memorySamples,
      sampleGapMs: settings.memorySampleGapMs,
      episodeGapMs: settings.memoryEpisodeGapMs,
    },
  };
  const taken = {
    stall: { count: 0, lastAt: Number.NEGATIVE_INFINITY },
    memory: { count: 0, lastAt: Number.NEGATIVE_INFINITY },
  };
  const triggerFor = (stalledMs: number, rssBytes: number): StallStackTrigger | null => {
    if (stalledMs >= settings.stallMs && rssBytes >= settings.stalledRssBytes) return "stall";
    if (rssBytes >= settings.runawayRssBytes) return "memory";
    return null;
  };
  return (now, stalledMs, rssBytes) => {
    const trigger = triggerFor(stalledMs, rssBytes);
    if (trigger === null) return null;
    const { samples, sampleGapMs, episodeGapMs } = plans[trigger];
    const past = taken[trigger];
    if (past.count >= settings.maxEpisodes || now - past.lastAt < episodeGapMs) return null;
    past.count += 1;
    past.lastAt = now;
    return { trigger, samples, sampleGapMs };
  };
}
