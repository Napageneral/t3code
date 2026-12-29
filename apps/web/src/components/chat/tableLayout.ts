// Only schema-less Markdown needs width optimization. Known console columns use CSS.
const penalties = {
  Num: 16,
  Id: 14,
  Status: 12,
  NumList: 7,
  Label: 2.1,
  Code: 1.4,
  Prose: 0.06,
  Empty: 0,
};
export type CellType = keyof typeof penalties;
type Value = string | number | null | undefined;
type Rows = readonly (readonly Value[])[];
export type TextMeasurer = (text: string, font: "body" | "header" | "mono") => number;
export interface TableSpec {
  headers: readonly string[];
  rows: Rows;
  align?: readonly string[];
}
// oxlint-disable-next-line t3code/no-em-dash-copy -- Recognize empty values in incoming data.
const empty = new Set(["", "\u2014", "–", "-", "--", "n/a", "none", "null"]);
const statuses = new Set([
  "healthy",
  "degraded",
  "warning",
  "error",
  "passed",
  "pending",
  "ok",
  "failed",
  "completed",
  "read",
  "write",
  "admin",
  "active",
  "low stock",
  "pilot",
  "ready to pack",
  "waiting for stock",
  "partially shipped",
  "in transit",
  "on hold",
  "needs review",
  "delivered",
  "no owed items",
  "consolidated",
  "retained",
  "clean",
  "running",
  "cancelled",
  "stale",
  "connected",
  "expired",
  "online",
  "offline",
  "ready",
  "blocked",
  "open",
  "closed",
  "shipped",
  "in progress",
  "done",
  "inactive",
  "resolved",
  "queued",
  "leased",
  "delayed",
  "dead lettered",
  "success",
  "allow",
  "deny",
]);
const units = new Set([
  "",
  "ms",
  "s",
  "sec",
  "secs",
  "m",
  "min",
  "mins",
  "h",
  "hr",
  "hrs",
  "d",
  "day",
  "days",
  "wk",
  "wks",
  "mo",
  "yr",
  "yrs",
  "hm",
  "hms",
  "dh",
  "dhm",
  "k",
  "b",
  "t",
  "pt",
  "px",
  "x",
  "tb",
  "gb",
  "mb",
  "kb",
  "usd",
  "eur",
  "mbps",
  "gib",
  "mib",
  "kib",
  "ns",
  "kg",
  "lb",
  "lbs",
  "oz",
]);
const months = new Set("jan feb mar apr may jun jul aug sep oct nov dec".split(" "));
const separators = "/:._-";
export const isAtomic = (type: CellType) => type === "Num" || type === "Id" || type === "Status";
export const isMetric = (type: CellType) =>
  type === "Num" || type === "NumList" || type === "Status";

