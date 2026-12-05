import { createHash } from "node:crypto";
import { updaterProxySessionConfig } from "./network-proxy.mjs";

export const UPDATE_MIRRORS = Object.freeze({
  "gh-proxy": "https://gh-proxy.com/",
  ghproxy: "https://ghproxy.net/",
});
const PROBE_BYTES = 64 * 1024;
export const UPDATE_REQUEST_TIMEOUT_MS = 30_000;
const API_URL = "https://api.github.com/repos/ikun-yinmie/edgeever/releases/latest";

export const canonicalReleaseAsset = (value) => {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:" || url.host !== "github.com" || url.username || url.password || url.search || url.hash) return null;
    const match = /^\/ikun-yinmie\/edgeever\/releases\/download\/(v\d+\.\d+\.\d+)\/([A-Za-z0-9_.+%-]+)$/.exec(url.pathname);
    if (!match) return null;
    const name = decodeURIComponent(match[2]);
    if (!/^[A-Za-z0-9_.+ -]+$/.test(name) || name === "." || name === "..") return null;
    return { url: url.href, version: match[1].slice(1), name };
  } catch { return null; }
};

const privateHeaders = (headers) => [...new Headers(headers ?? {}).keys()]
  .some((key) => /authorization|cookie|token|api[-_]key/i.test(key));
const cancelBody = async (response) => { await response?.body?.cancel().catch(() => undefined); };

// Bounds the whole operation, including a stalled body (not only headers).
const bounded = async (operation, timeoutMs, signal) => {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    const stop = () => reject(controller.signal.reason ?? new Error("Update request aborted"));
    controller.signal.addEventListener("abort", stop, { once: true });
    if (controller.signal.aborted) stop();
    timer = setTimeout(() => controller.abort(new Error("Update request timed out")), timeoutMs);
  });
  try { return await Promise.race([operation(controller.signal), deadline]); }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); controller.abort(); }
};

