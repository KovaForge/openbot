import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ConversationMessage, ConversationPage } from "@openbot/contracts/ipc";
import { allowedEvent } from "../src/preload/blood-chat-events";
import { createTranscript, rowSource, UNSUPPORTED_NOTICE } from "../src/renderer/src/blood-chat/transcript";
import { loadTranscriptModule } from "../src/renderer/src/blood-chat/wasm";

const wasm = readFileSync(resolve("src/renderer/src/blood-chat/generated/blood_chat.wasm"));

function message(id: string, text: string, extra: Partial<ConversationMessage> = {}): ConversationMessage {
  return { id, author: "assistant", text, createdAt: "2026-01-01T00:00:00Z", status: "completed", ...extra };
}

function page(messages: ConversationMessage[], revision: number): ConversationPage {
  const pageInfo = { hasOlder: false, olderCursor: null };
  return { agentId: "a", threadId: "t", activeTurnId: null, revision, messages, references: {}, pageInfo };
}

function delta(text: string, revision: number) {
  return {
    type: "conversation-delta" as const,
    agentId: "a",
    threadId: "t",
    turnId: "turn",
    messageId: "2",
    delta: text,
    createdAt: "2026-01-01T00:00:00Z",
    revision,
  };
}

const transcript = createTranscript("a");
assert.equal(transcript.applyPage(page([message("1", "hi")], 1), "replace"), true);
assert.equal(transcript.applyDelta(delta("one ", 2))?.added, true);
assert.equal(transcript.applyDelta(delta("two", 3))?.added, false);
assert.equal(transcript.applyDelta(delta("two", 3)), null);
assert.equal(transcript.applyPage(page([message("1", "hi"), message("2", "one ")], 2), "latest"), true);
assert.equal(transcript.applyPage(page([message("1", "hi")], 1), "latest"), false);
assert.equal(transcript.applyPage(page([message("0", "old")], 1), "older"), true);
assert.deepEqual(
  transcript.messages().map((entry) => entry.text),
  ["old", "hi", "one two"],
);
// biome-ignore lint/nursery/noUnsafeTypeAssertion: only the presence of a prompt matters here
assert.ok(rowSource(message("3", "Pick", { questionPrompt: {} as never })).text.includes(UNSUPPORTED_NOTICE));

const module = await loadTranscriptModule(wasm);
module.setMessages(Array.from({ length: 500 }, (_, index) => rowSource(message(`m${index}`, `Message ${index}`))));
module.setView({ anchor: null, scrollTop: 0, height: 600, stick: true });
const first = module.poll();
assert.ok(first.rows.length < 40);
assert.equal(first.rows.at(-1)?.id, "m499");
assert.equal(first.bottom, 0);
assert.ok(module.poll().rows.every((row) => row.html.length === 0));
module.setView({ anchor: null, scrollTop: 0, height: 600, stick: false });
assert.equal(module.poll().rows[0]?.id, "m0");
module.setView({ anchor: { id: "m250", offset: -20 }, scrollTop: 0, height: 600, stick: false });
assert.ok(module.poll().rows.some((row) => row.id === "m250"));

const streaming = await loadTranscriptModule(wasm);
streaming.setMessages([rowSource(message("1", "First.\n\n```ts\nconst a = 1;\n\nconst b"))]);
assert.equal(streaming.poll().rows[0]?.html.length, 2);
streaming.appendDelta("1", " = 2;\n```\n\nLast 漢字 😀\n\n| a |\n|---|\n| 1 |");
const row = streaming.poll().rows[0];
assert.equal(row?.keep, 1);
assert.ok(row?.html[0]?.includes('data-tone="keyword"'));
assert.ok(row?.html.join("").includes("<p>Last 漢字 😀</p>"));
assert.ok(row?.html.join("").includes("<table>"));

async function blocks(text: string): Promise<string[]> {
  const chat = await loadTranscriptModule(wasm);
  chat.setMessages([rowSource(message("1", text))]);
  return chat.poll().rows[0]?.html ?? [];
}

const after = await blocks("```\ncode\n```\nAfter the fence");
assert.equal(after.length, 2);
assert.ok(after[1]?.includes("<p>After the fence</p>"));
assert.ok((await blocks("```\n~~~\ninner\n~~~\n```"))[0]?.includes("~~~\ninner\n~~~"));
const nested = await blocks("````\n```\ninner\n```\n````\nTail");
assert.ok(nested[0]?.includes("```\ninner\n```"));
assert.ok(nested[1]?.includes("<p>Tail</p>"));
assert.ok((await blocks("```a``` starts this line"))[0]?.includes("starts this line"));
assert.equal((await blocks("Before\n```ts\nconst a = 1;\n```")).length, 2);
assert.ok((await blocks("- item\n  ```\n  code\n  ```"))[0]?.includes("<li>"));

for (const label of ["código", "漢字", "🦀", "ts 漢字"]) {
  const [html] = await blocks(`\`\`\`${label}\nx\n\`\`\``);
  assert.ok(html && /^<pre( data-lang="[^"<>]*")?><code>/.test(html) && html.includes("x"), label);
}

assert.equal(allowedEvent({ type: "conversation-invalidated", agentId: "a", revision: 9 }, "a"), true);
assert.equal(allowedEvent({ type: "conversation-invalidated", agentId: "b", revision: 9 }, "a"), false);
const sideDelta = { ...delta("side", 9), type: "agent-task-conversation-delta" as const, taskId: "task" };
assert.equal(allowedEvent(sideDelta, "a"), false);

process.stdout.write("blood chat e2e passed\n");
