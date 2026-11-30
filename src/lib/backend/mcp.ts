import { invoke } from "@tauri-apps/api/core";

export type McpTransport =
  | { type: "stdio"; command: string; args: string[]; envVars: string[] }
  | { type: "http"; url: string; clientId: string | null };

export interface McpSettings {
  name: string;
  enabled: boolean;
  transport: McpTransport;
}

export interface McpServer extends McpSettings {
  id: string;
  revision: string;
}

export interface McpServerView extends McpServer {
  authenticated: boolean;
}

export const listMcpServers = () => invoke<McpServerView[]>("list_mcp_servers");
export const saveMcpServer = (id: string | null, settings: McpSettings) =>
  invoke<McpServer>("save_mcp_server", { id, settings });
export const removeMcpServer = (id: string) => invoke<void>("remove_mcp_server", { id });
export const checkMcpServer = (id: string) => invoke<number>("check_mcp_server", { id });
export const setMcpToken = (id: string, token: string) => invoke<void>("set_mcp_token", { id, token });
export const signInMcpServer = (id: string) => invoke<void>("sign_in_mcp_server", { id });
export const cancelMcpSignIn = (id: string) => invoke<void>("cancel_mcp_sign_in", { id });
export const signOutMcpServer = (id: string) => invoke<void>("sign_out_mcp_server", { id });
