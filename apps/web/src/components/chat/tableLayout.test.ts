import { describe, expect, it } from "vite-plus/test";
import {
  classifyCellZeroRegex,
  dampStreamingWidths,
  glueHeader,
  inferColumnTypes,
  isTimeLike,
  type TextMeasurer,
  prepareTable,
  solveTable,
  splitCode,
} from "./tableLayout";

const measure = (value: string) => value.length * 7;
const matrix = {
  headers: [
    "Warehouse",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
    "Total",
  ],
  rows: [["#MS-48219", "1,250", "1,340", "1,289", "1,325", "1,284", "1,238", "1,527", "9,253"]],
};
describe("Markdown table planning", () => {
  it("protects measurements, accounting negatives, identifiers and multiword states", () => {
    expect(
      [
        "18.4 ms",
        "($1,200)",
        "2 / 2",
        "−6%",
        "Dec 29, 4:15 PM",
        "~$40",
        "<1%",
        "₹500",
        "US$40",
        "12 (3%)",
        "114-3928471-8821045",
        "#MS-48219",
        "Waiting for stock",
        "12 / 24 / 48 ms",
        "East hub",
        "Wi-Fi",
        "read-only",
        "and/or",
        "e.g.",
        "src/index.ts",
        "Read this after the release goes live",
        "--",
      ].map(classifyCellZeroRegex),
    ).toEqual([
      "Num",
      "Num",
      "Num",
      "Num",
      "Num",
      "Num",
      "Num",
      "Num",
      "Num",
      "Num",
      "Id",
      "Id",
      "Status",
      "NumList",
      "Label",
      "Label",
      "Label",
      "Label",
      "Label",
      "Code",
      "Prose",
      "Empty",
    ]);
    expect(
      inferColumnTypes([
        ["", null, "Pending"],
        ["32", "--", "$15"],
        ["N/A", null, ""],
      ]),
    ).toEqual(["Num", "Empty", "Num"]);
    expect(splitCode("src/chat/table-layout.ts")).toEqual([
      "src/",
      "chat/",
      "table-",
      "layout.",
      "ts",
    ]);
    expect(glueHeader("Open / units & fees + tax")).toBe(
      "Open\u00a0/ units &\u00a0fees +\u00a0tax",
    );
  });
  it("hugs narrow grids, commits near the spine, and never breaks out past a panel", () => {
    const result = solveTable(
      {
        headers: ["Name", "Qty", "Rate", "State"],
        rows: [["East", 9, 18, "Ready"]],
        align: ["", "center", "", ""],
      },
      736,
      measure,
    );
    expect(result.align).toEqual(["start", "center", "right", "start"]);
    expect(result.viewport).toBeLessThan(672);
    const prepared = prepareTable(matrix, measure);
    const natural = prepared.solve(1200).viewport;
    expect(prepared.solve(natural + 24).viewport).toBe(natural + 24);
    expect(prepared.solve(natural - 12, 1200).viewport).toBe(natural - 12);
    expect(prepared.solve(530, 545).viewport).toBe(530);
    expect(prepared.solve(530, 830).viewport).toBeGreaterThanOrEqual(570);
    expect(prepared.solve(530, 830).viewport).toBeLessThanOrEqual(830);
  });
  it("keeps atomics whole and equalizes adjacent metrics while limiting prose outliers", () => {
    const spec = {
      headers: ["A", "B", "Notes"],
      rows: Array.from({ length: 10 }, (_, i) => [
        "15.2 ms",
        "18.35 ms",
        "This is a note for the next release. ".repeat(i === 9 ? 100 : 1),
      ]),
    };
    const table = prepareTable(spec, measure);
    const { widths, viewport } = table.solve(1200);
    expect(widths[0]).toBe(widths[1]);
    expect(viewport).toBeLessThan(650);
    const narrow = table.solve(540);
    expect(narrow.widths[1]).toBeGreaterThanOrEqual(measure("18.35 ms") + 24);
  });
  it("selects a compact grid, folds metadata only when the metrics fit, and keeps prose readable", () => {
    expect(
      solveTable({ headers: ["Item", "Price"], rows: [["Tea", "$3"]] }, 360, measure).layout,
    ).toBe("grid");
    const folded = prepareTable(
      {
        headers: ["Warehouse", "Status", "Region", "Orders", "Revenue"],
        rows: [["Chicago", "Waiting for stock", "Midwest", 118, "$14,880"]],
      },
      measure,
    );
    expect(folded.solve(320).layout).toBe("fold");
    expect(folded.solve(320, 320, true).layout).toBe("pan");
    expect(folded.solve(521).layout).toBe("grid");
    const prose = prepareTable(
      {
        headers: ["Name", "State", "Note"],
        rows: [
          ["A", "Pending", "Keep the export unavailable until the final invoice has been paid."],
        ],
      },
      measure,
    );
    expect(prose.solve(360).layout).toBe("grid");
    expect(prose.solve(240).layout).toBe("cards");
    expect(prose.solve(360, 360, true).layout).toBe("grid");
  });
  it("protects prose columns with a 24-character floor on two-column and narrow desktop tables", () => {
    const settings = prepareTable(
      {
        headers: ["Setting", "What it does"],
        rows: [
          [
            "Automatic retry backoff window",
            "Waits longer after each transient failure before trying the upstream worker again.",
          ],
          [
            "Maximum concurrent sync jobs",
            "Limits how many repository refreshes run in parallel across active workspaces.",
          ],
        ],
      },
      measure,
    );
    for (const width of [320, 350]) {
      const res = settings.solve(width);
      expect(res.widths[1]).toBeGreaterThanOrEqual(24 * 7);
    }
    const desktop = solveTable(
      {
        headers: ["File", "Problem", "Fix"],
        rows: [
          [
            "apps/web/src/components/chat/MarkdownTable.tsx",
            "Wide labels take all remaining space before descriptions",
            "Reserve at least twenty-four characters for prose columns before allocating label slack.",
          ],
        ],
      },
      736,
      measure,
    );
    expect(desktop.widths[2]).toBeGreaterThanOrEqual(24 * 7);
  });
  it("caps a panning anchor at min(38%, 148px) and leaves a visible slice of another metric", () => {
    const table = prepareTable(
      { ...matrix, rows: [["#MS-12345678901234567890", ...matrix.rows[0]!.slice(1)]] },
      measure,
    );
    for (const width of [320, 350, 360, 390, 430, 520]) {
      const result = table.solve(width);
      expect(result.layout).toBe("pan");
      expect(result.widths[0]).toBeLessThanOrEqual(Math.min(width * 0.38, 148));
      let peek = width;
      for (const track of result.widths) {
        if (track > peek) break;
        peek -= track;
      }
      expect(peek).toBeGreaterThanOrEqual(24);
      expect(peek).toBeLessThanOrEqual(52);
    }
  });
  it("holds tracks across small streamed edits and lets new maxima grow", () => {
    const initial = dampStreamingWidths([], [51, 93, 75]);
    expect(dampStreamingWidths(initial, [52, 47, 78])).toEqual(initial);
    expect(dampStreamingWidths(initial, [70, 37, 80])).toEqual([72, 96, 84]);
  });
});

