import { useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { toast } from "sonner";
import {
  Check,
  Copy,
  Download,
  Trash2,
  Upload,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { ThemeSwatches } from "@/components/theme/ThemeSwatches";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIconPack } from "@/lib/icon-packs";
import {
  BUILTIN_THEMES,
  exportThemeJson,
  useTheme,
} from "@/lib/themes";

export function ThemeMenu({ onOpenSettings }: { onOpenSettings: (section: "themes" | "icons") => void }) {
  const { theme, recentThemes, selectTheme, previewTheme, importTheme, removeCustomTheme } =
    useTheme();
  const { pack, activePack, recentPacks, selectPack, previewPack } = useIconPack();
  const [importOpen, setImportOpen] = useState(false);
  const [draftJson, setDraftJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const builtinIds = new Set(BUILTIN_THEMES.map((t) => t.id));
  const ThemeIcon = pack.icons.themes;

  function openEditorWithCurrent() {
    const editable = {
      ...theme,
      id: builtinIds.has(theme.id) ? `${theme.id}-custom` : theme.id,
      name: builtinIds.has(theme.id) ? `${theme.name} Custom` : theme.name,
    };
    setDraftJson(exportThemeJson(editable));
    setError(null);
    setImportOpen(true);
  }

  async function handleCopyJson() {
    try {
      await navigator.clipboard.writeText(exportThemeJson(theme));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      toast.success("Theme JSON copied.");
    } catch (cause) {
      toast.error("Could not copy theme JSON.", {
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  }

  async function handleDownloadJson() {
    try {
      const json = exportThemeJson(theme);
      if (isTauri()) {
        const saved = await invoke<boolean>("export_theme_json", { json });
        if (saved) toast.success("Theme exported.");
      } else {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "ela-theme.json";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (cause) {
      const message = cause && typeof cause === "object" && "message" in cause
        && typeof cause.message === "string" ? cause.message : undefined;
      toast.error("Could not export theme.", { description: message });
    }
  }

  function handleApplyImport() {
    setError(null);
    try {
      importTheme(draftJson);
      setImportOpen(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not import theme JSON.",
      );
    }
  }

  function handleFileSelected(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      setDraftJson(text);
      setError(null);
    }).catch(() => setError("Could not read the selected theme file."));
    event.target.value = "";
  }

  return (
    <>
      <DropdownMenu onOpenChange={(open) => {
        if (!open) {
          previewTheme(null);
          previewPack(null);
        }
      }}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Themes"
                className="grid size-8 place-items-center rounded-md text-foreground/75 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ThemeIcon className="size-[18px] stroke-[1.75]" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">Themes ({theme.name})</TooltipContent>
        </Tooltip>

        <DropdownMenuContent side="right" align="end" className="w-60">
          <DropdownMenuItem onSelect={() => onOpenSettings("themes")} className="text-xs font-medium">
            Themes
          </DropdownMenuItem>

          {recentThemes.map((item) => {
            const isActive = item.id === theme.id;
            const isCustom = !builtinIds.has(item.id);
            return (
              <DropdownMenuItem
                key={item.id}
                onSelect={() => selectTheme(item.id)}
                onPointerEnter={() => previewTheme(item.id)}
                onPointerLeave={() => previewTheme(null)}
                onFocus={() => previewTheme(item.id)}
                onBlur={() => previewTheme(null)}
                className="flex items-center justify-between gap-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <ThemeSwatches theme={item} />
                  <span className="truncate text-xs">{item.name}</span>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {isActive && <Check className="size-3.5 text-primary" />}
                  {isCustom && (
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        removeCustomTheme(item.id);
                      }}
                      className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  )}
                </div>
              </DropdownMenuItem>
            );
          })}

          <DropdownMenuSeparator />

          <DropdownMenuItem onSelect={() => onOpenSettings("icons")} className="text-xs font-medium">
            Icon Set
          </DropdownMenuItem>

          {recentPacks.map((item) => {
            const PreviewIcon = item.icons.workspaces;
            const isSelected = item.id === activePack.id;
            return (
              <DropdownMenuItem
                key={item.id}
                onSelect={() => selectPack(item.id)}
                onPointerEnter={() => previewPack(item.id)}
                onPointerLeave={() => previewPack(null)}
                onFocus={() => previewPack(item.id)}
                onBlur={() => previewPack(null)}
                className="flex items-center justify-between gap-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <PreviewIcon className="size-3.5 shrink-0 text-foreground/80" />
                  <span className="truncate text-xs">{item.name}</span>
                </div>
                {isSelected && <Check className="size-3.5 text-primary" />}
              </DropdownMenuItem>
            );
          })}

          <DropdownMenuSeparator />

          <DropdownMenuItem onSelect={openEditorWithCurrent} className="gap-2 text-xs">
            <Upload className="size-3.5" />
            <span>Import or customize JSON…</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleCopyJson()} className="gap-2 text-xs">
            <Copy className="size-3.5" />
            <span>{copied ? "Copied JSON!" : "Copy theme JSON"}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void handleDownloadJson()} className="gap-2 text-xs">
            <Download className="size-3.5" />
            <span>Export .json file</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Import or Customize Theme (JSON)</DialogTitle>
            <DialogDescription>
              Edit any color token or paste a shared Ela theme JSON file.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-muted-foreground">
                schemaVersion: 1
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileSelected}
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => fileInputRef.current?.click()}
                className="gap-1.5"
              >
                <Upload className="size-3" />
                <span>Load .json file</span>
              </Button>
            </div>

            <Textarea
              value={draftJson}
              onChange={(event) => setDraftJson(event.target.value)}
              spellCheck={false}
              className="h-72 font-mono text-xs leading-relaxed"
              placeholder='{ "schemaVersion": 1, "id": "my-theme", ... }'
            />

            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setImportOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={handleApplyImport}>
              Save &amp; Apply Theme
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
