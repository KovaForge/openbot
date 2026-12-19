import {
  CONFIG_SYNC_BRANCH_MAX,
  CONFIG_SYNC_FOLDER_MAX,
  CONFIG_SYNC_URL_MAX,
  type ConfigSyncError,
  type ConfigSyncSettings,
  type ConfigSyncStatus,
  type OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  Button,
  Field,
  Input,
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

export type HostConfigSyncCalls = Pick<
  OpenBotDesktopApi["hostAdmin"],
  "getConfigSync" | "setConfigSync" | "syncConfigNow"
>;

export interface ServerConfigSyncOptions {
  calls?: HostConfigSyncCalls;
}

const ERROR_TEXT = {
  "invalid-target": "server.configSync.error.invalidTarget",
  "not-connected": "server.configSync.error.notConnected",
  "no-access": "server.configSync.error.noAccess",
  "not-private": "server.configSync.error.notPrivate",
  "repository-changed": "server.configSync.error.repositoryChanged",
  conflict: "server.configSync.error.conflict",
  "blocked-secret": "server.configSync.error.blockedSecret",
  unreachable: "server.configSync.error.unreachable",
  failed: "server.configSync.error.failed",
} as const satisfies Record<ConfigSyncError, AppTextKey>;

const INSTALL_ERRORS: readonly ConfigSyncError[] = ["no-access", "not-connected"];

const lastStatus = new Map<string, ConfigSyncStatus>();

export function ServerConfigSyncSetting(
  props: ServerConfigSyncOptions & {
    serverId: string;
    disabled: boolean;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, errorMessage, format } = useText();
  const calls = (): HostConfigSyncCalls => props.calls ?? window.openbot.hostAdmin;
  const [status, setStatus] = createSignal<ConfigSyncStatus | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [enabled, setEnabled] = createSignal(false);
  const [repositoryUrl, setRepositoryUrl] = createSignal("");
  const [folder, setFolder] = createSignal("");
  const [branch, setBranch] = createSignal("");
  let generation = 0;

  function adopt(next: ConfigSyncStatus): void {
    setStatus(next);
    setEnabled(next.settings.enabled);
    setRepositoryUrl(next.settings.repositoryUrl);
    setFolder(next.settings.folder);
    setBranch(next.settings.branch);
  }

  createEffect(
    () => props.serverId,
    (serverId) => {
      const current = ++generation;
      const cached = lastStatus.get(serverId);
      if (cached) adopt(cached);
      else setStatus(null);
      setLoadError(null);
      untrack(calls)
        .getConfigSync(serverId)
        .then(
          (next) => {
            if (current !== generation) return;
            lastStatus.set(serverId, next);
            adopt(next);
          },
          (error: unknown) => {
            if (current !== generation) return;
            lastStatus.delete(serverId);
            setStatus(null);
            setLoadError(errorMessage(error, t("server.configSync.loadFailed")));
          },
        );
    },
  );

  const draft = (): ConfigSyncSettings => ({
    enabled: enabled(),
    repositoryUrl: repositoryUrl().trim(),
    folder: folder().trim(),
    branch: branch().trim(),
  });
  const dirty = () => {
    const current = status()?.settings;
    if (!current) return false;
    const next = draft();
    return (
      next.enabled !== current.enabled ||
      next.repositoryUrl !== current.repositoryUrl ||
      next.folder !== current.folder ||
      next.branch !== current.branch
    );
  };
  const complete = () => draft().repositoryUrl !== "" && draft().folder !== "";

  function save(): void {
    const serverId = props.serverId;
    const input = draft();
    const request = ++generation;
    void props.run("configSync", async () => {
      const next = await calls().setConfigSync(input, serverId);
      lastStatus.set(serverId, next);
      if (request === generation) adopt(next);
    });
  }

  function syncNow(): void {
    const serverId = props.serverId;
    const request = ++generation;
    void props.run("configSyncNow", async () => {
      const next = await calls().syncConfigNow(serverId);
      lastStatus.set(serverId, next);
      if (request === generation) adopt(next);
    });
  }

  const summary = (current: ConfigSyncStatus) => {
    if (dirty()) return t("server.configSync.state.unsaved");
    if (current.error) return t(ERROR_TEXT[current.error]);
    if (current.state === "off") return t("server.configSync.state.off");
    if (current.state === "syncing") return t("server.configSync.state.syncing");
    if (current.lastSyncedAt === null) return t("server.configSync.neverSynced");
    const when = format.date(new Date(current.lastSyncedAt), {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    return current.pending
      ? t("server.configSync.state.pending", { time: when })
      : t("server.configSync.lastSynced", { time: when, count: current.fileCount ?? 0 });
  };
  const showInstall = (current: ConfigSyncStatus) =>
    !dirty() && current.installUrl !== null && current.error !== null && INSTALL_ERRORS.includes(current.error);

  return (
    <SettingsSection title={t("server.configSync.title")}>
      <ItemGroup class="settings-modal-card">
        <Item>
          <ItemContent>
            <ItemTitle id="server-settings-config-sync-label">{t("server.configSync.enabled")}</ItemTitle>
            <ItemDescription>
              <Show when={loadError()} fallback={t("server.configSync.description")}>
                {(message) => <span role="alert">{message()}</span>}
              </Show>
            </ItemDescription>
          </ItemContent>
          <Show when={status()}>
            <ItemActions>
              <Switch
                checked={enabled()}
                disabled={props.disabled}
                onChange={setEnabled}
                aria-labelledby="server-settings-config-sync-label"
              />
            </ItemActions>
          </Show>
        </Item>
        <Show when={status()}>
          {(current) => (
            <>
              <Item>
                <ItemContent>
                  <Field label={t("server.configSync.repository")}>
                    <Input
                      size="md"
                      maxlength={CONFIG_SYNC_URL_MAX}
                      disabled={props.disabled}
                      placeholder={t("server.configSync.repositoryPlaceholder")}
                      value={repositoryUrl()}
                      onValueChange={setRepositoryUrl}
                    />
                  </Field>
                  <Field label={t("server.configSync.folder")}>
                    <Input
                      size="md"
                      maxlength={CONFIG_SYNC_FOLDER_MAX}
                      disabled={props.disabled}
                      placeholder={t("server.configSync.folderPlaceholder")}
                      value={folder()}
                      onValueChange={setFolder}
                    />
                  </Field>
                  <Field label={t("server.configSync.branch")}>
                    <Input
                      size="md"
                      maxlength={CONFIG_SYNC_BRANCH_MAX}
                      disabled={props.disabled}
                      placeholder={t("server.configSync.branchPlaceholder")}
                      value={branch()}
                      onValueChange={setBranch}
                    />
                  </Field>
                </ItemContent>
              </Item>
              <Item>
                <ItemContent>
                  <ItemTitle>{t("server.configSync.status")}</ItemTitle>
                  <ItemDescription>
                    <Show
                      when={!dirty() && current().error !== null}
                      fallback={<span aria-live="polite">{summary(current())}</span>}
                    >
                      <span role="alert">{summary(current())}</span>
                    </Show>
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Show when={showInstall(current())}>
                    <Button
                      as="a"
                      size="sm"
                      variant="ghost"
                      href={current().installUrl ?? undefined}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t("server.configSync.openInstall")}
                    </Button>
                  </Show>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={props.disabled || dirty() || !current().settings.enabled}
                    onClick={syncNow}
                  >
                    {t("server.configSync.syncNow")}
                  </Button>
                  <Button size="sm" disabled={props.disabled || !dirty() || (enabled() && !complete())} onClick={save}>
                    {t("server.configSync.save")}
                  </Button>
                </ItemActions>
              </Item>
            </>
          )}
        </Show>
      </ItemGroup>
    </SettingsSection>
  );
}
