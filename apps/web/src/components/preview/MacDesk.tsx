import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type DesktopPreviewWebviewConfig,
} from "@t3tools/contracts";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { T, useGT } from "gt-react";
import { Monitor, RefreshCw, X } from "lucide-react";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { useEnvironmentScope } from "~/state/session";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { previewBridge } from "./previewBridge";

// Private build. These are the two paired environment identities, never display names.
const work1 = "1341e4be-d935-40e1-9259-978790b3f33a";
const mac = "4c0f3ee9-3b85-4501-87a2-9a8b69d1bc0d";
const selectionSchema = Schema.NullOr(Schema.String);
const desk = "https://supply-ops.moonsleep.co/";

export function MacDeskSwitch({
  environmentId,
  scope,
  children,
}: {
  environmentId: EnvironmentId;
  scope: string;
  children: (action?: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const [generation, reload] = useState(0);
  const primary = usePrimaryEnvironmentId();
  const localAccess = useEnvironmentScope(primary, AuthPreviewOperateScope);
  const remoteAccess = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const { profiles } = useBrowserDefaults();
  const [selection, select] = useLocalStorage(`t3code:mac-desk:${scope}`, null, selectionSchema);
  const chrome = profiles.filter(
    (p) => p.kind === "persistent" && p.id !== "default" && /^Chrome(?: [0-9]+)?$/.test(p.name),
  );
  const original = chrome.find((p) => p.name === "Chrome");
  const allowed =
    primary === mac &&
    environmentId === work1 &&
    localAccess &&
    remoteAccess &&
    !!previewBridge?.getPreviewConfig;
  const selected = allowed && chrome.find((p) => p.id === selection);
  if (!allowed || !original || !primary) return children();
  if (!selected) {
    return children(
      <button
        type="button"
        className="flex shrink-0 items-center gap-1 rounded-md border border-border px-1.5 py-1 text-xs font-medium hover:bg-accent"
        aria-description={gt`Open Operations here with the Mac’s saved Chrome sign-ins`}
        onClick={() => select(original.id)}
      >
        <Monitor className="size-3.5" />
        <T>Mac desk</T>
      </button>,
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex items-center gap-2 border-b px-2 py-1.5 text-xs">
        <Monitor className="size-4 shrink-0" />
        <span className="shrink-0 font-medium">
          <T>Mac desk</T>
        </span>
        <select
          aria-label={gt`Mac browser profile`}
          className="min-w-0 truncate rounded-md border bg-background px-1.5 py-1"
          value={selected.id}
          onChange={(event) => select(event.currentTarget.value)}
        >
          {chrome.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="ml-auto flex shrink-0 items-center gap-1 rounded-md p-1 hover:bg-accent"
          aria-label={gt`Close Mac desk`}
          onClick={() => select(null)}
        >
          <X className="size-4" />
          <T>Close</T>
        </button>
      </div>
      <LocalDesk
        key={JSON.stringify([selected.id, generation])}
        primary={primary}
        profileId={selected.id}
        onReload={() => reload((n) => n + 1)}
      />
    </div>
  );
}

// No server tab registration, URL input from work1, shared history or remote controls.
// Electron fixes storage at attachment. Remount on every profile change.
function LocalDesk({
  primary,
  profileId,
  onReload,
}: {
  primary: EnvironmentId;
  profileId: string;
  onReload: () => void;
}) {
  const gt = useGT();
  const [config, configure] = useState<DesktopPreviewWebviewConfig | null>(null);
  const [error, fail] = useState(false);
  const [host, showHost] = useState<string | null>(null);
  const guest = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request the local Electron session only while the selected profile is mounted
  useEffect(() => {
    let active = true;
    void previewBridge?.getPreviewConfig(primary, profileId, false).then(
      (result) => {
        if (!active) return;
        if (result.partition.startsWith("persist:t3code-preview-profile-")) configure(result);
        else fail(true);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [primary, profileId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attach native navigation and failure listeners to the new guest before its first paint
  useLayoutEffect(() => {
    const view = guest.current;
    if (!view || !config) return;
    const update = (event: Event) => {
      if ("url" in event && typeof event.url === "string") {
        const url = URL.parse(event.url);
        showHost(url?.protocol === "https:" ? url.hostname : "");
      }
    };
    const failure = (event: Event) => {
      if ("isMainFrame" in event && !event.isMainFrame) return;
      if ("errorCode" in event && event.errorCode === -3) return;
      fail(true);
    };
    view.addEventListener("did-navigate", update);
    view.addEventListener("did-fail-load", failure);
    view.addEventListener("render-process-gone", failure);
    return () => {
      view.removeEventListener("did-navigate", update);
      view.removeEventListener("did-fail-load", failure);
      view.removeEventListener("render-process-gone", failure);
    };
  }, [config]);
  return (
    <>
      <div className="flex items-center gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
        <span className="truncate" role="status">
          {error
            ? gt`Could not open the Mac desk`
            : host === null
              ? gt`Opening Operations…`
              : host || gt`Unverified address`}
        </span>
        <button
          type="button"
          className="ml-auto rounded-md p-1 hover:bg-accent"
          aria-label={gt`Reload Operations`}
          onClick={onReload}
        >
          <RefreshCw className="size-3.5" />
        </button>
      </div>
      {config && !error ? (
        <webview
          ref={(node) => {
            guest.current = node;
          }}
          partition={config.partition}
          webpreferences={config.webPreferences}
          {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
          src={desk}
          className="flex min-h-0 flex-1"
        />
      ) : null}
    </>
  );
}
