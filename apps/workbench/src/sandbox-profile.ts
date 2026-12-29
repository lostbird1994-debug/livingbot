import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

/**
 * macOS Seatbelt (sandbox-exec) profiles for Bot shell commands, modelled on Codex's
 * sandboxing crate: start from `(deny default)`, allow process execution and the small
 * set of system services runtime processes need, then allow only the readable and
 * writable roots computed by the host.
 */

export type SandboxTier = "owner" | "automation" | "external";

export type SandboxRoot = { path: string; kind?: "dir" | "file" };

export type SandboxSpec = {
  tier: SandboxTier;
  /** Roots the sandboxed command may write to (in addition to the system temp dir). */
  writable: SandboxRoot[];
  /** Roots the sandboxed command may read (in addition to system read-only directories). */
  readable: SandboxRoot[];
  /** Paths carved out of the readable/writable roots (e.g. Bot memory files for external). */
  denyRead?: string[];
  denyWrite?: string[];
  /** External sessions have no network; owner sessions keep network access. */
  network: boolean;
};

/** Subpaths inside writable roots that stay read-only for shell commands (Codex protected metadata). */
const PROTECTED_METADATA_NAMES = [".git", ".agents", ".codex", ".aws", ".openclaw"];

const SYSTEM_READ_ROOTS = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/opt",
  "/usr/local",
  "/etc",
  "/private/etc",
  "/dev",
  "/Applications",
  "/private/var/db",
  "/private/var/run",
  "/private/var/log",
  "/private/var/folders",
];

/** Ported from Codex `seatbelt_base_policy.sbpl`. */
const BASE_POLICY = `(version 1)
(deny default)
(allow process-exec)
(allow process-fork)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow file-write-data
  (require-all
    (path "/dev/null")
    (vnode-type CHARACTER-DEVICE)))
(allow sysctl-read
  (sysctl-name "hw.activecpu")
  (sysctl-name "hw.byteorder")
  (sysctl-name "hw.cacheconfig")
  (sysctl-name "hw.cputype")
  (sysctl-name "hw.machine")
  (sysctl-name "hw.model")
  (sysctl-name "hw.memsize")
  (sysctl-name "hw.ncpu")
  (sysctl-name "hw.packages")
  (sysctl-name "hw.pagesize")
  (sysctl-name "hw.physicalcpu")
  (sysctl-name "hw.physicalcpu_max")
  (sysctl-name "hw.logicalcpu")
  (sysctl-name "hw.logicalcpu_max")
  (sysctl-name-prefix "hw.optional.arm.")
  (sysctl-name-prefix "hw.perflevel")
  (sysctl-name "machdep.cpu.brand_string")
  (sysctl-name "kern.argmax")
  (sysctl-name "kern.hostname")
  (sysctl-name "kern.maxfilesperproc")
  (sysctl-name "kern.maxproc")
  (sysctl-name "kern.osproductversion")
  (sysctl-name "kern.osrelease")
  (sysctl-name "kern.ostype")
  (sysctl-name "kern.osversion")
  (sysctl-name "kern.secure_kernel")
  (sysctl-name "kern.sysv.semmns")
  (sysctl-name "kern.usrstack64")
  (sysctl-name "kern.version")
  (sysctl-name "sysctl.proc_cputype")
  (sysctl-name "vm.loadavg")
  (sysctl-name-prefix "kern.proc.pgrp.")
  (sysctl-name-prefix "kern.proc.pid."))
(allow sysctl-read)
(allow sysctl-write (sysctl-name "kern.grade_cputype"))
(allow iokit-open (iokit-registry-entry-class "RootDomainUserClient"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))
(allow ipc-posix-sem)
(allow ipc-posix-shm-read-data ipc-posix-shm-write-create ipc-posix-shm-write-unlink
  (ipc-posix-name-regex #"^/__KMP_REGISTERED_LIB_[0-9]+$"))
(allow mach-lookup (global-name "com.apple.PowerManagement.control"))
(allow pseudo-tty)
(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))
(allow file-read* file-write*
  (require-all
    (regex #"^/dev/ttys[0-9]+")
    (extension "com.apple.sandbox.pty")))
(allow file-ioctl (regex #"^/dev/ttys[0-9]+"))`;

