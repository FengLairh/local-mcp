// Zero-dependency XSS-safe GFM Markdown & Diff renderer for LocalMCP Web Cockpit (/ui).
import { highlightCode } from "./syntax-highlight.js";

export function escHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeHref(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (/^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) {
    return escHtml(trimmed);
  }
  return "";
}

function renderInline(raw) {
  if (!raw) return "";
  const codeSpans = [];
  let text = String(raw).replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="md-inline-code">${escHtml(code)}</code>`);
    return `\u0000CODE_${idx}_\u0000`;
  });

  const links = [];
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, url) => {
    const href = safeHref(url);
    if (!href) return escHtml(full);
    const idx = links.length;
    links.push(
      `<a class="md-link" href="${href}" target="_blank" rel="noopener noreferrer">${escHtml(label)}</a>`
    );
    return `\u0000LINK_${idx}_\u0000`;
  });

  text = escHtml(text);

  // Bare URLs outside markdown links
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)"']+)/gi, (m, lead, url) => {
    return `${lead}<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  });

  // CJK-friendly bold, italic, strikethrough
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");

  text = text.replace(/\u0000LINK_(\d+)_\u0000/g, (_, i) => links[Number(i)] || "");
  text = text.replace(/\u0000CODE_(\d+)_\u0000/g, (_, i) => codeSpans[Number(i)] || "");
  return text;
}

function splitTableCells(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line) {
  if (!line || !line.includes("|")) return false;
  const cells = splitTableCells(line);
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

export function renderMarkdown(source, { copyCodeLabel = "复制代码" } = {}) {
  const raw = String(source ?? "").replace(/\r\n/g, "\n").trim();
  if (!raw) return "";

  const lines = raw.split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Empty line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})\s*([^\s`~]*)/);
    if (fenceMatch) {
      const fence = fenceMatch[2];
      const lang = (fenceMatch[3] || "").trim().slice(0, 24);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join("\n");
      const isDiff = lang === "diff" || lang === "patch";
      const bodyHtml = isDiff
        ? renderDiffLines(codeText)
        : lang
        ? highlightCode(codeText, { lang })
        : escHtml(codeText);
      blocks.push(`
        <div class="md-code-card">
          <div class="md-code-bar">
            <span class="md-code-lang">${escHtml(lang || "code")}</span>
            <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${escHtml(codeText)}">${escHtml(copyCodeLabel)}</button>
          </div>
          <pre class="md-pre${isDiff ? " is-diff" : ""}"><code>${bodyHtml}</code></pre>
        </div>
      `);
      continue;
    }

    // ATX Heading
    const hMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (hMatch) {
      const level = Math.min(4, hMatch[1].length);
      blocks.push(`<h${level} class="md-h md-h${level}">${renderInline(hMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal divider
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(`<div class="md-hr" role="separator"></div>`);
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(line);
      const aligns = splitTableCells(lines[i + 1]).map((c) => {
        if (c.startsWith(":") && c.endsWith(":")) return "center";
        if (c.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers
        .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInline(h)}</th>`)
        .join("")}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows
            .map(
              (r) =>
                `<tr>${headers
                  .map((_, idx) => `<td style="text-align:${aligns[idx] || "left"}">${renderInline(r[idx] || "")}</td>`)
                  .join("")}</tr>`
            )
            .join("")}</tbody>`
        : "";
      blocks.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push(`<blockquote class="md-quote">${qLines.map((ql) => renderInline(ql)).join("<br />")}</blockquote>`);
      continue;
    }

    // Unordered or Ordered List
    const ulMatch = line.match(/^(\s*)([-*+])\s+(.*)$/);
    const olMatch = !ulMatch ? line.match(/^(\s*)(\d+)\.\s+(.*)$/) : null;
    if (ulMatch || olMatch) {
      const isOrdered = Boolean(olMatch);
      const tag = isOrdered ? "ol" : "ul";
      const startAttr = isOrdered && Number(olMatch[2]) > 1 ? ` start="${Number(olMatch[2])}"` : "";
      const items = [];
      while (i < lines.length) {
        const cur = lines[i];
        const m = isOrdered ? cur.match(/^(\s*)(\d+)\.\s+(.*)$/) : cur.match(/^(\s*)([-*+])\s+(.*)$/);
        if (!m) break;
        let body = m[3];
        const taskMatch = body.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          items.push(
            `<li class="md-task-item"><span class="md-task-box${checked ? " is-checked" : ""}" aria-hidden="true">${
              checked ? "✓" : ""
            }</span><span>${renderInline(taskMatch[2])}</span></li>`
          );
        } else {
          items.push(`<li>${renderInline(body)}</li>`);
        }
        i += 1;
      }
      blocks.push(`<${tag} class="md-list"${startAttr}>${items.join("")}</${tag}>`);
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const pLines = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(\s*)(`{3,}|~{3,})/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]) &&
      !/^(\s*)(?:[-*+]|\d+\.)\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i += 1;
    }
    blocks.push(`<p class="md-p">${pLines.map((pl) => renderInline(pl)).join("<br />")}</p>`);
  }

  return `<div class="md-prose">${blocks.join("")}</div>`;
}

export function renderDiffLines(rawText) {
  const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
  return lines
    .map((line) => {
      if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("*** ")) {
        return `<span class="diff-ln diff-meta">${escHtml(line)}</span>`;
      }
      if (line.startsWith("@@")) {
        return `<span class="diff-ln diff-hunk">${escHtml(line)}</span>`;
      }
      if (line.startsWith("+")) {
        return `<span class="diff-ln diff-add">${escHtml(line)}</span>`;
      }
      if (line.startsWith("-")) {
        return `<span class="diff-ln diff-del">${escHtml(line)}</span>`;
      }
      return `<span class="diff-ln">${escHtml(line)}</span>`;
    })
    .join("\n");
}
