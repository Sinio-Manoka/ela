import { useState, type Dispatch, type SetStateAction } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { backendMessage } from "@/lib/agent-catalog";
import { getKnowledgeSettings, setKnowledgeSettings, type KnowledgeSettings as Settings, type KnowledgeSettingsView } from "@/lib/backend/memory";

export function KnowledgeSettings({ view, onChange }: {
  view: KnowledgeSettingsView | null;
  onChange: Dispatch<SetStateAction<KnowledgeSettingsView | null>>;
}) {
  const [saving, setSaving] = useState(false);
  const retry = () => void getKnowledgeSettings().then(onChange).catch((cause) =>
    toast.error(backendMessage(cause, "Could not load knowledge settings.")),
  );

  if (!view) return <Button size="xs" variant="outline" onClick={retry}>Load knowledge settings</Button>;
  const { settings } = view;

  async function save(changes: Partial<Settings>) {
    if (!view || saving) return;
    setSaving(true);
    try {
      const updated = await setKnowledgeSettings({ ...settings, ...changes });
      onChange((previous) => ({ ...(previous ?? view), settings: updated }));
    } catch (cause) {
      toast.error(backendMessage(cause, "Could not save knowledge settings."));
    } finally {
      setSaving(false);
    }
  }

  const toggle = (label: string, field: "enabled" | "global" | "project") => (
    <button type="button" role="switch" aria-checked={settings[field]}
      disabled={saving || (field !== "enabled" && !settings.enabled)}
      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent/50 disabled:opacity-50"
      onClick={() => void save({ [field]: !settings[field] })}>
      <span>{label}</span>
      <span aria-hidden="true" className={`relative h-4 w-7 shrink-0 rounded-full border border-border ${settings[field] ? "bg-primary" : "bg-muted"}`}>
        <span className={`absolute top-0.5 size-2.5 rounded-full bg-white ${settings[field] ? "right-0.5" : "left-0.5"}`} />
      </span>
    </button>
  );

  return (
    <div className="space-y-4 pb-4 text-xs">
      <section className="space-y-1">
        <h2 className="font-medium">Knowledge access</h2>
        {toggle("Enable knowledge", "enabled")}
        {toggle("Global knowledge", "global")}
        {toggle("Project knowledge", "project")}
      </section>
    </div>
  );
}
