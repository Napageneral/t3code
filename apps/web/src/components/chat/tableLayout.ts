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
export type TextMeasurer = (
  text: string,
  font: "body" | "header" | "mono" | "title",
  size?: number,
) => number;
export interface TableSpec {
  headers: readonly string[];
  rows: Rows;
  align?: readonly string[];
  pinned?: readonly number[];
  edge?: 0 | 8;
  badgeExtras?: readonly number[];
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
const timeWords = new Set(
  (
    "jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august " +
    "september october november december mon tue wed thu fri sat sun am pm utc gmt pt et ct mt t z"
  ).split(" "),
);

export function isTimeLike(text: string) {
  const s = text.trim().toLowerCase();
  if (s.length > 32 || !/\d/.test(s) || /[$€£₹¥%]/.test(s)) return false;
  const words = s.match(/[a-z]+/g) ?? [];
  return (
    words.every((w) => timeWords.has(w)) &&
    (/\d:\d\d/.test(s) ||
      /^\d{4}-\d\d-\d\d/.test(s) ||
      /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s) ||
      words.some((w) => w.length >= 3 && w !== "utc" && w !== "gmt"))
  );
}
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
    if (ch === "/") slashes++;
    if (ch === "-" && i > 0) dashes++;
    if (ch === ";" || (ch === "." && core[i + 1] === " ")) sentence = true;
    inWord = !space;
    inNumber = digit;
  }
  if (numeric && digits) {
    if (((letters && !units.has(letters)) || core.includes(":") || dashes === 2) && isTimeLike(s))
      return "Num";
    if (slashes >= 2 && runs >= 3 && letters.length <= 4) {
      return slashes === 2 && words === 1 && !letters && core.length <= 10 ? "Num" : "NumList";
    }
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

function columnTypes(categories: CellType[][]) {
  const order = Object.keys(penalties) as CellType[];
  return categories.map((column) => {
    const votes = { Num: 0, Id: 0, Status: 0, NumList: 0, Label: 0, Code: 0, Prose: 0, Empty: 0 };
    for (const category of column) votes[category]++;
    const n = column.length - votes.Empty;
    if (!n) return "Empty" as const;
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

function classifyColumns(rows: Rows, count: number) {
  return Array.from({ length: count }, (_, j) => rows.map((row) => classifyCellZeroRegex(row[j])));
}

export function inferColumnTypes(rows: Rows, count = rows[0]?.length ?? 0) {
  return columnTypes(classifyColumns(rows, count));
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

const modes = ["grid", "fold", "pan", "cards"] as const;
type Mode = (typeof modes)[number];
type Terms = {
  H: number;
  V: number;
  Wr: number;
  Z: number;
  X: number;
  D: number;
  P: number;
  B: number;
};
type Plan = {
  layout: Mode;
  viewport: number;
  chosenAt?: number;
  widths: number[];
  mobile: boolean;
  compact: boolean;
  foldedColumns: number[];
  bareFoldColumns: number[];
  pads?: { start: number[]; end: number[] };
  cards?: { hero: number | undefined; columns: number; wide: number[] };
  peek?: {
    fullColumns: number;
    totalColumns: number;
    peekVisible: number;
    peekInk: number;
    clippedInk: number;
    anchorWidth: number;
  };
  terms?: Terms;
  J: number;
};
export interface LayoutOptions {
  previous?: Plan | undefined;
  streaming?: boolean;
  interacted?: boolean;
}
const loss = {
  Num: 1,
  NumList: 0.8,
  Status: 0.4,
  Label: 0.2,
  Id: 0.1,
  Code: 0.1,
  Prose: 0,
  Empty: 0,
};
const emptyTerms = (): Terms => ({ H: 0, V: 0, Wr: 0, Z: 0, X: 0, D: 0, P: 0, B: 0 });
const cost = (t: Terms) => t.H + t.V + t.Wr + t.Z + t.X + t.D + t.P + t.B;
const quantile = (values: number[], p: number) =>
  values.sort((a, b) => a - b)[Math.floor((values.length - 1) * p)] ?? 0;

function measureCell(
  text: string,
  type: CellType,
  size: number,
  measure: TextMeasurer,
  extra = 0,
  title = false,
) {
  const mono = type === "Id" || type === "Code";
  const font = mono ? "mono" : title ? "title" : "body";
  const width = (s: string) => measure(s, font, mono ? size - 1 : size);
  const full = width(text) + extra;
  const tokens = isAtomic(type)
    ? []
    : type === "Code"
      ? splitCode(text)
      : type === "NumList"
        ? text.split("/").map((part, i, items) => part.trim() + (i + 1 < items.length ? " /" : ""))
        : text.split(/[ \t\n]+/);
  const parts = tokens.map(width);
  const space = type === "Code" ? 0 : width(" ");
  const min = parts.length ? parts.reduce((a, b) => Math.max(a, b), 0) + extra : full;
  function lines(w: number) {
    if (w >= full) return 1;
    if (w < min) return Infinity;
    let count = 1,
      used = 0;
    for (const part of parts) {
      if (used && used + space + part + extra > w) {
        count++;
        used = 0;
      }
      used += (used ? space : 0) + part;
    }
    return count;
  }
  return { text, type, full, min, lines };
}

type Column = ReturnType<typeof mobileColumn>;
function mobileColumn(
  spec: TableSpec,
  j: number,
  type: CellType,
  categories: CellType[],
  sample: number[],
  tight: boolean,
  measure: TextMeasurer,
) {
  const size = tight ? 12.5 : 13;
  const header = spec.headers[j]!;
  const head = measure(header, "header", 11);
  const headMin = headerMinimum(header, (s, f) => measure(s, f, 11));
  const extra = spec.badgeExtras?.[j] ?? 0;
  const cells: ReturnType<typeof measureCell>[] = [];
  const cache = new Map<string, ReturnType<typeof measureCell>>();
  let floor = Math.max(24, headMin),
    maximum = 0,
    times = 0,
    seen = 0;
  // Cost uses at most 64 rows, but no outlier outside the sample may break a track.
  for (let r = 0; r < (spec.rows.length || 1); r++) {
    const text = String(spec.rows[r]?.[j] ?? "").trim();
    const category = categories[r] ?? "Empty";
    if (type === "Num" && category !== "Empty") {
      seen++;
      if (/[a-zA-Z:/-]/.test(text) && isTimeLike(text)) times++;
    }
    let cell = cache.get(text);
    if (!cell) {
      cell = measureCell(text, category, size, measure, extra);
      cache.set(text, cell);
      floor = Math.max(floor, cell.min);
      maximum = Math.max(maximum, cell.full);
    }
    if (sample[cells.length] === r) cells.push(cell);
  }
  const fulls = cells.map((c) => c.full);
  const natural = type === "Prose" ? quantile(fulls, 0.85) : maximum;
  if (type === "Prose")
    floor = Math.max(floor, Math.min(natural, measure("0".repeat(24), "body", size)));
  const min = Math.ceil(floor),
    nat = Math.ceil(Math.max(min, natural));
  const time = seen > 0 && times * 2 >= seen;
  const median = quantile(fulls, 0.5);
  const ink = Math.max(median, headMin);
  // Find only the integer widths that can change a line count. No pixel-by-pixel scan.
  let steps: number[] | undefined;
  function breakpoints() {
    if (steps) return steps;
    const changes = new Set<number>();
    for (const c of cells) {
      let w = min;
      const end = Math.min(nat, 544, Math.ceil(c.full));
      const last = c.lines(end);
      while (w < end && c.lines(w) > last) {
        const count = c.lines(w);
        let lo = w + 1,
          hi = end;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (c.lines(mid) < count) hi = mid;
          else lo = mid + 1;
        }
        changes.add(lo);
        w = lo;
      }
    }
    steps = [...changes].sort((a, b) => a - b);
    return steps;
  }
  return {
    cells,
    min,
    nat,
    head,
    headMin,
    ink,
    maximum,
    type,
    time,
    loss: time ? 0.35 : loss[type],
    breakpoints,
  };
}

function padding(align: string[], keep: number[], tight: boolean, edge: number) {
  const side = tight ? 6 : 8,
    seam = tight ? 2 : 3;
  const start = align.map(() => 0),
    end = align.map(() => 0);
  for (const [i, j] of keep.entries()) {
    start[j] = i ? side : edge;
    end[j] = i + 1 < keep.length ? side : edge;
    const prev = keep[i - 1];
    if (prev !== undefined && align[prev] === "right" && align[j] !== "right") {
      end[prev]! += seam;
      start[j]! += seam;
    }
  }
  return { start, end };
}

// Every term is an average per record in units of one 18px line.
function gridTerms(
  cols: Column[],
  keep: number[],
  widths: number[],
  lane: number,
  visible = keep.length,
) {
  const t = emptyTerms(),
    n = cols[0]!.cells.length;
  for (let r = 0; r < n; r++) {
    let high = 1,
      second = 1,
      shown = 1;
    for (let i = 0; i < keep.length; i++) {
      const j = keep[i]!,
        c = cols[j]!.cells[r]!,
        lines = c.lines(widths[j]!);
      second = Math.max(second, Math.min(high, lines));
      high = Math.max(high, lines);
      if (i < visible) shown = high;
      if (lines > 1) {
        t.Wr += 0.25 * penalties[c.type] * (lines - 1);
        if (c.type === "Prose") t.Z += 0.5 * Math.max(0, lines - c.lines(lane));
      }
    }
    t.H += 13 / 18 + high;
    if (high > 3) {
      t.V += 2 + 1.35 * (high - 3) + 0.35 * Math.max(0, high - 5) ** 1.55 - (high - 1);
      if (high >= 5) t.V += 0.45 * Math.max(0, high - second - 1) + 0.22 * (high - 4);
    }
    t.P += high - shown;
  }
  t.H /= n;
  t.V /= n;
  t.Wr /= n;
  t.Z /= n;
  t.P /= n;
  return t;
}

function pack(cols: Column[], keep: number[], budget: number, lane: number, minimum?: number[]) {
  const widths = cols.map(() => 0);
  for (const j of keep) widths[j] = Math.max(cols[j]!.min, minimum?.[j] ?? 0);
  let room = budget - sum(widths);
  if (room < 0) return;
  let terms = gridTerms(cols, keep, widths, lane);
  while (room > 0) {
    let gain = 1e-9,
      at = -1,
      to = 0,
      best = terms;
    for (const j of keep) {
      const was = widths[j]!;
      for (const step of cols[j]!.breakpoints()) {
        if (step <= was) continue;
        if (step - was > room) break;
        widths[j] = step;
        const next = gridTerms(cols, keep, widths, lane);
        const g = (cost(terms) - cost(next)) / (step - was);
        if (g > gain) {
          gain = g;
          at = j;
          to = step;
          best = next;
        }
      }
      widths[j] = was;
    }
    if (at < 0) break;
    room -= to - widths[at]!;
    widths[at] = to;
    terms = best;
  }
  return { widths, terms, room };
}

function foldSets(cols: Column[], pinned: readonly number[]) {
  const sets: number[][] = [[]];
  if (
    cols.length < 3 ||
    cols.length > 7 ||
    !["Label", "Id", "Code"].includes(cols[0]!.type) ||
    cols.some((c) => c.type === "Prose")
  )
    return sets;
  for (let j = 1; j < cols.length; j++) {
    const c = cols[j]!;
    if (pinned.includes(j) || (c.type === "Num" && !c.time) || c.type === "NumList") continue;
    for (let i = sets.length - 1; i >= 0; i--) {
      if (sets[i]!.length < 3) sets.push([...sets[i]!, j]);
    }
  }
  return sets;
}

function foldTerms(
  spec: TableSpec,
  cols: Column[],
  fold: number[],
  bare: number[],
  inner: number,
  tight: boolean,
  measure: TextMeasurer,
) {
  const size = tight ? 11 : 11.5;
  if (sum(fold.map((j) => cols[j]!.head)) + 12 * (fold.length - 1) > inner) return;
  let total = 0;
  const n = cols[0]!.cells.length;
  for (let r = 0; r < n; r++) {
    let used = 0,
      lines = 1;
    for (const j of fold) {
      const cell = cols[j]!.cells[r]!;
      const prefix = bare.includes(j) ? 0 : measure(spec.headers[j] + ": ", "body", size);
      // oxlint-disable-next-line t3code/no-em-dash-copy -- Measure the CSS empty-cell placeholder.
      const part = measureCell(cell.text || "\u2014", cell.type, size, measure);
      const width = prefix + part.full;
      if (used && used + 12 + width > inner) {
        lines++;
        used = 0;
      }
      if (width > inner) {
        lines += part.lines(inner - prefix) - 1;
        used = inner;
      } else used += (used ? 12 : 0) + width;
      if (lines > 2) return;
    }
    total += (2 + 16 * lines) / 18;
  }
  return total / n;
}

function panPlan(
  cols: Column[],
  all: number[],
  lane: number,
  align: string[],
  edge: number,
  held?: Plan,
) {
  const rest = all.slice(1);
  const count = rest.filter((j) => isMetric(cols[j]!.type) && !cols[j]!.time).length;
  if (count < 3 || count < 0.6 * rest.length) return;
  const pads = padding(align, all, false, edge);
  const pad = (j: number) => pads.start[j]! + pads.end[j]!;
  const cap = Math.floor(Math.min(0.38 * lane, 148));
  const anchor = cols[0]!;
  const longId = anchor.type === "Id" && anchor.cells.some((c) => c.text.length >= 14);
  if (anchor.min + pad(0) > cap && (!longId || anchor.headMin + pad(0) > cap)) return;
  const inner = rest.map((j) =>
    Math.max(cols[j]!.min + pad(j), Math.min(cols[j]!.nat + pad(j), lane - cap)),
  );
  equalize(
    inner,
    rest.map((j) => cols[j]!.type),
  );
  for (const [i, j] of rest.entries()) {
    const width = inner[i]!;
    if (
      width > lane - cap ||
      quantile(
        cols[j]!.cells.map((c) => c.lines(width - pad(j))),
        0.85,
      ) > 2
    )
      return;
  }
  const natural = Math.min(cap, anchor.nat + pad(0));
  const minStretch = held
    ? Math.max(-4, ...inner.map((w, i) => (held.widths[i + 1] ?? 0) - w))
    : -4;
  let best: { score: number; stretch: number; peek: NonNullable<Plan["peek"]> } | undefined;
  const minimum = longId ? Math.max(Math.ceil(anchor.headMin), 80) : anchor.min;
  for (let a = Math.max(held?.widths[0] ?? 0, Math.min(cap, minimum + pad(0))); a <= cap; a++) {
    const lines = longId
      ? 1
      : sum(anchor.cells.map((c) => c.lines(a - pad(0)))) / anchor.cells.length;
    for (let s = minStretch; s <= 16; s++) {
      let x = a,
        k = 0;
      while (k < inner.length && x + inner[k]! + s <= lane) x += inner[k++]! + s;
      if (!k || k === inner.length) continue;
      const j = k + 1,
        w = inner[k]! + s,
        v = lane - x;
      if (v < 24 || v > 52 || w - v < 16) continue;
      const ink = cols[j]!.ink;
      const start = pads.start[j]! + Math.min(0, s);
      const right = w - pads.end[j]! - ink;
      const left =
        align[j] === "right" ? right : align[j] === "center" ? (start + right) / 2 : start;
      const peekInk = v - left,
        clippedInk = ink - peekInk;
      if (peekInk < 12 || clippedInk < 8) continue;
      const score =
        lines +
        0.02 * (longId ? Math.abs(a - natural) : Math.max(0, a - natural)) +
        0.03 * Math.abs(s) +
        0.01 * Math.abs(v - 36);
      if (!best || score < best.score - 1e-9)
        best = {
          score,
          stretch: s,
          peek: {
            anchorWidth: a,
            fullColumns: j,
            totalColumns: all.length,
            peekVisible: v,
            peekInk,
            clippedInk,
          },
        };
    }
  }
  if (!best) return;
  const { peek, stretch } = best;
  // Squeeze the gutter, never the right-aligned value inside it.
  for (const j of rest) pads.start[j]! += Math.min(0, stretch);
  const widths = [peek.anchorWidth, ...inner.map((w) => w + stretch)];
  const content = widths.map((w, j) => (j === 0 && longId ? Infinity : w - pad(j)));
  const terms = gridTerms(cols, all, content, lane, peek.fullColumns);
  terms.P += 1.25 + (sum(widths) - lane) / (lane - peek.anchorWidth);
  return { widths, pads, peek, terms };
}

function cardPlan(
  cols: Column[],
  rest: number[],
  inner: number,
  compare: number,
  pinned: readonly number[],
  measure: TextMeasurer,
) {
  const kpis = rest.filter((j) => cols[j]!.type === "Num" && !cols[j]!.time);
  const hero =
    rest.find((j) => cols[j]!.type === "Status") ??
    kpis.find((j) => pinned.includes(j)) ??
    (kpis.length === 1 ? kpis[0] : undefined);
  const strip = rest.filter((j) => j !== hero && cols[j]!.type !== "Prose");
  const prose = rest.filter((j) => j !== hero && cols[j]!.type === "Prose");
  const plan = [3, 2, 1]
    .map((columns) => {
      const unit = (inner - 12 * (columns - 1)) / columns;
      const wide = strip.filter((j) => Math.max(cols[j]!.head, cols[j]!.maximum) > unit);
      return {
        columns,
        wide,
        rows: Math.ceil((strip.length - wide.length) / columns) + wide.length,
      };
    })
    .reduce((p, q) => (q.rows <= p.rows ? q : p));
  const numeric = hero !== undefined && cols[hero]!.type === "Num";
  const heroWidth =
    hero === undefined ? 0 : Math.max(numeric ? cols[hero]!.head : 0, cols[hero]!.maximum) + 12;
  const terms = emptyTerms();
  const title = cols[0]!.cells;
  const full = [...plan.wide, ...prose];
  for (const [r, c] of title.entries()) {
    const t = measureCell(c.text, c.type, 14, measure, 0, true);
    const lines = t.lines(inner - heroWidth);
    terms.H +=
      28 +
      20 * (Number.isFinite(lines) ? lines : 1 + Math.ceil(t.full / inner)) +
      38 * (plan.rows - plan.wide.length);
    for (const j of full) {
      const cell = cols[j]!.cells[r]!;
      const l = cell.lines(inner);
      terms.H += 20 + 18 * (Number.isFinite(l) ? l : Math.ceil(cell.full / inner));
    }
  }
  terms.H /= title.length * 18;
  terms.X = compare * sum(rest.map((j) => cols[j]!.loss * (j === hero ? 0.5 : 1)));
  terms.D = 0.12 * (strip.length + prose.length + Number(numeric));
  terms.B = 0.5;
  return { cards: { columns: plan.columns, wide: plan.wide, hero }, terms };
}

function mobileSolver(
  spec: TableSpec,
  types: CellType[],
  categories: CellType[][],
  align: string[],
  measure: TextMeasurer,
) {
  const n = spec.rows.length || 1,
    edge = spec.edge ?? 0,
    pinned = spec.pinned ?? [];
  const sample = Array.from({ length: Math.min(n, 64) }, (_, i) =>
    n <= 64 ? i : Math.floor((i * (n - 1)) / 63),
  );
  const all = types.map((_, j) => j);
  const columns = (tight: boolean) =>
    types.map((type, j) => mobileColumn(spec, j, type, categories[j]!, sample, tight, measure));
  const regular = columns(false);
  let compact: Column[] | undefined;
  const sets = foldSets(regular, pinned);
  function score(lane: number, streaming: boolean, held?: Plan) {
    const compare = streaming ? 1 : Math.min(1, (n - 1) / 3);
    const found: Partial<Record<Mode, Plan>> = {};
    function offer(layout: Mode, result: Partial<Plan> & { terms: Terms }) {
      const J = cost(result.terms);
      if (J >= (found[layout]?.J ?? Infinity) - 1e-9) return;
      found[layout] = {
        layout,
        viewport: lane,
        mobile: true,
        compact: false,
        widths: [],
        foldedColumns: [],
        bareFoldColumns: [],
        ...result,
        J,
      };
    }
    for (const tight of [false, true]) {
      const cols = tight ? (compact ??= columns(true)) : regular;
      for (const fold of sets) {
        const mode = fold.length ? "fold" : "grid";
        const stable = held?.layout === mode ? held : undefined;
        // Moving a field between a track and the subline is a layout change, too.
        if (
          stable &&
          (stable.foldedColumns.length !== fold.length ||
            fold.some((j, i) => stable.foldedColumns[i] !== j))
        )
          continue;
        const keep = all.filter((j) => !fold.includes(j));
        if (
          fold.length &&
          (keep.length < 2 || keep.length > 4 || !keep.slice(1).some((j) => isMetric(types[j]!)))
        )
          continue;
        const pads = padding(align, keep, tight, edge);
        const minimum = stable?.widths.map((w, j) => w - pads.start[j]! - pads.end[j]!);
        const packed = pack(cols, keep, lane - sum(pads.start) - sum(pads.end), lane, minimum);
        if (!packed) continue;
        const { widths, terms, room } = packed;
        terms.B = tight ? 0.35 : 0;
        const firstLabel = fold.find((j) => types[j] === "Label");
        const bare = fold.filter(
          (j) => j === firstLabel || types[j] === "Id" || types[j] === "Status",
        );
        if (fold.length) {
          const height = foldTerms(spec, cols, fold, bare, lane - 2 * edge, tight, measure);
          if (height === undefined) continue;
          terms.H += height;
          terms.X = compare * sum(fold.map((j) => cols[j]!.loss));
          terms.D = 0.15 * bare.length + 0.3 * (fold.length - bare.length);
          terms.B += 0.25;
        }
        for (const j of keep) widths[j]! += pads.start[j]! + pads.end[j]!;
        const slack = fold.length ? 0 : Math.max(0, types.indexOf("Prose"));
        if (!streaming) widths[slack]! += room;
        offer(mode, {
          terms,
          widths,
          pads,
          compact: tight,
          foldedColumns: fold,
          bareFoldColumns: bare,
        });
      }
    }
    const pan = panPlan(regular, all, lane, align, edge, held?.layout === "pan" ? held : undefined);
    if (pan) offer("pan", pan);
    offer(
      "cards",
      cardPlan(regular, all.slice(1), Math.max(1, lane - 2 * edge), compare, pinned, measure),
    );
    const floor = Math.min(...Object.values(found).map((p) => p.J));
    const fresh = modes.map((m) => found[m]).find((p) => p && p.J <= floor + 0.25)!;
    return { fresh, found };
  }
  return (lane: number, options: LayoutOptions) => {
    const { previous, streaming = false, interacted } = options;
    const stable =
      streaming &&
      previous?.mobile &&
      lane === previous.viewport &&
      (previous.widths.length === all.length || previous.layout === "cards")
        ? previous
        : undefined;
    const { fresh, found } = score(lane, streaming, stable);
    if (!previous?.mobile) return { ...fresh, chosenAt: lane };
    const origin = previous.chosenAt ?? previous.viewport;
    const held = found[previous.layout];
    const upward = modes.indexOf(fresh.layout) > modes.indexOf(previous.layout);
    if (!held) {
      const next = streaming && (!upward || previous.layout === "fold") ? found.cards! : fresh;
      return { ...next, chosenAt: lane };
    }
    if (streaming) {
      if (!interacted && upward && fresh.J <= held.J - 0.75) return { ...fresh, chosenAt: lane };
      if (interacted && stable?.cards && held.cards)
        return { ...held, cards: stable.cards, chosenAt: origin };
      return { ...held, chosenAt: origin };
    }
    if (fresh.layout === held.layout || lane === origin) return { ...held, chosenAt: origin };
    const back = lane + Math.sign(origin - lane) * 24;
    return score(back, false).fresh.layout === fresh.layout
      ? { ...fresh, chosenAt: lane }
      : { ...held, chosenAt: origin };
  };
}

export function prepareTable(input: TableSpec, measure: TextMeasurer, streaming = false) {
  // An incomplete final row renders, but must not vote on column types or placement.
  const spec =
    streaming && input.rows.length > 1 ? { ...input, rows: input.rows.slice(0, -1) } : input;
  const { headers, rows } = spec;
  if (!headers.length) throw new RangeError("A table needs at least one column");
  const categories = classifyColumns(rows, headers.length);
  const types = columnTypes(categories);
  const align = types.map((type, i) => spec.align?.[i] || (type === "Num" ? "right" : "start"));
  let mobile: ReturnType<typeof mobileSolver> | undefined;
  let sizes: ReturnType<typeof columnSizes>[] | undefined;
  function grid(spine: number, room: number, small: boolean): Plan {
    const columns = (sizes ??= headers.map((header, i) =>
      columnSizes(
        header,
        rows.map((row) => String(row[i] ?? "").trim()),
        types[i]!,
        measure,
      ),
    ));
    const limit = small ? spine : Math.max(spine, Math.min(room, types.length >= 9 ? 1440 : 1120));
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
      small ||
      (sum(standard.min) > spine &&
        sum(standard.min) <= spine + Math.max(40, 8 * types.length + 6)) ||
      sum(standard.min) > limit;
    const { min, ideal } = small ? tracks(6, 2) : compact ? tracks(8, 3) : standard;
    const natural = sum(ideal);
    const floor = sum(min);
    // A small overhang looks accidental. Commit to the lane, or borrow at least 20px per side.
    const breakout = limit >= spine + 40 && (floor > spine || natural > spine + 40);
    const target = breakout
      ? Math.min(limit, Math.max(spine + 40, natural))
      : small || natural >= spine - 64
        ? spine
        : natural;
    const width = Math.max(floor, target);
    const widths = allocate(min, ideal, types, width);
    return {
      layout: width > target ? "pan" : "grid",
      widths,
      viewport: target,
      mobile: small,
      compact,
      foldedColumns: [],
      bareFoldColumns: [],
      J: 0,
    };
  }
  function solve(spine: number, room = spine, raw = false, options: LayoutOptions = {}) {
    const previous = options.previous;
    const small = previous ? (previous.mobile ? spine < 544 : spine <= 496) : spine <= 520;
    if (!small) {
      const desktop = grid(spine, room, false);
      if (spine > 520 || desktop.layout === "grid") return { ...desktop, types, align };
    }
    const result = raw
      ? grid(spine, spine, true)
      : (mobile ??= mobileSolver(spec, types, categories, align, measure))(spine, options);
    return { ...result, types, align };
  }
  return { solve, types, align, categories };
}

export function solveTable(
  spec: TableSpec,
  spine: number,
  measure: TextMeasurer,
  room = spine,
  options: LayoutOptions = {},
) {
  return prepareTable(spec, measure, options.streaming).solve(spine, room, false, options);
}

export function dampStreamingWidths(previous: readonly number[], next: number[]) {
  return next.map((width, i) => Math.max(previous[i] ?? 0, Math.ceil(width / 12) * 12));
}
