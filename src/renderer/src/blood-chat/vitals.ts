const PREFERENCE_KEY = "openbot:blood-chat:heartbeat";

export function createVitals(panel: HTMLElement, toggle: HTMLElement): void {
  let enabled = localStorage.getItem(PREFERENCE_KEY) === "on";

  function apply(): void {
    panel.hidden = !enabled;
    panel.toggleAttribute("data-beating", enabled && document.visibilityState === "visible");
    toggle.setAttribute("aria-pressed", String(enabled));
  }

  toggle.addEventListener("click", () => {
    enabled = !enabled;
    localStorage.setItem(PREFERENCE_KEY, enabled ? "on" : "off");
    apply();
  });
  document.addEventListener("visibilitychange", apply);
  apply();
}
