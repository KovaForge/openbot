import { describe, expect, it } from "vitest";
import { type BloodServerConnection, createBloodConnectionTracker } from "./blood-mission-connection";

function server(state: BloodServerConnection["state"], connectionSequence?: number): BloodServerConnection {
  return {
    id: "server-1",
    state,
    ...(connectionSequence === undefined ? {} : { connectionSequence }),
  };
}

describe("createBloodConnectionTracker", () => {
  it("refreshes on a connectionSequence bump even when no offline state was observed", () => {
    const track = createBloodConnectionTracker("server-1");
    expect(track([server("online", 1)])).toEqual({ online: true, reconnected: false });
    expect(track([server("online", 1)])).toBeNull();
    expect(track([server("online", 2)])).toEqual({ online: true, reconnected: true });
    expect(track([server("online", 2)])).toBeNull();
  });

  it("refreshes when returning from offline", () => {
    const track = createBloodConnectionTracker("server-1");
    expect(track([server("online", 1)])).toEqual({ online: true, reconnected: false });
    expect(track([server("offline", 1)])).toEqual({ online: false, reconnected: false });
    expect(track([server("offline", 1)])).toBeNull();
    expect(track([server("online", 2)])).toEqual({ online: true, reconnected: true });
  });

  it("refreshes when starting offline and later coming online", () => {
    const track = createBloodConnectionTracker("server-1");
    expect(track([server("offline")])).toEqual({ online: false, reconnected: false });
    expect(track([server("online", 1)])).toEqual({ online: true, reconnected: true });
  });
});