// Fixed glyph advances keep the worked examples independent of installed system fonts.
const referenceMeasure: TextMeasurer = (text, font, size = 13) =>
  Array.from(text).reduce(
    (w, c) =>
      w +
      (c.charCodeAt(0) > 255
        ? 1
        : font === "mono"
          ? 0.61
          : " ilI.,".includes(c)
            ? 0.3
            : "MW@".includes(c)
              ? 0.88
              : 0.55),
    0,
  ) * size;
const settings = {
  headers: ["Setting", "Value"],
  rows: [
    ["Environment", "Production"],
    ["Primary host", "The site that currently holds authority"],
    ["Release", "2026.12.29-3"],
    ["Rollback", "Previous slot stays warm for 30 minutes"],
    ["Owner", "Platform"],
  ],
} as const;
const orders = {
  edge: 8,
  badgeExtras: [0, 0, 16, 0],
  headers: ["Order", "Customer", "Status", "Total"],
  rows: [
    ["#MS-48219", "Maya Chen", "Waiting for stock", "$140.00"],
    ["#MS-48220", "Jordan Alvarez", "Delivered", "$289.00"],
    ["#MS-48221", "Priya Raman", "In transit", "$140.00"],
    ["#MS-48222", "Sam Whitfield", "Ready to pack", "$1,064.00"],
    ["#MS-48223", "Lena Fischer", "Partially shipped", "$278.00"],
  ],
} as const;
const creators = {
  headers: ["Creator", "Spend", "Orders", "Revenue", "CAC", "ROAS", "Net profit"],
  rows: [
    ["@sleepwithmaya", "$4,200", "61", "$11,346", "$68.85", "2.70x", "$1,918"],
    ["@thenightdesk", "$2,750", "28", "$5,208", "$98.21", "1.89x", "($312)"],
    ["@quietmornings", "$6,100", "102", "$18,972", "$59.80", "3.11x", "$4,406"],
    ["@bedtimebeth", "$1,900", "17", "$3,162", "$111.76", "1.66x", "($488)"],
    ["@slowsundays", "$3,300", "49", "$9,114", "$67.35", "2.76x", "$1,602"],
  ],
} as const;
const models = {
  headers: ["Model", "Input / 1M", "Output / 1M", "Context", "Notes"],
  rows: [
    [
      "Model A",
      "$2.00",
      "$10.00",
      "400k",
      "Best for long unsupervised coding runs; slower to first token than the others.",
    ],
    [
      "Model B",
      "$5.00",
      "$25.00",
      "1M",
      "Strongest writing and interface taste. Costs more, so keep it for work that ships.",
    ],
    [
      "Model C Mini",
      "$0.40",
      "$2.00",
      "200k",
      "Cheap and quick. Use it for wrappers and extraction, never for reviews.",
    ],
    [
      "Model D",
      "$3.00",
      "$15.00",
      "1M",
      "Solid default for everyday edits when the harder models are busy or over budget.",
    ],
  ],
} as const;
const jobs = {
  edge: 8,
  badgeExtras: [0, 16, 0, 0],
  headers: ["Job", "Status", "Started", "Duration"],
  rows: [
    ["mailbox-sync", "Running", "Dec 29, 4:15 PM", "42 s"],
    ["ledger-rollup", "Completed", "Dec 29, 4:00 PM", "3.8 min"],
    ["creator-hydrate", "Queued", "", ""],
    ["packet-render", "Failed", "Dec 29, 3:52 PM", "11 s"],
    ["asset-index", "Dead lettered", "Dec 29, 3:40 PM", "9.1 min"],
  ],
} as const;
const paths = {
  headers: ["Path", "+ / −", "Change"],
  rows: [
    ["src/console/lib/table-solver.ts", "+454 / -0", "Adds the width solver"],
    ["src/console/views/jobs.ts", "+38 / -61", "Uses CSS column tracks"],
    ["src/styles/tables.css", "+112 / -19", "Seams and sticky anchor"],
    ["test/table-geometry.spec.ts", "+87 / -0", "Audits three widths"],
  ],
} as const;

