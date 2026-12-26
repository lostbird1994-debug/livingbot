import { describe, expect, it } from "vitest";
import { dropUnreachableProxyEnv, parseScutilProxy } from "./macos-system-proxy.js";

const FULL_OUTPUT = `
<dictionary> {
  ExceptionsList : <array> {
    0 : localhost
    1 : 127.0.0.1
    2 : *.local
  }
  FTPEnable : 0
  HTTPEnable : 1
  HTTPPort : 9567
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 9567
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 9567
  SOCKSProxy : 127.0.0.1
}
`;

const HTTP_ONLY = `
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : proxy.corp.example.com
  HTTPSEnable : 0
  SOCKSEnable : 0
}
`;

const NO_PROXY = `
<dictionary> {
  FTPEnable : 0
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}
`;

describe("parseScutilProxy", () => {
  it("extracts HTTPS, HTTP, SOCKS and exceptions from full output", () => {
    const result = parseScutilProxy(FULL_OUTPUT);
    expect(result["HTTPS_PROXY"]).toBe("http://127.0.0.1:9567");
    expect(result["https_proxy"]).toBe("http://127.0.0.1:9567");
    expect(result["HTTP_PROXY"]).toBe("http://127.0.0.1:9567");
    expect(result["http_proxy"]).toBe("http://127.0.0.1:9567");
    expect(result["ALL_PROXY"]).toBe("socks5://127.0.0.1:9567");
    expect(result["all_proxy"]).toBe("socks5://127.0.0.1:9567");
    expect(result["NO_PROXY"]).toBe("localhost,127.0.0.1,*.local");
    expect(result["no_proxy"]).toBe("localhost,127.0.0.1,*.local");
  });

  it("extracts only enabled protocols", () => {
    const result = parseScutilProxy(HTTP_ONLY);
    expect(result["HTTP_PROXY"]).toBe("http://proxy.corp.example.com:8080");
    expect(result["HTTPS_PROXY"]).toBeUndefined();
    expect(result["ALL_PROXY"]).toBeUndefined();
  });

  it("returns empty object when nothing is enabled", () => {
    expect(parseScutilProxy(NO_PROXY)).toEqual({});
  });

  it("returns empty object for empty string", () => {
    expect(parseScutilProxy("")).toEqual({});
  });
});

describe("dropUnreachableProxyEnv", () => {
  it("keeps the proxy variables and exceptions when the proxy answers", () => {
    const checked: string[] = [];
    const result = dropUnreachableProxyEnv(parseScutilProxy(FULL_OUTPUT), (host, port) => {
      checked.push(`${host}:${port}`);
      return true;
    });
    expect(result["HTTPS_PROXY"]).toBe("http://127.0.0.1:9567");
    expect(result["ALL_PROXY"]).toBe("socks5://127.0.0.1:9567");
    expect(result["NO_PROXY"]).toBe("localhost,127.0.0.1,*.local");
    // One probe per endpoint, even when HTTP, HTTPS and SOCKS share it.
    expect(checked).toEqual(["127.0.0.1:9567"]);
  });

  it("drops a dead proxy instead of breaking every request", () => {
    const result = dropUnreachableProxyEnv(parseScutilProxy(FULL_OUTPUT), () => false);
    expect(result).toEqual({});
  });
});
