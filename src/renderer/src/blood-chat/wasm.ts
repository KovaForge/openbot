import type { RowSource } from "./transcript";

export const ABI_VERSION = 2;

export interface RowPatch {
  id: string;
  author: string;
  status: string;
  keep: number;
  html: string[];
}

export interface Patch {
  top: number;
  bottom: number;
  rows: RowPatch[];
}

export interface Anchor {
  id: string;
  offset: number;
}

export interface View {
  anchor: Anchor | null;
  scrollTop: number;
  height: number;
  stick: boolean;
}

interface Exports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (pointer: number, size: number) => void;
  blood_chat_abi_version: () => number;
  blood_chat_open: () => bigint;
  blood_chat_set_messages: (handle: bigint, pointer: number, length: number) => number;
  blood_chat_append_delta: (handle: bigint, id: number, idLength: number, delta: number, deltaLength: number) => number;
  blood_chat_set_view: (
    handle: bigint,
    anchor: number,
    anchorLength: number,
    offset: number,
    scrollTop: number,
    height: number,
    stick: number,
  ) => void;
  blood_chat_set_heights: (handle: bigint, pointer: number, length: number) => number;
  blood_chat_poll: (handle: bigint) => number;
  blood_chat_read: (handle: bigint, pointer: number, length: number) => number;
}

export async function loadTranscriptModule(bytes: BufferSource) {
  const instance = new WebAssembly.Instance(await WebAssembly.compile(bytes), {});
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the ABI version check below guards the export shape
  const wasm = instance.exports as unknown as Exports;
  wasm.__wasm_call_ctors?.();
  const abi = wasm.blood_chat_abi_version();
  if (abi !== ABI_VERSION) throw new Error(`The chat module has ABI ${abi}, not ${ABI_VERSION}.`);
  const handle = wasm.blood_chat_open();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function withBytes<Result>(texts: string[], call: (spans: [number, number][]) => Result): Result {
    const encoded = texts.map((text) => encoder.encode(text));
    const spans = encoded.map((value): [number, number] => {
      const pointer = wasm.blood_alloc(value.length || 1, 1) >>> 0;
      if (pointer === 0) throw new Error("The chat module is out of memory.");
      new Uint8Array(wasm.memory.buffer, pointer, value.length).set(value);
      return [pointer, value.length];
    });
    try {
      return call(spans);
    } finally {
      for (const [pointer, length] of spans) wasm.blood_free(pointer, length || 1);
    }
  }

  function check(status: number, call: string): void {
    if (status !== 0) throw new Error(`The chat module refused ${call} (status ${status}).`);
  }

  return {
    setMessages(messages: RowSource[]): void {
      withBytes([JSON.stringify({ messages })], ([[pointer, length] = [0, 0]]) =>
        check(wasm.blood_chat_set_messages(handle, pointer, length), "the messages"),
      );
    },
    appendDelta(id: string, delta: string): void {
      withBytes([id, delta], ([[first, firstLength] = [0, 0], [second, secondLength] = [0, 0]]) =>
        check(wasm.blood_chat_append_delta(handle, first, firstLength, second, secondLength), "a delta"),
      );
    },
    setView(view: View): void {
      withBytes([view.anchor?.id ?? ""], ([[pointer, length] = [0, 0]]) =>
        wasm.blood_chat_set_view(
          handle,
          pointer,
          length,
          Math.round(view.anchor?.offset ?? 0),
          Math.max(0, Math.round(view.scrollTop)),
          Math.round(view.height),
          view.stick ? 1 : 0,
        ),
      );
    },
    setHeights(rows: { id: string; height: number }[]): void {
      withBytes([JSON.stringify({ rows })], ([[pointer, length] = [0, 0]]) =>
        check(wasm.blood_chat_set_heights(handle, pointer, length), "the row heights"),
      );
    },
    poll(): Patch {
      const length = wasm.blood_chat_poll(handle);
      const pointer = wasm.blood_alloc(length || 1, 1) >>> 0;
      try {
        check(wasm.blood_chat_read(handle, pointer, length), "a read");
        // biome-ignore lint/nursery/noUnsafeTypeAssertion: our own module encodes this shape
        return JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, pointer, length))) as Patch;
      } finally {
        wasm.blood_free(pointer, length || 1);
      }
    },
  };
}