const readBounded = async (response, maximum, signal) => {
  const chunks = [];
  let length = 0;
  const reader = response.body?.getReader();
  const abort = () => { void reader?.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    while (reader) {
      if (signal?.aborted) throw signal.reason;
      const { value, done } = await reader.read();
      if (signal?.aborted) throw signal.reason;
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw new Error("Update response exceeds byte limit");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    signal?.removeEventListener("abort", abort);
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
  }
};

/** Public release transfers only; the caller owns its updater session. */
export const createUpdateDownloadRouter = ({
  fetchImpl,
  getPreferences = () => ({ downloadSource: "auto" }),
  getProxySettings = () => null,
  probeTimeoutMs = UPDATE_REQUEST_TIMEOUT_MS,
  requestTimeoutMs = probeTimeoutMs,
} = {}) => {
  let probeAsset = null;
  let cachedProbe = null;
  const setProbeAsset = (url) => { probeAsset = canonicalReleaseAsset(url)?.url ?? null; };
  const request = async (url, route, { signal, headers } = {}) => {
    const api = String(url) === API_URL;
    if (!api && !canonicalReleaseAsset(url)) throw new Error("Not a canonical public release asset");
    const expected = route.key === "direct" ? String(url) : UPDATE_MIRRORS[route.key] + url;
    if (route.url !== expected || (route.key !== "direct" && privateHeaders(headers))) throw new Error("Invalid public update route");
    let target = route.url;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      // No account data, staging identity, ambient cookies or origin credentials.
      const safeHeaders = {};
      for (const [key, value] of new Headers(headers ?? {})) {
        if (["range", "if-range", "accept", "user-agent"].includes(key)) safeHeaders[key] = value;
      }
      const response = await fetchImpl(target, { headers: safeHeaders, signal, redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
      if (signal?.aborted) { await cancelBody(response); throw signal.reason; }
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      await cancelBody(response);
      const next = location && new URL(location, target);
      const trustedCdn = next && ["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"].includes(next.host);
      if (api || !next || next.protocol !== "https:" || next.username || next.password || next.hash
        || (!trustedCdn && next.href !== String(url) && next.href !== expected)) throw new Error("Untrusted update redirect");
      target = next.href;
    }
    throw new Error("Too many update redirects");
  };

  const routesFor = async (url, { signal, headers } = {}) => {
    const direct = { key: "direct", url: String(url) };
    if (!canonicalReleaseAsset(url) || privateHeaders(headers)) return [direct];
    const source = getPreferences()?.downloadSource ?? "auto";
    if (source === "direct" || (source === "auto" && updaterProxySessionConfig(getProxySettings()).mode !== "direct")) return [direct];
    const mirrors = Object.entries(UPDATE_MIRRORS).map(([key, base]) => ({ key, url: base + url }));
    if (source !== "auto") return [...mirrors.filter((route) => route.key === source), direct, ...mirrors.filter((route) => route.key !== source)];
    const probeUrl = probeAsset && canonicalReleaseAsset(probeAsset)?.version === canonicalReleaseAsset(url)?.version ? probeAsset : url;
    if (cachedProbe?.url === probeUrl && performance.now() - cachedProbe.at < 60_000) {
      return [...cachedProbe.keys.map((key) => mirrors.find((route) => route.key === key)), direct];
    }
    const results = await Promise.all(mirrors.map(async (route) => {
      const start = performance.now();
      try {
        await bounded(async (probeSignal) => {
          const response = await request(probeUrl, { key: route.key, url: UPDATE_MIRRORS[route.key] + probeUrl }, { headers: { Range: `bytes=0-${PROBE_BYTES - 1}` }, signal: probeSignal });
          const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
          if (response.status !== 206 || !range || Number(range[1]) >= PROBE_BYTES || Number(range[2]) <= Number(range[1])) {
            await cancelBody(response);
            throw new Error("Update mirror did not serve a bounded byte range");
          }
          const body = await readBounded(response, PROBE_BYTES, probeSignal);
          if (body.length !== Number(range[1]) + 1) throw new Error("Update mirror probe was truncated");
        }, probeTimeoutMs, signal);
        return { route, elapsed: performance.now() - start };
      } catch { return null; }
    }));
    if (signal?.aborted) throw signal.reason ?? new Error("Update request aborted");
    const healthy = results.filter(Boolean).sort((a, b) => a.elapsed - b.elapsed).map(({ route }) => route);
    cachedProbe = { url: probeUrl, at: performance.now(), keys: healthy.map(({ key }) => key) };
    return [...healthy, direct];
  };

  const readCanonicalJson = (url) => bounded(async (signal) => {
    if (String(url) !== API_URL) throw new Error("Not the canonical GitHub API");
    const response = await request(url, { key: "direct", url }, { signal, headers: { Accept: "application/vnd.github+json" } });
    if (response.status !== 200) { await cancelBody(response); throw new Error(`Canonical GitHub API failed with HTTP ${response.status}`); }
    return JSON.parse((await readBounded(response, 2 * 1024 * 1024, signal)).toString("utf8"));
  }, requestTimeoutMs);

  const readAsset = async (url, { maxBytes = 64 * 1024, sha256, size, signal, headers, directOnly = false } = {}) => {
    const routes = directOnly ? [{ key: "direct", url }] : await routesFor(url, { headers, signal });
    let lastError;
    for (const route of routes) {
      try {
        return await bounded(async (requestSignal) => {
          const response = await request(url, route, { signal: requestSignal, headers });
          if (response.status !== 200) { await cancelBody(response); throw new Error(`Update metadata failed with HTTP ${response.status}`); }
          const bytes = await readBounded(response, maxBytes, requestSignal);
          if ((size != null && bytes.length !== size) || (sha256 && createHash("sha256").update(bytes).digest("hex") !== sha256)) throw new Error("Update metadata digest/size mismatch");
          return bytes;
        }, requestTimeoutMs, signal);
      } catch (error) { if (signal?.aborted) throw error; lastError = error; }
    }
    throw lastError;
  };
  return { routesFor, readCanonicalJson, readAsset, setProbeAsset, fetchRoute: request, requestTimeoutMs };
};
