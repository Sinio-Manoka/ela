import { useState, type Dispatch, type SetStateAction } from "react";
import { Check, Download, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { backendMessage } from "@/lib/agent-catalog";
import { getKnowledgeSettings, installKnowledgeModel, setKnowledgeSettings, type KnowledgeModelId, type KnowledgeSettings as Settings, type KnowledgeSettingsView } from "@/lib/backend/memory";

export function KnowledgeSettings({ view, onChange }: {
  view: KnowledgeSettingsView | null;
  onChange: Dispatch<SetStateAction<KnowledgeSettingsView | null>>;
}) {
  const [saving, setSaving] = useState(false);
  const [installing, setInstalling] = useState<KnowledgeModelId | null>(null);
  const retry = () => void getKnowledgeSettings().then(onChange).catch((cause) =>
    toast.error(backendMessage(cause, "Could not load knowledge settings.")),
  );

  if (!view) return <Button size="xs" variant="outline" onClick={retry}>Load knowledge settings</Button>;
  const { settings, models } = view;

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

  async function install(id: KnowledgeModelId) {
    if (installing) return;
    setInstalling(id);
    try {
      await installKnowledgeModel(id);
      const installed = await getKnowledgeSettings();
      onChange((previous) => previous ? { ...previous, models: installed.models } : installed);
      toast.success("Embedding model installed.");
    } catch (cause) {
      toast.error(backendMessage(cause, "Could not install this embedding model."));
    } finally {
      setInstalling(null);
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
      <section className="space-y-2 border-t border-border/60 pt-3">
        <h2 className="font-medium">Embedding model</h2>
        <p className="text-muted-foreground">Search runs on this device. RAM estimates include the model and loading overhead. Large graphs can use more.</p>
        {models.map((model) => (
          <div key={model.id} className="flex items-start gap-2 py-1">
            <div className="min-w-0 flex-1">
              <a className="break-words hover:underline" href={model.source} target="_blank" rel="noreferrer">{model.name}</a>
              <p className="text-[11px] text-muted-foreground">{model.tier} · {model.languages} · MIT</p>
              <p className="text-[11px] text-muted-foreground">{model.ramMib.join("–")} MiB RAM{model.bundled ? " · Bundled" : ` · ${Math.ceil(model.downloadBytes / 1048576)} MiB download`}</p>
            </div>
            {settings.model === model.id ? <span className="inline-flex items-center gap-1 text-[11px] text-primary"><Check className="size-3" /> Active</span>
              : model.installed
                ? <Button size="xs" variant="outline" aria-label={`Use ${model.name}`} disabled={saving} onClick={() => void save({ model: model.id })}>Use</Button>
                : <Button size="xs" variant="outline" aria-label={`Install ${model.name}`} disabled={installing !== null} onClick={() => void install(model.id)}>
                  {installing === model.id ? <LoaderCircle className="size-3 animate-spin" /> : <Download className="size-3" />}
                  {installing === model.id ? "Installing…" : "Install"}
                </Button>}
          </div>
        ))}
      </section>
    </div>
  );
}
