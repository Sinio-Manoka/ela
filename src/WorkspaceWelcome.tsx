import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import "./WorkspaceWelcome.css";

function WorkspaceWelcome() {
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isChoosingWorkspace, setIsChoosingWorkspace] = useState(false);

  async function chooseWorkspace() {
    setError(null);
    setIsChoosingWorkspace(true);

    try {
      const selectedPath = await open({
        directory: true,
        multiple: false,
        title: "Open a workspace",
      });

      if (typeof selectedPath === "string") {
        setWorkspacePath(selectedPath);
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The workspace picker could not be opened.",
      );
    } finally {
      setIsChoosingWorkspace(false);
    }
  }

  return (
    <main className="ide-shell">
      <aside className="rail" aria-label="Primary navigation">
        <div className="brand-mark" aria-label="Ela">
          e
        </div>
        <div className="rail-indicator" aria-hidden="true" />
      </aside>

      <section className="welcome-panel" aria-labelledby="welcome-title">
        <header className="topline">
          <span className="product-name">ELA / WORKSPACE</span>
          <span className="local-status">
            <span className="status-dot" />
            LOCAL SESSION
          </span>
        </header>

        <div className="welcome-content">
          <p className="eyebrow">YOUR WORK, IN CONTEXT</p>
          <h1 id="welcome-title">
            Start with
            <br />
            the <span>whole picture.</span>
          </h1>
          <p className="intro">
            Open a project to give Ela its code, structure, and working context.
            Your files stay on this machine.
          </p>

          <button
            className="open-workspace"
            type="button"
            onClick={chooseWorkspace}
            disabled={isChoosingWorkspace}
          >
            <span className="button-icon" aria-hidden="true">
              +
            </span>
            {isChoosingWorkspace ? "Choosing folder…" : "Open a folder"}
            <span className="button-shortcut">↵</span>
          </button>

          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}

          {workspacePath ? (
            <div className="workspace-card" aria-live="polite">
              <span className="workspace-label">CURRENT WORKSPACE</span>
              <span className="workspace-path" title={workspacePath}>
                {workspacePath}
              </span>
            </div>
          ) : (
            <p className="privacy-note">
              <span aria-hidden="true">⌁</span>
              Nothing is indexed or sent anywhere until you choose what to do.
            </p>
          )}
        </div>

        <footer className="footer-line">
          <span>DESIGNED TO THINK WITH YOUR CODE</span>
          <span>BUILD 0.1</span>
        </footer>
      </section>

      <aside className="context-panel" aria-label="Workspace context">
        <div className="context-heading">
          <span className="context-overline">THE WORKSPACE</span>
          <span className="context-dash" />
        </div>

        <div className="context-graphic" aria-hidden="true">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="orbit orbit-three" />
          <span className="node node-center" />
          <span className="node node-top" />
          <span className="node node-right" />
          <span className="node node-bottom" />
          <span className="node node-left" />
          <span className="graphic-core">↗</span>
        </div>

        <p className="context-caption">
          Code is more than files.
          <br />
          Ela starts by seeing how
          <br />
          the pieces connect.
        </p>

        <div className="context-bottom">
          <span>PRIVATE BY DEFAULT</span>
          <span className="context-symbol">E.</span>
        </div>
      </aside>
    </main>
  );
}

export default WorkspaceWelcome;
