// oxlint-disable effecttsgo/node-builtin-import -- Linux reflink probing/cloning uses cp(1), lstat and rm directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

export class CheckoutCloneError extends Schema.TaggedError<CheckoutCloneError>()(
  "CheckoutCloneError",
  {
    source: Schema.String,
    destination: Schema.String,
    errno: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Could not clone ${this.source} to ${this.destination}${this.errno === undefined ? "" : ` (errno ${this.errno})`}.`;
  }
}

/**
 * Copies a file or a whole folder copy-on-write in one call, sharing data blocks until either
 * copy changes. The destination must not exist. Undefined where the platform has no such call.
 */
export const CheckoutCloner = Context.Reference<
  ((source: string, destination: string) => Effect.Effect<void, CheckoutCloneError>) | undefined
>("t3/vcs/CheckoutCloner", { defaultValue: () => undefined });

// A single-executable server resolves packages on disk only through `require`.
const requireForFfi = NodeModule.createRequire(import.meta.url);

function execCp(cpBinary: string, args: ReadonlyArray<string>): Promise<void> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(cpBinary, args, { windowsHide: true }, (error, _stdout, stderr) => {
      if (error) {
        const message = stderr.trim();
        reject(message ? new Error(message, { cause: error }) : error);
        return;
      }
      resolve();
    });
  });
}

async function findExistingAncestor(directory: string): Promise<string | null> {
  let current = NodePath.resolve(directory);
  while (true) {
    try {
      const info = await NodeFSP.stat(current);
      if (info.isDirectory()) return current;
    } catch {
      // Walk up until an existing parent directory is found.
    }
    const parent = NodePath.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function shareDevice(left: string, right: string): Promise<boolean> {
  const [leftAncestor, rightAncestor] = await Promise.all([
    findExistingAncestor(left),
    findExistingAncestor(right),
  ]);
  if (leftAncestor === null || rightAncestor === null) return false;
  try {
    const [leftStat, rightStat] = await Promise.all([
      NodeFSP.stat(leftAncestor),
      NodeFSP.stat(rightAncestor),
    ]);
    return leftStat.dev === rightStat.dev;
  } catch {
    return false;
  }
}

/**
 * Probes whether `directory` (or its nearest existing ancestor) resides on a Linux filesystem that
 * supports copy-on-write reflinks via `cp --reflink=always`.
 */
export const probeLinuxReflink = Effect.fn("CheckoutCloner.probeLinuxReflink")(function* (
  directory: string,
  options?: { readonly cpBinary?: string },
) {
  const cpBinary = options?.cpBinary ?? "cp";
  return yield* Effect.tryPromise({
    try: async () => {
      const targetDir = await findExistingAncestor(directory);
      if (targetDir === null) return false;
      const token = NodeCrypto.randomUUID();
      const source = NodePath.join(targetDir, `.t3-reflink-probe-${token}-src`);
      const destination = NodePath.join(targetDir, `.t3-reflink-probe-${token}-dst`);
      try {
        await NodeFSP.writeFile(source, "x");
        await execCp(cpBinary, ["--reflink=always", "--", source, destination]);
        return true;
      } catch {
        return false;
      } finally {
        await Promise.all([
          NodeFSP.rm(source, { force: true }).catch(() => {}),
          NodeFSP.rm(destination, { force: true }).catch(() => {}),
        ]);
      }
    },
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false));
});

/**
 * Clones a file or directory hierarchy on Linux using `cp -a -T --reflink=always`.
 * Matches `clonefile(2)` semantics: fails with EEXIST if `destination` already exists, never
 * falls back to a full data copy, and removes any partial destination on failure.
 */
export function makeLinuxReflinkCloner(options?: {
  readonly cpBinary?: string;
}): (source: string, destination: string) => Effect.Effect<void, CheckoutCloneError> {
  const cpBinary = options?.cpBinary ?? "cp";
  return Effect.fn("CheckoutCloner.cpReflink")(function* (source: string, destination: string) {
    const exists = yield* Effect.tryPromise({
      try: async () => {
        try {
          await NodeFSP.lstat(destination);
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return false;
          throw error;
        }
      },
      catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
    });
    if (exists) {
      return yield* new CheckoutCloneError({
        source,
        destination,
        errno: NodeOS.constants.errno.EEXIST,
      });
    }
    yield* Effect.tryPromise({
      try: async () => {
        try {
          await execCp(cpBinary, ["-a", "-T", "--reflink=always", "--", source, destination]);
        } catch (cause) {
          await NodeFSP.rm(destination, { recursive: true, force: true }).catch(() => {});
          throw cause;
        }
      },
      catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
    });
  });
}

/**
 * Whether this host can clone worktrees copy-on-write: always on macOS (APFS `clonefile(2)`),
 * and on Linux when `cacheDir` and `worktreesDir` share a reflink-capable filesystem (e.g. XFS
 * with `reflink=1` or Btrfs).
 */
export const supportsFastWorktreeCheckout = Effect.fn(
  "CheckoutCloner.supportsFastWorktreeCheckout",
)(function* (input: {
  readonly cacheDir: string;
  readonly worktreesDir: string;
  readonly cpBinary?: string;
}) {
  const platform = yield* HostProcess.Platform;
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;
  const sameVolume = yield* Effect.tryPromise({
    try: () => shareDevice(input.cacheDir, input.worktreesDir),
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false));
  if (!sameVolume) return false;
  return yield* probeLinuxReflink(
    input.cacheDir,
    input.cpBinary === undefined ? undefined : { cpBinary: input.cpBinary },
  );
});

/**
 * Platform copy-on-write folder cloner: macOS `clonefile(2)` via `ffi-rs`, or Linux
 * `cp -a -T --reflink=always` when the cache and worktrees directories share a reflink-capable
 * filesystem; elsewhere undefined.
 */
export const layer = Layer.effect(
  CheckoutCloner,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform === "linux") {
      const serverConfig = Option.getOrUndefined(
        yield* Effect.serviceOption(ServerConfig.ServerConfig),
      );
      const supported =
        serverConfig !== undefined
          ? yield* supportsFastWorktreeCheckout({
              cacheDir: serverConfig.worktreeCheckoutCacheDir,
              worktreesDir: serverConfig.worktreesDir,
            })
          : yield* probeLinuxReflink(NodeOS.tmpdir());
      return supported ? makeLinuxReflinkCloner() : undefined;
    }
    if (platform !== "darwin") return undefined;
    const loadClonefile = yield* Effect.cached(
      Effect.try({
        try: () => {
          const { DataType, load, open } = requireForFfi("ffi-rs") as typeof import("ffi-rs");
          open({ library: "t3-libsystem", path: "/usr/lib/libSystem.B.dylib" });
          return (source: string, destination: string) =>
            load({
              library: "t3-libsystem",
              funcName: "clonefile",
              retType: DataType.I32,
              paramsType: [DataType.String, DataType.String, DataType.I32],
              // CLONE_NOFOLLOW: clone a symlink itself rather than its target.
              paramsValue: [source, destination, 0x0001],
              errno: true,
              // A large folder takes hundreds of milliseconds; keep it off the event loop.
              runInNewThread: true,
            });
        },
        catch: (cause) =>
          new CheckoutCloneError({ source: "ffi-rs", destination: "clonefile", cause }),
      }),
    );
    return Effect.fn("CheckoutCloner.clonefile")(function* (source: string, destination: string) {
      const clonefile = yield* loadClonefile.pipe(
        Effect.mapError(
          (error) => new CheckoutCloneError({ source, destination, cause: error.cause }),
        ),
      );
      const result = yield* Effect.tryPromise({
        try: () => clonefile(source, destination),
        catch: (cause) => new CheckoutCloneError({ source, destination, cause }),
      });
      // ffi-rs types the errno form as a union with the plain return value.
      if (typeof result === "number" || result.value !== 0) {
        return yield* new CheckoutCloneError({
          source,
          destination,
          ...(typeof result === "number" ? {} : { errno: result.errnoCode }),
        });
      }
    });
  }),
);
