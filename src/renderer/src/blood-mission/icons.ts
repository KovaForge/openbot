import drawings from "./assets/icons.json";

// The drawings carry these classes: blood-icon, bi-ink, bi-blood, bi-wet and bi-dry.
export type IconName = keyof typeof drawings;

/** Draws one Blood icon. The page policy blocks inline styles, so the liquid level is set from script. */
export function icon(name: IconName, extra = ""): SVGElement {
  const template = document.createElement("template");
  template.innerHTML = drawings[name];
  const svg = template.content.firstElementChild;
  if (!(svg instanceof SVGElement)) throw new Error(`The ${name} icon is not a drawing.`);
  for (const part of svg.querySelectorAll<SVGElement>("[data-l]")) part.style.setProperty("--l", part.dataset.l ?? "");
  if (extra) svg.classList.add(...extra.split(" "));
  return svg;
}
