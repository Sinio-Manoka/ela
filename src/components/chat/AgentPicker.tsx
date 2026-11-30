import { Bot, Check, ChevronDown, Plug } from "lucide-react";
import antigravityLogo from "@lobehub/icons-static-svg/icons/antigravity-color.svg?url";
import anthropicLogo from "@lobehub/icons-static-svg/icons/anthropic.svg?url";
import claudeCodeLogo from "@lobehub/icons-static-svg/icons/claudecode-color.svg?url";
import codexLogo from "@lobehub/icons-static-svg/icons/codex-color.svg?url";
import copilotLogo from "@lobehub/icons-static-svg/icons/githubcopilot.svg?url";
import deepSeekLogo from "@lobehub/icons-static-svg/icons/deepseek-color.svg?url";
import geminiLogo from "@lobehub/icons-static-svg/icons/gemini-color.svg?url";
import googleLogo from "@lobehub/icons-static-svg/icons/google-color.svg?url";
import ollamaLogo from "@lobehub/icons-static-svg/icons/ollama.svg?url";
import openAiLogo from "@lobehub/icons-static-svg/icons/openai.svg?url";
import openCodeLogo from "@lobehub/icons-static-svg/icons/opencode.svg?url";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentSource } from "@/lib/agent-catalog";

const runtimeLogos = {
  codex: { url: codexLogo },
  claude: { url: claudeCodeLogo },
  gemini: { url: geminiLogo },
  antigravity: { url: antigravityLogo },
  copilot: { url: copilotLogo, monochrome: true },
  openCode: { url: openCodeLogo, monochrome: true },
};

type BrandLogo = { url: string; monochrome?: boolean };

const providerLogos = new Map<string, BrandLogo>([
  ["openai", { url: openAiLogo, monochrome: true }],
  ["anthropic", { url: anthropicLogo, monochrome: true }],
  ["google", { url: googleLogo }],
  ["ollama", { url: ollamaLogo, monochrome: true }],
]);

export function AgentIcon({ source }: { source?: AgentSource }) {
  const profile = source?.profile;
  const catalogId = profile?.kind === "openCodeCatalog" ? profile.model.split("/")[0] : undefined;
  const logo: BrandLogo | undefined = profile
    ? /\bdeepseek\b/i.test(`${profile.name} ${profile.model}`) ? { url: deepSeekLogo }
      : providerLogos.get(catalogId ?? profile.kind.toLowerCase())
    : source && runtimeLogos[source.runtime];
  const size = "size-3.5 shrink-0";
  if (!logo) {
    const Fallback = profile ? Plug : Bot;
    return <Fallback aria-hidden="true" className={size} />;
  }
  if (logo.monochrome) {
    return (
      <span
        aria-hidden="true"
        className={`${size} bg-current`}
        style={{ mask: `url("${logo.url}") center / contain no-repeat` }}
      />
    );
  }
  return <img src={logo.url} alt="" className={`${size} object-contain`} />;
}

export function AgentPicker({
  sources, selected, onSelect, label, locked = false,
}: {
  sources: AgentSource[];
  selected?: AgentSource;
  onSelect: (source: AgentSource) => void;
  label: string;
  locked?: boolean;
}) {
  const availableSources = sources.filter((source) => source.available);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={locked || availableSources.length === 0}
          className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-xs text-foreground/85 hover:bg-accent disabled:opacity-70"
        >
          <AgentIcon source={selected} />
          <span className="truncate">{selected?.name ?? "Select a provider"}</span>
          {!locked && <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {availableSources.map((source) => (
          <DropdownMenuItem
            key={source.key}
            onSelect={() => onSelect(source)}
            className="gap-2"
          >
            <AgentIcon source={source} />
            <span className="min-w-0 flex-1 truncate">{source.name}</span>
            {source.key === selected?.key && <Check className="size-3.5 text-primary" aria-hidden="true" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
