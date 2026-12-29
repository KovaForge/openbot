import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import {
  AGENT_RUNTIME_ATTENTION_LIMIT,
  decodeApprovalsInboxListResponse,
  decodeApprovalsLiveAttentionResponse,
  isAgentEvent,
  type TeamMemberSummary,
} from "@openbot/contracts/ipc";
import {
  APPROVALS_INBOX_CAPABILITY,
  APPROVALS_INBOX_ROUTES,
  approvalsInboxEvent,
} from "@openbot/contracts/team-protocol/approvals-inbox-v1";
import { teamCapabilitiesForProtocol } from "@openbot/contracts/team-protocol/current";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { ApprovalsInboxService } from "../../backend/approvals/service";
import { routeApprovalsInbox } from "./route-approvals-inbox";

function member(id: string): TeamMemberSummary {
  return {
    id,
    username: id,
    email: `${id}@example.com`,
    name: id,
    role: "member",
    createdAt: "2026-12-29T00:00:00.000Z",
    disabled: false,
    avatarUrl: null,
  };
}

function makeRequest(pathname: string, method: string, body: unknown): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.url = pathname;
  request.method = method;
  request.headers = { "content-type": "application/json" };
  request.push(Buffer.from(JSON.stringify(body), "utf8"));
  request.push(null);
  return request;
}

describe("routeApprovalsInbox", () => {
  it("exposes approvals-inbox-v1 capability and zero-payload event", () => {
    expect(teamCapabilitiesForProtocol(10)).toContain(APPROVALS_INBOX_CAPABILITY);
    expect(approvalsInboxEvent({ type: "approvals-inbox-changed" })).toEqual({ type: "approvals-inbox-changed" });
    expect(isAgentEvent({ type: "approvals-inbox-changed" })).toBe(true);
  });

  it("gates routes on capability and enforces member scoping for list, resolve, and live attention", async () => {
    const inbox = new ApprovalsInboxService();
    const itemA = await Effect.runPromise(
      inbox.create({
        targetMemberId: "member-a",
        kind: "approval",
        title: "A approval",
        summary: "Only A should see this.",
        externalUrl: "https://github.com/fiscava/ShareX-Lite/actions/runs/42",
      }),
    );
    await Effect.runPromise(
      inbox.create({
        targetMemberId: "member-b",
        kind: "decision",
        title: "B decision",
        summary: "Only B should see this.",
      }),
    );

    const manyPrompts = Array.from({ length: AGENT_RUNTIME_ATTENTION_LIMIT + 3 }, (_, index) => ({
      requestId: `prompt-${index}`,
      agentId: index === 0 ? "agent-hidden" : "agent-visible",
      threadId: `thread-${index}`,
      turnId: `turn-${index}`,
      questions: [
        {
          id: `q-${index}`,
          header: "Confirm",
          question: `Question ${index}?`,
          isSecret: false,
          options: null,
        },
      ],
    }));

    const agents = {
      listAgents: () => [{ id: "agent-visible" }, { id: "agent-hidden" }, { id: "agent-no-access" }],
      listApprovalsInbox: (memberId: string) => ({ items: inbox.list(memberId) }),
      resolveApprovalInboxItem: (memberId: string, input: Parameters<ApprovalsInboxService["resolve"]>[1]) =>
        inbox.resolve(memberId, input),
      listApprovalsLiveAttention: (agentIds: ReadonlySet<string>) => ({
        pendingPrompts: manyPrompts.filter((prompt) => agentIds.has(prompt.agentId)),
        pendingApprovals: [],
        pendingBrowserTakeovers: [],
      }),
    };

    const call = async (
      pathname: string,
      opts: { memberId?: string; caps?: string[]; body?: unknown; method?: string } = {},
    ) => {
      const captured: { status: number; payload: unknown } = { status: 0, payload: undefined };
      const outcome = await routeApprovalsInbox(
        {
          method: opts.method ?? "POST",
          url: new URL(`http://team.local${pathname}`),
          capabilities: new Set(opts.caps ?? [APPROVALS_INBOX_CAPABILITY]),
          member: member(opts.memberId ?? "member-a"),
          agentLevel: (agentId) => (agentId === "agent-no-access" ? "none" : "chat"),
          request: makeRequest(pathname, opts.method ?? "POST", opts.body ?? {}),
          json: (statusCode, payload) => {
            captured.status = statusCode;
            captured.payload = payload;
            return "handled";
          },
        },
        agents,
        new Set(["agent-hidden"]),
      );
      return { outcome, captured };
    };

    expect((await call("/v1/other")).outcome).toBe("unmatched");
    expect((await call(APPROVALS_INBOX_ROUTES.list, { method: "GET" })).outcome).toBe("unmatched");
    await expect(call(APPROVALS_INBOX_ROUTES.list, { caps: [] })).rejects.toThrow();

    const listA = await call(APPROVALS_INBOX_ROUTES.list, { memberId: "member-a" });
    expect(listA.outcome).toBe("handled");
    expect(decodeApprovalsInboxListResponse(listA.captured.payload).items.map((item) => item.title)).toEqual([
      "A approval",
    ]);

    const listB = await call(APPROVALS_INBOX_ROUTES.list, { memberId: "member-b" });
    expect(decodeApprovalsInboxListResponse(listB.captured.payload).items.map((item) => item.title)).toEqual([
      "B decision",
    ]);

    await expect(
      call(APPROVALS_INBOX_ROUTES.resolve, {
        memberId: "member-b",
        body: { id: itemA.item.id, status: "approved" },
      }),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      call(APPROVALS_INBOX_ROUTES.resolve, {
        memberId: "member-a",
        body: { id: itemA.item.id, status: "invalid" },
      }),
    ).rejects.toMatchObject({ status: 400 });

    const resolvedA = await call(APPROVALS_INBOX_ROUTES.resolve, {
      memberId: "member-a",
      body: { id: itemA.item.id, status: "approved", note: "Ship v0.4.0" },
    });
    expect(resolvedA.captured.status).toBe(200);
    expect(resolvedA.captured.payload).toMatchObject({
      id: itemA.item.id,
      status: "approved",
      resolutionNote: "Ship v0.4.0",
    });

    const live = await call(APPROVALS_INBOX_ROUTES.live, { memberId: "member-a" });
    const decodedLive = decodeApprovalsLiveAttentionResponse(live.captured.payload);
    expect(decodedLive.pendingPrompts).toHaveLength(AGENT_RUNTIME_ATTENTION_LIMIT + 2);
    expect(decodedLive.pendingPrompts.every((prompt) => prompt.agentId === "agent-visible")).toBe(true);
  });
});
