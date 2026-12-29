import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import {
  createContext,
  Fragment,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  classifyCellZeroRegex,
  splitCode,
  glueHeader,
  prepareTable,
  dampStreamingWidths,
  type TextMeasurer,
} from "./tableLayout";

import { observeResize } from "../../lib/observeResize";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToHtml,
  serializeTableElementToMarkdown,
} from "../../markdown-clipboard";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { reportMarkdownActionFailure, type TableCopyFormat } from "./markdownActionFailure";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type TableTextFormat = Exclude<TableCopyFormat, "png" | "chat">;

const TABLE_COPY_SERIALIZERS: Record<TableTextFormat, (table: Element) => string> = {
  markdown: serializeTableElementToMarkdown,
  csv: serializeTableElementToCsv,
  html: serializeTableElementToHtml,
};

// Loaded on first use; the clipboard write still starts inside the click.
const renderTablePng = (table: HTMLTableElement) =>
  import("./tablePng").then((module) => module.renderTablePng(table));

export const InsideMarkdownTable = createContext(false);

export function tableText(text: string, header = false): ReactNode {
  if (header) {
    const glued = glueHeader(text);
    if (glued === text) return text;
    let start = 0;
    return glued.split(" ").map((word) => {
      const offset = start;
      start += word.length + 1;
      return (
        <Fragment key={offset}>
          {offset > 0 ? " " : null}
          <span className="whitespace-nowrap">{text.slice(offset, offset + word.length)}</span>
        </Fragment>
      );
    });
  }
  const type = classifyCellZeroRegex(text);
  if (type === "NumList") {
    const items = text.split("/");
    return items.map((item, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- static text fragments
      <Fragment key={index}>
        <span className="whitespace-nowrap">
          {item}
          {index < items.length - 1 ? "/" : null}
        </span>
        <wbr />
      </Fragment>
    ));
  }
  if (type !== "Code") return text;
  return (
    <span data-table-path="">
      {splitCode(text).map((part, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- static text fragments
        <Fragment key={index}>
          {index > 0 ? <wbr /> : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

function textMeasurer(table: HTMLTableElement, mobile: boolean): TextMeasurer {
  const ctx = table.ownerDocument.createElement("canvas").getContext("2d");
  const style = getComputedStyle(table);
  const size = parseFloat(style.fontSize);
  const fonts = {
    body: size + "px " + style.fontFamily,
    mono: size + "px " + style.getPropertyValue("--font-mono").trim(),
    header: "600 " + (mobile ? 11 : 12) + "px " + style.fontFamily,
  };
  const cache = new Map<string, number>();
  return (text, font) => {
    if (!ctx) return text.length * 8;
    const key = font + text;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    ctx.font = fonts[font];
    const width = ctx.measureText(text).width;
    cache.set(key, width);
    return width;
  };
}

// Only full-width messages in a centered timeline lane can borrow the row's margins.
// A nested scroller or clipped panel remains its own boundary.
function timelineFrame(container: HTMLElement) {
  const lane = container.closest<HTMLElement>(".messages-timeline-row-frame > .chat-content-lane");
  if (!lane || container.closest("li,blockquote,details,.user-message-markdown")) return null;
  for (let el = container.parentElement; el && el !== lane; el = el.parentElement) {
    if (getComputedStyle(el).overflowX !== "visible") return null;
  }
  return lane.parentElement;
}

function measureRoom(container: HTMLElement, frame: HTMLElement | null) {
  const spine = container.clientWidth;
  if (!frame || spine <= 520) return spine;
  const rect = container.getBoundingClientRect(),
    bounds = frame.getBoundingClientRect();
  const left = rect.left - bounds.left,
    right = bounds.right - rect.right;
  if (Math.abs(left - right) > 2) return spine;
  return spine + 2 * Math.max(0, Math.floor(Math.min(left, right)) - 8);
}

type TableLayoutMode = "grid" | "fold" | "pan" | "cards";
const LAYOUT_RANK: Record<TableLayoutMode, number> = {
  grid: 0,
  fold: 1,
  pan: 2,
  cards: 3,
};

function setTableRoles(table: HTMLTableElement, cells: HTMLTableCellElement[][]) {
  if (!table.hasAttribute("role")) table.setAttribute("role", "table");
  for (const section of [table.tHead, ...Array.from(table.tBodies)]) {
    if (section && !section.hasAttribute("role")) section.setAttribute("role", "rowgroup");
  }
  for (const [r, row] of cells.entries()) {
    const tr = row[0]?.parentElement;
    if (tr && !tr.hasAttribute("role")) tr.setAttribute("role", "row");
    for (const [i, cell] of row.entries()) {
      if (!cell.hasAttribute("role")) {
        cell.setAttribute("role", r === 0 ? "columnheader" : i === 0 ? "rowheader" : "cell");
      }
    }
  }
}

function prepareGrid(table: HTMLTableElement, mobile: boolean, streaming: boolean) {
  const head = table.tHead?.rows[0];
  if (
    !head ||
    !head.cells.length ||
    table.tHead?.rows.length !== 1 ||
    table.tFoot ||
    table.querySelector("table,[colspan],[rowspan],colgroup,caption")
  )
    return;
  const cells = Array.from(table.rows, (row) => Array.from(row.cells));
  if (cells.some((row) => row.length !== head.cells.length)) return;
  const headers = Array.from(head.cells, (cell) => cell.textContent.trim());
  const allRows = cells.slice(1).map((row) => row.map((cell) => cell.textContent.trim()));
  // Exclude the trailing in-progress row while streaming so a half-written cell never flips column types.
  const rows = streaming && allRows.length > 1 ? allRows.slice(0, -1) : allRows;
  const align = Array.from(head.cells, (cell) => cell.style.textAlign || cell.align);
  const grid = prepareTable({ headers, rows, align }, textMeasurer(table, mobile));
  const rich = !!table.querySelector("[data-markdown-math],img,pre,input,button");
  const { types, metrics } = grid;
  const status = types.indexOf("Status", 1);
  setTableRoles(table, cells);
  for (const [r, row] of cells.entries()) {
    for (const [i, cell] of row.entries()) {
      const metric = metrics.indexOf(i);
      cell.dataset.colKind = types[i];
      cell.dataset.align = cell.style.textAlign || cell.align || grid.align[i];
      cell.dataset.field =
        i === 0 ? "anchor" : metric >= 0 ? "metric" : status === i ? "status" : "detail";
      if (r > 0) {
        cell.dataset.cellType = classifyCellZeroRegex(allRows[r - 1]![i]);
        cell.dataset.heading = headers[i];
      }
      if (metric >= 0) cell.style.setProperty("--metric-track", String(metric + 2));
    }
  }

  return { grid, rich, head };
}

function useTableLayout(children: ReactNode, streaming: boolean, raw: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<{ spine: number; widths: number[]; layout: TableLayoutMode | null }>({
    spine: 0,
    widths: [],
    layout: null,
  });
  const [adaptive, setAdaptive] = useState<"cards" | "fold" | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure rendered Markdown and the clipping lane after each streamed block or pane resize.
  useLayoutEffect(() => {
    const container = ref.current;
    const table = container?.querySelector("table");
    if (!container || !table || children == null) return;
    const frame = timelineFrame(container);
    let prepared: ReturnType<typeof prepareGrid>;
    let mobile: boolean | undefined;
    let lastSpine = 0,
      lastRoom = 0;
    function update() {
      if (!container || !table) return;
      const spine = container.clientWidth,
        room = measureRoom(container, frame);
      if (!spine || (spine === lastSpine && room === lastRoom)) return;
      lastSpine = spine;
      lastRoom = room;
      const small = spine <= 520;
      if (mobile !== small) {
        mobile = small;
        table.toggleAttribute("data-mobile", mobile);
        prepared = prepareGrid(table, mobile, streaming);
      }
      if (!prepared) {
        delete table.dataset.layout;
        container.removeAttribute("data-breakout");
        container.style.removeProperty("--table-view");
        setAdaptive(null);
        return;
      }
      const { grid, rich, head } = prepared;
      const result = grid.solve(spine, room, rich);
      let effectiveLayout: TableLayoutMode = result.layout;
      if (streaming && previous.current.spine === spine && previous.current.layout) {
        const held = previous.current.layout;
        if (LAYOUT_RANK[effectiveLayout] < LAYOUT_RANK[held]) {
          effectiveLayout = held === "fold" && !result.canFold ? "cards" : held;
        }
      }
      const canSwitch =
        effectiveLayout === "fold" || effectiveLayout === "cards" ? effectiveLayout : null;
      setAdaptive(canSwitch);
      const { metrics, metricWidths } = result;
      const widths = streaming
        ? dampStreamingWidths(
            previous.current.spine === spine ? previous.current.widths : [],
            result.widths,
          )
        : result.widths;
      previous.current = {
        spine,
        widths: streaming ? widths : [],
        layout: streaming ? effectiveLayout : null,
      };
      const width = widths.reduce((a, b) => a + b, 0);
      const view = streaming
        ? Math.min(room, Math.max(result.viewport, Math.min(width, spine)))
        : result.viewport;
      container.toggleAttribute("data-breakout", view > spine);
      container.style.setProperty("--table-view", view + "px");
      table.dataset.layout = raw && canSwitch ? result.gridLayout : effectiveLayout;
      table.toggleAttribute("data-compact", result.compact);
      table.style.setProperty("--table-width", width + "px");
      table.style.setProperty("--anchor-cap", Math.min(Math.floor(spine * 0.38), 148) + "px");
      table.style.setProperty(
        "--fold-tracks",
        "minmax(0, 1fr) " + metricWidths.map((w) => w + "px").join(" "),
      );
      table.style.setProperty(
        "--metric-span",
        String(metrics.length >= 3 && metrics.length % 3 === 0 ? 2 : 3),
      );
      for (const [i, cell] of Array.from(head.cells).entries()) {
        cell.style.setProperty("--track", widths[i] + "px");
      }
    }
    update();
    // Folding changes the observed row height. Apply width changes outside the
    // observer delivery to avoid triggering another layout in the same batch.
    const view = container.ownerDocument.defaultView;
    if (!view) return;
    let pending = 0;
    const stop = observeResize(frame ? [container, frame] : container, () => {
      if (
        pending ||
        (container.clientWidth === lastSpine && measureRoom(container, frame) === lastRoom)
      )
        return;
      pending = view.requestAnimationFrame(() => {
        pending = 0;
        update();
      });
    });
    return () => {
      stop();
      if (pending) view.cancelAnimationFrame(pending);
    };
  }, [children, streaming, raw]);
  return { ref, adaptive };
}

export function MarkdownTable(props: ComponentProps<"table"> & { streaming?: boolean }) {
  const nested = use(InsideMarkdownTable);
  const { streaming = false, ...tableProps } = props;
  if (nested) return <table {...tableProps} />;
  return <ResponsiveTable {...tableProps} streaming={streaming} />;
}

function ResponsiveTable({
  children,
  streaming,
  ...props
}: ComponentProps<"table"> & { streaming: boolean }) {
  const [raw, setRaw] = useState(false);
  const { ref: containerRef, adaptive } = useTableLayout(children, streaming, raw);

  const gt = useGT();

  const {
    copyToClipboard,
    copyPngToClipboard,
    isCopied: copied,
  } = useCopyToClipboard<TableCopyFormat>({
    timeout: 1200,
    onError: (cause, format) =>
      reportMarkdownActionFailure({ operation: "copy-table", format }, cause),
  });
  const copyLabel = copied ? gt`Copied` : gt`Copy table`;
  // Insecure origins (plain http over a LAN or tailnet) have no async clipboard for images.
  const canCopyPng =
    typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";

  const handleCopy = (format: TableTextFormat) => {
    const table = containerRef.current?.querySelector("table");
    if (!table) return;
    const text = TABLE_COPY_SERIALIZERS[format](table);
    // Plain-text targets get the markup; rich targets (mail, docs, wikis) paste a real table.
    copyToClipboard(
      text,
      format,
      format === "html" ? { "text/html": `<meta charset="utf-8">${text}` } : undefined,
      { requireHtml: format === "html" },
    );
  };

  const handleCopyForChat = () => {
    const table = containerRef.current?.querySelector("table");
    if (!table) return;
    const { text, html } = serializeTableElementForChat(table);
    copyToClipboard(text, "chat", { "text/html": html });
  };

  const handleCopyPng = () => {
    const table = containerRef.current?.querySelector("table");
    if (!table) return;
    copyPngToClipboard(() => renderTablePng(table), "png");
  };

  return (
    <div ref={containerRef} className="chat-markdown-table-container">
      <div className="chat-table-view">
        <ScrollArea radius="none" chainVerticalScroll observeContent className="w-full max-w-full">
          <InsideMarkdownTable value={true}>
            <table {...props}>{children}</table>
          </InsideMarkdownTable>
        </ScrollArea>
        {/* Stays within the row's px-1: the chat lane clips sideways overflow. */}
        <div className="mt-0.5 -mx-1 flex items-center justify-end gap-2 select-none">
          {adaptive ? (
            <Button type="button" variant="ghost-muted" size="compact" onClick={() => setRaw(!raw)}>
              {raw ? (adaptive === "cards" ? gt`Cards` : gt`Compact`) : gt`Grid`}
            </Button>
          ) : null}
          <Menu>
            <SharedTooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={copyLabel}
                    />
                  }
                />
              }
              label={copyLabel}
            >
              {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
            </SharedTooltipTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => handleCopy("markdown")}>
                <T>Copy as Markdown</T>
              </MenuItem>
              <MenuItem onClick={() => handleCopy("csv")}>
                <T>Copy as CSV</T>
              </MenuItem>
              <MenuItem onClick={() => handleCopy("html")}>
                <T>Copy as HTML</T>
              </MenuItem>
              <MenuItem onClick={handleCopyForChat}>
                <T>Copy for chat apps</T>
              </MenuItem>
              {canCopyPng ? (
                <MenuItem onClick={handleCopyPng}>
                  <T>Copy as PNG</T>
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
      </div>
    </div>
  );
}
