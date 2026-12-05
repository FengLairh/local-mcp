import React, { useEffect, useRef, useState } from "react";
import { Minus, Square, X } from "lucide-react";

const api = window.mcpDesktop;
const pages = ["01 接入", "02 权限", "03 工作区", "04 智能体", "05 技能", "06 日志", "07 引导"];
const names = {
  antigravity: "Antigravity",
  codex: "Codex",
  claude: "Claude Code",
  gemini: "Gemini",
  dsh: "DSH",
  workbuddy: "WorkBuddy",
};

function getPermDefs(platform) {
  const list = [
    { key: "ALLOW_WRITES", title: "文件写入", code: "FS.WRITE" },
    { key: "ALLOW_SHELL", title: "命令执行", code: "SH.EXEC" },
    { key: "ALLOW_SCREENSHOT", title: "屏幕截图", code: "UI.CAP" },
    { key: "ALLOW_OPEN", title: "打开应用与链接", code: "OS.OPEN" },
  ];
  list.push(
    platform === "darwin"
      ? { key: "ALLOW_APPLESCRIPT", title: "AppleScript 自动化", code: "OS.AS" }
      : { key: "ALLOW_GUI", title: "键鼠控制", code: "UI.HID" },
  );
  list.push({ key: "ALLOW_AGENTS", title: "智能体调度与通知", code: "AG.HUB" });
  return list;
}

const GUIDE_QUICK_CHIPS = [
  { label: "+ 中文回复", text: "- 默认使用简洁中文回复，先给结论再给步骤。" },
  { label: "+ 修改前先确认", text: "- 修改或覆盖本地文件前，先说明改动范围。" },
  { label: "+ 删除仅移回收站", text: "- 删除文件时优先移动到回收站，避免直接永久删除。" },
  { label: "+ 优先复用本地 Skills", text: "- 执行复杂任务前，优先检索并复用本机已安装的 Skills。" },
  { label: "+ 禁止回显密钥", text: "- 读取配置文件或日志时，禁止回显任何密钥、密码或 Token。" },
];

