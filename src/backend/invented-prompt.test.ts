import { insideCodeFence } from "@openbot/contracts/markdown-lists";
import { describe, expect, it } from "vitest";
import { InventedPromptFilter, matchAntigravityPrompt } from "./invented-prompt";

function feedInChunks(text: string, chunkSize: number): { shown: string; cut: boolean; dropped: number } {
  const filter = new InventedPromptFilter(matchAntigravityPrompt);
  let shown = "";
  for (let i = 0; i < text.length; i += chunkSize) {
    shown += filter.push(text.slice(i, i + chunkSize));
  }
  const end = filter.end();
  return { shown: shown + end.rest, cut: end.cut, dropped: end.dropped };
}

const BARE_BLOCK =
  "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30T08:35:00Z sender=task-1 content=Done\n</SYSTEM_MESSAGE>\nMore text.";
const BARE_BLOCK_CRLF =
  "<SYSTEM_MESSAGE>\r\n[Message] timestamp=2026-12-30T08:35:00Z sender=task-1 content=Done\r\n</SYSTEM_MESSAGE>\r\nMore text.";
const SYSTEM_NOTE = "The following is a <SYSTEM_MESSAGE> not actually sent by the user.";

describe("matchAntigravityPrompt", () => {
  it("matches a bare <SYSTEM_MESSAGE> block whole and incrementally down to single characters", () => {
    expect(matchAntigravityPrompt(BARE_BLOCK)).toBe("whole");
    expect(matchAntigravityPrompt(BARE_BLOCK_CRLF)).toBe("whole");
    expect(matchAntigravityPrompt("<SYSTEM_MESSAGE>   \r\n[Message] timestamp=1")).toBe("whole");

    const header = "<SYSTEM_MESSAGE>\n[Message] timestamp=";
    for (let i = 1; i < header.length; i++) {
      expect(matchAntigravityPrompt(header.slice(0, i))).toBe("partial");
    }
    expect(matchAntigravityPrompt(header)).toBe("whole");

    const headerCrlf = "<SYSTEM_MESSAGE>\r\n[Message] timestamp=";
    for (let i = 1; i < headerCrlf.length; i++) {
      expect(matchAntigravityPrompt(headerCrlf.slice(0, i))).toBe("partial");
    }
    expect(matchAntigravityPrompt(headerCrlf)).toBe("whole");
  });

  it("does not match <SYSTEM_MESSAGE> without [Message] timestamp= on the next line", () => {
    expect(matchAntigravityPrompt("<SYSTEM_MESSAGE>\nTask finished.\n</SYSTEM_MESSAGE>")).toBe("none");
    expect(matchAntigravityPrompt("<SYSTEM_MESSAGE>\n\n[Message] timestamp=2026-12-30")).toBe("none");
    expect(matchAntigravityPrompt("<SYSTEM_MESSAGE>\n[Message] other=1")).toBe("none");
    expect(matchAntigravityPrompt("<SYSTEM_MESSAGE> extra\n[Message] timestamp=2026-12-30")).toBe("none");
    expect(matchAntigravityPrompt("  <SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30")).toBe("none");
  });

  it("does not match output token limit or retries remaining diagnostics", () => {
    const diagnostic =
      "Error: model reached output token limit (262144 tokens). Retries remaining: 2.\nPlease continue.";
    expect(matchAntigravityPrompt(diagnostic)).toBe("none");
    for (const size of [1, 7, 1_000]) {
      expect(feedInChunks(diagnostic, size)).toEqual({ shown: diagnostic, cut: false, dropped: 0 });
    }
  });
});

