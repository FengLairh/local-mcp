import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { AgentStore, DEFAULT_TASK_TTL_MS, TERMINAL_TASK_STATUSES } from "./store.js";
import {
  createOrRegisterAgentProject,
  discoverAgentProjects,
  normalizeProjectPathKey,
  resolveProjectTarget,
} from "./projects.js";
import { createDefaultProviders, isPidAlive, isUuid } from "./providers.js";
import {
  applyAvailabilityToProbe,
  createStructuredError,
  evaluateEngineAvailability,
  findExecutableOnPath,
} from "./availability.js";
import {
  scanAntigravitySessions,
  scanClaudeSessions,
  scanCodexSessions,
  scanDshSessions,
  scanGeminiSessions,
  scanOpenCodeSessions,
  scanWorkBuddySessions,
  scanZCodeSessions,
} from "../ui/sessions.js";

const ENGINE_ALIASES = new Map([
  ["ag", "antigravity"],
  ["antigravity", "antigravity"],
  ["codex", "codex"],
  ["claude", "claude"],
  ["gemini", "gemini"],
  ["opencode", "opencode"],
  ["dsh", "dsh"],
  ["workbuddy", "workbuddy"],
  ["codebuddy", "workbuddy"],
  ["cbc", "workbuddy"],
  ["cursor", "cursor"],
  ["windsurf", "windsurf"],
  ["zcode", "zcode"],
]);

const ENGINE_NAMES = new Set(ENGINE_ALIASES.values());

export function normalizeEngineName(raw) {
  const key = String(raw || "").trim().toLowerCase();
  return ENGINE_ALIASES.get(key) || key;
}

export function parseEngineSessionTarget(rawTarget) {
  const text = String(rawTarget || "").trim();
  const idx = text.indexOf(":");
  if (idx <= 0) return null;
  const prefix = text.slice(0, idx).trim().toLowerCase();
  const sessionId = text.slice(idx + 1).trim();
  const canonical = ENGINE_ALIASES.get(prefix);
  if (!canonical || !sessionId) return null;
  return { engine: canonical, sessionId };
}

function resolveCallerOrigin({ from_agent = "", from_session = "", reply_to = "" } = {}, caller = null) {
  const rawFrom = String(from_agent || "").trim();
  const rawSession = String(from_session || "").trim();
  const rawReplyTo = String(reply_to || "").trim();
  const callerId = String(caller?.id || "").trim();
  const callerSession = String(caller?.sessionId || "").trim();
  const resolvedFromAgent = rawFrom || callerId;
  const resolvedFromSession = rawSession || callerSession;
  const resolvedSender =
    resolvedFromAgent && resolvedFromSession && !resolvedFromAgent.includes(resolvedFromSession)
      ? `${resolvedFromAgent} (session: ${resolvedFromSession})`
      : resolvedFromAgent || resolvedFromSession;
  return {
    resolvedFromAgent,
    resolvedFromSession,
    resolvedSender,
    resolvedReplyTo: rawReplyTo,
  };
}

function formatTaskDeliveryHeader(taskId, sender, replyTo) {
  return `[Task ${taskId}${sender ? ` | from: ${sender}` : ""}${replyTo ? ` | reply_to: ${replyTo}` : ""}]`;
}

export class AgentHub {
  constructor({ baseDir, resolveAllowedCwd, defaultCwd, getAllowedRoots, audit, providers, homeDir } = {}) {
    this.store = new AgentStore(baseDir);
    this.providers = providers || createDefaultProviders();
    this.resolveAllowedCwd = resolveAllowedCwd || (async (p) => p || defaultCwd || process.cwd());
    this.defaultCwd = defaultCwd || process.cwd();
    this.getAllowedRoots =
      typeof getAllowedRoots === "function" ? getAllowedRoots : () => (this.defaultCwd ? [this.defaultCwd] : []);
    this.homeDir = homeDir || os.homedir();
    this.audit = audit || (async () => {});
    this.events = new EventEmitter();
    this.events.setMaxListeners(50);
    this._probeCache = { at: 0, value: null };
    this.reconcileStaleTasks();
  }

  emitChange(payload = { type: "sessions_updated" }) {
    this.events.emit("change", { ...payload, time: new Date().toISOString() });
  }

  reconcileStaleTasks() {
    const working = this.store.listTasks({ limit: 100, status: "working" });
    for (const task of working) {
      if (task.engine !== "antigravity" && task.engine !== "custom" && task.pid && !isPidAlive(task.pid)) {
        this.store.updateTask(task.taskId, {
          status: "failed",
          statusMessage: "Task process no longer running after server restart",
          pid: null,
          error: { code: -32000, message: "Background CLI process terminated while server was offline." },
        });
      }
    }
  }

  _withPiggyback(payload, fromAgent, skipPiggyback = false) {
    if (!fromAgent) return payload;
    this.store.touchAgent(fromAgent);
    if (skipPiggyback) return payload;
    const inbox = this.store.getUnreadSummary(fromAgent);
    if (!inbox) return payload;
    return { ...payload, inboxPiggyback: inbox };
  }

  probeEngines({ force = false } = {}) {
    const now = Date.now();
    if (!force && this._probeCache.value && now - this._probeCache.at < 5000) {
      return this._probeCache.value;
    }
    const out = [];
    for (const provider of this.providers.values()) {
      const raw = provider.probe();
      if (raw && (raw.issue !== undefined || raw.nextStep !== undefined)) {
        out.push(
          applyAvailabilityToProbe(raw, {
            issue: raw.issue ?? null,
            nextStep: raw.nextStep ?? "",
          })
        );
      } else if (raw) {
        const binName =
          raw.engine === "antigravity"
            ? ["agy"]
            : raw.engine === "workbuddy"
            ? ["codebuddy", "cbc", "workbuddy"]
            : [raw.engine];
        const onPath = raw.executable ? Boolean(findExecutableOnPath(binName)) : true;
        const availability = evaluateEngineAvailability(raw, {
          onPath,
          cliEntry: raw.executable || "",
          home: this.homeDir,
          skipLiveAuthCommand: true,
        });
        out.push(applyAvailabilityToProbe(raw, availability));
      }
    }
    this._probeCache = { at: now, value: out };
    return out;
  }

