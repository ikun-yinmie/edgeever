import { describe, expect, test } from "bun:test";

const routing = await import("./update-download-routing.mjs").catch(() => ({}));
const asset = "https://github.com/ikun-yinmie/edgeever/releases/download/v2.0.0/EdgeEver-2.0.0-linux-x64.AppImage";
const ghProxy = `https://gh-proxy.com/${asset}`;
const ghproxy = `https://ghproxy.net/${asset}`;

const rangeResponse = (body = "abcd", total = 4) => new Response(body, {
  status: 206, headers: { "content-range": `bytes 0-${body.length - 1}/${total}`, "content-length": String(body.length) },
});

describe("desktop public release download routing", () => {
  test("rejects non-HTTPS/untrusted redirects and omits identifying headers from mirror transfers", async () => {
    const calls = [];
    const router = routing.createUpdateDownloadRouter({
      getPreferences: () => ({ downloadSource: "gh-proxy" }),
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url === ghProxy) return new Response(null, { status: 302, headers: { location: "http://evil.test/leak" } });
        if (url === asset) return new Response("safe");
        throw new Error("unexpected destination");
      },
    });
    expect((await router.readAsset(asset, { headers: { "X-User-Staging-Id": "identity", Accept: "*/*" } })).toString()).toBe("safe");
    expect(calls.map(({ url }) => url)).toEqual([ghProxy, asset]);
    expect(new Headers(calls[0].init.headers).has("x-user-staging-id")).toBe(false);
    expect(calls[0].init.credentials).toBe("omit");
    expect(calls[0].init.referrerPolicy).toBe("no-referrer");
    await expect(router.readCanonicalJson("https://evil.test/api")).rejects.toThrow(/canonical/i);
  });

  test("follows only approved HTTPS release-CDN redirects and retains no cookies or authorization", async () => {
    const calls = [];
    const cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/file?sig=cdn-only";
    const router = routing.createUpdateDownloadRouter({
      getPreferences: () => ({ downloadSource: "gh-proxy" }),
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return url === ghProxy ? new Response(null, { status: 302, headers: { location: cdn } }) : new Response("safe");
      },
    });
    expect((await router.readAsset(asset)).toString()).toBe("safe");
    expect(calls.map(({ url }) => url)).toEqual([ghProxy, cdn]);
    expect(calls.every(({ init }) => init.redirect === "manual" && init.credentials === "omit")).toBe(true);
  });

  test("bounds stalled probes and body reads, rejecting HTTP success pages and invalid ranges", async () => {
    const router = routing.createUpdateDownloadRouter({ probeTimeoutMs: 25, fetchImpl: async (url) => {
      if (url.startsWith("https://gh-proxy.com/")) return new Promise(() => {});
      return new Response("<html>not a release</html>");
    } });
    expect((await router.routesFor(asset)).map(({ key }) => key)).toEqual(["direct"]);
    const bodyRouter = routing.createUpdateDownloadRouter({ requestTimeoutMs: 20, getPreferences: () => ({ downloadSource: "direct" }), fetchImpl: async () => new Response(new ReadableStream({ start() {} })) });
    await expect(bodyRouter.readAsset(asset)).rejects.toThrow(/timed out/i);
    const oversized = routing.createUpdateDownloadRouter({ getPreferences: () => ({ downloadSource: "direct" }), fetchImpl: async () => new Response("oversized") });
    await expect(oversized.readAsset(asset, { maxBytes: 2 })).rejects.toThrow(/byte limit/i);
  });

  test("never probes unrelated, tokenized or authenticated requests and obeys app proxy/source controls", async () => {
    const calls = [];
    let downloadSource = "auto";
    let proxy = null;
    const router = routing.createUpdateDownloadRouter({
      fetchImpl: async (...args) => { calls.push(args); return rangeResponse(); },
      getPreferences: () => ({ downloadSource }), getProxySettings: () => proxy,
    });
    for (const url of [asset.replace("ikun-yinmie", "other"), asset.replace("https:", "http:"), `${asset}?token=secret`, `${asset}#secret`, asset.replace("github.com", "user:pass@github.com"), "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest", asset.replace("/v2.0.0/", "/latest/")]) {
      expect((await router.routesFor(url)).map((route) => route.key)).toEqual(["direct"]);
    }
    for (const headers of [{ Authorization: "Bearer secret" }, { Cookie: "id=secret" }, { "Private-Token": "secret" }]) {
      expect((await router.routesFor(asset, { headers })).map((route) => route.key)).toEqual(["direct"]);
    }
    expect(calls).toHaveLength(0);
    downloadSource = "direct";
    expect((await router.routesFor(asset)).map((route) => route.key)).toEqual(["direct"]);
    downloadSource = "auto";
    proxy = { mode: "auto", host: "127.0.0.1", port: 7890, protocol: "http" };
    expect((await router.routesFor(asset)).map((route) => route.key)).toEqual(["direct"]);
    proxy.mode = "off";
    expect((await router.routesFor(asset)).map((route) => route.key).sort()).toEqual(["direct", "gh-proxy", "ghproxy"]);
    downloadSource = "ghproxy";
    expect((await router.routesFor(asset)).map((route) => route.key)).toEqual(["ghproxy", "direct", "gh-proxy"]);
  });

  test("auto retains a mirror whose real release range responds after the legacy six-second probe budget", async () => {
    const calls = [];
    const router = routing.createUpdateDownloadRouter({
      requestTimeoutMs: 1_000,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (new Headers(init.headers).has("range")) {
          if (url.startsWith("https://gh-proxy.com/")) {
            await Bun.sleep(6_100);
            return rangeResponse("slow", 80_000);
          }
          throw new Error("second mirror is unavailable");
        }
        if (url.startsWith("https://gh-proxy.com/")) return new Response("authoritative metadata bytes");
        throw new Error("the slow but working mirror must be tried before direct");
      },
    });
    const routes = await router.routesFor(asset);
    expect(routes.map(({ key }) => key)).toEqual(["gh-proxy", "direct"]);
    expect((await router.readAsset(asset)).toString()).toBe("authoritative metadata bytes");
    expect(calls.at(-1)?.url).toBe(ghProxy);
  }, 15_000);

  test("auto measures actual bounded release ranges and ranks healthy mirrors by completed probe time", async () => {
    expect(routing.createUpdateDownloadRouter).toBeFunction();
    const calls = [];
    const router = routing.createUpdateDownloadRouter({
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        await Bun.sleep(url.startsWith("https://ghproxy.net/") ? 25 : 2);
        return rangeResponse();
      },
    });
    const routes = await router.routesFor(asset);
    expect(routes.map((route) => route.key)).toEqual(["gh-proxy", "ghproxy", "direct"]);
    expect(calls.map((call) => call.url).sort()).toEqual([ghProxy, ghproxy].sort());
    for (const { init } of calls) {
      expect(new Headers(init.headers).get("range")).toBe("bytes=0-65535");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.redirect).toBe("manual");
      expect(init.credentials).toBe("omit");
    }
  });
});
