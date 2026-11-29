import { docToMarkdown, type MemoDetail } from "@edgeever/shared";
import { updateMemoTaskDocument, type MemoTask, type MemoTaskMark } from "@edgeever/shared/memo-tasks";

export const prepareMobileTaskUpdate = (
  memo: MemoDetail | null,
  task: MemoTask,
  mark: MemoTaskMark,
  draft: { contentMarkdown: string } | null,
) => {
  if (!memo || memo.isDeleted || memo.id !== task.memoId) {
    throw new Error("笔记已删除或尚未同步，请刷新后重试");
  }
  if (draft && draft.contentMarkdown !== memo.contentMarkdown) {
    throw new Error("这篇笔记有未保存的编辑草稿，请先打开笔记完成保存");
  }
  const contentJson = updateMemoTaskDocument(memo.contentJson, task, mark);
  if (!contentJson) throw new Error("待办内容已变化，请刷新后重试");
  return { contentJson, contentMarkdown: docToMarkdown(contentJson) };
};
