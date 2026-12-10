import type { InstanceAnnouncement } from "@edgeever/client";
import { gt, valid } from "semver";

export const isMobileClientUpdateNeeded = (installedVersion: string | null, target: string | null) => Boolean(
  installedVersion && target && /^\d+\.\d+\.\d+$/.test(target)
  && valid(installedVersion) === installedVersion && valid(target) === target && gt(target, installedVersion)
);

export type MobileAnnouncementState = {
  announcement: InstanceAnnouncement | null;
  visible: boolean;
  refreshing: boolean;
  error: boolean;
};

/** A notice is content, never permission to reload or install a client. */
export const createMobileAnnouncementController = (options: {
  fetchAnnouncement: () => Promise<{ announcement: InstanceAnnouncement | null }>;
  onChange: (state: MobileAnnouncementState) => void;
}) => {
  let state: MobileAnnouncementState = { announcement: null, visible: false, refreshing: false, error: false };
  let dismissedRevision: string | null = null;
  let pending: Promise<void> | null = null;
  let disposed = false;
  const emit = (next: MobileAnnouncementState) => {
    if (disposed) return;
    state = next;
    options.onChange(state);
  };
  return {
    refresh: (): Promise<void> => {
      if (disposed) return Promise.resolve();
      if (pending) return pending;
      emit({ ...state, refreshing: true, error: false });
      pending = (async () => {
        try {
          const { announcement } = await options.fetchAnnouncement();
          emit({ announcement, visible: announcement !== null && announcement.revision !== dismissedRevision, refreshing: false, error: false });
        } catch {
          emit({ ...state, refreshing: false, error: true });
        }
      })().finally(() => { pending = null; });
      return pending;
    },
    dismiss: () => {
      dismissedRevision = state.announcement?.revision ?? null;
      emit({ ...state, visible: false });
    },
    dispose: () => { disposed = true; },
  };
};
