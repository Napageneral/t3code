// oxlint-disable effecttsgo/node-builtin-import -- Tests create temp fixtures and inspect raw stat/fs results.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import * as CheckoutCloner from "./CheckoutCloner.ts";

function makeTempDir(prefix: string): string {
  return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
}

function makeFakeCpScript(
  dir: string,
  behavior: "succeed" | "fail-unsupported" | "fail-partial",
): string {
  const scriptPath = NodePath.join(dir, `fake-cp-${behavior}.sh`);
  const body =
    behavior === "succeed"
      ? `#!/bin/sh
set -eu
# Validate required --reflink=always flag and support both -T and -t <dir> before calling host cp.
has_reflink=0
target_dir=""
expect_t=0
set -- "$@"
args_done=0
srcs=""
while [ "$#" -gt 0 ]; do
  a="$1"
  shift
  if [ "$expect_t" -eq 1 ]; then
    target_dir="$a"
    expect_t=0
    continue
  fi
  if [ "$args_done" -eq 0 ]; then
    case "$a" in
      --reflink=always) has_reflink=1; continue ;;
      -t) expect_t=1; continue ;;
      -T|-a) continue ;;
      --) args_done=1; continue ;;
    esac
  fi
  break_handled=1
  if [ -n "$target_dir" ]; then
    cp -a "$a" "$target_dir/"
  else
    # Two-argument form: src dst
    dst="$1"
    cp -a "$a" "$dst"
    break
  fi
done
[ "$has_reflink" -eq 1 ] || { echo "missing --reflink=always" >&2; exit 2; }
`
      : behavior === "fail-unsupported"
        ? `#!/bin/sh
echo "cp: failed to clone: Operation not supported" >&2
exit 1
`
        : `#!/bin/sh
# Simulate partial write before failing on reflink error.
target_dir=""
expect_t=0
last=""
for a in "$@"; do
  if [ "$expect_t" -eq 1 ]; then target_dir="$a"; expect_t=0; continue; fi
  if [ "$a" = "-t" ]; then expect_t=1; continue; fi
  last="$a"
done
dst="\${target_dir:-$last}"
mkdir -p "$dst"
echo partial > "$dst/leftover"
echo "cp: failed to clone: Operation not supported" >&2
exit 1
`;
  NodeFS.writeFileSync(scriptPath, body, { mode: 0o755 });
  return scriptPath;
}

describe("CheckoutCloner Linux reflink support", () => {
  it.effect(
    "probeLinuxReflink returns true when cp --reflink=always succeeds and cleans up probe files",
    () =>
      Effect.gen(function* () {
        const root = makeTempDir("t3-cloner-probe-ok-");
        const fakeCp = makeFakeCpScript(root, "succeed");
        const missingNested = NodePath.join(root, "caches", "worktree-checkouts");
        NodeFS.mkdirSync(NodePath.join(root, "caches"));
        try {
          const supported = yield* CheckoutCloner.probeLinuxReflink(missingNested, {
            cpBinary: fakeCp,
          });
          assert.isTrue(supported);
          assert.deepEqual(NodeFS.readdirSync(NodePath.join(root, "caches")), []);
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "probeLinuxReflink returns false on unsupported filesystems and leaves no probe files behind",
    () =>
      Effect.gen(function* () {
        const root = makeTempDir("t3-cloner-probe-fail-");
        const fakeCp = makeFakeCpScript(root, "fail-unsupported");
        const target = NodePath.join(root, "caches");
        NodeFS.mkdirSync(target);
        try {
          const supported = yield* CheckoutCloner.probeLinuxReflink(target, { cpBinary: fakeCp });
          assert.isFalse(supported);
          assert.deepEqual(NodeFS.readdirSync(target), []);
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "makeLinuxReflinkCloner clones trees, enforces EEXIST on existing destination, and cleans partial failures",
    () =>
      Effect.gen(function* () {
        const root = makeTempDir("t3-cloner-copy-");
        const succeedCp = makeFakeCpScript(root, "succeed");
        const partialFailCp = makeFakeCpScript(root, "fail-partial");
        const src = NodePath.join(root, "src");
        const dst = NodePath.join(root, "dst");
        NodeFS.mkdirSync(NodePath.join(src, "nested"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(src, "nested", "hello.txt"), "hello\n");
        NodeFS.symlinkSync("nested/hello.txt", NodePath.join(src, "link.txt"));
        try {
          const cloner = CheckoutCloner.makeLinuxReflinkCloner({ cpBinary: succeedCp });
          yield* cloner(src, dst);
          assert.equal(
            NodeFS.readFileSync(NodePath.join(dst, "nested", "hello.txt"), "utf8"),
            "hello\n",
          );
          assert.equal(NodeFS.readlinkSync(NodePath.join(dst, "link.txt")), "nested/hello.txt");

          // Cloning onto an existing destination fails with EEXIST (matching clonefile(2)).
          const existingExit = yield* Effect.exit(cloner(src, dst));
          assert.isTrue(Exit.isFailure(existingExit));
          if (Exit.isFailure(existingExit)) {
            const error = existingExit.cause.reasons
              .filter((r) => r._tag === "Fail")
              .map((r) => r.error)[0];
            assert.instanceOf(error, CheckoutCloner.CheckoutCloneError);
            assert.equal(error.errno, NodeOS.constants.errno.EEXIST);
          }

          // A failing cp cleans up any partially created destination.
          const partialDst = NodePath.join(root, "partial-dst");
          const failingCloner = CheckoutCloner.makeLinuxReflinkCloner({ cpBinary: partialFailCp });
          const failedExit = yield* Effect.exit(failingCloner(src, partialDst));
          assert.isTrue(Exit.isFailure(failedExit));
          assert.isFalse(NodeFS.existsSync(partialDst));
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  it.effect("supportsFastWorktreeCheckout checks platform and reflink capability", () =>
    Effect.gen(function* () {
      const root = makeTempDir("t3-cloner-cap-");
      const succeedCp = makeFakeCpScript(root, "succeed");
      const failCp = makeFakeCpScript(root, "fail-unsupported");
      const cacheDir = NodePath.join(root, "caches", "worktree-checkouts");
      const worktreesDir = NodePath.join(root, "worktrees");
      NodeFS.mkdirSync(NodePath.join(root, "caches"));
      NodeFS.mkdirSync(worktreesDir);
      try {
        const darwinSupported = yield* CheckoutCloner.supportsFastWorktreeCheckout({
          cacheDir,
          worktreesDir,
          cpBinary: failCp,
        }).pipe(Effect.provideService(HostProcess.Platform, "darwin"));
        assert.isTrue(darwinSupported);

        const linuxSupported = yield* CheckoutCloner.supportsFastWorktreeCheckout({
          cacheDir,
          worktreesDir,
          cpBinary: succeedCp,
        }).pipe(Effect.provideService(HostProcess.Platform, "linux"));
        assert.isTrue(linuxSupported);

        const linuxUnsupported = yield* CheckoutCloner.supportsFastWorktreeCheckout({
          cacheDir,
          worktreesDir,
          cpBinary: failCp,
        }).pipe(Effect.provideService(HostProcess.Platform, "linux"));
        assert.isFalse(linuxUnsupported);

        const win32Supported = yield* CheckoutCloner.supportsFastWorktreeCheckout({
          cacheDir,
          worktreesDir,
          cpBinary: succeedCp,
        }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
        assert.isFalse(win32Supported);
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }),
  );
});
