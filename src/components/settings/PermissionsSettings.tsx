import { useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Check, ChevronDown, Plus, X } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  addPermissionRule,
  getPermissions,
  removePermissionRule,
  setPermissionMode,
  type PermissionMode,
  type PermissionView,
  type RuleAction,
  type ToolCategory,
} from "@/lib/backend/permissions";
import { cn } from "@/lib/utils";

const GLOBAL_SCOPE = { scope: "global" } as const;

const MODE_OPTIONS: { id: PermissionMode; label: string }[] = [
  { id: "ask", label: "Ask for review" },
  { id: "auto", label: "Let AI decide" },
  { id: "allowAll", label: "Allow all" },
];

const TOOL_LABELS: Record<ToolCategory, string> = {
  any: "Any",
  command: "Command",
  fileWrite: "File edit",
  fileRead: "File read",
  mcp: "MCP",
  web: "Web",
};

export function PermissionsSettings() {
  const [view, setView] = useState<PermissionView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newAction, setNewAction] = useState<RuleAction>("allow");
  const [newTool, setNewTool] = useState<ToolCategory>("command");
  const [newPattern, setNewPattern] = useState("");

  const refresh = useCallback(async () => {
    if (!isTauri()) return;
    setError(null);
    try {
      setView(await getPermissions(GLOBAL_SCOPE));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not load permissions.",
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
    const sync = () => void refresh();
    window.addEventListener("ela:permissions-changed", sync);
    return () => window.removeEventListener("ela:permissions-changed", sync);
  }, [refresh]);

  const handleModeChange = async (mode: PermissionMode) => {
    if (!isTauri()) return;
    setError(null);
    try {
      const next = await setPermissionMode(GLOBAL_SCOPE, mode);
      setView(next);
      window.dispatchEvent(new Event("ela:permissions-changed"));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save mode.",
      );
    }
  };

  const handleAddRule = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isTauri()) return;
    setError(null);
    try {
      const next = await addPermissionRule(
        GLOBAL_SCOPE,
        newAction,
        newTool,
        newPattern.trim() || null,
        null,
      );
      setView(next);
      setNewPattern("");
      window.dispatchEvent(new Event("ela:permissions-changed"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add rule.");
    }
  };

  const handleRemoveRule = async (ruleId: string) => {
    if (!isTauri()) return;
    setError(null);
    try {
      const next = await removePermissionRule(GLOBAL_SCOPE, ruleId);
      setView(next);
      window.dispatchEvent(new Event("ela:permissions-changed"));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not remove rule.",
      );
    }
  };

  const activeMode: PermissionMode = view?.effectiveMode ?? "ask";
  const allowRules = view?.policy.allow ?? [];
  const denyRules = view?.policy.deny ?? [];

  return (
    <div className="flex flex-col gap-4 pb-6">
      {/* Global mode */}
      <section className="flex flex-col gap-1">
        <span className="mb-1 text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          Global mode
        </span>
        {MODE_OPTIONS.map((option) => {
          const selected = activeMode === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => void handleModeChange(option.id)}
              className={cn(
                "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors",
                selected
                  ? "bg-accent/70 font-medium text-foreground"
                  : "text-foreground/75 hover:bg-accent/40 hover:text-foreground",
              )}
            >
              <span>{option.label}</span>
              {selected && (
                <span className="size-1.5 shrink-0 rounded-full bg-primary" />
              )}
            </button>
          );
        })}
      </section>

      <Separator className="bg-border/60" />

      {/* Rules */}
      <section className="flex flex-col gap-2">
        <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          Rules
        </span>

        <form
          onSubmit={(e) => void handleAddRule(e)}
          className="flex flex-col gap-1.5"
        >
          <div className="grid grid-cols-2 gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Rule action"
                  className="flex h-7 w-full items-center justify-between gap-1 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-accent/50 data-[state=open]:bg-accent/60"
                >
                  <span className="truncate">
                    {newAction === "allow" ? "Allow" : "Deny"}
                  </span>
                  <ChevronDown className="size-3 shrink-0 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-32 p-1">
                {(["allow", "deny"] as const).map((action) => (
                  <DropdownMenuItem
                    key={action}
                    onSelect={() => setNewAction(action)}
                    className="flex items-center justify-between rounded-md px-2 py-1.5 text-xs"
                  >
                    <span>{action === "allow" ? "Allow" : "Deny"}</span>
                    {newAction === action && (
                      <Check className="size-3 text-primary" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Tool category"
                  className="flex h-7 w-full items-center justify-between gap-1 rounded-md border border-border/70 bg-background/60 px-2 text-xs text-foreground transition-colors hover:bg-accent/50 data-[state=open]:bg-accent/60"
                >
                  <span className="truncate">{TOOL_LABELS[newTool]}</span>
                  <ChevronDown className="size-3 shrink-0 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36 p-1">
                {(Object.keys(TOOL_LABELS) as ToolCategory[]).map((key) => (
                  <DropdownMenuItem
                    key={key}
                    onSelect={() => setNewTool(key)}
                    className="flex items-center justify-between rounded-md px-2 py-1.5 text-xs"
                  >
                    <span>{TOOL_LABELS[key]}</span>
                    {newTool === key && (
                      <Check className="size-3 text-primary" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="flex items-center gap-1">
            <input
              type="text"
              value={newPattern}
              onChange={(e) => setNewPattern(e.target.value)}
              placeholder="git status* or *"
              className="h-7 min-w-0 flex-1 rounded-md border border-border/70 bg-background/60 px-2 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/55 focus:border-primary/60"
            />
            <button
              type="submit"
              aria-label="Add rule"
              className="grid size-7 shrink-0 place-items-center rounded-md border border-border/70 bg-accent/60 text-foreground transition-colors hover:bg-accent"
            >
              <Plus className="size-3.5" />
            </button>
          </div>
        </form>

        {(allowRules.length > 0 || denyRules.length > 0) && (
          <div className="mt-1 flex flex-col gap-1">
            {allowRules.map((rule) => (
              <div
                key={rule.id}
                className="flex h-7 items-center gap-1.5 rounded-md bg-background/40 px-2"
              >
                <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {TOOL_LABELS[rule.tool]}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                  {rule.pattern ?? "*"}
                </span>
                <button
                  type="button"
                  aria-label="Remove allow rule"
                  onClick={() => void handleRemoveRule(rule.id)}
                  className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
            {denyRules.map((rule) => (
              <div
                key={rule.id}
                className="flex h-7 items-center gap-1.5 rounded-md bg-background/40 px-2"
              >
                <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {TOOL_LABELS[rule.tool]}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                  {rule.pattern ?? "*"}
                </span>
                <button
                  type="button"
                  aria-label="Remove deny rule"
                  onClick={() => void handleRemoveRule(rule.id)}
                  className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
