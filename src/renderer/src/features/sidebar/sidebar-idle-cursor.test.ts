import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appShellCss = readFileSync(resolve(import.meta.dirname, "../../styles/app-shell.css"), "utf8");

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = appShellCss.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  const body = match?.[1];
  if (body === undefined) throw new Error(`Missing CSS rule for selector: ${selector}`);
  return body;
}

describe("left-panel idle and drag cursors", () => {
  it("keeps idle sidebar rows, pinned cards, and section headers on the default cursor", () => {
    const idleRows = ruleBody(
      ".sidebar-section-drag-handle,\n.sidebar-agent-item .agent-row,\n.sidebar-person-item .person-row",
    );
    expect(idleRows).toContain("cursor: default;");
    expect(idleRows).toContain("touch-action: pan-y;");
    expect(idleRows).not.toContain("cursor: grab;");

    const pinnedRow = ruleBody(".agent-row.sidebar-pinned-row");
    expect(pinnedRow).toContain("cursor: default;");
    expect(pinnedRow).not.toContain("cursor: grab;");

    expect(ruleBody(".sidebar-waiting-group .sidebar-agent-item .agent-row")).toContain("cursor: default;");
    expect(appShellCss).not.toMatch(/\.server-rail-server-item\s+\.server-rail-button\s*\{/);
    expect(appShellCss).not.toContain("cursor: grab;");
  });

  it("keeps active drag selectors on the grabbing cursor", () => {
    expect(
      ruleBody(".server-rail-server-item-dragging .server-rail-button,\n.server-rail-remote-list[data-dragging]"),
    ).toContain("cursor: grabbing;");
    expect(
      ruleBody(
        ".agent-list[data-sidebar-dragging],\n.agent-list[data-sidebar-dragging] .sidebar-section-drag-handle,\n.agent-list[data-sidebar-dragging] .sidebar-section-toggle,\n.agent-list[data-sidebar-dragging] .agent-row,\n.agent-list[data-sidebar-dragging] .person-row",
      ),
    ).toContain("cursor: grabbing;");
    expect(
      ruleBody(".sidebar-pinned-list[data-dragging],\n.sidebar-pinned-item-dragging .sidebar-pinned-row"),
    ).toContain("cursor: grabbing;");
  });
});
