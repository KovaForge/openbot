import {
  BALLAST_MODES,
  type BallastDecision,
  type BallastMode,
  type BallastPool,
  type BallastStatus,
  type BallastWindow,
  type OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@openbot/ui";
import type { RoleAgent } from "@openbot/ui/features/servers/ServerRoles";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import "./server-ballast-setting.css";

export type HostBallastCalls = Pick<OpenBotDesktopApi["hostAdmin"], "getBallast" | "setBallast">;

export interface ServerBallastOptions {
  calls?: HostBallastCalls;
  onReading?: (listener: (serverId: string) => void) => () => void;
}

const MODES: BallastMode[] = [...BALLAST_MODES];

const MODE_LABELS = {
  off: "server.ballast.off",
  shadow: "server.ballast.shadow",
  auto: "server.ballast.auto",
} as const satisfies Record<BallastMode, string>;

const REGIME_LABELS = {
  balanced: "server.ballast.balanced",
  cooling: "server.ballast.cooling",
  surge: "server.ballast.surge",
  exhausted: "server.ballast.exhausted",
} as const satisfies Record<BallastPool["regime"], string>;

const ACTION_LABELS = {
  keep: "server.ballast.keep",
  recommend: "server.ballast.recommend",
  apply: "server.ballast.apply",
  queue: "server.ballast.queue",
  refused: "server.ballast.refused",
} as const satisfies Record<BallastDecision["action"], string>;

const REASON_LABELS = {
  balanced: "server.ballast.balanced",
  "no-headroom": "server.ballast.no-headroom",
  emergency: "server.ballast.emergency",
  cooldown: "server.ballast.cooldown",
  diversity: "server.ballast.diversity",
  score: "server.ballast.score",
  hysteresis: "server.ballast.hysteresis",
} as const satisfies Record<BallastDecision["reason"], string>;

const FAMILY_LABELS = {
  anthropic: "server.freeResetMode.family.anthropic",
  google: "server.freeResetMode.family.google",
  openai: "server.freeResetMode.family.openai",
} as const satisfies Record<BallastPool["family"], string>;

export function ServerBallastSetting(
  props: ServerBallastOptions & {
    serverId: string;
    menuMount?: HTMLElement | undefined;
    agents: readonly RoleAgent[];
    disabled: boolean;
    run: (key: string, action: () => Promise<void>) => Promise<boolean>;
  },
) {
  const { t, format, errorMessage } = useText();
  const [status, setStatus] = createSignal<BallastStatus | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const calls = () => props.calls ?? window.openbot.hostAdmin;
  const names = createMemo(() => new Map(props.agents.map((agent) => [agent.id, agent.name])));
  const modeLabel = (mode: BallastMode) => t(MODE_LABELS[mode]);
  const mode = () => status()?.mode ?? "off";
  const disabled = () => props.disabled || status() === null;
  const [logOpen, setLogOpen] = createSignal(false);
  let readVersion = 0;

  createEffect(
    () => ({ serverId: props.serverId, onReading: props.onReading, api: calls() }),
    ({ serverId, onReading, api }) => {
      setStatus(null);
      setError(null);
      let pending = false;
      let dirty = false;
      let active = true;
      const refresh = () => {
        if (!active) return;
        if (pending || document.visibilityState === "hidden") {
          dirty = true;
          return;
        }
        dirty = false;
        pending = true;
        const version = ++readVersion;
        void api
          .getBallast(serverId)
          .then(
            (next) => {
              if (version !== readVersion) return;
              setStatus(next);
              setError(null);
            },
            (failure: unknown) => {
              if (version === readVersion) setError(errorMessage(failure, t("server.freeResetMode.loadFailed")));
            },
          )
          .finally(() => {
            pending = false;
            if (!dirty) return;
            dirty = false;
            refresh();
          });
      };
      const onVisibility = () => {
        if (dirty && document.visibilityState === "visible") refresh();
      };
      document.addEventListener("visibilitychange", onVisibility);
      refresh();
      const onLocalReading = (listener: (id: string) => void) =>
        window.openbot.agent.onScopedEvent(({ serverId: id, event }) => {
          if (
            event.type === "usage-changed" ||
            event.type === "free-reset-mode-changed" ||
            event.type === "ballast-changed"
          )
            listener(id);
        });
      const unsubscribe = (onReading ?? onLocalReading)((id) => {
        if (id === serverId) refresh();
      });
      return () => {
        active = false;
        readVersion++;
        unsubscribe();
        document.removeEventListener("visibilitychange", onVisibility);
      };
    },
  );

  function save(next: BallastMode | null): void {
    if (next === null || next === mode()) return;
    const serverId = props.serverId;
    readVersion++;
    void props.run("ballast", async () => {
      const result = await untrack(calls).setBallast({ mode: next }, serverId);
      if (serverId !== props.serverId) return;
      readVersion++;
      setStatus(result);
      setError(null);
    });
  }

  const percent = (value: number) => format.number(value / 100, { style: "percent", maximumFractionDigits: 1 });
  const number = (value: number) => format.number(value, { maximumFractionDigits: 1 });
  const timestamp = (value: number) => format.date(new Date(value), { dateStyle: "short", timeStyle: "short" });
  const supply = (window: BallastWindow | null) =>
    window ? `${percent(window.percentLeft)} · ${window.resetsAt === null ? "—" : timestamp(window.resetsAt)}` : "—";
  const pulse = (short: BallastWindow | null, weekly: BallastWindow | null, key: "perHour" | "runwayHours") =>
    [short, weekly].map((window) => (window ? number(window[key]) : "—")).join(" / ");
  const poolLabel = (pool: BallastPool | null) =>
    pool ? `${t(FAMILY_LABELS[pool.family])} · ${pool.id.split(":").slice(1).join(" / ")}` : "—";
  const pools = () => status()?.pools ?? [];
  const decisions = () => status()?.decisions ?? [];
  const pinned = () => status()?.pinnedAgentIds ?? [];

  return (
    <ItemGroup class="settings-modal-card">
      <Item>
        <ItemContent>
          <ItemTitle id="server-ballast-mode">{t("server.ballast.mode")}</ItemTitle>
          <ItemDescription>{t("server.ballast.description")}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Select<BallastMode>
            options={MODES}
            value={mode()}
            onChange={save}
            disabled={disabled()}
            itemComponent={(item) => <SelectItem item={item.item}>{modeLabel(item.item.rawValue)}</SelectItem>}
          >
            <SelectTrigger size="sm" aria-labelledby="server-ballast-mode">
              <SelectValue<BallastMode>>{() => modeLabel(mode())}</SelectValue>
            </SelectTrigger>
            <SelectContent mount={props.menuMount} />
          </Select>
        </ItemActions>
      </Item>
      <Show when={error()}>
        {(message) => (
          <p role="status" class="ballast-note">
            {message()}
          </p>
        )}
      </Show>
      <Show when={status()}>
        <Show when={pools().length > 0} fallback={<p class="ballast-note">{t("server.ballast.noReadings")}</p>}>
          <ul class="ballast-pools">
            <For each={pools()} keyed={(pool) => pool.id}>
              {(pool) => (
                <li class="ballast-pool">
                  <div class="ballast-pool-heading">
                    <strong>{poolLabel(pool())}</strong>
                    <span>{t(REGIME_LABELS[pool().regime])}</span>
                  </div>
                  <dl>
                    <div>
                      <dt>{t("server.ballast.short")}</dt>
                      <dd>{supply(pool().short)}</dd>
                    </div>
                    <div>
                      <dt>{t("server.ballast.weekly")}</dt>
                      <dd>{supply(pool().weekly)}</dd>
                    </div>
                    <div>
                      <dt>{t("server.ballast.burn")}</dt>
                      <dd>{pulse(pool().short, pool().weekly, "perHour")}</dd>
                    </div>
                    <div>
                      <dt>{t("server.ballast.runway")}</dt>
                      <dd>{pulse(pool().short, pool().weekly, "runwayHours")}</dd>
                    </div>
                    <div>
                      <dt>{t("server.ballast.share")}</dt>
                      <dd>{percent(pool().targetShare)}</dd>
                    </div>
                  </dl>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={pinned().length}>
          <p class="ballast-note">
            {t("server.ballast.pinned")} ·{" "}
            {pinned()
              .map((id) => names().get(id) ?? id)
              .join(", ")}
          </p>
        </Show>
        <details class="ballast-note" onToggle={(event) => setLogOpen(event.currentTarget.open)}>
          <summary>{t("server.ballast.decisions")}</summary>
          <Show when={logOpen()}>
            <Show when={decisions().length > 0} fallback={<p>{t("server.ballast.noDecisions")}</p>}>
              <ul class="ballast-log">
                <For each={decisions()}>
                  {(decision) => (
                    <li>
                      <strong>{names().get(decision.agentId) ?? decision.agentId}</strong>
                      <span>
                        {timestamp(decision.at)} · {t(ACTION_LABELS[decision.action])} ·{" "}
                        {t(REASON_LABELS[decision.reason])}
                      </span>
                      <span>
                        {poolLabel(decision.from)} → {poolLabel(decision.to)}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
        </details>
      </Show>
    </ItemGroup>
  );
}
