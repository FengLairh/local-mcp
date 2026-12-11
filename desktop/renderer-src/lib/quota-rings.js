const LAYER_PALETTE = [
  { tone: "accent", colorVar: "var(--hg-accent)" },
  { tone: "ok", colorVar: "var(--hg-ok)" },
  { tone: "teal", colorVar: "#5ba4a4" },
  { tone: "slate", colorVar: "#9e988e" },
];

export const MAX_RING_LAYERS = 4;

export function formatTokensCompact(n) {
  const num = Number(n) || 0;
  if (num <= 0) return "";
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(num >= 10_000_000 ? 0 : 1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(num >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(num));
}

export function formatResetCompact(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return "";
  const ms = Date.parse(clean);
  if (!Number.isFinite(ms)) return clean;
  const diffMs = ms - Date.now();
  if (diffMs > 0 && diffMs < 48 * 3_600_000) {
    const totalMins = Math.max(1, Math.round(diffMs / 60_000));
    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    if (hours >= 24) {
      const days = Math.floor(hours / 24);
      const remHours = hours % 24;
      return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
    }
    if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
    return `${mins}m`;
  }
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function computeConcentricRingLayout(layerCount) {
  const count = Math.max(1, Math.min(MAX_RING_LAYERS, Number(layerCount) || 1));
  if (count === 1) return [{ r: 47, strokeWidth: 8 }];
  if (count === 2) {
    return [
      { r: 49, strokeWidth: 7 },
      { r: 38, strokeWidth: 7 },
    ];
  }
  if (count === 3) {
    return [
      { r: 50, strokeWidth: 6 },
      { r: 40.5, strokeWidth: 6 },
      { r: 31, strokeWidth: 6 },
    ];
  }
  return [
    { r: 51, strokeWidth: 5 },
    { r: 43, strokeWidth: 5 },
    { r: 35, strokeWidth: 5 },
    { r: 27, strokeWidth: 5 },
  ];
}

function clampPct(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num * 10) / 10));
}

function resolveBucketRemainingPct(bucket) {
  if (!bucket || typeof bucket !== "object") return null;
  const directRem = clampPct(bucket.remainingPct ?? bucket.remainingPercent);
  if (directRem !== null) return directRem;
  if (bucket.remaining_fraction !== undefined && bucket.remaining_fraction !== null) {
    const frac = Number(bucket.remaining_fraction);
    if (Number.isFinite(frac)) return clampPct(frac * 100);
  }
  const used = clampPct(bucket.usedPct ?? bucket.usedPercent);
  if (used !== null) return clampPct(100 - used);
  return null;
}

function resolveLayerVisual(remainingPct, index) {
  if (remainingPct <= 15) {
    return { tone: "err", colorVar: "var(--hg-err)" };
  }
  if (remainingPct <= 35) {
    return { tone: "warn", colorVar: "var(--hg-warn)" };
  }
  return LAYER_PALETTE[index % LAYER_PALETTE.length];
}

function shortenLayerLabel(label) {
  const clean = String(label || "").trim();
  if (!clean) return "";
  if (clean.length <= 8) return clean;
  const paren = clean.match(/\(([^)]+)\)\s*$/);
  if (paren && paren[1].length <= 8) return paren[1];
  return `${clean.slice(0, 7)}..`;
}

function extractRawTiers(item) {
  const tiers = [];
  if (Array.isArray(item?.groups) && item.groups.length > 0) {
    for (const grp of item.groups) {
      const grpTitle = String(grp?.name || grp?.label || grp?.id || "").trim();
      for (const b of Array.isArray(grp?.buckets) ? grp.buckets : []) {
        const bName = String(b?.name || b?.label || "").trim();
        const bWin = String(b?.window || "").trim();
        let label = "pool";
        if (grpTitle && bName && bName !== grpTitle) {
          label = bWin ? `${bName} (${bWin})` : bName;
        } else if (grpTitle && bWin && grpTitle !== bWin) {
          label = `${grpTitle} (${bWin})`;
        } else {
          label = bName || grpTitle || bWin || String(b?.id || "pool");
        }
        const remainingPct = resolveBucketRemainingPct(b);
        if (remainingPct !== null) {
          tiers.push({
            id: String(b?.id || `${grpTitle}-${label}-${tiers.length}`),
            label,
            shortLabel: shortenLayerLabel(bWin || bName || grpTitle || label),
            remainingPct,
            usedPct: clampPct(100 - remainingPct),
            resetAt: String(b?.resetAt || b?.resetTime || b?.reset_time || ""),
          });
        }
      }
    }
  } else if (Array.isArray(item?.buckets) && item.buckets.length > 0) {
    for (const b of item.buckets) {
      const label = String(b?.window || b?.name || b?.label || b?.id || "quota").trim();
      const remainingPct = resolveBucketRemainingPct(b);
      if (remainingPct !== null) {
        tiers.push({
          id: String(b?.id || `${label}-${tiers.length}`),
          label,
          shortLabel: shortenLayerLabel(label),
          remainingPct,
          usedPct: clampPct(100 - remainingPct),
          resetAt: String(b?.resetAt || b?.resetTime || b?.reset_time || ""),
        });
      }
    }
  }
  return tiers;
}

