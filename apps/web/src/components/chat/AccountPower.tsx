import type { ServerProvider } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "~/lib/utils";

export function accountPower(
  provider: ServerProvider | undefined,
  model: string | undefined,
  now: number,
) {
  const limits = provider?.usageLimits;
  if (!provider || !limits || limits.needsUsageAccess || limits.unavailable) return null;
  if (now - Date.parse(limits.checkedAt) > 15 * 60_000) return null;
  if (limits.zeroSpendCap) return { value: 0, label: "" };
  const plan =
    provider.driver === "codex" &&
    limits.windows.some((w) => w.id === "primary" || w.id === "secondary");
  let lowest = null;
  let expired = false;
  for (const w of limits.windows) {
    if (plan && w.id === "individual") continue;
    if (w.modelIds && (!model || !w.modelIds.includes(model))) continue;
    if (w.providerIds && (!model || !w.providerIds.includes(model.split("/")[0] ?? ""))) continue;
    if (w.resetsAt && Date.parse(w.resetsAt) <= now) {
      expired = true;
      continue;
    }
    if (!lowest || w.usedPercent > lowest.usedPercent) lowest = w;
  }
  if (!lowest || (expired && lowest.usedPercent < 100)) return null;
  const value = lowest.usedPercent >= 100 ? 0 : Math.max(1, remainingPercent(lowest));
  return { value, label: lowest.label };
}

export function useAccountPower(provider: ServerProvider | undefined, model?: string) {
  const gt = useGT();
  const minute = useNowMinute();
  const result = accountPower(provider, model, Date.parse(`${minute}:00Z`));
  if (!result) return { value: null, label: gt`Usage unavailable` };
  const left = gt`${{ percent: result.value }}% remaining`;
  return { value: result.value, label: result.label ? `${result.label} · ${left}` : left };
}

export function AccountPower({ power }: { power: ReturnType<typeof useAccountPower> }) {
  const { value, label } = power;
  return (
    <span
      data-quota={value ?? "unknown"}
      role="img"
      aria-label={label}
      className={cn(
        "flex h-4 w-1 shrink-0 items-end overflow-hidden rounded-full bg-foreground/10",
        value === null && "border border-dashed border-muted-foreground/65 bg-transparent",
        value === 0 && "border border-destructive bg-destructive/10",
      )}
    >
      {value !== null && value > 0 ? (
        <span
          className={cn(
            "min-h-px w-full rounded-full",
            value <= 15 ? "bg-destructive" : value <= 35 ? "bg-warning" : "bg-success",
          )}
          style={{ height: `${value}%` }}
        />
      ) : null}
    </span>
  );
}