// oxlint-disable t3code/no-untranslated-copy -- Cell types are internal CSS and solver identifiers, never user-facing copy.
// One character scan. Keep the precedence here in sync with column voting below.
export function classifyCellZeroRegex(value: Value): CellType {
  const text = String(value ?? "").trim();
  const s = text.toLowerCase();
  if (empty.has(s)) return "Empty";
  if (statuses.has(s)) return "Status";
  // Unwrap accounting parenthesized negatives like (1,234.56) or ($640)
  let core = s.length > 2 && s.startsWith("(") && s.endsWith(")") ? s.slice(1, -1).trim() : s;
  // Unwrap leading comparison/approximation markers and ISO currency prefixes (e.g. ~$40, <1%, US$40)
  core = core.replace(/^(?:<=|>=|[~<>≤≥≈])\s*/, "").replace(/^(?:us|ca|au|nz|hk|sg)\$/, "$");
  // Recognize compact value + parenthesized delta/share pairs like "12 (3%)" or "18 (+4%)"
  const parenStart = core.indexOf(" (");
  if (parenStart > 0 && core.endsWith(")")) {
    const head = core.slice(0, parenStart).trim();
    const tail = core.slice(parenStart + 2, -1).trim();
    if (
      head &&
      tail &&
      classifyCellZeroRegex(head) === "Num" &&
      classifyCellZeroRegex(tail) === "Num"
    ) {
      return "Num";
    }
  }
  let digits = 0,
    runs = 0,
    words = 0,
    slashes = 0,
    dashes = 0;
  let letters = "",
    first = "",
    numeric = true,
    sentence = false;
  let inWord = false,
    inNumber = false;
  for (let i = 0; i < core.length; i++) {
    const ch = core[i]!;
    const digit = ch >= "0" && ch <= "9";
    const space = !ch.trim();
    if (digit) {
      digits++;
      if (!inNumber) runs++;
    } else if (ch >= "a" && ch <= "z") {
      if (letters.length < 12) letters += ch;
    } else if (!space && !"$£€₹¥%,.+−-/:".includes(ch)) numeric = false;
    if (!space && !inWord) words++;
    if (space && words === 1 && !first) first = core.slice(0, i);
    if (ch === "/") slashes++;
    if (ch === "-" && i > 0) dashes++;
    if (ch === ";" || (ch === "." && core[i + 1] === " ")) sentence = true;
    inWord = !space;
    inNumber = digit;
  }
  if (numeric && digits) {
    // US locale date + clock timestamp: "12/28/2026, 4:15:00 PM" or ISO/clock times
    if (core.includes(":") && digits >= 3 && ["", "am", "pm", "t", "tz"].includes(letters))
      return "Num";
    // Month-abbreviated date + clock timestamp: "Dec 29, 4:15 PM" or "Dec 29, 2026 4:15 PM"
    if (
      months.has(first) &&
      core.includes(":") &&
      digits >= 3 &&
      ["", "am", "pm"].includes(letters.slice(first.length))
    )
      return "Num";
    if (slashes >= 2 && runs >= 3 && letters.length <= 4) {
      return slashes === 2 && words === 1 && !letters && core.length <= 10 ? "Num" : "NumList";
    }
    if (months.has(first) && words === 3 && digits >= 5 && letters === first) return "Num";
    if (dashes === 2 && digits === 8 && core[4] === "-" && core[7] === "-") return "Num";
    const opaque = digits >= 10 && !Array.from(",.$£€₹¥%/").some((c) => core.includes(c));
    if (!opaque && dashes < 2 && units.has(letters) && !core.includes(":")) return "Num";
  }
  if (words === 1) {
    const pathSlash =
      slashes >= 2 ||
      (slashes === 1 &&
        (s.includes(".") ||
          s.includes("_") ||
          s.startsWith("/") ||
          s.startsWith(".") ||
          digits > 0));
    const dottedCode = s.includes(".") && !s.includes("@") && !s.endsWith(".");
    if (pathSlash || (s.includes("_") && !digits) || s.includes(":") || dottedCode) return "Code";
    if (s.includes("#") || s.includes("_") || (dashes && digits) || digits >= 10) return "Id";
  }
  if (words === 2 && s.includes("#") && digits && s.length <= 14) return "Id";
  return sentence || words > 5 || s.length > 42 ? "Prose" : "Label";
}

export function inferColumnTypes(rows: Rows, count = rows[0]?.length ?? 0): CellType[] {
  const order = Object.keys(penalties) as CellType[];
  return Array.from({ length: count }, (_, j) => {
    const votes = { Num: 0, Id: 0, Status: 0, NumList: 0, Label: 0, Code: 0, Prose: 0, Empty: 0 };
    for (const row of rows) votes[classifyCellZeroRegex(row[j])]++;
    const n = rows.length - votes.Empty;
    if (!n) return "Empty";
    votes.Empty = 0;
    return (
      order.find((t) => votes[t] >= n * 0.5) ??
      (votes.Prose >= n * 0.3
        ? "Prose"
        : votes.NumList >= n * 0.4
          ? "NumList"
          : votes.Code >= n * 0.4
            ? "Code"
            : order.reduce((a, b) => (votes[b] > votes[a] ? b : a)))
    );
  });
}

// oxlint-enable t3code/no-untranslated-copy

export function glueHeader(text: string) {
  return text
    .replaceAll(" / ", "\u00a0/ ")
    .replaceAll(" & ", " &\u00a0")
    .replaceAll(" + ", " +\u00a0");
}

