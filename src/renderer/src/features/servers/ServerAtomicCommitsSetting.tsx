import { ATOMIC_COMMIT_OWNERS_MAX, type OpenBotDesktopApi, parseAtomicCommitOwners } from "@openbot/contracts/ipc";
import {
  Button,
  Field,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  SettingsSection,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, Show, untrack } from "solid-js";

export type HostAtomicCommitsCalls = Pick<OpenBotDesktopApi["hostAdmin"], "getAtomicCommits" | "setAtomicCommits">;

export interface ServerAtomicCommitsOptions {
  calls?: HostAtomicCommitsCalls;
}

/** The names a person typed, or null when one of them is not a GitHub owner name. */
function typedOwners(text: string): string[] | null {
  try {
    return parseAtomicCommitOwners(text.split(/[\s,]+/u).filter(Boolean));
  } catch {
    return null;
  }
}

export function ServerAtomicCommitsSetting(
  props: ServerAtomicCommitsOptions & {
    serverId: string;
    disabled: boolean;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, errorMessage } = useText();
  const calls = (): HostAtomicCommitsCalls => props.calls ?? window.openbot.hostAdmin;
  const [saved, setSaved] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  const [loadError, setLoadError] = createSignal<string | null>(null);
  let generation = 0;

  function adopt(owners: readonly string[]): void {
    const text = owners.join(", ");
    setSaved(text);
    setDraft(text);
  }

  createEffect(
    () => props.serverId,
    (serverId) => {
      const current = ++generation;
      setSaved(null);
      setDraft("");
      setLoadError(null);
      untrack(calls)
        .getAtomicCommits(serverId)
        .then(
          (next) => {
            if (current === generation) adopt(next.owners);
          },
          (error: unknown) => {
            if (current === generation) setLoadError(errorMessage(error, t("server.atomicCommits.loadFailed")));
          },
        );
    },
  );

  const owners = () => typedOwners(draft());
  const unchanged = () => saved() === null || draft() === saved();

  function save(): void {
    const next = owners();
    if (!next) return;
    const serverId = props.serverId;
    const request = ++generation;
    void props.run("atomicCommits", async () => {
      const stored = await calls().setAtomicCommits({ owners: next }, serverId);
      if (request === generation) adopt(stored.owners);
    });
  }

  return (
    <SettingsSection title={t("server.atomicCommits.title")}>
      <ItemGroup class="settings-modal-card">
        <Item>
          <ItemContent>
            <Field label={t("server.atomicCommits.owners")}>
              <Input
                size="md"
                disabled={props.disabled || saved() === null}
                placeholder={t("server.atomicCommits.placeholder")}
                value={draft()}
                onValueChange={setDraft}
              />
            </Field>
            <ItemDescription>{t("server.atomicCommits.description")}</ItemDescription>
            <Show when={loadError()}>
              {(message) => (
                <ItemDescription>
                  <span role="alert">{message()}</span>
                </ItemDescription>
              )}
            </Show>
            <Show when={owners() === null}>
              <ItemDescription>
                <span role="alert">{t("server.atomicCommits.invalid", { max: ATOMIC_COMMIT_OWNERS_MAX })}</span>
              </ItemDescription>
            </Show>
          </ItemContent>
          <ItemActions>
            <Button size="sm" disabled={props.disabled || unchanged() || owners() === null} onClick={save}>
              {t("server.atomicCommits.save")}
            </Button>
          </ItemActions>
        </Item>
      </ItemGroup>
    </SettingsSection>
  );
}
