import type {
  SetComputerSharingPolicyInput,
  TeamComputerAgentOption,
  TeamComputerPlatform,
  TeamComputersSnapshot,
  TeamComputerUsageEntry,
  TeamNetworkDevice,
  TeamServerComputer,
  TeamSharedComputer,
} from "@openbot/contracts/team-protocol/team-computers-v1";
import { Button, Cpu, Laptop, Monitor, Server, Smartphone, Switch } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Dynamic } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";

const PLATFORM_LABEL = {
  linux: "computers.platform.linux",
  win32: "computers.platform.win32",
  darwin: "computers.platform.darwin",
  ios: "computers.platform.ios",
  android: "computers.platform.android",
  other: "computers.platform.other",
} as const satisfies Record<TeamComputerPlatform, `computers.platform.${TeamComputerPlatform}`>;

function platformIcon(platform: TeamComputerPlatform, isServer = false) {
  if (isServer) return Server;
  switch (platform) {
    case "darwin":
      return Laptop;
    case "linux":
    case "win32":
      return Monitor;
    case "ios":
    case "android":
      return Smartphone;
    default:
      return Cpu;
  }
}

function formatLastSeen(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.getUTCFullYear() <= 1) return null;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

function StatusRow(props: { online: boolean; label: string }) {
  return (
    <div class="computers-status" data-online={props.online ? "true" : "false"}>
      <span class="computers-status-dot" aria-hidden="true" />
      <span>{props.label}</span>
    </div>
  );
}

function formatActivityTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.getUTCFullYear() <= 1) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  }).format(parsed);
}

function viaLabelKey(via: TeamComputerUsageEntry["via"]) {
  switch (via) {
    case "owner":
      return "computers.activity.viaOwner";
    case "teammate-reply":
      return "computers.activity.viaTeammateReply";
    case "wait":
      return "computers.activity.viaWait";
    case "routine":
      return "computers.activity.viaRoutine";
    case "background":
      return "computers.activity.viaBackground";
    default:
      return "computers.activity.viaDirect";
  }
}

