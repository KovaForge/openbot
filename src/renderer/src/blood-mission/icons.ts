import drawings from "./assets/icons.json";

export type IconName = keyof typeof drawings;
export type IconClass = "blood-icon" | "bi-ink" | "bi-blood" | "bi-wet" | "bi-dry";

export const isIconName = (name: string): name is IconName => Object.hasOwn(drawings, name);

export function icon(name: IconName, extra = ""): SVGElement {
  const template = document.createElement("template");
  template.innerHTML = drawings[name];
  const svg = template.content.firstElementChild;
  if (!(svg instanceof SVGElement)) throw new Error(`The ${name} icon is not a drawing.`);
  for (const part of svg.querySelectorAll<SVGElement>("[data-l]")) part.style.setProperty("--l", part.dataset.l ?? "");
  if (extra) svg.classList.add(...extra.split(" "));
  return svg;
}
