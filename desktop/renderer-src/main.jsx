import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";

const desktopApi = typeof window !== "undefined" ? window.mcpDesktop : null;

class DesktopErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    const isMac = desktopApi?.platform === "darwin";
    const msg = this.state.error?.message || String(this.state.error);
    return (
      <div className="flex h-full flex-col bg-background text-foreground">
        <header className={`win-dragbar ${isMac ? "is-mac" : ""}`}>
          <div className="flex h-full items-center gap-2">
            <span className="text-[14px] font-semibold">本地智控</span>
            <span className="font-mono text-[13px] text-muted-foreground">// LocalMCP</span>
          </div>
          {!isMac && (
            <div className="win-controls">
              <button
                type="button"
                className="win-btn"
                aria-label="最小化"
                onClick={() => desktopApi?.invoke?.("winMinimize")}
              >
                -
              </button>
              <button
                type="button"
                className="win-btn is-close"
                aria-label="关闭"
                onClick={() => desktopApi?.invoke?.("winClose")}
              >
                ×
              </button>
            </div>
          )}
        </header>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <div className="font-mono text-[13px] text-muted-foreground">[ UI // RECOVER ]</div>
          <div className="text-[15px] font-semibold">界面渲染出现异常</div>
          <div className="max-w-md break-all font-mono text-[12.5px] text-muted-foreground select-text">
            {msg}
          </div>
          <button
            type="button"
            className="mt-1 cursor-pointer rounded-[2px] border border-foreground/20 bg-[#dfb053] px-4 py-1.5 text-[13.5px] font-semibold text-[#16130d]"
            onClick={() => window.location.reload()}
          >
            重新加载界面
          </button>
        </div>
      </div>
    );
  }
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <DesktopErrorBoundary>
      <App />
    </DesktopErrorBoundary>
  </React.StrictMode>
);