export function mapEngineQuotaToRingModel(
  item,
  { sessionCopy = {}, libCopy = {}, engineNames = {} } = {}
) {
  const engine = String(item?.engine || "").trim();
  const displayName = engineNames[engine] || engine || "Agent";
  const quotaStatus = String(item?.quotaStatus || (item?.authIssue === "not_logged_in" ? "unauthenticated" : "unavailable"));
  const allProviders = Array.isArray(item?.providers) ? item.providers : [];
  const thirdPartyProviders = allProviders.filter((p) => p.sourceType === "third_party");
  const usage = item?.usageSummary || {};
  const rawTiers = extractRawTiers(item);
  const hasLiveLayers = rawTiers.length > 0;

  const layers = rawTiers.slice(0, MAX_RING_LAYERS).map((tier, idx) => {
    const vis = resolveLayerVisual(tier.remainingPct, idx);
    return {
      ...tier,
      ...vis,
    };
  });

  const allTiers = rawTiers.map((tier, idx) => {
    const vis = idx < MAX_RING_LAYERS ? resolveLayerVisual(tier.remainingPct, idx) : { tone: "slate", colorVar: "#9e988e" };
    return {
      ...tier,
      ...vis,
    };
  });

  const layout = computeConcentricRingLayout(layers.length || 1);
  const positionedLayers = layers.map((layer, idx) => {
    const geom = layout[idx] || layout[layout.length - 1];
    const circumference = 2 * Math.PI * geom.r;
    const dashOffset = circumference * (1 - layer.remainingPct / 100);
    return {
      ...layer,
      r: geom.r,
      strokeWidth: geom.strokeWidth,
      circumference,
      dashOffset,
    };
  });

  let badgeTone = "muted";
  let badgeText = sessionCopy.quotaNotExposed || "未暴露额度";
  if (hasLiveLayers && quotaStatus === "ok") {
    badgeTone = "live";
    badgeText = "LIVE";
  } else if (quotaStatus === "logged_in_unexposed") {
    badgeTone = "auth";
    badgeText = sessionCopy.quotaLoggedInUnexposed || "已登录 · 未暴露额度";
  } else if (quotaStatus === "third_party_only") {
    badgeTone = "third_party";
    badgeText = (sessionCopy.quotaThirdPartyBadge || "第三方配置（{count} 个源）").replace(
      "{count}",
      String(thirdPartyProviders.length || allProviders.length)
    );
  } else if (quotaStatus === "unauthenticated") {
    badgeTone = "unauth";
    badgeText = sessionCopy.quotaUnauthenticated || "未登录";
  } else if (item?.quotaSupported) {
    badgeTone = "muted";
    badgeText = sessionCopy.quotaUnavailable || "暂无实时额度数据";
  }

  let mode = "dashed";
  let dashedTone = "muted";
  let centerPrimary = libCopy.quotaRingUnavailable || "暂无";
  let centerSecondary = "";

  if (hasLiveLayers) {
    mode = "layered";
    const primary = positionedLayers[0];
    centerPrimary = `${Math.round(primary.remainingPct)}%`;
    centerSecondary = primary.shortLabel || sessionCopy.quotaRemaining || "剩余";
  } else if (quotaStatus === "unauthenticated") {
    dashedTone = "muted";
    centerPrimary = sessionCopy.quotaUnauthenticated || "未登录";
  } else if (quotaStatus === "third_party_only") {
    dashedTone = "accent-muted";
    centerPrimary = libCopy.quotaRingThirdParty || "第三方";
    centerSecondary = (libCopy.quotaRingSources || "{n} 源").replace(
      "{n}",
      String(thirdPartyProviders.length || allProviders.length)
    );
  } else if (quotaStatus === "logged_in_unexposed" || quotaStatus === "not_exposed") {
    const obsTokens = Number(usage.totalTokensObserved || 0);
    const obsSessions = Number(usage.sessionCount || 0);
    if (obsSessions > 0 || obsTokens > 0) {
      dashedTone = "accent-muted";
      centerPrimary = libCopy.quotaRingObserved || "本地观测";
      centerSecondary = obsTokens > 0 ? formatTokensCompact(obsTokens) : `${obsSessions}`;
    } else {
      dashedTone = "muted";
      centerPrimary = libCopy.quotaRingUnexposed || "未暴露";
    }
  } else {
    dashedTone = "muted";
    centerPrimary = libCopy.quotaRingUnavailable || "暂无";
  }

  return {
    engine,
    displayName,
    quotaStatus,
    badgeTone,
    badgeText,
    mode,
    dashedTone,
    centerPrimary,
    centerSecondary,
    layers: positionedLayers,
    allTiers,
    extraTierCount: Math.max(0, allTiers.length - positionedLayers.length),
    planType: String(item?.planType || ""),
    creditsBalance:
      item?.credits?.balance !== undefined && item?.credits?.balance !== null
        ? String(item.credits.balance)
        : "",
    officialProvider: String(item?.officialAuth?.provider || ""),
    providers: hasLiveLayers ? thirdPartyProviders : allProviders,
    error: String(item?.error || ""),
    usage: {
      sessionCount: Number(usage.sessionCount || 0),
      latestModel: String(usage.latestModel || ""),
      latestContextTokens: Number(usage.latestContextTokens || 0),
      contextWindow: Number(usage.contextWindow || 0),
      totalTokensObserved: Number(usage.totalTokensObserved || 0),
      latestUpdatedAt: String(usage.latestUpdatedAt || ""),
    },
  };
}
