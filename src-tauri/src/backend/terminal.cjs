const path = require("node:path");
const readline = require("node:readline");

let terminal;
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const reply = (id, result) => write({ id, result });
const emit = (method, params) => write({ method, params });
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

lines.on("line", (line) => {
  let request;
  try {
    request = JSON.parse(line);
    const { id, method, params } = request;
    switch (method) {
      case "start": {
        if (terminal) throw new Error("A terminal is already open.");
        const modulePath = process.argv[1];
        let pty;
        try {
          pty = require(modulePath);
        } catch {
          throw new Error("Install Microsoft node-pty or set ELA_NODE_PTY_PATH to its absolute module directory.");
        }
        const windows = process.platform === "win32";
        const defaultShell = windows
          ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
          : process.env.SHELL || "/bin/sh";
        let shell = params.launch?.executable || defaultShell;
        let args = params.launch?.arguments || (windows ? ["-NoLogo", "-NoProfile"] : []);
        if (params.launch && windows && /\.(cmd|bat)$/i.test(shell)) {
          const quote = (value) => "'" + value.replace(/'/g, "''") + "'";
          const invocation = "& " + [shell, ...args].map(quote).join(" ") + "; exit $LASTEXITCODE";
          shell = defaultShell;
          args = ["-NoLogo", "-NoProfile", "-Command", invocation];
        }
        terminal = pty.spawn(shell, args, {
          name: "xterm-256color",
          cols: params.cols,
          rows: params.rows,
          cwd: params.cwd,
          env: process.env,
        });
        terminal.onData((data) => emit("output", { data }));
        terminal.onExit(({ exitCode }) => {
          terminal = undefined;
          emit("exit", { code: exitCode });
          lines.close();
          process.stdin.pause();
        });
        break;
      }
      case "write":
        if (!terminal) throw new Error("The terminal has exited.");
        terminal.write(params.data);
        break;
      case "resize":
        if (!terminal) throw new Error("The terminal has exited.");
        terminal.resize(params.cols, params.rows);
        break;
      case "close":
        terminal?.kill();
        break;
      default:
        throw new Error("Unknown terminal request.");
    }
    reply(id, {});
  } catch (error) {
    if (request?.id !== undefined) {
      write({ id: request.id, error: { code: -32000, message: error.message } });
    }
  }
});

lines.on("close", () => {
  terminal?.kill();
});
