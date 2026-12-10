import AsyncStorage from "@react-native-async-storage/async-storage";
import { beginMobileClientUpdateMutation } from "./mobile-update-safety";

const MOBILE_DRAFT_PREFIX = "edgeever.mobile.memoDraft:";
const MOBILE_NEW_DRAFT_PREFIX = "edgeever.mobile.newMemoDraft:";

const mutateDraft = async (write: () => Promise<void>) => {
  const mutation = beginMobileClientUpdateMutation();
  mutation.changed();
  try { await write(); }
  finally { mutation.finish(); }
};

export type MobileMemoDraft = {
  memoId: string;
  expectedRevision: number;
  title: string;
  contentMarkdown: string;
  notebookId: string;
  tagsText: string;
  updatedAt: string;
};

export type MobileNewMemoDraft = {
  title: string;
  contentMarkdown: string;
  notebookId: string;
  tagsText: string;
  updatedAt: string;
};

export const readMobileMemoDraft = async (memoId: string): Promise<MobileMemoDraft | null> => {
  const rawValue = await AsyncStorage.getItem(getMobileMemoDraftKey(memoId));

  if (!rawValue) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawValue);
    return isMobileMemoDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const writeMobileMemoDraft = (draft: MobileMemoDraft) => mutateDraft(() => AsyncStorage.setItem(getMobileMemoDraftKey(draft.memoId), JSON.stringify(draft)));

export const clearMobileMemoDraft = (memoId: string) => mutateDraft(() => AsyncStorage.removeItem(getMobileMemoDraftKey(memoId)));

export const readMobileNewMemoDraft = async (scope: string): Promise<MobileNewMemoDraft | null> => {
  const rawValue = await AsyncStorage.getItem(getMobileNewMemoDraftKey(scope));
  if (!rawValue) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawValue);
    return isMobileNewMemoDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const writeMobileNewMemoDraft = (scope: string, draft: MobileNewMemoDraft) =>
  mutateDraft(() => AsyncStorage.setItem(getMobileNewMemoDraftKey(scope), JSON.stringify(draft)));

export const clearMobileNewMemoDraft = (scope: string) => mutateDraft(() => AsyncStorage.removeItem(getMobileNewMemoDraftKey(scope)));

/** A saved draft is not evidence of a synced note. Never discard it for an update. */
export const hasMobileLocalDrafts = async (scope: string, belongsToWorkspace: (memoId: string) => Promise<boolean>) => {
  const newDraft = await readMobileNewMemoDraft(scope);
  if (newDraft && [newDraft.title, newDraft.contentMarkdown, newDraft.tagsText].some((value) => value.trim())) return true;
  const keys = await AsyncStorage.getAllKeys();
  for (const key of keys) {
    if (!key.startsWith(MOBILE_DRAFT_PREFIX)) continue;
    const memoId = key.slice(MOBILE_DRAFT_PREFIX.length);
    if (await belongsToWorkspace(memoId) && await AsyncStorage.getItem(key)) return true;
  }
  return false;
};

const getMobileMemoDraftKey = (memoId: string) => `${MOBILE_DRAFT_PREFIX}${memoId}`;
const getMobileNewMemoDraftKey = (scope: string) => `${MOBILE_NEW_DRAFT_PREFIX}${encodeURIComponent(scope)}`;

const isMobileMemoDraft = (value: unknown): value is MobileMemoDraft => {
  if (!value || typeof value !== "object") {
    return false;
  }

  const draft = value as Partial<MobileMemoDraft>;
  return (
    typeof draft.memoId === "string" &&
    typeof draft.expectedRevision === "number" &&
    typeof draft.title === "string" &&
    typeof draft.contentMarkdown === "string" &&
    typeof draft.notebookId === "string" &&
    typeof draft.tagsText === "string" &&
    typeof draft.updatedAt === "string"
  );
};

const isMobileNewMemoDraft = (value: unknown): value is MobileNewMemoDraft => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const draft = value as Partial<MobileNewMemoDraft>;
  return (
    typeof draft.title === "string" &&
    typeof draft.contentMarkdown === "string" &&
    typeof draft.notebookId === "string" &&
    typeof draft.tagsText === "string" &&
    typeof draft.updatedAt === "string"
  );
};
