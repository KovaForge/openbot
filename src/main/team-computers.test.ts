import { mkdtemp, readFile, rm } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ClientComputerInfo,
  decodeClientComputerPresence,
  normalizeTailscaleIp,
} from "@openbot/contracts/team-protocol/client-computer-v1";
import {
  decodeTeamProtocolSupportExpanded,
  encodeTeamCapabilitiesV10,
  expandTeamCapabilitiesV10,
  TEAM_HOST_CAPABILITIES,
  TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES,
} from "@openbot/contracts/team-protocol/current";
import { teamSideRouteCodec } from "@openbot/contracts/team-protocol/side-routes";
import {
  decodeTeamComputersSnapshot,
  TEAM_COMPUTER_SHARING_POLICY_CAPABILITY,
  TEAM_COMPUTERS_CAPABILITY,
  TEAM_COMPUTERS_ROUTES,
} from "@openbot/contracts/team-protocol/team-computers-v1";
import { TEAM_PROTOCOL_V9_CAPABILITY_LIMIT } from "@openbot/contracts/team-protocol/v9";
import { readTeamCapabilitiesV10 } from "@openbot/contracts/team-protocol/v10";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientComputerClient, readLocalHostName, readLocalTailscaleIps } from "./client-computer-client";
import { ClientComputerHub } from "./client-computer-hub";
import { CLIENT_COMPUTER_POLICY_FILE, ClientComputerPolicyStore } from "./client-computer-policy-store";
import {
  CLIENT_COMPUTER_SEEN_FILE,
  CLIENT_COMPUTER_SEEN_LIMIT,
  ClientComputerSeenStore,
} from "./client-computer-seen-store";
import { createOsMachineHashReader, hashMachineId, machineHashesMatch } from "./machine-identity";
import { createTailscaleStatusReader, parseTailscaleStatus } from "./tailscale-status";
import type { TeamApiRequestContext } from "./team-api/request-context";
import { routeClientComputer } from "./team-api/route-client-computer";
import { routeTeamComputers } from "./team-api/route-team-computers";
import { TeamComputersService } from "./team-computers-service";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "openbot-computers-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function computerInfo(overrides: Partial<ClientComputerInfo> = {}): ClientComputerInfo {
  return {
    id: "comp-1",
    name: "ShareX-NB1",
    platform: "win32",
    home: "/Users/secret-home",
    shell: "/bin/bash",
    access: "ask",
    computerUse: true,
    ...overrides,
  };
}

