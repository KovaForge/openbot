import { createSignal, lazy, onSettled, Show } from "solid-js";
import type { LandingTeammate } from "../../lib/landing-content";
import "./AudienceAvatar.css";

const StillAvatar = lazy(async () => {
  const [{ AgentAvatar }, { bloubAvatarProfile }] = await Promise.all([
    import("@openbot/ui/features/agents/AgentAvatar"),
    import("@openbot/ui/bloub-avatar"),
  ]);
  return {
    default: (props: { agent: LandingTeammate }) => (
      <AgentAvatar
        seed={props.agent.avatarSeed}
        hue={props.agent.avatarHue}
        expression={bloubAvatarProfile(props.agent.avatarSeed, props.agent.avatarHue).expression}
        paused
        class="audience-face-art"
      />
    ),
  };
});

export function AudienceAvatar(props: { agent: LandingTeammate; size?: "small" | "medium" | "large" | "hero" }) {
  const [mounted, setMounted] = createSignal(false);
  onSettled(() => {
    setMounted(true);
  });
  return (
    <span class="audience-face" data-size={props.size} aria-hidden="true">
      <Show when={mounted()}>
        <StillAvatar agent={props.agent} />
      </Show>
    </span>
  );
}
