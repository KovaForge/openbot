import { endsReply } from "./text-tool-call";

export type InventedPromptMatch = "whole" | "partial" | "none";

const LIST_ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/u;
const CODE_FENCE = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/u;
const MAX_FENCE_PREFIX = 256;
const MAX_LAST_LINE_LENGTH = 4_096;
const LINE_EDGE_LENGTH = 256;

interface FenceState {
  readonly open: { readonly marks: string; readonly itemIndent: number } | null;
  readonly itemIndent: number | null;
}

const EMPTY_FENCE: FenceState = { open: null, itemIndent: null };

function canStartFenceOrList(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x60 ||
    code === 0x7e ||
    code === 0x2d ||
    code === 0x2a ||
    code === 0x2b ||
    (code >= 0x30 && code <= 0x39)
  );
}

function stepFenceLine(state: FenceState, raw: string): FenceState {
  const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  if (state.open === null && state.itemIndent === null) {
    if (line.length === 0 || !canStartFenceOrList(line.charCodeAt(0))) return state;
  }
  let { open, itemIndent } = state;
  const indent = line.length - line.trimStart().length;
  if (open && open.itemIndent > 0 && line.trim() && indent < open.itemIndent) open = null;
  const fence = CODE_FENCE.exec(line);
  if (!open) {
    const item = LIST_ITEM.exec(line);
    if (item) itemIndent = item[0].length - (item[6]?.length ?? 0);
    else if (line.trim() && itemIndent !== null && indent < itemIndent) itemIndent = null;
  }
  if (!fence) return { open, itemIndent };
  const [, lead = "", marks = "", rest = ""] = fence;
  if (open === null) {
    if (marks[0] === "`" && rest.includes("`")) return { open, itemIndent };
    const onItemLine = lead.length > indent ? lead.length : null;
    open = { marks, itemIndent: onItemLine ?? (itemIndent !== null && indent >= itemIndent ? itemIndent : 0) };
  } else if (
    lead.length === indent &&
    marks[0] === open.marks[0] &&
    marks.length >= open.marks.length &&
    !rest.trim()
  ) {
    open = null;
  }
  return { open, itemIndent };
}

export class InventedPromptFilter {
  #fence: FenceState = EMPTY_FENCE;
  #linePrefix = "";
  #lineTruncated = false;
  #lineExtraHasBacktick = false;
  #lineExtraHasNonSpace = false;
  #lineHead = "";
  #lineTail = "";
  #lineOverflowed = false;
  #lineHasNonSpace = false;
  #lastNonEmptyLine = "";
  #trailingGap = "";
  #atLineStart = true;
  #held = "";
  #cut = false;
  #dropped = 0;

  constructor(private readonly match: (text: string, endedAfter?: string) => InventedPromptMatch) {}

  get hiding(): boolean {
    return this.#cut || this.#held !== "";
  }

  get dropped(): number {
    return this.#dropped;
  }

  push(text: string): string {
    if (this.#cut) {
      this.#dropped += text.length;
      return "";
    }
    let rest = this.#held + text;
    let shown = "";
    this.#held = "";
    while (rest) {
      const lineEnd = rest.indexOf("\n") + 1 || rest.length;
      const found = this.#findStart(rest, lineEnd);
      const end = found?.at ?? lineEnd;
      if (end > 0) {
        const piece = rest.slice(0, end);
        shown += piece;
        this.#trackShown(piece);
        this.#atLineStart = rest[end - 1] === "\n";
      }
      rest = rest.slice(end);
      if (!found) continue;
      if (found.match === "whole") {
        this.#cut = true;
        this.#dropped += rest.length;
      } else {
        this.#held = rest;
      }
      break;
    }
    return shown;
  }

  end(): { rest: string; cut: boolean; dropped: number } {
    const cut = this.#cut || this.match(`${this.#held}\n`, this.#endedAfter()) === "whole";
    const rest = cut ? "" : this.#held;
    const dropped = this.#cut ? this.#dropped : cut ? this.#held.length : 0;
    this.#fence = EMPTY_FENCE;
    this.#clearCurrentLine();
    this.#lastNonEmptyLine = "";
    this.#trailingGap = "";
    this.#atLineStart = true;
    this.#held = "";
    this.#cut = false;
    this.#dropped = 0;
    return { rest, cut, dropped };
  }