describe("InventedPromptFilter", () => {
  it("cuts a bare <SYSTEM_MESSAGE> block whole, split by single char, after normal text, and with CRLF", () => {
    for (const size of [1, 7, 1_000]) {
      expect(feedInChunks(BARE_BLOCK, size)).toEqual({
        shown: "",
        cut: true,
        dropped: BARE_BLOCK.length,
      });
      expect(feedInChunks(BARE_BLOCK_CRLF, size)).toEqual({
        shown: "",
        cut: true,
        dropped: BARE_BLOCK_CRLF.length,
      });
      expect(feedInChunks(`The command started.\n${BARE_BLOCK}`, size)).toEqual({
        shown: "The command started.\n",
        cut: true,
        dropped: BARE_BLOCK.length,
      });
      expect(feedInChunks(`The command started.\r\n${BARE_BLOCK_CRLF}`, size)).toEqual({
        shown: "The command started.\r\n",
        cut: true,
        dropped: BARE_BLOCK_CRLF.length,
      });
    }
  });

  it("does not match bare <SYSTEM_MESSAGE> inside code fences, mid-sentence, or without [Message] timestamp=", () => {
    const fencedBackticks = `Example:\n\`\`\`xml\n${BARE_BLOCK}\n\`\`\`\nDone.`;
    const fencedTildes = `Example:\n~~~\n${BARE_BLOCK}\n~~~\nDone.`;
    const fencedInList = `- Example:\n  \`\`\`text\n  ${BARE_BLOCK.replaceAll("\n", "\n  ")}\n  \`\`\`\n  Done.`;
    const midSentence = `See <SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30\nDone.`;
    const trailingOnLine = `<SYSTEM_MESSAGE> is a tag.\n[Message] timestamp=2026-12-30\nDone.`;
    const withoutHeader = "Intro.\n<SYSTEM_MESSAGE>\nNormal explanation.\n</SYSTEM_MESSAGE>";
    const truncatedAtEof = "Intro.\n<SYSTEM_MESSAGE>\n[Message] time";
    const onlyTagAtEof = "Intro.\n<SYSTEM_MESSAGE>";

    for (const sample of [
      fencedBackticks,
      fencedTildes,
      fencedInList,
      midSentence,
      trailingOnLine,
      withoutHeader,
      truncatedAtEof,
      onlyTagAtEof,
    ]) {
      for (const size of [1, 7, 1_000]) {
        expect(feedInChunks(sample, size)).toEqual({ shown: sample, cut: false, dropped: 0 });
      }
    }
  });

  it("does not match bare <SYSTEM_MESSAGE> inside CRLF backtick, tilde, or list code fences", () => {
    const fencedBackticksCrlf = `Example:\r\n\`\`\`xml\r\n${BARE_BLOCK_CRLF}\r\n\`\`\`\r\nDone.`;
    const fencedTildesCrlf = `Example:\r\n~~~\r\n${BARE_BLOCK_CRLF}\r\n~~~\r\nDone.`;
    const fencedInListCrlf = `- Example:\r\n  \`\`\`text\r\n  ${BARE_BLOCK_CRLF.replaceAll("\r\n", "\r\n  ")}\r\n  \`\`\`\r\n  Done.`;
    const afterFenceCrlf = `\`\`\`text\r\n${BARE_BLOCK_CRLF}\r\n\`\`\`\r\n${BARE_BLOCK_CRLF}`;
    const afterListFenceCrlf = `- \`\`\`\r\n  inside fence\r\n${BARE_BLOCK_CRLF}`;

    for (const sample of [fencedBackticksCrlf, fencedTildesCrlf, fencedInListCrlf]) {
      for (const size of [1, 7, 1_000]) {
        expect(feedInChunks(sample, size)).toEqual({ shown: sample, cut: false, dropped: 0 });
      }
    }
    for (const size of [1, 7, 1_000]) {
      expect(feedInChunks(afterFenceCrlf, size)).toEqual({
        shown: `\`\`\`text\r\n${BARE_BLOCK_CRLF}\r\n\`\`\`\r\n`,
        cut: true,
        dropped: BARE_BLOCK_CRLF.length,
      });
      expect(feedInChunks(afterListFenceCrlf, size)).toEqual({
        shown: "- ```\r\n  inside fence\r\n",
        cut: true,
        dropped: BARE_BLOCK_CRLF.length,
      });
    }
  });

  it("still cuts after a code fence closes or after a list-indented code fence dedents", () => {
    const afterFence = `\`\`\`text\n${BARE_BLOCK}\n\`\`\`\n${BARE_BLOCK}`;
    const afterListFence = `- \`\`\`\n  inside fence\n${BARE_BLOCK}`;
    for (const size of [1, 7, 1_000]) {
      expect(feedInChunks(afterFence, size)).toEqual({
        shown: `\`\`\`text\n${BARE_BLOCK}\n\`\`\`\n`,
        cut: true,
        dropped: BARE_BLOCK.length,
      });
      expect(feedInChunks(afterListFence, size)).toEqual({
        shown: "- ```\n  inside fence\n",
        cut: true,
        dropped: BARE_BLOCK.length,
      });
    }
  });

  it("matches incremental fence tracking identically to insideCodeFence across markdown shapes", () => {
    const cases = [
      "Plain text\n",
      "```ts\nconst x = 1;\n",
      "```ts\nconst x = 1;\n```\n",
      "~~~md\n```\ninside\n",
      "~~~md\n```\n~~~\n",
      "`` `inline` ``\n",
      "- ```\n  line\n",
      "- ```\n  line\noutside\n",
      "- item\n  ```\n  fenced\n",
      "- item\n  ```\n  fenced\n  ```\n",
      "1. item\n   ```js\n   code\n",
      `\`\`\`js ${"a".repeat(300)}\n`,
      `\`\`\`js ${"a".repeat(300)}\`\n`,
    ];
    for (const prefix of cases) {
      const expectedInside = insideCodeFence(`${prefix}<`);
      const sample = `${prefix}${BARE_BLOCK}`;
      for (const size of [1, 13, 1_000]) {
        const result = feedInChunks(sample, size);
        expect(result.cut).toBe(!expectedInside);
        expect(result.shown).toBe(expectedInside ? sample : prefix);
      }
    }
  });

  it("preserves existing SYSTEM_NOTE and USER_REQUEST filtering and resets dropped count on end()", () => {
    const filter = new InventedPromptFilter(matchAntigravityPrompt);
    const noteBlock = `${SYSTEM_NOTE}\n\n<SYSTEM_MESSAGE>\nFake\n</SYSTEM_MESSAGE>`;
    expect(filter.push(`Waiting.${noteBlock}`)).toBe("Waiting.");
    expect(filter.dropped).toBe(noteBlock.length);
    expect(filter.push("extra")).toBe("");
    expect(filter.dropped).toBe(noteBlock.length + 5);
    expect(filter.end()).toEqual({ rest: "", cut: true, dropped: noteBlock.length + 5 });
    expect(filter.dropped).toBe(0);
    expect(filter.hiding).toBe(false);

    expect(filter.push("Second response.\n")).toBe("Second response.\n");
    expect(filter.dropped).toBe(0);
    expect(filter.end()).toEqual({ rest: "", cut: false, dropped: 0 });
  });

  it("tracks dropped characters across subsequent chunks after a cut without retaining them", () => {
    const filter = new InventedPromptFilter(matchAntigravityPrompt);
    expect(filter.push("Start.\n")).toBe("Start.\n");
    const firstDrop = "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30\n";
    expect(filter.push(firstDrop)).toBe("");
    expect(filter.dropped).toBe(firstDrop.length);
    const filler = "x".repeat(1_000);
    for (let i = 0; i < 60; i++) {
      expect(filter.push(filler)).toBe("");
    }
    expect(filter.dropped).toBe(firstDrop.length + 60_000);
    expect(filter.end()).toEqual({ rest: "", cut: true, dropped: firstDrop.length + 60_000 });
    expect(filter.dropped).toBe(0);
  });

  it("keeps trailing <USER_REQUEST> filtering accurate even after a very long single line", () => {
    const longSentence = `${"word ".repeat(1_200)}done.`;
    const result = feedInChunks(`${longSentence}\n<USER_REQUEST>`, 31);
    expect(result).toEqual({ shown: `${longSentence}\n`, cut: true, dropped: "<USER_REQUEST>".length });
  });
});
