import type { MemoSummary } from "../../../packages/shared/src/types";

export type MemoSortFixtureApi = {
  events: string[];
  pinnedEvents: string[];
  openedMemos: string[];
  setMemos: (memos: MemoSummary[]) => void;
  dispose: () => void;
};

declare global {
  interface Window {
    memoSortFixture: MemoSortFixtureApi;
  }
}
