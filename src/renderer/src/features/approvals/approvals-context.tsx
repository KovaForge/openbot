import type { AgentRuntimeApproval, BrowserTakeoverRequest } from "@openbot/contracts/ipc";
import { APPROVALS_INBOX_CAPABILITY } from "@openbot/contracts/team-protocol/approvals-inbox-v1";
import { createSimpleContext } from "../../simple-context";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { useServers } from "../servers/servers-context";
import { createApprovalsFeed } from "./approvals-feed";

const LIVE_REFRESH_EVENTS = new Set([
  "prompt",
  "approval",
  "agent-input-resolved",
  "browser-takeover-requested",
  "browser-takeover-resolved",
  "runtime-snapshot",
]);

const context = createSimpleContext({
  name: "ApprovalsProvider",
  init: () => {
    const { activeServer, activeServerId } = useServers();
    let fallbackApprovals: AgentRuntimeApproval[] = [];
    let fallbackTakeovers: BrowserTakeoverRequest[] = [];
    const supported = () => {
      const server = activeServer();
      return server !== undefined && serverSupportsCapability(server, APPROVALS_INBOX_CAPABILITY);
    };
    const ready = () => {
      const server = activeServer();
      return server !== undefined && (server.kind === "local" || server.state === "online");
    };

    const feed = createApprovalsFeed({
      serverId: () => activeServerId() || undefined,
      inboxSupported: supported,
      ready,
      listInbox: (serverId) => window.openbot.agent.listApprovalsInbox(serverId),
      resolveInboxItem: (serverId, input) => window.openbot.agent.resolveApprovalInboxItem(input, serverId),
      listLiveAttention: async (serverId) => {
        if (supported()) return window.openbot.agent.listApprovalsLiveAttention(serverId);
        const pendingPrompts = await window.openbot.agent.listPendingPrompts(serverId).catch(() => []);
        return {
          pendingPrompts,
          pendingApprovals: fallbackApprovals,
          pendingBrowserTakeovers: fallbackTakeovers,
        };
      },
      respondToPrompt: (serverId, input) => window.openbot.agent.respondToPrompt(input, serverId),
      respondToApproval: (serverId, input) => window.openbot.agent.respondToApproval(input, serverId),
      respondToBrowserTakeover: (serverId, input) => window.openbot.agent.respondToBrowserTakeover(input, serverId),
      subscribe: (serverId, handlers) => {
        fallbackApprovals = [];
        fallbackTakeovers = [];
        return window.openbot.agent.onScopedEvent((scoped) => {
          if (scoped.serverId !== serverId) return;
          const event = scoped.event;
          if (event.type === "approvals-inbox-changed") {
            handlers.onInboxChanged();
            return;
          }
          if (event.type === "runtime-snapshot") {
            fallbackApprovals = event.snapshot.pendingApprovals;
            fallbackTakeovers = event.snapshot.pendingBrowserTakeovers;
          }
          if (LIVE_REFRESH_EVENTS.has(event.type)) {
            handlers.onLiveChanged();
          }
        });
      },
    });

    return feed;
  },
});

export const ApprovalsProvider = context.provider;
export const useApprovals = context.use;
