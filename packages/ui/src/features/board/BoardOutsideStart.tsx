import type { BoardOutsideStartSettings, BoardSafetyCheck, SetBoardOutsideStartInput } from "@openbot/contracts/ipc";
import { Button, Checkbox, Dialog } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, For, Show } from "solid-js";

const VOID_KEYS = {
  changed: "board.safety.voidChanged",
  source_changed: "board.safety.voidSourceChanged",
  not_allowed: "board.safety.voidNotAllowed",
} as const;

const HOLD_KEYS = {
  busy: "board.safety.holdBusy",
  load_unknown: "board.safety.holdLoadUnknown",
  quota_low: "board.safety.holdQuotaLow",
  quota_unknown: "board.safety.holdQuotaUnknown",
} as const;

export function BoardSafetyRecord(props: { check: BoardSafetyCheck; time: string }) {
  const { t } = useText();
  return (
    <div class="mt-2 rounded-md bg-muted/50 px-2 py-1 text-xs text-muted-foreground">
      <p>
        {t("board.safety.passed", {
          name: props.check.checkedByName,
          routine: props.check.routineName,
          time: props.time,
        })}
      </p>
      <p class="break-words">{props.check.reason}</p>
      <Show when={props.check.voidReason}>{(reason) => <p class="text-destructive">{t(VOID_KEYS[reason()])}</p>}</Show>
      <Show when={props.check.holdReason}>{(reason) => <p>{t(HOLD_KEYS[reason()])}</p>}</Show>
    </div>
  );
}

export interface BoardOutsideStartProps {
  settings: BoardOutsideStartSettings;
  onSave: (input: SetBoardOutsideStartInput) => Promise<void>;
}

export function BoardOutsideStartButton(props: BoardOutsideStartProps) {
  const { t } = useText();
  const [open, setOpen] = createSignal(false);
  const [enabled, setEnabled] = createSignal(false);
  const [routineIds, setRoutineIds] = createSignal<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  function show() {
    setEnabled(props.settings.enabled);
    setRoutineIds(new Set(props.settings.routineIds));
    setError(null);
    setOpen(true);
  }

  function choose(id: string, chosen: boolean) {
    const next = new Set(routineIds());
    if (chosen) next.add(id);
    else next.delete(id);
    setRoutineIds(next);
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await props.onSave({ enabled: enabled(), routineIds: [...routineIds()] });
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={show}>
        {t("board.outside.button")}
      </Button>
      <Dialog.Root open={open()} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay class="ui-dialog-overlay">
            <Dialog.Content as="section" class="ui-dialog-content ui-confirm-dialog w-full max-w-md">
              <Dialog.Title class="text-base font-semibold text-foreground">{t("board.outside.title")}</Dialog.Title>
              <p class="mt-2 text-sm text-muted-foreground">{t("board.outside.description")}</p>
              <label for="board-outside-enabled" class="mt-3 flex items-center gap-2 text-sm text-foreground">
                <Checkbox
                  id="board-outside-enabled"
                  checked={enabled()}
                  onChange={(event) => setEnabled(event.currentTarget.checked)}
                />
                <span>{t("board.outside.enable")}</span>
              </label>
              <p class="mt-3 text-sm font-medium text-foreground">{t("board.outside.routines")}</p>
              <div class="mt-1 flex max-h-60 flex-col gap-1.5 overflow-y-auto">
                <For
                  each={props.settings.routines}
                  fallback={<p class="text-sm text-muted-foreground">{t("board.outside.noRoutines")}</p>}
                >
                  {(routine) => (
                    <label for={`board-outside-${routine.id}`} class="flex items-center gap-2 text-sm text-foreground">
                      <Checkbox
                        id={`board-outside-${routine.id}`}
                        checked={routineIds().has(routine.id)}
                        onChange={(event) => choose(routine.id, event.currentTarget.checked)}
                      />
                      <span>
                        {routine.name} ({routine.agentName})
                      </span>
                    </label>
                  )}
                </For>
              </div>
              <Show when={error()}>{(message) => <p class="mt-2 text-sm text-destructive">{message()}</p>}</Show>
              <div class="mt-4 flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                  {t("board.dialog.cancel")}
                </Button>
                <Button size="sm" disabled={saving()} onClick={() => void save()}>
                  {t("board.outside.save")}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
