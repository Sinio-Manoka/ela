const http = require("node:http");
const https = require("node:https");
const readline = require("node:readline");
const { randomUUID } = require("node:crypto");

const input = readline.createInterface({ input: process.stdin });
let server;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

input.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method !== "configure" || server) {
    send({ id, error: { code: -32601, message: "Invalid provider relay operation." } });
    return;
  }
  const endpoint = new URL(params.endpoint);
  const route = "/" + randomUUID();
  const marker = randomUUID();
  server = http.createServer((request, response) =>
    forward(request, response, endpoint, route, marker, params.key),
  );
  server.maxConnections = 16;
  server.on("error", () => send({ id, error: { code: -32000, message: "The provider relay could not listen." } }));
  server.listen(0, "127.0.0.1", () => {
    send({ id, result: { endpoint: `http://127.0.0.1:${server.address().port}${route}`, marker } });
  });
});

input.on("close", () => {
  server?.closeAllConnections();
  server?.close();
});

function fail(response, code, message) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(code, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: { message } }));
}

function forward(request, response, endpoint, route, marker, key) {
  if (!["GET", "HEAD", "POST"].includes(request.method) || !request.url?.startsWith(route + "/")) {
    fail(response, 404, "Unknown provider route.");
    return;
  }
  let incoming;
  try {
    incoming = new URL(request.url, "http://127.0.0.1");
    if (!incoming.pathname.startsWith(route + "/")) throw new Error();
    const segments = incoming.pathname.slice(route.length + 1).split("/");
    if (segments.some((part) => /[\\/\x00-\x1f]/.test(decodeURIComponent(part))
       || [".", ".."].includes(decodeURIComponent(part)))) throw new Error();
  } catch {
    fail(response, 400, "Invalid provider route.");
    return;
  }
  const target = new URL(endpoint);
  target.pathname = endpoint.pathname.replace(/\/$/, "") + incoming.pathname.slice(route.length);
  const headers = {};
  let authorized = false;
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value !== "string") continue;
    if (value === marker || value === "Bearer " + marker) {
      if (!["authorization", "api-key", "x-api-key", "x-goog-api-key"].includes(name)) continue;
      headers[name] = value === marker ? key : "Bearer " + key;
      authorized = true;
    } else if (["accept", "content-type", "content-length", "anthropic-version",
      "anthropic-beta", "openai-beta"].includes(name)) {
      headers[name] = value;
    }
  }
  for (const [name, value] of incoming.searchParams) {
    if (name === "key" && value === marker) {
      target.searchParams.append(name, key);
      authorized = true;
    } else if (!["key", "access_token", "api_key"].includes(name)) {
      target.searchParams.append(name, value);
    }
  }
  if (!authorized) {
    fail(response, 401, "The selected provider did not use the configured API key.");
    return;
  }

  const transport = target.protocol === "https:" ? https : http;
  const upstream = transport.request(target, { method: request.method, headers, timeout: 300_000 }, (reply) => {
    if (reply.statusCode >= 300) {
      reply.resume();
      const code = reply.statusCode >= 400 ? reply.statusCode : 502;
      fail(response, code, `Provider request failed (HTTP ${code}).`);
      return;
    }
    const metadata = {};
    for (const name of ["content-type", "content-length", "content-encoding", "cache-control"]) {
      if (reply.headers[name] !== undefined) metadata[name] = reply.headers[name];
    }
    response.writeHead(reply.statusCode, metadata);
    reply.on("error", () => response.destroy());
    reply.pipe(response);
  });
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => fail(response, 502, "Could not reach the selected provider."));
  request.on("aborted", () => upstream.destroy());
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
}