  pickAutoEngine() {
    const probes = this.probeEngines();
    const ready = probes.find((p) => p.available);
    return ready ? ready.engine : "";
  }

  async listAgents({ from_agent, engine, project, include_sessions = true, limit = 12 } = {}, { caller = null } = {}) {
    const { resolvedFromAgent } = resolveCallerOrigin({ from_agent }, caller);
    const refreshJobs = [];
    for (const provider of this.providers.values()) {
      if (typeof provider.refreshProbe === "function") {
        refreshJobs.push(provider.refreshProbe().catch(() => {}));
      }
    }
    if (refreshJobs.length > 0) {
      await Promise.all(refreshJobs);
    }

    const engines = this.probeEngines({ force: refreshJobs.length > 0 });
    const probeMap = new Map(engines.map((p) => [p.engine, p]));
    const filterEngine = engine ? normalizeEngineName(engine) : "";
    const registered = this.store.listRegistered({ engine: filterEngine || undefined });
    const maxLimit = Math.max(1, Math.min(Number(limit) || 12, 50));

    let discoveredSessions = [];
    if (include_sessions) {
      const wantEngine = (name) => !filterEngine || filterEngine === name;
      const pushMetaFor = (eng) => {
        const p = probeMap.get(eng);
        return {
          supportsPush: Boolean(p?.supportsPush && p?.available),
          foregroundPush: Boolean(p?.foregroundPush),
          queueSupported: Boolean(p?.queueSupported),
          transport: p?.transport || "none",
        };
      };
      const mapUiStatus = (st) => (st === "running" ? "busy" : st === "waiting" ? "waiting" : "idle");
      const mapScannedSession = (s) => {
        const meta = pushMetaFor(s.engine);
        const p = probeMap.get(s.engine);
        const inboxEngineOverride =
          s.engine === "zcode" || s.engine === "claude"
            ? s.inboxArmed
              ? {
                  inboxArmed: true,
                  supportsPush: true,
                  foregroundPush: true,
                  queueSupported: true,
                  transport: `${s.engine}_inbox`,
                }
              : {
                  inboxArmed: false,
                  foregroundPush: Boolean(p?.windowDetected),
                  queueSupported: false,
                  transport: p?.windowDetected ? "cua_ui" : p?.bundledBin ? `${s.engine}_cli` : "inbox",
                }
            : {};
        return {
          id: s.id || `${s.engine}:${s.sessionId}`,
          agentId: s.engine === "antigravity" ? `ag:${String(s.sessionId).slice(0, 8)}` : `${s.engine}:${String(s.sessionId).slice(0, 8)}`,
          sessionId: s.sessionId,
          engine: s.engine,
          ...(s.title ? { title: s.title } : {}),
          ...(s.cwd ? { cwd: s.cwd } : {}),
          status: mapUiStatus(s.status),
          ...meta,
          ...inboxEngineOverride,
          updatedAt: s.updatedAt || new Date(s.mtimeMs || 0).toISOString(),
          preview: String(s.preview || "").slice(0, 140),
        };
      };

      const collected = [];
      if (wantEngine("antigravity")) {
        const ag = this.providers.get("antigravity");
        if (ag?.listSessions) {
          const agSessions = ag.listSessions({ limit: maxLimit });
          const meta = pushMetaFor("antigravity");
          for (const item of agSessions) {
            collected.push({
              id: item.id || `antigravity:${item.sessionId}`,
              ...meta,
              ...item,
            });
          }
        } else {
          collected.push(...scanAntigravitySessions(this.homeDir).map(mapScannedSession));
        }
      }

      const scannerByEngine = [
        ["codex", scanCodexSessions],
        ["claude", scanClaudeSessions],
        ["dsh", scanDshSessions],
        ["opencode", scanOpenCodeSessions],
        ["zcode", scanZCodeSessions],
        ["workbuddy", scanWorkBuddySessions],
        ["gemini", scanGeminiSessions],
      ];
      for (const [engName, scanner] of scannerByEngine) {
        if (!wantEngine(engName)) continue;
        const provider = this.providers.get(engName);
        if (typeof provider?.listSessions === "function") {
          const customSessions = provider.listSessions({ limit: maxLimit }) || [];
          const meta = pushMetaFor(engName);
          for (const item of customSessions) {
            collected.push({
              id: item.id || `${engName}:${item.sessionId}`,
              ...meta,
              ...item,
              ...(item.cwd && !item.projectName ? { projectName: path.basename(item.cwd) } : {}),
            });
          }
        } else if (provider) {
          collected.push(...scanner(this.homeDir).map(mapScannedSession));
        }
      }

      const cleanProj = String(project || "").trim();
      const filteredCollected = cleanProj
        ? (() => {
            const targetKey = normalizeProjectPathKey(cleanProj);
            const lowerProj = cleanProj.toLowerCase();
            return collected.filter((s) => {
              if (s.cwd && normalizeProjectPathKey(s.cwd) === targetKey) return true;
              const bn = s.projectName || (s.cwd ? path.basename(s.cwd) : "");
              return Boolean(bn && bn.toLowerCase() === lowerProj);
            });
          })()
        : collected;

      discoveredSessions = filteredCollected
        .sort((a, b) => (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0))
        .slice(0, maxLimit);
    }

    const projects = discoverAgentProjects({
      homeDir: this.homeDir,
      allowedRoots: this.getAllowedRoots(),
      sessions: discoveredSessions,
      registryDir: this.store.baseDir,
    });
    const recentTasks = this.store.listTasks({ limit: Math.min(maxLimit, 20) }).map((t) => ({
      taskId: t.taskId,
      status: t.status,
      engine: t.engine,
      targetAgent: t.targetAgent || undefined,
      sessionId: t.sessionId || undefined,
      title: t.title || undefined,
      transport: t.transport || undefined,
      foregroundVisible: typeof t.foregroundVisible === "boolean" ? t.foregroundVisible : undefined,
      lastUpdatedAt: t.lastUpdatedAt,
    }));

    return this._withPiggyback(
      {
        ok: true,
        engines,
        projects,
        registered,
        discoveredSessions,
        recentTasks,
      },
      resolvedFromAgent
    );
  }