export function splitCode(text: string) {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length - 1; i++) {
    if (separators.includes(text[i]!)) {
      parts.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const sum = (widths: number[]) => widths.reduce((a, b) => a + b, 0);

// The smallest track that can divide a balanced header at a word boundary.
function headerMinimum(text: string, measure: TextMeasurer) {
  const words = glueHeader(text).split(" ");
  const widths = words.map((word) => measure(word, "header"));
  const space = measure(" ", "header");
  let remaining = sum(widths) + space * (words.length - 1),
    best = remaining,
    used = 0;
  for (const width of widths) {
    used += width;
    remaining -= width + space;
    best = Math.min(best, Math.max(used, remaining));
    used += space;
  }
  return best;
}

function columnSizes(header: string, cells: string[], type: CellType, measure: TextMeasurer) {
  let minimum = Math.max(24, headerMinimum(header, measure));
  const widths = cells
    .map((text) => {
      const category = classifyCellZeroRegex(text);
      const font = category === "Code" || category === "Id" ? "mono" : "body";
      const width = measure(text, font);
      const tokens =
        category === "Code"
          ? splitCode(text)
          : category === "NumList"
            ? text.split("/")
            : text.split(" ");
      if (isAtomic(category)) minimum = Math.max(minimum, width);
      else for (const token of tokens) minimum = Math.max(minimum, measure(token, font));
      return width;
    })
    .sort((a, b) => a - b);
  const p85 = widths[Math.floor((widths.length - 1) * 0.85)] ?? 0;
  // Reserve a readable ~24-character floor for prose so wide labels cannot crush descriptions into tall towers.
  if (type === "Prose") {
    minimum = Math.max(minimum, Math.min(widths.at(-1) ?? 0, measure("0".repeat(24), "body")));
  }
  const preferred = type === "Prose" ? Math.min(384, Math.max(180, p85)) : (widths.at(-1) ?? 0);
  return {
    min: Math.ceil(minimum) + 2,
    ideal: Math.ceil(Math.max(minimum, preferred, measure(header, "header"))) + 2,
  };
}

function equalize(widths: number[], types: CellType[]) {
  for (let i = 0; i < widths.length; i++) {
    if (!isMetric(types[i]!)) continue;
    let high = widths[i]!,
      low = high,
      end = i;
    while (end + 1 < widths.length && isMetric(types[end + 1]!)) {
      const next = widths[end + 1]!;
      if (Math.min(low, next) < Math.max(high, next) * 0.82) break;
      high = Math.max(high, next);
      low = Math.min(low, next);
      end++;
    }
    if (end > i) widths.fill(high, i, end + 1);
    i = end;
  }
}

// Start at the unbreakable tokens and two-line headers. Spend scarce space on
// expensive wraps first, then give any snap-to-spine slack to descriptive text.
function allocate(min: number[], ideal: number[], types: CellType[], budget: number) {
  const widths = min.slice();
  let spare = budget - sum(widths);
  for (const type of Object.keys(penalties) as CellType[]) {
    if (spare <= 0) break;
    const indices = types.flatMap((t, i) => (t === type ? [i] : []));
    const demand = indices.reduce((total, i) => total + ideal[i]! - min[i]!, 0);
    if (!demand) continue;
    const share = Math.min(1, spare / demand);
    for (const i of indices) widths[i]! += (ideal[i]! - min[i]!) * share;
    spare -= share * demand;
  }
  if (spare > 0) {
    const flexible = types.map((t) => (t === "Prose" ? 4 : t === "Label" || t === "Code" ? 1 : 0));
    if (!sum(flexible)) flexible.fill(1);
    const unit = spare / sum(flexible);
    widths.forEach((_, i) => {
      widths[i]! += unit * flexible[i]!;
    });
  }
  return widths;
}

function pan(widths: number[], width: number) {
  widths[0] = Math.min(widths[0]!, Math.min(Math.floor(width * 0.38), 148));
  // Show part of the following column instead of ending on an invisible seam.
  let end = 1,
    space = width - widths[0]!;
  while (end < widths.length - 1 && space - widths[end]! >= 24) {
    space -= widths[end++]!;
  }
  if (end > 1 && space > 52) {
    const extra = (space - 36) / (end - 1);
    for (let i = 1; i < end; i++) widths[i]! += extra;
  }
  return widths;
}

export function prepareTable(spec: TableSpec, measure: TextMeasurer) {
  const { headers, rows } = spec;
  const types = inferColumnTypes(rows, headers.length);
  const align = types.map((type, i) => spec.align?.[i] || (type === "Num" ? "right" : "start"));
  const columns = headers.map((header, i) =>
    columnSizes(
      header,
      rows.map((row) => String(row[i] ?? "").trim()),
      types[i]!,
      measure,
    ),
  );
  const metrics = types.flatMap((type, i) => (type === "Num" && i > 0 ? [i] : []));
  const hasProse = types.includes("Prose");
  function solve(spine: number, room = spine, raw = false) {
    const mobile = spine <= 520;
    const limit = mobile ? spine : Math.max(spine, Math.min(room, types.length >= 9 ? 1440 : 1120));
    const tracks = (side: number, seam: number) => {
      const gap = align.map(
        (a, i) =>
          2 * side +
          (a === "right" && ["left", "start"].includes(align[i + 1] ?? "") ? seam : 0) +
          ((a === "left" || a === "start") && align[i - 1] === "right" ? seam : 0),
      );
      const min = columns.map((col, i) => col.min + gap[i]!);
      const ideal = columns.map((col, i) => col.ideal + gap[i]!);
      equalize(ideal, types);
      return { min, ideal };
    };
    const standard = tracks(12, 4);
    const compact =
      mobile ||
      (sum(standard.min) > spine &&
        sum(standard.min) <= spine + Math.max(40, 8 * types.length + 6)) ||
      sum(standard.min) > limit;
    const { min, ideal } = mobile ? tracks(6, 2) : compact ? tracks(8, 3) : standard;
    const natural = sum(ideal);
    const floor = sum(min);
    let layout: "grid" | "fold" | "pan" | "cards" = "grid";
    const metricWidths = metrics.map((i) => ideal[i]!);
    const anchor = types[0] === "Label" || types[0] === "Id";
    const fold =
      anchor &&
      !hasProse &&
      types.length >= 4 &&
      types.length <= 5 &&
      metrics.length >= 1 &&
      metrics.length <= 2 &&
      types.length > metrics.length + 1 &&
      sum(metricWidths) + Math.max(...min.filter((_, i) => !metrics.includes(i)), 104) <= spine;
    if (
      mobile &&
      !raw &&
      rows.length &&
      ((hasProse && natural > spine && types.length >= 3) || floor > spine)
    ) {
      if (fold) layout = "fold";
      else if (hasProse || (anchor && types.length >= 4 && metrics.length * 2 < types.length))
        layout = "cards";
    }
    // A small overhang looks accidental. Commit to the lane, or borrow at least 20px per side.
    const breakout = limit >= spine + 40 && (floor > spine || natural > spine + 40);
    const target = breakout
      ? Math.min(limit, Math.max(spine + 40, natural))
      : mobile || natural >= spine - 64
        ? spine
        : natural;
    const width = Math.max(floor, target);
    const widths = allocate(min, ideal, types, width);
    if (width > target) {
      if (layout === "grid") layout = "pan";
      if (mobile) pan(widths, spine);
    }
    return {
      layout,
      gridLayout: width > target ? "pan" : "grid",
      canFold: fold,
      widths,
      viewport: target,
      types,
      align,
      compact,
      mobile,
      metrics,
      metricWidths,
    };
  }
  return { solve, types, metrics, align };
}

export function solveTable(spec: TableSpec, spine: number, measure: TextMeasurer, room = spine) {
  return prepareTable(spec, measure).solve(spine, room);
}

export function dampStreamingWidths(previous: readonly number[], next: number[]) {
  return next.map((width, i) => Math.max(previous[i] ?? 0, Math.ceil(width / 12) * 12));
}
