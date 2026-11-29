import { useRef, useState } from "react";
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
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

export function ThemeMenu() {
  const { theme, themes, selectTheme, importTheme, removeCustomTheme } =
    useTheme();
  const { pack, packs, selectPack } = useIconPack();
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
    } catch {
      openEditorWithCurrent();
    }
  }

  function handleDownloadJson() {
    const blob = new Blob([exportThemeJson(theme)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${theme.id}.ela-theme.json`;
    link.click();
    URL.revokeObjectURL(url);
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
    });
    event.target.value = "";
  }

  return (
    <>
      <DropdownMenu>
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
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            Themes
          </DropdownMenuLabel>

          {themes.map((item) => {
            const isActive = item.id === theme.id;
            const isCustom = !builtinIds.has(item.id);
            return (
              <DropdownMenuItem
                key={item.id}
                onSelect={() => selectTheme(item.id)}
                className="flex items-center justify-between gap-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="flex shrink-0 items-center -space-x-1"
                    aria-hidden="true"
                  >
                    <span
                      className="size-2.5 rounded-full ring-1 ring-border"
                      style={{ background: item.colors.sidebar }}
                    />
                    <span
                      className="size-2.5 rounded-full ring-1 ring-border"
                      style={{ background: item.colors.background }}
                    />
                    <span
                      className="size-2.5 rounded-full ring-1 ring-border"
                      style={{ background: item.colors.primary }}
                    />
                  </span>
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

          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            Icon Set
          </DropdownMenuLabel>

          {packs.map((item) => {
            const PreviewIcon = item.icons.workspaces;
            const isSelected = item.id === pack.id;
            return (
              <DropdownMenuItem
                key={item.id}
                onSelect={() => selectPack(item.id)}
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
          <DropdownMenuItem onSelect={handleDownloadJson} className="gap-2 text-xs">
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
