import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";

const desktopApi = typeof window !== "undefined" ? window.mcpDesktop : null;

class DesktopErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, report: "", statusTip: "", busy: false };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    const stack = [
      error?.stack || error?.message || String(error),
      info?.componentStack ? `Component Stack:${info.componentStack}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (desktopApi?.invoke) {
      desktopApi
        .invoke("getDiagnosticReport", { error: stack })
        .then((res) => {
          if (res?.report) this.setState({ report: res.report });
        })
        .catch(() => {
          this.setState({ report: stack });
        });
    } else {
      this.setState({ report: stack });
    }
  }

  async handleCopyLogs() {
    const text = this.state.report || this.state.error?.stack || this.state.error?.message || String(this.state.error);
    try {
      if (desktopApi?.invoke) {
        await desktopApi.invoke("copyText", { text });
      } else {
        await navigator.clipboard.writeText(text);
      }
      this.setState({ statusTip: "已复制错误与诊断日志到剪贴板" });
    } catch (err) {
      this.setState({ statusTip: `复制失败：${err?.message || err}` });
    }
  }

  async handleResetDefaults() {
    this.setState({ busy: true, statusTip: "正在备份原配置并重置为默认配置..." });
    try {
      if (desktopApi?.invoke) {
        await desktopApi.invoke("resetSettingsToDefaults", { reload: true });
      } else {
        window.location.reload();
      }
    } catch (err) {
      this.setState({ busy: false, statusTip: `重置失败：${err?.message || err}` });
    }
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    const isMac = desktopApi?.platform === "darwin";
    const msg = this.state.error?.message || String(this.state.error);
    const diagText = this.state.report || this.state.error?.stack || msg;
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
        <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-6">
          <div className="w-full max-w-2xl rounded-[3px] border border-border bg-card p-5">
            <div className="font-mono text-[13px] text-muted-foreground">[ UI // RECOVER ]</div>
            <div className="mt-1 text-[16px] font-semibold">界面渲染出现异常 · 恢复引导</div>
            <div className="mt-1 break-all font-mono text-[13px] text-muted-foreground select-text">
              {msg}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={this.state.busy}
                className="cursor-pointer rounded-[2px] border border-foreground/20 bg-[#dfb053] px-3.5 py-1.5 text-[13.5px] font-semibold text-[#16130d] disabled:opacity-60"
                onClick={() => this.handleResetDefaults()}
              >
                重置为默认配置并重启
              </button>
              <button
                type="button"
                disabled={this.state.busy}
                className="cursor-pointer rounded-[2px] border border-border bg-muted/40 px-3.5 py-1.5 text-[13.5px] font-medium text-foreground hover:bg-muted/70"
                onClick={() => window.location.reload()}
              >
                重新加载界面
              </button>
              <button
                type="button"
                className="cursor-pointer rounded-[2px] border border-border bg-muted/40 px-3.5 py-1.5 text-[13.5px] font-medium text-foreground hover:bg-muted/70"
                onClick={() => this.handleCopyLogs()}
              >
                复制错误日志
              </button>
              {desktopApi?.invoke && (
                <button
                  type="button"
                  className="cursor-pointer rounded-[2px] border border-border bg-transparent px-3.5 py-1.5 text-[13.5px] font-medium text-muted-foreground hover:text-foreground"
                  onClick={() => desktopApi.invoke("openDataDir")}
                >
                  打开配置目录
                </button>
              )}
            </div>
            {this.state.statusTip && (
              <div className="mt-2.5 text-[13px] text-[#b8821e] dark:text-[#dfb053]">
                {this.state.statusTip}
              </div>
            )}
            <textarea
              readOnly
              value={diagText}
              className="mt-3 h-48 w-full resize-y rounded-[2px] border border-border bg-background p-2.5 font-mono text-[12.5px] text-muted-foreground"
            />
          </div>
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