function fakeContext(
  role: "owner" | "admin" | "member",
  memberId: string,
  capabilities: readonly string[] = [TEAM_COMPUTERS_CAPABILITY],
  route: string = TEAM_COMPUTERS_ROUTES.read,
  payload: object = {},
): { context: TeamApiRequestContext; response: () => { status: number; body: object | null } } {
  let result: { status: number; body: object | null } = { status: 0, body: null };
  const request = new IncomingMessage(new Socket());
  request.method = "POST";
  request.url = route;
  request.headers = { "content-type": "application/json" };
  request.push(Buffer.from(JSON.stringify(payload)));
  request.push(null);
  const response = new ServerResponse(request);
  const context: TeamApiRequestContext = {
    request,
    response,
    method: "POST",
    url: new URL(`http://local${route}`),
    protocol: 9,
    capabilities: new Set(capabilities),
    member: {
      id: memberId,
      role,
      username: memberId,
      name: memberId,
      email: "",
      avatarUrl: null,
      disabled: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    token: "tok",
    sessionId: `session-${memberId}`,
    sessionExpiresAt: "2027-01-01T00:00:00.000Z",
    fromChrome: null,
    sentMessage: () => undefined,
    agentLevel: () => "manage",
    json: (status, body) => {
      result = { status, body };
      return "handled";
    },
    empty: (status) => {
      result = { status, body: null };
      return "handled";
    },
  };
  return { context, response: () => result };
}

describe("parseTailscaleStatus", () => {
  it("handles real Tailscale traps and separates Self from peers", () => {
    const raw = JSON.stringify({
      BackendState: "Running",
      Self: {
        ID: "self-id",
        HostName: "omarchy",
        DNSName: "omarchy.tail79a72d.ts.net.",
        OS: "linux",
        TailscaleIPs: ["100.124.150.80", "fd7a::1"],
        Online: true,
        LastSeen: "0001-01-01T00:00:00Z",
      },
      Peer: {
        k1: {
          ID: "iphone-id",
          HostName: "localhost",
          DNSName: "iphone173.tail79a72d.ts.net.",
          OS: "iOS",
          TailscaleIPs: ["100.68.184.42"],
          Online: true,
          LastSeen: "0001-01-01T00:00:00Z",
        },
        k2: {
          ID: "muse-id",
          HostName: "muse",
          DNSName: "muse.tail79a72d.ts.net.",
          OS: "",
          TailscaleIPs: ["100.72.155.53"],
          Online: true,
          LastSeen: "2026-12-27T01:40:00.1Z",
        },
        k3: {
          ID: "nas-id",
          HostName: "diskstation",
          DNSName: "diskstation.tail79a72d.ts.net.",
          OS: "linux",
          TailscaleIPs: ["100.103.65.26"],
          Online: false,
          LastSeen: "2026-12-20T05:15:00Z",
        },
        k4: {
          ID: "win-id",
          HostName: "ShareX-NB1",
          DNSName: "sharex-nb1.tail79a72d.ts.net.",
          OS: "windows",
          TailscaleIPs: ["100.69.73.33"],
          Online: false,
          LastSeen: "0001-01-01T00:00:00Z",
        },
        k5: {
          ID: "self-id",
          HostName: "omarchy",
          DNSName: "omarchy.tail79a72d.ts.net.",
          OS: "linux",
          TailscaleIPs: ["100.124.150.80"],
          Online: true,
          LastSeen: "0001-01-01T00:00:00Z",
        },
      },
    });
    const parsed = parseTailscaleStatus(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.self).toEqual({
      id: "self-id",
      name: "omarchy",
      platform: "linux",
      online: true,
      lastSeenAt: null,
      address: "100.124.150.80",
    });
    expect(parsed?.peers.map((p) => p.id)).not.toContain("self-id");
    expect(parsed?.peers.find((p) => p.id === "iphone-id")?.name).toBe("iphone173");
    expect(parsed?.peers.find((p) => p.id === "iphone-id")?.platform).toBe("ios");
    expect(parsed?.peers.find((p) => p.id === "iphone-id")?.lastSeenAt).toBeNull();
    expect(parsed?.peers.find((p) => p.id === "muse-id")?.platform).toBe("other");
    expect(parsed?.peers.find((p) => p.id === "muse-id")?.lastSeenAt).toBeNull();
    expect(parsed?.peers.find((p) => p.id === "nas-id")?.lastSeenAt).toBe("2026-12-20T05:15:00.000Z");
    expect(parsed?.peers.find((p) => p.id === "win-id")?.lastSeenAt).toBeNull();
  });

  it("returns null when Tailscale is stopped, invalid, or exec fails", async () => {
    expect(parseTailscaleStatus("not json")).toBeNull();
    expect(parseTailscaleStatus(JSON.stringify({ BackendState: "Stopped" }))).toBeNull();
    const exec = vi.fn(async () => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const reader = createTailscaleStatusReader({ exec, cacheMs: 0 });
    expect(await reader()).toBeNull();
    expect(exec).toHaveBeenCalledWith("tailscale", ["status", "--json"], expect.objectContaining({ timeout: 2_500 }));
  });
});

describe("TeamComputersService access rules and restart persistence", () => {
  it("enforces owner vs member vs non-owner admin on the server", async () => {
    const readTailscale = vi.fn(async () => ({
      self: {
        id: "self-id",
        name: "omarchy",
        platform: "linux" as const,
        online: true,
        lastSeenAt: null,
        address: "100.124.150.80",
      },
      peers: [
        {
          id: "win-id",
          name: "sharex-nb1",
          platform: "win32" as const,
          online: true,
          lastSeenAt: null,
          address: "100.69.73.33",
        },
        {
          id: "nas-id",
          name: "diskstation",
          platform: "linux" as const,
          online: false,
          lastSeenAt: "2026-12-20T05:15:00.000Z",
          address: "100.103.65.26",
        },
      ],
    }));

    const hub = new ClientComputerHub();
    hub.setPresence("owner-1", "s1", {
      sharing: true,
      computer: computerInfo({
        id: "owner-server-id",
        name: "omarchy",
        platform: "linux",
        access: "full",
        computerUse: true,
      }),
    });
    hub.setPresence("member-1", "s2", {
      sharing: true,
      computer: computerInfo({
        id: "mem-comp",
        name: "ShareX-NB1",
        platform: "win32",
        access: "ask",
        computerUse: true,
      }),
    });
    hub.setPresence("admin-1", "s3", {
      sharing: true,
      computer: {
        id: "adm-comp",
        name: "Laptop",
        platform: "darwin",
        home: "/Users/admin-home",
        shell: "/bin/zsh",
        access: "full",
      },
    });

    const service = new TeamComputersService({
      onlineComputers: () => hub.allComputers(),
      seenComputers: () => [],
      listMembers: () => [
        { id: "owner-1", name: "Mike", username: "mike" },
        { id: "member-1", name: "Jas", username: "jas" },
        { id: "admin-1", name: "Alex", username: "alex" },
      ],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "owner-server-id",
      readTailscale,
    });

    const memberRes = fakeContext("member", "member-1");
    expect(await routeTeamComputers(memberRes.context, service)).toBe("handled");
    expect(memberRes.response().status).toBe(200);
    const memberSnap = decodeTeamComputersSnapshot(memberRes.response().body);
    expect("network" in memberSnap).toBe(false);
    expect("tailscaleIp" in memberSnap.server).toBe(false);
    expect("access" in memberSnap.server).toBe(false);
    expect(memberSnap.shared).toEqual([
      {
        id: "mem-comp",
        memberId: "member-1",
        memberName: "Jas",
        name: "ShareX-NB1",
        platform: "win32",
        online: true,
        lastSeenAt: null,
        access: "ask",
        isOwn: true,
        computerUse: true,
      },
    ]);
    expect(readTailscale).not.toHaveBeenCalled();

    const adminRes = fakeContext("admin", "admin-1");
    expect(await routeTeamComputers(adminRes.context, service)).toBe("handled");
    const adminSnap = decodeTeamComputersSnapshot(adminRes.response().body);
    expect("network" in adminSnap).toBe(false);
    expect(adminSnap.shared.map((item) => item.id)).toEqual(["adm-comp"]);
    expect(readTailscale).not.toHaveBeenCalled();

    const ownerRes = fakeContext("owner", "owner-1");
    expect(await routeTeamComputers(ownerRes.context, service)).toBe("handled");
    const ownerSnap = decodeTeamComputersSnapshot(ownerRes.response().body);
    expect(readTailscale).toHaveBeenCalledTimes(1);
    expect(ownerSnap.server).toEqual({
      name: "omarchy",
      platform: "linux",
      online: true,
      sharedComputerId: "owner-server-id",
      sharedOnline: true,
      lastSeenAt: null,
      tailscaleName: "omarchy",
      tailscaleIp: "100.124.150.80",
      memberId: "owner-1",
      memberName: "Mike",
      access: "full",
      isOwn: true,
      computerUse: true,
    });
    expect(ownerSnap.shared.map((item) => item.id)).not.toContain("owner-server-id");
    const otherMemberCard = ownerSnap.shared.find((item) => item.id === "mem-comp");
    expect(otherMemberCard).toEqual({
      id: "mem-comp",
      memberId: "member-1",
      memberName: "Jas",
      name: "ShareX-NB1",
      platform: "win32",
      online: true,
      lastSeenAt: null,
      access: "ask",
      isOwn: false,
      tailscaleName: "sharex-nb1",
      tailscaleIp: "100.69.73.33",
    });
    expect("computerUse" in (otherMemberCard ?? {})).toBe(false);
    expect("home" in (otherMemberCard ?? {})).toBe(false);
    expect("shell" in (otherMemberCard ?? {})).toBe(false);
    expect("hostName" in (otherMemberCard ?? {})).toBe(false);
    expect("tailscaleIps" in (otherMemberCard ?? {})).toBe(false);
    expect(ownerSnap.network).toEqual([
      {
        id: "nas-id",
        name: "diskstation",
        platform: "linux",
        online: false,
        lastSeenAt: "2026-12-20T05:15:00.000Z",
        address: "100.103.65.26",
      },
    ]);

    const codec = teamSideRouteCodec(TEAM_COMPUTERS_ROUTES.read);
    expect(codec).not.toBeNull();
    expect(codec?.request(TEAM_COMPUTERS_ROUTES.read, {})).toEqual({});
    const encodedOwner = codec?.response(TEAM_COMPUTERS_ROUTES.read, 200, ownerSnap);
    expect(encodedOwner).toEqual(ownerSnap);
    const encodedMember = codec?.response(TEAM_COMPUTERS_ROUTES.read, 200, memberSnap);
    expect(encodedMember).toEqual(memberSnap);
    const encodedError = codec?.response(TEAM_COMPUTERS_ROUTES.read, 400, { error: "Unsupported" });
    expect(encodedError).toEqual({ error: "Unsupported" });

    hub.dispose();
  });

  it("refuses requests without the capability", async () => {
    const service = new TeamComputersService({
      onlineComputers: () => [],
      seenComputers: () => [],
      listMembers: () => [],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => null,
      readTailscale: async () => null,
    });
    const res = fakeContext("owner", "owner-1", []);
    await expect(routeTeamComputers(res.context, service)).rejects.toThrow();
  });

  it("keeps offline computers after restart without storing home or making them reachable", async () => {
    const dir = await makeTempDir();
    const file = join(dir, CLIENT_COMPUTER_SEEN_FILE);
    const store1 = new ClientComputerSeenStore(file);
    const hub1 = new ClientComputerHub(
      undefined,
      () => null,
      (event) => {
        store1.record(event);
      },
    );
    hub1.setPresence("member-1", "s1", {
      sharing: true,
      computer: computerInfo({ id: "c1", name: "Work Mac", platform: "darwin", access: "ask", home: "/Users/private" }),
    });
    hub1.sessionEnded("s1");
    await Effect.runPromise(store1.persist());
    hub1.dispose();

    const rawFile = await readFile(file, "utf8");
    expect(rawFile).not.toContain("/Users/private");
    expect(rawFile).not.toContain("home");
    expect(rawFile).not.toContain("shell");

    const store2 = new ClientComputerSeenStore(file);
    await Effect.runPromise(store2.load());
    const hub2 = new ClientComputerHub();

    const service = new TeamComputersService({
      onlineComputers: () => hub2.allComputers(),
      seenComputers: () => store2.list(),
      listMembers: () => [{ id: "member-1", name: "Jas", username: "jas" }],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-uuid",
      readTailscale: async () => null,
    });

    const snap = await service.read({ memberId: "member-1", isOwner: false });
    expect("network" in snap).toBe(false);
    expect(snap.shared).toHaveLength(1);
    expect(snap.shared[0]?.online).toBe(false);
    expect(snap.shared[0]?.name).toBe("Work Mac");
    expect(snap.shared[0]?.lastSeenAt).toBeTruthy();
    expect(hub2.computers("member-1")).toEqual([]);
    hub2.dispose();
  });

  it("bounds saved seen records to the limit", () => {
    const store = new ClientComputerSeenStore("/tmp/unused-computers-seen.json");
    for (let i = 0; i < CLIENT_COMPUTER_SEEN_LIMIT + 15; i++) {
      store.record({
        memberId: "m1",
        computer: computerInfo({ id: `c-${i}`, name: `PC-${i}` }),
        online: false,
        at: 1_700_000_000_000 + i * 1_000,
      });
    }
    const list = store.list();
    expect(list).toHaveLength(CLIENT_COMPUTER_SEEN_LIMIT);
    expect(list.some((item) => item.computerId === "c-0")).toBe(false);
    expect(list.some((item) => item.computerId === `c-${CLIENT_COMPUTER_SEEN_LIMIT + 14}`)).toBe(true);
  });

  it("omits network group when Tailscale is unavailable", async () => {
    const service = new TeamComputersService({
      onlineComputers: () => [],
      seenComputers: () => [],
      listMembers: () => [],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => null,
      readTailscale: async () => null,
    });
    const snap = await service.read({ memberId: "owner-1", isOwner: true });
    expect("network" in snap).toBe(false);
    expect(snap.shared).toEqual([]);
    expect(snap.server).toEqual({
      name: "omarchy",
      platform: "linux",
      online: true,
      sharedComputerId: null,
    });
  });

  it("keeps protocol 9 baseline within 256 and avoids advertising on older servers", () => {
    expect(TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES.length).toBeLessThanOrEqual(TEAM_PROTOCOL_V9_CAPABILITY_LIMIT);
    expect(TEAM_PROTOCOL_V10_BASELINE_CAPABILITIES).not.toContain(TEAM_COMPUTERS_CAPABILITY);

    const olderV10 = decodeTeamProtocolSupportExpanded({
      appVersion: "0.88.0",
      protocol: { minimum: 3, maximum: 10 },
      capabilities: ["kovaforge-caps-200"],
      absent: [],
    });
    expect(olderV10.capabilities).not.toContain(TEAM_COMPUTERS_CAPABILITY);

    const lists = encodeTeamCapabilitiesV10(TEAM_HOST_CAPABILITIES);
    const read = readTeamCapabilitiesV10(lists.capabilities, lists.absent);
    expect(read).not.toBeNull();
    if (!read) return;
    expect(expandTeamCapabilitiesV10(read)).toContain(TEAM_COMPUTERS_CAPABILITY);
  });

  it("merges separate client and server profiles by hashed OS machine id, online and after restart", async () => {
    const serverHash = hashMachineId("a1b2c3d4e5f60718293a4b5c6d7e8f90");
    const otherHash = hashMachineId("ffffffff111122223333444455556666");
    expect(serverHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(hashMachineId("00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(hashMachineId("short")).toBeNull();
    expect(machineHashesMatch(serverHash, serverHash)).toBe(true);
    expect(machineHashesMatch(serverHash, otherHash)).toBe(false);
    expect(machineHashesMatch("not-a-hash", serverHash)).toBe(false);
    if (!serverHash || !otherHash) return;

    const linuxReader = createOsMachineHashReader({
      platform: "linux",
      readTextFile: async (path) => {
        if (path === "/etc/machine-id") return "a1b2c3d4e5f60718293a4b5c6d7e8f90\n";
        throw new Error("missing");
      },
    });
    expect(await linuxReader()).toBe(serverHash);

    const presence = decodeClientComputerPresence({
      sharing: true,
      computer: computerInfo({ id: "client-profile-id", name: "omarchy-imac", platform: "linux" }),
      machineHash: serverHash,
    });
    expect(presence).toMatchObject({ sharing: true, machineHash: serverHash });
    expect(() =>
      decodeClientComputerPresence({
        sharing: true,
        computer: computerInfo({ id: "bad", name: "bad", platform: "linux" }),
        machineHash: "invalid",
      }),
    ).toThrow();

    const dir = await makeTempDir();
    const file = join(dir, CLIENT_COMPUTER_SEEN_FILE);
    const store1 = new ClientComputerSeenStore(file);
    const hub1 = new ClientComputerHub(
      undefined,
      () => null,
      (event) => {
        store1.record({
          ...event,
          isServerMachine: machineHashesMatch(event.machineHash, serverHash),
        });
      },
    );
    hub1.setPresence("owner-1", "s-owner", presence);
    hub1.setPresence("member-1", "s-member", {
      sharing: true,
      computer: computerInfo({ id: "other-profile-same-host", name: "omarchy-imac", platform: "linux" }),
      machineHash: serverHash,
    });
    hub1.setPresence("member-1", "s-unmatched", {
      sharing: true,
      computer: computerInfo({ id: "legacy-client-same-name", name: "omarchy-imac", platform: "linux" }),
    });

    const onlineService = new TeamComputersService({
      onlineComputers: () => hub1.allComputers(),
      seenComputers: () => store1.list(),
      listMembers: () => [
        { id: "owner-1", name: "Mike", username: "mike@example.com" },
        { id: "member-1", name: "", username: "jas@example.com" },
      ],
      serverName: () => "omarchy-imac",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-profile-id",
      serverMachineHash: () => serverHash,
      readTailscale: async () => null,
    });

    const ownerSnap = await onlineService.read({ memberId: "owner-1", isOwner: true });
    expect(ownerSnap.server.sharedComputerId).toBe("client-profile-id");
    expect(ownerSnap.server.isOwn).toBe(true);
    expect(ownerSnap.server.memberId).toBe("owner-1");
    expect(ownerSnap.shared.map((item) => item.id)).toEqual(["legacy-client-same-name"]);
    expect(ownerSnap.shared[0]?.memberName).toBe("");
    expect(JSON.stringify(ownerSnap)).not.toContain(serverHash);
    expect(JSON.stringify(ownerSnap)).not.toContain("isServerMachine");

    const memberSnap = await onlineService.read({ memberId: "member-1", isOwner: false });
    expect(memberSnap.server.sharedComputerId).toBe("other-profile-same-host");
    expect(memberSnap.server.isOwn).toBe(true);
    expect(memberSnap.shared.map((item) => item.id)).toEqual(["legacy-client-same-name"]);

    hub1.sessionEnded("s-owner");
    hub1.sessionEnded("s-member");
    await Effect.runPromise(store1.persist());
    hub1.dispose();

    const rawFile = await readFile(file, "utf8");
    expect(rawFile).not.toContain(serverHash);
    expect(rawFile).not.toContain("machineHash");
    expect(rawFile).toContain('"isServerMachine":true');

    const store2 = new ClientComputerSeenStore(file);
    await Effect.runPromise(store2.load());
    const offlineService = new TeamComputersService({
      onlineComputers: () => [],
      seenComputers: () => store2.list(),
      listMembers: () => [{ id: "owner-1", name: "Mike", username: "mike" }],
      serverName: () => "omarchy-imac",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-profile-id",
      serverMachineHash: () => serverHash,
      readTailscale: async () => null,
    });

    const restartedOwnerSnap = await offlineService.read({ memberId: "owner-1", isOwner: true });
    expect(restartedOwnerSnap.server.sharedComputerId).toBe("client-profile-id");
    expect(restartedOwnerSnap.server.sharedOnline).toBe(false);
    expect(restartedOwnerSnap.shared).toEqual([]);
  });

  it("shows an admin-set server display name in Shared by and skips email addresses", async () => {
    const hub = new ClientComputerHub();
    hub.setPresence("member-1", "s1", {
      sharing: true,
      computer: computerInfo({ id: "c-renamed", name: "Field PC", platform: "win32", access: "ask" }),
    });
    hub.setPresence("member-2", "s2", {
      sharing: true,
      computer: computerInfo({ id: "c-email", name: "Email PC", platform: "linux", access: "ask" }),
    });

    const service = new TeamComputersService({
      onlineComputers: () => hub.allComputers(),
      seenComputers: () => [],
      listMembers: () => [
        {
          id: "member-1",
          serverDisplayName: "Jasmine D",
          name: "jas.old@example.com",
          username: "jas@example.com",
        },
        {
          id: "member-2",
          serverDisplayName: "admin@example.com",
          name: "user@example.com",
          username: "user@example.com",
        },
      ],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-id",
      readTailscale: async () => null,
    });

    const ownerSnap = await service.read({ memberId: "owner-1", isOwner: true });
    expect(ownerSnap.shared.find((item) => item.id === "c-renamed")?.memberName).toBe("Jasmine D");
    expect(ownerSnap.shared.find((item) => item.id === "c-email")?.memberName).toBe("");
    hub.dispose();
  });

  it("gates shareWithOwner strictly to the computer owner and the server owner and records usage without output", async () => {
    const dir = await makeTempDir();
    const policyFile = join(dir, CLIENT_COMPUTER_POLICY_FILE);
    const policy = new ClientComputerPolicyStore(policyFile);
    await Effect.runPromise(policy.load());
    const hub = new ClientComputerHub(undefined, undefined, undefined, {
      serverOwnerMemberId: () => "owner-1",
      memberName: (id) => (id === "owner-1" ? "Mike" : id === "member-1" ? "Lionel" : "Other"),
      isActiveMember: (id) => id === "owner-1" || id === "member-1" || id === "admin-1" || id === "member-2",
      canUseSharedComputer: (ownerMemberId, computerId) => policy.shareWithOwner(ownerMemberId, computerId),
      recordUsage: (entry) => {
        policy.recordUsage(entry);
      },
    });
    hub.setPresence("member-1", "s-lionel", {
      sharing: true,
      computer: computerInfo({ id: "comp-lionel", name: "omarchy-laptop", platform: "linux", access: "ask" }),
    });
    const service = new TeamComputersService({
      onlineComputers: () => hub.allComputers(),
      seenComputers: () => [],
      listMembers: () => [
        { id: "owner-1", name: "Mike", username: "mike" },
        { id: "member-1", name: "Lionel", username: "lionel" },
        { id: "admin-1", name: "Admin", username: "admin" },
        { id: "member-2", name: "Other", username: "other" },
      ],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-id",
      readTailscale: async () => null,
      policy: {
        shareWithOwner: (ownerMemberId, computerId) => policy.shareWithOwner(ownerMemberId, computerId),
        setShareWithOwner: (ownerMemberId, computerId, shareWithOwner) => {
          policy.setShareWithOwner(ownerMemberId, computerId, shareWithOwner);
          if (!shareWithOwner) {
            hub.revokeAccess(ownerMemberId, computerId, (pending) => pending.requesterMemberId !== ownerMemberId);
          }
        },
        recentUsage: (ownerMemberId, computerId) => policy.recentUsage(ownerMemberId, computerId),
      },
    });

    expect(hub.accessibleComputers("owner-1")).toEqual([]);
    expect(hub.accessibleComputers("admin-1")).toEqual([]);
    expect(hub.accessibleComputers("member-2")).toEqual([]);
    expect(
      service.setPolicy({ memberId: "owner-1", isOwner: true }, { computerId: "comp-lionel", shareWithOwner: true }),
    ).toBe(false);
    expect(
      service.setPolicy({ memberId: "admin-1", isOwner: false }, { computerId: "comp-lionel", shareWithOwner: true }),
    ).toBe(false);
    expect(
      service.setPolicy({ memberId: "member-1", isOwner: false }, { computerId: "comp-lionel", shareWithOwner: true }),
    ).toBe(true);

    const ownerAccessible = hub.accessibleComputers("owner-1");
    expect(ownerAccessible).toHaveLength(1);
    expect(ownerAccessible[0]?.ownerName).toBe("Lionel");
    expect(ownerAccessible[0]?.isOwn).toBe(false);
    expect(hub.accessibleComputers("admin-1")).toEqual([]);
    expect(hub.accessibleComputers("member-2")).toEqual([]);

    const ownerView = await service.read({ memberId: "owner-1", isOwner: true });
    expect(ownerView.shared[0]?.shareWithOwner).toBeUndefined();
    expect(ownerView.shared[0]?.recentUsage).toBeUndefined();

    const lionelView = await service.read({ memberId: "member-1", isOwner: false });
    expect(lionelView.shared[0]?.shareWithOwner).toBe(true);
    expect(lionelView.shared[0]?.recentUsage).toEqual([]);

    await Effect.runPromise(policy.persist());
    const reloaded = new ClientComputerPolicyStore(policyFile);
    await Effect.runPromise(reloaded.load());
    expect(reloaded.shareWithOwner("member-1", "comp-lionel")).toBe(true);

    const policyCtx = fakeContext(
      "member",
      "member-1",
      [TEAM_COMPUTERS_CAPABILITY, TEAM_COMPUTER_SHARING_POLICY_CAPABILITY],
      TEAM_COMPUTERS_ROUTES.setPolicy,
      { computerId: "comp-lionel", shareWithOwner: false },
    );
    const outcome = await routeTeamComputers(policyCtx.context, service);
    expect(outcome).toBe("handled");
    expect(policyCtx.response().status).toBe(200);
    expect(hub.accessibleComputers("owner-1")).toEqual([]);
    hub.dispose();
  });

  it("filters continueAgentIds to agents the member may chat with and revokes access immediately", async () => {
    const dir = await makeTempDir();
    const policy = new ClientComputerPolicyStore(join(dir, CLIENT_COMPUTER_POLICY_FILE));
    const hub = new ClientComputerHub(undefined, undefined, undefined, {
      serverOwnerMemberId: () => "owner-1",
      memberName: () => "Lionel",
      isActiveMember: (id) => id === "member-1",
      canUseSharedComputer: (ownerMemberId, computerId) => policy.shareWithOwner(ownerMemberId, computerId),
      canContinueWithAgent: (ownerMemberId, computerId, agentId) =>
        policy.canContinueWithAgent(ownerMemberId, computerId, agentId),
      recordUsage: (entry) => {
        policy.recordUsage(entry);
      },
    });
    hub.setPresence("member-1", "s-lionel", {
      sharing: true,
      computer: computerInfo({ id: "comp-lionel", name: "omarchy-laptop", platform: "linux", access: "ask" }),
    });
    const service = new TeamComputersService({
      onlineComputers: () => hub.allComputers(),
      seenComputers: () => [],
      listMembers: () => [{ id: "member-1", name: "Lionel", username: "lionel" }],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-id",
      readTailscale: async () => null,
      policy: {
        shareWithOwner: (ownerMemberId, computerId) => policy.shareWithOwner(ownerMemberId, computerId),
        continueAgentIds: (ownerMemberId, computerId) => policy.continueAgentIds(ownerMemberId, computerId),
        availableAgents: () => [{ id: "agent-lion", name: "l4mb0lion" }],
        setShareWithOwner: (ownerMemberId, computerId, shareWithOwner) => {
          policy.setShareWithOwner(ownerMemberId, computerId, shareWithOwner);
        },
        setPolicy: (ownerMemberId, computerId, shareWithOwner, continueAgentIds) => {
          policy.setPolicy(ownerMemberId, computerId, shareWithOwner, continueAgentIds);
        },
        recentUsage: (ownerMemberId, computerId) => policy.recentUsage(ownerMemberId, computerId),
      },
    });

    expect(
      service.setPolicy(
        { memberId: "member-1", isOwner: false },
        { computerId: "comp-lionel", shareWithOwner: false, continueAgentIds: ["agent-lion", "agent-hidden"] },
      ),
    ).toBe(true);
    await Effect.runPromise(policy.persist());
    const reloadedPolicy = new ClientComputerPolicyStore(join(dir, CLIENT_COMPUTER_POLICY_FILE));
    await Effect.runPromise(reloadedPolicy.load());
    expect(reloadedPolicy.continueAgentIds("member-1", "comp-lionel")).toEqual(["agent-lion"]);
    expect(hub.canContinueWithAgent("member-1", "comp-lionel", "agent-lion")).toBe(true);
    expect(hub.canContinueWithAgent("member-1", "comp-lionel", "agent-hidden")).toBe(false);
    const snap = await service.read({ memberId: "member-1", isOwner: false });
    expect(snap.availableAgents).toEqual([{ id: "agent-lion", name: "l4mb0lion" }]);
    expect(snap.shared[0]?.continueAgentIds).toEqual(["agent-lion"]);
    const ownerSnap = await service.read({ memberId: "owner-1", isOwner: true });
    expect(ownerSnap.shared[0]?.continueAgentIds).toBeUndefined();

    const sent: unknown[] = [];
    hub.subscribe((_memberId, _sessionId, event) => {
      sent.push(event);
      return true;
    });
    const pendingCall = Effect.runPromise(
      hub
        .callAs(
          "member-1",
          "member-1",
          "comp-lionel",
          { id: "agent-lion", name: "l4mb0lion" },
          { kind: "read_file", path: "/tmp/file.txt" },
          "wait",
        )
        .pipe(Effect.flip),
    );
    await Promise.resolve();
    hub.revokeMatching(
      (pending) => pending.via !== "direct" && pending.via !== "owner" && pending.agentId === "agent-lion",
    );
    await expect(pendingCall).resolves.toMatchObject({ code: "not-shared" });
    expect(sent.some((event) => typeof event === "object" && event !== null && "cancel" in event)).toBe(true);
    hub.dispose();
  });
});

describe("Tailscale deduplication and merging", () => {
  it("normalizes and validates Tailscale IPs and ClientComputerPresence metadata", () => {
    expect(normalizeTailscaleIp("100.69.73.33")).toBe("100.69.73.33");
    expect(normalizeTailscaleIp("::ffff:100.87.0.68")).toBe("100.87.0.68");
    expect(normalizeTailscaleIp("FD7A:115C:A1E0::42")).toBe("fd7a:115c:a1e0::42");
    expect(normalizeTailscaleIp("100.63.255.255")).toBeNull();
    expect(normalizeTailscaleIp("100.128.0.1")).toBeNull();
    expect(normalizeTailscaleIp("192.168.1.2")).toBeNull();
    expect(normalizeTailscaleIp("fd7a:115c:a1e1::1")).toBeNull();
    expect(normalizeTailscaleIp("fd7a::1")).toBeNull();
    expect(normalizeTailscaleIp("fd7a:115c:a1e00::1")).toBeNull();

    const legacy = decodeClientComputerPresence({
      sharing: true,
      computer: computerInfo(),
    });
    expect(legacy).toEqual({ sharing: true, computer: computerInfo() });

    const enriched = decodeClientComputerPresence({
      sharing: true,
      computer: computerInfo(),
      hostName: "  SHAREX-NB1  ",
      tailscaleIps: ["100.69.73.33", "FD7A:115C:A1E0::1", "100.69.73.33"],
    });
    expect(enriched).toEqual({
      sharing: true,
      computer: computerInfo(),
      hostName: "SHAREX-NB1",
      tailscaleIps: ["100.69.73.33", "fd7a:115c:a1e0::1"],
    });

    expect(() =>
      decodeClientComputerPresence({
        sharing: true,
        computer: computerInfo(),
        hostName: "a".repeat(256),
      }),
    ).toThrow();
    expect(() =>
      decodeClientComputerPresence({
        sharing: true,
        computer: computerInfo(),
        tailscaleIps: ["192.168.1.10"],
      }),
    ).toThrow();
    expect(() =>
      decodeClientComputerPresence({
        sharing: true,
        computer: computerInfo(),
        tailscaleIps: Array.from({ length: 9 }, (_, index) => `100.64.0.${index + 1}`),
      }),
    ).toThrow();
  });

  it("reads local hostname and Tailscale IPs without subprocesses and announces them", () => {
    expect(readLocalHostName("  omarchy-laptop  ")).toBe("omarchy-laptop");
    expect(readLocalHostName("   ")).toBeNull();
    expect(readLocalHostName("bad\u0000name")).toBeNull();
    const ips = readLocalTailscaleIps({
      lo: [{ address: "100.64.0.1", netmask: "255.255.255.255", family: "IPv4", mac: "", internal: true, cidr: null }],
      eth0: [
        { address: "192.168.1.5", netmask: "255.255.255.0", family: "IPv4", mac: "", internal: false, cidr: null },
      ],
      tailscale0: [
        { address: "100.87.0.68", netmask: "255.255.255.255", family: "IPv4", mac: "", internal: false, cidr: null },
        {
          address: "FD7A:115C:A1E0::87",
          netmask: "ffff:ffff:ffff::",
          family: "IPv6",
          mac: "",
          internal: false,
          scopeid: 0,
          cidr: null,
        },
      ],
    });
    expect(ips).toEqual(["100.87.0.68", "fd7a:115c:a1e0::87"]);

    const posted: unknown[] = [];
    const client = new ClientComputerClient(
      {
        computerId: () => "comp-local",
        computerName: () => "My Laptop",
        renameComputer: () => Effect.void,
        sharedServerIds: () => ["srv-1"],
        access: () => "ask",
        unattended: () => null,
        computerUseHost: () => false,
        serverName: () => "Server",
        post: (_serverId, _route, body) =>
          Effect.sync(() => {
            posted.push(body);
          }),
      },
      {
        approve: async () => "deny",
        screenshot: () => Effect.fail(new Error("unused")),
        imageFile: async () => null,
        open: async () => undefined,
      },
      {
        platform: "linux",
        home: "/home/test",
        shell: "/bin/bash",
        environment: {},
      },
      null,
      () => null,
      {
        hostName: () => "omarchy-laptop",
        tailscaleIps: () => ["100.87.0.68", "192.168.1.10", "FD7A:115C:A1E0::87"],
      },
    );
    client.reconcile();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      sharing: true,
      hostName: "omarchy-laptop",
      tailscaleIps: ["100.87.0.68", "fd7a:115c:a1e0::87"],
    });
    client.dispose();
  });

  it("merges server-observed Tailscale remoteAddress into legacy presence", async () => {
    const hub = new ClientComputerHub();
    const request = new IncomingMessage(new Socket());
    Object.defineProperty(request.socket, "remoteAddress", { value: "::ffff:100.69.73.33" });
    request.method = "POST";
    request.url = "/v1/client-computer/presence";
    request.headers = { "content-type": "application/json" };
    request.push(Buffer.from(JSON.stringify({ sharing: true, computer: computerInfo({ id: "legacy-win" }) })));
    request.push(null);
    let status = 0;
    const context: TeamApiRequestContext = {
      request,
      response: new ServerResponse(request),
      method: "POST",
      url: new URL("http://local/v1/client-computer/presence"),
      protocol: 10,
      capabilities: new Set(["client-computer-v1"]),
      member: {
        id: "member-1",
        role: "member",
        username: "member-1",
        name: "Member",
        email: "",
        avatarUrl: null,
        disabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      token: "tok",
      sessionId: "s-legacy",
      sessionExpiresAt: "2027-01-01T00:00:00.000Z",
      fromChrome: null,
      sentMessage: () => undefined,
      agentLevel: () => "manage",
      json: (nextStatus) => {
        status = nextStatus;
        return "handled";
      },
      empty: (nextStatus) => {
        status = nextStatus;
        return "handled";
      },
    };
    expect(await routeClientComputer(context, hub)).toBe("handled");
    expect(status).toBe(200);
    expect(hub.allComputers()[0]?.tailscaleIps).toEqual(["100.69.73.33"]);

    const lanRequest = new IncomingMessage(new Socket());
    Object.defineProperty(lanRequest.socket, "remoteAddress", { value: "::ffff:192.168.1.99" });
    lanRequest.method = "POST";
    lanRequest.url = "/v1/client-computer/presence";
    lanRequest.headers = { "content-type": "application/json" };
    lanRequest.push(Buffer.from(JSON.stringify({ sharing: true, computer: computerInfo({ id: "lan-win" }) })));
    lanRequest.push(null);
    const lanContext: TeamApiRequestContext = { ...context, request: lanRequest, sessionId: "s-lan" };
    expect(await routeClientComputer(lanContext, hub)).toBe("handled");
    expect(hub.allComputers().find((entry) => entry.computer.id === "lan-win")?.tailscaleIps).toEqual([]);

    const cappedRequest = new IncomingMessage(new Socket());
    Object.defineProperty(cappedRequest.socket, "remoteAddress", { value: "::ffff:100.99.99.99" });
    cappedRequest.method = "POST";
    cappedRequest.url = "/v1/client-computer/presence";
    cappedRequest.headers = { "content-type": "application/json" };
    cappedRequest.push(
      Buffer.from(
        JSON.stringify({
          sharing: true,
          computer: computerInfo({ id: "capped-win" }),
          tailscaleIps: Array.from({ length: 8 }, (_, index) => `100.64.0.${index + 1}`),
        }),
      ),
    );
    cappedRequest.push(null);
    const cappedContext: TeamApiRequestContext = { ...context, request: cappedRequest, sessionId: "s-capped" };
    expect(await routeClientComputer(cappedContext, hub)).toBe("handled");
    expect(hub.allComputers().find((entry) => entry.computer.id === "capped-win")?.tailscaleIps).toEqual([
      "100.99.99.99",
      "100.64.0.1",
      "100.64.0.2",
      "100.64.0.3",
      "100.64.0.4",
      "100.64.0.5",
      "100.64.0.6",
      "100.64.0.7",
    ]);
    hub.dispose();
  });

  it("deduplicates by IP, hostName, and display name while keeping unshared peers untouched", async () => {
    const tailscale = parseTailscaleStatus(
      JSON.stringify({
        BackendState: "Running",
        Self: {
          ID: "self-id",
          HostName: "omarchy",
          DNSName: "omarchy.tail79a72d.ts.net.",
          OS: "linux",
          TailscaleIPs: ["100.124.150.80"],
          Online: true,
          LastSeen: "0001-01-01T00:00:00Z",
        },
        Peer: {
          p1: {
            ID: "win-id",
            HostName: "ShareX-NB1",
            DNSName: "sharex-nb1.tail79a72d.ts.net.",
            OS: "windows",
            TailscaleIPs: ["100.69.73.33"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          p2: {
            ID: "lap-id",
            HostName: "omarchy-laptop",
            DNSName: "omarchy-laptop.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.87.0.68", "fd7a:115c:a1e0::68"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          p3: {
            ID: "renamed-ip-id",
            HostName: "desk-old",
            DNSName: "desk-old.tail79a72d.ts.net.",
            OS: "darwin",
            TailscaleIPs: ["100.90.0.10", "fd7a:115c:a1e0::10"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          p4: {
            ID: "renamed-host-id",
            HostName: "workstation.corp.example.com",
            DNSName: "workstation.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.90.0.20"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          p5: {
            ID: "nas-id",
            HostName: "diskstation",
            DNSName: "diskstation.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.103.65.26"],
            Online: false,
            LastSeen: "2026-12-20T05:15:00Z",
          },
          p6: {
            ID: "iphone-id",
            HostName: "localhost",
            DNSName: "iphone173.tail79a72d.ts.net.",
            OS: "iOS",
            TailscaleIPs: ["100.68.184.42"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          p7: {
            ID: "muse-id",
            HostName: "muse",
            DNSName: "muse.tail79a72d.ts.net.",
            OS: "",
            TailscaleIPs: ["100.72.155.53"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          p8: {
            ID: "plex-id",
            HostName: "plexserver",
            DNSName: "plexserver.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.100.100.10"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
        },
      }),
    );
    expect(tailscale).not.toBeNull();

    const hub = new ClientComputerHub();
    hub.setPresence("owner-1", "s1", {
      sharing: true,
      computer: computerInfo({ id: "c-win", name: "ShareX-NB1", platform: "win32" }),
    });
    hub.setPresence("owner-1", "s2", {
      sharing: true,
      computer: computerInfo({ id: "c-lap", name: "omarchy-laptop", platform: "linux" }),
    });
    hub.setPresence("owner-1", "s3", {
      sharing: true,
      computer: computerInfo({ id: "c-renamed-ip", name: "Studio Mac Renamed", platform: "darwin" }),
      hostName: "diskstation",
      tailscaleIps: ["fd7a:115c:a1e0::10"],
    });
    hub.setPresence("owner-1", "s4", {
      sharing: true,
      computer: computerInfo({ id: "c-renamed-host", name: "Renamed Linux Box", platform: "linux" }),
      hostName: "workstation.local.",
    });
    hub.setPresence("owner-1", "s5", {
      sharing: true,
      computer: computerInfo({ id: "c-localhost", name: "localhost", platform: "linux" }),
      hostName: "localhost.localdomain",
    });
    hub.setPresence("owner-1", "s6", {
      sharing: true,
      computer: computerInfo({ id: "c-wrong-os", name: "plexserver", platform: "win32" }),
      hostName: "plexserver",
    });

    const service = new TeamComputersService({
      onlineComputers: () => hub.allComputers(),
      seenComputers: () => [],
      listMembers: () => [{ id: "owner-1", name: "Mike", username: "mike" }],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-id",
      readTailscale: async () => tailscale,
    });

    const ownerSnap = decodeTeamComputersSnapshot(await service.read({ memberId: "owner-1", isOwner: true }));
    expect(ownerSnap.shared.find((item) => item.id === "c-win")).toMatchObject({
      tailscaleName: "sharex-nb1",
      tailscaleIp: "100.69.73.33",
    });
    expect(ownerSnap.shared.find((item) => item.id === "c-lap")).toMatchObject({
      tailscaleName: "omarchy-laptop",
      tailscaleIp: "100.87.0.68",
    });
    expect(ownerSnap.shared.find((item) => item.id === "c-renamed-ip")).toMatchObject({
      tailscaleName: "desk-old",
      tailscaleIp: "100.90.0.10",
    });
    expect(ownerSnap.shared.find((item) => item.id === "c-renamed-host")).toMatchObject({
      tailscaleName: "workstation",
      tailscaleIp: "100.90.0.20",
    });
    expect(ownerSnap.shared.find((item) => item.id === "c-localhost")?.tailscaleIp).toBeUndefined();
    expect(ownerSnap.shared.find((item) => item.id === "c-wrong-os")?.tailscaleIp).toBeUndefined();
    expect(ownerSnap.network?.map((peer) => peer.name)).toEqual(["iphone173", "muse", "plexserver", "diskstation"]);

    const memberSnap = decodeTeamComputersSnapshot(await service.read({ memberId: "owner-1", isOwner: false }));
    expect("network" in memberSnap).toBe(false);
    for (const item of memberSnap.shared) {
      expect("tailscaleIp" in item).toBe(false);
      expect("tailscaleName" in item).toBe(false);
      expect("hostName" in item).toBe(false);
      expect("tailscaleIps" in item).toBe(false);
    }
    hub.dispose();
  });

  it("persists hostName and tailscaleIps for offline merge without storing private fields", async () => {
    const dir = await makeTempDir();
    const file = join(dir, CLIENT_COMPUTER_SEEN_FILE);
    const store1 = new ClientComputerSeenStore(file);
    const hub1 = new ClientComputerHub(
      undefined,
      () => null,
      (event) => {
        store1.record(event);
      },
    );
    hub1.setPresence("member-1", "s1", {
      sharing: true,
      computer: computerInfo({
        id: "c-off",
        name: "Renamed Offline PC",
        platform: "win32",
        home: "/Users/secret",
      }),
      hostName: "ShareX-NB1",
      tailscaleIps: ["100.69.73.33"],
    });
    hub1.sessionEnded("s1");
    await Effect.runPromise(store1.persist());
    hub1.dispose();

    const rawFile = await readFile(file, "utf8");
    expect(rawFile).not.toContain("/Users/secret");
    expect(rawFile).not.toContain("home");
    expect(rawFile).not.toContain("shell");
    expect(rawFile).not.toContain("machineHash");
    expect(rawFile).toContain('"hostName":"ShareX-NB1"');
    expect(rawFile).toContain('"tailscaleIps":["100.69.73.33"]');

    const store2 = new ClientComputerSeenStore(file);
    await Effect.runPromise(store2.load());
    expect(
      store2.record({
        memberId: "member-1",
        computer: computerInfo({ id: "c-off", name: "Renamed Offline PC", platform: "win32" }),
        hostName: "ShareX-NB1",
        tailscaleIps: ["100.69.73.33"],
        online: true,
        at: Date.now() + 1_000,
      }),
    ).toBe(false);
    expect(
      store2.record({
        memberId: "member-1",
        computer: computerInfo({ id: "c-off", name: "Renamed Offline PC", platform: "win32" }),
        hostName: "ShareX-NB1",
        tailscaleIps: ["100.69.73.99"],
        online: true,
        at: Date.now() + 1_000,
      }),
    ).toBe(true);

    const store3 = new ClientComputerSeenStore(file);
    await Effect.runPromise(store3.load());
    const tailscale = parseTailscaleStatus(
      JSON.stringify({
        BackendState: "Running",
        Self: {
          ID: "self-id",
          HostName: "omarchy",
          DNSName: "omarchy.tail79a72d.ts.net.",
          OS: "linux",
          TailscaleIPs: ["100.124.150.80"],
          Online: true,
          LastSeen: "0001-01-01T00:00:00Z",
        },
        Peer: {
          p1: {
            ID: "win-id",
            HostName: "ShareX-NB1",
            DNSName: "sharex-nb1.tail79a72d.ts.net.",
            OS: "windows",
            TailscaleIPs: ["100.69.73.33"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
        },
      }),
    );

    const service = new TeamComputersService({
      onlineComputers: () => [],
      seenComputers: () => store3.list(),
      listMembers: () => [{ id: "member-1", name: "Jas", username: "jas" }],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "server-id",
      readTailscale: async () => tailscale,
    });

    const ownerSnap = decodeTeamComputersSnapshot(await service.read({ memberId: "owner-1", isOwner: true }));
    expect(ownerSnap.shared[0]).toMatchObject({
      id: "c-off",
      online: false,
      tailscaleName: "sharex-nb1",
      tailscaleIp: "100.69.73.33",
    });
    expect("network" in ownerSnap).toBe(false);
  });

  it("omits peers that duplicate the server and breaks ties by online then platform", async () => {
    const tailscale = parseTailscaleStatus(
      JSON.stringify({
        BackendState: "Running",
        Self: null,
        Peer: {
          s1: {
            ID: "srv-peer",
            HostName: "omarchy",
            DNSName: "omarchy.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.124.150.80"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          off: {
            ID: "lap-off",
            HostName: "field-box",
            DNSName: "field-box.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.80.0.1"],
            Online: false,
            LastSeen: "2026-12-20T00:00:00Z",
          },
          onOther: {
            ID: "lap-other",
            HostName: "field-box",
            DNSName: "field-box.tail79a72d.ts.net.",
            OS: "",
            TailscaleIPs: ["100.80.0.2"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
          onExact: {
            ID: "lap-exact",
            HostName: "field-box",
            DNSName: "field-box.tail79a72d.ts.net.",
            OS: "linux",
            TailscaleIPs: ["100.80.0.3"],
            Online: true,
            LastSeen: "0001-01-01T00:00:00Z",
          },
        },
      }),
    );

    const service = new TeamComputersService({
      onlineComputers: () => [
        {
          memberId: "owner-1",
          computer: computerInfo({ id: "c-field", name: "field-box", platform: "linux" }),
        },
      ],
      seenComputers: () => [],
      listMembers: () => [{ id: "owner-1", name: "Mike", username: "mike" }],
      serverName: () => "omarchy",
      serverPlatform: () => "linux",
      serverComputerId: () => "srv-id",
      readTailscale: async () => tailscale,
    });

    const snap = await service.read({ memberId: "owner-1", isOwner: true });
    expect(snap.server.tailscaleName).toBe("omarchy");
    expect(snap.server.tailscaleIp).toBe("100.124.150.80");
    expect(snap.shared[0]?.tailscaleIp).toBe("100.80.0.3");
    expect(snap.network?.map((peer) => peer.id)).toEqual(["lap-other", "lap-off"]);
  });
});
