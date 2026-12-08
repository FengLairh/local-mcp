"use strict";

const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TUNNEL_SUBDOMAIN_MAX_LENGTH = 32;
const MAX_TUNNEL_SUBDOMAIN_PREFIX_LENGTH = TUNNEL_SUBDOMAIN_MAX_LENGTH;
const DEFAULT_SUBDOMAIN_NAMESPACE = "mcp";
const DEFAULT_RANDOM_LENGTH = 4;
const RANDOM_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const GPU_DETECT_TIMEOUT_MS = 350;

let cachedLocalGpuNames = null;

function sanitizeDnsLabel(raw, maxLength = TUNNEL_SUBDOMAIN_MAX_LENGTH) {
  let slug = String(raw ?? "")
    .trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return "";
  if (typeof maxLength === "number" && maxLength > 0) {
    const limit = Math.max(1, Math.min(63, maxLength));
    if (slug.length > limit) {
      slug = slug.slice(0, limit).replace(/-+$/g, "");
    }
  }
  return slug;
}

function sanitizeTunnelSubdomainPrefix(raw, { maxLength = TUNNEL_SUBDOMAIN_MAX_LENGTH } = {}) {
  const limit = Math.max(1, Math.min(63, Number(maxLength) || TUNNEL_SUBDOMAIN_MAX_LENGTH));
  return sanitizeDnsLabel(raw, limit);
}

function sanitizeCfAuthPrefixInput(raw, { maxLength = TUNNEL_SUBDOMAIN_MAX_LENGTH } = {}) {
  return sanitizeTunnelSubdomainPrefix(raw, { maxLength });
}

function generateShortRandomToken(length = DEFAULT_RANDOM_LENGTH) {
  const targetLen = Math.max(2, Math.min(16, Number(length) || DEFAULT_RANDOM_LENGTH));
  const alphabetLen = RANDOM_ALPHABET.length;
  const maxByte = Math.floor(256 / alphabetLen) * alphabetLen;
  let out = "";
  while (out.length < targetLen) {
    const buf = crypto.randomBytes(targetLen * 2);
    for (let i = 0; i < buf.length && out.length < targetLen; i += 1) {
      if (buf[i] < maxByte) {
        out += RANDOM_ALPHABET[buf[i] % alphabetLen];
      }
    }
  }
  return out;
}

function getPlatformTag(platform = process.platform) {
  const p = String(platform || "").trim().toLowerCase();
  if (!p) return "";
  if (p === "darwin" || p === "macos" || p === "mac") return "mac";
  if (p === "win32" || p === "windows" || p === "win") return "win";
  if (p === "linux") return "linux";
  return sanitizeDnsLabel(p, 12);
}

function isIgnoredGpuName(name) {
  return /(?:microsoft\s+basic|virtual|vmware|parallels|vbox|remote\s+display|oray|gameviewer|parsec|sunshine|citrix|dummy|mirage|\bidd\b|uhd\s+graphics|\bhd\s+graphics\b|\biris\b|radeon\(tm\)\s+graphics$)/i.test(
    name
  );
}

function extractGpuTag(gpuNames = []) {
  const list = Array.isArray(gpuNames) ? gpuNames : gpuNames ? [gpuNames] : [];
  for (const raw of list) {
    const name = String(raw || "").trim();
    if (!name || isIgnoredGpuName(name)) continue;

    const geforce = name.match(/\b(?:rtx|gtx)\s*(?:pro\s*)?(\d{3,4})\b/i);
    if (geforce) return geforce[1].toLowerCase();

    const workstation =
      name.match(/\brtx\s+(a\d{3,4})\b/i) ||
      name.match(/\b(?:nvidia|tesla)\s+([abhlptv]\d{2,4})\b/i);
    if (workstation) return workstation[1].toLowerCase();

    const radeonRx = name.match(/\brx\s*(\d{3,4})\b/i);
    if (radeonRx) return `rx${radeonRx[1].toLowerCase()}`;

    const intelArc = name.match(/\barc(?:\s*\(tm\)|\u2122)?(?:\s+pro)?[^a-z0-9]+([ab]\d{3})\b/i);
    if (intelArc) return intelArc[1].toLowerCase();
  }
  return "";
}

