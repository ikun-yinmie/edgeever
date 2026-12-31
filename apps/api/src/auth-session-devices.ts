import { resolveSessionPlatform, type LoginDeviceSession, type SessionClientKind } from "@edgeever/shared";

export type LoginDeviceSessionRow = {
  id: string;
  device_id: string | null;
  user_agent: string | null;
  client_kind?: string | null;
  client_platform?: string | null;
  device_label: string | null;
  ip_address: string | null;
  ip_country: string | null;
  ip_region: string | null;
  expires_at: string;
  created_at: string;
  last_seen_at: string | null;
};

export type SessionClientKindRow = {
  id: string;
  device_id?: string | null;
  client_kind?: string | null;
  user_agent: string | null;
  ip_address: string | null;
};

/** Native shells report their kind explicitly; older clients use their user agent. */
export const isSessionClientKind = (value: unknown): value is SessionClientKind =>
  value === "desktop" || value === "web" || value === "mobile";

export const classifySessionUserAgent = (userAgent: string | null): SessionClientKind => {
  const ua = userAgent ?? "";
  if (!ua.trim()) return "web";
  // Apple's native networking stack reports "CFNetwork/Darwin" instead of a
  // mobile browser token, so an iOS app would otherwise look like Electron.
  if (/okhttp|CFNetwork|Darwin/i.test(ua)) return "mobile";
  // Electron appends "<productName>/<version>" to the Chromium user agent.
  if (/EdgeEver/i.test(ua)) return "desktop";
  return "web";
};

export const resolveSessionClientKind = (
  requestedClientKind: unknown,
  userAgent: string | null,
): SessionClientKind => {
  // Older mobile browsers reported "mobile" too. Keep them in the web family.
  if (requestedClientKind === "mobile" && /Mozilla\//i.test(userAgent ?? "")
    && !/EdgeEver|okhttp|CFNetwork|Darwin/i.test(userAgent ?? "")) return "web";
  return isSessionClientKind(requestedClientKind) ? requestedClientKind : classifySessionUserAgent(userAgent);
};

export const sessionClientKind = (row: Pick<SessionClientKindRow, "client_kind" | "user_agent">) =>
  resolveSessionClientKind(row.client_kind, row.user_agent);

// These expressions also cover sessions inserted by an older server after the
// migration. The guard runs inside INSERT, never as a separate preflight read.
export const sessionPlatformSql = `COALESCE(NULLIF(s.client_platform, 'unknown'), CASE
  WHEN LOWER(COALESCE(s.user_agent, '')) LIKE '%android%' OR LOWER(COALESCE(s.user_agent, '')) LIKE '%okhttp%' THEN 'android'
  WHEN LOWER(COALESCE(s.user_agent, '')) LIKE '%iphone%' OR LOWER(COALESCE(s.user_agent, '')) LIKE '%ipad%'
    OR LOWER(COALESCE(s.user_agent, '')) LIKE '%ipod%' OR LOWER(COALESCE(s.user_agent, '')) LIKE '%cfnetwork%'
    OR LOWER(COALESCE(s.user_agent, '')) LIKE '%darwin%'
    OR (LOWER(COALESCE(s.user_agent, '')) LIKE '%macintosh%' AND LOWER(COALESCE(s.user_agent, '')) LIKE '%mobile%') THEN 'ios'
  WHEN LOWER(COALESCE(s.user_agent, '')) LIKE '%windows%' THEN 'windows'
  WHEN LOWER(COALESCE(s.user_agent, '')) LIKE '%macintosh%' OR LOWER(COALESCE(s.user_agent, '')) LIKE '%mac os x%'
    OR LOWER(COALESCE(s.user_agent, '')) LIKE '%macos%' THEN 'macos'
  WHEN LOWER(COALESCE(s.user_agent, '')) LIKE '%linux%' OR LOWER(COALESCE(s.user_agent, '')) LIKE '%x11%' THEN 'linux'
  ELSE 'unknown' END)`;

export const sessionFamilySql = `CASE
  WHEN s.client_kind = 'web' THEN 'web'
  WHEN s.client_kind = 'desktop' THEN 'native'
  WHEN LOWER(COALESCE(s.user_agent, '')) LIKE '%okhttp%'
    OR LOWER(COALESCE(s.user_agent, '')) LIKE '%cfnetwork%'
    OR LOWER(COALESCE(s.user_agent, '')) LIKE '%darwin%'
    OR LOWER(COALESCE(s.user_agent, '')) LIKE '%edgeever%' THEN 'native'
  WHEN s.client_kind = 'mobile' AND LOWER(COALESCE(s.user_agent, '')) NOT LIKE '%mozilla/%' THEN 'native'
  ELSE 'web' END`;

export const resolveSessionDeviceId = (
  requestedDeviceId: string | undefined,
  userAgent: string | null,
  sessionId: string,
) => requestedDeviceId ?? (userAgent?.trim() ? `legacy-ua:${userAgent}` : `legacy-session:${sessionId}`);

/** Keep only http(s) origins; invalid or native-scheme values are ignored. */
export const normalizeClientOrigin = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
};

export const requestClientOrigin = (
  requested: string | null | undefined,
  request: { originHeader?: string | null; url?: string | null },
): string | null => {
  const fromRequest = normalizeClientOrigin(requested) ?? normalizeClientOrigin(request.originHeader);
  if (fromRequest) return fromRequest;
  if (!request.url) return null;
  try {
    return normalizeClientOrigin(new URL(request.url).origin);
  } catch {
    return null;
  }
};

export const groupLoginDeviceSessions = (
  rows: LoginDeviceSessionRow[],
  currentSessionId: string,
): LoginDeviceSession[] => {
  const grouped = new Map<
    string,
    { representative: LoginDeviceSessionRow; createdAt: string; lastSeenAt: string }
  >();

  for (const row of rows) {
    const key = row.device_id ?? `session:${row.id}`;
    const lastSeenAt = row.last_seen_at ?? row.created_at;
    const existing = grouped.get(key);

    if (!existing) {
      grouped.set(key, { representative: row, createdAt: row.created_at, lastSeenAt });
      continue;
    }

    if (row.created_at < existing.createdAt) existing.createdAt = row.created_at;
    if (lastSeenAt > existing.lastSeenAt) existing.lastSeenAt = lastSeenAt;
    if (row.id === currentSessionId) existing.representative = row;
  }

  return [...grouped.values()].map(({ representative, createdAt, lastSeenAt }) => ({
    id: representative.id,
    userAgent: representative.user_agent,
    clientKind: sessionClientKind(representative),
    clientPlatform: resolveSessionPlatform(representative.client_platform, representative.user_agent),
    label: representative.device_label,
    ipAddress: representative.ip_address,
    ipCountry: representative.ip_country,
    ipRegion: representative.ip_region,
    isCurrent: representative.id === currentSessionId,
    createdAt,
    lastSeenAt,
    expiresAt: representative.expires_at,
  }));
};