  #findStart(rest: string, lineEnd: number): { at: number; match: InventedPromptMatch } | null {
    for (const at of [this.#atLineStart ? 0 : -1, systemNoteStart(rest.slice(0, lineEnd))]) {
      if (at < 0) continue;
      const match = this.#matchOutsideCode(rest.slice(at), rest.slice(0, at));
      if (match !== "none") return { at, match };
    }
    return null;
  }

  #matchOutsideCode(text: string, before: string): InventedPromptMatch {
    const match = this.match(text);
    if (match === "none") return match;
    return stepFenceLine(this.#fence, this.#fenceLine(before + text.charAt(0))).open !== null ? "none" : match;
  }

  #trackShown(piece: string): void {
    let start = 0;
    for (let nl = piece.indexOf("\n", start); nl >= 0; nl = piece.indexOf("\n", start)) {
      this.#appendCurrentLine(piece.slice(start, nl));
      this.#fence = stepFenceLine(this.#fence, this.#fenceLine(""));
      if (this.#lineHasNonSpace) {
        this.#lastNonEmptyLine = this.#currentLineText();
        this.#trailingGap = "\n";
      } else if (this.#lastNonEmptyLine !== "") {
        this.#trailingGap = "\n";
      }
      this.#clearCurrentLine();
      start = nl + 1;
    }
    if (start < piece.length) this.#appendCurrentLine(piece.slice(start));
  }

  #appendCurrentLine(segment: string): void {
    if (!segment) return;
    if (!this.#lineTruncated) {
      const room = MAX_FENCE_PREFIX - this.#linePrefix.length;
      if (segment.length <= room) {
        this.#linePrefix += segment;
      } else {
        this.#linePrefix += segment.slice(0, room);
        this.#lineTruncated = true;
        const overflow = segment.slice(room);
        if (overflow.includes("`")) this.#lineExtraHasBacktick = true;
        if (overflow.trim() !== "") this.#lineExtraHasNonSpace = true;
      }
    } else {
      if (!this.#lineExtraHasBacktick && segment.includes("`")) this.#lineExtraHasBacktick = true;
      if (!this.#lineExtraHasNonSpace && segment.trim() !== "") this.#lineExtraHasNonSpace = true;
    }
    if (!this.#lineHasNonSpace && segment.trim() !== "") this.#lineHasNonSpace = true;
    if (!this.#lineOverflowed) {
      if (this.#lineHead.length + segment.length <= MAX_LAST_LINE_LENGTH) {
        this.#lineHead += segment;
      } else {
        const combined = this.#lineHead + segment;
        this.#lineHead = combined.slice(0, LINE_EDGE_LENGTH);
        this.#lineTail = combined.slice(-LINE_EDGE_LENGTH);
        this.#lineOverflowed = true;
      }
    } else {
      this.#lineTail += segment;
      if (this.#lineTail.length > LINE_EDGE_LENGTH * 2) this.#lineTail = this.#lineTail.slice(-LINE_EDGE_LENGTH);
    }
  }

  #clearCurrentLine(): void {
    this.#linePrefix = "";
    this.#lineTruncated = false;
    this.#lineExtraHasBacktick = false;
    this.#lineExtraHasNonSpace = false;
    this.#lineHead = "";
    this.#lineTail = "";
    this.#lineOverflowed = false;
    this.#lineHasNonSpace = false;
  }

  #fenceLine(extra: string): string {
    if (!this.#lineTruncated) return this.#linePrefix + extra;
    const hasBacktick = this.#lineExtraHasBacktick || extra.includes("`");
    if (hasBacktick) return `${this.#linePrefix}\``;
    const hasNonSpace = this.#lineExtraHasNonSpace || extra.trim() !== "";
    return hasNonSpace ? `${this.#linePrefix}x` : this.#linePrefix;
  }

  #currentLineText(): string {
    if (!this.#lineOverflowed) return this.#lineHead;
    return `${this.#lineHead} ${this.#lineTail.slice(-LINE_EDGE_LENGTH)}`;
  }

  #endedAfter(): string {
    if (this.#lineHasNonSpace) return this.#currentLineText();
    if (this.#lastNonEmptyLine === "") return "";
    return `${this.#lastNonEmptyLine}${this.#trailingGap}`;
  }
}

const REQUEST_TAG = "<USER_REQUEST>";
const REQUEST_TAGS = [REQUEST_TAG, "</USER_REQUEST>"];
const LEADING_REQUEST_TAGS = /^(?:<\/?USER_REQUEST>\s*)*/u;
const SYSTEM_NOTE = "The following is a <SYSTEM_MESSAGE> not actually sent by the user.";
const SYSTEM_TAG = "<SYSTEM_MESSAGE>";
const SYSTEM_TAG_LINE = /^<SYSTEM_MESSAGE>[ \t]*\r?$/u;
const SYSTEM_MESSAGE_HEADER = "[Message] timestamp=";
const ROLE_LINES = ["user", "user:", "ユーザー", "ユーザー:", "USER_REQUEST", "USER_REQUEST:"];
const PARTIAL_LINE_STARTS = [...ROLE_LINES, SYSTEM_NOTE];
const ROLE_NEXT_STARTS = [REQUEST_TAG, SYSTEM_NOTE];
const REQUEST_LINES = [REQUEST_TAG, "USER_REQUEST", "USER_REQUEST:"];
const REQUEST_END = /\n<\/USER_REQUEST>\s*<ADDITIONAL_METADATA>/u;

function systemNoteStart(line: string): number {
  const whole = line.lastIndexOf(SYSTEM_NOTE);
  if (whole >= 0) return whole;
  for (let at = Math.max(0, line.length - SYSTEM_NOTE.length); at < line.length; at++)
    if (SYSTEM_NOTE.startsWith(line.slice(at))) return at;
  return -1;
}

function matchOnlyRequestTags(text: string, endedAfter: string | undefined): InventedPromptMatch {
  const tags = LEADING_REQUEST_TAGS.exec(text)?.[0] ?? "";
  const rest = text.slice(tags.length);
  if (endedAfter === undefined) return REQUEST_TAGS.some((tag) => tag.startsWith(rest)) ? "partial" : "none";
  if (!tags || rest) return "none";
  const before = endedAfter.trimEnd();
  return endsReply(before, endedAfter.slice(before.length), tags.split("<").length - 1) ? "whole" : "none";
}

export function matchAntigravityPrompt(text: string, endedAfter?: string): InventedPromptMatch {
  const onlyTags = matchOnlyRequestTags(text, endedAfter);
  if (onlyTags !== "none") return onlyTags;
  const lineEnd = text.indexOf("\n");
  const firstLine = lineEnd < 0 ? text : text.slice(0, lineEnd);
  const line = firstLine.trimEnd();
  const isSystemNote = line.startsWith(SYSTEM_NOTE);
  const isBareSystemTag = SYSTEM_TAG_LINE.test(firstLine);
  if (lineEnd < 0)
    return text &&
      (isSystemNote ||
        isBareSystemTag ||
        SYSTEM_TAG.startsWith(text) ||
        PARTIAL_LINE_STARTS.some((start) => start.startsWith(text) || start === line))
      ? "partial"
      : "none";
  if (isBareSystemTag) {
    const afterLine = text.slice(lineEnd + 1);
    if (afterLine.startsWith(SYSTEM_MESSAGE_HEADER)) return "whole";
    return SYSTEM_MESSAGE_HEADER.startsWith(afterLine) ? "partial" : "none";
  }
  const next = text.slice(lineEnd).trimStart();
  if (isSystemNote) {
    if (/^<SYSTEM_MESSAGE>[ \t]*\r?\n/u.test(next)) return "whole";
    return SYSTEM_TAG.startsWith(next.trimEnd()) ? "partial" : "none";
  }
  if (ROLE_LINES.includes(line)) {
    if (/^<USER_REQUEST>[ \t]*\r?\n/u.test(next) || next.startsWith(SYSTEM_NOTE)) return "whole";
    if (ROLE_NEXT_STARTS.some((start) => start.startsWith(next.trimEnd()))) return "partial";
  }
  if (!REQUEST_LINES.includes(line)) return "none";
  return REQUEST_END.test(text) ? "whole" : "partial";
}
