import * as React from "react";

import { cn } from "~/lib/utils";

export const ledgerTable = cn(
  "w-full border-separate border-spacing-0 tabular-nums [&_th]:align-bottom [&_th]:leading-tight [&_th]:whitespace-normal [&_th]:text-balance",
  "[&_tr:not(:last-child)>td]:border-b [&_tr:not(:last-child)>td]:border-border/50 [&_th]:border-b",
  "[&_tr>:first-child:not(:only-child)]:sticky [&_tr>:first-child:not(:only-child)]:start-0 [&_tr>:first-child:not(:only-child)]:z-1 [&_tr>:first-child:not(:only-child)]:bg-(--table-surface,var(--card))",
  "[&_td.text-right]:whitespace-nowrap in-data-overflow-x-start:[&_tr>:first-child:not(:only-child)]:shadow-md",
  "[&_[data-align=right]:has(+[data-align=left])]:pe-[11px] [&_[data-align=right]+[data-align=left]]:ps-[11px]",
);

function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <table
        data-slot="table"
        className={cn(ledgerTable, "caption-bottom text-xs", className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead data-slot="table-header" className={className} {...props} />;
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={className} {...props} />;
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted",
        className,
      )}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 p-2 text-start font-medium text-foreground data-[align=right]:text-right [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "p-2 align-middle data-[align=right]:text-right data-[align=right]:whitespace-nowrap data-[align=right]:[&_input]:text-right data-[align=right]:[&_input]:tabular-nums [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

export { Table, TableHeader, TableBody, TableHead, TableRow, TableCell };
