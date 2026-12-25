import type {
  FreeResetModeFamily,
  FreeResetModeSettings,
  FreeResetModeStatus,
  OpenBotDesktopApi,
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
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, Show, untrack } from "solid-js";
import { ServerSettingPendingControl } from "./ServerSettingPendingControl";

export type HostFreeResetModeCalls = Pick<
  OpenBotDesktopApi["hostAdmin"],
  "getFreeResetMode" | "setFreeResetMode" | "stopFreeResetMode"
>;

export interface ServerFreeResetModeOptions {
  calls?: HostFreeResetModeCalls;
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

  function save(patch: Partial<FreeResetModeSettings>): void {
    const current = status();
    if (!current) return;
    const nextSettings: FreeResetModeSettings = {
      overrideMixedModelFamilies: patch.overrideMixedModelFamilies ?? current.settings.overrideMixedModelFamilies,
      autoScheduleCrossModelReview: patch.autoScheduleCrossModelReview ?? current.settings.autoScheduleCrossModelReview,
    };
    if (
      nextSettings.overrideMixedModelFamilies === current.settings.overrideMixedModelFamilies &&
      nextSettings.autoScheduleCrossModelReview === current.settings.autoScheduleCrossModelReview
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

  return (
    <SettingsSection title={t("server.freeResetMode.title")}>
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
      </ItemGroup>
    </SettingsSection>
  );
}
