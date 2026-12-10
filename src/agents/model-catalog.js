import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const KNOWN_EFFORTS = new Set(["none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const AGY_VALID_EFFORTS = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
const CLAUDE_VALID_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const CODEX_DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"];

function readTextSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return "";
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function readJsonSafe(filePath) {
  const txt = readTextSafe(filePath);
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

export function normalizeEffortToken(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean || clean === "auto" || clean === "default") return "";
  if (clean === "off" || clean === "none") return clean;
  return KNOWN_EFFORTS.has(clean) ? clean : clean;
}

export function mapEffortForAgy(raw) {
  const norm = normalizeEffortToken(raw);
  if (!norm) return "";
  if (norm === "off") return "none";
  if (norm === "ultra") return "max";
  if (norm === "minimal") return "low";
  return AGY_VALID_EFFORTS.has(norm) ? norm : "";
}

function addUniqueModel(list, seen, entry) {
  const id = String(entry?.id || "").trim();
  if (!id || seen.has(id)) return;
  seen.add(id);
  list.push({
    id,
    label: String(entry?.label || id).trim() || id,
    ...(Array.isArray(entry?.efforts) && entry.efforts.length > 0 ? { efforts: [...entry.efforts] } : {}),
    ...(entry?.defaultEffort ? { defaultEffort: String(entry.defaultEffort) } : {}),
  });
}

function parseTomlStringValue(rawText, key) {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*"([^"\\r\\n]+)"`, "m");
  const m = rawText.match(re);
  return m ? m[1].trim() : "";
}

