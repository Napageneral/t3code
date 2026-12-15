import { describe, expect, it, vi } from "vite-plus/test";
import { type EnvironmentId } from "@t3tools/contracts";

import { browserImportDestination, clearBrowserProfileData } from "./IntegrationsSettings";

const environmentId = "environment-a" as EnvironmentId;
const secondEnvironmentId = "environment-b" as EnvironmentId;

describe("clearBrowserProfileData with server browsers", () => {
  it("clears server-hosted profiles without a desktop bridge", async () => {
    const clear = vi.fn().mockResolvedValue(undefined);
    await clearBrowserProfileData(null, [environmentId, secondEnvironmentId], "profile-a", {
      environmentIds: [secondEnvironmentId],
      clear,
    });
    expect(clear).toHaveBeenCalledExactlyOnceWith(secondEnvironmentId, "profile-a");
  });

  it("clears both copies and fails when the server copy fails", async () => {
    const bridge = {
      clearCookies: vi.fn().mockResolvedValue(undefined),
      clearCache: vi.fn().mockResolvedValue(undefined),
    };
    const failure = new Error("server failed");
    await expect(
      clearBrowserProfileData(bridge, [environmentId], "profile-a", {
        environmentIds: [environmentId],
        clear: vi.fn().mockRejectedValue(failure),
      }),
    ).rejects.toBe(failure);
    expect(bridge.clearCookies).toHaveBeenCalledWith(environmentId, "profile-a");
  });
});

describe("browser import destination", () => {
  it("targets the selected desktop partition and never redirects an offline selection", () => {
    const host = { environmentId };
    const remote = { environmentId: secondEnvironmentId };
    expect(browserImportDestination(host, [secondEnvironmentId], [host, remote])).toBe(remote);
    expect(browserImportDestination(host, [secondEnvironmentId], [host])).toBeUndefined();
    expect(browserImportDestination(host, [], [host])).toBeUndefined();
    expect(
      browserImportDestination(host, [environmentId, secondEnvironmentId], [host]),
    ).toBeUndefined();
    expect(browserImportDestination(host, null, [remote, host])).toBe(host);
  });
});
