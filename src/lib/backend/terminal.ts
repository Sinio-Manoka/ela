import { Channel, invoke } from "@tauri-apps/api/core";

export type TerminalEvent =
  | { type: "output"; data: string }
  | { type: "exit"; code: number | null }
  | { type: "failed"; message: string };

export function startTerminal(workspaceId: string, cols: number, rows: number, onEvent: (event: TerminalEvent) => void) {
  return invoke<string>("start_terminal", { workspaceId, cols, rows, events: new Channel(onEvent) });
}

export function writeTerminal(id: string, data: string) {
  return invoke<void>("write_terminal", { id, data });
}

export function resizeTerminal(id: string, cols: number, rows: number) {
  return invoke<void>("resize_terminal", { id, cols, rows });
}

export function closeTerminal(id: string) {
  return invoke<void>("close_terminal", { id });
}
