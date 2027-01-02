import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemoteServerConnections } from "./remote-server-connections";
import { RemoteProtocolError, RemoteRequestError } from "./remote-server-errors";
import { RemoteEventStream } from "./remote-server-event-stream";
import type { RemoteServerDirectory, StoredRemoteServerView } from "./remote-server-store";

function createConnections(options?: {
  hasOpenEventSocket?: boolean;
  onOpenSocketNetworkError?: (serverId: string) => void;
  onReconnectSuspended?: (serverId: string) => void;
}) {
  const connections = new RemoteServerConnections({
    appVersion: null,
    onChanged: () => undefined,
    onReconnectSuspended: options?.onReconnectSuspended ?? (() => undefined),
    hasOpenEventSocket: () => options?.hasOpenEventSocket ?? false,
    onOpenSocketNetworkError: options?.onOpenSocketNetworkError,
  });
  connections.markConnected("server");
  return connections;
}

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  protocol = "";
  closedReason: string | null = null;

  constructor(_url: string | URL, _protocols?: string | string[]) {
    super();
    FakeWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  send(): void {}

  close(code = 1000, reason = ""): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.closedReason = reason;
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }
}

function createEventStream(apiUrl: string) {
  const server: StoredRemoteServerView = {
    id: "server",
    name: "Remote",
    apiUrl,
    fingerprint: "fp-1",
    username: "owner",
    encryptedToken: "enc-token",
    remoteDesktopAvailable: false,
    role: "owner",
    memberId: "member-1",
    logoVersion: null,
  };
  const servers: RemoteServerDirectory = {
    servers: [server],
    activeServerId: server.id,
    find: (id: string) => (id === server.id ? server : null),
    require: (id: string) => {
      if (id !== server.id) throw new Error("Missing server");
      return server;
    },
    has: (id: string) => id === server.id,
    token: () => "secret-token",
  };
  const connections = createConnections();
  const stream = new RemoteEventStream({
    appVersion: null,
    servers,
    client: {
      ensureCompatibility: () =>
        Effect.succeed({
          localAppVersion: "0.99.0",
          hostAppVersion: "0.99.0",
          localProtocol: { minimum: 1, maximum: 10 },
          hostProtocol: { minimum: 1, maximum: 10 },
          negotiatedProtocol: 10,
          capabilities: [],
        }),
      requestProtocol: () => ({}),
    },
    connections,
    agents: {
      refreshAgentState: () => Effect.void,
      forward: () => Effect.void,
    },
    transport: null,
    onServerIdentity: () => undefined,
    onPresence: () => undefined,
    onDirectMessage: () => undefined,
    onDirectTyping: () => undefined,
    onHostRestart: () => undefined,
    onHostAppearance: () => undefined,
    onRemoteChatContent: () => undefined,
    onMachineAlert: () => undefined,
    onLiveVoice: () => undefined,
    onGeminiLive: () => undefined,
    onLayeredVoice: () => undefined,
    onSpokenReply: () => undefined,
    onClientComputerCommand: () => undefined,
    onOffline: () => undefined,
    onChanged: () => undefined,
    onEventsOpen: () => undefined,
    onEventsClosed: () => undefined,
    onSync: () => undefined,
  });
  return { stream, connections };
}

afterEach(() => {
  vi.restoreAllMocks();
  FakeWebSocket.instances = [];
});

describe("RemoteServerConnections.reportError", () => {
  it("keeps an online server with an open socket online on network errors and notifies the hook", () => {
    const notified: string[] = [];
    const connections = createConnections({
      hasOpenEventSocket: true,
      onOpenSocketNetworkError: (id) => notified.push(id),
    });
    connections.reportError("server", new TypeError("fetch failed"));
    expect(connections.stateFor("server")).toBe("online");
    expect(connections.issueFor("server")).toBeNull();
    expect(notified).toEqual(["server"]);
  });

  it("still reports sign-in and protocol errors while the event socket is open", () => {
    const suspended: string[] = [];
    const connections = createConnections({
      hasOpenEventSocket: true,
      onReconnectSuspended: (id) => suspended.push(id),
    });

    connections.reportError("server", new RemoteRequestError(401, "Unauthorized"));
    expect(connections.stateFor("server")).toBe("error");
    expect(connections.issueFor("server")?.code).toBe("authentication_required");
    expect(suspended).toEqual(["server"]);

    connections.markConnected("server");
    connections.reportError("server", new RemoteProtocolError("protocol_error", "Bad frame"));
    expect(connections.stateFor("server")).toBe("error");
    expect(connections.issueFor("server")?.code).toBe("protocol_error");

    connections.markConnected("server");
    connections.reportError("server", new SyntaxError("Unexpected token"));
    expect(connections.stateFor("server")).toBe("error");
    expect(connections.issueFor("server")?.code).toBe("protocol_error");
  });

  it("reports a network error while still connecting even though the event socket is open", () => {
    const connections = createConnections({ hasOpenEventSocket: true });
    connections.setState("server", "connecting");
    connections.reportError("server", new TypeError("fetch failed"));
    expect(connections.stateFor("server")).toBe("offline");
    expect(connections.issueFor("server")?.code).toBe("network_unavailable");
  });

  it("sets a server without an open socket offline and logs the error type", () => {
    const writes: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    });
    const connections = createConnections({ hasOpenEventSocket: false });
    const cause = Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" });
    connections.reportError("server", new TypeError("fetch failed", { cause }));
    expect(connections.stateFor("server")).toBe("offline");
    expect(connections.issueFor("server")?.code).toBe("network_unavailable");
    const output = writes.join("");
    expect(output).toContain("[remote-connections]");
    expect(output).toContain("Remote server went offline");
    expect(output).toContain("TypeError(ECONNREFUSED)");
  });
});

function firstSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances[0];
  if (!socket) throw new Error("Expected a WebSocket instance.");
  return socket;
}

describe("RemoteEventStream.verifyAfterNetworkError", () => {
  it("closes a remote socket when the quick connectivity check fails", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const { stream } = createEventStream("https://remote.example");
    await Effect.runPromise(stream.start());
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = firstSocket();
    socket.open();
    expect(stream.hasOpenEventSocket("server")).toBe(true);

    // A frozen server never answers the close handshake: the socket stays CLOSING and sends no close event.
    socket.close = () => {
      socket.readyState = FakeWebSocket.CLOSING;
    };
    let closeEvents = 0;
    socket.addEventListener("close", () => {
      closeEvents += 1;
    });

    stream.verifyAfterNetworkError("server");
    await vi.waitFor(() => expect(closeEvents).toBe(1));
    expect(stream.hasOpenEventSocket("server")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await Effect.runPromise(stream.stop());
  });

  it("keeps a remote socket open when the quick connectivity check answers", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ id: "member-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { stream } = createEventStream("https://remote.example");
    await Effect.runPromise(stream.start());
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = firstSocket();
    socket.open();

    stream.verifyAfterNetworkError("server");
    await vi.waitFor(() => {
      stream.verifyAfterNetworkError("server");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    await Effect.runPromise(stream.stop());
  });

  it("does not probe a loopback server", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const { stream } = createEventStream("http://127.0.0.1:4321");
    await Effect.runPromise(stream.start());
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = firstSocket();
    socket.open();

    stream.verifyAfterNetworkError("server");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    await Effect.runPromise(stream.stop());
  });
});
