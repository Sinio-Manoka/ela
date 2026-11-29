const assert = require("node:assert/strict");
let incoming = Buffer.alloc(0);
let uri;
let saved = false;
let changed = false;

const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};
const reply = (id, result) => send({ id, result });

function handle(message) {
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      assert.ok(params.rootUri.startsWith("file:"));
      assert.deepEqual(params.capabilities.general.positionEncodings, ["utf-16"]);
      reply(id, {
        capabilities: { textDocumentSync: { openClose: true, change: 2, save: { includeText: true } }, hoverProvider: true },
      });
      break;
    case "initialized":
      break;
    case "textDocument/didOpen":
      uri = params.textDocument.uri;
      assert.equal(params.textDocument.version, 1);
      assert.equal(params.textDocument.text, "line\r\n😀!");
      send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [{ message: "fixture" }] } });
      break;
    case "textDocument/didChange":
      assert.equal(params.textDocument.uri, uri);
      assert.equal(params.textDocument.version, 2);
      assert.deepEqual(params.contentChanges, [{
        range: { start: { line: 0, character: 0 }, end: { line: 1, character: 3 } },
        text: "changed",
      }]);
      changed = true;
      break;
    case "textDocument/didSave":
      assert.ok(changed);
      assert.equal(params.text, "changed");
      saved = true;
      break;
    case "textDocument/hover":
      assert.ok(saved);
      assert.equal(params.textDocument.uri, uri);
      assert.deepEqual(params.position, { line: 0, character: 1 });
      reply(id, { contents: "fixture hover" });
      break;
    case "textDocument/didClose":
      assert.equal(params.textDocument.uri, uri);
      break;
    case "shutdown":
      reply(id, null);
      break;
    case "exit":
      process.exit(0);
      break;
    default:
      assert.fail(`Unexpected request ${method}`);
  }
}

process.stdin.on("data", (chunk) => {
  incoming = Buffer.concat([incoming, chunk]);
  for (;;) {
    const end = incoming.indexOf("\r\n\r\n");
    if (end === -1) return;
    const length = Number(incoming.toString("ascii", 0, end).split(":")[1]);
    const start = end + 4;
    if (incoming.length < start + length) return;
    const message = JSON.parse(incoming.toString("utf8", start, start + length));
    incoming = incoming.subarray(start + length);
    handle(message);
  }
});
