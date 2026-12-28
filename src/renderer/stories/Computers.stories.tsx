import type { TeamComputersView } from "@openbot/contracts/ipc";
import { Button } from "@openbot/ui";
import { ComputersPanel } from "@openbot/ui/features/computers/ComputersPanel";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, untrack } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { useMockOpenBot } from "./use-mock-openbot";

type ComputersStoryState = "owner" | "member" | "empty" | "error";

const SAMPLE_VIEWS: Record<Exclude<ComputersStoryState, "error">, TeamComputersView> = {
  owner: {
    currentComputerId: "comp-studio-client",
    snapshot: {
      server: {
        name: "studio-desktop",
        platform: "linux",
        online: true,
        sharedComputerId: "comp-studio-client",
        sharedOnline: true,
        lastSeenAt: null,
        tailscaleName: "studio-desktop",
        tailscaleIp: "100.64.0.10",
        memberId: "owner-1",
        memberName: "Alex",
        access: "full",
        isOwn: true,
        computerUse: true,
      },
      shared: [
        {
          id: "comp-laptop",
          memberId: "owner-1",
          memberName: "Alex",
          name: "field-laptop",
          platform: "linux",
          online: true,
          lastSeenAt: null,
          access: "ask",
          isOwn: true,
          computerUse: false,
        },
        {
          id: "comp-notebook",
          memberId: "member-1",
          memberName: "Sam",
          name: "win-notebook",
          platform: "win32",
          online: false,
          lastSeenAt: "2026-12-27T08:15:00.000Z",
          access: "ask",
          isOwn: false,
        },
      ],
      network: [
        {
          id: "net-nas",
          name: "home-nas",
          platform: "linux",
          online: true,
          lastSeenAt: null,
          address: "100.64.0.21",
        },
        {
          id: "net-phone",
          name: "sample-phone",
          platform: "ios",
          online: true,
          lastSeenAt: null,
          address: "100.64.0.32",
        },
        {
          id: "net-media",
          name: "media-box",
          platform: "other",
          online: false,
          lastSeenAt: "2026-12-26T04:00:00.000Z",
          address: "100.64.0.43",
        },
      ],
    },
  },
  member: {
    currentComputerId: "comp-notebook",
    snapshot: {
      server: {
        name: "studio-desktop",
        platform: "linux",
        online: true,
        sharedComputerId: null,
      },
      shared: [
        {
          id: "comp-notebook",
          memberId: "member-1",
          memberName: "Sam",
          name: "win-notebook",
          platform: "win32",
          online: true,
          lastSeenAt: null,
          access: "ask",
          isOwn: true,
          computerUse: true,
        },
      ],
    },
  },
  empty: {
    currentComputerId: null,
    snapshot: {
      server: {
        name: "studio-desktop",
        platform: "linux",
        online: true,
        sharedComputerId: null,
      },
      shared: [],
    },
  },
};

function ComputersStory(props: { state: ComputersStoryState; narrow?: boolean }) {
  const { t, errorMessage } = useText();
  const mock = useMockOpenBot();
  const [view, setView] = createSignal<TeamComputersView | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const openSharingSettings = fn();
  let generation = 0;

  mock.api.agent.getComputers = async () => {
    if (props.state === "error") throw new Error("Could not reach the server.");
    return SAMPLE_VIEWS[props.state];
  };

  function load() {
    const current = ++generation;
    setLoading(true);
    setError(null);
    window.openbot.agent.getComputers("sample-server").then(
      (next) => {
        if (current !== generation) return;
        setView(next);
        setLoading(false);
      },
      (cause: unknown) => {
        if (current !== generation) return;
        setError(errorMessage(cause, t("computers.page.loadFailed")));
        setLoading(false);
      },
    );
  }

  createEffect(
    () => props.state,
    () => {
      setView(null);
      untrack(load);
    },
  );

  return (
    <main
      style={{
        width: props.narrow ? "390px" : "100%",
        "min-height": "900px",
        background: "var(--openbot-bg-canvas)",
      }}
    >
      <section class="agent-usage computers-page" aria-label={t("computers.page.label")}>
        <PageHeader class="agent-usage-header" title={t("computers.page.title")} hostName="Sample team" onBack={fn()}>
          <Button variant="outline" size="sm" type="button" disabled={loading()} onClick={load}>
            {t("computers.page.refresh")}
          </Button>
        </PageHeader>
        <div class="agent-usage-body computers-body">
          <ComputersPanel
            snapshot={view()?.snapshot ?? null}
            currentComputerId={view()?.currentComputerId ?? null}
            loading={loading()}
            error={error()}
            onRetry={load}
            onOpenSharingSettings={openSharingSettings}
          />
        </div>
      </section>
    </main>
  );
}

const meta = {
  title: "Pages/Computers",
  component: ComputersStory,
  args: { state: "owner" },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ComputersStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Owner: Story = {};
export const Member: Story = { args: { state: "member" } };
export const Empty: Story = { args: { state: "empty" } };
export const ErrorState: Story = { args: { state: "error" } };
export const OwnerNarrow: Story = { args: { state: "owner", narrow: true } };
