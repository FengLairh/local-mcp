import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseSemverTag(tag) {
  const raw = String(tag || "").trim();
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  return {
    tag: raw,
    major,
    minor,
    patch,
    series: `${major}.${minor}`,
  };
}

function compareEntriesDesc(a, b) {
  if (a.major !== b.major) return b.major - a.major;
  if (a.minor !== b.minor) return b.minor - a.minor;
  return b.patch - a.patch;
}

/**
 * Retention rule:
 * - Current active `major.minor` series (iterating): keep EVERY release in that series.
 * - Completed older `major.minor` series: keep ONLY the highest patch version in each series,
 *   and prune all earlier patch releases in that series.
 */
export function computeReleasesToPrune(tags, activeVersion = "") {
  const parsed = (Array.isArray(tags) ? tags : [])
    .map(parseSemverTag)
    .filter(Boolean)
    .sort(compareEntriesDesc);

  if (parsed.length === 0) {
    return { activeSeries: "", keep: [], prune: [] };
  }

  const activeParsed = parseSemverTag(activeVersion);
  const activeSeries = activeParsed ? activeParsed.series : parsed[0].series;

  const bySeries = new Map();
  for (const item of parsed) {
    if (!bySeries.has(item.series)) bySeries.set(item.series, []);
    bySeries.get(item.series).push(item);
  }

  const keep = [];
  const prune = [];

  for (const [series, items] of bySeries.entries()) {
    items.sort(compareEntriesDesc);
    if (series === activeSeries) {
      for (const it of items) keep.push(it.tag);
    } else {
      keep.push(items[0].tag);
      for (let i = 1; i < items.length; i += 1) {
        prune.push(items[i].tag);
      }
    }
  }

  return { activeSeries, keep, prune };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apply = process.argv.includes("--apply");
  let activeVer = "";
  const activeFlagIdx = process.argv.indexOf("--active-version");
  if (activeFlagIdx >= 0 && process.argv[activeFlagIdx + 1]) {
    activeVer = process.argv[activeFlagIdx + 1];
  } else {
    const pkgPath = path.join(ROOT, "package.json");
    if (existsSync(pkgPath)) {
      activeVer = JSON.parse(readFileSync(pkgPath, "utf8")).version || "";
    }
  }

  const rawJson = execFileSync(
    "gh",
    ["release", "list", "--limit", "200", "--json", "tagName,isDraft,isPrerelease"],
    { cwd: ROOT, encoding: "utf8" }
  );
  const releases = JSON.parse(rawJson);
  const stableTags = releases
    .filter((r) => !r.isDraft && !r.isPrerelease)
    .map((r) => r.tagName);

  const plan = computeReleasesToPrune(stableTags, activeVer);
  console.log(`[prune-releases] Active series: ${plan.activeSeries} (keep ${plan.keep.length}, prune ${plan.prune.length})`);
  console.log(`[prune-releases] Keep: ${plan.keep.join(", ") || "(none)"}`);
  console.log(`[prune-releases] Prune: ${plan.prune.join(", ") || "(none)"}`);

  if (apply && plan.prune.length > 0) {
    for (const tag of plan.prune) {
      console.log(`[prune-releases] Deleting release ${tag} (preserving git tag)...`);
      execFileSync("gh", ["release", "delete", tag, "--yes"], { cwd: ROOT, stdio: "inherit" });
    }
    console.log(`[prune-releases] Deleted ${plan.prune.length} superseded historical release(s).`);
  }
}
