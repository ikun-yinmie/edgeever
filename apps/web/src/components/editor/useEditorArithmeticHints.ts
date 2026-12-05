import { useLayoutEffect } from "react";
import type { Editor } from "@tiptap/react";
import { useArithmeticHintsPreference } from "@/hooks/useArithmeticHintsPreference";
import { ARITHMETIC_HINTS_PLUGIN_KEY } from "./ArithmeticHints";

/** Keep the reused view in sync without writing or saving any document content. */
export const useEditorArithmeticHints = ({
  editor,
  memoId,
  hydratedMemoId,
  documentVersion,
  richTextVisible,
  resultLabel,
}: {
  editor: Editor | null;
  memoId: string | null;
  hydratedMemoId: string | null;
  documentVersion: number;
  richTextVisible: boolean;
  resultLabel: string;
}) => {
  const [enabled, setEnabled] = useArithmeticHintsPreference(memoId);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const nextEnabled = enabled && richTextVisible && Boolean(memoId) && memoId === hydratedMemoId;
    // Hydration replaces EditorState (including plugin state). Check the
    // published document version as well as preferences after each reset.
    const current = ARITHMETIC_HINTS_PLUGIN_KEY.getState(editor.state);
    if (current && current.resultLabel !== resultLabel) {
      editor.commands.setArithmeticHintsResultLabel(resultLabel);
    }
    if (current && current.enabled !== nextEnabled) {
      editor.commands.setArithmeticHintsEnabled(nextEnabled);
    }
  }, [editor, enabled, memoId, hydratedMemoId, documentVersion, richTextVisible, resultLabel]);
  return [enabled, setEnabled] as const;
};