describe("phone layout in 18px line units", () => {
  it("matches the six worked examples at the two phone lane widths", () => {
    for (const [spec, at320, at351] of [
      [settings, ["grid", 2.33], ["grid", 1.72]],
      [orders, ["fold", 3.32], ["fold", 3.32]],
      [creators, ["pan", 3.54], ["pan", 3.49]],
      [models, ["cards", 11.87], ["cards", 11.87]],
      [jobs, ["fold", 3.52], ["fold", 3.52]],
      [paths, ["fold", 3.32], ["grid", 3.42]],
    ] as const) {
      const table = prepareTable(spec, referenceMeasure);
      for (const [width, [layout, J]] of [
        [320, at320],
        [351, at351],
      ] as const) {
        const plan = table.solve(width);
        expect(plan.layout).toBe(layout);
        expect(plan.J).toBeCloseTo(J, 2);
      }
    }
  });
  it("keeps compared numbers and Status in Orders, and prefixes a folded timestamp", () => {
    const plan = solveTable(
      {
        headers: ["Order", "Customer", "Status", "Items", "Total"],
        rows: orders.rows.map(([id, name, status, total]) => [id, name, status, 9, total]),
      },
      320,
      referenceMeasure,
    );
    expect(plan.foldedColumns).toEqual([1]);
    expect(plan.bareFoldColumns).toEqual([1]);
    expect(plan.widths[2]).toBeGreaterThan(100);
    expect(isTimeLike("Dec 29, 4:15 PM")).toBe(true);
    expect(isTimeLike("42 s")).toBe(false);
    expect(solveTable(jobs, 320, referenceMeasure).bareFoldColumns).toEqual([1]);
    const pinned = solveTable({ ...jobs, pinned: [1] }, 351, referenceMeasure);
    expect(pinned.foldedColumns).toEqual([2]);
    expect(pinned.bareFoldColumns).toEqual([]);
  });
  it("accounts for empty space before right-aligned ink and caps the anchor", () => {
    const g = prepareTable(creators, referenceMeasure);
    for (const width of [320, 336, 351, 366]) {
      const { peek, widths } = g.solve(width);
      expect(peek!.anchorWidth).toBeLessThanOrEqual(Math.min(148, 0.38 * width));
      expect(peek!.totalColumns).toBe(7);
      expect(peek!.peekVisible).toBe(
        width - widths.slice(0, peek!.fullColumns).reduce((a, b) => a + b, 0),
      );
      expect(peek!.peekVisible).toBeGreaterThanOrEqual(24);
      expect(peek!.peekVisible).toBeLessThanOrEqual(52);
      expect(peek!.peekInk).toBeGreaterThanOrEqual(12);
      expect(peek!.clippedInk).toBeGreaterThanOrEqual(8);
    }
    expect(g.solve(320).peek?.peekVisible).toBe(34);
  });
  it("sizes the card strip from labels and values, with status ahead of a sole KPI", () => {
    expect(solveTable(models, 320, referenceMeasure).cards?.columns).toBe(3);
    const notes = models.rows[0][4];
    const spec = {
      headers: ["Model", "Price", "Adapter", "Notes"],
      rows: [["A", "$2.00", "Adapters/CodexAdapterV2.ts", notes]],
    };
    expect(solveTable(spec, 300, referenceMeasure).cards?.hero).toBe(1);
    expect(
      solveTable(
        {
          ...spec,
          headers: [...spec.headers, "Status"],
          rows: [[...spec.rows[0]!, "In progress"]],
        },
        300,
        referenceMeasure,
      ).cards,
    ).toMatchObject({ hero: 4, columns: 1 });
    expect(
      solveTable(
        { ...models, headers: ["Model", "Input", "Output", "Long context window", "Notes"] },
        320,
        referenceMeasure,
      ).cards?.columns,
    ).toBe(2);
  });
  it("samples 64 of 200 records for scoring without missing off-sample atomic outliers", () => {
    const rows = Array.from({ length: 200 }, (_, i) => ["Row " + i, "$1"]);
    rows[1]![1] = "$12,345,678.90";
    const titles: string[] = [];
    const plan = solveTable({ headers: ["Item", "Total"], rows }, 320, (text, font, size) => {
      if (font === "title" && text.startsWith("Row ")) titles.push(text);
      return referenceMeasure(text, font, size);
    });
    expect(new Set(titles).size).toBe(64);
    expect(titles).not.toContain("Row 1");
    expect(plan.widths[1]).toBeGreaterThanOrEqual(referenceMeasure(rows[1]![1]!, "body", 13));
  });
  it("holds both the desktop handoff and a feasible regime across repeated resize jitter", () => {
    const g = prepareTable(paths, referenceMeasure);
    let previous = g.solve(320);
    for (const width of [345, 334, 355, 331, 351, 333, 366]) {
      previous = g.solve(width, width, false, { previous });
      expect(previous.layout).toBe("fold");
    }
    // Small incremental shakes around the 343px boundary must never ratchet or flip.
    let shaken = g.solve(331);
    for (const width of [336, 341, 346, 351, 355, 351, 346, 341, 336, 331]) {
      shaken = g.solve(width, width, false, { previous: shaken });
      expect(shaken.layout).toBe("fold");
    }
    expect(g.solve(367, 367, false, { previous }).layout).toBe("grid");
    const simple = prepareTable(settings, referenceMeasure);
    previous = simple.solve(520);
    for (const width of [530, 516, 543, 508]) {
      previous = simple.solve(width, width, false, { previous });
      expect(previous.mobile).toBe(true);
    }
    previous = simple.solve(544, 544, false, { previous });
    expect(previous.mobile).toBe(false);
    expect(simple.solve(497, 497, false, { previous }).mobile).toBe(false);
    expect(simple.solve(496, 496, false, { previous }).mobile).toBe(true);
  });
  it("waits for a 0.75 improvement, never moves down, and freezes on interaction until infeasible", () => {
    const g = prepareTable(paths, referenceMeasure);
    const previous = g.solve(480);
    const options = { streaming: true, previous };
    expect(g.solve(320).layout).toBe("fold");
    expect(g.solve(320, 320, false, options).layout).toBe("grid");
    const next = g.solve(285, 285, false, options);
    expect(next.layout).toBe("fold");
    expect(g.solve(285, 285, false, { ...options, interacted: true }).layout).toBe("grid");
    expect(g.solve(420, 420, false, { streaming: true, previous: next }).layout).toBe("fold");
    expect(
      g.solve(110, 110, false, { streaming: true, previous: next, interacted: true }).layout,
    ).toBe("cards");
    const partial = {
      headers: ["Key", "Value"],
      rows: [
        ["Cost", "$2"],
        ["Row", "#MS-" + "1".repeat(55)],
      ],
    };
    expect(solveTable(partial, 320, measure, 320, { streaming: true }).layout).toBe("grid");
    expect(solveTable(partial, 320, measure).layout).toBe("cards");
  });
});