/** Ported from Codex `seatbelt_read_only_platform_defaults.sbpl`. */
const PLATFORM_DEFAULTS = `(allow file-read* file-test-existence
  (subpath "/Library/Apple")
  (subpath "/Library/Filesystems/NetFSPlugins")
  (subpath "/Library/Preferences/Logging")
  (subpath "/private/var/db/DarwinDirectory/local/recordStore.data")
  (subpath "/private/var/db/timezone")
  (subpath "/usr/lib")
  (subpath "/usr/share")
  (subpath "/Library/Preferences")
  (subpath "/var/db")
  (subpath "/private/var/db"))
(allow file-map-executable
  (subpath "/Library/Apple/System/Library/Frameworks")
  (subpath "/Library/Apple/System/Library/PrivateFrameworks")
  (subpath "/Library/Apple/usr/lib")
  (subpath "/System/Library/Extensions")
  (subpath "/System/Library/Frameworks")
  (subpath "/System/Library/PrivateFrameworks")
  (subpath "/System/Library/SubFrameworks")
  (subpath "/System/iOSSupport/System/Library/Frameworks")
  (subpath "/System/iOSSupport/System/Library/PrivateFrameworks")
  (subpath "/System/iOSSupport/System/Library/SubFrameworks")
  (subpath "/usr/lib"))
(allow file-read* file-test-existence
  (subpath "/Library/Apple/System/Library/Frameworks")
  (subpath "/Library/Apple/System/Library/PrivateFrameworks")
  (subpath "/Library/Apple/usr/lib")
  (subpath "/System/Library/Frameworks")
  (subpath "/System/Library/PrivateFrameworks")
  (subpath "/System/Library/SubFrameworks")
  (subpath "/System/iOSSupport/System/Library/Frameworks")
  (subpath "/System/iOSSupport/System/Library/PrivateFrameworks")
  (subpath "/System/iOSSupport/System/Library/SubFrameworks")
  (subpath "/usr/lib"))
(allow system-mac-syscall (mac-policy-name "vnguard"))
(allow system-mac-syscall (require-all (mac-policy-name "Sandbox") (mac-syscall-number 67)))
(allow file-read-metadata file-test-existence
  (literal "/etc")
  (literal "/tmp")
  (literal "/var")
  (literal "/private/etc/localtime"))
(allow file-read-metadata file-test-existence (path-ancestors "/System/Volumes/Data/private"))
(allow file-read* file-test-existence (literal "/"))
(allow system-fsctl (fsctl-command FSIOC_CAS_BSDFLAGS))
(allow file-read* file-test-existence
  (literal "/dev/autofs_nowait")
  (literal "/dev/random")
  (literal "/dev/urandom")
  (literal "/private/etc/master.passwd")
  (literal "/private/etc/passwd")
  (literal "/private/etc/protocols")
  (literal "/private/etc/services"))
(allow file-read* file-test-existence file-write-data
  (literal "/dev/null")
  (literal "/dev/zero"))
(allow file-read-data file-test-existence file-write-data (subpath "/dev/fd"))
(allow file-read* file-test-existence file-write-data file-ioctl (literal "/dev/dtracehelper"))
(allow file-read* (subpath "/etc"))
(allow file-read* (subpath "/private/etc"))
(allow file-read* file-test-existence
  (literal "/System/Library/CoreServices")
  (literal "/System/Library/CoreServices/.SystemVersionPlatform.plist")
  (literal "/System/Library/CoreServices/SystemVersion.plist"))
(allow file-read-metadata (subpath "/var"))
(allow file-read-metadata (subpath "/private/var"))
(allow mach-lookup
  (global-name "com.apple.analyticsd")
  (global-name "com.apple.analyticsd.messagetracer")
  (global-name "com.apple.appsleep")
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.diagnosticd")
  (global-name "com.apple.secinitd")
  (global-name "com.apple.system.DirectoryService.libinfo_v1")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.system.notification_center")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.trustd")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.xpc.activity.unmanaged"))
(allow network-outbound (literal "/private/var/run/syslog"))
(allow ipc-posix-shm-read* (ipc-posix-name "apple.shm.notification_center"))
(allow mach-lookup
  (global-name "com.apple.audio.audiohald")
  (global-name "com.apple.audio.AudioComponentRegistrar")
  (global-name "com.apple.PowerManagement.control"))
(allow file-read-data (subpath "/bin"))
(allow file-read-metadata (subpath "/bin"))
(allow file-read-data (subpath "/sbin"))
(allow file-read-metadata (subpath "/sbin"))
(allow file-read-data (subpath "/usr/bin"))
(allow file-read-metadata (subpath "/usr/bin"))
(allow file-read-data (subpath "/usr/sbin"))
(allow file-read-metadata (subpath "/usr/sbin"))
(allow file-read-data (subpath "/usr/libexec"))
(allow file-read-metadata (subpath "/usr/libexec"))
(allow file-read* (subpath "/opt/homebrew/lib"))
(allow file-read* (subpath "/usr/local/lib"))
(allow file-read* (regex "^/dev/fd/(0|1|2)$"))
(allow file-write* (regex "^/dev/fd/(1|2)$"))
(allow file-read* file-write* (literal "/dev/null"))
(allow file-read* file-write* (literal "/dev/tty"))
(allow file-read-metadata (literal "/dev"))
(allow file-read-metadata (regex "^/dev/.*$"))
(allow file-read-metadata (literal "/dev/stdin"))
(allow file-read-metadata (literal "/dev/stdout"))
(allow file-read-metadata (literal "/dev/stderr"))
(allow file-read-metadata (regex "^/dev/tty[^/]*$"))
(allow file-read-metadata (regex "^/dev/pty[^/]*$"))
(allow file-read* file-write* (regex "^/dev/ttys[0-9]+$"))
(allow file-read* file-write* (literal "/dev/ptmx"))
(allow file-ioctl (regex "^/dev/ttys[0-9]+$"))
(allow file-read-metadata (literal "/System/Volumes") (vnode-type DIRECTORY))
(allow file-read-metadata (literal "/System/Volumes/Data") (vnode-type DIRECTORY))
(allow file-read-metadata (literal "/System/Volumes/Data/Users") (vnode-type DIRECTORY))
(allow file-read* (extension "com.apple.app-sandbox.read"))
(allow file-read* file-write* (extension "com.apple.app-sandbox.read-write"))`;

