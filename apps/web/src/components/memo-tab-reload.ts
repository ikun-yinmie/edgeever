import { useCallback, useEffect, useRef, useState } from "react";

export type MemoTabReloadStates = Record<string, "pending" | "success" | "error">;

/** Single flight per note, independent of selection or presentation rerenders. */
export const createMemoTabReloadController = (
  onChange: (states: MemoTabReloadStates) => void,
  { setTimeout: schedule = setTimeout, clearTimeout: cancel = clearTimeout } = {},
) => {
  const inFlight = new Map<string, Promise<void>>();
  const dismissals = new Map<string, ReturnType<typeof setTimeout>>();
  let states: MemoTabReloadStates = {};
  let disposed = false;
  const publish = () => { if (!disposed) onChange({ ...states }); };
  const finish = (memoId: string, status: "success" | "error") => {
    if (disposed) return;
    states = { ...states, [memoId]: status };
    publish();
    dismissals.set(memoId, schedule(() => {
      dismissals.delete(memoId);
      delete states[memoId];
      publish();
    }, status === "success" ? 4000 : 6000));
  };

  return {
    reload(memoId: string, read: () => void | Promise<void>): Promise<void> {
      if (disposed) return Promise.resolve();
      const existing = inFlight.get(memoId);
      if (existing) return existing;
      const dismissal = dismissals.get(memoId);
      if (dismissal !== undefined) cancel(dismissal);
      dismissals.delete(memoId);
      const request = Promise.resolve().then(read).then(
        () => finish(memoId, "success"),
        () => finish(memoId, "error"),
      ).finally(() => inFlight.delete(memoId));
      inFlight.set(memoId, request);
      states = { ...states, [memoId]: "pending" };
      publish();
      return request;
    },
    dispose() {
      disposed = true;
      inFlight.clear();
      dismissals.forEach(timer => cancel(timer));
      dismissals.clear();
    },
  };
};

export const useMemoTabReload = (onReload: (memoId: string) => void | Promise<void>) => {
  const [reloadStates, setReloadStates] = useState<MemoTabReloadStates>({});
  const controllerRef = useRef<ReturnType<typeof createMemoTabReloadController> | null>(null);
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;
  useEffect(() => {
    const controller = createMemoTabReloadController(setReloadStates);
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      controller.dispose();
    };
  }, []);
  const reload = useCallback((memoId: string) => {
    const read = onReloadRef.current;
    return controllerRef.current?.reload(memoId, () => read(memoId)) ?? Promise.resolve();
  }, []);
  return { reloadStates, reload };
};
