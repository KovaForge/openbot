// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadTranscriptModule } from "./wasm";

const wasmPath = fileURLToPath(new URL("./generated/blood_chat.wasm", import.meta.url));

describe.skipIf(!existsSync(wasmPath))("Blood chat module HTML", () => {
  it("escapes raw HTML and refuses script links", async () => {
    const module = await loadTranscriptModule(readFileSync(wasmPath));
    const text = "<img src=x onerror=alert(1)> [x](javascript:alert(1))\n\n```\n<script>\n```";
    module.setMessages([{ id: "1", author: "assistant", status: "completed", text }]);
    const html = module.poll().rows[0]?.html.join("") ?? "";
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');
  });

  it("refuses local URL schemes and keeps quotes inside attributes", async () => {
    const module = await loadTranscriptModule(readFileSync(wasmPath));
    const text = '[a](DATA:text/html,x) [b](file:///etc) [c](JaVaScRiPt&#58;alert(1)) [d](https://x.test/"onclick="y)';
    module.setMessages([{ id: "1", author: "assistant", status: "completed", text }]);
    const html = module.poll().rows[0]?.html.join("") ?? "";
    expect(html).not.toMatch(/href="(?:data|file|javascript)/iu);
    expect(html).not.toContain('"onclick="');
  });

  it("keeps lists whole and does not let a fence swallow the text after it", async () => {
    const module = await loadTranscriptModule(readFileSync(wasmPath));
    const render = (text: string) => {
      module.setMessages([]);
      module.setMessages([{ id: "1", author: "assistant", status: "completed", text }]);
      return module.poll().rows[0]?.html ?? [];
    };

    expect(render("1. one\n\n2. two\n\n3. three")).toHaveLength(1);
    expect(render("- ```\n  a\n\n  b\n  ```\n\nafter").at(-1)).toContain("<p>after</p>");
    expect(render("text\n\n    ```\n\nafter").at(-1)).toContain("<p>after</p>");
    expect(render("- item\n\nafter")).toHaveLength(2);
  });
});