/** Ported from Codex `seatbelt_network_policy.sbpl`. */
const NETWORK_POLICY = `(allow mach-lookup (global-name "com.apple.TrustEvaluationAgent"))
(allow network-outbound)
(allow network-inbound)
(allow network-bind (local ip "*:*"))
(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))
(allow mach-lookup
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.networkd")
  (global-name "com.apple.ocspd")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.SystemConfiguration.configd"))
(allow sysctl-read (sysctl-name-regex #"^net.routetable"))`;

function sbplString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Canonical path with symlinks on existing ancestors resolved (like the fence guards). */
export function canonicalForSandbox(input: string): string {
  const abs = resolve(input);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(canonicalForSandbox(parent), abs.slice(parent.length + 1));
  }
}

function isInsideRoot(root: string, target: string): boolean {
  if (target === root) return true;
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return target.startsWith(prefix);
}

/** Build the Seatbelt profile text for the given access. */
export function buildSandboxProfile(spec: SandboxSpec): string {
  const readable = new Set<string>(SYSTEM_READ_ROOTS.map(canonicalForSandbox));
  for (const entry of spec.readable) {
    if (entry?.path && isAbsolute(entry.path)) readable.add(canonicalForSandbox(entry.path));
  }
  const tmp = canonicalForSandbox(tmpdir());
  const writable: SandboxRoot[] = [
    { path: "/private/tmp", kind: "dir" },
    { path: tmp, kind: "dir" },
    ...spec.writable
      .filter((entry) => entry?.path && isAbsolute(entry.path))
      .map((entry) => ({ path: canonicalForSandbox(entry.path), kind: entry.kind ?? "dir" })),
  ];
  for (const path of writable.map((entry) => entry.path)) readable.add(path);

  const denyRead = (spec.denyRead ?? []).filter((path) => path && isAbsolute(path)).map(canonicalForSandbox);
  const denyWriteExtra = (spec.denyWrite ?? [])
    .filter((path) => path && isAbsolute(path))
    .map(canonicalForSandbox);

  const sections: string[] = [BASE_POLICY];

  // Reads.
  const readableList = [...readable];
  if (readableList.length) {
    const lines = readableList.map((root) => `  (subpath ${sbplString(root)})`).join("\n");
    sections.push(
      `(allow file-read* file-test-existence file-map-executable file-read-metadata\n${lines})`,
    );
  }
  // Extra metadata traversal so commands can reach into allowed roots below home.
  for (const root of readableList) {
    const parts = root.split("/").filter(Boolean);
    for (let index = 1; index < parts.length; index += 1) {
      const ancestor = `/${parts.slice(0, index).join("/")}`;
      if (readable.has(ancestor)) continue;
      sections.push(
        `(allow file-read-metadata file-test-existence (literal ${sbplString(ancestor)}))`,
      );
    }
  }

  // Writes.
  for (const entry of writable) {
    const excludes: string[] = [];
    if (entry.kind === "dir") {
      for (const name of PROTECTED_METADATA_NAMES) {
        excludes.push(join(entry.path, name));
      }
      for (const denied of [...denyWriteExtra, ...denyRead]) {
        if (isInsideRoot(entry.path, denied)) excludes.push(denied);
      }
    } else {
      for (const denied of [...denyWriteExtra, ...denyRead]) {
        if (isInsideRoot(entry.path, denied)) excludes.push(denied);
      }
    }
    let filter: string;
    if (excludes.length) {
      const filterKind = entry.kind === "file" ? "literal" : "subpath";
      const parts = [`(${filterKind} ${sbplString(entry.path)})`];
      for (const excluded of excludes) {
        parts.push(`(require-not (literal ${sbplString(excluded)}))`);
        parts.push(`(require-not (subpath ${sbplString(excluded)}))`);
      }
      filter = `(require-all ${parts.join(" ")})`;
    } else {
      filter = entry.kind === "file" ? `(literal ${sbplString(entry.path)})` : `(subpath ${sbplString(entry.path)})`;
    }
    sections.push(`(allow file-write*\n  ${filter})`);
    if (entry.kind === "dir") {
      sections.push(
        `(deny file-write-unlink (require-all (literal ${sbplString(entry.path)}) (vnode-type DIRECTORY)))`,
      );
    }
  }

  if (spec.network) sections.push(NETWORK_POLICY);
  sections.push(PLATFORM_DEFAULTS);
  sections.push(`(deny mach-lookup (xpc-service-name-prefix ""))`);

  // Protected metadata names also stay unwritable even under denied reads.
  for (const denied of denyRead) {
    sections.push(`(deny file-read* (literal ${sbplString(denied)}))`);
    sections.push(`(deny file-read* (subpath ${sbplString(denied)}))`);
  }
  sections.push(`(deny system-fcntl (fcntl-command 80 110))`);
  return sections.join("\n");
}

