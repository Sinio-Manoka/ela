const executablePattern = /^(?:"([^"]+)"|'([^']+)'|(\S+))\s*/;
const shellPattern = /^(pwsh|powershell|cmd|bash|sh)(\.exe)?$/i;
const shellScript = /(?:^|\s)(?:-command|-c|\/c)\s+(["']?)([\s\S]*)/i;

function commandParts(command: string) {
  const text = command.trim();
  const match = executablePattern.exec(text);
  if (!match) return null;
  const path = match[1] ?? match[2] ?? match[3];
  return {
    name: path.split(/[\\/]/).pop() || path,
    args: text.slice(match[0].length),
  };
}

function operation(outer: ReturnType<typeof commandParts>) {
  if (!outer || !shellPattern.test(outer.name)) return outer;
  if (/(?:^|\s)-(?:file|encodedcommand)\s/i.test(outer.args)) return outer;
  const wrapper = shellScript.exec(outer.args);
  if (!wrapper) return outer;
  const [, quote, script] = wrapper;
  return (
    commandParts(
      quote && script.endsWith(quote) ? script.slice(0, -1) : script,
    ) ?? outer
  );
}

export function approvalCommandName(command: string) {
  return operation(commandParts(command))?.name;
}

export function describeApprovalCommand(command: string) {
  const outer = commandParts(command);
  if (!outer) return { title: "Run command", preview: "Command details" };
  // A wrapper or a chain can contain other actions. Label only simple invocations.
  if (/[|;&><\r\n$`(){}]/.test(command)) {
    return { title: "Run command", preview: `${outer.name} …` };
  }
  const { name, args } = operation(outer) ?? outer;
  const short = args ? `${name} …` : name;
  switch (name.toLowerCase().replace(/\.exe$/, "")) {
    case "get-content":
    case "cat": {
      const pathOption = /(?:^|\s)-(?:literalpath|path)\s+/i.exec(args);
      const pathArgs = pathOption
        ? args.slice(pathOption.index + pathOption[0].length)
        : args;
      const target = pathArgs.startsWith("-") ? null : commandParts(pathArgs);
      return {
        title: "Read files",
        preview: target ? `${name} ${target.name}` : short,
      };
    }
    case "get-childitem":
    case "ls":
      return { title: "List files", preview: short };
    case "rg":
      return { title: "Search files", preview: short };
    case "git": {
      const subcommand = /^(status|diff|log)\b/.exec(args)?.[1];
      if (subcommand && !/\s--(?:output|ext-diff)\b/.test(args)) {
        const title =
          subcommand === "status"
            ? "Check Git status"
            : subcommand === "diff"
              ? "View Git changes"
              : "View Git history";
        return { title, preview: `${name} ${subcommand}` };
      }
      break;
    }
  }
  return { title: "Run command", preview: short };
}
