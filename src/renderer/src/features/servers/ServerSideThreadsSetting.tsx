import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle, Switch } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { type HostSideThreadsCalls, sideThreadsCalls } from "../agent-tasks/side-threads-switch";
import { createHostSetting } from "../settings/host-setting-state";

export interface ServerSideThreadsOptions {
  calls?: HostSideThreadsCalls;
}

export function ServerSideThreadsSetting(props: ServerSideThreadsOptions & { serverId: string; disabled: boolean }) {
  const { t } = useText();
  const calls = (): HostSideThreadsCalls => props.calls ?? sideThreadsCalls();
  const setting = createHostSetting<boolean, boolean>({
    serverId: () => props.serverId,
    status: () => null,
    read: async (serverId) => (await calls().getSideThreads(serverId)).enabled,
    save: (serverId) => {
      const host = calls();
      return async (enabled) => (await host.setSideThreads(enabled, serverId)).enabled;
    },
    loadFailed: () => t("server.settings.sideThreadsLoadFailed"),
    shows: (enabled) => enabled,
  });
  return (
    <Item>
      <ItemContent>
        <ItemTitle id="server-settings-side-threads-label">{t("server.settings.sideThreads")}</ItemTitle>
        <ItemDescription>{setting.state.error ?? t("server.settings.sideThreadsDescription")}</ItemDescription>
      </ItemContent>
      <Show when={setting.state.value !== null}>
        <ItemActions>
          <Switch
            checked={setting.state.value === true}
            disabled={props.disabled || setting.state.pending}
            aria-busy={setting.state.pending ? "true" : "false"}
            aria-labelledby="server-settings-side-threads-label"
            onChange={(enabled: boolean) => void setting.choose(enabled)}
          />
        </ItemActions>
      </Show>
    </Item>
  );
}
