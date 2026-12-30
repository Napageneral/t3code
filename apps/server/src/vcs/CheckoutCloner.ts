// oxlint-disable effecttsgo/node-builtin-import -- Linux reflink probing/cloning uses cp(1), lstat, mkdir and rm directly.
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

const LINUX_REFLINK_MAX_WORKERS = 16;
const LINUX_REFLINK_MAX_DEPTH = 2;
const LINUX_REFLINK_FILE_BATCH = 200;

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

type ReflinkJob =
  | { readonly type: "files"; readonly destDir: string; readonly files: ReadonlyArray<string> }
  | { readonly type: "dir"; readonly src: string; readonly dst: string };

class AsyncSlotLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = Math.max(1, limit);
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

async function collectReflinkJobs(
  srcDir: string,
  dstDir: string,
  depth: number,
  maxDepth: number,
  jobs: Array<ReflinkJob>,
): Promise<void> {
  const entries = await NodeFSP.readdir(srcDir, { withFileTypes: true });
  const files: Array<string> = [];
  const subdirs: Array<string> = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      subdirs.push(entry.name);
    } else {
      files.push(NodePath.join(srcDir, entry.name));
    }
  }
  for (let start = 0; start < files.length; start += LINUX_REFLINK_FILE_BATCH) {
    jobs.push({
      type: "files",
      destDir: dstDir,
      files: files.slice(start, start + LINUX_REFLINK_FILE_BATCH),
    });
  }
  if (depth < maxDepth && subdirs.length > 0) {
    for (const name of subdirs) {
      const srcSub = NodePath.join(srcDir, name);
      const dstSub = NodePath.join(dstDir, name);
      const subStat = await NodeFSP.lstat(srcSub);
      await NodeFSP.mkdir(dstSub, { mode: subStat.mode & 0o7777 });
      await collectReflinkJobs(srcSub, dstSub, depth + 1, maxDepth, jobs);
    }
  } else {
    for (const name of subdirs) {
      jobs.push({
        type: "dir",
        src: NodePath.join(srcDir, name),
        dst: NodePath.join(dstDir, name),
      });
    }
  }
}

/**
 * Clones a file or directory hierarchy on Linux using parallel `cp -a --reflink=always`.
 * Matches `clonefile(2)` semantics: fails with EEXIST if `destination` already exists, never
 * falls back to a full data copy, preserves nanosecond mtimes/symlinks, and removes any partial
 * destination on failure.
 */
export function makeLinuxReflinkCloner(options?: {
  readonly cpBinary?: string;
  readonly maxWorkers?: number;
  readonly maxDepth?: number;
}): (source: string, destination: string) => Effect.Effect<void, CheckoutCloneError> {
  const cpBinary = options?.cpBinary ?? "cp";
  const maxDepth = options?.maxDepth ?? LINUX_REFLINK_MAX_DEPTH;
  const limiter = new AsyncSlotLimiter(options?.maxWorkers ?? LINUX_REFLINK_MAX_WORKERS);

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
          const sourceStat = await NodeFSP.lstat(source);
          if (!sourceStat.isDirectory() || maxDepth <= 0) {
            await limiter.run(() =>
              execCp(cpBinary, ["-a", "-T", "--reflink=always", "--", source, destination]),
            );
            return;
          }
          await NodeFSP.mkdir(destination, { mode: sourceStat.mode & 0o7777 });
          const jobs: Array<ReflinkJob> = [];
          await collectReflinkJobs(source, destination, 0, maxDepth, jobs);
          // oxlint-disable-next-line effecttsgo/promise-all-in-effect -- bounded by AsyncSlotLimiter across cp workers
          await Promise.all(
            jobs.map((job) =>
              limiter.run(() =>
                job.type === "files"
                  ? execCp(cpBinary, [
                      "-a",
                      "--reflink=always",
                      "-t",
                      job.destDir,
                      "--",
                      ...job.files,
                    ])
                  : execCp(cpBinary, ["-a", "-T", "--reflink=always", "--", job.src, job.dst]),
              ),
            ),
          );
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
 * Platform copy-on-write folder cloner: macOS `clonefile(2)` via `ffi-rs`, or parallel Linux
 * `cp -a --reflink=always` when the cache and worktrees directories share a reflink-capable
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
