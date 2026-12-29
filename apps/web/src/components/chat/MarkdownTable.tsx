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
  if (type === "Id" && text.length >= 14) return <TableIdentifier text={text} />;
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

function TableIdentifier({ text }: { text: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const gt = useGT();
  return (
    <span data-table-id="">
      <span>{text}</span>
      <button
        type="button"
        className="hidden"
        data-preview={isCopied ? text : text.slice(0, 5) + "…" + text.slice(-4)}
        aria-label={isCopied ? gt`Copied` : gt`Copy`}
        onClick={() => copyToClipboard(text)}
      />
    </span>
  );
}

function textMeasurer(table: HTMLTableElement): TextMeasurer {
  const ctx = table.ownerDocument.createElement("canvas").getContext("2d");
  const style = getComputedStyle(table);
  const body = style.fontFamily;
  const mono = style.getPropertyValue("--font-mono").trim() || "monospace";
  const desktop =
    parseFloat(getComputedStyle(table.ownerDocument.documentElement).fontSize) * 0.875;
  const bold = new Set<string>();
  for (const el of table.querySelectorAll("td :is(strong, b)")) {
    const cellText = el.closest("td")?.textContent.trim();
    if (!cellText) continue;
    bold.add(cellText);
    for (const token of cellText.split(/\s+/)) {
      if (token) bold.add(token);
    }
  }
  const cache = new Map<string, number>();
  return (text, font, size = font === "header" ? 12 : desktop) => {
    if (!ctx) return text.length * 8;
    const isBold = font === "body" && bold.has(text);
    const key = font + (isBold ? "b" : "") + size + ":" + text;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    ctx.font =
      (isBold ? "700 " : font === "header" || font === "title" ? "600 " : "") +
      size +
      "px " +
      (font === "mono" ? mono : body);
    // Match rendered `font-variant-numeric: tabular-nums` so narrow proportional "1"s never under-measure fixed tracks.
    const measured = font !== "mono" ? text.replace(/\d/g, "0") : text;
    const width = ctx.measureText(measured).width;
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

function prepareGrid(table: HTMLTableElement, streaming: boolean) {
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
  const align = Array.from(head.cells, (cell) => cell.style.textAlign || cell.align);
  const grid = prepareTable({ headers, rows: allRows, align }, textMeasurer(table), streaming);
  const rich = !!table.querySelector(
    "[data-markdown-math],img,pre,input,button:not([data-preview])",
  );
  const { types } = grid;
  setTableRoles(table, cells);
  for (const [r, row] of cells.entries()) {
    for (const [i, cell] of row.entries()) {
      cell.dataset.colKind = types[i];
      cell.dataset.align = cell.style.textAlign || cell.align || grid.align[i];
      if (r > 0) {
        cell.dataset.cellType =
          grid.categories[i]?.[r - 1] ?? classifyCellZeroRegex(allRows[r - 1]![i]);
        cell.dataset.heading = headers[i];
      }
    }
  }
  return { grid, rich, cells };
}

type Layout = ReturnType<ReturnType<typeof prepareTable>["solve"]>;

function applyTracks(cells: HTMLTableCellElement[][], plan: Layout, canonical: Layout) {
  const { cards, foldedColumns, bareFoldColumns, pads } = plan;
  for (const [r, row] of cells.entries()) {
    for (const [i, cell] of row.entries()) {
      if (r === 0) cell.style.setProperty("--track", canonical.widths[i] + "px");
      if (!plan.mobile) continue;
      cell.toggleAttribute("data-fold", foldedColumns.includes(i));
      cell.toggleAttribute(
        "data-prefix",
        foldedColumns.includes(i) && !bareFoldColumns.includes(i),
      );
      cell.toggleAttribute("data-hero", cards?.hero === i);
      cell.toggleAttribute("data-wide", cards?.wide.includes(i) || plan.types[i] === "Prose");
      if (pads) {
        cell.style.setProperty("--pad-start", pads.start[i] + "px");
        cell.style.setProperty("--pad-end", pads.end[i] + "px");
        cell.style.setProperty("--mobile-track", plan.widths[i] + "px");
      }
    }
  }
}

function useTableLayout(children: ReactNode, streaming: boolean, raw: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<Layout | undefined>(undefined);
  const wasStreaming = useRef(false);
  const interacted = useRef(false);
  const [adaptive, setAdaptive] = useState<"cards" | "fold" | null>(null);
  const [cue, setCue] = useState<{ visible: number; total: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure rendered Markdown and the clipping lane after each streamed block or pane resize.
  useLayoutEffect(() => {
    const container = ref.current;
    const table = container?.querySelector("table");
    if (!container || !table || children == null) return;
    const frame = timelineFrame(container);
    const prepared = prepareGrid(table, streaming);
    if (!prepared) {
      delete table.dataset.layout;
      table.removeAttribute("data-mobile");
      container.removeAttribute("data-breakout");
      container.style.removeProperty("--table-view");
      setAdaptive(null);
      setCue(null);
      previous.current = undefined;
      return;
    }
    const { grid, rich, cells } = prepared;
    let lastSpine = 0,
      lastRoom = 0;
    function update() {
      if (!container || !table) return;
      const spine = container.clientWidth,
        room = measureRoom(container, frame);
      if (!spine || (spine === lastSpine && room === lastRoom)) return;
      lastSpine = spine;
      lastRoom = room;
      const prior = previous.current;
      const options = {
        previous: prior,
        streaming: streaming || wasStreaming.current,
        interacted: interacted.current,
      };
      const result = grid.solve(spine, room, rich, options);
      if (streaming && !result.mobile) {
        result.widths = dampStreamingWidths(
          prior && !prior.mobile ? prior.widths : [],
          result.widths,
        );
        result.viewport = Math.min(
          room,
          Math.max(
            result.viewport,
            result.widths.reduce((a, b) => a + b, 0),
          ),
        );
      }
      previous.current = streaming && result.mobile && cells.length < 3 ? undefined : result;
      wasStreaming.current = streaming;
      const toggle = result.layout === "fold" || result.layout === "cards" ? result.layout : null;
      setAdaptive(toggle);
      const canonical = toggle ? grid.solve(spine, room, true, options) : result;
      const plan = raw && toggle ? canonical : result;
      const { peek } = plan;
      setCue(peek ? { visible: peek.fullColumns, total: peek.totalColumns } : null);
      container.toggleAttribute("data-breakout", plan.viewport > spine);
      container.style.setProperty("--table-view", plan.viewport + "px");
      container.style.setProperty("--anchor-width", (plan.widths[0] ?? 0) + "px");
      table.dataset.layout = plan.layout;
      table.toggleAttribute("data-mobile", plan.mobile);
      table.toggleAttribute("data-measured", !!plan.pads);
      table.toggleAttribute("data-matrix", !!peek);
      table.toggleAttribute("data-compact", plan.compact);
      table.style.setProperty("--table-width", canonical.widths.reduce((a, b) => a + b, 0) + "px");
      table.style.setProperty("--metric-span", String(6 / (plan.cards?.columns ?? 1)));
      applyTracks(cells, plan, canonical);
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
  const freeze = () => {
    if (streaming) interacted.current = true;
  };
  return { ref, adaptive, cue, freeze };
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
  const { ref: containerRef, adaptive, cue, freeze } = useTableLayout(children, streaming, raw);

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
        <ScrollArea
          onPointerDownCapture={freeze}
          onScrollCapture={freeze}
          radius="none"
          chainVerticalScroll
          observeContent
          className="w-full max-w-full"
        >
          <InsideMarkdownTable value={true}>
            <table {...props}>{children}</table>
          </InsideMarkdownTable>
        </ScrollArea>
        {/* Stays within the row's px-1: the chat lane clips sideways overflow. */}
        <div className="mt-0.5 -mx-1 flex items-center justify-end gap-2 select-none">
          {cue ? (
            <span className="chat-table-swipe-cue me-auto ps-1 text-2xs leading-4 text-muted-foreground transition-opacity">{gt`${{ visible: cue.visible }} of ${{ total: cue.total }} columns · swipe`}</span>
          ) : null}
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
