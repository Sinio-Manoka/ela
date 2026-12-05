import { readLayoutPreference, saveLayoutPreference } from "@/hooks/use-layout-preference";
import type { QueuedMessage } from "@/components/kokonutui/ai-message-queue";

type FollowUp = QueuedMessage & {
  effort: string | null;
  includeGlobalMemory: boolean;
  includeWorkspaceMemory: boolean;
};

export type ChatQueue = { items: FollowUp[]; paused: boolean };
export const chatQueueKey = (id: string) => `chat.${id}.queue`;

export function decodeChatQueue(stored: string | null): ChatQueue {
  try {
    const items: unknown = JSON.parse(stored ?? "null");
    if (Array.isArray(items)) {
      return {
        items: items.filter((item): item is FollowUp => item && typeof item.id === "string" &&
          typeof item.text === "string" && (item.effort === null || typeof item.effort === "string") &&
          typeof item.includeGlobalMemory === "boolean" && typeof item.includeWorkspaceMemory === "boolean"),
        paused: true,
      };
    }
  } catch {
    // Ignore damaged drafts.
  }
  return { items: [], paused: false };
}

export function loadChatQueue(id: string) {
  return decodeChatQueue(readLayoutPreference(chatQueueKey(id)));
}

export function saveChatQueue(id: string, queue: ChatQueue) {
  saveLayoutPreference(chatQueueKey(id), queue.items.length ? JSON.stringify(queue.items) : null);
}
