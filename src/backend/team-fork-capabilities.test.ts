import {
  encodeTeamCapabilitiesV10,
  expandTeamCapabilitiesV10,
  TEAM_HOST_CAPABILITIES,
  TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES,
  teamCapabilitiesForProtocol,
} from "@openbot/contracts/team-protocol/current";
import { readTeamCapabilitiesV10 } from "@openbot/contracts/team-protocol/v10";
import { describe, expect, it } from "vitest";

const packed = (names: readonly string[]) => names.filter((name) => name.startsWith("kovaforge-caps-"));

describe("fork capabilities in protocol 10 lists", () => {
  it("keeps the host and client lists within the limit that stock peers accept", () => {
    for (const served of [TEAM_HOST_CAPABILITIES, teamCapabilitiesForProtocol(10)]) {
      const lists = encodeTeamCapabilitiesV10(served);
      const read = readTeamCapabilitiesV10(lists.capabilities, lists.absent);
      if (!read) throw new Error("A stock peer refuses these capability lists.");
      expect(new Set(expandTeamCapabilitiesV10(read))).toEqual(new Set(served));
      expect([...packed(read.capabilities), ...packed(read.absent)]).toHaveLength(1);
    }
  });

  it("packs the fork capabilities in the capability list when it has space", () => {
    const served = [...TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES, "agent-reporting", "board-notices-v1"];
    const lists = encodeTeamCapabilitiesV10(served);
    expect(packed(lists.capabilities)).toHaveLength(1);
    expect(lists.absent).toEqual([]);
    expect(new Set(expandTeamCapabilitiesV10(lists))).toEqual(new Set(served));
  });
});
