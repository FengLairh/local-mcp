import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring } from "framer-motion";
import {
  ArrowUpRight,
  Bot,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Folder,
  Minus,
  Moon,
  Power,
  QrCode,
  Shield,
  SlidersHorizontal,
  Square,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import { Checkbox } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import qqGroupQr from "./assets/qq-group-qr.webp";
import { UI_COPY } from "../../src/ui/copy.js";
import { renderQrSvg } from "../../src/ui/qr.js";

const VERNIER_TICKS = Array.from({ length: 60 }, (_, i) => i);
const AUTHOR_WECHAT = "Quiet_Phoenix";
const AUTHOR_QQ_GROUP = "801123215";
const getAuthorEmail = () => ["tongfeng5861", String.fromCharCode(64), "foxmail.com"].join("");

const api = typeof window !== "undefined" ? window.mcpDesktop : null;
const SNAP = { type: "spring", stiffness: 520, damping: 38, mass: 0.65 };

function deriveCfPrefix(settings) {
  const host = String(settings?.cfAuthHostname || "").trim().toLowerCase();
  const zone = String(settings?.cfAuthZoneName || "").trim().toLowerCase();
  if (host && zone) {
    if (host === zone) return "";
    if (host.endsWith(`.${zone}`)) {
      return host.slice(0, -(zone.length + 1));
    }
  }
  return settings?.cfAuthPrefix ?? "mcp";
}

function formatDuration(isoStart) {
  if (!isoStart) return "00:00";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoStart).getTime()) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
  const secs = String(diffSec % 60).padStart(2, "0");
  return hrs > 0 ? `${String(hrs).padStart(2, "0")}:${mins}:${secs}` : `${mins}:${secs}`;
}

function formatShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(11, 19);
  return d.toTimeString().slice(0, 8);
}

function formatAuditEntry(rec, idx = 0) {
  if (!rec || typeof rec !== "object") return rec;
  if (rec.raw && String(rec.raw).trim().startsWith("{")) {
    try {
      const obj = JSON.parse(rec.raw);
      if (obj && obj.tool) {
        const isError =
          obj.ok === false ||
          obj.status === "error" ||
          (typeof obj.exitCode === "number" && obj.exitCode !== 0);
        const parts = [];
        if (isError) parts.push("调用失败");
        if (typeof obj.durationMs === "number") parts.push(`${obj.durationMs}ms`);
        if (obj.authKind) {
          parts.push(
            obj.authKind === "secret-key"
              ? "密钥鉴权"
              : obj.authKind === "ui-session"
              ? "远程工作台"
              : obj.authKind === "oauth"
              ? "OAuth"
              : String(obj.authKind)
          );
        }
        return {
          ...rec,
          id: rec.id || `${obj.time || idx}-${idx}`,
          time: obj.time || rec.time || "",
          level: isError ? "error" : "info",
          tool: obj.tool,
          message: parts.length > 0 ? `[${obj.tool}]  ${parts.join(" · ")}` : `[${obj.tool}]`,
        };
      }
    } catch {}
  }
  return rec;
}

function getPermDefs(platform) {
  const list = [
    { key: "ALLOW_WRITES", code: "FS.WRITE", title: "文件写入" },
    { key: "ALLOW_SHELL", code: "SH.EXEC", title: "命令执行" },
    { key: "ALLOW_SCREENSHOT", code: "UI.SNAP", title: "屏幕截图" },
    { key: "ALLOW_OPEN", code: "OS.OPEN", title: "打开应用与链接" },
    { key: "ALLOW_GUI", code: "UI.CTRL", title: "后台桌面与键鼠控制" },
  ];
  if (platform === "darwin") {
    list.push({ key: "ALLOW_APPLESCRIPT", code: "OS.ASCR", title: "AppleScript 自动化" });
  }
  list.push({ key: "ALLOW_AGENTS", code: "AG.HUB", title: "智能体调度与通知" });
  return list;
}

const TUNNEL_PROVIDERS = [
  {
    id: "auto",
    name: "智能路由",
    short: "自动择优",
    meta: "断线自动切备",
  },
  {
    id: "tunnl_gg",
    name: "Tunnl.gg",
    short: "免注册 · 24h",
    meta: "SSH · 5GB/天",
  },
  {
    id: "localhost_run",
    name: "localhost.run",
    short: "免注册 · 备用",
    meta: "SSH 即开即用",
  },
  {
    id: "cloudflare_quick",
    name: "CF 临时隧道",
    short: "免登录 · 直连快",
    meta: "随机访问地址",
  },
  {
    id: "cloudflare_auth",
    name: "CF 账号授权",
    short: "固定域名 · 不变",
    meta: "需已托管域名",
  },
  {
    id: "frp_custom",
    name: "自定义 FRP",
    short: "自建节点 · 稳定",
    meta: "固定公网入口",
  },
];

const GUIDE_QUICK_CHIPS = [
  { label: "+ 中文回复", text: "- 默认使用简洁中文回复，先给结论再给步骤。" },
  { label: "+ 修改前先确认", text: "- 修改或覆盖本地文件前，先说明改动范围。" },
  { label: "+ 删除仅移回收站", text: "- 删除文件时优先移动到回收站，避免直接永久删除。" },
  { label: "+ 优先复用本地技能", text: "- 执行复杂任务前，优先检索并复用本机已安装的技能。" },
  { label: "+ 禁止回显密钥", text: "- 读取配置文件或日志时，禁止回显任何密钥、密码或令牌。" },
];

const agentNames = {
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  gemini: "Gemini CLI",
  workbuddy: "WorkBuddy",
  dsh: "DSH",
};

