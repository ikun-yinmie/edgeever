import { MEMO_ID_REMAPPED_EVENT } from "./sync-events";
import { getActiveSyncScope } from "./sync-preferences";

// Local display preferences only: never part of memo content or server sync.
export const ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT = "edgeever:arithmetic-hints-preference-changed";

const STORAGE_PREFIX = "edgeever.arithmetic-hints:";
const storageKey = (scope: string | null, memoId: string | null): string | null =>
  scope && memoId ? `${STORAGE_PREFIX}${JSON.stringify([scope, memoId])}` : null;

// Failed writes must win over readable but stale localStorage for this session.
const sessionValues = new Map<string, boolean | null>();
const pendingKeys = new Set<string>();
// Keep old render snapshots/setters attached to the same note during an id swap.
const remappedKeys = new Map<string, string>();
const resolveKey = (key: string): string => {
  while (remappedKeys.has(key)) key = remappedKeys.get(key)!;
  return key;
};
const getStorage = (): Storage | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

const readPreference = (key: string): boolean | null => {
  if (pendingKeys.has(key)) return sessionValues.get(key) ?? null;
  try {
    const storage = getStorage();
    if (storage) {
      const raw = storage.getItem(key);
      const value = raw === "true" ? true : raw === "false" ? false : null;
      sessionValues.set(key, value);
      return value;
    }
  } catch {
    // Keep the last known value when storage access becomes restricted.
  }
  return sessionValues.get(key) ?? null;
};

export const readArithmeticHintsPreference = (scope: string | null, memoId: string | null): boolean => {
  const key = storageKey(scope, memoId);
  return key !== null && readPreference(resolveKey(key)) === true;
};

const writePreference = (key: string, value: boolean) => {
  sessionValues.set(key, value);
  pendingKeys.add(key);
  try {
    const storage = getStorage();
    if (storage) {
      storage.setItem(key, JSON.stringify(value));
      pendingKeys.delete(key);
    }
  } catch {
    // The session value still applies even if localStorage rejects the write.
  }
};

const notifyPreferenceChanged = (scope: string | null, memoId: string | null) => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT, {
      detail: { scope, memoId },
    }));
  }
};

export const writeArithmeticHintsPreference = (
  scope: string | null,
  memoId: string | null,
  enabled: boolean,
): void => {
  const key = storageKey(scope, memoId);
  if (key === null) return;
  writePreference(resolveKey(key), enabled === true);
  notifyPreferenceChanged(scope, memoId);
};

export const remapArithmeticHintsPreferences = (
  scope: string | null,
  memoIdMappings: ReadonlyMap<string, string>,
): void => {
  if (!scope) return;
  const changedIds: string[] = [];
  for (const [from, to] of memoIdMappings) {
    if (typeof from !== "string" || typeof to !== "string") continue;
    const fromKey = storageKey(scope, from);
    const toKey = storageKey(scope, to);
    if (fromKey === null || toKey === null) continue;
    const source = resolveKey(fromKey);
    const destination = resolveKey(toKey);
    if (source === destination) continue;
    const previous = readPreference(source);
    // An explicit false at the destination is just as intentional as true.
    if (readPreference(destination) === null && previous !== null) {
      writePreference(destination, previous);
    }
    remappedKeys.set(source, destination);
    sessionValues.delete(source);
    pendingKeys.delete(source);
    try {
      getStorage()?.removeItem(source);
    } catch {
      // The alias still prevents a failed removal from reviving the old id.
    }
    changedIds.push(to);
  }
  // Finish the whole batch before a listener can render a remapped selection.
  for (const memoId of changedIds) notifyPreferenceChanged(scope, memoId);
};

/** Workspace lifetime, independent of whether any note editor is mounted. */
export const subscribeArithmeticHintsRemapping = (scope: string | null): (() => void) => {
  if (!scope || typeof window === "undefined") return () => undefined;
  const target = window;
  const onRemap = (event: Event) => {
    // The legacy event has no scope; only the current workspace owns it.
    if (scope !== getActiveSyncScope()) return;
    const mappings = (event as CustomEvent<ReadonlyMap<string, string>>).detail;
    if (mappings instanceof Map) remapArithmeticHintsPreferences(scope, mappings);
  };
  target.addEventListener(MEMO_ID_REMAPPED_EVENT, onRemap);
  return () => target.removeEventListener(MEMO_ID_REMAPPED_EVENT, onRemap);
};

export const subscribeArithmeticHintsPreference = (
  scope: string | null,
  memoId: string | null,
  onChange: () => void,
): (() => void) => {
  const key = storageKey(scope, memoId);
  if (key === null || typeof window === "undefined") return () => undefined;
  const target = window;
  const onLocal = (event: Event) => {
    const detail = (event as CustomEvent<{ scope?: string; memoId?: string } | undefined>).detail;
    if (detail?.scope !== scope || typeof detail.memoId !== "string") return;
    const changedKey = storageKey(scope, detail.memoId);
    if (changedKey !== null && resolveKey(changedKey) === resolveKey(key)) onChange();
  };
  const onStorage = (event: StorageEvent) => {
    const currentKey = resolveKey(key);
    if (event.key !== currentKey && event.key !== null) return;
    if (event.storageArea && event.storageArea !== getStorage()) return;
    // Another tab's write (including remove/clear) supersedes session fallback.
    pendingKeys.delete(currentKey);
    sessionValues.delete(currentKey);
    onChange();
  };
  const onRemap = (event: Event) => {
    // The legacy event has no scope, so only the currently active account owns it.
    if (scope !== getActiveSyncScope()) return;
    const mappings = (event as CustomEvent<ReadonlyMap<string, string>>).detail;
    if (mappings instanceof Map) remapArithmeticHintsPreferences(scope, mappings);
  };
  target.addEventListener(ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT, onLocal);
  target.addEventListener("storage", onStorage);
  target.addEventListener(MEMO_ID_REMAPPED_EVENT, onRemap);
  return () => {
    target.removeEventListener(ARITHMETIC_HINTS_PREFERENCE_CHANGED_EVENT, onLocal);
    target.removeEventListener("storage", onStorage);
    target.removeEventListener(MEMO_ID_REMAPPED_EVENT, onRemap);
  };
};