function parseTomlStringArray(rawText, key) {
  const re = new RegExp(`^\\s*${key}\\s*=\\s*\\[([^\\]]+)\\]`, "m");
  const m = rawText.match(re);
  if (!m) return [];
  const items = [];
  for (const part of m[1].split(",")) {
    const val = part.trim().replace(/^["']|["']$/g, "");
    if (val) items.push(val);
  }
  return items;
}

function discoverCodexCatalog(homeDir) {
  const codexDir = path.join(homeDir, ".codex");
  const cfgText = readTextSafe(path.join(codexDir, "config.toml"));
  const defaultModel = parseTomlStringValue(cfgText, "model");
  const defaultEffort = normalizeEffortToken(parseTomlStringValue(cfgText, "model_reasoning_effort"));
  const enabledEfforts = parseTomlStringArray(cfgText, "enabled-reasoning-efforts")
    .map((e) => normalizeEffortToken(e))
    .filter((e) => e && e !== "persistent");

  const models = [];
  const seen = new Set();
  const cacheJson = readJsonSafe(path.join(codexDir, "models_cache.json"));
  const rawModels = Array.isArray(cacheJson?.models) ? cacheJson.models : [];

  for (const m of rawModels) {
    if (!m?.slug) continue;
    const slug = String(m.slug).trim();
    const isVisible = m.visibility === "list" || (defaultModel && slug === defaultModel);
    if (!isVisible) continue;
    const supported = Array.isArray(m.supported_reasoning_levels)
      ? m.supported_reasoning_levels
          .map((r) => normalizeEffortToken(typeof r === "string" ? r : r?.effort))
          .filter(Boolean)
      : [];
    addUniqueModel(models, seen, {
      id: slug,
      label: m.display_name || slug,
      efforts: supported.length > 0 ? supported : enabledEfforts.length > 0 ? enabledEfforts : CODEX_DEFAULT_EFFORTS,
      defaultEffort: normalizeEffortToken(m.default_reasoning_level) || defaultEffort,
    });
  }

  if (defaultModel && !seen.has(defaultModel)) {
    addUniqueModel(models, seen, {
      id: defaultModel,
      label: defaultModel,
      efforts: enabledEfforts.length > 0 ? enabledEfforts : CODEX_DEFAULT_EFFORTS,
      defaultEffort,
    });
  }

  const unionEfforts = [];
  const effSeen = new Set();
  for (const eff of [...enabledEfforts, ...models.flatMap((m) => m.efforts || [])]) {
    if (eff && !effSeen.has(eff)) {
      effSeen.add(eff);
      unionEfforts.push(eff);
    }
  }

  const finalEfforts = unionEfforts.length > 0 ? unionEfforts : CODEX_DEFAULT_EFFORTS;
  return {
    engine: "codex",
    defaultModel,
    defaultEffort,
    models,
    efforts: finalEfforts,
    supportsEffort: true,
    effortType: "effort",
  };
}

function discoverClaudeCatalog(homeDir, probe) {
  const settings = readJsonSafe(path.join(homeDir, ".claude", "settings.json")) || {};
  const envMap = settings.env && typeof settings.env === "object" ? settings.env : {};
  const defaultEffort = normalizeEffortToken(settings.effortLevel || "");
  const defaultModel = String(
    settings.model ||
      envMap.ANTHROPIC_MODEL ||
      envMap.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME ||
      envMap.ANTHROPIC_DEFAULT_OPUS_MODEL ||
      ""
  ).trim();

  const models = [];
  const seen = new Set();
  if (defaultModel) {
    addUniqueModel(models, seen, {
      id: defaultModel,
      label: defaultModel,
      efforts: CLAUDE_VALID_EFFORTS,
      defaultEffort,
    });
  }
  for (const key of [
    "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  ]) {
    const val = String(envMap[key] || "").trim();
    if (val) {
      addUniqueModel(models, seen, {
        id: val,
        label: val,
        efforts: CLAUDE_VALID_EFFORTS,
        defaultEffort,
      });
    }
  }

  if (probe?.cliInstalled || probe?.installed || existsSync(path.join(homeDir, ".claude"))) {
    for (const [id, label] of [
      ["opus", "Claude Opus (alias)"],
      ["sonnet", "Claude Sonnet (alias)"],
      ["haiku", "Claude Haiku (alias)"],
    ]) {
      addUniqueModel(models, seen, {
        id,
        label,
        efforts: CLAUDE_VALID_EFFORTS,
        defaultEffort,
      });
    }
  }

  return {
    engine: "claude",
    defaultModel,
    defaultEffort,
    models,
    efforts: probe?.cliInstalled || probe?.installed ? CLAUDE_VALID_EFFORTS : [],
    supportsEffort: Boolean(probe?.cliInstalled || probe?.installed),
    effortType: "effort",
  };
}

const agyModelsCache = new Map();

function parseAgyModelsText(raw) {
  const models = [];
  const seen = new Set();
  for (const line of String(raw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^fetching\b/i.test(trimmed)) continue;
    const parts = trimmed.split("\t");
    if (parts.length >= 2) {
      const id = parts[0].trim();
      const label = parts.slice(1).join(" ").trim();
      if (id && !/\s/.test(id)) {
        addUniqueModel(models, seen, { id, label: label || id });
      }
    }
  }
  return models;
}

async function fetchAgyModelsCached(agyBin, { force = false, timeoutMs = 6000 } = {}) {
  if (!agyBin) return [];
  const now = Date.now();
  const cached = agyModelsCache.get(agyBin);
  if (!force && cached && now - cached.at < 120_000) {
    return cached.models;
  }
  try {
    const { stdout } = await execFileAsync(agyBin, ["models"], {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    });
    const parsed = parseAgyModelsText(stdout);
    if (parsed.length > 0) {
      agyModelsCache.set(agyBin, { at: now, models: parsed });
      return parsed;
    }
  } catch {}
  return cached?.models || [];
}

function discoverAntigravityCatalog(homeDir, probe, agyCliModels = []) {
  const pbtxt = readTextSafe(path.join(homeDir, ".gemini", "antigravity", "antigravity_state.pbtxt"));
  const stateMatch = pbtxt.match(/^\s*last_selected_agent_model\s*:\s*([A-Z0-9_]+)\s*$/m);
  const defaultModelHint = stateMatch ? stateMatch[1].trim() : "";

  const models = [];
  const seen = new Set();
  for (const m of agyCliModels) {
    addUniqueModel(models, seen, m);
  }

  const agyAvailable = Boolean(probe?.hasAgyCli || probe?.acpSupported || /agy/i.test(probe?.executable || ""));
  const supportsEffort = Boolean(agyAvailable);

  return {
    engine: "antigravity",
    defaultModel: models[0]?.id ? "" : defaultModelHint,
    defaultEffort: "",
    models,
    efforts: supportsEffort ? ["none", "low", "medium", "high", "xhigh", "max"] : [],
    supportsEffort,
    effortType: supportsEffort ? "effort" : "none",
  };
}

function discoverDshCatalog(homeDir) {
  const models = [];
  const seen = new Set();
  let defaultModel = "";

  for (const prof of ["desktop", "headless"]) {
    const yml = readTextSafe(path.join(homeDir, ".dsh", "profiles", prof, "cordis.patch.yml"));
    if (!yml) continue;
    const defMatch = yml.match(/agent-default-model[\s\S]{0,240}?model:\s*([^\r\n#]+)/);
    if (defMatch && !defaultModel) {
      defaultModel = defMatch[1].trim().replace(/^["']|["']$/g, "");
    }
    const idMatches = yml.matchAll(/^\s*-\s*id:\s*([^\r\n#]+)(?:\r?\n\s*name:\s*([^\r\n#]+))?/gm);
    for (const m of idMatches) {
      const id = m[1].trim().replace(/^["']|["']$/g, "");
      if (!id || id === "llm-pi-ai" || id === "ui-chat" || id === "ui-settings" || id === "agent-default-model") continue;
      if (id.startsWith("ui-") || id === "pet" || id === "web-search-deepseek" || id === "plugin-market") continue;
      const label = m[2] ? m[2].trim().replace(/^["']|["']$/g, "") : id;
      addUniqueModel(models, seen, { id, label });
    }
  }

  if (defaultModel && !seen.has(defaultModel)) {
    addUniqueModel(models, seen, { id: defaultModel, label: defaultModel });
  }

  return {
    engine: "dsh",
    defaultModel,
    defaultEffort: "",
    models,
    efforts: [],
    supportsEffort: false,
    effortType: "none",
  };
}

function discoverOpenCodeCatalog(homeDir) {
  const cfg = readJsonSafe(path.join(homeDir, ".config", "opencode", "opencode.json")) || {};
  const defaultModel = String(cfg.model || "").trim();
  const models = [];
  const seen = new Set();
  if (defaultModel) addUniqueModel(models, seen, { id: defaultModel, label: defaultModel });
  if (cfg.small_model) addUniqueModel(models, seen, { id: String(cfg.small_model).trim(), label: String(cfg.small_model).trim() });
  if (cfg.provider && typeof cfg.provider === "object") {
    for (const [provId, prov] of Object.entries(cfg.provider)) {
      const provModels = prov?.models && typeof prov.models === "object" ? Object.entries(prov.models) : [];
      for (const [mid, mObj] of provModels) {
        const fullId = mid.includes("/") ? mid : `${provId}/${mid}`;
        addUniqueModel(models, seen, { id: fullId, label: mObj?.name || fullId });
      }
    }
  }
  return {
    engine: "opencode",
    defaultModel,
    defaultEffort: "",
    models,
    efforts: [],
    supportsEffort: false,
    effortType: "none",
  };
}

function discoverZCodeCatalog(homeDir) {
  const models = [];
  const seen = new Set();
  let defaultModel = "";

  for (const rel of [
    path.join(".zcode", "v2", "provider_config.json"),
    path.join(".zcode", "cli", "provider_config.json"),
  ]) {
    const cfg = readJsonSafe(path.join(homeDir, rel));
    if (!cfg || typeof cfg !== "object") continue;
    const sel = cfg.defaultModelSelection;
    const def = String(sel?.modelId || sel?.model || cfg.defaultModel || cfg.model || "").trim();
    if (def && !defaultModel) defaultModel = def;
    const rules = [
      ...(Array.isArray(cfg.modelConfigRules?.providerModelRules) ? cfg.modelConfigRules.providerModelRules : []),
      ...(Array.isArray(cfg.modelConfigRules?.manualProviderModelRules) ? cfg.modelConfigRules.manualProviderModelRules : []),
    ];
    for (const r of rules) {
      if (r?.enabled === false) continue;
      const mid = String(r?.modelId || r?.id || "").trim();
      if (mid) addUniqueModel(models, seen, { id: mid, label: r?.name || mid });
    }
  }

  const botsCache = readJsonSafe(path.join(homeDir, ".zcode", "v2", "bots-model-cache.v2.json"));
  if (Array.isArray(botsCache)) {
    for (const item of botsCache) {
      const mid = String(item?.modelId || item?.id || "").trim();
      if (mid) addUniqueModel(models, seen, { id: mid, label: item?.name || mid });
    }
  }

  if (defaultModel && !seen.has(defaultModel)) {
    addUniqueModel(models, seen, { id: defaultModel, label: defaultModel });
  }

  return {
    engine: "zcode",
    defaultModel,
    defaultEffort: "",
    models,
    efforts: [],
    supportsEffort: false,
    effortType: "none",
  };
}

function mergeAcpSessionOptions(catalogByEngine, acpManager) {
  if (!acpManager?.clients) return;
  for (const entry of acpManager.clients.values()) {
    const eng = String(entry?.engine || "").trim().toLowerCase();
    const sid = entry?.acpSessionId;
    if (!eng || !sid || !entry?.client?._sessions) continue;
    const st = entry.client._sessions.get(sid);
    if (!st) continue;

    let item = catalogByEngine[eng];
    if (!item) {
      item = {
        engine: eng,
        defaultModel: "",
        defaultEffort: "",
        models: [],
        efforts: [],
        supportsEffort: false,
        effortType: "none",
      };
      catalogByEngine[eng] = item;
    }

    const seen = new Set(item.models.map((m) => m.id));
    if (st.models?.currentModelId && !item.defaultModel) {
      item.defaultModel = String(st.models.currentModelId);
    }
    if (Array.isArray(st.models?.availableModels)) {
      for (const m of st.models.availableModels) {
        addUniqueModel(item.models, seen, { id: m.modelId || m.id, label: m.name || m.modelId || m.id });
      }
    }
    if (Array.isArray(st.configOptions)) {
      for (const opt of st.configOptions) {
        const cat = String(opt?.category || opt?.id || "").toLowerCase();
        if (cat === "model" && Array.isArray(opt.options)) {
          if (opt.currentValue && !item.defaultModel) item.defaultModel = String(opt.currentValue);
          for (const v of opt.options) {
            addUniqueModel(item.models, seen, { id: v.value || v.id, label: v.name || v.value });
          }
        } else if ((cat === "thought_level" || cat === "reasoning_effort" || cat === "effort") && Array.isArray(opt.options)) {
          const vals = opt.options.map((v) => normalizeEffortToken(v.value || v.id)).filter(Boolean);
          if (vals.length > 0) {
            item.efforts = Array.from(new Set([...item.efforts, ...vals]));
            item.supportsEffort = true;
            item.effortType = "effort";
            if (opt.currentValue && !item.defaultEffort) {
              item.defaultEffort = normalizeEffortToken(opt.currentValue);
            }
          }
        }
      }
    }
  }
}

export function getEngineModelCatalogSync({ homeDir = os.homedir(), probes = [], acpManager = null } = {}) {
  const probeMap = new Map((Array.isArray(probes) ? probes : []).map((p) => [p.engine, p]));
  const agyProbe = probeMap.get("antigravity");
  const agyBin = agyProbe?.hasAgyCli && agyProbe?.executable ? agyProbe.executable : "";
  const cachedAgyModels = agyBin ? agyModelsCache.get(agyBin)?.models || [] : [];

  const catalog = {
    codex: discoverCodexCatalog(homeDir),
    claude: discoverClaudeCatalog(homeDir, probeMap.get("claude")),
    antigravity: discoverAntigravityCatalog(homeDir, agyProbe, cachedAgyModels),
    dsh: discoverDshCatalog(homeDir),
    opencode: discoverOpenCodeCatalog(homeDir),
    zcode: discoverZCodeCatalog(homeDir),
  };

  for (const p of Array.isArray(probes) ? probes : []) {
    if (!catalog[p.engine]) {
      catalog[p.engine] = {
        engine: p.engine,
        defaultModel: "",
        defaultEffort: "",
        models: [],
        efforts: [],
        supportsEffort: false,
        effortType: "none",
      };
    }
  }

  mergeAcpSessionOptions(catalog, acpManager);
  return catalog;
}

export async function getEngineModelCatalog({
  homeDir = os.homedir(),
  probes = [],
  acpManager = null,
  force = false,
  findAgyBin = null,
} = {}) {
  const probeMap = new Map((Array.isArray(probes) ? probes : []).map((p) => [p.engine, p]));
  const agyProbe = probeMap.get("antigravity");
  let agyBin = typeof findAgyBin === "function" ? findAgyBin() : "";
  if (!agyBin && agyProbe?.hasAgyCli && /agy/i.test(agyProbe?.executable || "")) {
    agyBin = agyProbe.executable;
  }
  if (!agyBin && agyProbe?.hasAgyCli) {
    const localAgy =
      process.platform === "win32"
        ? path.join(process.env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), "agy", "bin", "agy.exe")
        : path.join(homeDir, ".local", "bin", "agy");
    if (existsSync(localAgy)) agyBin = localAgy;
  }

  if (agyBin) {
    await fetchAgyModelsCached(agyBin, { force });
  }

  return getEngineModelCatalogSync({ homeDir, probes, acpManager });
}