/** Write a profile to disk (content-hashed, mode 0600) and return its path. */
export async function materializeSandboxProfile(
  profilesDir: string,
  spec: SandboxSpec,
): Promise<{ path: string; hash: string }> {
  const text = buildSandboxProfile(spec);
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 24);
  await mkdir(profilesDir, { recursive: true, mode: 0o700 });
  const path = join(profilesDir, `sandbox-${hash}.sbpl`);
  try {
    const existing = await stat(path);
    if (existing.isFile() && existing.size === Buffer.byteLength(text)) return { path, hash };
  } catch {
    // not written yet
  }
  await writeFile(path, text, { mode: 0o600 });
  return { path, hash };
}

let cachedAvailable: boolean | undefined;

/** Whether `/usr/bin/sandbox-exec` can run a trivial profile on this host. */
export function sandboxExecAvailable(): boolean {
  if (cachedAvailable !== undefined) return cachedAvailable;
  try {
    const result = spawnSync(
      "/usr/bin/sandbox-exec",
      ["-p", "(version 1)(allow default)", "/usr/bin/true"],
      { timeout: 3000, stdio: "ignore" },
    );
    cachedAvailable = result.status === 0;
  } catch {
    cachedAvailable = false;
  }
  return cachedAvailable;
}

/** Test hook for unit tests. */
export function setSandboxExecAvailableForTests(value: boolean | undefined): void {
  cachedAvailable = value;
}

/** Delete profiles older than a day so the profile directory does not grow forever. */
export async function pruneSandboxProfiles(profilesDir: string): Promise<void> {
  try {
    const entries = await readdir(profilesDir);
    const cutoff = Date.now() - 24 * 60 * 60_000;
    for (const name of entries) {
      if (!name.endsWith(".sbpl")) continue;
      const path = join(profilesDir, name);
      const info = await stat(path).catch(() => undefined);
      if (info && info.mtimeMs < cutoff) await unlink(path).catch(() => undefined);
    }
  } catch {
    // Directory may not exist yet.
  }
}

/** Resolve real paths for a list of plain strings. */
export async function canonicalPaths(paths: string[]): Promise<{ path: string; kind: "dir" | "file" }[]> {
  const result: { path: string; kind: "dir" | "file" }[] = [];
  for (const raw of paths) {
    if (!raw || !isAbsolute(raw)) continue;
    const real = canonicalForSandbox(raw);
    const info = await stat(real).catch(() => undefined);
    result.push({ path: real, kind: info?.isDirectory() ? "dir" : "file" });
  }
  return result;
}
