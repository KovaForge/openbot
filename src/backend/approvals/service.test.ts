import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSafeApprovalExternalUrl } from "@openbot/contracts/ipc-approvals-inbox";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { approvalItemsToolSchema, runApprovalItemsTool } from "../agent/approval-items-tools";
import {
  APPROVALS_INBOX_FILE,
  ApprovalInboxNotFoundError,
  ApprovalInboxValidationError,
  ApprovalsInboxService,
  createApprovalsInboxFileStore,
} from "./service";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openbot-approvals-inbox-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("isSafeApprovalExternalUrl", () => {
  it("allows http and https URLs and rejects unsafe schemes", () => {
    expect(isSafeApprovalExternalUrl("https://github.com/fiscava/ShareX-Lite/actions/runs/1")).toBe(true);
    expect(isSafeApprovalExternalUrl("http://localhost:3000/approvals")).toBe(true);
    expect(isSafeApprovalExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeApprovalExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeApprovalExternalUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeApprovalExternalUrl("ftp://example.com/file")).toBe(false);
    expect(isSafeApprovalExternalUrl("https://example.com/path with spaces")).toBe(false);
    expect(isSafeApprovalExternalUrl("https://example.com/\nnewline")).toBe(false);
    expect(isSafeApprovalExternalUrl("")).toBe(false);
  });
});

