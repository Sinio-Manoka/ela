import { invoke } from "@tauri-apps/api/core";

export interface SelectedAttachment {
  id: string;
  name: string;
  size: number;
}

export function pickChatAttachments() {
  return invoke<SelectedAttachment[]>("pick_chat_attachments");
}

export function readChatAttachment(id: string) {
  return invoke<ArrayBuffer>("read_chat_attachment", { id });
}

export function releaseChatAttachments(ids: string[]) {
  return invoke<void>("release_chat_attachments", { ids });
}

export function actOnPdfAttachment(
  sessionId: string,
  turnId: string,
  index: number,
  action: "open" | "reveal",
) {
  return invoke<void>("act_on_pdf_attachment", { sessionId, turnId, index, action });
}
