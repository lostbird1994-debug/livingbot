import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isLocalAddress } from "./links.ts";

/** Public pages only: literal local hosts, private ranges and metadata addresses are refused. */
const REFUSED = "这个地址不允许抓取（内网或本机地址）";
const USER_AGENT = "LivingBot/0.1 (+https://github.com/lostbird1994-debug/livingbot)";

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

type ResolvedAddress = { address: string; family: number };

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1") return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPublicIpv4(mapped[1]!);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hexMapped) {
    const high = Number.parseInt(hexMapped[1]!, 16);
    const low = Number.parseInt(hexMapped[2]!, 16);
    return isPublicIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff].join("."));
  }
  const head = lower.split(":")[0] ?? "";
  if (head.startsWith("fc") || head.startsWith("fd")) return false;
  if (/^fe[89ab]/.test(head)) return false;
  if (head.startsWith("ff")) return false;
  return true;
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

async function resolvePublic(hostname: string): Promise<ResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isLocalAddress(host)) throw new Error(REFUSED);
  const literal = isIP(host);
  if (literal) {
    if (!isPublicAddress(host)) throw new Error(REFUSED);
    return [{ address: host, family: literal }];
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("找不到这个网站的地址");
  }
  if (addresses.length === 0) throw new Error("找不到这个网站的地址");
  if (addresses.some((entry) => !isPublicAddress(entry.address))) throw new Error(REFUSED);
  return addresses;
}

function requestOnce(
  target: URL,
  addresses: ResolvedAddress[],
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; headers: IncomingMessage["headers"]; body: Buffer }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (
      error: Error | null,
      value?: { status: number; headers: IncomingMessage["headers"]; body: Buffer },
    ) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve(value!);
    };
    const hostname = target.hostname.replace(/^\[|\]$/g, "");
    const lookupPinned = (_hostname: string, options: unknown, callback: unknown) => {
      const cb = (typeof options === "function" ? options : callback) as (
        error: Error | null,
        address: string | ResolvedAddress[],
        family?: number,
      ) => void;
      const opts =
        typeof options === "object" && options
          ? (options as { all?: boolean; family?: number })
          : {};
      const family = opts.family === 4 || opts.family === 6 ? opts.family : 0;
      const candidates = family ? addresses.filter((entry) => entry.family === family) : addresses;
      const usable = candidates.length > 0 ? candidates : addresses;
      if (opts.all) cb(null, usable);
      else cb(null, usable[0]!.address, usable[0]!.family);
    };
    const requester = target.protocol === "https:" ? httpsRequest : httpRequest;
    const request = requester({
      protocol: target.protocol,
      hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      lookup: lookupPinned as never,
    });
    timer = setTimeout(
      () => {
        request.destroy();
        done(new Error("抓取超时"));
      },
      Math.max(1, timeoutMs),
    );
    request.on("error", (error: Error) => done(error));
    request.on("response", (response) => {
      const status = response.statusCode ?? 0;
      const headers = response.headers;
      const chunks: Buffer[] = [];
      let total = 0;
      const finish = () => {
        const body = Buffer.concat(chunks).subarray(0, maxBytes);
        done(null, { status, headers, body });
      };
      response.on("data", (chunk: Buffer) => {
        if (total >= maxBytes) return;
        const remain = maxBytes - total;
        const piece = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
        chunks.push(piece);
        total += piece.length;
        if (total >= maxBytes) {
          response.destroy();
          finish();
        }
      });
      response.on("end", finish);
      response.on("error", (error: Error) => done(error));
      response.on("close", () => {
        if (!settled && total >= maxBytes) finish();
      });
    });
    request.end();
  });
}

/**
 * Fetch a public web page's HTML with SSRF guards: only http(s), every hop's host is
 * resolved and checked, and the validated address is the one actually dialed. Reading
 * stops at `maxBytes`, and the whole chain (including redirects) shares one timeout.
 */
export async function fetchSafeWebText(
  input: string,
  options: SafeFetchOptions = {},
): Promise<{ status: number; body: string }> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;
  const deadline = Date.now() + timeoutMs;
  let current: URL;
  try {
    current = new URL(input);
  } catch {
    throw new Error("这不是一个有效的链接");
  }
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new Error("只支持 http 或 https 链接");
    }
    const addresses = await resolvePublic(current.hostname);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("抓取超时");
    const result = await requestOnce(current, addresses, remaining, maxBytes);
    const location = result.headers.location;
    if (result.status >= 300 && result.status < 400 && typeof location === "string" && location) {
      if (hop === maxRedirects) throw new Error("网页跳转次数太多");
      try {
        current = new URL(location, current);
      } catch {
        throw new Error("网页跳转到了无效的地址");
      }
      continue;
    }
    return { status: result.status, body: result.body.toString("utf8") };
  }
  throw new Error("网页跳转次数太多");
}