export default function App() {
  const [page, setPage] = useState(0);
  const [state, setState] = useState(null);
  const [library, setLibrary] = useState(null);
  const [targets, setTargets] = useState([]);
  const [guide, setGuide] = useState("");
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [records, setRecords] = useState([]);
  const [filter, setFilter] = useState("全部");
  const timer = useRef();
  const scan = async () => setLibrary(await api.invoke("discoverLocalTools"));
  const loadLogs = async () => setRecords((await api.invoke("getLogs")).records);
  useEffect(() => {
    const off = api.onState(setState);
    api
      .invoke("getState")
      .then(setState)
      .catch((e) => setError(e.message));
    api
      .invoke("getGuide")
      .then((r) => setGuide(r.content))
      .catch((e) => setError(e.message));
    return () => {
      off();
      clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    setError("");
    if (page === 3 || page === 4) scan().catch((e) => setError(e.message));
    if (page === 5) {
      const refresh = () => loadLogs().catch((e) => setError(e.message));
      refresh();
      return api.onAuditEvent(refresh);
    }
  }, [page]);
  async function act(work) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function button(label, work, primary = false, disabled = false) {
    return (
      <button className={primary ? "primary" : ""} disabled={disabled || busy} onClick={() => act(work)}>
        {label}
      </button>
    );
  }
  const running = state?.phase === "connected";
  const pending = ["connecting", "disconnecting"].includes(state?.phase);
  const local = state?.settings.connectionMode === "local";
  const visible = records.filter(
    (r) =>
      filter === "全部" ||
      (filter === "报错"
        ? r.level === "error"
        : (r.tool || "").startsWith("agent_") || /\[agent_/.test(r.message)),
  );
  const changeRoots = (roots) => api.invoke("setWorkspaceRoots", { roots });
  const changeDir = async (reset) => {
    await api.invoke("setPrimarySkillDir", { reset });
    await scan();
  };
  function editGuide(text) {
    setGuide(text);
    setSaved(false);
  }
  return (
    <div className="shell">
      <header className={state?.platform === "darwin" ? "mac" : ""}>
        <strong>LocalMCP</strong>
        {state?.platform !== "darwin" && (
          <div className="window">
            {[
              [Minus, "winMinimize", "最小化"],
              [Square, "winToggleMaximize", "最大化"],
              [X, "winClose", "关闭"],
            ].map(([Icon, action, label]) => (
              <button key={action} aria-label={label} onClick={() => api.invoke(action)}>
                <Icon size={14} />
              </button>
            ))}
          </div>
        )}
      </header>
      <nav>
        {pages.map((label, i) => (
          <button key={label} aria-current={page === i ? "page" : undefined} onClick={() => setPage(i)}>
            {label}
          </button>
        ))}
      </nav>
      <main key={page}>
        <h1>{pages[page].slice(3)}</h1>
        {error && <p role="alert">{error}</p>}
        {state && (
          <>
            {page === 0 && (
              <>
                <section className="choices">
                  {["local", "tunnel"].map((mode, i) => (
                    <label key={mode}>
                      <input
                        type="radio"
                        name="mode"
                        checked={state.settings.connectionMode === mode}
                        disabled={busy || running || pending}
                        onChange={() =>
                          act(() => api.invoke("updateDesktopSettings", { connectionMode: mode }))
                        }
                      />
                      {["仅本机", "公网隧道"][i]}
                    </label>
                  ))}
                </section>
                {local && <p>仅监听 127.0.0.1，免鉴权</p>}
                <section className="row">
                  <span className={running ? "on" : ""}>
                    {pending ? "连接中" : running ? "运行中" : "已停止"}
                  </span>
                  {button(
                    running ? "停止服务" : "启动服务",
                    () => api.invoke(running ? "stopSession" : "startSession"),
                    true,
                    pending,
                  )}
                </section>
                {state.errorMessage && <p role="alert">{state.errorMessage}</p>}
                <div className="address">
                  <input readOnly aria-label="复制地址" value={state.connectorUrlMasked || ""} />
                  {button(
                    copied ? "已复制" : "复制地址",
                    async () => {
                      await api.invoke("copyConnectorUrl");
                      clearTimeout(timer.current);
                      setCopied(true);
                      timer.current = setTimeout(() => setCopied(false), 1500);
                    },
                    false,
                    !running,
                  )}
                </div>
                {!local &&
                  button(
                    "更换密钥",
                    () => api.invoke("updateDesktopSettings", { randomizeSecretKey: true }),
                    false,
                    running || pending,
                  )}
              </>
            )}
            {page === 1 &&
              getPermDefs(state.platform).map(({ key, title, code }) => (
                <label className="row" key={key}>
                  <span>{title}</span>
                  <small>{code}</small>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!!state.permissions[key]}
                    disabled={busy}
                    onChange={(e) =>
                      act(() => api.invoke("updatePermission", { key, enabled: e.target.checked }))
                    }
                  />
                </label>
              ))}
            {page === 2 && (
              <>
                {button(
                  "添加目录",
                  async () => {
                    const r = await api.invoke("pickDirectory");
                    if (r.path) await changeRoots([...state.allowedRoots, r.path]);
                  },
                  true,
                )}
                {!state.allowedRoots.length && <p>未添加工作区</p>}
                {state.allowedRoots.map((dir) => (
                  <div className="row" key={dir}>
                    <code>{dir}</code>
                    {button("移除", () =>
                      changeRoots(state.allowedRoots.filter((item) => item !== dir)),
                    )}
                  </div>
                ))}
              </>
            )}
            {page === 3 && (
              <>
                <section>
                  <div className="heading">
                    <h2>已发现智能体</h2>
                    {button("重新扫描", scan)}
                  </div>
                  {library?.agents.map((a) => (
                    <div className="row" key={a.engine}>
                      <span>{names[a.engine]}</span>
                      <small className={a.running ? "on" : ""}>
                        {a.running ? "在线" : a.installed ? "已安装" : "未检测"}
                      </small>
                    </div>
                  ))}
                </section>
                <section>
                  <h2>跨智能体协作（localmcp-mesh）</h2>
                  <div className="choices">
                    <label>
                      <input type="checkbox" checked disabled />
                      主目录（默认）
                    </label>
                    {["claude", "workbuddy", "dsh"].map((id) => (
                      <label key={id}>
                        <input
                          type="checkbox"
                          disabled={busy || library?.installed}
                          checked={
                            library?.installed
                              ? library.directories.some(
                                  (d) =>
                                    d.id === id && (d.linked || d.path === library.activeDirectory.path),
                                )
                              : targets.includes(id)
                          }
                          onChange={(e) =>
                            setTargets(
                              e.target.checked ? [...targets, id] : targets.filter((t) => t !== id),
                            )
                          }
                        />
                        {names[id]}
                      </label>
                    ))}
                  </div>
                  {button(
                    library?.installed ? "一键卸载" : "一键写入",
                    async () => {
                      await api.invoke(library.installed ? "uninstallMesh" : "installMesh", { targets });
                      await scan();
                    },
                    true,
                    !library,
                  )}
                </section>
              </>
            )}
            {page === 4 && library && (
              <>
                <section>
                  <h2>主目录</h2>
                  <code>{library.activeDirectory.path}</code>
                  <div className="actions">
                    {button("更改目录", () => changeDir(false))}
                    {button("恢复默认", () => changeDir(true))}
                  </div>
                </section>
                <section>
                  <h2>目录软链</h2>
                  {library.directories.map((d) => (
                    <div className="row" key={d.id}>
                      <code>{d.path}</code>
                      <small>{d.skillCount}</small>
                      <span>{d.linked ? "已链接" : "未链接"}</span>
                    </div>
                  ))}
                </section>
                <section>
                  <h2>已识别技能（{library.skills.length}）</h2>
                  {library.skills.map((s) => (
                    <div key={s.name} className="skill">
                      <b>{s.name}</b>
                      <p title={s.description}>{s.description}</p>
                    </div>
                  ))}
                </section>
              </>
            )}
            {page === 5 && (
              <>
                <div className="heading">
                  <select aria-label="日志" value={filter} onChange={(e) => setFilter(e.target.value)}>
                    {["全部", "报错", "智能体"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                  <div>
                    {button("清空", async () => {
                      await api.invoke("clearLogs");
                      await loadLogs();
                    })}
                    {button("打开日志文件", () => api.invoke("openAuditFile"))}
                  </div>
                </div>
                {!visible.length && <p>暂无调用记录</p>}
                {visible.map((r) => (
                  <div className="row" key={r.id}>
                    <small>{r.time}</small>
                    <span>{r.message}</span>
                  </div>
                ))}
              </>
            )}
            {page === 6 && (
              <>
                <textarea value={guide} aria-label="GUIDE" onChange={(e) => editGuide(e.target.value)} />
                <div className="actions">
                  {GUIDE_QUICK_CHIPS.map((c) => (
                    <button
                      key={c.label}
                      onClick={() => editGuide([guide.trimEnd(), c.text].filter(Boolean).join("\n"))}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                {button(
                  saved ? "已保存" : "保存",
                  async () => {
                    await api.invoke("saveGuide", { content: guide });
                    setSaved(true);
                  },
                  true,
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