describe("ApprovalsInboxService", () => {
  it("persists items atomically with 0600 permissions and reloads them", async () => {
    const path = join(makeTempDir(), APPROVALS_INBOX_FILE);
    const changes: string[] = [];
    let clock = Date.parse("2026-12-29T01:00:00.000Z");

    const service = new ApprovalsInboxService({
      store: createApprovalsInboxFileStore(path),
      changed: (memberId) => changes.push(memberId),
      now: () => clock,
    });
    await Effect.runPromise(service.restore());

    const created = await Effect.runPromise(
      service.create({
        targetMemberId: "member-a",
        kind: "approval",
        title: "Approve windows-signing deployment",
        summary: "ShareX-Lite v0.4.0 is waiting on GitHub environment approval.",
        recommendation: "Approve once smoke tests are green.",
        externalUrl: "https://github.com/fiscava/ShareX-Lite/actions/runs/123",
        externalLabel: "Review in GitHub",
        dedupeKey: "gh-deploy:fiscava/ShareX-Lite:v0.4.0:windows-signing",
        sourceAgentId: "agent-1",
        sourceChannelId: "channel-1",
        sourceThreadId: "thread-1",
        sourceLabel: "OpenBot Dev",
      }),
    );

    expect(created.upserted).toBe(false);
    expect(created.item.status).toBe("pending");
    expect("targetMemberId" in created.item).toBe(false);
    expect(changes).toEqual(["member-a"]);

    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }

    clock += 60_000;
    const reloaded = new ApprovalsInboxService({
      store: createApprovalsInboxFileStore(path),
      now: () => clock,
    });
    await Effect.runPromise(reloaded.restore());
    const items = reloaded.list("member-a");
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual(created.item);
  });

  it("upserts matching pending items by dedupeKey and creates a fresh item after resolution", async () => {
    const path = join(makeTempDir(), APPROVALS_INBOX_FILE);
    let clock = Date.parse("2026-12-29T01:00:00.000Z");
    const service = new ApprovalsInboxService({
      store: createApprovalsInboxFileStore(path),
      now: () => clock,
    });
    await Effect.runPromise(service.restore());

    const first = await Effect.runPromise(
      service.create({
        targetMemberId: "member-a",
        kind: "approval",
        title: "First title",
        summary: "First summary",
        dedupeKey: "deploy:v1",
      }),
    );

    clock += 10_000;
    const updated = await Effect.runPromise(
      service.create({
        targetMemberId: "member-a",
        kind: "decision",
        title: "Updated title",
        summary: "Updated summary",
        recommendation: "Wait for CI.",
        dedupeKey: "deploy:v1",
      }),
    );

    expect(updated.upserted).toBe(true);
    expect(updated.item.id).toBe(first.item.id);
    expect(updated.item.createdAt).toBe(first.item.createdAt);
    expect(updated.item.updatedAt).not.toBe(first.item.updatedAt);
    expect(updated.item.kind).toBe("decision");
    expect(updated.item.title).toBe("Updated title");
    expect(service.list("member-a")).toHaveLength(1);

    clock += 10_000;
    const resolved = await Effect.runPromise(
      service.resolve("member-a", { id: first.item.id, status: "approved", note: "Ship it" }),
    );
    expect(resolved.status).toBe("approved");
    expect(resolved.resolutionNote).toBe("Ship it");
    expect(resolved.resolvedAt).toBe(new Date(clock).toISOString());

    clock += 10_000;
    const next = await Effect.runPromise(
      service.create({
        targetMemberId: "member-a",
        kind: "approval",
        title: "New pending check",
        summary: "Second run waiting.",
        dedupeKey: "deploy:v1",
      }),
    );
    expect(next.upserted).toBe(false);
    expect(next.item.id).not.toBe(first.item.id);
    expect(service.list("member-a", "pending")).toHaveLength(1);
    expect(service.list("member-a", "resolved")).toHaveLength(1);
  });

  it("enforces strict multi-member isolation and safe URL validation", async () => {
    const service = new ApprovalsInboxService();
    const created = await Effect.runPromise(
      service.create({
        targetMemberId: "member-a",
        kind: "approval",
        title: "Private approval",
        summary: "Member A only",
        dedupeKey: "private-key",
      }),
    );

    expect(service.list("member-b")).toEqual([]);
    await expect(
      Effect.runPromise(service.resolve("member-b", { id: created.item.id, status: "approved" })),
    ).rejects.toBeInstanceOf(ApprovalInboxNotFoundError);
    await expect(
      Effect.runPromise(service.resolve("member-b", { dedupeKey: "private-key", status: "declined" })),
    ).rejects.toBeInstanceOf(ApprovalInboxNotFoundError);
    await expect(Effect.runPromise(service.dismiss("member-b", { id: created.item.id }))).rejects.toBeInstanceOf(
      ApprovalInboxNotFoundError,
    );

    await expect(
      Effect.runPromise(
        service.create({
          targetMemberId: "member-a",
          kind: "approval",
          title: "Bad link",
          summary: "Should fail",
          externalUrl: "javascript:alert(1)",
        }),
      ),
    ).rejects.toBeInstanceOf(ApprovalInboxValidationError);

    expect(service.list("member-a")).toHaveLength(1);
  });

  it("prunes oldest resolved items past 100 while keeping pending items intact", async () => {
    let clock = Date.parse("2026-12-29T00:00:00.000Z");
    const service = new ApprovalsInboxService({ now: () => clock });

    const pending = await Effect.runPromise(
      service.create({
        targetMemberId: "member-a",
        kind: "approval",
        title: "Keep me pending",
        summary: "Must survive pruning",
      }),
    );

    const createdIds: string[] = [];
    for (let index = 0; index < 105; index += 1) {
      clock += 1_000;
      const { item } = await Effect.runPromise(
        service.create({
          targetMemberId: "member-a",
          kind: "decision",
          title: `Resolved ${index}`,
          summary: `Item ${index}`,
        }),
      );
      createdIds.push(item.id);
      await Effect.runPromise(service.resolve("member-a", { id: item.id, status: "done" }));
    }

    const all = service.list("member-a");
    expect(all.filter((item) => item.status === "pending").map((item) => item.id)).toEqual([pending.item.id]);
    const resolved = all.filter((item) => item.status !== "pending");
    expect(resolved).toHaveLength(100);
    expect(resolved.some((item) => item.id === createdIds[0])).toBe(false);
    expect(resolved.some((item) => item.id === createdIds[104])).toBe(true);
  });
});