function ComputerOwnerControls(props: {
  computerId: string;
  shareWithOwner: boolean | undefined;
  continueAgentIds: string[] | undefined;
  availableAgents: TeamComputerAgentOption[] | undefined;
  recentUsage: TeamComputerUsageEntry[] | undefined;
  busy: boolean;
  onUpdatePolicy?: ((input: SetComputerSharingPolicyInput) => void) | undefined;
}) {
  const { t, format } = useText();
  const hasContinue = () => props.continueAgentIds !== undefined && props.availableAgents !== undefined;
  const availableIds = createMemo(() => [...new Set((props.availableAgents ?? []).map((agent) => agent.id))]);
  const availableIdSet = createMemo(() => new Set(availableIds()));
  const selectedCount = createMemo(() => {
    const selected = props.continueAgentIds ?? [];
    return availableIds().filter((id) => selected.includes(id)).length;
  });
  const allSelected = () => availableIds().length > 0 && selectedCount() === availableIds().length;
  const toggleAgent = (agentId: string, enabled: boolean) => {
    const update = props.onUpdatePolicy;
    if (!update) return;
    const current = props.continueAgentIds ?? [];
    const next = enabled ? [...new Set([...current, agentId])] : current.filter((id) => id !== agentId);
    update({
      computerId: props.computerId,
      shareWithOwner: props.shareWithOwner === true,
      continueAgentIds: next,
    });
  };
  const toggleAllAgents = (enabled: boolean) => {
    const update = props.onUpdatePolicy;
    if (!update) return;
    const ids = availableIds();
    if (ids.length === 0) return;
    const current = props.continueAgentIds ?? [];
    const idSet = availableIdSet();
    const next = enabled ? [...new Set([...current, ...ids])] : current.filter((id) => !idSet.has(id));
    update({
      computerId: props.computerId,
      shareWithOwner: props.shareWithOwner === true,
      continueAgentIds: next,
    });
  };
  return (
    <Show when={props.shareWithOwner !== undefined || hasContinue() || props.recentUsage !== undefined}>
      <div class="computers-owner-section">
        <Show when={props.shareWithOwner !== undefined && props.onUpdatePolicy}>
          {(update) => {
            const labelId = `computers-share-owner-${props.computerId}`;
            return (
              <div class="computers-policy-row">
                <div class="computers-policy-copy">
                  <span id={labelId} class="computers-policy-title">
                    {t("computers.policy.shareWithOwner")}
                  </span>
                  <span class="computers-policy-hint">{t("computers.policy.shareWithOwnerDescription")}</span>
                </div>
                <Switch
                  checked={props.shareWithOwner === true}
                  disabled={props.busy}
                  aria-labelledby={labelId}
                  onChange={(shareWithOwner) =>
                    update()({
                      computerId: props.computerId,
                      shareWithOwner,
                      ...(props.continueAgentIds === undefined ? {} : { continueAgentIds: props.continueAgentIds }),
                    })
                  }
                />
              </div>
            );
          }}
        </Show>
        <Show when={hasContinue() && props.onUpdatePolicy}>
          <div class="computers-continue-section">
            <div class="computers-policy-copy">
              <span class="computers-policy-title">{t("computers.policy.continueTitle")}</span>
              <span class="computers-policy-hint">{t("computers.policy.continueDescription")}</span>
            </div>
            <Show
              when={(props.availableAgents?.length ?? 0) > 0}
              fallback={<p class="computers-activity-empty">{t("computers.policy.continueEmpty")}</p>}
            >
              <>
                <div class="computers-agent-row computers-agent-row-all">
                  <span class="computers-agent-all-copy">
                    <span id={`computers-continue-all-${props.computerId}`} class="computers-agent-all-label">
                      {t("computers.policy.allAgents")}
                    </span>
                    <span id={`computers-continue-count-${props.computerId}`} class="computers-agent-count" dir="ltr">
                      {t("computers.policy.selectedCount", {
                        selected: format.number(selectedCount()),
                        total: format.number(availableIds().length),
                      })}
                    </span>
                  </span>
                  <Switch
                    checked={allSelected()}
                    disabled={props.busy}
                    aria-labelledby={`computers-continue-all-${props.computerId}`}
                    aria-describedby={`computers-continue-count-${props.computerId}`}
                    onChange={toggleAllAgents}
                  />
                </div>
                <ul class="computers-agent-list">
                  <For each={props.availableAgents ?? []}>
                    {(agent) => {
                      const labelId = `computers-continue-${props.computerId}-${agent.id}`;
                      const checked = () => props.continueAgentIds?.includes(agent.id) === true;
                      return (
                        <li class="computers-agent-row">
                          <span id={labelId} class="computers-agent-name">
                            {agent.name}
                          </span>
                          <Switch
                            checked={checked()}
                            disabled={props.busy}
                            aria-labelledby={labelId}
                            onChange={(enabled) => toggleAgent(agent.id, enabled)}
                          />
                        </li>
                      );
                    }}
                  </For>
                </ul>
              </>
            </Show>
          </div>
        </Show>
        <Show when={props.recentUsage}>
          {(entries) => (
            <div class="computers-activity">
              <span class="computers-activity-title">{t("computers.activity.title")}</span>
              <Show
                when={entries().length > 0}
                fallback={<p class="computers-activity-empty">{t("computers.activity.empty")}</p>}
              >
                <ul class="computers-activity-list">
                  <For each={entries()}>
                    {(entry) => (
                      <li class="computers-activity-item">
                        <span class="computers-activity-who">
                          {entry.requesterName || entry.requesterMemberId} · {entry.agentName || entry.agentId} ·{" "}
                          {entry.action} ({t(viaLabelKey(entry.via))})
                        </span>
                        <time class="computers-activity-time" datetime={entry.at}>
                          {formatActivityTime(entry.at)}
                        </time>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}

function SharedComputerCard(props: {
  computer: TeamSharedComputer;
  availableAgents: TeamComputerAgentOption[] | undefined;
  isCurrent: boolean;
  policyBusy: boolean;
  onUpdatePolicy?: ((input: SetComputerSharingPolicyInput) => void) | undefined;
  onOpenSharingSettings?: ((trigger: HTMLElement) => void) | undefined;
}) {
  const { t } = useText();
  const lastSeen = () => (props.computer.online ? null : formatLastSeen(props.computer.lastSeenAt));
  return (
    <li class="computers-card">
      <div class="computers-card-top">
        <div class="computers-card-identity">
          <span class="computers-icon-wrap" aria-hidden="true">
            <Dynamic component={platformIcon(props.computer.platform)} class="computers-icon" />
          </span>
          <div class="computers-card-heading">
            <h3 class="computers-card-name">{props.computer.name}</h3>
            <span class="computers-card-platform">{t(PLATFORM_LABEL[props.computer.platform])}</span>
          </div>
        </div>
        <Show when={props.isCurrent}>
          <div class="computers-badges">
            <span class="computers-badge">{t("computers.badge.thisComputer")}</span>
          </div>
        </Show>
      </div>
      <StatusRow
        online={props.computer.online}
        label={t(props.computer.online ? "computers.state.online" : "computers.state.offline")}
      />
      <dl class="computers-meta">
        <Show when={props.computer.isOwn || props.computer.memberName}>
          <dt>{t("computers.field.sharedBy")}</dt>
          <dd>{props.computer.isOwn ? t("computers.field.sharedByYou") : props.computer.memberName}</dd>
        </Show>
        <dt>{t("computers.field.access")}</dt>
        <dd>{t(props.computer.access === "full" ? "computers.field.accessFull" : "computers.field.accessAsk")}</dd>
        <Show when={props.computer.computerUse !== undefined}>
          <dt>{t("computers.field.computerUse")}</dt>
          <dd>{t(props.computer.computerUse ? "computers.field.computerUseOn" : "computers.field.computerUseOff")}</dd>
        </Show>
        <Show when={lastSeen()}>
          {(formatted) => (
            <>
              <dt>{t("computers.field.lastSeen")}</dt>
              <dd>
                <time datetime={props.computer.lastSeenAt ?? undefined}>{formatted()}</time>
              </dd>
            </>
          )}
        </Show>
        <Show when={props.computer.tailscaleIp}>
          {(address) => (
            <>
              <dt>{t("computers.field.address")}</dt>
              <dd>{address()}</dd>
            </>
          )}
        </Show>
      </dl>
      <Show when={props.computer.isOwn}>
        <ComputerOwnerControls
          computerId={props.computer.id}
          shareWithOwner={props.computer.shareWithOwner}
          continueAgentIds={props.computer.continueAgentIds}
          availableAgents={props.availableAgents}
          recentUsage={props.computer.recentUsage}
          busy={props.policyBusy}
          onUpdatePolicy={props.onUpdatePolicy}
        />
      </Show>
      <Show when={props.isCurrent && props.onOpenSharingSettings}>
        {(openSettings) => (
          <div class="computers-card-actions">
            <Button variant="outline" size="sm" type="button" onClick={(event) => openSettings()(event.currentTarget)}>
              {t("computers.action.sharingSettings")}
            </Button>
          </div>
        )}
      </Show>
    </li>
  );
}

function ServerComputerCard(props: {
  server: TeamServerComputer;
  availableAgents: TeamComputerAgentOption[] | undefined;
  isCurrent: boolean;
  policyBusy: boolean;
  onUpdatePolicy?: ((input: SetComputerSharingPolicyInput) => void) | undefined;
  onOpenSharingSettings?: ((trigger: HTMLElement) => void) | undefined;
}) {
  const { t } = useText();
  const lastSeen = () => (props.server.sharedOnline === false ? formatLastSeen(props.server.lastSeenAt) : null);
  return (
    <article class="computers-card computers-card-server">
      <div class="computers-card-top">
        <div class="computers-card-identity">
          <span class="computers-icon-wrap" aria-hidden="true">
            <Dynamic component={platformIcon(props.server.platform, true)} class="computers-icon" />
          </span>
          <div class="computers-card-heading">
            <h3 class="computers-card-name">{props.server.name}</h3>
            <span class="computers-card-platform">{t(PLATFORM_LABEL[props.server.platform])}</span>
          </div>
        </div>
        <div class="computers-badges">
          <span class="computers-badge computers-badge-server">{t("computers.badge.server")}</span>
          <Show when={props.isCurrent}>
            <span class="computers-badge">{t("computers.badge.thisComputer")}</span>
          </Show>
        </div>
      </div>
      <StatusRow
        online
        label={
          props.server.sharedOnline === false
            ? `${t("computers.state.online")} · ${t("computers.state.sharingOffline")}`
            : t("computers.state.online")
        }
      />
      <dl class="computers-meta">
        <Show when={props.server.isOwn || props.server.memberName}>
          <dt>{t("computers.field.sharedBy")}</dt>
          <dd>{props.server.isOwn ? t("computers.field.sharedByYou") : props.server.memberName}</dd>
        </Show>
        <Show when={props.server.access}>
          {(access) => (
            <>
              <dt>{t("computers.field.access")}</dt>
              <dd>{t(access() === "full" ? "computers.field.accessFull" : "computers.field.accessAsk")}</dd>
            </>
          )}
        </Show>
        <Show when={props.server.computerUse !== undefined}>
          <dt>{t("computers.field.computerUse")}</dt>
          <dd>{t(props.server.computerUse ? "computers.field.computerUseOn" : "computers.field.computerUseOff")}</dd>
        </Show>
        <Show when={lastSeen()}>
          {(formatted) => (
            <>
              <dt>{t("computers.field.lastSeen")}</dt>
              <dd>
                <time datetime={props.server.lastSeenAt ?? undefined}>{formatted()}</time>
              </dd>
            </>
          )}
        </Show>
        <Show when={props.server.tailscaleIp}>
          {(address) => (
            <>
              <dt>{t("computers.field.address")}</dt>
              <dd>{address()}</dd>
            </>
          )}
        </Show>
      </dl>
      <Show when={props.server.isOwn && props.server.sharedComputerId}>
        {(computerId) => (
          <ComputerOwnerControls
            computerId={computerId()}
            shareWithOwner={props.server.shareWithOwner}
            continueAgentIds={props.server.continueAgentIds}
            availableAgents={props.availableAgents}
            recentUsage={props.server.recentUsage}
            busy={props.policyBusy}
            onUpdatePolicy={props.onUpdatePolicy}
          />
        )}
      </Show>
      <Show when={props.isCurrent && props.onOpenSharingSettings}>
        {(openSettings) => (
          <div class="computers-card-actions">
            <Button variant="outline" size="sm" type="button" onClick={(event) => openSettings()(event.currentTarget)}>
              {t("computers.action.sharingSettings")}
            </Button>
          </div>
        )}
      </Show>
    </article>
  );
}

function NetworkDeviceCard(props: { device: TeamNetworkDevice }) {
  const { t } = useText();
  const lastSeen = () => (props.device.online ? null : formatLastSeen(props.device.lastSeenAt));
  return (
    <li class="computers-card">
      <div class="computers-card-top">
        <div class="computers-card-identity">
          <span class="computers-icon-wrap" aria-hidden="true">
            <Dynamic component={platformIcon(props.device.platform)} class="computers-icon" />
          </span>
          <div class="computers-card-heading">
            <h3 class="computers-card-name">{props.device.name}</h3>
            <span class="computers-card-platform">{t(PLATFORM_LABEL[props.device.platform])}</span>
          </div>
        </div>
        <div class="computers-badges">
          <span class="computers-badge">{t("computers.badge.networkOnly")}</span>
        </div>
      </div>
      <StatusRow
        online={props.device.online}
        label={t(props.device.online ? "computers.state.online" : "computers.state.offline")}
      />
      <dl class="computers-meta">
        <Show when={props.device.address}>
          {(address) => (
            <>
              <dt>{t("computers.field.address")}</dt>
              <dd>{address()}</dd>
            </>
          )}
        </Show>
        <Show when={lastSeen()}>
          {(formatted) => (
            <>
              <dt>{t("computers.field.lastSeen")}</dt>
              <dd>
                <time datetime={props.device.lastSeenAt ?? undefined}>{formatted()}</time>
              </dd>
            </>
          )}
        </Show>
      </dl>
    </li>
  );
}

export interface ComputersPanelProps {
  snapshot: TeamComputersSnapshot | null;
  currentComputerId: string | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  policyBusy?: boolean;
  policyError?: string | null;
  onUpdatePolicy?: ((input: SetComputerSharingPolicyInput) => void) | undefined;
  onOpenSharingSettings?: ((trigger: HTMLElement) => void) | undefined;
}

export function ComputersPanel(props: ComputersPanelProps) {
  const { t } = useText();
  return (
    <Show
      when={!props.error}
      fallback={
        <div class="computers-message computers-message-error" role="alert">
          <span>{props.error}</span>
          <Button variant="outline" size="sm" type="button" onClick={props.onRetry}>
            {t("computers.page.retry")}
          </Button>
        </div>
      }
    >
      <Show when={props.snapshot} fallback={<p class="computers-message">{t("computers.page.loading")}</p>}>
        {(snapshot) => {
          const network = () => snapshot().network ?? [];
          const shared = () => snapshot().shared;
          const serverIsCurrent = () =>
            Boolean(
              props.currentComputerId &&
                snapshot().server.isOwn &&
                snapshot().server.sharedComputerId === props.currentComputerId,
            );
          const hasSharedAny = () => shared().length > 0 || snapshot().server.sharedComputerId !== null;
          return (
            <>
              <Show when={props.policyError}>
                {(message) => (
                  <div class="computers-message computers-message-error computers-policy-error" role="alert">
                    <span>{message()}</span>
                  </div>
                )}
              </Show>
              <section class="computers-group" aria-labelledby="computers-group-shared">
                <div class="computers-group-header">
                  <h2 id="computers-group-shared" class="computers-group-title">
                    {t("computers.group.shared")}
                  </h2>
                </div>
                <Show
                  when={shared().length > 0}
                  fallback={
                    <Show
                      when={!hasSharedAny()}
                      fallback={<p class="computers-group-hint">{t("computers.group.sharedEmpty")}</p>}
                    >
                      <div class="computers-empty">
                        <p class="computers-empty-title">{t("computers.empty.title")}</p>
                        <p class="computers-empty-description">{t("computers.empty.description")}</p>
                        <Show when={props.onOpenSharingSettings}>
                          {(openSettings) => (
                            <Button
                              variant="outline"
                              size="sm"
                              type="button"
                              onClick={(event) => openSettings()(event.currentTarget)}
                            >
                              {t("computers.action.sharingSettings")}
                            </Button>
                          )}
                        </Show>
                      </div>
                    </Show>
                  }
                >
                  <ul class="computers-grid">
                    <For each={shared()}>
                      {(computer) => (
                        <SharedComputerCard
                          computer={computer}
                          availableAgents={snapshot().availableAgents}
                          isCurrent={Boolean(
                            props.currentComputerId && computer.isOwn && computer.id === props.currentComputerId,
                          )}
                          policyBusy={props.policyBusy === true}
                          onUpdatePolicy={props.onUpdatePolicy}
                          onOpenSharingSettings={props.onOpenSharingSettings}
                        />
                      )}
                    </For>
                  </ul>
                </Show>
              </section>

              <section class="computers-group" aria-labelledby="computers-group-server">
                <div class="computers-group-header">
                  <h2 id="computers-group-server" class="computers-group-title">
                    {t("computers.group.server")}
                  </h2>
                </div>
                <div class="computers-grid">
                  <ServerComputerCard
                    server={snapshot().server}
                    availableAgents={snapshot().availableAgents}
                    isCurrent={serverIsCurrent()}
                    policyBusy={props.policyBusy === true}
                    onUpdatePolicy={props.onUpdatePolicy}
                    onOpenSharingSettings={props.onOpenSharingSettings}
                  />
                </div>
              </section>

              <Show when={network().length > 0}>
                <section class="computers-group" aria-labelledby="computers-group-network">
                  <div class="computers-group-header">
                    <h2 id="computers-group-network" class="computers-group-title">
                      {t("computers.group.network")}
                    </h2>
                    <p class="computers-group-hint">{t("computers.group.networkHint")}</p>
                  </div>
                  <ul class="computers-grid">
                    <For each={network()}>{(device) => <NetworkDeviceCard device={device} />}</For>
                  </ul>
                </section>
              </Show>
            </>
          );
        }}
      </Show>
    </Show>
  );
}