function extractCpuTag(cpus = [], platform = process.platform) {
  let model = "";
  if (typeof cpus === "string") {
    model = cpus.trim();
  } else if (Array.isArray(cpus)) {
    for (const item of cpus) {
      const m = typeof item === "string" ? item.trim() : String(item?.model || "").trim();
      if (m) {
        model = m;
        break;
      }
    }
  }
  if (!model) return "";

  const appleM = model.match(/\bapple\s+(m[1-9]\d?)\b/i);
  if (appleM) return appleM[1].toLowerCase();

  if (String(platform || "").toLowerCase() === "darwin" && /\bintel\b/i.test(model)) {
    return "intel";
  }

  const coreUltra = model.match(/\bcore(?:\(tm\))?\s+ultra\s+([3579])\b/i);
  if (coreUltra) return `ultra${coreUltra[1]}`;

  const coreI = model.match(/\b(i[3579])(?:-|\s|$)/i);
  if (coreI) return coreI[1].toLowerCase();

  if (/\bryzen\b/i.test(model)) return "ryzen";
  if (/\bepyc\b/i.test(model)) return "epyc";
  if (/\bthreadripper\b/i.test(model)) return "tr";
  if (/\bxeon\b/i.test(model)) return "xeon";
  if (/\bsnapdragon\b/i.test(model)) return "arm";

  return "";
}

function detectLocalGpuNames({
  platform = process.platform,
  timeoutMs = GPU_DETECT_TIMEOUT_MS,
  useCache = true,
} = {}) {
  const isDefaultRuntime = platform === process.platform && useCache;
  if (isDefaultRuntime && cachedLocalGpuNames !== null) {
    return cachedLocalGpuNames;
  }

  let found = [];
  try {
    if (platform === "win32") {
      const out = execFileSync(
        "reg.exe",
        [
          "query",
          "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}",
          "/s",
          "/v",
          "DriverDesc",
        ],
        {
          encoding: "utf8",
          timeout: Math.max(50, Math.min(1000, Number(timeoutMs) || GPU_DETECT_TIMEOUT_MS)),
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        }
      );
      const matches = [];
      for (const line of String(out || "").split(/\r?\n/)) {
        const m = line.match(/DriverDesc\s+REG_SZ\s+(.+)$/i);
        if (m && m[1].trim()) matches.push(m[1].trim());
      }
      found = matches;
    } else if (platform === "linux") {
      const nvidiaRoot = "/proc/driver/nvidia/gpus";
      if (fs.existsSync(nvidiaRoot)) {
        const entries = fs.readdirSync(nvidiaRoot);
        const matches = [];
        for (const entry of entries) {
          const infoPath = path.join(nvidiaRoot, entry, "information");
          if (!fs.existsSync(infoPath)) continue;
          const content = fs.readFileSync(infoPath, "utf8");
          const m = content.match(/^\s*Model:\s*(.+)$/im);
          if (m && m[1].trim()) matches.push(m[1].trim());
        }
        found = matches;
      }
    }
  } catch {
    found = [];
  }

  if (isDefaultRuntime) {
    cachedLocalGpuNames = found;
  }
  return found;
}

function _resetHardwareDetectionCache() {
  cachedLocalGpuNames = null;
}

function extractHardwareTag({
  platform = process.platform,
  cpus,
  gpuNames,
  detectGpu = true,
} = {}) {
  const resolvedCpus =
    cpus !== undefined
      ? cpus
      : (() => {
          try {
            return os.cpus();
          } catch {
            return [];
          }
        })();

  if (String(platform || "").toLowerCase() === "darwin") {
    const cpuTag = extractCpuTag(resolvedCpus, "darwin");
    if (cpuTag) return cpuTag;
    const resolvedGpus = gpuNames !== undefined ? gpuNames : [];
    return extractGpuTag(resolvedGpus);
  }

  const resolvedGpus =
    gpuNames !== undefined
      ? gpuNames
      : detectGpu
      ? detectLocalGpuNames({ platform })
      : [];
  const gpuTag = extractGpuTag(resolvedGpus);
  if (gpuTag) return gpuTag;

  return extractCpuTag(resolvedCpus, platform);
}

function isGenericOrDefaultHostname(strippedLower) {
  if (!strippedLower) return true;
  if (
    /^(?:localhost|localhost-localdomain|localdomain|mcp|unknown|default|none|null|undefined|host|server|computer|pc|ubuntu|debian|centos|fedora|archlinux|kali|alpine|raspberrypi)$/.test(
      strippedLower
    )
  ) {
    return true;
  }
  if (/^(?:desktop|laptop|win|minint|pc|workstation|user|admin)[-_][a-z0-9]{4,}$/.test(strippedLower)) {
    return true;
  }
  if (/(?:macbook|imac|mac[-_ ]?(?:mini|studio|pro)|demacbook|de[-_ ]?mac)/.test(strippedLower)) {
    return true;
  }
  if (/^ip-\d+-\d+-\d+-\d+$/.test(strippedLower)) {
    return true;
  }
  if (/^iz[a-z0-9]{6,}z$/.test(strippedLower)) {
    return true;
  }
  return false;
}

