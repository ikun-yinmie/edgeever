import { useCallback, useSyncExternalStore } from "react";
import {
  readArithmeticHintsPreference,
  subscribeArithmeticHintsPreference,
  writeArithmeticHintsPreference,
} from "@/lib/arithmetic-hints-preferences";
import { getActiveSyncScope } from "@/lib/sync-preferences";

const getServerSnapshot = () => false;

export const useArithmeticHintsPreference = (
  memoId: string | null,
): readonly [boolean, (enabled: boolean) => void] => {
  // Capture both identifiers in this render; never re-resolve a later account
  // inside a stale subscription or setter from the previous note.
  const scope = getActiveSyncScope();
  const subscribe = useCallback(
    (onChange: () => void) => subscribeArithmeticHintsPreference(scope, memoId, onChange),
    [scope, memoId],
  );
  const getSnapshot = useCallback(
    () => readArithmeticHintsPreference(scope, memoId),
    [scope, memoId],
  );
  const enabled = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setEnabled = useCallback(
    (next: boolean) => writeArithmeticHintsPreference(scope, memoId, next),
    [scope, memoId],
  );

  return [enabled, setEnabled] as const;
};
