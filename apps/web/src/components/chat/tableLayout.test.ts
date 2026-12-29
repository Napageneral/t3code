import { describe, expect, it } from "vite-plus/test";
import {
  classifyCellZeroRegex,
  dampStreamingWidths,
  glueHeader,
  inferColumnTypes,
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
    expect(prose.solve(360).layout).toBe("cards");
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
