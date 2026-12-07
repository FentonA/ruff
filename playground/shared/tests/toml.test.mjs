import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initSync, parse } from "toml_wasm";
import schema from "../../../ty.schema.json" with { type: "json" };
import { configure, validate } from "../src/toml.ts";

// Node can't fetch a file: URL. Use the same wasm-pack output as the worker.
initSync({
  module: readFileSync(
    new URL("../toml_wasm/toml_wasm_bg.wasm", import.meta.url),
  ),
});
await configure(schema);

async function markedText(text) {
  return (await validate(text)).map(({ range }) =>
    text.slice(range.start, range.end),
  );
}

test("the WASM parser returns JSON token offsets and TOML diagnostics", () => {
  const range = { start: 4, end: 7 };
  assert.deepEqual(parse("a = inf"), {
    json: '{"a":null}',
    spans: [
      [1, { start: 0, end: 1 }],
      [5, range],
    ],
    errors: [{ message: "expected a finite number", range }],
  });
});

test("a missing span is distinct from an empty span after an assignment", async () => {
  const text = 'unknown = "📦"\n' + "x.".repeat(80) + "y = 1";
  const [error, schemaError] = await validate(text);
  assert.match(error.message, /recursion limit/);
  assert.equal(error.range, undefined);
  // A file-wide error must not suppress a schema error at offset zero.
  assert.deepEqual(schemaError.range, { start: 0, end: 7 });

  assert.deepEqual(parse("a = ").errors[0].range, { start: 4, end: 4 });
  assert.deepEqual(await markedText("environment.python-version = "), ["="]);
});

test("diagnostics retain their original UTF-16 ranges in arrays, inline tables and dotted keys", async () => {
  for (const [text, token] of [
    ['# 🐍\r\n[src]\r\ninclude = ["📦", false,]', "false"],
    ['environment = { python-version = "3.99" }', '"3.99"'],
    ['environment.pythn-version = "3.13"', "pythn-version"],
    ['[rules]\nall = "error"\nall = "ignore"', "all"],
  ]) {
    assert.deepEqual(await markedText(text), [token], text);
  }
});

test("TOML values with no JSON equivalent don't pass as optional settings", async () => {
  assert.deepEqual(
    await markedText("[analysis]\nstrict-equality-semantics = nan"),
    ["nan"],
  );
  assert.deepEqual(await markedText("[environment]\npython = 2025-12-31"), [
    "2025-12-31",
  ]);
});
