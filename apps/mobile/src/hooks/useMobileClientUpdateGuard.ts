import { useEffect, useRef } from "react";
import { mobileClientUpdateSafety, prepareMobileClientUpdate } from "../lib/mobile-update-safety";

/** Keep ownership stable while async work reads the current mounted workspace. */
export const useMobileClientUpdateGuard = (options: Parameters<typeof prepareMobileClientUpdate>[0]) => {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    // The production forced-sync callback owns the client/account/data scope.
    // Check its identity synchronously too: a render can precede effect cleanup.
    const syncOwner = latest.current.syncAllPending;
    return mobileClientUpdateSafety.registerGuard(
      () => prepareMobileClientUpdate(latest.current),
      () => latest.current.syncAllPending === syncOwner && !latest.current.hasActiveEditor(),
    );
  }, [options.syncAllPending]);
};

export const useMobileUpdateEditor = (active: boolean, flushDraft: () => Promise<unknown>) => {
  const latest = useRef(flushDraft);
  latest.current = flushDraft;
  useEffect(() => {
    if (active) return mobileClientUpdateSafety.registerEditor(() => latest.current());
  }, [active]);
};
