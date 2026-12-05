import { useEffect, useState } from "react";
import AIContextMeter from "@/components/kokonutui/ai-context-meter";
import type { AgentRuntime, ContextUsage } from "@/lib/backend/agents";
import { loadProviderCatalog } from "@/lib/provider-catalog";

export function ChatContextMeter({ usage, usagePending, runtime, model, provider, catalogModel, onCompact, compactDisabled, compacting }: {
  usage?: ContextUsage;
  usagePending: boolean;
  runtime?: AgentRuntime;
  model?: string | null;
  provider?: string | null;
  catalogModel?: string | null;
  onCompact: () => void;
  compactDisabled: boolean;
  compacting: boolean;
}) {
  const [catalog, setCatalog] = useState<{ model: string; limit?: number }>();
  const measured = usage?.runtime === runtime && usage?.model === (model ?? null) && usage?.provider === (provider ?? null) ? usage : undefined;
  useEffect(() => {
    if (!catalogModel || measured?.limit) return;
    let active = true;
    void loadProviderCatalog().then((items) => {
      if (active) setCatalog({ model: catalogModel, limit: items.flatMap((item) => item.models).find((item) => item.id === catalogModel)?.contextLimit });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [catalogModel, measured?.limit]);

  const limit = measured?.limit ?? (catalog?.model === catalogModel ? catalog?.limit : undefined);
  return <AIContextMeter compact showCompaction={false} limit={limit ?? null} usagePending={usagePending}
    onCompact={onCompact} compactDisabled={compactDisabled} compacting={compacting}
    segments={[{ id: "agent", label: "Used context", tokens: measured?.used ?? 0, color: "bg-primary" }]} />;
}