  async registerAgent(
    {
      agent_id,
      aliases,
      engine,
      role,
      workspace,
      delivery_mode,
      target_id,
      status,
      ttl_seconds,
      from_agent,
    },
    { caller = null } = {}
  ) {
    const { resolvedFromAgent } = resolveCallerOrigin({ from_agent }, caller);
    let resolvedWorkspace = "";
    if (workspace) {
      resolvedWorkspace = await this.resolveAllowedCwd(workspace);
    }
    const normalizedEngine = engine ? normalizeEngineName(engine) : "";
    const inferredDelivery =
      delivery_mode ||
      (normalizedEngine === "antigravity" || (target_id && isUuid(target_id)) ? "push" : "inbox");

    const record = this.store.registerAgent({
      agentId: agent_id,
      aliases,
      engine: normalizedEngine || (inferredDelivery === "push" && isUuid(target_id) ? "antigravity" : "custom"),
      role,
      workspace: resolvedWorkspace,
      deliveryMode: inferredDelivery,
      targetId: target_id,
      status,
      ttlSeconds: ttl_seconds,
      implicit: false,
    });

    await this.audit({
      tool: "agent_register",
      agentId: record.agentId,
      engine: record.engine,
      deliveryMode: record.deliveryMode,
    });

    const effectiveCaller = resolvedFromAgent || record.agentId;
    return this._withPiggyback(
      {
        ok: true,
        agent: {
          ...record,
          supportsPush:
            record.deliveryMode === "push" && Boolean(record.targetId || record.engine === "antigravity"),
        },
      },
      effectiveCaller
    );
  }

