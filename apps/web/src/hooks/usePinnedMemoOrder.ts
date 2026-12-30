import { useCallback, useEffect, useState } from "react";
import {
  pinnedMemoOrderStorageKey,
  readPinnedMemoOrder,
  remapPinnedMemoOrder,
  writePinnedMemoOrder,
  type PinnedMemoOrder,
} from "@/lib/pinned-memo-order";
import { MEMO_ID_REMAPPED_EVENT } from "@/lib/sync-events";

export const usePinnedMemoOrder = (scope: string) => {
  const key = pinnedMemoOrderStorageKey(scope);
  const [snapshot, setSnapshot] = useState(() => ({ key, order: readPinnedMemoOrder(key) }));
  const setOrder = useCallback((order: PinnedMemoOrder) => {
    writePinnedMemoOrder(key, order);
    setSnapshot({ key, order });
  }, [key]);

  useEffect(() => {
    const reload = () => setSnapshot({ key, order: readPinnedMemoOrder(key) });
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) reload();
    };
    reload();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  useEffect(() => {
    if (snapshot.key !== key || snapshot.order.size === 0) return;
    const onRemap = (event: Event) => {
      const mappings = (event as CustomEvent<ReadonlyMap<string, string>>).detail;
      if (!(mappings instanceof Map)) return;
      const next = remapPinnedMemoOrder(snapshot.order, mappings);
      if (next !== snapshot.order) setOrder(next);
    };
    window.addEventListener(MEMO_ID_REMAPPED_EVENT, onRemap);
    return () => window.removeEventListener(MEMO_ID_REMAPPED_EVENT, onRemap);
  }, [key, setOrder, snapshot]);

  return [snapshot.key === key ? snapshot.order : readPinnedMemoOrder(key), setOrder] as const;
};
