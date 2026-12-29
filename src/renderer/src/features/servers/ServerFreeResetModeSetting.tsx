import {
  type FreeResetModeFamily,
  type FreeResetModeSettings,
  type FreeResetModeStatus,
  type OpenBotDesktopApi,
  withoutWorkflowBuilder,
} from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
  Switch,
} from "@openbot/ui";
import type { RoleAgent } from "@openbot/ui/features/servers/ServerRoles";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { type ServerBallastOptions, ServerBallastSetting } from "./ServerBallastSetting";
import { ServerSettingPendingControl } from "./ServerSettingPendingControl";

export type HostFreeResetModeCalls = Pick<
  OpenBotDesktopApi["hostAdmin"],
  "getFreeResetMode" | "setFreeResetMode" | "stopFreeResetMode"
>;

export interface ServerFreeResetModeOptions {
  calls?: HostFreeResetModeCalls;
  ballast?: ServerBallastOptions;
}

const FAMILY_LABELS = {
  google: "server.freeResetMode.family.google",
  anthropic: "server.freeResetMode.family.anthropic",
  openai: "server.freeResetMode.family.openai",
} as const satisfies Record<FreeResetModeFamily, AppTextKey>;

const lastStatus = new Map<string, FreeResetModeStatus>();

export function ServerFreeResetModeSetting(
  props: ServerFreeResetModeOptions & {
    serverId: string;
    menuMount?: HTMLElement | undefined;
    agents?: readonly RoleAgent[] | undefined;
    agentsLoaded?: boolean | undefined;
    agentsLoadFailed?: boolean | undefined;
    disabled: boolean;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, errorMessage, format } = useText();
  const calls = (): HostFreeResetModeCalls => props.calls ?? window.openbot.hostAdmin;
  const [status, setStatus] = createSignal<FreeResetModeStatus | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  let generation = 0;

  function load(serverId: string): void {
    const current = ++generation;
    untrack(calls)
      .getFreeResetMode(serverId)
      .then(
        (next) => {
          if (current !== generation) return;
          lastStatus.set(serverId, next);
          setStatus(next);
          setLoadError(null);
          setLoaded(true);
        },
        (error: unknown) => {
          if (current !== generation) return;
          if (!untrack(loaded)) {
            lastStatus.delete(serverId);
            setStatus(null);
          }
          setLoadError(errorMessage(error, t("server.freeResetMode.loadFailed")));
        },
      );
  }

  createEffect(
    () => props.serverId,
    (serverId) => {
      setStatus(lastStatus.get(serverId) ?? null);
      setLoadError(null);
      setLoaded(false);
      load(serverId);
    },
  );

  const visibleAgents = createMemo(() => withoutWorkflowBuilder(props.agents ?? []));
  const excludedSet = createMemo(() => new Set(status()?.settings.excludedAgentIds ?? []));

  function save(patch: Partial<FreeResetModeSettings>): void {
    const current = status();
    if (!current) return;
    const nextExcludedAgentIds = patch.excludedAgentIds ?? current.settings.excludedAgentIds;
    const nextSettings: FreeResetModeSettings = {
      overrideMixedModelFamilies: patch.overrideMixedModelFamilies ?? current.settings.overrideMixedModelFamilies,
      autoScheduleCrossModelReview: patch.autoScheduleCrossModelReview ?? current.settings.autoScheduleCrossModelReview,
      excludedAgentIds: [...nextExcludedAgentIds],
    };
    const sameExcluded =
      nextSettings.excludedAgentIds.length === current.settings.excludedAgentIds.length &&
      nextSettings.excludedAgentIds.every((id, index) => id === current.settings.excludedAgentIds[index]);
    if (
      nextSettings.overrideMixedModelFamilies === current.settings.overrideMixedModelFamilies &&
      nextSettings.autoScheduleCrossModelReview === current.settings.autoScheduleCrossModelReview &&
      sameExcluded
    ) {
      return;
    }
    const serverId = props.serverId;
    const request = ++generation;
    void props.run("freeResetMode", async () => {
      const next = await calls().setFreeResetMode(nextSettings, serverId);
      lastStatus.set(serverId, next);
      if (request === generation) setStatus(next);
    });
  }

  function toggleExcluded(agentId: string, excluded: boolean): void {
    const current = status();
    if (!current) return;
    const next = new Set(current.settings.excludedAgentIds);
    if (excluded) next.add(agentId);
    else next.delete(agentId);
    save({ excludedAgentIds: [...next] });
  }

  function stop(): void {
    const serverId = props.serverId;
    const request = ++generation;
    void props.run("freeResetModeStop", async () => {
      const next = await calls().stopFreeResetMode(serverId);
      lastStatus.set(serverId, next);
      if (request === generation) setStatus(next);
    });
  }

  const statusText = (current: FreeResetModeStatus) => {
    const parts: string[] = [];
    if (current.damaged) {
      parts.push(t("server.freeResetMode.statusDamaged"));
    } else if (current.phase === "active" && current.family && current.until) {
      parts.push(
        t("server.freeResetMode.statusActive", {
          family: t(FAMILY_LABELS[current.family]),
          until: format.date(new Date(current.until), {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
        }),
      );
    } else if (current.phase === "restoring" && current.family) {
      parts.push(
        t("server.freeResetMode.statusRestoring", {
          family: t(FAMILY_LABELS[current.family]),
        }),
      );
    } else {
      parts.push(t("server.freeResetMode.statusOff"));
    }
    if (current.problemCount > 0) {
      parts.push(t("server.freeResetMode.statusProblems", { count: current.problemCount }));
    }
    return parts.join(" ");
  };

  const heading = () => (props.ballast ? t("server.ballast.title") : t("server.freeResetMode.title"));

  return (
    <SettingsSection title={heading()}>
      <Show when={props.ballast}>
        {(ballast) => (
          <ServerBallastSetting
            {...ballast()}
            serverId={props.serverId}
            menuMount={props.menuMount}
            agents={visibleAgents()}
            disabled={props.disabled}
            run={props.run}
          />
        )}
      </Show>
      <ItemGroup class="settings-modal-card">
        <Item>
          <ItemContent>
            <ItemTitle>{t("server.freeResetMode.status")}</ItemTitle>
            <ItemDescription>
              <Show
                when={loadError()}
                fallback={
                  <Show when={status()}>{(current) => <span aria-live="polite">{statusText(current())}</span>}</Show>
                }
              >
                {(message) => <span role="alert">{message()}</span>}
              </Show>
            </ItemDescription>
          </ItemContent>
          <Show
            when={status()}
            fallback={
              <Show when={loadError() === null}>
                <ServerSettingPendingControl />
              </Show>
            }
          >
            {(current) => (
              <Show when={current().phase !== "idle"}>
                <ItemActions>
                  <Button size="sm" variant="outline" disabled={props.disabled || !loaded()} onClick={stop}>
                    {t("server.freeResetMode.stop")}
                  </Button>
                </ItemActions>
              </Show>
            )}
          </Show>
        </Item>
        <Item>
          <ItemContent>
            <ItemTitle id="server-settings-free-reset-override-label">
              {t("server.freeResetMode.overrideMixedModels")}
            </ItemTitle>
            <ItemDescription>{t("server.freeResetMode.overrideMixedModelsDescription")}</ItemDescription>
          </ItemContent>
          <Show when={status()} fallback={loadError() === null ? <ServerSettingPendingControl /> : undefined}>
            {(current) => (
              <ItemActions>
                <Switch
                  checked={current().settings.overrideMixedModelFamilies}
                  disabled={props.disabled || !loaded()}
                  onChange={(checked) => save({ overrideMixedModelFamilies: checked })}
                  aria-labelledby="server-settings-free-reset-override-label"
                />
              </ItemActions>
            )}
          </Show>
        </Item>
        <Item>
          <ItemContent>
            <ItemTitle id="server-settings-free-reset-review-label">
              {t("server.freeResetMode.autoCrossModelReview")}
            </ItemTitle>
            <ItemDescription>{t("server.freeResetMode.autoCrossModelReviewDescription")}</ItemDescription>
          </ItemContent>
          <Show when={status()} fallback={loadError() === null ? <ServerSettingPendingControl /> : undefined}>
            {(current) => (
              <ItemActions>
                <Switch
                  checked={current().settings.autoScheduleCrossModelReview}
                  disabled={props.disabled || !loaded()}
                  onChange={(checked) => save({ autoScheduleCrossModelReview: checked })}
                  aria-labelledby="server-settings-free-reset-review-label"
                />
              </ItemActions>
            )}
          </Show>
        </Item>
        <Item>
          <ItemContent>
            <ItemTitle>{t("server.freeResetMode.excludedAgents")}</ItemTitle>
            <ItemDescription>{t("server.freeResetMode.excludedAgentsDescription")}</ItemDescription>
          </ItemContent>
        </Item>
        <Show
          when={visibleAgents().length > 0}
          fallback={
            <Show when={!props.agentsLoadFailed} fallback={undefined}>
              <Show
                when={props.agentsLoaded ?? true}
                fallback={
                  <Item class="settings-modal-row">
                    <ItemContent>
                      <ServerSettingPendingControl />
                    </ItemContent>
                  </Item>
                }
              >
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemDescription>{t("server.freeResetMode.excludedAgentsEmpty")}</ItemDescription>
                  </ItemContent>
                </Item>
              </Show>
            </Show>
          }
        >
          <For each={visibleAgents()} keyed={(agent) => agent.id}>
            {(agent) => (
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{agent().name}</ItemTitle>
                  <Show when={agent().title}>{(title) => <ItemDescription>{title()}</ItemDescription>}</Show>
                </ItemContent>
                <Show when={status()} fallback={loadError() === null ? <ServerSettingPendingControl /> : undefined}>
                  <ItemActions>
                    <Switch
                      checked={excludedSet().has(agent().id)}
                      disabled={props.disabled || !loaded()}
                      onChange={(checked) => toggleExcluded(agent().id, checked)}
                      aria-label={t("server.freeResetMode.excludeAgent", { name: agent().name })}
                    />
                  </ItemActions>
                </Show>
              </Item>
            )}
          </For>
        </Show>
      </ItemGroup>
    </SettingsSection>
  );
}
