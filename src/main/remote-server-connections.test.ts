import { describe, expect, it } from "vitest";
import { RemoteServerConnections } from "./remote-server-connections";

function online(holdsLocalSocket: boolean): RemoteServerConnections {
  const connections = new RemoteServerConnections({
    appVersion: null,
    onChanged: () => undefined,
    onReconnectSuspended: () => undefined,
    holdsLocalSocket: () => holdsLocalSocket,
  });
  connections.markConnected("server");
  return connections;
}

describe("a failed request", () => {
  it("leaves a server with an open local socket online", () => {
    const connections = online(true);
    connections.reportError("server", new TypeError("fetch failed"));
    expect(connections.stateFor("server")).toBe("online");
    expect(connections.issueFor("server")).toBeNull();
  });

  it("sets a server without one offline", () => {
    const connections = online(false);
    connections.reportError("server", new TypeError("fetch failed"));
    expect(connections.stateFor("server")).toBe("offline");
  });
});