  async pushTask(provider, task, params) {
    const preBaseline =
      typeof provider?.captureBaseline === "function" && params?.targetId
        ? provider.captureBaseline(params.targetId)
        : null;
    try {
      const pushRes = await provider.pushMessage(params);
      if (task?.taskId) {
        const patch = {};
        const baseline =
          pushRes && typeof pushRes === "object" && pushRes.baseline && typeof pushRes.baseline === "object"
            ? pushRes.baseline
            : preBaseline;
        if (baseline && typeof baseline === "object") {
          Object.assign(patch, baseline);
        }
        if (pushRes?.pid) {
          patch.pid = pushRes.pid;
          patch.remoteStopSupported = true;
        }
        if (pushRes?.transport) {
          patch.transport = pushRes.transport;
        }
        if (typeof pushRes?.foregroundVisible === "boolean") {
          patch.foregroundVisible = pushRes.foregroundVisible;
        }
        if (Object.keys(patch).length > 0) {
          this.store.updateTask(task.taskId, patch);
        }
      }
      return pushRes;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "");
      this.store.updateTask(task.taskId, {
        status: "failed",
        statusMessage: msg || "Provider delivery failed",
        pid: null,
      });
      if (err && typeof err === "object" && (err.issue || err.nextStep)) {
        throw err;
      }
      throw new Error(`Provider delivery failed for task ${task.taskId}.`);
    }
  }

  async manageProject(
    {
      action = "list",
      project = "",
      name = "",
      path: explicitPath = "",
      cwd = "",
      parent_dir = "",
      git_init,
      engines,
      engine = "",
      query = "",
      limit = 30,
      from_agent = "",
    } = {},
    { caller = null } = {}
  ) {
    const { resolvedFromAgent } = resolveCallerOrigin({ from_agent }, caller);
    const mode = String(action || "list").trim().toLowerCase();

    if (mode === "list") {
      const agentsRes = await this.listAgents(
        {
          from_agent,
          engine: engine || undefined,
          include_sessions: true,
          limit: 50,
        },
        { caller }
      );
      let projects = Array.isArray(agentsRes?.projects) ? agentsRes.projects : [];
      const cleanEngine = engine ? normalizeEngineName(engine) : "";
      if (cleanEngine) {
        projects = projects.filter((p) => Array.isArray(p.engines) && p.engines.includes(cleanEngine));
      }
      const cleanQuery = String(query || project || name || "").trim().toLowerCase();
      if (cleanQuery) {
        projects = projects.filter(
          (p) =>
            String(p.name || "").toLowerCase().includes(cleanQuery) ||
            String(p.path || "").toLowerCase().includes(cleanQuery)
        );
      }
      const capped = projects.slice(0, Math.max(1, Math.min(Number(limit) || 30, 100)));
      return this._withPiggyback(
        {
          ok: true,
          action: "list",
          count: capped.length,
          projects: capped,
        },
        resolvedFromAgent
      );
    }

    if (mode !== "create" && mode !== "register") {
      throw new Error(`Unsupported agent_project action '${action}'. Use 'list', 'create', or 'register'.`);
    }

    const result = await createOrRegisterAgentProject({
      action: mode,
      project,
      name,
      path: explicitPath,
      cwd,
      parent_dir,
      git_init,
      engines,
      homeDir: this.homeDir,
      allowedRoots: this.getAllowedRoots(),
      defaultCwd: this.defaultCwd,
      resolveAllowedCwd: this.resolveAllowedCwd,
      registryDir: this.store.baseDir,
      providers: this.providers,
    });

    await this.audit({
      tool: "agent_project",
      action: mode,
      project: result.project?.name,
      path: result.project?.path,
      registeredCount: result.registeredEngines?.length || 0,
    });
    this.emitChange({
      type: "projects_updated",
      action: mode,
      path: result.project?.path || "",
    });
    return this._withPiggyback(result, resolvedFromAgent);
  }

  async dispatchTask(
    {
      target = "",
      engine = "",
      prompt,
      project = "",
      cwd,
      create_project = false,
      git_init = true,
      new_session = false,
      title = "",
      model = "",
      profile = "",
      as_user = true,
      headless = false,
      wait_seconds = 0,
      from_agent = "",
      from_session = "",
      reply_to = "",
      ttl_seconds,
    },
    { caller = null } = {}
  ) {
    if (!String(prompt || "").trim()) {
      throw new Error("prompt is required.");
    }
    const { resolvedFromAgent, resolvedFromSession, resolvedSender, resolvedReplyTo } = resolveCallerOrigin(
      { from_agent, from_session, reply_to },
      caller
    );
    if (resolvedFromAgent) {
      this.store.touchAgent(resolvedFromAgent);
    }

    let projectTarget = null;
    try {
      projectTarget = await resolveProjectTarget({
        project,
        cwd,
        homeDir: this.homeDir,
        allowedRoots: this.getAllowedRoots(),
        resolveAllowedCwd: this.resolveAllowedCwd,
        registryDir: this.store.baseDir,
      });
    } catch (err) {
      if (!create_project || (!String(project || "").trim() && !String(cwd || "").trim())) {
        throw err;
      }
      const createdProj = await createOrRegisterAgentProject({
        action: "create",
        project,
        name: project,
        path: !project && cwd ? cwd : "",
        cwd,
        git_init,
        homeDir: this.homeDir,
        allowedRoots: this.getAllowedRoots(),
        defaultCwd: this.defaultCwd,
        resolveAllowedCwd: this.resolveAllowedCwd,
        registryDir: this.store.baseDir,
        providers: this.providers,
      });
      this.emitChange({ type: "projects_updated", action: "create", path: createdProj.project.path });
      projectTarget = {
        cwd: createdProj.project.path,
        projectName: createdProj.project.name,
        git: null,
        matchedBy: "created",
      };
    }
    const resolvedCwd = projectTarget.cwd;
    const ttlMs = ttl_seconds ? Math.max(60, Number(ttl_seconds)) * 1000 : DEFAULT_TASK_TTL_MS;
    const cleanTarget = String(target || "").trim();
    const cleanEngine = engine ? normalizeEngineName(engine) : "";
    const normalizedTargetEngine = cleanTarget ? normalizeEngineName(cleanTarget) : "";

    const forceNewSession = Boolean(new_session);
    const registeredTarget = cleanTarget && !forceNewSession ? this.store.resolveAgent(cleanTarget) : null;
    if (registeredTarget?.workspace) await this.resolveAllowedCwd(registeredTarget.workspace);
    const strictProjectWindow = Boolean(String(project || "").trim() || String(cwd || "").trim() || registeredTarget?.workspace);
    const targetIsEngine = ENGINE_NAMES.has(normalizedTargetEngine) || cleanTarget.toLowerCase() === "auto";
    const parsedSessionTarget = !forceNewSession && !registeredTarget && !targetIsEngine ? parseEngineSessionTarget(cleanTarget) : null;
    const explicitSessionTarget =
      !forceNewSession && !registeredTarget && !targetIsEngine && !parsedSessionTarget && cleanEngine && cleanTarget && cleanEngine !== "auto"
        ? { engine: cleanEngine, sessionId: cleanTarget }
        : null;
    const targetIsRawUuid = !forceNewSession && !registeredTarget && !parsedSessionTarget && !explicitSessionTarget && isUuid(cleanTarget);

    let chosenEngine = "";
    let task = null;
    let delivery = "direct";
    let transport = "";
    let foregroundVisible;

    if (registeredTarget) {
      const regEngine = normalizeEngineName(registeredTarget.engine);
      const regProvider = this.providers.get(regEngine);
      if (typeof regProvider?.refreshProbe === "function") {
        await regProvider.refreshProbe().catch(() => {});
      }
      const regProbe = regProvider?.probe();
      const canPushProvider = registeredTarget.deliveryMode === "push" && Boolean(regProbe?.available);

      if (canPushProvider && (registeredTarget.targetId || regProbe?.windowDetected)) {
        const provider = regProvider;
        chosenEngine = regEngine;
        task = this.store.createTask({
          engine: chosenEngine,
          targetAgent: registeredTarget.agentId,
          fromAgent: resolvedFromAgent,
          fromSession: resolvedFromSession,
          replyTo: resolvedReplyTo,
          sessionId: registeredTarget.targetId,
          title: title || `Task for ${registeredTarget.agentId}`,
          prompt,
          cwd: registeredTarget.workspace || resolvedCwd,
          ttlMs,
          remoteStopSupported: chosenEngine !== "antigravity",
        });
        const pushRes = await this.pushTask(provider, task, {
          targetId: registeredTarget.targetId,
          title: title || `Task ${task.taskId}`,
          message: `${formatTaskDeliveryHeader(task.taskId, resolvedSender, resolvedReplyTo)}\n${prompt}`,
          cwd: registeredTarget.workspace || resolvedCwd,
          model,
          asUser: as_user !== false,
          headless: Boolean(headless),
          taskId: task.taskId,
          store: this.store,
        });
        transport = pushRes?.transport || "";
        foregroundVisible = pushRes?.foregroundVisible;
        task = this.store.getTask(task.taskId) || task;
        this.store.setAgentStatus(registeredTarget.agentId, "busy");
        delivery = "push";
      } else if (canPushProvider && !registeredTarget.targetId) {
        chosenEngine = regEngine;
      } else {
        chosenEngine = regEngine || "custom";
        task = this.store.createTask({
          engine: chosenEngine,
          targetAgent: registeredTarget.agentId,
          fromAgent: resolvedFromAgent,
          fromSession: resolvedFromSession,
          replyTo: resolvedReplyTo,
          title: title || `Task for ${registeredTarget.agentId}`,
          prompt,
          cwd: registeredTarget.workspace || resolvedCwd,
          status: "working",
          statusMessage: `Queued in inbox for ${registeredTarget.agentId}`,
          ttlMs,
          remoteStopSupported: false,
        });
        this.store.enqueueMessage({
          toAgent: registeredTarget.agentId,
          fromAgent: resolvedFromAgent || "orchestrator",
          title: title || `Task ${task.taskId}`,
          content: resolvedReplyTo ? `[reply_to: ${resolvedReplyTo}]\n${prompt}` : prompt,
          taskId: task.taskId,
          delivery: "inbox",
        });
        this.store.setAgentStatus(registeredTarget.agentId, "busy");
        delivery = "inbox";
      }
    } else if (parsedSessionTarget || explicitSessionTarget || targetIsRawUuid) {
      const sessionSpec = parsedSessionTarget || explicitSessionTarget || { engine: "antigravity", sessionId: cleanTarget };
      const provider = this.providers.get(sessionSpec.engine);
      if (typeof provider?.refreshProbe === "function") {
        await provider.refreshProbe().catch(() => {});
      }
      const latestProbe = provider?.probe();
      if (!provider || !latestProbe?.available || typeof provider.pushMessage !== "function") {
        const availability = latestProbe
          ? latestProbe.issue !== undefined
            ? { issue: latestProbe.issue, nextStep: latestProbe.nextStep || "" }
            : evaluateEngineAvailability(latestProbe, { home: this.homeDir, skipLiveAuthCommand: true })
          : evaluateEngineAvailability({ engine: sessionSpec.engine, installed: false, available: false });
        throw createStructuredError(
          `Engine '${sessionSpec.engine}' is unavailable for session push (${sessionSpec.sessionId})${
            latestProbe?.detail ? `: ${latestProbe.detail}` : ""
          }.`,
          {
            engine: sessionSpec.engine,
            issue: availability.issue || "not_running",
            nextStep: availability.nextStep || "",
          }
        );
      }
      chosenEngine = sessionSpec.engine;
      const shortAgent =
        chosenEngine === "antigravity"
          ? `ag:${sessionSpec.sessionId.slice(0, 8)}`
          : `${chosenEngine}:${sessionSpec.sessionId.slice(0, 8)}`;
      task = this.store.createTask({
        engine: chosenEngine,
        targetAgent: shortAgent,
        fromAgent: resolvedFromAgent,
        fromSession: resolvedFromSession,
        replyTo: resolvedReplyTo,
        sessionId: sessionSpec.sessionId,
        title: title || "Follow-up task",
        prompt,
        cwd: resolvedCwd,
        ttlMs,
        remoteStopSupported: chosenEngine !== "antigravity",
      });
      const pushRes = await this.pushTask(provider, task, {
        targetId: sessionSpec.sessionId,
        title: title || `Task ${task.taskId}`,
        message: `${formatTaskDeliveryHeader(task.taskId, resolvedSender, resolvedReplyTo)}\n${prompt}`,
        cwd: resolvedCwd,
        model,
        asUser: as_user !== false,
        headless: Boolean(headless),
        taskId: task.taskId,
        store: this.store,
      });
      transport = pushRes?.transport || "";
      foregroundVisible = pushRes?.foregroundVisible;
      task = this.store.getTask(task.taskId) || task;
      delivery = "push";
    } else if (cleanTarget && !targetIsEngine && !cleanEngine) {
      chosenEngine = "custom";
      this.store.registerAgent({
        agentId: cleanTarget,
        engine: "custom",
        deliveryMode: "inbox",
        implicit: true,
      });
      task = this.store.createTask({
        engine: "custom",
        targetAgent: cleanTarget,
        fromAgent: resolvedFromAgent,
        fromSession: resolvedFromSession,
        replyTo: resolvedReplyTo,
        title: title || `Task for ${cleanTarget}`,
        prompt,
        cwd: resolvedCwd,
        status: "working",
        statusMessage: `Queued in inbox for ${cleanTarget}`,
        ttlMs,
        remoteStopSupported: false,
      });
      this.store.enqueueMessage({
        toAgent: cleanTarget,
        fromAgent: resolvedFromAgent || "orchestrator",
        title: title || `Task ${task.taskId}`,
        content: resolvedReplyTo ? `[reply_to: ${resolvedReplyTo}]\n${prompt}` : prompt,
        taskId: task.taskId,
        delivery: "inbox",
      });
      delivery = "inbox";
    }

    if (!task) {
      const requestedEngine =
        cleanEngine || (targetIsEngine ? (cleanTarget.toLowerCase() === "auto" ? "auto" : normalizedTargetEngine) : "") || chosenEngine || "auto";
      const resolvedEngine = requestedEngine === "auto" ? this.pickAutoEngine() : requestedEngine;
      if (!resolvedEngine || !this.providers.has(resolvedEngine)) {
        const probes = this.probeEngines();
        const available = probes.filter((e) => e.available).map((e) => e.engine);
        const blockedInstalled = requestedEngine === "auto" ? probes.find((e) => e.installed && e.issue) : null;
        const availability = blockedInstalled
          ? { issue: blockedInstalled.issue, nextStep: blockedInstalled.nextStep || "" }
          : evaluateEngineAvailability({ engine: requestedEngine, installed: false, available: false });
        throw createStructuredError(
          `No available local agent engine matched '${requestedEngine}'. Available engines: ${
            available.length ? available.join(", ") : "none"
          }.`,
          { engine: requestedEngine, issue: availability.issue, nextStep: availability.nextStep }
        );
      }
      const provider = this.providers.get(resolvedEngine);
      if (typeof provider.refreshProbe === "function") {
        await provider.refreshProbe().catch(() => {});
      }
      const latestProbe = provider.probe();
      if (!latestProbe.available) {
        const availability =
          latestProbe.issue !== undefined
            ? { issue: latestProbe.issue, nextStep: latestProbe.nextStep || "" }
            : evaluateEngineAvailability(latestProbe, { home: this.homeDir, skipLiveAuthCommand: true });
        throw createStructuredError(`Engine '${resolvedEngine}' is not available: ${latestProbe.detail}`, {
          engine: resolvedEngine,
          issue: availability.issue || "not_running",
          nextStep: availability.nextStep || "",
        });
      }

      task = this.store.createTask({
        engine: resolvedEngine,
        targetAgent: registeredTarget?.agentId || resolvedEngine,
        fromAgent: resolvedFromAgent,
        fromSession: resolvedFromSession,
        replyTo: resolvedReplyTo,
        title: title || `${resolvedEngine} task`,
        prompt,
        cwd: registeredTarget?.workspace || resolvedCwd,
        ttlMs,
        remoteStopSupported: resolvedEngine !== "antigravity",
      });

      try {
        const launched = await provider.dispatch({
          prompt,
          cwd: task.cwd,
          strictProjectWindow,
          title: task.title,
          model,
          profile,
          headless: Boolean(headless),
          taskId: task.taskId,
          store: this.store,
        });
        transport = launched.transport || "";
        foregroundVisible = launched.foregroundVisible;
        if (launched.initialOutput) {
          this.store.appendTaskOutput(task.taskId, `${launched.initialOutput}\n`);
        }
        task = this.store.updateTask(task.taskId, {
          sessionId: launched.sessionId || task.sessionId,
          pid: launched.pid ?? task.pid,
          status: launched.status || "working",
          statusMessage: launched.statusMessage || task.statusMessage,
          ...(transport ? { transport } : {}),
          ...(typeof foregroundVisible === "boolean" ? { foregroundVisible } : {}),
          ...(launched.status === "completed" && launched.initialOutput
            ? { result: { summary: launched.initialOutput, ...(launched.sessionId ? { sessionId: launched.sessionId } : {}) } }
            : {}),
          remoteStopSupported:
            launched.remoteStopSupported !== undefined ? launched.remoteStopSupported : task.remoteStopSupported,
        });
        if (registeredTarget && task.sessionId) {
          this.store.registerAgent({
            agentId: registeredTarget.agentId,
            targetId: task.sessionId,
            deliveryMode: "push",
            status: "busy",
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        task = this.store.updateTask(task.taskId, {
          status: "failed",
          statusMessage: message,
          error: { code: -32000, message },
        });
        throw err;
      }
    }

    const waitMs = Math.min(Math.max(Number(wait_seconds) || 0, 0), 20) * 1000;
    if (waitMs > 0 && !TERMINAL_TASK_STATUSES.has(task.status)) {
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400));
        const refreshed = await this._refreshTask(task.taskId);
        if (refreshed) task = refreshed;
        if (TERMINAL_TASK_STATUSES.has(task.status) || task.status === "input_required") {
          break;
        }
      }
    }

    await this.audit({
      tool: "agent_dispatch",
      taskId: task.taskId,
      engine: task.engine,
      targetAgent: task.targetAgent,
      delivery,
      transport: transport || task.transport || undefined,
      foregroundVisible: typeof foregroundVisible === "boolean" ? foregroundVisible : task.foregroundVisible,
      status: task.status,
    });

    this.emitChange({
      type: "session_dispatched",
      engine: task.engine,
      sessionId: task.sessionId ? `${task.engine}:${task.sessionId}` : `task:${task.taskId}`,
      taskId: task.taskId,
      delivery,
      ...(transport || task.transport ? { transport: transport || task.transport } : {}),
      ...(typeof (foregroundVisible ?? task.foregroundVisible) === "boolean"
        ? { foregroundVisible: foregroundVisible ?? task.foregroundVisible }
        : {}),
    });

    const resolvedProjectName = projectTarget?.projectName || (task.cwd ? path.basename(task.cwd) : "");
    return this._withPiggyback(
      {
        ok: true,
        delivery,
        ...(transport || task.transport ? { transport: transport || task.transport } : {}),
        ...(typeof (foregroundVisible ?? task.foregroundVisible) === "boolean"
          ? { foregroundVisible: foregroundVisible ?? task.foregroundVisible }
          : {}),
        ...(task.cwd ? { cwd: task.cwd } : {}),
        ...(resolvedProjectName ? { project: resolvedProjectName } : {}),
        task: this._formatTaskView(task),
      },
      resolvedFromAgent
    );
  }

  async _refreshTask(taskId) {
    let task = this.store.getTask(taskId);
    if (!task) return null;
    if (TERMINAL_TASK_STATUSES.has(task.status)) return task;

    const provider = this.providers.get(task.engine);
    if (provider?.inspect) {
      const inspected = await provider.inspect(task).catch(() => null);
      if (inspected) {
        task = this.store.updateTask(task.taskId, inspected) || task;
        if (TERMINAL_TASK_STATUSES.has(task.status) && task.targetAgent) {
          this.store.setAgentStatus(task.targetAgent, "idle");
        }
      }
    }
    return task;
  }

  _formatTaskView(task) {
    const view = {
      taskId: task.taskId,
      status: task.status,
      statusMessage: task.statusMessage,
      createdAt: task.createdAt,
      lastUpdatedAt: task.lastUpdatedAt,
      ttlMs: task.ttlMs,
      ...(task.pollIntervalMs ? { pollIntervalMs: task.pollIntervalMs } : {}),
      engine: task.engine,
      targetAgent: task.targetAgent || undefined,
      sessionId: task.sessionId || undefined,
      fromAgent: task.fromAgent || undefined,
      ...(task.fromSession ? { fromSession: task.fromSession } : {}),
      ...(task.replyTo ? { replyTo: task.replyTo } : {}),
      title: task.title || undefined,
      ...(task.transport ? { transport: task.transport } : {}),
      ...(typeof task.foregroundVisible === "boolean" ? { foregroundVisible: task.foregroundVisible } : {}),
      remoteStopSupported: task.remoteStopSupported,
    };
    if (task.status === "completed" && task.result !== undefined) {
      view.result = task.result;
    }
    if (task.status === "failed" && task.error !== undefined) {
      view.error = task.error;
    }
    if (task.status === "input_required" && task.inputRequests !== undefined) {
      view.inputRequests = task.inputRequests;
    }
    return view;
  }

  async getOrUpdateResult(
    {
      task_id,
      action = "get",
      message = "",
      result_text = "",
      output_cursor,
      max_chars = 4000,
      from_agent = "",
      from_session = "",
    },
    { caller = null } = {}
  ) {
    const { resolvedFromAgent } = resolveCallerOrigin({ from_agent, from_session }, caller);
    let task = this.store.getTask(task_id);
    if (!task) {
      throw new Error(`Task not found or expired: ${task_id}`);
    }

    if (action === "cancel") {
      const provider = this.providers.get(task.engine);
      let cancelMeta = { processKilled: false, remoteStopSupported: Boolean(task.remoteStopSupported) };
      if (!TERMINAL_TASK_STATUSES.has(task.status) && provider?.cancel) {
        cancelMeta = await provider.cancel(task, message).catch(() => cancelMeta);
      }
      task = this.store.updateTask(task.taskId, {
        status: "cancelled",
        statusMessage: message || "Cancelled by caller",
        pid: null,
        remoteStopSupported: cancelMeta.remoteStopSupported,
      });
      if (task.targetAgent) {
        this.store.setAgentStatus(task.targetAgent, "idle");
      }
      await this.audit({ tool: "agent_result", action: "cancel", taskId: task.taskId, status: task.status });
      return this._withPiggyback(
        {
          ok: true,
          action: "cancel",
          processKilled: cancelMeta.processKilled,
          remoteStopSupported: cancelMeta.remoteStopSupported,
          task: this._formatTaskView(task),
        },
        resolvedFromAgent
      );
    }

    if (action === "complete" || action === "fail" || action === "input_required") {
      if (TERMINAL_TASK_STATUSES.has(task.status)) {
        throw new Error(`Task ${task.taskId} is already in terminal state '${task.status}'.`);
      }
      if (result_text) {
        this.store.appendTaskOutput(task.taskId, `${result_text}\n`);
      }
      const patch =
        action === "complete"
          ? {
              status: "completed",
              statusMessage: message || "Completed by target agent",
              result: { summary: result_text || message || "Completed" },
            }
          : action === "fail"
          ? {
              status: "failed",
              statusMessage: message || result_text || "Failed",
              error: { code: -32000, message: message || result_text || "Task failed" },
            }
          : {
              status: "input_required",
              statusMessage: message || "Waiting for input",
              inputRequests: {
                input_1: { kind: "message", prompt: message || result_text || "Input required" },
              },
            };
      task = this.store.updateTask(task.taskId, patch);
      if (TERMINAL_TASK_STATUSES.has(task.status) && task.targetAgent) {
        this.store.setAgentStatus(task.targetAgent, "idle");
      }
      if (task.fromAgent && task.fromAgent !== resolvedFromAgent) {
        this.store.enqueueMessage({
          toAgent: task.fromAgent,
          fromAgent: resolvedFromAgent || task.targetAgent || "agent",
          title: `Task ${task.taskId} ${task.status}`,
          content: (result_text || message || task.statusMessage || "").slice(0, 1000),
          taskId: task.taskId,
          delivery: "inbox",
        });
      }
      await this.audit({ tool: "agent_result", action, taskId: task.taskId, status: task.status });
      return this._withPiggyback({ ok: true, action, task: this._formatTaskView(task) }, resolvedFromAgent);
    }

    task = (await this._refreshTask(task.taskId)) || task;
    const output = this.store.readTaskOutput(task.taskId, {
      cursor: output_cursor !== undefined ? output_cursor : null,
      maxChars: max_chars,
    });

    return this._withPiggyback(
      {
        ok: true,
        task: this._formatTaskView(task),
        output,
      },
      resolvedFromAgent
    );
  }

  async notifyOrInbox(
    {
      action,
      to_agent = "",
      engine = "",
      message = "",
      title = "",
      cwd = "",
      as_user = true,
      task_id = "",
      from_agent = "",
      from_session = "",
      reply_to = "",
      mark_read = true,
      include_read = false,
      limit = 20,
    },
    { caller = null } = {}
  ) {
    const { resolvedFromAgent, resolvedSender, resolvedReplyTo } = resolveCallerOrigin(
      { from_agent, from_session, reply_to },
      caller
    );
    const mode = action || (to_agent && message ? "send" : "inbox");
    if (mode === "inbox") {
      const owner = from_agent || to_agent || (caller?.explicit ? caller.id : "");
      if (!owner) {
        throw new Error("from_agent (or to_agent) is required when reading inbox.");
      }
      this.store.touchAgent(owner);
      const inboxResult = this.store.readInbox(owner, {
        markRead: mark_read !== false,
        includeRead: Boolean(include_read),
        limit,
      });
      return { ok: true, action: "inbox", ...inboxResult };
    }

    const cleanTo = String(to_agent || "").trim();
    const cleanEngine = engine ? normalizeEngineName(engine) : "";
    if (!cleanTo || !String(message || "").trim()) {
      throw new Error("to_agent and message are required when sending a notification.");
    }
    if (resolvedFromAgent) {
      this.store.touchAgent(resolvedFromAgent);
    }

    const resolvedCwd = cwd ? await this.resolveAllowedCwd(cwd) : "";
    const reg = this.store.resolveAgent(cleanTo);
    const parsedSession = !reg ? parseEngineSessionTarget(cleanTo) : null;
    const directEngineName = !reg && !parsedSession ? normalizeEngineName(cleanTo) : "";
    const isDirectEngine = Boolean(directEngineName && ENGINE_NAMES.has(directEngineName));
    const rawUuid = !reg && !parsedSession && !isDirectEngine && isUuid(cleanTo) ? cleanTo : "";
    let delivery = "inbox";
    let pushError = "";
    let pushOutput = "";
    let transport = "";
    let foregroundVisible;

    const pushEngine =
      reg?.deliveryMode === "push"
        ? normalizeEngineName(reg.engine)
        : parsedSession
        ? parsedSession.engine
        : cleanEngine && ENGINE_NAMES.has(cleanEngine)
        ? cleanEngine
        : isDirectEngine
        ? directEngineName
        : rawUuid
        ? "antigravity"
        : "";
    const pushTargetId =
      reg?.targetId ||
      parsedSession?.sessionId ||
      (cleanEngine && ENGINE_NAMES.has(cleanEngine) && !isDirectEngine ? cleanTo : "") ||
      rawUuid;

    const existingTaskBefore = task_id ? this.store.getTask(task_id) : null;
    const targetMatchesTask = Boolean(
      existingTaskBefore &&
        (existingTaskBefore.targetAgent === (reg?.agentId || cleanTo) ||
          (Boolean(pushTargetId) && existingTaskBefore.sessionId === pushTargetId))
    );
    const shouldResumeTask = Boolean(
      existingTaskBefore && existingTaskBefore.status === "input_required" && targetMatchesTask
    );

    let pushBaseline = null;
    let pushPid = null;
    if (pushEngine && this.providers.has(pushEngine)) {
      const provider = this.providers.get(pushEngine);
      if (typeof provider.refreshProbe === "function") {
        await provider.refreshProbe().catch(() => {});
      }
      const probe = provider.probe();
      if (probe.available && provider.pushMessage && (pushTargetId || probe.windowDetected)) {
        const preBaseline =
          typeof provider.captureBaseline === "function" ? provider.captureBaseline(pushTargetId) : null;
        try {
          const deliveryPrefix =
            resolvedSender || resolvedReplyTo
              ? `[${[
                  resolvedSender ? `from: ${resolvedSender}` : "",
                  resolvedReplyTo ? `reply_to: ${resolvedReplyTo}` : "",
                ]
                  .filter(Boolean)
                  .join(" | ")}] `
              : "";
          const pushRes = await provider.pushMessage({
            targetId: pushTargetId,
            title: title || (resolvedSender ? `Message from ${resolvedSender}` : "Agent Notification"),
            message: `${deliveryPrefix}${message}`,
            cwd: resolvedCwd || reg?.workspace || this.defaultCwd,
            strictProjectWindow: Boolean(resolvedCwd || reg?.workspace),
            asUser: as_user !== false,
            fromAgent: resolvedFromAgent || "",
            taskId: shouldResumeTask ? task_id : undefined,
            store: shouldResumeTask ? this.store : undefined,
          });
          delivery = "push";
          pushOutput = pushRes?.output || "";
          pushPid = pushRes?.pid || null;
          transport = pushRes?.transport || "";
          foregroundVisible = pushRes?.foregroundVisible;
          pushBaseline =
            pushRes && typeof pushRes === "object" && pushRes.baseline && typeof pushRes.baseline === "object"
              ? pushRes.baseline
              : preBaseline;
        } catch (err) {
          pushError = err instanceof Error ? err.message : String(err);
          delivery = "inbox_fallback";
        }
      } else {
        pushError = probe.issue
          ? `Engine '${pushEngine}' unavailable for push (${probe.issue}): ${probe.nextStep || probe.detail || ""}`.trim()
          : `Engine '${pushEngine}' unavailable for push`;
        delivery = "inbox_fallback";
      }
    }

    let inboxEntry = null;
    if (delivery !== "push") {
      inboxEntry = this.store.enqueueMessage({
        toAgent: reg ? reg.agentId : cleanTo,
        fromAgent: resolvedFromAgent || "external",
        title: title || "Notification",
        content: resolvedReplyTo ? `[reply_to: ${resolvedReplyTo}]\n${message}` : message,
        taskId: task_id,
        delivery,
      });
    }

    let updatedTask = null;
    if (shouldResumeTask) {
      updatedTask = this.store.updateTask(task_id, {
        status: "working",
        statusMessage: `Input supplied by ${resolvedFromAgent || "caller"}`,
        ...(pushBaseline || {}),
        ...(pushPid ? { pid: pushPid, remoteStopSupported: true } : {}),
        ...(transport ? { transport } : {}),
        ...(typeof foregroundVisible === "boolean" ? { foregroundVisible } : {}),
      });
    }

    await this.audit({
      tool: "agent_notify",
      action: "send",
      toAgent: reg ? reg.agentId : cleanTo,
      fromAgent: resolvedFromAgent || undefined,
      delivery,
      transport: transport || undefined,
      foregroundVisible: typeof foregroundVisible === "boolean" ? foregroundVisible : undefined,
      taskId: task_id || undefined,
    });

    this.emitChange({
      type: "session_notified",
      engine: pushEngine || reg?.engine || "custom",
      sessionId: pushEngine && pushTargetId ? `${pushEngine}:${pushTargetId}` : reg ? reg.agentId : cleanTo,
      delivery,
      ...(transport ? { transport } : {}),
      ...(typeof foregroundVisible === "boolean" ? { foregroundVisible } : {}),
    });

    return this._withPiggyback(
      {
        ok: true,
        action: "send",
        toAgent: reg ? reg.agentId : cleanTo,
        delivery,
        ...(transport ? { transport } : {}),
        ...(typeof foregroundVisible === "boolean" ? { foregroundVisible } : {}),
        ...(pushOutput ? { pushOutput } : {}),
        ...(pushError ? { pushFallbackReason: pushError } : {}),
        ...(inboxEntry ? { messageId: inboxEntry.messageId } : {}),
        ...(updatedTask ? { task: this._formatTaskView(updatedTask) } : {}),
      },
      resolvedFromAgent
    );
  }
}

export function createAgentHub(options) {
  return new AgentHub(options);
}
