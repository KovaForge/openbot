import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import {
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

export type HostCliSettingsCalls = Pick<OpenBotDesktopApi["hostAdmin"], "getCliSettings" | "setCliSettings">;

export interface ServerCliSettingsOptions {
  calls?: HostCliSettingsCalls;
}

export function ServerCliSettingsSetting(
  props: ServerCliSettingsOptions & {
    serverId: string;
    disabled: boolean;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, errorMessage } = useText();
  const calls = (): HostCliSettingsCalls => props.calls ?? window.openbot.hostAdmin;
  const [enabled, setEnabled] = createSignal<boolean | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  let generation = 0;

  createEffect(
    () => props.serverId,
    (serverId) => {
      const current = ++generation;
      setEnabled(null);
      setLoadError(null);
      untrack(calls)
        .getCliSettings(serverId)
        .then(
          (next) => {
            if (current === generation) setEnabled(next.enabled);
          },
          (error: unknown) => {
            if (current === generation) setLoadError(errorMessage(error, t("server.cliSettings.loadFailed")));
          },
        );
    },
  );

  return (
    <SettingsSection title={t("server.cliSettings.title")}>
      <ItemGroup class="settings-modal-card">
        <Item>
          <ItemContent>
            <ItemTitle id="server-settings-cli-label">{t("server.cliSettings.enabled")}</ItemTitle>
            <ItemDescription>{t("server.cliSettings.description")}</ItemDescription>
            <Show when={loadError()}>
              {(message) => (
                <ItemDescription>
                  <span role="alert">{message()}</span>
                </ItemDescription>
              )}
            </Show>
          </ItemContent>
          <Show when={enabled() !== null}>
            <ItemActions>
              <Switch
                checked={enabled() === true}
                disabled={props.disabled}
                onChange={(next) => {
                  const serverId = props.serverId;
                  const request = ++generation;
                  void props.run("cliSettings", async () => {
                    const stored = await calls().setCliSettings({ enabled: next }, serverId);
                    if (request === generation) setEnabled(stored.enabled);
                  });
                }}
                aria-labelledby="server-settings-cli-label"
              />
            </ItemActions>
          </Show>
        </Item>
      </ItemGroup>
    </SettingsSection>
  );
}