function extractCleanHostnameSlug(rawHostname, { maxLength = 23 } = {}) {
  const raw = String(rawHostname ?? "")
    .trim()
    .replace(/\.(?:localdomain|local|lan|home|arpa)$/i, "");
  if (!raw) return "";

  const lower = raw.toLowerCase();
  if (isGenericOrDefaultHostname(lower)) return "";

  const normalizedForRatio = raw.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const visibleChars = Array.from(normalizedForRatio.replace(/[\s._-]+/g, "")).length;
  const asciiAlnumChars = (normalizedForRatio.match(/[a-z0-9]/gi) || []).length;
  if (visibleChars === 0 || asciiAlnumChars === 0) return "";

  const hasNonAscii = /[^\x20-\x7e]/.test(normalizedForRatio);
  let cleaned = sanitizeDnsLabel(normalizedForRatio, 0);
  if (cleaned.startsWith(`${DEFAULT_SUBDOMAIN_NAMESPACE}-`)) {
    cleaned = cleaned.slice(DEFAULT_SUBDOMAIN_NAMESPACE.length + 1).replace(/^-+|-+$/g, "");
  }
  if (typeof maxLength === "number" && maxLength > 0 && cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength).replace(/-+$/g, "");
  }
  if (!cleaned || cleaned.length < 2 || isGenericOrDefaultHostname(cleaned)) return "";

  if (hasNonAscii && (cleaned.length < 3 || asciiAlnumChars / visibleChars < 0.35)) {
    return "";
  }

  const compact = cleaned.replace(/-/g, "");
  if (/^\d+$/.test(compact)) return "";
  if (/^[0-9a-f]{8,}$/.test(compact) && /[0-9]/.test(compact) && /[a-f]/.test(compact)) {
    return "";
  }

  return cleaned;
}

function generateTunnelSubdomainPrefix({
  namespace = DEFAULT_SUBDOMAIN_NAMESPACE,
  hostname,
  platform = process.platform,
  cpus,
  gpuNames,
  detectGpu = true,
  preferHardware = true,
  randomSuffix,
  maxLength = TUNNEL_SUBDOMAIN_MAX_LENGTH,
} = {}) {
  const limit = Math.max(8, Math.min(63, Number(maxLength) || TUNNEL_SUBDOMAIN_MAX_LENGTH));
  const ns = sanitizeDnsLabel(namespace, 8) || DEFAULT_SUBDOMAIN_NAMESPACE;

  const cleanedRand =
    randomSuffix !== undefined && randomSuffix !== null
      ? sanitizeDnsLabel(randomSuffix, 8).replace(/-/g, "")
      : "";
  const rand = cleanedRand || generateShortRandomToken(DEFAULT_RANDOM_LENGTH);

  const maxSlugLen = Math.max(1, limit - ns.length - rand.length - 2);
  const rawHost =
    hostname !== undefined
      ? hostname
      : (() => {
          try {
            return os.hostname();
          } catch {
            return "";
          }
        })();

  const hwTag = extractHardwareTag({ platform, cpus, gpuNames, detectGpu });
  const hostSlug = extractCleanHostnameSlug(rawHost, { maxLength: maxSlugLen });
  const platformTag = getPlatformTag(platform);

  const chosenRaw = preferHardware
    ? hwTag || hostSlug || platformTag
    : hostSlug || hwTag || platformTag;
  const deviceSlug = sanitizeDnsLabel(chosenRaw, maxSlugLen);

  if (deviceSlug && deviceSlug !== ns) {
    return sanitizeDnsLabel(`${ns}-${deviceSlug}-${rand}`, limit) || ns;
  }
  return sanitizeDnsLabel(`${ns}-${rand}`, limit) || ns;
}

module.exports = {
  TUNNEL_SUBDOMAIN_MAX_LENGTH,
  MAX_TUNNEL_SUBDOMAIN_PREFIX_LENGTH,
  DEFAULT_SUBDOMAIN_NAMESPACE,
  DEFAULT_RANDOM_LENGTH,
  sanitizeDnsLabel,
  sanitizeTunnelSubdomainPrefix,
  sanitizeCfAuthPrefixInput,
  generateShortRandomToken,
  getPlatformTag,
  extractGpuTag,
  extractCpuTag,
  detectLocalGpuNames,
  extractHardwareTag,
  extractCleanHostnameSlug,
  generateTunnelSubdomainPrefix,
  _resetHardwareDetectionCache,
};