describe("runApprovalItemsTool", () => {
  it("supports create, upsert, list, resolve, and dismiss scoped to the caller member", async () => {
    const service = new ApprovalsInboxService();
    const contextA = {
      targetMemberId: "member-a",
      sourceAgentId: "agent-mikhail",
      sourceChannelId: "chan-dev",
      sourceThreadId: "thread-1",
      sourceLabel: "OpenBot Dev",
    };
    const contextB = {
      ...contextA,
      targetMemberId: "member-b",
    };

    const created = await Effect.runPromise(
      runApprovalItemsTool(
        service,
        approvalItemsToolSchema.parse({
          action: "create",
          kind: "approval",
          title: "Release v0.4.0 signing",
          summary: "Waiting for owner approval.",
          externalUrl: "https://github.com/fiscava/ShareX-Lite/actions/runs/9",
          externalLabel: "Open run",
          dedupeKey: "release:0.4.0",
        }),
        contextA,
      ),
    );
    expect(created.success).toBe(true);
    const createdBody = JSON.parse(created.contentItems[0]?.type === "inputText" ? created.contentItems[0].text : "{}");
    expect(createdBody.upserted).toBe(false);

    const upserted = await Effect.runPromise(
      runApprovalItemsTool(
        service,
        approvalItemsToolSchema.parse({
          action: "create",
          kind: "approval",
          title: "Release v0.4.0 signing (updated)",
          summary: "Updated run link.",
          dedupeKey: "release:0.4.0",
        }),
        contextA,
      ),
    );
    expect(upserted.success).toBe(true);
    const upsertedBody = JSON.parse(
      upserted.contentItems[0]?.type === "inputText" ? upserted.contentItems[0].text : "{}",
    );
    expect(upsertedBody.upserted).toBe(true);
    expect(upsertedBody.item.id).toBe(createdBody.item.id);

    const memberBList = await Effect.runPromise(
      runApprovalItemsTool(service, approvalItemsToolSchema.parse({ action: "list", status: "all" }), contextB),
    );
    expect(memberBList.success).toBe(true);
    expect(
      JSON.parse(memberBList.contentItems[0]?.type === "inputText" ? memberBList.contentItems[0].text : "{}").items,
    ).toEqual([]);

    const crossResolve = await Effect.runPromise(
      runApprovalItemsTool(
        service,
        approvalItemsToolSchema.parse({
          action: "resolve",
          id: createdBody.item.id,
          status: "approved",
        }),
        contextB,
      ),
    );
    expect(crossResolve.success).toBe(false);

    const resolved = await Effect.runPromise(
      runApprovalItemsTool(
        service,
        approvalItemsToolSchema.parse({
          action: "resolve",
          dedupeKey: "release:0.4.0",
          status: "approved",
          note: "Approved in chat",
        }),
        contextA,
      ),
    );
    expect(resolved.success).toBe(true);

    const second = await Effect.runPromise(
      runApprovalItemsTool(
        service,
        approvalItemsToolSchema.parse({
          action: "create",
          kind: "decision",
          title: "Pick icon style",
          summary: "Option A or B",
          dedupeKey: "icon-style",
        }),
        contextA,
      ),
    );
    expect(second.success).toBe(true);

    const dismissed = await Effect.runPromise(
      runApprovalItemsTool(
        service,
        approvalItemsToolSchema.parse({ action: "dismiss", dedupeKey: "icon-style" }),
        contextA,
      ),
    );
    expect(dismissed.success).toBe(true);
    expect(service.list("member-a", "pending")).toEqual([]);
    expect(service.list("member-a", "resolved")).toHaveLength(1);
    expect(() =>
      approvalItemsToolSchema.parse({
        action: "create",
        kind: "approval",
        title: "Unsafe",
        externalUrl: "javascript:alert(1)",
      }),
    ).toThrow();
  });
});
