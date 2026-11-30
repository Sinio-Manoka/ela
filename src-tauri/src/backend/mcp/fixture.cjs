const readline = require("node:readline");
const http = require("node:http");
const mode = process.argv[1];
function respond(message) {
  if (message.id === undefined) return null;
  let result;
  switch (message.method) {
    case "initialize":
      result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1.0" } };
      break;
    case "tools/list":
      result = { tools: [{ name: message.params?.cursor ? "second" : "echo",
        description: "Synthetic fixture tool",
        inputSchema: { type: "object", properties: { value: { type: "string" } },
          required: ["value"], additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false } }],
        ...(message.params?.cursor ? {} : { nextCursor: "page-two" }) };
      break;
    case "tools/call":
      result = { content: [{ type: "text", text: JSON.stringify(message.params.arguments) }] };
      break;
    case "ping": result = {}; break;
    default: return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unsupported method" } };
  }
  return { jsonrpc: "2.0", id: message.id, result };
}
if (mode === "http" || mode === "oauth") {
  http.createServer((request, response) => {
    const base = `http://127.0.0.1:${request.socket.localPort}`;
    const json = (value, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (mode === "oauth") {
      if (request.url.startsWith("/.well-known/oauth-protected-resource")) {
        json({ resource: `${base}/mcp`, authorization_servers: [base] }); return;
      }
      if (request.url.startsWith("/.well-known/oauth-authorization-server")) {
        json({ issuer: base, authorization_endpoint: "https://authorization.example.invalid/authorize",
          token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
          response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] }); return;
      }
      if (request.url === "/register" || request.url === "/token") {
        let body = "";
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
          if (request.url === "/register") {
            json({ ...JSON.parse(body), client_id: "synthetic-client" }, 201);
          } else {
            const form = new URLSearchParams(body);
            if (form.get("grant_type") === "authorization_code" && !form.get("code_verifier")) {
              json({ error: "invalid_request" }, 400); return;
            }
            json({ access_token: "synthetic-oauth-access", refresh_token: "synthetic-oauth-refresh",
              token_type: "Bearer", expires_in: 3600 });
          }
        });
        return;
      }
    }
    const token = mode === "oauth" ? "synthetic-oauth-access" : "synthetic-fixture-token";
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end();
      return;
    }
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const result = respond(JSON.parse(body));
      if (!result) { response.writeHead(202).end(); return; }
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    });
  }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
} else {
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const result = respond(JSON.parse(line));
    if (result) process.stdout.write(JSON.stringify(result) + "\n");
  });
}
