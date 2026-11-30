import { useEffect, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { backendMessage } from "@/lib/agent-catalog";
import {
  cancelMcpSignIn, checkMcpServer, listMcpServers, removeMcpServer,
  saveMcpServer, setMcpToken, signInMcpServer, signOutMcpServer,
  type McpServerView, type McpSettings as Settings,
} from "@/lib/backend/mcp";

const field = "h-7 rounded-md border-border/70 bg-background/60 px-2 text-xs md:text-xs";
type Draft = { id: string | null; name: string; enabled: boolean; remote: boolean;
  command: string; args: string; env: string; url: string; clientId: string };
const blank: Draft = { id: null, name: "", enabled: false, remote: true,
  command: "", args: "[]", env: "", url: "", clientId: "" };

function draft(server: McpServerView): Draft {
  const transport = server.transport;
  return { ...blank, id: server.id, name: server.name, enabled: server.enabled,
    ...(transport.type === "http"
      ? { remote: true, url: transport.url, clientId: transport.clientId ?? "" }
      : { remote: false, command: transport.command, args: JSON.stringify(transport.args), env: transport.envVars.join(", ") }) };
}

function settings(value: Draft): Settings {
  let args: unknown = [];
  if (!value.remote) {
    try { args = JSON.parse(value.args); }
    catch { throw new Error("Arguments must be a JSON array, for example [\"server.js\"]."); }
    if (!Array.isArray(args) || !args.every((item: unknown) => typeof item === "string")) {
      throw new Error("Each argument must be a string in a JSON array.");
    }
  }
  return { name: value.name, enabled: value.enabled, transport: value.remote
    ? { type: "http", url: value.url.trim(), clientId: value.clientId.trim() || null }
    : { type: "stdio", command: value.command.trim(), args: args as string[],
      envVars: value.env.split(",").map((name) => name.trim()).filter(Boolean) } };
}

export function McpSettings() {
  const [servers, setServers] = useState<McpServerView[]>([]);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const signingInRef = useRef<string | null>(null);

  async function reload() { setServers(await listMcpServers()); }
  useEffect(() => {
    let active = true;
    void listMcpServers().then((items) => { if (active) setServers(items); })
      .catch((cause: unknown) => { if (active) setError(backendMessage(cause, "Could not load MCP servers.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      if (signingInRef.current) {
        void cancelMcpSignIn(signingInRef.current)
          .catch(() => toast.error("Could not cancel MCP sign-in. It will expire after three minutes."));
      }
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); }
    catch (cause) { toast.error(backendMessage(cause, "The MCP action failed.")); }
    finally { setBusy(false); }
  }

  function update(changes: Partial<Draft>) {
    setEditing((current) => current && { ...current, ...changes });
  }

  function edit(value: Draft) {
    setEditing(value);
    setToken("");
    setRemoving(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    await run(async () => {
      const saved = await saveMcpServer(editing.id, settings(editing));
      setEditing((current) => current && { ...current, id: saved.id });
      await reload();
      toast.success("MCP server saved. Changes apply on the next agent turn.");
    });
  }

  async function signIn(id: string) {
    signingInRef.current = id;
    setSigningIn(id);
    try {
      await signInMcpServer(id);
      await reload();
      toast.success("MCP server signed in.");
    } catch (cause) { toast.error(backendMessage(cause, "MCP sign-in failed.")); }
    finally { signingInRef.current = null; setSigningIn(null); }
  }

  const locked = busy || signingIn !== null;
  const saved = servers.find((server) => server.id === editing?.id);
  return (
    <section className="flex flex-col gap-3 pb-4 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">MCP servers</h2>
        <Button size="xs" variant="ghost" disabled={locked || loading} onClick={() => edit({ ...blank })}>
          <Plus className="size-3" />Add server
        </Button>
      </div>
      <p className="text-muted-foreground">
        Shared tools for all agents, including standalone chats. Saving does not run anything.
        Enabled servers can start or connect on the next agent turn; tool calls follow your approval rules.
      </p>
      <div className="rounded-lg border border-border/70 p-3">
        <p className="font-medium">Ela knowledge <span className="ml-1 font-normal text-muted-foreground">Built in</span></p>
        <p className="mt-1 text-muted-foreground">Agents can search your saved knowledge when you enable Global or Project knowledge in chat.
          Embeddings run locally; retrieved passages go to the agent you selected.</p>
      </div>
      {loading && <p role="status" className="text-muted-foreground">Loading MCP servers...</p>}
      {error && <div role="alert" className="text-destructive">{error}
        <Button size="xs" variant="ghost" disabled={locked} onClick={() => void run(async () => {
          await reload(); setError(null);
        })}>Retry</Button>
      </div>}
      {!loading && !error && servers.length === 0 && !editing && <p className="py-2 text-muted-foreground">
        No external servers yet. Add a local executable or a remote Streamable HTTP URL.
      </p>}
      {servers.map((server) => (
        <div key={server.id} className="rounded-lg border border-border/70 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-medium">{server.name}</p>
              <p className="mt-0.5 text-muted-foreground">
                {server.transport.type === "http" ? "Remote HTTP" : "Local process"}
                {" / "}{server.enabled ? "Enabled" : "Disabled"}
                {server.authenticated && " / Credentials saved"}
              </p>
            </div>
            <Button size="xs" variant="ghost" disabled={locked} onClick={() => edit(draft(server))}>Configure</Button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            <Button size="xs" variant="outline" disabled={locked} onClick={() => void run(async () => {
              await saveMcpServer(server.id, { name: server.name, enabled: !server.enabled, transport: server.transport });
              await reload();
              if (editing?.id === server.id) update({ enabled: !server.enabled });
            })}>{server.enabled ? "Disable" : "Enable"}</Button>
            <Button size="xs" variant="outline" disabled={locked || !server.enabled}
              title="Connects to this server; local executables will run"
              onClick={() => void run(async () => {
                const count = await checkMcpServer(server.id);
                toast.success(`Connected to ${server.name}. ${count} tool${count === 1 ? "" : "s"} available.`);
              })}>Check connection</Button>
            {server.transport.type === "http" && <>
              {signingIn === server.id
                ? <Button size="xs" variant="outline" disabled={busy} onClick={() => void run(() => cancelMcpSignIn(server.id))}>
                    <LoaderCircle className="size-3 animate-spin" />Cancel sign-in
                  </Button>
                : <Button size="xs" variant="outline" disabled={locked || !server.enabled}
                    onClick={() => void signIn(server.id)}>Sign in with browser</Button>}
              {server.authenticated && <Button size="xs" variant="ghost" disabled={locked}
                onClick={() => void run(async () => { await signOutMcpServer(server.id); await reload(); })}>Sign out</Button>}
            </>}
            <Button size="xs" variant="ghost" disabled={locked} onClick={() => setRemoving(server.id)}>Remove</Button>
          </div>
          {removing === server.id && <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Confirm server removal">
            <span>Remove this server and its saved credentials?</span>
            <Button size="xs" variant="destructive" disabled={locked} onClick={() => void run(async () => {
              await removeMcpServer(server.id); await reload(); setRemoving(null);
              if (editing?.id === server.id) { setEditing(null); setToken(""); }
            })}>Remove server</Button>
            <Button size="xs" variant="ghost" disabled={locked} onClick={() => setRemoving(null)}>Cancel</Button>
          </div>}
        </div>
      ))}
      {editing && <form onSubmit={(event) => void save(event)} className="flex flex-col gap-3 rounded-lg border border-border p-3">
        <h3 className="font-medium">{editing.id ? "Configure server" : "Add server"}</h3>
        <fieldset disabled={locked} className="flex min-w-0 flex-col gap-3 disabled:opacity-60">
          <label className="flex flex-col gap-1">Name<Input className={field} required maxLength={80}
            value={editing.name} onChange={(event) => update({ name: event.target.value })} /></label>
          <label className="flex flex-col gap-1">Transport
            <select className={`${field} w-full border`} value={editing.remote ? "http" : "stdio"}
              onChange={(event) => { update({ remote: event.target.value === "http" }); setToken(""); }}>
              <option value="http">Remote / Streamable HTTP</option><option value="stdio">Local / stdio</option>
            </select>
          </label>
          {editing.remote ? <>
            <label className="flex flex-col gap-1">Server URL<Input className={field} required type="url"
              placeholder="https://example.com/mcp" value={editing.url} onChange={(event) => update({ url: event.target.value })} /></label>
            <label className="flex flex-col gap-1">OAuth client ID (optional)<Input className={field}
              value={editing.clientId} onChange={(event) => update({ clientId: event.target.value })} /></label>
            <p className="text-muted-foreground">Use browser sign-in after saving, or save a bearer token below.
              Public-client OAuth registration is automatic when the server supports it. Credentials stay in the OS vault, not in settings.</p>
          </> : <>
            <label className="flex flex-col gap-1">Executable (absolute path)<Input className={field} required
              placeholder="C:\Program Files\nodejs\node.exe" value={editing.command} onChange={(event) => update({ command: event.target.value })} /></label>
            <label className="flex flex-col gap-1">Arguments (JSON array)<Input className={`${field} font-mono`} required
              placeholder={'["C:\\\\tools\\\\server.js"]'} value={editing.args} onChange={(event) => update({ args: event.target.value })} /></label>
            <label className="flex flex-col gap-1">Inherit environment variables (names, comma-separated)<Input className={field}
              placeholder="SERVICE_API_KEY" value={editing.env} onChange={(event) => update({ env: event.target.value })} /></label>
            <p className="text-muted-foreground">Use an executable, not a shell command. On Windows, use an .exe such as node.exe with the server script in arguments.
              Do not put secrets in arguments. Only the named environment variables and a minimal OS environment are inherited.</p>
          </>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={editing.enabled}
            onChange={(event) => update({ enabled: event.target.checked })} />Enable for agent turns</label>
          {saved && JSON.stringify(saved.transport) !== JSON.stringify(settingsForComparison(editing)) &&
            <p className="text-muted-foreground">Changing the transport clears this server's saved credentials.</p>}
          <div className="flex gap-2">
            <Button size="xs" type="submit">{busy && <LoaderCircle className="size-3 animate-spin" />}Save server</Button>
            <Button size="xs" variant="ghost" type="button" onClick={() => { setEditing(null); setToken(""); }}>Close</Button>
          </div>
        </fieldset>
        {saved?.transport.type === "http" && editing.remote && <div className="flex flex-col gap-2 border-t border-border pt-3">
          <label className="flex flex-col gap-1">Bearer token<Input className={field} type="password" autoComplete="new-password"
            disabled={locked} value={token} onChange={(event) => setToken(event.target.value)} placeholder="Not shown after saving" /></label>
          <Button size="xs" variant="outline" type="button" className="self-start" disabled={locked || !token.trim()}
            onClick={() => void run(async () => {
              if (JSON.stringify(saved.transport) !== JSON.stringify(settings(editing).transport)) {
                throw new Error("Save the server configuration before saving credentials.");
              }
              await setMcpToken(saved.id, token.trim()); setToken(""); await reload();
              toast.success("Bearer token saved in the OS vault.");
            })}>Save token</Button>
        </div>}
      </form>}
    </section>
  );
}

function settingsForComparison(value: Draft) {
  try { return settings(value).transport; }
  catch { return null; }
}
