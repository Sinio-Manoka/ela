import assert from "node:assert/strict";
import test from "node:test";

import { chatTitleFromPrompt } from "../src/lib/chat-title.ts";

test("first message with attachments produces a valid one-line chat title", () => {
  const prompt = "can you read these\n\nAttached files: one.pdf, two.pdf";
  const title = chatTitleFromPrompt(prompt);

  assert.ok(title.startsWith("can you read these Attached files: one.pdf"));
  assert.ok(title.endsWith("…"));
  assert.doesNotMatch(title, /[\p{Cc}]/u);
  assert.ok(Array.from(title).length <= 48);
});

test("multiline prompts and control characters are normalized", () => {
  assert.equal(chatTitleFromPrompt("  first\n\tsecond\u0085third  "), "first second third");
  assert.equal(chatTitleFromPrompt("\n\t"), "");
});

test("truncation preserves complete Unicode characters", () => {
  const title = chatTitleFromPrompt(`${"a".repeat(46)}😀more`);
  assert.equal(title, `${"a".repeat(46)}😀…`);
  assert.equal(Array.from(title).length, 48);
});