function LibraryPage({ view }) {
  const [library, setLibrary] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [targets, setTargets] = useState([]);

  useEffect(() => {
    if (!api) return undefined;
    let active = true;
    api
      .invoke("discoverLocalTools")
      .then((data) => {
        if (active) setLibrary(data);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function refresh(action, payload) {
    setBusy(true);
    setError("");
    try {
      if (action) await api.invoke(action, payload);
      setLibrary(await api.invoke("discoverLocalTools"));
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setBusy(false);
    }
  }

  const heading = "flex items-center justify-between gap-3 border-b border-border pb-2.5";
  const title = "text-[16px] font-semibold";
  const rows = "divide-y divide-border";
  const row = "flex min-h-11 items-center justify-between gap-4 py-2 text-[14px]";
  return (
    <motion.section
      key={view}
      className="flex h-full flex-col gap-6 overflow-y-auto p-6"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.14 }}
      aria-busy={busy}
    >
      {error && (
        <p role="alert" className="text-[13.5px] text-destructive">
          {error}
        </p>
      )}
      {view === "agents" ? (
        <>
          <section>
            <div className={heading}>
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-[13px] text-muted-foreground">[ 04 // AGENTS ]</span>
                <h2 className={title}>已发现智能体</h2>
              </div>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => refresh()}>
                重新扫描
              </Button>
            </div>
            <div className={rows}>
              {library?.agents.map((agent) => (
                <div key={agent.engine} className={row}>
                  <span className="font-medium">{agentNames[agent.engine] || agent.engine}</span>
                  <span
                    className={
                      agent.running
                        ? "font-mono text-[13.5px] font-semibold text-[#b8821e] dark:text-[#dfb053]"
                        : "font-mono text-[13.5px] text-muted-foreground"
                    }
                  >
                    {agent.running ? "运行中" : agent.installed ? "已安装" : "未检测"}
                  </span>
                </div>
              ))}
            </div>
          </section>
          <section>
            <div className={heading}>
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-[13px] text-muted-foreground">[ MESH // SKILL ]</span>
                <h2 className={title}>跨工具协作技能</h2>
              </div>
              <Button
                size="sm"
                disabled={busy || !library}
                onClick={() =>
                  refresh(library.installed ? "uninstallMesh" : "installMesh", { targets })
                }
              >
                {library?.installed ? "一键移除" : "一键写入"}
              </Button>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-3 py-4">
              {["primary", "claude", "workbuddy", "dsh"].map((id) => {
                const primary = id === "primary";
                const checked =
                  primary ||
                  (library?.installed
                    ? library.directories.some(
                        (dir) =>
                          dir.id === id && (dir.linked || dir.path === library.activeDirectory.path)
                      )
                    : targets.includes(id));
                return (
                  <label key={id} className="inline-flex items-center gap-2 text-[14px]">
                    <Checkbox.Root
                      checked={checked}
                      disabled={primary || busy || !library || library.installed}
                      className="flex size-4 items-center justify-center border border-border data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=checked]:text-background dark:data-[state=checked]:border-[#dfb053] dark:data-[state=checked]:bg-[#dfb053] dark:data-[state=checked]:text-[#16130d]"
                      onCheckedChange={(on) =>
                        setTargets((prev) =>
                          on ? [...prev, id] : prev.filter((item) => item !== id)
                        )
                      }
                    >
                      <Checkbox.Indicator>
                        <Check size={12} />
                      </Checkbox.Indicator>
                    </Checkbox.Root>
                    {primary ? "主目录（默认）" : agentNames[id]}
                  </label>
                );
              })}
            </div>
          </section>
        </>
      ) : (
        <>
          <section>
            <div className={heading}>
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-[13px] text-muted-foreground">[ 05 // SKILLS ]</span>
                <h2 className={title}>技能主目录</h2>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => refresh("setPrimarySkillDir", { reset: false })}
                >
                  更改目录
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => refresh("setPrimarySkillDir", { reset: true })}
                >
                  恢复默认
                </Button>
              </div>
            </div>
            <p className="break-all py-3 font-mono text-[13.5px] select-text">
              {library?.activeDirectory.path}
            </p>
          </section>
          <section>
            <div className={heading}>
              <div className="flex items-baseline gap-2.5">
                <span className="font-mono text-[13px] text-muted-foreground">[ SYNC // DIRS ]</span>
                <h2 className={title}>目录同步状态</h2>
              </div>
            </div>
            <div className={rows}>
              {library?.directories.map((dir) => (
                <div key={dir.id} className={row}>
                  <span className="min-w-0 truncate font-mono text-[13.5px]" title={dir.path}>
                    {dir.path}
                  </span>
                  <span className="shrink-0 text-[13.5px] text-muted-foreground">
                    {dir.linked ? "已关联" : "未关联"}
                  </span>
                </div>
              ))}
            </div>
          </section>
          {library && (
            <section>
              <div className={heading}>
                <div className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[13px] text-muted-foreground">[ INDEX // {library.skills.length} ]</span>
                  <h2 className={title}>已识别技能（{library.skills.length}）</h2>
                </div>
              </div>
              <div className={rows}>
                {library.skills.map((skill) => (
                  <div
                    key={skill.name}
                    className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-baseline gap-4 py-2.5 text-[14px]"
                  >
                    <span className="break-all font-medium">{skill.name}</span>
                    <span className="truncate text-muted-foreground" title={skill.description}>
                      {skill.description}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </motion.section>
  );
}

export default function App() {
  const [state, setState] = useState(null);
  const [view, setView] = useState("connect");
  const [isDark, setIsDark] = useState(false);
  const [clockText, setClockText] = useState("00:00");
  const [guideText, setGuideText] = useState("");
  const [deviceNameDraft, setDeviceNameDraft] = useState("");
  const [cfHostDraft, setCfHostDraft] = useState("");
  const [cfPrefixDraft, setCfPrefixDraft] = useState("mcp");
  const [secretDraft, setSecretDraft] = useState("");
  const [frpTesting, setFrpTesting] = useState(false);
  const [frpDraft, setFrpDraft] = useState({
    frpServerAddr: "",
    frpServerPort: "7000",
    frpAuthToken: "",
    frpProxyType: "http",
    frpRemotePort: "",
    frpCustomDomain: "",
    frpSubdomain: "",
    frpPublicUrl: "",
  });
  const [showFrpToken, setShowFrpToken] = useState(false);
  const [cfAuthorizing, setCfAuthorizing] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [copiedUiFlag, setCopiedUiFlag] = useState(false);
  const [showUrlSecret, setShowUrlSecret] = useState(false);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const [manualCommunityOpen, setManualCommunityOpen] = useState(false);
  const [remoteQrOpen, setRemoteQrOpen] = useState(false);
  const [agentsOnly, setAgentsOnly] = useState(false);

  const [logSource, setLogSource] = useState("audit");
  const [logRecords, setLogRecords] = useState([]);
  const [logKeyword, setLogKeyword] = useState("");
  const [followTail, setFollowTail] = useState(true);
  const logBodyRef = useRef(null);

  const [toasts, setToasts] = useState([]);
  const lastPhaseRef = useRef("idle");
  const stageRef = useRef(null);
  const panelRef = useRef(null);
  const coreFrameRef = useRef(null);
  const coordRef = useRef(null);
  const lastAngleRef = useRef(-45);

  const coreXRaw = useMotionValue(0);
  const coreYRaw = useMotionValue(0);
  const coreRotXRaw = useMotionValue(0);
  const coreRotYRaw = useMotionValue(0);
  const gimbalAngleRaw = useMotionValue(-45);
  const coreSpring = { stiffness: 320, damping: 28, mass: 0.55 };
  const coreX = useSpring(coreXRaw, coreSpring);
  const coreY = useSpring(coreYRaw, coreSpring);
  const coreRotX = useSpring(coreRotXRaw, coreSpring);
  const coreRotY = useSpring(coreRotYRaw, coreSpring);
  const gimbalAngle = useSpring(gimbalAngleRaw, { stiffness: 170, damping: 24, mass: 0.8 });

  const handleStageMouseMove = (e) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    el.style.setProperty("--sx", `${x}px`);
    el.style.setProperty("--sy", `${y}px`);
    if (coordRef.current) {
      coordRef.current.textContent = `X:${String(x).padStart(3, "0")} Y:${String(y).padStart(3, "0")} // MCP.LOCAL`;
    }
    const coreEl = coreFrameRef.current;
    if (coreEl) {
      const cRect = coreEl.getBoundingClientRect();
      const cx = cRect.left + cRect.width / 2;
      const cy = cRect.top + cRect.height / 2;
      const deg = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI + 90;
      const delta = ((deg - lastAngleRef.current + 540) % 360) - 180;
      const nextAngle = lastAngleRef.current + delta;
      lastAngleRef.current = nextAngle;
      gimbalAngleRaw.set(nextAngle);
    }
  };

  const handlePanelMouseMove = (e) => {
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--px", `${e.clientX - rect.left}px`);
    el.style.setProperty("--py", `${e.clientY - rect.top}px`);
  };

  const handleCoreMouseMove = (e) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const rx = e.clientX - rect.left;
    const ry = e.clientY - rect.top;
    el.style.setProperty("--mx", `${rx}px`);
    el.style.setProperty("--my", `${ry}px`);
    const nx = (rx / rect.width - 0.5) * 2;
    const ny = (ry / rect.height - 0.5) * 2;
    coreXRaw.set(nx * 4.5);
    coreYRaw.set(ny * 4.5);
    coreRotXRaw.set(-ny * 6);
    coreRotYRaw.set(nx * 6);
  };

  const handleCoreMouseLeave = () => {
    coreXRaw.set(0);
    coreYRaw.set(0);
    coreRotXRaw.set(0);
    coreRotYRaw.set(0);
  };

  const pushToast = (message, isError = false) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, message, isError }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2200);
  };

  useEffect(() => {
    if (!api) return undefined;
    let mounted = true;
    Promise.all([api.invoke("getState"), api.invoke("getGuide")]).then(
      ([initState, guideResp]) => {
        if (!mounted) return;
        setState(initState);
        lastPhaseRef.current = initState.phase;
        setDeviceNameDraft(initState.settings?.deviceName || "");
        setCfHostDraft(initState.settings?.cfAuthHostname || "");
        setCfPrefixDraft(deriveCfPrefix(initState.settings));
        setSecretDraft(initState.settings?.customSecretKey || "");
        setFrpDraft({
          frpServerAddr: initState.settings?.frpServerAddr || "",
          frpServerPort: String(initState.settings?.frpServerPort || 7000),
          frpAuthToken: initState.settings?.frpAuthToken || "",
          frpProxyType: initState.settings?.frpProxyType || "http",
          frpRemotePort: initState.settings?.frpRemotePort || "",
          frpCustomDomain: initState.settings?.frpCustomDomain || "",
          frpSubdomain: initState.settings?.frpSubdomain || "",
          frpPublicUrl: initState.settings?.frpPublicUrl || "",
        });
        setGuideText(guideResp.content || "");
      }
    );

    const offState = api.onState((next) => {
      const becameConnected =
        lastPhaseRef.current !== "connected" && next.phase === "connected";
      lastPhaseRef.current = next.phase;
      setState(next);
      if (next.phase !== "connected") setRemoteQrOpen(false);
      if (becameConnected) {
        api
          .invoke("copyConnectorUrl")
          .then(() => pushToast("已连接并自动复制地址"))
          .catch(() => {});
      }
    });

    return () => {
      mounted = false;
      offState?.();
    };
  }, []);

  useEffect(() => {
    if (!api) return undefined;
    const offAudit = api.onAuditEvent(() => {
      if (view === "logs" && logSource === "audit") {
        void loadLogs("audit");
      }
    });

    const offLog = api.onLogLine((entry) => {
      if (view === "logs" && entry.source === logSource) {
        setLogRecords((prev) => [
          ...prev.slice(-399),
          {
            id: `${Date.now()}-${Math.random()}`,
            time: new Date().toISOString(),
            level: /\b(ERR|ERROR|FTL)\b/i.test(entry.line) ? "error" : "info",
            message: entry.line,
            raw: entry.line,
          },
        ]);
      }
    });

    return () => {
      offAudit?.();
      offLog?.();
    };
  }, [view, logSource]);

  useEffect(() => {
    const mode = state?.settings?.theme || "auto";
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const dark = mode === "dark" || (mode === "auto" && mq.matches);
      document.documentElement.classList.toggle("dark", dark);
      setIsDark(dark);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [state?.settings?.theme]);

  useEffect(() => {
    if (state?.phase !== "connected" || !state.connectedAt) return;
    setClockText(formatDuration(state.connectedAt));
    const timer = setInterval(() => {
      setClockText(formatDuration(state.connectedAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [state?.phase, state?.connectedAt]);

  const loadLogs = async (src = logSource) => {
    try {
      const { records } = await api.invoke("getLogs", { source: src, limit: 300 });
      const list = Array.isArray(records) ? records : [];
      setLogRecords(src === "audit" ? list.map(formatAuditEntry) : list);
    } catch (err) {
      pushToast(err.message || String(err), true);
    }
  };

  useEffect(() => {
    if (view === "logs") {
      setFollowTail(true);
      void loadLogs(logSource);
    }
  }, [view, logSource]);

  useEffect(() => {
    if (view !== "settings" || !state) return;
    if (state.settings.autoUpdate === false) return;
    if (state.updateInfo?.checking) return;
    const lastTs = state.updateInfo?.checkedAt ? Date.parse(state.updateInfo.checkedAt) : 0;
    if (!lastTs || Date.now() - lastTs > 60_000) {
      void api.invoke("checkUpdates", { silent: true });
    }
  }, [view]);

  useEffect(() => {
    if (followTail && logBodyRef.current) {
      logBodyRef.current.scrollTop = logBodyRef.current.scrollHeight;
    }
  }, [logRecords, logKeyword, followTail]);

  const permDefs = useMemo(() => getPermDefs(state?.platform || "win32"), [state?.platform]);

  const filteredLogs = useMemo(() => {
    const kw = logKeyword.trim().toLowerCase();
    const records =
      logSource === "audit" && agentsOnly
        ? logRecords.filter(
            (r) =>
              r.tool?.startsWith("agent_") ||
              r.tool?.startsWith("ui_session_") ||
              /\[(?:agent_|ui_session_)/.test(r.message)
          )
        : logRecords;
    if (!kw) return records;
    return records.filter(
      (r) =>
        String(r.message || "").toLowerCase().includes(kw) ||
        String(r.tool || "").toLowerCase().includes(kw) ||
        String(r.level || "").toLowerCase().includes(kw)
    );
  }, [logRecords, logKeyword, logSource, agentsOnly]);

  const remoteQrDataUri = useMemo(() => {
    if (!remoteQrOpen || !state?.webUiUrl) return "";
    try {
      const svg = renderQrSvg(state.webUiUrl, { size: 176 });
      return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    } catch {
      return "";
    }
  }, [remoteQrOpen, state?.webUiUrl]);

  if (!api) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#111110] p-8 text-[#f2efe9]">
        <div className="font-mono text-[13.5px] text-[#dfb053]">[ SYS // RELOAD REQUIRED ]</div>
        <div className="text-[16px] font-semibold">桌面桥接刚刚完成热切换，请重启应用窗口恢复连接</div>
        <button
          type="button"
          className="mt-1 rounded-[2px] border border-[#dfb053] bg-[#dfb053] px-4 py-1.5 text-[14px] font-semibold text-[#16130d]"
          onClick={() => window.location.reload()}
        >
          立即刷新窗口
        </button>
      </div>
    );
  }

  if (!state) return null;

  const local = state.settings.connectionMode === "local";
  const uiKey = state.platform === "darwin" ? "ALLOW_APPLESCRIPT" : "ALLOW_GUI";
  const curProvider =
    state.settings.tunnelProvider === "cloudflare"
      ? "cloudflare_quick"
      : state.settings.tunnelProvider || "auto";
  const activeProviderMeta =
    TUNNEL_PROVIDERS.find((p) => p.id === curProvider) || TUNNEL_PROVIDERS[0];
  const resolvedProviderMeta = TUNNEL_PROVIDERS.find((p) => p.id === state.activeProvider);

  const handleCoreClick = async () => {
    if (state.phase === "disconnecting") return;
    if (state.phase === "connected" || state.phase === "connecting") {
      const next = await api.invoke("stopSession");
      setState(next);
      return;
    }
    void api.invoke("startSession");
  };

  const toggleSinglePerm = async (key, enabled) => {
    try {
      const next = await api.invoke("updatePermission", { key, enabled });
      setState(next);
    } catch (err) {
      pushToast(err.message || String(err), true);
    }
  };

  const toggleScreenGui = async (enabled) => {
    try {
      const next = await api.invoke("updatePermissionsBatch", {
        permissions: { ALLOW_SCREENSHOT: enabled, [uiKey]: enabled },
      });
      setState(next);
    } catch (err) {
      pushToast(err.message || String(err), true);
    }
  };

  const updateSetting = async (patch) => {
    try {
      const next = await api.invoke("updateDesktopSettings", patch);
      setState(next);
      if (next?.settings?.customSecretKey !== undefined) {
        setSecretDraft(next.settings.customSecretKey);
      }
      return next;
    } catch (err) {
      pushToast(err.message || String(err), true);
      return null;
    }
  };

  const commitSecretDraft = async () => {
    const cleaned = secretDraft.trim();
    if (cleaned === (state.settings.customSecretKey || "")) return;
    if (cleaned.length < 8 || /\s/.test(cleaned)) {
      pushToast("密钥至少 8 位且不能含空格", true);
      setSecretDraft(state.settings.customSecretKey || "");
      return;
    }
    const ok = await updateSetting({ customSecretKey: cleaned });
    if (ok) pushToast("自定义密钥已保存");
  };

  const commitCfPrefix = async (overridePrefix) => {
    const raw = overridePrefix !== undefined ? overridePrefix : cfPrefixDraft;
    const cleaned = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, "")
      .replace(/^\.+|\.+$/g, "");
    setCfPrefixDraft(cleaned);
    const next = await updateSetting({ cfAuthPrefix: cleaned });
    if (next?.settings?.cfAuthHostname !== undefined) {
      setCfHostDraft(next.settings.cfAuthHostname);
    }
    if (next) {
      pushToast(
        next.settings?.cfAuthHostname
          ? `已绑定 ${next.settings.cfAuthHostname}`
          : "域名前缀已保存"
      );
    }
  };

  const randomizeCfPrefix = async () => {
    const slug = "mcp-" + Math.random().toString(36).slice(2, 6);
    await commitCfPrefix(slug);
  };

  const startCfAuth = async (reset = false) => {
    setCfAuthorizing(true);
    try {
      const res = await api.invoke("authorizeCloudflare", { reset });
      const next = await api.invoke("getState");
      setState(next);
      if (next?.settings?.cfAuthHostname) {
        setCfHostDraft(next.settings.cfAuthHostname);
        setCfPrefixDraft(deriveCfPrefix(next.settings));
      }
      if (res?.zoneName) {
        pushToast(`已授权 ${res.zoneName}，绑定 ${res.hostname || next?.settings?.cfAuthHostname}`);
      } else {
        pushToast("域名授权已完成");
      }
    } catch (err) {
      pushToast(err.message || String(err), true);
    } finally {
      setCfAuthorizing(false);
    }
  };

  const applyImportedFrp = async (found, label) => {
    if (!found?.found) {
      if (!found?.canceled) {
        pushToast(found?.error || "未识别到有效的服务器配置", true);
      }
      return;
    }
    const nextPatch = {
      frpServerAddr: found.serverAddr || "",
      frpServerPort: Number(found.serverPort) || 7000,
      frpAuthToken: found.authToken || "",
      frpUser: found.user || "",
      frpProtocol: found.protocol || "tcp",
      frpTlsEnable: Boolean(found.tlsEnable),
    };
    setFrpDraft((prev) => ({
      ...prev,
      frpServerAddr: nextPatch.frpServerAddr,
      frpServerPort: String(nextPatch.frpServerPort),
      frpAuthToken: nextPatch.frpAuthToken,
    }));
    await updateSetting(nextPatch);
    pushToast(label || `已导入 ${found.sourceName || "服务器配置"}`);
  };

  const coreFrameClass =
    state.phase === "connected"
      ? "hg-core-frame is-connected"
      : state.phase === "connecting" || state.phase === "disconnecting"
      ? "hg-core-frame is-connecting"
      : state.phase === "error"
      ? "hg-core-frame is-error"
      : "hg-core-frame";

  const statusTag =
    state.phase === "connected"
      ? UI_COPY.connection.connected
      : state.phase === "connecting"
      ? UI_COPY.connection.connecting
      : state.phase === "disconnecting"
      ? UI_COPY.connection.disconnecting
      : state.phase === "error"
      ? UI_COPY.connection.error
      : UI_COPY.connection.idle;

  const coreTitle =
    state.phase === "connected"
      ? clockText
      : state.phase === "connecting"
      ? "连接中"
      : state.phase === "disconnecting"
      ? "断开中"
      : state.phase === "error"
      ? "点击重试"
      : "开启连接";

  const coreHint =
    state.phase === "connected"
      ? "点击断开连接"
      : state.phase === "connecting"
      ? state.phaseDetail || (local ? "启动本机服务" : "建立外部连接")
      : state.phase === "disconnecting"
      ? "正在停止服务"
      : state.phase === "error"
      ? state.errorMessage || "连接异常"
      : "点击即可启动";

  const navItems = [
    { id: "connect", code: "01", label: "接入", icon: Power },
    { id: "perms", code: "02", label: "权限", icon: Shield },
    { id: "dirs", code: "03", label: "工作区", icon: Folder },
    { id: "agents", code: "04", label: "智能体", icon: Bot },
    { id: "skills", code: "05", label: "技能", icon: BookOpen },
    { id: "logs", code: "06", label: "日志", icon: Terminal },
    { id: "guide", code: "07", label: "引导", icon: FileText },
  ];

  const guideRuleCount = guideText
    .split(/\r?\n/)
    .filter((l) => l.trim()).length;

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <header className={`win-dragbar${state.platform === "darwin" ? " is-mac" : ""}`}>
        <div className="flex h-full items-center">
          {state.platform === "darwin" && <span className="mac-divider" aria-hidden="true" />}
          <div className="flex items-center gap-2.5">
            <span className="hg-accent-chip inline-flex size-5 items-center justify-center rounded-[2px]">
              <Terminal size={12} strokeWidth={2.4} />
            </span>
            <span className="text-[14px] font-semibold tracking-tight text-foreground">
              {UI_COPY.brand.name}
            </span>
            <span className="font-mono text-[13px] text-muted-foreground">
              // LocalMCP · {isDark ? UI_COPY.brand.darkCode : UI_COPY.brand.lightCode}
            </span>
          </div>
        </div>

        <div className="flex h-full items-center gap-3 pr-1">
          <span
            className={`inline-flex items-center gap-1.5 font-mono text-[13px] font-semibold tracking-wide ${
              state.phase === "connected"
                ? "text-[#b8821e] dark:text-[#dfb053]"
                : state.phase === "error"
                ? "text-destructive"
                : "text-muted-foreground"
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${
                state.phase === "connected"
                  ? "bg-[#e0ac42] dark:bg-[#dfb053]"
                  : state.phase === "error"
                  ? "bg-destructive"
                  : "bg-muted-foreground/60"
              }`}
            />
            <span>[ {statusTag} ]</span>
          </span>

          {state.platform !== "darwin" && (
            <div className="win-controls">
              <button
                type="button"
                className="win-btn"
                aria-label="最小化"
                onClick={() => api.invoke("winMinimize")}
              >
                <Minus size={14} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="win-btn"
                aria-label="最大化"
                onClick={() => api.invoke("winToggleMaximize")}
              >
                <Square size={11} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="win-btn is-close"
                aria-label="隐藏到托盘"
                onClick={() => api.invoke("winClose")}
              >
                <X size={14} strokeWidth={1.7} />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside
          className="hg-rail flex w-[158px] shrink-0 flex-col border-r border-border"
          aria-label="主导航"
        >
          <div className="flex flex-col border-b border-border py-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`relative flex h-10 w-full cursor-pointer items-center gap-2 px-3 text-[14px] transition-colors duration-120 ${
                    active
                      ? "font-semibold text-background dark:text-foreground"
                      : "font-normal text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                  }`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setView(item.id)}
                >
                  {active && (
                    <motion.span
                      layoutId="hg-nav-active"
                      className="absolute inset-y-0.5 inset-x-1.5 rounded-[2px] bg-foreground dark:bg-[#dfb053]/14"
                      transition={SNAP}
                    >
                      <span className="absolute inset-y-0 left-0 w-[3px] bg-[#e0ac42] dark:bg-[#dfb053]" />
                    </motion.span>
                  )}
                  <span
                    className={`relative z-10 w-5 shrink-0 text-left font-mono text-[13px] tabular-nums ${
                      active ? "text-[#e0ac42] dark:text-[#dfb053]" : "opacity-65"
                    }`}
                  >
                    {item.code}
                  </span>
                  <Icon size={15} strokeWidth={1.8} className="relative z-10 shrink-0" />
                  <span className="relative z-10 truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-auto flex flex-col border-t border-border py-1.5">
            <button
              type="button"
              className="flex h-10 w-full cursor-pointer items-center gap-2.5 px-3 text-[13.5px] font-normal text-muted-foreground transition-colors duration-120 hover:bg-accent/60 hover:text-foreground"
              onClick={() => updateSetting({ theme: isDark ? "light" : "dark" })}
            >
              {isDark ? <Sun size={15} strokeWidth={1.7} /> : <Moon size={15} strokeWidth={1.7} />}
              <span className="truncate">
                {isDark ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark}
              </span>
            </button>
            <button
              type="button"
              className={`relative flex h-10 w-full cursor-pointer items-center gap-2.5 px-3 text-[13.5px] transition-colors duration-120 ${
                view === "settings"
                  ? "font-semibold text-background dark:text-foreground"
                  : "font-normal text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
              onClick={() => setView("settings")}
            >
              {view === "settings" && (
                <motion.span
                  layoutId="hg-nav-active"
                  className="absolute inset-y-0.5 inset-x-1.5 rounded-[2px] bg-foreground dark:bg-[#dfb053]/14"
                  transition={SNAP}
                >
                  <span className="absolute inset-y-0 left-0 w-[3px] bg-[#e0ac42] dark:bg-[#dfb053]" />
                </motion.span>
              )}
              <SlidersHorizontal size={15} strokeWidth={1.7} className="relative z-10" />
              <span className="relative z-10">系统设置</span>
              {state.updateInfo?.hasUpdate && (
                <span
                  className="relative z-10 ml-auto size-2 rounded-full bg-[#e0ac42] dark:bg-[#dfb053]"
                  title={`发现新版本 v${state.updateInfo.latestVersion}`}
                />
              )}
            </button>
          </div>
        </aside>

        <main
          ref={stageRef}
          onMouseMove={handleStageMouseMove}
          className="hg-stage relative flex min-w-0 flex-1 flex-col overflow-hidden"
        >
          <span className="hg-crosshair-x" aria-hidden="true" />
          <span className="hg-crosshair-y" aria-hidden="true" />

          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <AnimatePresence mode="wait">
              {view === "connect" && (
                <motion.section
                  key="connect"
                  className="flex h-full min-h-0 items-center justify-center gap-9 px-7 py-3"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  <div className="flex flex-col items-center">
                    <div ref={coreFrameRef} className={coreFrameClass}>
                      <span className="hg-pulse-wave" aria-hidden="true" />
                      <span className="hg-pulse-wave is-delayed" aria-hidden="true" />
                      <span className="hg-comet-ring" aria-hidden="true" />

                      <svg className="hg-ring-outer" viewBox="0 0 268 268" aria-hidden="true">
                        <circle
                          cx="134"
                          cy="134"
                          r="126"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="0.75"
                          opacity="0.18"
                        />
                        {[0, 90, 180, 270].map((deg) => (
                          <line
                            key={deg}
                            x1="134"
                            y1="3"
                            x2="134"
                            y2="13"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            opacity="0.55"
                            transform={`rotate(${deg} 134 134)`}
                          />
                        ))}
                      </svg>

                      <svg className="hg-ring-vernier" viewBox="0 0 268 268" aria-hidden="true">
                        {VERNIER_TICKS.map((i) => {
                          const major = i % 5 === 0;
                          return (
                            <line
                              key={i}
                              x1="134"
                              y1={major ? "16" : "19"}
                              x2="134"
                              y2="23"
                              stroke="currentColor"
                              strokeWidth={major ? "1.3" : "0.75"}
                              opacity={major ? "0.7" : "0.35"}
                              transform={`rotate(${i * 6} 134 134)`}
                            />
                          );
                        })}
                      </svg>

                      <svg className="hg-ring-caliper" viewBox="0 0 268 268" aria-hidden="true">
                        {[0, 90, 180, 270].map((deg) => (
                          <path
                            key={deg}
                            d="M 114 28 A 106 106 0 0 1 154 28"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.4"
                            strokeLinecap="butt"
                            transform={`rotate(${deg + 45} 134 134)`}
                          />
                        ))}
                      </svg>

                      <motion.svg
                        className="hg-ring-gimbal"
                        viewBox="0 0 268 268"
                        style={{ rotate: gimbalAngle }}
                        aria-hidden="true"
                      >
                        <polygon
                          points="134,5 139,14 129,14"
                          fill="var(--hg-accent)"
                          stroke="var(--foreground)"
                          strokeWidth="1"
                        />
                        <circle
                          cx="134"
                          cy="259"
                          r="2.2"
                          fill="var(--foreground)"
                          opacity="0.55"
                        />
                      </motion.svg>

                      <motion.button
                        type="button"
                        className="hg-core-disc"
                        style={{ x: coreX, y: coreY, rotateX: coreRotX, rotateY: coreRotY }}
                        whileHover={{ scale: 1.018 }}
                        whileTap={{ scale: 0.955 }}
                        transition={SNAP}
                        onMouseMove={handleCoreMouseMove}
                        onMouseLeave={handleCoreMouseLeave}
                        onClick={handleCoreClick}
                      >
                        <span className="hg-core-sheen" aria-hidden="true" />
                        <span className="relative z-10">
                          <Power
                            size={24}
                            strokeWidth={1.7}
                            className={
                              state.phase === "connected"
                                ? "text-[#e0ac42] dark:text-[#dfb053]"
                                : state.phase === "error"
                                ? "text-destructive"
                                : "text-foreground/85"
                            }
                          />
                        </span>
                        <AnimatePresence mode="wait">
                          <motion.span
                            key={state.phase === "connected" ? "clock" : state.phase}
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -6 }}
                            transition={{ duration: 0.14 }}
                            className={
                              state.phase === "connected"
                                ? "relative z-10 font-mono text-[24px] font-semibold tracking-tight tabular-nums"
                                : "relative z-10 text-[16px] font-semibold tracking-[0.06em]"
                            }
                          >
                            {coreTitle}
                          </motion.span>
                        </AnimatePresence>

                        {state.phase === "connected" ? (
                          <span className="hg-eq relative z-10" aria-hidden="true">
                            <span className="hg-eq-bar" />
                            <span className="hg-eq-bar" />
                            <span className="hg-eq-bar" />
                            <span className="hg-eq-bar" />
                            <span className="hg-eq-bar" />
                          </span>
                        ) : (
                          <span className="hg-core-divider relative z-10" aria-hidden="true" />
                        )}

                        <span className="relative z-10 max-w-[146px] truncate text-[13px] opacity-75">
                          {coreHint}
                        </span>
                      </motion.button>
                    </div>
                  </div>

                  <div
                    ref={panelRef}
                    onMouseMove={handlePanelMouseMove}
                    className="hg-panel flex max-h-full w-[344px] flex-col overflow-hidden rounded-[2px]"
                  >
                    <span className="hg-panel-sheen" aria-hidden="true" />
                    <div className="hg-hatch relative z-10 flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2">
                      <div className="flex items-baseline gap-2 whitespace-nowrap">
                        <span className="font-mono text-[13px] text-muted-foreground">01 //</span>
                        <span className="text-[14px] font-semibold text-foreground">
                          {state.phase === "connected" ? "连接已就绪" : "连接方式"}
                        </span>
                      </div>
                      <span className="shrink-0 whitespace-nowrap font-mono text-[13px] text-muted-foreground">
                        [
                        {state.phase === "connected" && resolvedProviderMeta
                          ? curProvider === "auto"
                            ? ` 智能 · ${resolvedProviderMeta.name} `
                            : ` ${resolvedProviderMeta.name} `
                          : local
                          ? ` ${UI_COPY.connection.localMode} `
                          : ` ${UI_COPY.connection.tunnelMode} `}
                        ]
                      </span>
                    </div>

                    <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-2.5">
                      <div
                        role="group"
                        aria-label="接入模式"
                        className="mb-2 flex shrink-0 rounded-[2px] border border-border bg-muted/40 p-0.5"
                      >
                        {[
                          ["local", UI_COPY.connection.localMode],
                          ["tunnel", UI_COPY.connection.tunnelMode],
                        ].map(([mode, label]) => (
                          <Button
                            key={mode}
                            size="xs"
                            className="flex-1"
                            variant={state.settings.connectionMode === mode ? "default" : "ghost"}
                            aria-pressed={state.settings.connectionMode === mode}
                            disabled={["connecting", "connected", "disconnecting"].includes(
                              state.phase
                            )}
                            onClick={() => updateSetting({ connectionMode: mode })}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                      {local && (
                        <p className="mb-1.5 text-[13px] text-muted-foreground">
                          仅监听本机 127.0.0.1，免密钥直连
                        </p>
                      )}
                      {state.phase === "connected" ? (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-start gap-1.5 rounded-[3px] border border-border bg-muted/60 px-2.5 py-2">
                            <div className="min-w-0 flex-1 break-all font-mono text-[13px] leading-[1.45] font-medium text-foreground select-text">
                              {local || showUrlSecret
                                ? state.connectorUrl || state.publicOrigin
                                : state.connectorUrlMasked || state.publicOrigin || ""}
                            </div>
                            {!local && (
                              <button
                                type="button"
                                className="mt-0.5 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                                aria-label={showUrlSecret ? "隐藏密钥" : "显示明文密钥"}
                                title={showUrlSecret ? "隐藏密钥" : "显示明文密钥"}
                                onClick={() => setShowUrlSecret((v) => !v)}
                              >
                                {showUrlSecret ? (
                                  <Eye size={14} strokeWidth={1.8} />
                                ) : (
                                  <EyeOff size={14} strokeWidth={1.8} />
                                )}
                              </button>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              className="hg-accent-chip flex-1 border border-foreground/15 font-semibold hover:opacity-90"
                              onClick={async () => {
                                await api.invoke("copyConnectorUrl");
                                setCopiedFlag(true);
                                pushToast(local ? "已复制本机地址" : "已复制连接地址");
                                setTimeout(() => setCopiedFlag(false), 1600);
                              }}
                            >
                              {copiedFlag ? "已复制地址" : "复制连接地址"}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="shrink-0 gap-1.5 font-medium"
                              onClick={() => setRemoteQrOpen(true)}
                            >
                              <QrCode size={14} strokeWidth={1.9} />
                              <span>{UI_COPY.remoteModal.button}</span>
                            </Button>
                          </div>
                        </div>
                      ) : (
                        !local && (
                          <Popover open={providerOpen} onOpenChange={setProviderOpen}>
                            <PopoverTrigger asChild>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={
                                  state.phase === "connecting" || state.phase === "disconnecting"
                                }
                                className="h-9 w-full justify-between px-3 text-[14px] font-medium"
                              >
                                <span className="flex min-w-0 items-baseline gap-2 truncate">
                                  <span className="truncate font-semibold text-foreground">
                                    {activeProviderMeta.name}
                                  </span>
                                  <span className="truncate text-[13px] font-normal text-muted-foreground">
                                    {activeProviderMeta.short}
                                  </span>
                                </span>
                                <ChevronDown
                                  size={14}
                                  className={`shrink-0 text-muted-foreground transition-transform duration-120 ${
                                    providerOpen ? "rotate-180" : ""
                                  }`}
                                />
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent
                              align="end"
                              side="bottom"
                              sideOffset={8}
                              className="w-[540px] overflow-hidden p-0"
                            >
                              <div className="grid grid-cols-3 border-collapse">
                                {TUNNEL_PROVIDERS.map((p, idx) => {
                                  const selected = curProvider === p.id;
                                  return (
                                    <button
                                      key={p.id}
                                      type="button"
                                      onClick={() => {
                                        setProviderOpen(false);
                                        void updateSetting({ tunnelProvider: p.id });
                                      }}
                                      className={`relative flex cursor-pointer flex-col gap-1.5 px-3.5 py-3 text-left transition-colors outline-none ${
                                        idx % 3 !== 0 ? "border-l border-border" : ""
                                      } ${idx >= 3 ? "border-t border-border" : ""} ${
                                        selected
                                          ? "bg-foreground text-background dark:bg-[#dfb053]/16 dark:text-foreground"
                                          : "bg-transparent hover:bg-muted/60"
                                      }`}
                                    >
                                      {selected && (
                                        <span className="absolute inset-x-0 top-0 h-[3px] bg-[#e0ac42] dark:bg-[#dfb053]" />
                                      )}
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="truncate text-[14px] font-semibold">
                                          {p.name}
                                        </span>
                                        {selected && (
                                          <Check
                                            size={14}
                                            className="shrink-0 text-[#e0ac42] dark:text-[#dfb053]"
                                          />
                                        )}
                                      </div>
                                      <div
                                        className={`flex flex-col gap-0.5 text-[13px] leading-snug ${
                                          selected ? "opacity-85" : "text-muted-foreground"
                                        }`}
                                      >
                                        <span>{p.short}</span>
                                        <span className="opacity-80">{p.meta}</span>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </PopoverContent>
                          </Popover>
                        )
                      )}

                      {!local &&
                        state.phase !== "connected" &&
                        curProvider === "cloudflare_auth" && (
                          <div className="mt-2 flex flex-col gap-1.5 rounded-[2px] border border-border bg-muted/35 p-2">
                            <div className="flex items-center gap-1.5">
                              <Input
                                type="text"
                                className="h-7.5 w-[96px] px-2 font-mono text-[13.5px]"
                                placeholder="mcp"
                                title="子域名前缀（留空则直接使用主域名）"
                                value={cfPrefixDraft}
                                onChange={(e) => setCfPrefixDraft(e.target.value)}
                                onBlur={() => {
                                  if (
                                    cfPrefixDraft.trim() !==
                                    deriveCfPrefix(state.settings)
                                  ) {
                                    void commitCfPrefix();
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") e.currentTarget.blur();
                                }}
                              />
                              <span
                                className="min-w-0 flex-1 truncate font-mono text-[13px] text-muted-foreground"
                                title={
                                  state.settings.cfAuthZoneName || "授权后自动读取你的主域名"
                                }
                              >
                                .{state.settings.cfAuthZoneName || "授权后自动读取域名"}
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                className="shrink-0"
                                onClick={() => void randomizeCfPrefix()}
                              >
                                随机
                              </Button>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[13px]">
                              <span className="truncate text-muted-foreground">
                                {cfAuthorizing
                                  ? "请在浏览器选择域名并确认"
                                  : state.settings.cfAuthAuthorized
                                  ? state.settings.cfAuthHostname
                                    ? `已就绪 · ${state.settings.cfAuthHostname}`
                                    : "已授权 · 填写前缀后即可连接"
                                  : "需先在浏览器完成域名授权"}
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                {cfAuthorizing && state.settings.cfAuthLoginUrl && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="xs"
                                    onClick={() =>
                                      api.invoke("openExternalUrl", {
                                        url: state.settings.cfAuthLoginUrl,
                                      })
                                    }
                                  >
                                    打开链接
                                  </Button>
                                )}
                                {cfAuthorizing ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => void api.invoke("cancelCloudflareAuth")}
                                  >
                                    取消
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    variant={state.settings.cfAuthAuthorized ? "outline" : "default"}
                                    size="xs"
                                    onClick={() =>
                                      void startCfAuth(Boolean(state.settings.cfAuthAuthorized))
                                    }
                                  >
                                    {state.settings.cfAuthAuthorized ? "换域名" : "去授权"}
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        )}

                      {!local &&
                        state.phase !== "connected" &&
                        curProvider === "frp_custom" &&
                        !state.settings.frpConfigured && (
                          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[3px] border border-border bg-muted/35 px-3 py-2 text-[13px]">
                            <span className="truncate text-muted-foreground">
                              尚未完成服务器地址配置
                            </span>
                            <Button
                              type="button"
                              size="xs"
                              className="shrink-0"
                              onClick={() => setView("settings")}
                            >
                              去配置
                            </Button>
                          </div>
                        )}

                      <Separator className="mt-2" />

                      <div className="flex h-9 shrink-0 items-center justify-between">
                        <span className="text-[14px] text-muted-foreground">文件写入</span>
                        <Switch
                          checked={Boolean(state.permissions.ALLOW_WRITES)}
                          onCheckedChange={(checked) => toggleSinglePerm("ALLOW_WRITES", checked)}
                        />
                      </div>
                      <Separator />

                      <div className="flex h-9 shrink-0 items-center justify-between">
                        <span className="text-[14px] text-muted-foreground">命令执行</span>
                        <Switch
                          checked={Boolean(state.permissions.ALLOW_SHELL)}
                          onCheckedChange={(checked) => toggleSinglePerm("ALLOW_SHELL", checked)}
                        />
                      </div>
                      <Separator />

                      <div className="flex h-9 shrink-0 items-center justify-between">
                        <span className="text-[14px] text-muted-foreground">截屏与键鼠</span>
                        <Switch
                          checked={Boolean(
                            state.permissions.ALLOW_SCREENSHOT || state.permissions[uiKey]
                          )}
                          onCheckedChange={(checked) => toggleScreenGui(checked)}
                        />
                      </div>
                      <Separator />

                      {!local && (
                        <div className="flex h-9 shrink-0 items-center justify-between">
                          <span className="text-[14px] text-muted-foreground">每次换新密钥</span>
                          <Switch
                            checked={Boolean(state.settings.rotateKeyEachSession)}
                            onCheckedChange={(checked) =>
                              updateSetting({ rotateKeyEachSession: checked })
                            }
                          />
                        </div>
                      )}
                      {!local && !state.settings.rotateKeyEachSession && (
                        <div className="flex shrink-0 items-center gap-1.5 pb-2">
                          <div className="relative flex-1">
                            <Input
                              type={showKeyInput ? "text" : "password"}
                              className={`h-8 w-full pr-8 text-[13.5px] ${
                                showKeyInput ? "font-mono" : "font-sans tracking-wider"
                              }`}
                              placeholder="自定义密钥 (至少8位)"
                              value={secretDraft}
                              onChange={(e) => setSecretDraft(e.target.value)}
                              onBlur={commitSecretDraft}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.currentTarget.blur();
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                              aria-label={showKeyInput ? "隐藏密钥" : "显示明文密钥"}
                              onClick={() => setShowKeyInput((v) => !v)}
                            >
                              {showKeyInput ? (
                                <Eye size={14} strokeWidth={1.8} />
                              ) : (
                                <EyeOff size={14} strokeWidth={1.8} />
                              )}
                            </button>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="h-8 shrink-0"
                            onClick={async () => {
                              const ok = await updateSetting({ randomizeSecretKey: true });
                              if (ok) pushToast("已随机生成新密钥");
                            }}
                          >
                            随机
                          </Button>
                        </div>
                      )}
                      {!local && <Separator />}

                      <button
                        type="button"
                        className="flex h-9 w-full shrink-0 cursor-pointer items-center justify-between text-left transition-colors hover:text-foreground"
                        onClick={() => setView("dirs")}
                      >
                        <span className="text-[14px] text-muted-foreground">授权目录</span>
                        <span className="inline-flex items-center gap-1 font-mono text-[13.5px] text-foreground">
                          {state.allowedRoots.length} 个目录
                          <ChevronRight size={14} strokeWidth={1.7} />
                        </span>
                      </button>
                      <Separator />

                      <button
                        type="button"
                        className="flex h-9 w-full shrink-0 cursor-pointer items-center justify-between text-left transition-colors hover:text-foreground"
                        onClick={() => setView("guide")}
                      >
                        <span className="text-[14px] text-muted-foreground">连接引导</span>
                        <span className="inline-flex items-center gap-1 font-mono text-[13.5px] text-foreground">
                          {guideRuleCount > 0 ? `${guideRuleCount} 条规则` : "去填写"}
                          <ChevronRight size={14} strokeWidth={1.7} />
                        </span>
                      </button>
                    </div>
                  </div>
                </motion.section>
              )}

              {view === "perms" && (
                <motion.section
                  key="perms"
                  className="flex h-full flex-col gap-4 overflow-y-auto p-6"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  <div className="flex items-baseline gap-2.5 border-b border-border pb-2.5">
                    <span className="font-mono text-[13px] text-muted-foreground">
                      [ 02 // PERMISSIONS ]
                    </span>
                    <h2 className="text-[16px] font-semibold">默认与实时权限</h2>
                  </div>
                  <div className="hg-panel flex flex-col divide-y divide-border rounded-[2px] px-4">
                    {permDefs.map((d) => (
                      <div key={d.key} className="flex h-12 items-center justify-between">
                        <div className="flex items-baseline gap-3">
                          <span className="w-[74px] shrink-0 font-mono text-[13px] text-muted-foreground">
                            {d.code}
                          </span>
                          <span className="text-[14px] text-foreground">{d.title}</span>
                        </div>
                        <Switch
                          checked={Boolean(state.permissions[d.key])}
                          onCheckedChange={(checked) => toggleSinglePerm(d.key, checked)}
                        />
                      </div>
                    ))}
                  </div>
                </motion.section>
              )}

              {view === "dirs" && (
                <motion.section
                  key="dirs"
                  className="flex h-full flex-col gap-4 overflow-y-auto p-6"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  <div className="flex items-center justify-between border-b border-border pb-2.5">
                    <div className="flex items-baseline gap-2.5">
                      <span className="font-mono text-[13px] text-muted-foreground">
                        [ 03 // ROOTS ]
                      </span>
                      <h2 className="text-[16px] font-semibold">工作区目录</h2>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        const picked = await api.invoke("pickDirectory");
                        if (picked.canceled || !picked.path) return;
                        const next = await api.invoke("updateAllowedRoots", {
                          roots: [...state.allowedRoots, picked.path],
                        });
                        setState(next);
                      }}
                    >
                      + 添加目录
                    </Button>
                  </div>
                  <div className="hg-panel flex h-12 items-center justify-between rounded-[3px] px-4">
                    <span className="text-[14px] text-foreground">自动授权全部磁盘</span>
                    <Switch
                      checked={Boolean(state.settings.autoScanDrives)}
                      onCheckedChange={async (checked) => {
                        const next = await api.invoke("setAutoScanDrives", { enabled: checked });
                        setState(next);
                        pushToast(checked ? "已开启自动全盘授权" : "已切换为手动目录");
                      }}
                    />
                  </div>
                  <div className="hg-panel flex flex-col divide-y divide-border rounded-[3px] px-4">
                    {state.allowedRoots.map((dir) => {
                      const isAutoDrive =
                        Boolean(state.settings.autoScanDrives) &&
                        (state.detectedDrives || []).includes(dir);
                      return (
                        <div key={dir} className="flex h-12 items-center justify-between gap-3">
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <span
                              className="min-w-0 truncate font-mono text-[13.5px] text-foreground"
                              title={dir}
                            >
                              {dir}
                            </span>
                            {isAutoDrive && (
                              <span className="shrink-0 rounded-[2px] border border-border bg-muted/50 px-2 py-0.5 font-mono text-[13px] text-muted-foreground">
                                AUTO DRIVE
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() => api.invoke("openPath", { path: dir })}
                            >
                              打开
                            </Button>
                            {!isAutoDrive && state.allowedRoots.length > 1 && (
                              <Button
                                type="button"
                                variant="destructive"
                                size="xs"
                                onClick={async () => {
                                  const next = await api.invoke("updateAllowedRoots", {
                                    roots: state.allowedRoots.filter((r) => r !== dir),
                                  });
                                  setState(next);
                                }}
                              >
                                移除
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </motion.section>
              )}

              {(view === "agents" || view === "skills") && (
                <LibraryPage key="library" view={view} />
              )}

              {view === "guide" && (
                <motion.section
                  key="guide"
                  className="flex h-full flex-col gap-3 p-6"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  <div className="flex items-center justify-between border-b border-border pb-2.5">
                    <div className="flex items-baseline gap-2.5">
                      <span className="font-mono text-[13px] text-muted-foreground">
                        [ 07 // GUIDE.MD ]
                      </span>
                      <h2 className="text-[16px] font-semibold">连接首步引导</h2>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      className="hg-accent-chip border border-foreground/15 font-semibold hover:opacity-90"
                      onClick={async () => {
                        const nextName = deviceNameDraft.trim();
                        if (nextName !== (state.settings.deviceName || "")) {
                          await updateSetting({ deviceName: nextName });
                        }
                        await api.invoke("saveGuide", { content: guideText });
                        pushToast("配置已保存");
                      }}
                    >
                      保存配置
                    </Button>
                  </div>

                  <div className="hg-panel flex items-center justify-between gap-3 rounded-[3px] px-3.5 py-2.5">
                    <span className="shrink-0 text-[14px] font-medium text-muted-foreground">
                      设备名称
                    </span>
                    <Input
                      type="text"
                      className="h-8 max-w-[360px] flex-1 font-mono text-[13.5px]"
                      placeholder={`留空默认：${state.settings.defaultDeviceName || "LocalMCP"}`}
                      value={deviceNameDraft}
                      onChange={(e) => setDeviceNameDraft(e.target.value)}
                      onBlur={() => {
                        const nextName = deviceNameDraft.trim();
                        if (nextName !== (state.settings.deviceName || "")) {
                          void updateSetting({ deviceName: nextName });
                          pushToast(nextName ? "设备名称已更新" : "已恢复默认主机名");
                        }
                      }}
                    />
                  </div>

                  <Textarea
                    className="hg-panel min-h-0 flex-1 resize-none rounded-[3px] font-mono text-[13.5px] leading-relaxed"
                    spellCheck={false}
                    value={guideText}
                    onChange={(e) => setGuideText(e.target.value)}
                    placeholder="选填：每行一条偏好规则（留空即可默认使用）"
                  />

                  <div className="flex flex-wrap items-center gap-1.5">
                    {GUIDE_QUICK_CHIPS.map((chip) => (
                      <Button
                        key={chip.label}
                        type="button"
                        variant="outline"
                        size="xs"
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          setGuideText((prev) => {
                            const trimmed = prev.trim();
                            if (trimmed.includes(chip.text)) return prev;
                            return trimmed ? `${trimmed}\n${chip.text}` : chip.text;
                          });
                        }}
                      >
                        {chip.label}
                      </Button>
                    ))}
                  </div>
                </motion.section>
              )}

              {view === "logs" && (
                <motion.section
                  key="logs"
                  className="flex h-full flex-col gap-3 p-6"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 font-mono text-[13px] text-muted-foreground">
                      [ 06 // LOGS ]
                    </span>
                    <div className="inline-flex rounded-[2px] border border-border bg-card p-0.5">
                      {[
                        { id: "audit", label: "调用" },
                        { id: "tunnel", label: "通道" },
                        { id: "backend", label: "服务" },
                      ].map((s) => (
                        <Button
                          key={s.id}
                          type="button"
                          variant={logSource === s.id ? "default" : "ghost"}
                          size="xs"
                          onClick={() => setLogSource(s.id)}
                        >
                          {s.label}
                        </Button>
                      ))}
                    </div>
                    {logSource === "audit" && (
                      <Button
                        size="xs"
                        variant={agentsOnly ? "default" : "outline"}
                        aria-pressed={agentsOnly}
                        onClick={() => setAgentsOnly((active) => !active)}
                      >
                        智能体
                      </Button>
                    )}
                    <Input
                      type="search"
                      className="h-8 max-w-[190px] text-[13.5px]"
                      placeholder="筛选日志"
                      value={logKeyword}
                      onChange={(e) => setLogKeyword(e.target.value)}
                    />
                    <div className="ml-auto flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={async () => {
                          await api.invoke("copyText", {
                            text: filteredLogs.map((r) => r.raw || r.message).join("\n"),
                          });
                          pushToast("已复制日志");
                        }}
                      >
                        复制
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={async () => {
                          await api.invoke("clearLogs", { source: logSource });
                          await loadLogs(logSource);
                          pushToast("已清空");
                        }}
                      >
                        清空
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          api.invoke("openPath", {
                            which: logSource === "audit" ? "audit" : "logs",
                          })
                        }
                      >
                        目录
                      </Button>
                    </div>
                  </div>

                  <div className="hg-panel relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[3px]">
                    {!followTail && (
                      <div className="absolute right-3 bottom-3 z-10 flex items-center gap-2 rounded-[3px] border border-border bg-popover px-3 py-1.5 text-[13px] shadow-sm">
                        <span className="text-muted-foreground">已暂停滚动</span>
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          className="h-auto p-0"
                          onClick={() => {
                            setFollowTail(true);
                            if (logBodyRef.current) {
                              logBodyRef.current.scrollTop = logBodyRef.current.scrollHeight;
                            }
                          }}
                        >
                          查看最新
                        </Button>
                      </div>
                    )}
                    <div
                      ref={logBodyRef}
                      className="flex-1 overflow-y-auto p-3.5 font-mono text-[13px] leading-relaxed select-text"
                      onScroll={(e) => {
                        const el = e.currentTarget;
                        setFollowTail(el.scrollHeight - el.scrollTop - el.clientHeight <= 24);
                      }}
                    >
                      {filteredLogs.length === 0 ? (
                        <div className="text-muted-foreground">暂无日志记录</div>
                      ) : (
                        filteredLogs.map((r) => (
                          <div key={r.id} className="break-all py-0.5">
                            {r.time && (
                              <span className="mr-2 text-muted-foreground">
                                {formatShortTime(r.time)}
                              </span>
                            )}
                            <span
                              className={`mr-2 font-semibold ${
                                r.level === "error"
                                  ? "text-destructive"
                                  : "text-[#b8821e] dark:text-[#dfb053]"
                              }`}
                            >
                              {r.level === "error" ? "错误" : "记录"}
                            </span>
                            <span>{r.message}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </motion.section>
              )}

              {view === "settings" && (
                <motion.section
                  key="settings"
                  className="flex h-full flex-col gap-4 overflow-y-auto p-6"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.14 }}
                >
                  <div className="flex items-baseline gap-2.5 border-b border-border pb-2.5">
                    <span className="font-mono text-[13px] text-muted-foreground">
                      [ SYS // CONFIG ]
                    </span>
                    <h2 className="text-[16px] font-semibold">系统设置</h2>
                  </div>
                  <div className="hg-panel flex flex-col divide-y divide-border rounded-[2px] px-4">
                    <div className="flex flex-col gap-2 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex flex-wrap items-baseline gap-2.5">
                          <span className="text-[14px] text-foreground">应用版本</span>
                          <span className="font-mono text-[13.5px] text-muted-foreground">
                            v{state.updateInfo?.currentVersion || "0.1.1"}
                            {state.updateInfo?.baseVersion &&
                            state.updateInfo.baseVersion !== state.updateInfo.currentVersion
                              ? ` · 底层 v${state.updateInfo.baseVersion}`
                              : ""}
                          </span>
                          {state.updateInfo?.hasUpdate && (
                            <span className="hg-accent-chip rounded-[2px] px-2 py-0.5 font-mono text-[13px] font-semibold">
                              新版本 v{state.updateInfo.latestVersion}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="gap-1 text-muted-foreground hover:text-foreground"
                            title="打开 GitHub 仓库"
                            onClick={() =>
                              api.invoke("openExternalUrl", {
                                url: "https://github.com/ssesweb/local-mcp",
                              })
                            }
                          >
                            <span>GitHub</span>
                            <ArrowUpRight size={13} strokeWidth={2} />
                          </Button>
                          {(state.updateInfo?.hasUpdate || state.updateInfo?.needsFullInstaller) && (
                            <Button
                              type="button"
                              size="xs"
                              disabled={Boolean(state.updateInfo?.downloading)}
                              className="hg-accent-chip border border-foreground/15 font-semibold hover:opacity-90"
                              onClick={async () => {
                                try {
                                  const res = await api.invoke("installUpdate", {
                                    forceFull: Boolean(
                                      !state.updateInfo?.hasUpdate &&
                                        state.updateInfo?.needsFullInstaller
                                    ),
                                  });
                                  if (res?.inPlace) {
                                    pushToast(`已无损更新至 v${res.version}`);
                                  } else if (res?.hotApplied) {
                                    pushToast("更新就绪，正在重启生效...");
                                  } else if (res?.launchedInstaller) {
                                    pushToast("完整安装包下载完成，正在启动安装向导...");
                                  } else {
                                    pushToast("更新包已下载并打开");
                                  }
                                } catch {
                                  void api.invoke("openExternalUrl", {
                                    url:
                                      state.updateInfo.downloadUrl || state.updateInfo.releasePage,
                                  });
                                }
                              }}
                            >
                              {state.updateInfo?.downloading
                                ? `下载中 ${state.updateInfo.downloadProgress || 0}%`
                                : state.updateInfo?.hasUpdate
                                ? "立即更新"
                                : "补全完整安装包"}
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={Boolean(state.updateInfo?.checking)}
                            onClick={async () => {
                              const info = await api.invoke("checkUpdates");
                              if (info?.error) {
                                pushToast(info.error, true);
                              } else if (info?.hasUpdate) {
                                pushToast(`发现新版本 v${info.latestVersion}`);
                              } else {
                                pushToast("当前已是最新版本");
                              }
                            }}
                          >
                            {state.updateInfo?.checking ? "检查中..." : "检查更新"}
                          </Button>
                        </div>
                      </div>
                      {state.updateInfo?.needsFullInstaller && (
                        <div className="border-l-2 border-[#dfb053] pl-3 text-[13.5px] leading-relaxed text-muted-foreground">
                          当前底层主程序仍为旧版（v{state.updateInfo.baseVersion || "0.0.8"}），缺少新增的后台桌面驱动组件；点击上方更新按钮将自动下载并运行一次完整安装包，之后恢复秒级增量更新。
                        </div>
                      )}
                      {state.updateInfo?.hasUpdate && state.updateInfo.notes?.length > 0 && (
                        <div className="border-l-2 border-[#dfb053] pl-3 text-[13.5px] leading-relaxed text-muted-foreground">
                          {state.updateInfo.notes.map((line, i) => (
                            <div key={i}>- {line}</div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">固定连接密钥（至少 8 位）</span>
                      <div className="flex items-center gap-1.5">
                        <div className="relative">
                          <Input
                            type={showKeyInput ? "text" : "password"}
                            className={`h-8 w-[196px] pr-8 text-[13.5px] ${
                              showKeyInput ? "font-mono" : "font-sans tracking-wider"
                            }`}
                            placeholder="输入 8 位以上密钥"
                            value={secretDraft}
                            onChange={(e) => setSecretDraft(e.target.value)}
                            onBlur={commitSecretDraft}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.currentTarget.blur();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                            aria-label={showKeyInput ? "隐藏密钥" : "显示明文密钥"}
                            onClick={() => setShowKeyInput((v) => !v)}
                          >
                            {showKeyInput ? (
                              <Eye size={14} strokeWidth={1.8} />
                            ) : (
                              <EyeOff size={14} strokeWidth={1.8} />
                            )}
                          </button>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="h-8 shrink-0"
                          onClick={async () => {
                            const ok = await updateSetting({ randomizeSecretKey: true });
                            if (ok) pushToast("已随机生成新密钥");
                          }}
                        >
                          随机
                        </Button>
                      </div>
                    </div>
                    <div className="flex flex-col gap-2 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-baseline gap-2.5">
                          <span className="text-[14px] text-foreground">自有域名绑定</span>
                          <span className="text-[13px] text-muted-foreground">
                            {state.settings.cfAuthAuthorized
                              ? state.settings.cfAuthZoneName
                                ? `已授权 · ${state.settings.cfAuthZoneName}`
                                : "已授权"
                              : "未授权"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {cfAuthorizing && state.settings.cfAuthLoginUrl && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                api.invoke("openExternalUrl", {
                                  url: state.settings.cfAuthLoginUrl,
                                })
                              }
                            >
                              打开授权页
                            </Button>
                          )}
                          {cfAuthorizing ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() => void api.invoke("cancelCloudflareAuth")}
                            >
                              取消
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                void startCfAuth(Boolean(state.settings.cfAuthAuthorized))
                              }
                            >
                              {state.settings.cfAuthAuthorized ? "重新授权 / 换域名" : "去授权登录"}
                            </Button>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[13.5px] text-muted-foreground">
                          域名前缀（留空直接使用主域名）
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Input
                            type="text"
                            className="h-8 w-[96px] font-mono text-[13.5px]"
                            placeholder="mcp"
                            value={cfPrefixDraft}
                            onChange={(e) => setCfPrefixDraft(e.target.value)}
                            onBlur={() => {
                              if (
                                cfPrefixDraft.trim() !== deriveCfPrefix(state.settings)
                              ) {
                                void commitCfPrefix();
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.currentTarget.blur();
                            }}
                          />
                          {state.settings.cfAuthZoneName && (
                            <span className="font-mono text-[13.5px] text-muted-foreground">
                              .{state.settings.cfAuthZoneName}
                            </span>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="h-8 shrink-0"
                            onClick={() => void randomizeCfPrefix()}
                          >
                            随机
                          </Button>
                        </div>
                      </div>
                      {!state.settings.cfAuthZoneName && (
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-[13.5px] text-muted-foreground">
                            或手动填写完整域名
                          </span>
                          <Input
                            type="text"
                            className="h-8 w-[220px] font-mono text-[13.5px]"
                            placeholder="mcp.你的域名.com"
                            value={cfHostDraft}
                            onChange={(e) => setCfHostDraft(e.target.value)}
                            onBlur={() => {
                              if (cfHostDraft.trim() !== (state.settings.cfAuthHostname || "")) {
                                void updateSetting({ cfAuthHostname: cfHostDraft.trim() });
                                pushToast("绑定域名已保存");
                              }
                            }}
                          />
                        </div>
                      )}
                    </div>
                    <div className="flex min-h-12 items-center justify-between gap-3 py-2.5">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[14px] text-foreground">自动检查并静默更新</span>
                        <span className="text-[13px] text-muted-foreground">
                          关闭后不再后台检查更新，仅在点击「检查更新」时执行
                        </span>
                      </div>
                      <Switch
                        checked={state.settings.autoUpdate !== false}
                        onCheckedChange={(checked) => {
                          void updateSetting({ autoUpdate: checked });
                          pushToast(checked ? "已开启自动检查与静默更新" : "已禁用自动更新");
                        }}
                      />
                    </div>
                    <div className="flex h-12 items-center justify-between">
                      <span className="text-[14px] text-foreground">启动时自动建立连接</span>
                      <Switch
                        checked={Boolean(state.settings.autoConnect)}
                        onCheckedChange={(checked) => updateSetting({ autoConnect: checked })}
                      />
                    </div>
                    <div className="flex h-12 items-center justify-between">
                      <span className="text-[14px] text-foreground">登录系统时开机自启</span>
                      <Switch
                        checked={Boolean(state.settings.launchAtStartup)}
                        onCheckedChange={(checked) => updateSetting({ launchAtStartup: checked })}
                      />
                    </div>
                    <div className="flex h-12 items-center justify-between">
                      <span className="text-[14px] text-foreground">启动时静默驻留托盘</span>
                      <Switch
                        checked={Boolean(state.settings.silentStartup)}
                        onCheckedChange={(checked) => updateSetting({ silentStartup: checked })}
                      />
                    </div>
                    <div className="flex h-12 items-center justify-between">
                      <span className="text-[14px] text-foreground">关闭窗口进入轻量模式</span>
                      <Switch
                        checked={state.settings.lightweightModeOnClose !== false}
                        onCheckedChange={(checked) =>
                          updateSetting({ lightweightModeOnClose: checked })
                        }
                      />
                    </div>
                    <div className="flex h-12 items-center justify-between">
                      <span className="text-[14px] text-foreground">界面外观</span>
                      <div className="inline-flex rounded-[3px] border border-border bg-muted/40 p-0.5">
                        {[
                          { id: "auto", label: UI_COPY.theme.auto },
                          { id: "light", label: UI_COPY.theme.light },
                          { id: "dark", label: UI_COPY.theme.dark },
                        ].map((t) => (
                          <Button
                            key={t.id}
                            type="button"
                            variant={state.settings.theme === t.id ? "default" : "ghost"}
                            size="xs"
                            onClick={() => updateSetting({ theme: t.id })}
                          >
                            {t.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="hg-panel flex flex-col divide-y divide-border rounded-[3px] px-4">
                    <div className="flex flex-col gap-2 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-baseline gap-2.5">
                          <span className="text-[14px] font-medium text-foreground">
                            关于与联系
                          </span>
                          <span className="font-mono text-[13px] text-muted-foreground">
                            Tong Li (QuietPhoenix) · MIT
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="gap-1 text-muted-foreground hover:text-foreground"
                            onClick={() =>
                              api.invoke("openExternalUrl", {
                                url: "https://www.quietphoenix.top",
                              })
                            }
                          >
                            <span>个人博客</span>
                            <ArrowUpRight size={13} strokeWidth={2} />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="gap-1 text-muted-foreground hover:text-foreground"
                            onClick={() =>
                              api.invoke("openExternalUrl", {
                                url: "https://github.com/ssesweb",
                              })
                            }
                          >
                            <span>GitHub</span>
                            <ArrowUpRight size={13} strokeWidth={2} />
                          </Button>
                        </div>
                      </div>
                      <p className="text-[13.5px] leading-relaxed text-muted-foreground">
                        由 Tong Li 独立设计与维护。定制开发、企业接入、技术交流或团队机会，欢迎直接联系或进群沟通。
                      </p>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">QQ 交流群</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[13.5px] text-muted-foreground">
                          {AUTHOR_QQ_GROUP}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => setManualCommunityOpen(true)}
                        >
                          扫码进群
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={async () => {
                            await api.invoke("copyText", { text: AUTHOR_QQ_GROUP });
                            pushToast(`已复制 QQ 群号: ${AUTHOR_QQ_GROUP}`);
                          }}
                        >
                          复制
                        </Button>
                      </div>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">作者微信</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[13.5px] text-muted-foreground">
                          {AUTHOR_WECHAT}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={async () => {
                            await api.invoke("copyText", { text: AUTHOR_WECHAT });
                            pushToast(`已复制微信号: ${AUTHOR_WECHAT}`);
                          }}
                        >
                          复制
                        </Button>
                      </div>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">联系邮箱</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[13.5px] text-muted-foreground">
                          {getAuthorEmail()}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={async () => {
                            await api.invoke("copyText", { text: getAuthorEmail() });
                            pushToast("已复制联系邮箱");
                          }}
                        >
                          复制
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="hg-panel flex flex-col divide-y divide-border rounded-[3px] px-4">
                    <div className="flex h-12 items-center justify-between gap-3">
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-[14px] font-medium text-foreground">
                          自定义服务器通道
                        </span>
                        <span className="text-[13px] text-muted-foreground">
                          {state.settings.frpConfigured ? "已配置" : "未配置"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={frpTesting}
                          onClick={async () => {
                            setFrpTesting(true);
                            try {
                              const res = await api.invoke("testFrpConnection", {
                                serverAddr: frpDraft.frpServerAddr.trim(),
                                serverPort: parseInt(frpDraft.frpServerPort, 10) || 7000,
                              });
                              if (res?.ok) {
                                pushToast(`服务器连通正常 (${res.latencyMs}ms)`);
                              } else {
                                pushToast(res?.error || "服务器无法连通", true);
                              }
                            } catch (err) {
                              pushToast(err.message || String(err), true);
                            } finally {
                              setFrpTesting(false);
                            }
                          }}
                        >
                          {frpTesting ? "测试中..." : "测试连通"}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={async () => {
                            try {
                              const found = await api.invoke("importFrpConfigFile");
                              await applyImportedFrp(found);
                            } catch (err) {
                              pushToast(err.message || String(err), true);
                            }
                          }}
                        >
                          导入配置
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={async () => {
                            try {
                              const found = await api.invoke("importLocalFrpcConfig");
                              await applyImportedFrp(found, "已导入本机配置");
                            } catch (err) {
                              pushToast(err.message || String(err), true);
                            }
                          }}
                        >
                          读取本机配置
                        </Button>
                      </div>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">服务器地址与端口</span>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="text"
                          className="h-8 w-[172px] font-mono text-[13.5px]"
                          placeholder="frp.example.com"
                          value={frpDraft.frpServerAddr}
                          onChange={(e) =>
                            setFrpDraft((p) => ({ ...p, frpServerAddr: e.target.value }))
                          }
                          onBlur={() => {
                            const v = frpDraft.frpServerAddr.trim();
                            if (v !== (state.settings.frpServerAddr || "")) {
                              void updateSetting({ frpServerAddr: v });
                              pushToast("服务器地址已保存");
                            }
                          }}
                        />
                        <Input
                          type="text"
                          className="h-8 w-[72px] font-mono text-[13.5px]"
                          placeholder="7000"
                          value={frpDraft.frpServerPort}
                          onChange={(e) =>
                            setFrpDraft((p) => ({ ...p, frpServerPort: e.target.value }))
                          }
                          onBlur={() => {
                            const n = parseInt(frpDraft.frpServerPort, 10) || 7000;
                            if (n !== (state.settings.frpServerPort || 7000)) {
                              void updateSetting({ frpServerPort: n });
                              pushToast("端口已保存");
                            }
                          }}
                        />
                      </div>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">服务器连接令牌</span>
                      <div className="relative flex items-center">
                        <Input
                          type={showFrpToken ? "text" : "password"}
                          className={`h-8 w-[248px] pr-8 text-[13.5px] ${
                            showFrpToken ? "font-mono" : "font-sans tracking-wider"
                          }`}
                          placeholder="留空表示无需令牌"
                          value={frpDraft.frpAuthToken}
                          onChange={(e) =>
                            setFrpDraft((p) => ({ ...p, frpAuthToken: e.target.value }))
                          }
                          onBlur={() => {
                            const v = frpDraft.frpAuthToken.trim();
                            if (v !== (state.settings.frpAuthToken || "")) {
                              void updateSetting({ frpAuthToken: v });
                              pushToast("连接令牌已保存");
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                          aria-label={showFrpToken ? "隐藏令牌" : "显示令牌"}
                          onClick={() => setShowFrpToken((v) => !v)}
                        >
                          {showFrpToken ? (
                            <Eye size={14} strokeWidth={1.8} />
                          ) : (
                            <EyeOff size={14} strokeWidth={1.8} />
                          )}
                        </button>
                      </div>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">映射协议与端口</span>
                      <div className="flex items-center gap-1.5">
                        <div className="inline-flex rounded-[3px] border border-border bg-muted/40 p-0.5">
                          {[
                            { id: "http", label: "HTTP" },
                            { id: "tcp", label: "TCP" },
                          ].map((m) => (
                            <Button
                              key={m.id}
                              type="button"
                              variant={frpDraft.frpProxyType === m.id ? "default" : "ghost"}
                              size="xs"
                              onClick={() => {
                                setFrpDraft((p) => ({ ...p, frpProxyType: m.id }));
                                void updateSetting({ frpProxyType: m.id });
                              }}
                            >
                              {m.label}
                            </Button>
                          ))}
                        </div>
                        {frpDraft.frpProxyType === "tcp" ? (
                          <Input
                            type="text"
                            className="h-8 w-[148px] font-mono text-[13.5px]"
                            placeholder="远端端口 如 18787"
                            value={frpDraft.frpRemotePort}
                            onChange={(e) =>
                              setFrpDraft((p) => ({ ...p, frpRemotePort: e.target.value }))
                            }
                            onBlur={() => {
                              const v = frpDraft.frpRemotePort.trim();
                              if (v !== (state.settings.frpRemotePort || "")) {
                                void updateSetting({ frpRemotePort: v });
                                pushToast("远端端口已保存");
                              }
                            }}
                          />
                        ) : (
                          <Input
                            type="text"
                            className="h-8 w-[148px] font-mono text-[13.5px]"
                            placeholder="绑定域名或子域"
                            value={frpDraft.frpCustomDomain}
                            onChange={(e) =>
                              setFrpDraft((p) => ({ ...p, frpCustomDomain: e.target.value }))
                            }
                            onBlur={() => {
                              const v = frpDraft.frpCustomDomain.trim();
                              if (v !== (state.settings.frpCustomDomain || "")) {
                                void updateSetting({ frpCustomDomain: v });
                                pushToast("代理域名已保存");
                              }
                            }}
                          />
                        )}
                      </div>
                    </div>
                    <div className="flex h-12 items-center justify-between gap-3">
                      <span className="text-[14px] text-foreground">外部访问地址</span>
                      <Input
                        type="text"
                        className="h-8 w-[248px] font-mono text-[13.5px]"
                        placeholder="https://mcp.example.com"
                        value={frpDraft.frpPublicUrl}
                        onChange={(e) =>
                          setFrpDraft((p) => ({ ...p, frpPublicUrl: e.target.value }))
                        }
                        onBlur={() => {
                          const v = frpDraft.frpPublicUrl.trim();
                          if (v !== (state.settings.frpPublicUrl || "")) {
                            void updateSetting({ frpPublicUrl: v });
                            pushToast("外部访问地址已保存");
                          }
                        }}
                      />
                    </div>
                  </div>
                </motion.section>
              )}
            </AnimatePresence>
          </div>

          <footer className="flex h-6 shrink-0 items-center justify-between border-t border-border bg-card/65 px-3.5 font-mono text-[13px] text-muted-foreground">
            <span ref={coordRef}>X:000 Y:000 // MCP.LOCAL</span>
            <span>
              v{state.updateInfo?.currentVersion || "0.1.1"} · {state.allowedRoots.length} ROOTS
            </span>
          </footer>
        </main>
      </div>

      {/* Remote Web Cockpit QR Modal */}
      <AnimatePresence>
        {remoteQrOpen && state.webUiUrl && (
          <motion.div
            key="remote-qr-backdrop"
            className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => setRemoteQrOpen(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label={UI_COPY.remoteModal.title}
              className="w-full max-w-[496px] overflow-hidden rounded-[3px] border border-border bg-popover text-popover-foreground shadow-[0_24px_64px_-16px_rgba(0,0,0,0.72)]"
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.15 }}
              onClick={(e) => e.stopPropagation()}
            >
              <span className="block h-[2px] w-full bg-[#e0ac42] dark:bg-[#dfb053]" />
              <div className="hg-hatch flex items-center justify-between border-b border-border px-5 py-3">
                <div className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[13px] text-muted-foreground">
                    [ {UI_COPY.remoteModal.tag} ]
                  </span>
                  <span className="text-[16px] font-semibold text-foreground">
                    {UI_COPY.remoteModal.title}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={UI_COPY.remoteModal.close}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  onClick={() => setRemoteQrOpen(false)}
                >
                  <X size={15} strokeWidth={1.9} />
                </button>
              </div>

              <div className="flex items-center gap-5 p-5">
                <div className="shrink-0 rounded-[3px] border border-border bg-white p-2 shadow-sm">
                  {remoteQrDataUri && (
                    <img
                      src={remoteQrDataUri}
                      alt="远程工作台二维码"
                      className="block size-[168px] select-none"
                      draggable={false}
                    />
                  )}
                </div>

                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <p className="text-[14px] leading-relaxed text-muted-foreground">
                    {local ? UI_COPY.remoteModal.hintLocal : UI_COPY.remoteModal.hintTunnel}
                  </p>
                  <div className="rounded-[3px] border border-border bg-muted/45 px-3 py-2 font-mono text-[13px] break-all text-foreground select-text">
                    {state.webUiUrlMasked || state.webUiUrl}
                  </div>
                  <div className="flex items-center gap-2 pt-0.5">
                    <Button
                      type="button"
                      size="sm"
                      className="hg-accent-chip flex-1 font-semibold hover:opacity-90"
                      onClick={async () => {
                        await api.invoke("copyText", { text: state.webUiUrl });
                        setCopiedUiFlag(true);
                        pushToast(UI_COPY.remoteModal.copiedLink);
                        setTimeout(() => setCopiedUiFlag(false), 1600);
                      }}
                    >
                      {copiedUiFlag ? UI_COPY.remoteModal.copiedLink : UI_COPY.remoteModal.copyLink}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        api.invoke("openExternalUrl", { url: state.webUiUrl })
                      }
                    >
                      {UI_COPY.remoteModal.openBrowser}
                    </Button>
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Community Group QR Modal */}
      <AnimatePresence>
        {(manualCommunityOpen || state.communityPrompt?.shouldShow) && (
          <motion.div
            key="community-modal-backdrop"
            className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={async () => {
              if (manualCommunityOpen) {
                setManualCommunityOpen(false);
              } else {
                const next = await api.invoke("respondCommunityPrompt", { action: "snooze" });
                if (next) setState(next);
              }
            }}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="加入本地智控交流群"
              className="w-full max-w-[512px] overflow-hidden rounded-[3px] border border-border bg-popover text-popover-foreground shadow-[0_24px_64px_-16px_rgba(0,0,0,0.65)]"
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
            >
              <span className="block h-[2px] w-full bg-[#e0ac42] dark:bg-[#dfb053]" />
              <div className="hg-hatch flex items-center justify-between border-b border-border px-5 py-3">
                <div className="flex items-baseline gap-2.5">
                  <span className="font-mono text-[13px] text-muted-foreground">
                    [ COMMUNITY ]
                  </span>
                  <span className="text-[15px] font-semibold text-foreground">
                    本地智控 · 交流群与作者联系
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="关闭"
                  title={manualCommunityOpen ? "关闭" : "本次忽略（3 天后再提醒）"}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  onClick={async () => {
                    if (manualCommunityOpen) {
                      setManualCommunityOpen(false);
                    } else {
                      const next = await api.invoke("respondCommunityPrompt", { action: "snooze" });
                      if (next) setState(next);
                    }
                  }}
                >
                  <X size={15} strokeWidth={1.9} />
                </button>
              </div>

              <div className="flex items-center gap-5 p-5">
                <div className="flex shrink-0 flex-col items-center gap-2">
                  <div className="overflow-hidden rounded-[3px] border border-border bg-[#22211e] p-1.5 shadow-sm">
                    <img
                      src={qqGroupQr}
                      alt="本地智控 QQ 交流群二维码"
                      className="block size-[152px] select-none object-cover"
                      draggable={false}
                    />
                  </div>
                  <span className="text-[13px] text-muted-foreground">手机 QQ 扫码进群</span>
                </div>

                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <div>
                    <div className="text-[15px] font-semibold tracking-tight text-foreground">
                      {state.communityPrompt?.totalToolCalls > 0 ? (
                        <>
                          已为你完成{" "}
                          <span className="font-mono text-[#b8821e] dark:text-[#dfb053]">
                            {state.communityPrompt.totalToolCalls.toLocaleString()}
                          </span>{" "}
                          次本地调用
                        </>
                      ) : (
                        "欢迎使用本地智控"
                      )}
                    </div>
                    <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted-foreground">
                      交流用法、反馈问题、提新功能，或有定制开发与团队机会，欢迎扫码进群或直接联系作者。
                    </p>
                  </div>

                  <div className="divide-y divide-border rounded-[3px] border border-border bg-muted/25 px-3 text-[13.5px]">
                    <div className="flex h-9 items-center justify-between gap-2">
                      <span className="text-muted-foreground">QQ 群</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium text-foreground">
                          {state.communityPrompt?.qqGroup || AUTHOR_QQ_GROUP}
                        </span>
                        <button
                          type="button"
                          className="cursor-pointer text-[13px] text-muted-foreground hover:text-foreground"
                          onClick={async () => {
                            const grp = state.communityPrompt?.qqGroup || AUTHOR_QQ_GROUP;
                            await api.invoke("copyText", { text: grp });
                            pushToast(`已复制 QQ 群号: ${grp}`);
                          }}
                        >
                          复制
                        </button>
                      </div>
                    </div>
                    <div className="flex h-9 items-center justify-between gap-2">
                      <span className="text-muted-foreground">微信</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium text-foreground">
                          {AUTHOR_WECHAT}
                        </span>
                        <button
                          type="button"
                          className="cursor-pointer text-[13px] text-muted-foreground hover:text-foreground"
                          onClick={async () => {
                            await api.invoke("copyText", { text: AUTHOR_WECHAT });
                            pushToast(`已复制微信号: ${AUTHOR_WECHAT}`);
                          }}
                        >
                          复制
                        </button>
                      </div>
                    </div>
                    <div className="flex h-9 items-center justify-between gap-2">
                      <span className="text-muted-foreground">作者</span>
                      <span className="truncate font-mono text-[13px] text-foreground">
                        Tong Li (QuietPhoenix)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-border bg-muted/25 px-5 py-3">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={async () => {
                      const grp = state.communityPrompt?.qqGroup || AUTHOR_QQ_GROUP;
                      await api.invoke("copyText", { text: grp });
                      pushToast(`已复制 QQ 群号: ${grp}`);
                      if (manualCommunityOpen) {
                        setManualCommunityOpen(false);
                      } else {
                        const next = await api.invoke("respondCommunityPrompt", {
                          action: "snooze",
                        });
                        if (next) setState(next);
                      }
                    }}
                  >
                    复制 QQ 群号
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      setManualCommunityOpen(false);
                      setView("settings");
                      if (state.communityPrompt?.shouldShow) {
                        const next = await api.invoke("respondCommunityPrompt", {
                          action: "snooze",
                        });
                        if (next) setState(next);
                      }
                    }}
                  >
                    更多联系方式
                  </Button>
                </div>
                {manualCommunityOpen ? (
                  <button
                    type="button"
                    className="cursor-pointer text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
                    onClick={() => setManualCommunityOpen(false)}
                  >
                    关闭
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cursor-pointer text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
                    onClick={async () => {
                      const next = await api.invoke("respondCommunityPrompt", {
                        action: "dismiss",
                      });
                      if (next) setState(next);
                      pushToast("已关闭提示，随时可在「系统设置」扫码进群");
                    }}
                  >
                    已加群 / 不再提示
                  </button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        className="pointer-events-none fixed right-4 bottom-5 z-50 flex flex-col items-end gap-2"
        aria-live="polite"
      >
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              className={`rounded-[3px] border px-3.5 py-2 text-[13.5px] font-medium shadow-md ${
                t.isError
                  ? "border-destructive bg-destructive text-white"
                  : "border-[#e0ac42] bg-card text-foreground dark:border-[#dfb053] dark:bg-[#1d1b18] dark:text-[#f2efe9]"
              }`}
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 10 }}
              transition={{ duration: 0.14 }}
            >
              {t.message}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
