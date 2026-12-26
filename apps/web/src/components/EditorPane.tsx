import { useRef, useState, useEffect, useCallback, useMemo, lazy, Suspense, type CSSProperties, type FocusEvent as ReactFocusEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import Placeholder from "@tiptap/extension-placeholder";
import { useTranslation } from "react-i18next";
import * as m from "motion/react-m";
import "katex/dist/katex.min.css";
import {
  ChevronLeft,
  History,
  RotateCcw,
  Trash2,
  Tags,
  ReplaceAll,
  Paperclip,
  Pencil,
  Sparkles,
  Type,
  X,
  Check,
  CircleAlert,
  LoaderCircle,
  FileDown,
  FileCode2,
  Save,
  Printer,
  Image as ImageIcon,
  Share2,
  Copy,
  ClipboardCopy,
  ClipboardType,
  ClipboardPaste,
  Scissors,
  Lock,
  Eye,
  ExternalLink as ExternalLinkIcon,
  UsersRound,
  CloudOff,
  RefreshCw,
  ListChecks,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingSurface } from "@/components/ui/LoadingSurface";
import { ClipboardCopyNotice } from "@/components/ClipboardCopyNotice";
import { MemoEditorHeaderActions } from "@/components/MemoEditorHeaderActions";
import { MemoEditorMetadataRow } from "@/components/MemoEditorMetadataRow";
import { MemoEditorTopRowLeading } from "@/components/MemoEditorTopRowLeading";
import {
  MEMO_EDITOR_TITLE_REGION_CLASS_NAME,
  MEMO_EDITOR_TOP_ROW_CLASS_NAME,
} from "@/components/MemoEditorChromeDensity";
import { MemoTitleInput } from "@/components/MemoTitleInput";
import { MemoStatusBadge } from "@/components/MemoStatusBadge";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { isSharedAccessReadOnly } from "@/lib/shared-with-me";
import { EditorToolbar } from "./EditorToolbar";
import { EditorParagraphFormatItems } from "./EditorParagraphFormatMenu";
import { EDITOR_PARAGRAPH_LINE_HEIGHT_CHANGED, readEditorParagraphLineHeight } from "@/lib/editor-paragraph-preference";
import { readEditorCursor, writeEditorCursor } from "@/lib/editor-cursor-memory";
import { EditorOutline } from "./EditorOutline";
import type { EditorDocumentState } from "./editor/editor-document-state";
import { MemoTasksDialog } from "./dialogs/MemoTasksDialog";
import { collectMemoTasks, updateMemoTaskDocument, type MemoTask, type MemoTaskMark } from "@/lib/memo-tasks";
import { setMemoTaskMark } from "@/lib/memo-task-editor";
import { MobileOutlineSheet } from "./MobileOutlineSheet";
import { ScrollToEdgeButtons } from "./ScrollToEdgeButtons";
import { useAiBubbleMenu } from "./editor/useAiBubbleMenu";
import {
  createEditorInstanceMemoIdentity,
  isEditorInstanceHydratedForMemo,
  reconcileEditorInstanceMemoIdentity,
  remapEditorInstanceMemoIdentity,
} from "./editor/editor-instance-identity";
import {
  isMarkdownSourceUnchanged,
  resolveMarkdownModeContent,
} from "./editor/editor-mode-content";
import { useEditorMarkdownMode } from "./editor/useEditorMarkdownMode";
import {
  captureEditorScrollMemory,
  readEditorScrollMemory,
  restoreEditorScrollMemory,
  writeEditorScrollMemory,
} from "./editor/editor-scroll-memory";
import {
  ImageUploadPlaceholderExtension,
  addImageUploadPlaceholder,
  createImageUploadPlaceholder,
  removeImageUploadPlaceholder,
  waitForImageSourceReady,
  updateImageUploadPlaceholder,
} from "./editor/image-upload-placeholder";
import {
  clampResourceInsertionTarget,
  clearNodeSelectionAtDocumentEnd,
  getResourceInsertionTarget,
  isSelectionInTaskItem,
  isTaskItemTarget,
  shouldSelectInsertedResources,
} from "@/lib/resource-insertion-target";
import { insertUploadedResources } from "@/lib/resource-insertion";
import {
  createSlashCommandExtension,
  type SlashCommandActions,
  type SlashCommandLabels,
} from "./editor/SlashCommandMenu";
import {
  createNoteLinkSuggestionExtension,
  type NoteLinkSuggestionLabels,
} from "./editor/NoteLinkSuggestion";
import { WeChatIcon } from "./WeChatIcon";
import { isNamedEditorTheme, resolveMemoEditorTheme, useEditorTheme, useMarkdownTheme } from "./ThemeProvider";
const MarkdownSourceEditor = lazy(() =>
  import("./editor/MarkdownSourceEditor").then((module) => ({
    default: module.MarkdownSourceEditor,
  })),
);
import { sanitizeAndScopeCss } from "@/lib/css-sandbox";
import { buildBackgroundImageVars } from "@/lib/custom-editor-theme";
import { RevisionHistoryDialog } from "./dialogs/RevisionHistoryDialog";
import { ExternalLinkDialog } from "./dialogs/ExternalLinkDialog";
import { MathFormulaDialog } from "./dialogs/MathFormulaDialog";
import { VideoEmbedDialog } from "./editor/VideoEmbedDialog";
import { EditorBlockDragHandle, EditorBlockTransformMenu } from "./editor/EditorBlockDragHandle";
import {
  applyMathFormula,
  deleteMathFormula,
  resolveMathFormulaTarget,
  selectedTextAsLatex,
  type MathFormulaDraft,
} from "./editor/math-formula";
import { memoShareQueryKey, ShareMemoDialog } from "./dialogs/ShareMemoDialog";
import { ShareNoteImageDialog } from "./dialogs/ShareNoteImageDialog";
import { ExportNoteHtmlDialog } from "./dialogs/ExportNoteHtmlDialog";
import { AiAssistantDialog, type AiAssistantAnchor } from "./dialogs/AiAssistantDialog";
import { api, getOrCreateClientDeviceId } from "@/lib/api";
import { isDesktopResourceRuntime, stageDesktopResource, toDesktopResourceDownloadUrl, toDesktopResourceUrl } from "@/lib/desktop-resources";
import { isInlineOpenableResource, toInlineResourceUrl, toOfficePreviewUrl } from "@/lib/resource-open";
import { contentReferencesStagedResourceUrl, findMatchingMemoResource, repairMemoStagedResourceUrls, repairTiptapStagedResourceUrls } from "@/lib/staged-resource-repair";
import { cn, formatDateTime, parseTagsText } from "@/lib/utils";
import { EDITOR_CONTENT_MAX_WIDTH, EDITOR_CONTENT_MAX_WIDTH_COLLAPSED } from "@/lib/workspace-ui";
import {
  countMemoCharacters,
  createEdgeEverDocumentExtensions,
  createHandwritingCanvasAttributes,
  HANDWRITING_CANVAS_NODE_TYPE,
  docToMarkdown,
  MEMO_CONTENT_STYLE,
  markdownToDoc,
  normalizeImageGalleries,
  PLUGIN_EMBED_NODE_TYPE,
  pluginEmbedToMarkdown,
  wrapDetailsContentHtml,
  isPdfAttachment,
  resolveMemoContentDoc,
  getCollapsedHeadingPositions,
  resolveCollapsibleHeadingPositions,
  toggleAllHeadingsCollapsed,
  type Notebook,
  type MemoDetail,
  type MemoStatus,
  type MemoSummary,
  type MemoEditSession,
  type TiptapDoc,
  createMemoLinkHref,
  parseMemoLinkHref,
} from "@edgeever/shared";
import { DEFAULT_IMAGE_WIDTH_PERCENT, TASK_ITEM_DEFAULT_IMAGE_WIDTH_PERCENT } from "@edgeever/shared/image-display";
import { EdgeEverLink } from "@edgeever/shared/editor-link";
import { createEdgeEverMathematics } from "@edgeever/shared/mathematics";
import { codeBlockLowlight, EdgeEverCodeBlock } from "@/lib/code-block";
import { EdgeEverTextBackgroundColor, EdgeEverTextColor, EdgeEverTextFontSize } from "@edgeever/shared";
import { compressImageForUpload } from "@/lib/image-compression";
import { LOCAL_DATABASE_INTERRUPTED_EVENT, localDb, selectNewestLocalDraft, type MemoUpdateSyncPayload } from "@/lib/local-db";
import { persistEmergencyDraft, readEmergencyDraft, removeEmergencyDraft } from "@/lib/emergency-draft";
import { useSyncPreferences } from "@/hooks/useSyncPreferences";
import {
  SYNC_PREFERENCES_CHANGED_EVENT,
  getSyncPreferences,
} from "@/lib/sync-preferences";
import { getMemoUpdateQueueId, isMemoUpdateAlreadyApplied, queueMemoUpdate } from "@/lib/sync-queue";
import {
  getMemoSaveConflictInfoFromQueueItem,
} from "@/lib/memo-save-conflict";
import { copyImageBlobToClipboard, copyTextToClipboard } from "@/lib/clipboard";
import { isLocalMemoId, remapLocalDraftMemoId } from "@/lib/local-mirror";
import { alignContextMenuToPoint } from "@/lib/context-menu-placement";
import { shouldAcceptRemoteMemoDetail } from "@/lib/memo-detail-freshness";
import type { EdgeEverRepository } from "@/lib/repository";
import {
  EDITOR_LOCAL_SAVE_DELAY_MS,
  formatShortcutBinding,
  getEditableMemoTitle,
  getNotebookMoveOptions,
  readDesktopReadingProtectionPreference,
  readEditorOutlineCollapsedPreference,
  readEditorPhonePreviewPreference,
  readNoteEditorOutlineCollapsed,
  readNoteReadingProtection,
  writeNoteEditorOutlineCollapsed,
  writeNoteReadingProtection,
  writeEditorPhonePreviewPreference,
  type EditorContentAlignment,
  type MemoDocumentActionRequest,
  type ShortcutSettings,
} from "@/lib/app-helpers";
import { isPaperEditorTheme, publishEditorCssVars, resolvePaperEditorTheme } from "@/lib/publish-layout";
import { resolveEditorShortcutSettings } from "@/lib/editor-shortcuts-settings";
import { flushEditorForSafeUpdate, registerEditorUpdateFlush } from "@/lib/update-install-flush";
import { reconcileEditorSaveStateAfterSync } from "@/lib/editor-save-state";
import { createEditorShortcutExtension } from "@edgeever/shared";
import { ThemeBlock } from "./ThemeBlock";
import { EditorPhonePreview, PhonePreviewGlyph } from "./EditorPhonePreview";
import {
  applyPlainTextTab,
  getAiSlashCommandStart,
  handleConsecutiveListEnter,
  insertListItemChildParagraph,
  isSelectionInsideListItem,
  preserveEmptyListIndentOnBackspace,
  saveAndSyncEditor,
  shouldOpenAiFromSpace,
  sinkListItemPreservingAttrs,
  splitTaskItemWithoutInheritedMarks,
  toggleTaskItemCollapseAtSelection,
  wrapIndentedParagraphInList,
} from "@/lib/editor-shortcuts";
import {
  AI_SPACE_SHORTCUT_CHANGED_EVENT,
  readAiSpaceShortcutPreference,
} from "@/lib/ai-space-shortcut-preference";
import {
  EDITOR_LINK_OPEN_MODE_CHANGED_EVENT,
  getStoredEditorLinkOpenMode,
  resolveEditorLinkRequireModifier,
  shouldOpenEditorLink,
  shouldOpenInternalNoteLink,
  shouldShowEditorLinkOpenHint,
  type EditorLinkOpenMode,
} from "@/lib/editor-link-click";
import {
  formatMarkdownLink,
  insertMarkdownSnippet,
  isAttachmentLinkHref,
} from "@/lib/editor-external-link";
import { insertAiDraftAtTextCursor } from "@/lib/ai-draft-insertion";
import { createFileBatchQueue, processFileUploadBatch } from "@/lib/file-batch";
import { MEMO_ID_REMAPPED_EVENT, MEMO_SYNC_ACKNOWLEDGED_EVENT } from "@/lib/sync-events";
import { useStandaloneMobileEditor } from "@/hooks/useStandaloneMobileEditor";
import { statusSettleMotion } from "@/lib/motion";
import {
  getRichTextAiSelectionContext,
  getRichTextAiReplacementRange,
  getRichTextAiSelectionReplacement,
  normalizeAiSelectionReplacement,
} from "@/lib/ai-selection-replacement";
import { getAttachmentResourceId } from "@/lib/attachment-links";
import {
  getAttachmentHoverTarget,
  getAttachmentLinkFromEventTarget,
  isInsideAttachmentHoverRegion,
  resolveAttachmentMenuFilename,
} from "./editor/attachment-resource-menu";
import {
  IMAGE_CONTEXT_MENU_SHOW_EVENT,
  IMAGE_MENU_HIDE_EVENT,
  IMAGE_MENU_SHOW_EVENT,
  IMAGE_PREVIEW_SHOW_EVENT,
  ResizableImage,
  type ImageContextMenuRequestDetail,
  type ImageMenuRequestDetail,
  type ImagePreviewRequestDetail,
} from "./editor/ResizableImage";
import { EditableImageGallery } from "./editor/ImageGallery";
import { ImageViewer } from "./editor/ImageViewer";
import { PdfAttachment } from "./editor/PdfAttachment";
import { FileAttachment } from "./editor/FileAttachment";
import { CollapsibleTaskItem } from "./editor/CollapsibleTaskItem";
import { HeadingTaskToggle } from "./editor/heading-task-toggle";
import { summarizeTaskCollapse, toggleAllTaskItemsCollapsed } from "./editor/task-collapse-controls";
import { createMobileListPreview, mobileListPreviewKey } from "./editor/mobile-list-preview";
import {
  copySelectionAsPlainText,
  copySelectionWithFormat,
  pasteClipboardAsPlainText,
} from "@/lib/format-painter";
import { createInlineFieldExtension } from "./editor/InlineField";
import { ArithmeticHints } from "./editor/ArithmeticHints";
import { ArithmeticHintsMenuItem } from "./editor/ArithmeticHintsMenuItem";
import { useEditorArithmeticHints } from "./editor/useEditorArithmeticHints";
import { createPluginEmbedExtension } from "./editor/PluginEmbed";
import { useEditorDocumentActions } from "./editor/useEditorDocumentActions";
import { useEditorSaveStatus } from "./editor/useEditorSaveStatus";
import { getEditorSaveChrome } from "./editor/editor-save-chrome";
import { classifyEditorSaveFailure, shouldLeaveEditorAfterSaveError } from "./editor/editor-save-failure";
import { useCollabPresence, type CollabConflictInfo } from "./editor/collab-presence";
import {
  createCollabCursorExtension,
  shouldEnableCollabRealtime,
  useCollabRealtimeSession,
  COLLAB_DOCUMENT_FIELD,
} from "./editor/collab-realtime";
import { Collaboration } from "@tiptap/extension-collaboration";
import type { ShareDisplayPolicySummary } from "@edgeever/client";
import { CollabConflictBar, CollabPresenceBadge } from "./editor/CollabConflictBar";
import { useEditorSaveConflictActions } from "./editor/useEditorSaveConflictActions";
import { useEditorNoteSearchController } from "./editor/useEditorNoteSearchController";
import { EditorNoteLinkPicker } from "./editor/EditorNoteLinkPicker";
import { EditorResourceDialogs } from "./editor/EditorResourceDialogs";
import { EditorNoteSearchBar } from "./editor/EditorNoteSearchBar";
import { EditorSaveRecoveryBanner } from "./editor/EditorSaveRecoveryBanner";
import {
  EmptyEditorHeader,
  IconTooltip,
  NoteLinkInteractionHint,
  ResourceActionMenu,
  type NoteLinkHintPosition,
} from "./editor/EditorPaneChrome";
import {
  resolveEditorDraftState,
  shouldReplaceEditorDocument,
} from "./editor/editor-draft-state";
import {
  pendingEditorInsertMatchesMemo,
  shouldInsertPendingEditorFiles,
  usablePendingInsertFiles,
} from "./editor/editor-pending-insert";
import type { EdgeEverPluginHost, PluginEditorAdapter } from "@/lib/plugins/plugin-host";
import {
  useEditorResourceActions,
  type AttachmentMenuTarget,
  type ImageMenuTarget,
  type ResourceDialogState,
  type ResourceMenuTarget,
} from "./editor/useEditorResourceActions";
import { removeAttachmentAt, renameAttachmentAt } from "./editor/attachment-editor-range";
import {
  createLocalEditSession,
  focusMobilePlainTextElement,
  getEditorNavigableLinkFromEventTarget,
  getMobilePlainTextElementValue,
  getNoteLinkFromEventTarget,
  getNoteLinkHintPosition,
  getResourceFilesFromDataTransfer,
  shouldInsertDroppedResourceFiles,
  isCreatedMemoEditorFocused,
  isEditorReady,
  MemoSaveRequestError,
  releaseEditorMedia,
  resetEditorDocument,
  shouldRetryCreatedMemoFocus,
  MOBILE_DRAFT_PERSIST_DELAY_MS,
  MOBILE_EDITOR_QUERY,
  PHONE_PREVIEW_STAGE_QUERY,
  requiresLocalEditSession,
  setMobilePlainTextElementValue,
  SUPPORTED_PASTE_IMAGE_TYPES,
  syncStatusToSaveState,
  type AiInsertionTarget,
  type AiSelectionContext,
  type MobilePlainTextElement,
} from "./editor/editor-pane-helpers";

type EditorPaneProps = {
  memo: MemoDetail | null;
  repository: EdgeEverRepository;
  /** Present when the open note lives in another workspace via a group share. */
  sharedAccess?: {
    canEdit: boolean;
    groupId: string | null;
    groupName: string | null;
    /** False when the sharer forbade keeping a personal copy of the note. */
    allowCopy?: boolean;
  } | null;
  /** Group share display policy for this view, when the server filtered it. */
  sharedDisplayPolicy?: ShareDisplayPolicySummary | null;
  /** Display name shown on our caret and in peers' lists during realtime editing. */
  collabDisplayName?: string;
  /** True when the API runtime serves collaboration sockets (self-hosted). */
  realtimeCapable?: boolean;
  /** Save a copy of the shared note into the viewer's own workspace. */
  onSaveSharedCopy?: (memo: MemoDetail) => Promise<MemoDetail>;
  desktopFocusMode: boolean;
  onToggleDesktopFocusMode: () => void;
  editorContentAlignment: EditorContentAlignment;
  mobileDefaultEditMemoId: string | null;
  pendingInsertFiles?: { memoId: string; files: File[] } | null;
  onPendingInsertFilesConsumed?: () => void;
  preserveUnsavedContentFromMemoId?: string | null;
  saveBlocked?: boolean;
  isTrashView: boolean;
  readOnly?: boolean;
  notebooks: Notebook[];
  isLoading: boolean;
  contentSearchQuery?: string;
  contentSearchCaseSensitive?: boolean;
  contentSearchWholeWord?: boolean;
  contentSearchHandoffToken: number;
  imageCompressionEnabled: boolean;
  onBackToList: () => void;
  onSaved: (memo: MemoDetail) => Promise<void>;
  onDeleted: (memoId: string) => Promise<void>;
  onPermanentDeleted: (memoId: string) => Promise<void>;
  onRestored: (memoId: string) => Promise<void>;
  onMobileDefaultEditConsumed: () => void;
  onSaveAsTemplate: (memo: MemoDetail, name: string) => Promise<void>;
  searchFocusToken: number;
  replaceFocusToken: number;
  aiAssistantOpenToken: number;
  saveAndSyncToken: number;
  readingProtectionToggleToken: number;
  editorModeToggleToken: number;
  outlineToggleToken: number;
  shortcutSettings: ShortcutSettings;
  onSyncRequested: () => Promise<void>;
  documentActionRequest?: MemoDocumentActionRequest | null;
  onDocumentActionConsumed?: (requestId: number) => void;
  selectionActionBar?: ReactNode;
  onOpenMemo?: (memoId: string) => void;
  onOpenAiPrompts?: () => void;
  companionAvailable?: boolean;
  beforeCompanionApply?: () => Promise<void>;
  onCompanionNotesChanged?: () => Promise<void>;
  onOpenCompanionNote?: (id: string, notebookId: string) => void;
  pluginHost: EdgeEverPluginHost;
  pluginNavigationRequest?: { id: number; noteId: string; search: string } | null;
  onOpenExecutionCenter: () => void;
  onRevealNotebook?: () => void;
  taskNavigationRequest?: { id: number; memoId: string; path: number[]; text: string } | null;
};

type RichEditorPaneProps = EditorPaneProps & {
  onRequestMobileNativeEdit?: () => void;
};

export const EditorPane = (props: EditorPaneProps) => {
  const { t } = useTranslation();
  const readOnly = Boolean(props.readOnly) || props.isTrashView || Boolean(props.memo?.isDeleted);
  const sharedReadOnly = isSharedAccessReadOnly(props.sharedAccess);
  const { editingActive, requestEdit } = useStandaloneMobileEditor({
    memoId: props.memo?.id ?? null,
    mobileDefaultEditMemoId: props.mobileDefaultEditMemoId,
    onDefaultEditConsumed: props.onMobileDefaultEditConsumed,
    readOnly: readOnly || sharedReadOnly,
  });

  if (editingActive) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center bg-card text-sm font-medium text-slate-400">
        {t("editor.openEditor")}
      </div>
    );
  }

  return (
    <RichEditorPane
      {...props}
      mobileDefaultEditMemoId={props.mobileDefaultEditMemoId}
      onRequestMobileNativeEdit={requestEdit}
    />
  );
};
const RichEditorPane = ({
  memo,
  repository,
  desktopFocusMode,
  onToggleDesktopFocusMode,
  editorContentAlignment,
  mobileDefaultEditMemoId,
  pendingInsertFiles = null,
  onPendingInsertFilesConsumed,
  preserveUnsavedContentFromMemoId: _preserveUnsavedContentFromMemoId,
  saveBlocked: _saveBlocked = false,
  isTrashView,
  readOnly: forceReadOnly = false,
  notebooks,
  isLoading,
  contentSearchQuery = "",
  contentSearchCaseSensitive = false,
  contentSearchWholeWord = false,
  contentSearchHandoffToken,
  imageCompressionEnabled,
  onBackToList,
  onSaved,
  onDeleted,
  onPermanentDeleted,
  onRestored,
  onMobileDefaultEditConsumed,
  onSaveAsTemplate,
  searchFocusToken,
  replaceFocusToken,
  aiAssistantOpenToken,
  saveAndSyncToken,
  readingProtectionToggleToken,
  editorModeToggleToken,
  outlineToggleToken,
  shortcutSettings,
  onSyncRequested,
  documentActionRequest,
  onDocumentActionConsumed,
  selectionActionBar,
  onOpenMemo,
  onOpenAiPrompts,
  companionAvailable = false,
  beforeCompanionApply,
  onCompanionNotesChanged,
  onOpenCompanionNote,
  pluginHost,
  pluginNavigationRequest,
  onOpenExecutionCenter,
  onRevealNotebook,
  taskNavigationRequest,
  onRequestMobileNativeEdit,
  sharedAccess,
  sharedDisplayPolicy = null,
  collabDisplayName = "",
  realtimeCapable = false,
  onSaveSharedCopy,
}: RichEditorPaneProps) => {
  const { t, i18n } = useTranslation();
  const { customEditorTheme } = useEditorTheme();
  const memoEditorTheme = resolveMemoEditorTheme(memo?.theme ?? null);
  const resolvedEditorTheme = memoEditorTheme ?? "default";
  const { markdownTheme } = useMarkdownTheme();
  const queryClient = useQueryClient();
  const resourceInsertionLimit = useMemo(createFileBatchQueue, []);
  const isSelectionMode = Boolean(selectionActionBar);
  const [title, setTitle] = useState("");
  const [systemInfoOpen, setSystemInfoOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const tasksTriggerRef = useRef<HTMLButtonElement | null>(null);
  const taskNavigatingRef = useRef(false);
  const handledTaskNavigationRef = useRef(0);
  const [tagsText, setTagsText] = useState("");
  const {
    dirtyVersion,
    hasUnsavedChanges,
    hasUnsavedChangesRef,
    markDirtyStatus,
    saveConflictInfo,
    saveState,
    setHasUnsavedChanges,
    setSaveConflictInfo,
    setSaveState,
  } = useEditorSaveStatus();
  const [storageSaveError, setStorageSaveError] = useState(false);
  const [hydratedEditorMemoId, setHydratedEditorMemoId] = useState<string | null>(null);
  const [editorDocumentState, setEditorDocumentState] = useState<EditorDocumentState | null>(null);
  const publishEditorDocument = useCallback((currentEditor: Editor | null, documentKey: string) => {
    if (!isEditorReady(currentEditor)) return;
    setEditorDocumentState((current) => ({
      editor: currentEditor,
      documentKey,
      version: (current?.version ?? 0) + 1,
    }));
  }, []);

  useEffect(() => {
    setStorageSaveError(false);
  }, [memo?.id]);
  const [editorStateVersion, setEditorStateVersion] = useState(0);
  const [editorContentVersion, setEditorContentVersion] = useState(0);
  const [defaultLineHeight, setDefaultLineHeight] = useState(readEditorParagraphLineHeight);
  useEffect(() => {
    const update = () => setDefaultLineHeight(readEditorParagraphLineHeight());
    window.addEventListener(EDITOR_PARAGRAPH_LINE_HEIGHT_CHANGED, update);
    return () => window.removeEventListener(EDITOR_PARAGRAPH_LINE_HEIGHT_CHANGED, update);
  }, []);
  const [imageUploadState, setImageUploadState] = useState<"idle" | "compressing" | "uploading" | "error">("idle");
  const [imagePreview, setImagePreview] = useState<ImagePreviewRequestDetail | null>(null);
  const [imageContextMenu, setImageContextMenu] = useState<{
    target: ImageMenuTarget;
    point: { x: number; y: number };
  } | null>(null);
  const [attachmentContextMenu, setAttachmentContextMenu] = useState<{
    target: AttachmentMenuTarget;
    point: { x: number; y: number };
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [aiAssistantOpen, setAiAssistantOpen] = useState(false);
  const [aiAssistantAnchor, setAiAssistantAnchor] = useState<AiAssistantAnchor>({ left: 24, placement: "below", top: 96 });
  const aiBubbleMenu = useAiBubbleMenu(aiAssistantOpen);
  const [aiSelection, setAiSelection] = useState<AiSelectionContext | null>(null);
  const [aiInsertionTarget, setAiInsertionTarget] = useState<AiInsertionTarget | null>(null);
  const [mobileNotebookSheetOpen, setMobileNotebookSheetOpen] = useState(false);
  const [notebookUpdatePending, setNotebookUpdatePending] = useState(false);
  const handledPluginNavigationRequestRef = useRef(0);
  const openNoteSearchFromSelectionRef = useRef<(text: string, showReplace?: boolean) => void>(() => undefined);
  const closeNoteReplaceRef = useRef<() => void>(() => undefined);
  const [noteLinkPickerOpen, setNoteLinkPickerOpen] = useState(false);
  const [noteLinkQuery, setNoteLinkQuery] = useState("");
  const [noteLinkHintPosition, setNoteLinkHintPosition] = useState<NoteLinkHintPosition | null>(null);
  const [externalLinkDialogOpen, setExternalLinkDialogOpen] = useState(false);
  const [externalLinkDraft, setExternalLinkDraft] = useState<{ href: string; text: string; showTextField: boolean; canRemove: boolean }>({
    href: "",
    text: "",
    showTextField: true,
    canRemove: false,
  });
  const [mathFormulaOpen, setMathFormulaOpen] = useState(false);
  const [videoEmbedDialogOpen, setVideoEmbedDialogOpen] = useState(false);
  const [mathFormulaDraft, setMathFormulaDraft] = useState<MathFormulaDraft | null>(null);
  const {
    menuTarget: resourceMenuTarget,
    dialog: resourceDialog,
    filename: resourceFilename,
    pending: resourceActionPending,
    error: resourceActionError,
    clearError: clearResourceActionError,
    closeDialog: closeResourceDialog,
    completeAction: completeResourceAction,
    failAction: failResourceAction,
    hideMenu: hideResourceMenu,
    openDialog: openResourceActionDialog,
    reset: resetResourceActions,
    setFilename: setResourceFilename,
    showMenu: showResourceMenu,
    startAction: startResourceAction,
  } = useEditorResourceActions();
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(MOBILE_EDITOR_QUERY).matches
  );
  // Keep native selection handles/copy on phones, including desktop-site mode
  // and tablets whose touch viewport is wider than the mobile layout breakpoint.
  const [useNativeEditorContextMenu, setUseNativeEditorContextMenu] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(`${MOBILE_EDITOR_QUERY}, (pointer: coarse)`).matches
  );
  const [isMobileEditing, setIsMobileEditing] = useState(false);
  // Reading protection is not persisted across sessions/notes: notes always default to editing mode.
  const [desktopReadingProtection, setDesktopReadingProtection] = useState(false);
  const [mobilePlainText, setMobilePlainText] = useState("");
  const [mobileToolbarOpen, setMobileToolbarOpen] = useState(false);
  const [editorOutlineCollapsed, setEditorOutlineCollapsed] = useState(readEditorOutlineCollapsedPreference);
  const [phonePreviewOpen, setPhonePreviewOpen] = useState(readEditorPhonePreviewPreference);
  const [phonePreviewScroller, setPhonePreviewScroller] = useState<HTMLDivElement | null>(null);
  const [phonePreviewStageVisible, setPhonePreviewStageVisible] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(PHONE_PREVIEW_STAGE_QUERY).matches
  );
  const [memoIdCopyNotice, setMemoIdCopyNotice] = useState<{ status: "copied" | "error"; id: string } | null>(null);
  const [resourceCopyNotice, setResourceCopyNotice] = useState<"copied" | "error" | null>(null);
  const resourceCopyNoticeTimerRef = useRef<number | null>(null);
  const editorContextMenuPointRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onContextMenuPoint = (event: MouseEvent) => {
      editorContextMenuPointRef.current = { x: event.clientX, y: event.clientY };
    };
    document.addEventListener("contextmenu", onContextMenuPoint, true);
    return () => document.removeEventListener("contextmenu", onContextMenuPoint, true);
  }, []);
  const handledSaveAndSyncTokenRef = useRef(saveAndSyncToken);
  const handledReadingProtectionToggleTokenRef = useRef(readingProtectionToggleToken);
  const handledEditorModeToggleTokenRef = useRef(editorModeToggleToken);
  const handledOutlineToggleTokenRef = useRef(outlineToggleToken);
  const handledAiAssistantOpenTokenRef = useRef(aiAssistantOpenToken);
  const noteLinkModifier = useMemo(
    () => typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform) ? "⌘" : "Ctrl",
    []
  );
  const [editorLinkOpenMode, setEditorLinkOpenMode] = useState<EditorLinkOpenMode>(() =>
    getStoredEditorLinkOpenMode()
  );

  useEffect(() => {
    const syncMode = () => setEditorLinkOpenMode(getStoredEditorLinkOpenMode());
    const onPreferenceChanged = (event: Event) => {
      const detail = (event as CustomEvent<EditorLinkOpenMode>).detail;
      if (detail === "click" || detail === "modifier") {
        setEditorLinkOpenMode(detail);
        return;
      }
      syncMode();
    };
    window.addEventListener(EDITOR_LINK_OPEN_MODE_CHANGED_EVENT, onPreferenceChanged);
    window.addEventListener("storage", syncMode);
    return () => {
      window.removeEventListener(EDITOR_LINK_OPEN_MODE_CHANGED_EVENT, onPreferenceChanged);
      window.removeEventListener("storage", syncMode);
    };
  }, []);
  const noteLinkResultsQuery = useQuery({
    queryKey: ["memo-link-search", noteLinkQuery],
    queryFn: () => repository.listMemos({ q: noteLinkQuery, limit: 20 }),
    enabled: noteLinkPickerOpen,
  });
  const [editorScrollContainer, setEditorScrollContainer] = useState<HTMLDivElement | null>(null);
  const setEditorScrollContainerRef = useCallback((element: HTMLDivElement | null) => {
    editorScrollContainerRef.current = element;
    setEditorScrollContainer(element);
  }, []);
  const notebookOptions = useMemo(() => getNotebookMoveOptions(notebooks), [notebooks]);
  const readOnly = forceReadOnly || isTrashView || Boolean(memo?.isDeleted);
  const isGroupSharedNote = Boolean(sharedAccess);
  // Group members without write access must never enter edit mode: their
  // saves would be rejected by the server and surface as sync failures.
  const sharedReadOnly = isSharedAccessReadOnly(sharedAccess);
  const shareMemoId = memo && !readOnly && !sharedReadOnly && !isLocalMemoId(memo.id) ? memo.id : null;
  const shareStatusQuery = useQuery({
    queryKey: memoShareQueryKey(shareMemoId ?? ""),
    queryFn: () => {
      if (!shareMemoId) throw new Error("Memo share query requires a memo id");
      return api.getMemoShare(shareMemoId);
    },
    enabled: Boolean(shareMemoId),
    retry: false,
    staleTime: 30_000,
  });
  const isMemoShared = Boolean(shareStatusQuery.data?.share);
  const mobileDefaultEditRequested = Boolean(
    memo?.id && memo.id === mobileDefaultEditMemoId && !readOnly && !sharedReadOnly,
  );
  const mobileEditingActive = (isMobileEditing || mobileDefaultEditRequested) && !sharedReadOnly;

  const effectiveReadOnly = readOnly
    || sharedReadOnly
    || (isMobileViewport && !mobileEditingActive)
    || (!isMobileViewport && desktopReadingProtection)
    // Offline shared-note snapshots are readable but never writable: the live
    // note may have moved on, and there is no channel to merge into.
    || Boolean(memo?.snapshot);
  const editModeLocked = readOnly || sharedReadOnly || Boolean(memo?.snapshot);
  const previewModeActive = editModeLocked || desktopReadingProtection;
  const useMobilePlainTextEditor = isMobileViewport && mobileEditingActive && !readOnly && !memo?.snapshot;

  const setDesktopPreviewMode = useCallback((preview: boolean) => {
    if (!preview && editModeLocked) return;
    setDesktopReadingProtection(preview);
  }, [editModeLocked]);

  const toggleDesktopReadingProtection = useCallback(() => {
    if (editModeLocked) return;
    setDesktopReadingProtection((protectedMode) => !protectedMode);
  }, [editModeLocked]);

  // Notes always default to edit mode when opened or switched.
  useEffect(() => {
    setDesktopReadingProtection(false);
  }, [memo?.id]);

  // Follow the per-note outline state when switching notes.
  useEffect(() => {
    setEditorOutlineCollapsed(readNoteEditorOutlineCollapsed(memo?.id ?? null, readEditorOutlineCollapsedPreference()));
  }, [memo?.id]);

  const handleEditorOutlineCollapsedChange = useCallback((collapsed: boolean) => {
    setEditorOutlineCollapsed(collapsed);
    writeNoteEditorOutlineCollapsed(memo?.id ?? null, collapsed, readEditorOutlineCollapsedPreference());
  }, [memo?.id]);

  const handlePhonePreviewChange = useCallback((open: boolean) => {
    setPhonePreviewOpen(open);
    writeEditorPhonePreviewPreference(open);
  }, []);

  const toggleEditorOutline = useCallback(() => {
    setEditorOutlineCollapsed((collapsed) => {
      const nextCollapsed = !collapsed;
      writeNoteEditorOutlineCollapsed(memo?.id ?? null, nextCollapsed, readEditorOutlineCollapsedPreference());
      return nextCollapsed;
    });
  }, [memo?.id]);

  useEffect(() => {
    if (!isMobileViewport && mobileDefaultEditRequested && desktopReadingProtection) {
      setDesktopReadingProtection(false);
    }
  }, [desktopReadingProtection, isMobileViewport, mobileDefaultEditRequested]);

  useEffect(() => {
    if (!desktopReadingProtection) return;
    setAiAssistantOpen(false);
    setAiSelection(null);
    setAiInsertionTarget(null);
    closeNoteReplaceRef.current();
    setExternalLinkDialogOpen(false);
    setMathFormulaOpen(false);
    setNoteLinkPickerOpen(false);
  }, [desktopReadingProtection]);

  const memoRef = useRef<MemoDetail | null>(memo);
  const editSessionRef = useRef<MemoEditSession | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const editorCanvasInteractionVersionRef = useRef(0);
  const openAiAssistantRef = useRef<() => void>(() => undefined);
  const aiSpaceShortcutEnabledRef = useRef(readAiSpaceShortcutPreference());
  const editorScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const persistEditorScrollRef = useRef<() => void>(() => undefined);
  const initialScrollRestoreDoneRef = useRef(false);
  const mobileTextAreaRef = useRef<MobilePlainTextElement | null>(null);
  const mobileDraftTimerRef = useRef<number | null>(null);
  const mobileSaveTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const openExternalLinkDialogRef = useRef<() => void>(() => undefined);
  const openMathFormulaRef = useRef<(kind?: "inline" | "block", range?: { from: number; to: number }) => void>(() => undefined);
  const insertImageGalleryAtSelectionRef = useRef<() => void>(() => undefined);
  const mathFormulaDraftRef = useRef<MathFormulaDraft | null>(null);
  const mathClickRef = useRef<(node: { attrs: Record<string, unknown> }, pos: number, kind: "inline" | "block") => void>(() => undefined);
  const mathematicsExtensionsRef = useRef(createEdgeEverMathematics({
    onInlineClick: (node, pos) => mathClickRef.current(node, pos, "inline"),
    onBlockClick: (node, pos) => mathClickRef.current(node, pos, "block"),
  }));
  const slashCommandLabelsRef = useRef<SlashCommandLabels>({
    menu: "",
    empty: "",
    close: "",
    groups: { suggested: "", basic: "", insert: "" },
    items: {
      ai: "",
      paragraph: "",
      "heading-1": "",
      "heading-2": "",
      "heading-3": "",
      "heading-4": "",
      "heading-5": "",
      "heading-6": "",
      "bullet-list": "",
      "ordered-list": "",
      "task-list": "",
      "numbered-task-list": "",
      blockquote: "",
      "code-block": "",
      divider: "",
      fold: "",
      table: "",
      "inline-math": "",
      "block-math": "",
      "current-date": "",
      "current-time": "",
      "current-date-time": "",
      attachment: "",
      "note-link": "",
      "external-link": "",
      "video-embed": "",
      "image-gallery": "",
      "theme-block-intro": "",
      "theme-block-key-point": "",
      "theme-block-callout": "",
      "theme-block-chapter": "",
    },
  });
  slashCommandLabelsRef.current = {
    menu: t("slashMenu.menu"),
    empty: t("slashMenu.empty"),
    close: t("slashMenu.close"),
    groups: {
      suggested: t("slashMenu.groups.suggested"),
      basic: t("slashMenu.groups.basic"),
      insert: t("slashMenu.groups.insert"),
    },
    items: {
      ai: t("slashMenu.items.ai"),
      paragraph: t("editorToolbar.paragraph"),
      "heading-1": t("editorToolbar.heading1"),
      "heading-2": t("editorToolbar.heading2"),
      "heading-3": t("editorToolbar.heading3"),
      "heading-4": t("editorToolbar.heading4"),
      "heading-5": t("editorToolbar.heading5"),
      "heading-6": t("editorToolbar.heading6"),
      "bullet-list": t("editorToolbar.bulletList"),
      "ordered-list": t("editorToolbar.orderedList"),
      "task-list": t("editorToolbar.taskList"),
      "numbered-task-list": t("editorToolbar.numberedTaskList"),
      blockquote: t("editorToolbar.quote"),
      "code-block": t("editorToolbar.codeBlock"),
      divider: t("editorToolbar.horizontalRule"),
      fold: t("editorToolbar.fold"),
      table: t("editorToolbar.table"),
      "inline-math": t("editorToolbar.math"),
      "block-math": t("editorToolbar.blockMath"),
      "current-date": t("slashMenu.items.currentDate"),
      "current-time": t("slashMenu.items.currentTime"),
      "current-date-time": t("slashMenu.items.currentDateTime"),
      attachment: t("editorToolbar.attachment"),
      "note-link": t("editorToolbar.noteLink"),
      "external-link": t("editorToolbar.externalLink"),
      "video-embed": t("slashMenu.items.video-embed"),
      "image-gallery": t("slashMenu.items.image-gallery"),
      "theme-block-intro": t("slashMenu.items.theme-block-intro"),
      "theme-block-key-point": t("slashMenu.items.theme-block-key-point"),
      "theme-block-callout": t("slashMenu.items.theme-block-callout"),
      "theme-block-chapter": t("slashMenu.items.theme-block-chapter"),
    },
  };
  const slashCommandActionsRef = useRef<SlashCommandActions | null>(null);
  if (!slashCommandActionsRef.current) {
    slashCommandActionsRef.current = {
      openAi: () => openAiAssistantRef.current(),
      openAttachmentPicker: () => fileInputRef.current?.click(),
      openExternalLinkPicker: () => openExternalLinkDialogRef.current(),
      openNoteLinkPicker: () => setNoteLinkPickerOpen(true),
      openMathFormula: (kind, range) => openMathFormulaRef.current(kind, range),
      openVideoEmbedPicker: () => setVideoEmbedDialogOpen(true),
      insertImageGallery: () => insertImageGalleryAtSelectionRef.current(),
    };
  }
  const slashCommandExtensionRef = useRef<ReturnType<typeof createSlashCommandExtension> | null>(null);
  if (!slashCommandExtensionRef.current) {
    slashCommandExtensionRef.current = createSlashCommandExtension({
      actions: slashCommandActionsRef.current,
      getLabels: () => slashCommandLabelsRef.current,
    });
  }
  const noteLinkSuggestionLabelsRef = useRef<NoteLinkSuggestionLabels>({
    menu: "",
    empty: "",
    close: "",
    untitled: "",
  });
  noteLinkSuggestionLabelsRef.current = {
    menu: t("noteLinkPicker.title"),
    empty: t("noteLinkPicker.empty"),
    close: t("noteLinkPicker.close"),
    untitled: t("common.untitledMemo"),
  };
  const noteLinkSuggestionExtensionRef = useRef<ReturnType<typeof createNoteLinkSuggestionExtension> | null>(null);
  if (!noteLinkSuggestionExtensionRef.current) {
    noteLinkSuggestionExtensionRef.current = createNoteLinkSuggestionExtension({
      getCurrentMemoId: () => memoRef.current?.id ?? null,
      getLabels: () => noteLinkSuggestionLabelsRef.current,
      searchMemos: async (query) => {
        const result = await repository.listMemos({ q: query, limit: 20 });
        return result.memos;
      },
    });
  }
  const hydratingRef = useRef(false);
  const hydratedMemoIdRef = useRef<string | null>(null);
  const editorInstanceMemoIdentityRef = useRef(
    createEditorInstanceMemoIdentity(memo?.id ?? null),
  );
  editorInstanceMemoIdentityRef.current = reconcileEditorInstanceMemoIdentity(
    editorInstanceMemoIdentityRef.current,
    memo?.id ?? null,
  );
  const editorInstanceMemoKey = editorInstanceMemoIdentityRef.current.instanceKey;
  const editorIsHydratedForCurrentMemo = isEditorInstanceHydratedForMemo(
    editorInstanceMemoIdentityRef.current,
    hydratedEditorMemoId,
    memo?.id ?? null,
  );
  /** Last content source applied to the editor — used to skip redundant setContent. */
  const appliedEditorSourceKeyRef = useRef<string | null>(null);
  const editingMemoIdRef = useRef<string | null>(memo?.id ?? null);
  const imageCompressionEnabledRef = useRef(imageCompressionEnabled);
  const resourceMenuHideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const handleMemoIdRemapped = (event: Event) => {
      const mappings = (event as CustomEvent<ReadonlyMap<string, string>>).detail;
      const currentMemo = memoRef.current;
      if (!currentMemo || !mappings) return;

      const nextMemoId = mappings.get(currentMemo.id);
      if (!nextMemoId || nextMemoId === currentMemo.id) return;

      const previousMemoId = currentMemo.id;
      editorInstanceMemoIdentityRef.current = remapEditorInstanceMemoIdentity(
        editorInstanceMemoIdentityRef.current,
        mappings,
      );
      memoRef.current = { ...currentMemo, id: nextMemoId };
      if (editingMemoIdRef.current === previousMemoId) editingMemoIdRef.current = nextMemoId;
      if (hydratedMemoIdRef.current === previousMemoId) {
        hydratedMemoIdRef.current = nextMemoId;
        setHydratedEditorMemoId(nextMemoId);
        setEditorDocumentState((current) => current?.documentKey === previousMemoId
          ? { ...current, documentKey: nextMemoId }
          : current);
      }
      if (editSessionRef.current?.memoId === previousMemoId) {
        editSessionRef.current = {
          ...editSessionRef.current,
          id: `local-edit:${nextMemoId}`,
          memoId: nextMemoId,
        };
      }

      // A draft may already have been persisted during image processing.
      // Move it to the durable server id so a reload cannot orphan it under
      // the temporary id.
      void remapLocalDraftMemoId(previousMemoId, nextMemoId).catch(() => {
        // The live editor content remains authoritative; draft persistence can
        // retry on the next editor update.
      });
    };

    window.addEventListener(MEMO_ID_REMAPPED_EVENT, handleMemoIdRemapped);
    return () => window.removeEventListener(MEMO_ID_REMAPPED_EVENT, handleMemoIdRemapped);
  }, []);

  const focusMobileInputTarget = useCallback(() => {
    if (mobileTextAreaRef.current) {
      focusMobilePlainTextElement(mobileTextAreaRef.current);
    }
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia(MOBILE_EDITOR_QUERY);
    const nativeContextMenuQuery = window.matchMedia(`${MOBILE_EDITOR_QUERY}, (pointer: coarse)`);
    const updateMobileViewport = () => {
      setIsMobileViewport(mediaQuery.matches);
      setUseNativeEditorContextMenu(nativeContextMenuQuery.matches);
    };

    updateMobileViewport();
    mediaQuery.addEventListener("change", updateMobileViewport);
    nativeContextMenuQuery.addEventListener("change", updateMobileViewport);

    return () => {
      mediaQuery.removeEventListener("change", updateMobileViewport);
      nativeContextMenuQuery.removeEventListener("change", updateMobileViewport);
    };
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia(PHONE_PREVIEW_STAGE_QUERY);
    const updatePhonePreviewStage = () => setPhonePreviewStageVisible(mediaQuery.matches);

    updatePhonePreviewStage();
    mediaQuery.addEventListener("change", updatePhonePreviewStage);

    return () => mediaQuery.removeEventListener("change", updatePhonePreviewStage);
  }, []);

  useEffect(() => {
    setIsMobileEditing(false);
    setMobileToolbarOpen(false);
  }, [memo?.id]);

  useEffect(() => {
    if (memo?.id && memo.id === mobileDefaultEditMemoId) {
      setIsMobileEditing(true);
      let frame = 0;
      let cancelled = false;

      const focusWhenReady = (attempt = 0) => {
        frame = window.requestAnimationFrame(() => {
          if (cancelled) {
            return;
          }

          if (isMobileViewport && !readOnly) {
            if (mobileTextAreaRef.current) {
              focusMobileInputTarget();
              return;
            }
          }

          const currentEditor = editorRef.current;
          if (!isMobileViewport) {
            const hydratedForMemo = isEditorInstanceHydratedForMemo(
              editorInstanceMemoIdentityRef.current,
              hydratedMemoIdRef.current,
              memo.id,
            );
            if (isEditorReady(currentEditor) && hydratedForMemo && currentEditor.isEditable) {
              currentEditor.commands.focus("end");
            }

            if (shouldRetryCreatedMemoFocus({
              attempt,
              editorEditable: Boolean(currentEditor?.isEditable),
              editorFocused: isCreatedMemoEditorFocused(currentEditor),
              editorReady: isEditorReady(currentEditor),
              hydratedForMemo,
            })) {
              focusWhenReady(attempt + 1);
              return;
            }

            // Consuming the create request updates the parent and can
            // briefly blur the editor during that rerender. Desktop sync
            // remapping can also change the memo id before this timeout.
            window.setTimeout(() => {
              if (cancelled) {
                return;
              }

              const activeMemoId = memoRef.current?.id;
              if (
                !activeMemoId
                || !editorInstanceMemoIdentityRef.current.aliases.has(activeMemoId)
                || !editorInstanceMemoIdentityRef.current.aliases.has(memo.id)
              ) {
                return;
              }

              const activeEditor = editorRef.current;
              if (isEditorReady(activeEditor) && activeEditor.isEditable) {
                activeEditor.commands.focus("end");
              }
              onMobileDefaultEditConsumed?.();
            }, 0);
            return;
          }

          // The editor is mounted before its memo hydration/edit session
          // finishes. Keep retrying across that async boundary so a newly
          // created note reliably receives the caret on desktop as well.
          if (attempt < 120) {
            focusWhenReady(attempt + 1);
            return;
          }
        });
      };

      focusWhenReady();

      return () => {
        cancelled = true;
        window.cancelAnimationFrame(frame);
      };
    }
  }, [focusMobileInputTarget, isMobileViewport, memo?.id, mobileDefaultEditMemoId, onMobileDefaultEditConsumed, readOnly]);

  const insertResourceFiles = useCallback((files: File[]) => {
    const currentMemo = memoRef.current;
    const currentEditor = editorRef.current;

    if (!currentMemo || currentMemo.isDeleted || !currentEditor || !currentEditor.isEditable || files.length === 0) {
      return false;
    }

    const targetMemoId = currentMemo.id;
    const interactionVersionAtRequest = editorCanvasInteractionVersionRef.current;
    const initialInTaskItem = isSelectionInTaskItem(currentEditor.state.selection);
    const placeholderPosition = currentEditor.state.selection.from;
    const imagePlaceholderByFile = new Map(files
      .filter((file) => SUPPORTED_PASTE_IMAGE_TYPES.has(file.type))
      .map((file) => [file, createImageUploadPlaceholder(
        file,
        t("editor.uploadState.imagePreparing"),
      )] as const));
    const imagePlaceholders = [...imagePlaceholderByFile.values()];
    imagePlaceholders.forEach((placeholder) => {
      addImageUploadPlaceholder(currentEditor, placeholder, placeholderPosition);
    });

    void resourceInsertionLimit(async () => {
      const insertionEditor = editorRef.current;
      if (
        memoRef.current?.id !== targetMemoId ||
        !isEditorReady(insertionEditor) ||
        !insertionEditor.isEditable
      ) {
        return;
      }

      // Read the selection only after earlier resource insertions complete.
      // Rapid consecutive pastes otherwise race with the same stale cursor.
      const insertionTarget = getResourceInsertionTarget(insertionEditor.state.selection);
      const isTaskItem =
        initialInTaskItem ||
        isSelectionInTaskItem(insertionEditor.state.selection) ||
        isTaskItemTarget(insertionEditor.state.doc, insertionTarget);
      setImageUploadState("uploading");
      const imageReadiness: Promise<void>[] = [];

      const results = await processFileUploadBatch(files, async (file) => {
        const isImage = SUPPORTED_PASTE_IMAGE_TYPES.has(file.type);
        const shouldCompress = isImage && imageCompressionEnabledRef.current;
        const placeholder = imagePlaceholderByFile.get(file);
        if (placeholder) updateImageUploadPlaceholder(editorRef.current, placeholder,
          t(shouldCompress ? "editor.uploadState.imageCompressing" : "editor.uploadState.uploading"));
        setImageUploadState(shouldCompress ? "compressing" : "uploading");
        const preparedFile = shouldCompress ? (await compressImageForUpload(file)).file : file;
        if (placeholder) updateImageUploadPlaceholder(editorRef.current, placeholder,
          t("editor.uploadState.waitingToUpload"));
        return preparedFile;
      }, async (uploadFile, file) => {
        const isImage = SUPPORTED_PASTE_IMAGE_TYPES.has(file.type);
        const placeholder = imagePlaceholderByFile.get(file);
        setImageUploadState("uploading");
        if (placeholder) updateImageUploadPlaceholder(editorRef.current, placeholder,
          t("editor.uploadState.uploading"));
        let resource: {
          kind: "image" | "attachment";
          filename: string | null;
          mimeType: string | null;
          byteSize: number;
          url: string;
        };
        try {
          const uploadedResource = (await repository.uploadMemoResource(targetMemoId, uploadFile)).resource;
          resource = { ...uploadedResource, url: toDesktopResourceUrl(uploadedResource.url) };
        } catch (error) {
          if (!isDesktopResourceRuntime()) throw error;
          const listed = await repository.listResources().catch(() => ({ resources: [] as Array<{ memoId?: string; url: string; filename?: string | null; kind?: string | null; mimeType?: string | null; byteSize?: number }> }));
          const existing = findMatchingMemoResource(
            listed.resources.filter((item) => item.memoId === targetMemoId),
            uploadFile.name,
            isImage ? "image" : "attachment",
          );
          if (existing) {
            resource = {
              kind: isImage ? "image" : "attachment",
              filename: existing.filename || uploadFile.name,
              mimeType: existing.mimeType || uploadFile.type || null,
              byteSize: existing.byteSize ?? uploadFile.size,
              url: toDesktopResourceUrl(existing.url),
            };
          } else {
            const staged = await stageDesktopResource(targetMemoId, uploadFile);
            if (!staged) throw error;
            resource = {
              kind: isImage ? "image" : "attachment",
              filename: uploadFile.name,
              mimeType: uploadFile.type || null,
              byteSize: uploadFile.size,
              url: `edgeever-staged://${staged.id}`,
            };
          }
        }
        if (resource.kind === "image") {
          imageReadiness.push(waitForImageSourceReady(resource.url));
        }
        return resource;
      });

      const successfulResults = results.filter((result) => result.status === "fulfilled");
      if (successfulResults.length > 0) {
        void queryClient.invalidateQueries({ queryKey: ["resources"] });
      }
      await Promise.all(imageReadiness);

      const activeEditor = editorRef.current;
      if (memoRef.current?.id !== targetMemoId || !isEditorReady(activeEditor)) {
        setImageUploadState("idle");
        return;
      }

      const content = successfulResults.map(({ file, value: resource }) => {
        const filename = resource.filename || file.name;
        if (resource.kind === "image") {
          return {
            type: "image",
            attrs: {
              src: resource.url,
              alt: file.name,
              title: file.name,
              width: isTaskItem ? TASK_ITEM_DEFAULT_IMAGE_WIDTH_PERCENT : DEFAULT_IMAGE_WIDTH_PERCENT,
            },
          };
        }
        if (isPdfAttachment(file.type, filename)) {
          return {
            type: "paragraph",
            content: [{
              type: "edgeeverPdfAttachment",
              attrs: {
                url: resource.url,
                label: t("editor.attachmentLabel", { filename }),
                filename,
                mimeType: resource.mimeType || file.type || "application/pdf",
                byteSize: resource.byteSize,
                displayMode: "compact",
              },
            }],
          };
        }
        return {
          type: "paragraph",
          content: [{
            type: "edgeeverFileAttachment",
            attrs: {
              url: resource.url,
              label: t("editor.attachmentLabel", { filename }),
              filename,
              mimeType: file.type,
              byteSize: resource.byteSize,
            },
          }],
        };
      });

      if (content.length > 0) {
        const safeInsertionTarget = clampResourceInsertionTarget(
          insertionTarget,
          activeEditor.state.doc.content.size,
        );
        const updateSelection = shouldSelectInsertedResources(
          interactionVersionAtRequest,
          editorCanvasInteractionVersionRef.current,
        );
        const insertion = activeEditor.chain();
        if (updateSelection) {
          insertion.focus();
        }
        insertion
          .command(insertUploadedResources(
            safeInsertionTarget,
            content,
            updateSelection,
          ))
          .run();
        if (!updateSelection) {
          // ProseMirror can still map a cursor at the document boundary to a
          // NodeSelection for the newly inserted block image. Honor the newer
          // canvas click deterministically instead of trusting that mapping.
          clearNodeSelectionAtDocumentEnd(activeEditor);
        }
      }

      if (results.some((result) => result.status === "rejected")) {
        setImageUploadState("error");
        window.setTimeout(() => setImageUploadState("idle"), 2200);
      } else {
        setImageUploadState("idle");
      }
    }).finally(() => {
      const placeholderEditor = editorRef.current;
      imagePlaceholders.forEach((placeholder) => {
        removeImageUploadPlaceholder(placeholderEditor, placeholder);
      });
    });
    return true;
  }, [queryClient, repository, resourceInsertionLimit, t]);

  const pluginEmbedExtension = useMemo(() => createPluginEmbedExtension(pluginHost), [pluginHost]);
  const inlineFieldExtension = useMemo(() => createInlineFieldExtension(i18n.language), [i18n.language]);
  // --- Yuque-style realtime collaboration binding (must precede useEditor) ---
  // Eligibility only needs props and viewport state, so the Yjs document
  // exists on the very first render and the Collaboration extension can bind
  // to it when the editor instance is created below.
  const syncPreferences = useSyncPreferences();
  const syncPaused = syncPreferences.pausePull || syncPreferences.pausePush;
  const collabRealtimeEligible = shouldEnableCollabRealtime({
    isGroupShared: isGroupSharedNote,
    canEdit: Boolean(sharedAccess?.canEdit),
    isDeleted: Boolean(memo?.isDeleted),
    displayPolicy: sharedDisplayPolicy,
    runtimeSupportsRealtime: Boolean(realtimeCapable) && !isMobileViewport && !syncPaused,
  });
  const collabColorSeed = useMemo(
    () => `${getOrCreateClientDeviceId()}:${collabDisplayName}`,
    [collabDisplayName],
  );
  const {
    binding: collabBinding,
    status: collabSessionStatus,
    peers: collabRealtimePeers,
  } = useCollabRealtimeSession({
    memoId: collabRealtimeEligible ? memo?.id ?? null : null,
    enabled: collabRealtimeEligible,
    displayName: collabDisplayName || t("collab.someone"),
    colorSeed: collabColorSeed,
  });
  // Before the initial sync lands the bound editor must stay non-editable and
  // skip hydration. When the socket proves unreachable the session reports
  // unavailable and every gate below falls back to the presence-only mode.
  const collabRealtimeBound = Boolean(collabBinding) && collabSessionStatus !== "unavailable";
  const collabRealtimeLive = collabRealtimeBound && collabSessionStatus === "live";
  const collabRealtimeBoundRef = useRef(collabRealtimeBound);
  collabRealtimeBoundRef.current = collabRealtimeBound;
  const collabRealtimeLiveRef = useRef(collabRealtimeLive);
  collabRealtimeLiveRef.current = collabRealtimeLive;
  // Editor formatting shortcuts read the latest settings through a ref (custom → instance default → builtin).
  const resolveEditorShortcutSettingsRef = useRef<() => ReturnType<typeof resolveEditorShortcutSettings>>(resolveEditorShortcutSettings);
  resolveEditorShortcutSettingsRef.current = resolveEditorShortcutSettings;
  const editorShortcutExtension = useMemo(
    () => createEditorShortcutExtension(() => resolveEditorShortcutSettingsRef.current()),
    [],
  );
  const editor = useEditor({
    extensions: [
      ...createEdgeEverDocumentExtensions({
        mathematics: mathematicsExtensionsRef.current,
        starterKit: {
          codeBlock: false,
          link: false,
          dropcursor: { color: "#16A06E", width: 2 },
          // The Yjs undo manager owns history while realtime is bound; the
          // stock history extension would fight it over Mod-z.
          ...(collabBinding ? { history: false } : {}),
        },
        image: false,
        taskItem: CollapsibleTaskItem.configure({ nested: true }),
        gallery: EditableImageGallery,
        pdf: PdfAttachment,
        file: FileAttachment,
        pluginEmbed: pluginEmbedExtension,
        table: { table: { renderWrapper: true } },
      }),
      EdgeEverLink.configure({ openOnClick: false }),
      HeadingTaskToggle,
      inlineFieldExtension,
      ArithmeticHints,
      EdgeEverTextBackgroundColor,
      EdgeEverTextColor,
      EdgeEverTextFontSize,
      EdgeEverCodeBlock.configure({ lowlight: codeBlockLowlight, defaultLanguage: "plaintext" }),
      ThemeBlock,
      ResizableImage.configure({
        allowBase64: false,
        inline: false,
      }),
      ImageUploadPlaceholderExtension,
      Placeholder.configure({
        placeholder: () => aiSpaceShortcutEnabledRef.current
          ? t("editor.placeholder")
          : t("editor.placeholderCommands"),
      }),
      slashCommandExtensionRef.current,
      noteLinkSuggestionExtensionRef.current,
      editorShortcutExtension,
      // Realtime binding: the Yjs document owns the body while these two are
      // attached, so remote keystrokes and carets render through them.
      ...(collabBinding
        ? [
            Collaboration.configure({ document: collabBinding.doc, field: COLLAB_DOCUMENT_FIELD }),
            createCollabCursorExtension(collabBinding.awareness),
          ]
        : []),
    ],
    // A bound editor must start from the canonical empty document. The
    // sync plugin pushes initial content into Yjs whenever it differs from
    // an empty doc, so any other initial content here would seed a duplicate
    // of the document the server already seeded.
    content: collabBinding
      ? { type: "doc", content: [{ type: "paragraph" }] }
      : memo
        ? resolveMemoContentDoc(memo.contentJson, memo.contentMarkdown)
        : { type: "doc", content: [{ type: "paragraph" }] },
    editable: Boolean(memo && !effectiveReadOnly && editorIsHydratedForCurrentMemo),
    editorProps: {
      attributes: {
        class: "edgeever-note-rich-editor prose prose-slate max-w-none focus:outline-none min-h-[240px] lg:min-h-[180px]",
      },
      handleDOMEvents: {
        // Leave IME confirmation to the browser without running any editor keymaps.
        keydown: (view, event) => view.composing || event.isComposing || event.keyCode === 229,
      },
      handleKeyDown: (view, event) => {
        if (!view.editable || view.composing || event.isComposing || event.keyCode === 229) {
          return false;
        }
        const { selection } = view.state;
        const currentNode = selection.$from.parent;
        if (event.key === "Backspace" && preserveEmptyListIndentOnBackspace(view.state, view.dispatch)) {
          event.preventDefault();
          return true;
        }

        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (handleConsecutiveListEnter(view.state, view.dispatch)) {
            event.preventDefault();
            return true;
          }
          if (splitTaskItemWithoutInheritedMarks(view.state, view.dispatch)) {
            event.preventDefault();
            return true;
          }
        }

        if (event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          if (insertListItemChildParagraph(view.state, view.dispatch)) {
            event.preventDefault();
            return true;
          }
        }

        if (event.key === "Tab") {
          if (selection.$from.parent.type.spec.code) return false;
          if (!event.shiftKey) {
            if (wrapIndentedParagraphInList(view.state, view.dispatch)) {
              event.preventDefault();
              return true;
            }
            if (sinkListItemPreservingAttrs(view.state, view.dispatch)) {
              event.preventDefault();
              return true;
            }
          }
          if (applyPlainTextTab(view.state, view.dispatch, event.shiftKey)) {
            event.preventDefault();
            return true;
          }
          // Keep unhandled list contexts focused; direct child paragraphs are
          // already converted at the caret by wrapIndentedParagraphInList.
          if (isSelectionInsideListItem(view.state)) {
            event.preventDefault();
            return true;
          }
        }

        if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.key.toLowerCase() === "t") {
          if (toggleTaskItemCollapseAtSelection(view.state, view.dispatch)) {
            event.preventDefault();
            return true;
          }
        }

        // Heading numbering shortcuts: Mod-Alt-1/2/3 select Arabic, Chinese,
        // or circled numbering; Mod-Alt-0 removes numbering from the heading.
        if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && ["0", "1", "2", "3"].includes(event.key)) {
          if (currentNode.type.name !== "heading") return false;
          event.preventDefault();
          const numbering = event.key === "1"
            ? "decimal"
            : event.key === "2"
              ? "chinese"
              : event.key === "3"
                ? "circled"
                : null;
          editor.commands.updateAttributes("heading", { headingNumbering: numbering });
          return true;
        }

        if (aiSpaceShortcutEnabledRef.current && shouldOpenAiFromSpace({
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          isComposing: event.isComposing,
          isEmptyParagraph: currentNode.type.name === "paragraph" && currentNode.content.size === 0,
          key: event.key,
          keyCode: event.keyCode,
          metaKey: event.metaKey,
          repeat: event.repeat,
          selectionEmpty: selection.empty,
          shiftKey: event.shiftKey,
        })) {
          event.preventDefault();
          window.requestAnimationFrame(() => openAiAssistantRef.current());
          return true;
        }

        const shortcutKey = event.key.toLowerCase();
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && shortcutKey === "k") {
          event.preventDefault();
          openExternalLinkDialogRef.current();
          return true;
        }

        if (
          (shortcutKey !== "f" && shortcutKey !== "h") ||
          (!event.ctrlKey && !event.metaKey) ||
          event.altKey ||
          (shortcutKey === "f" && event.shiftKey)
        ) {
          return false;
        }

        const { from, to } = selection;
        if (from === to) {
          return false;
        }

        const selectedText = view.state.doc.textBetween(from, to, "\n").trim();
        if (!selectedText) {
          return false;
        }

        event.preventDefault();
        openNoteSearchFromSelectionRef.current(selectedText, shortcutKey === "h");
        return true;
      },
      handleTextInput: (view, from, to, text) => {
        if (from !== to) return false;
        const resolved = view.state.doc.resolve(from);
        if (resolved.parent.type.name !== "paragraph") return false;
        const textBefore = view.state.doc.textBetween(resolved.start(), from, "\n", "\n");
        const commandStart = getAiSlashCommandStart({
          caretPosition: from,
          insertedText: text,
          textBefore,
        });
        if (commandStart === null) return false;

        view.dispatch(view.state.tr.delete(commandStart, from));
        window.requestAnimationFrame(() => openAiAssistantRef.current());
        return true;
      },
      handleClick: (_view, _pos, event) => {
        const target = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
        if (!target) {
          return false;
        }

        // Attachment chips use the resource action menu — never treat as a plain hyperlink open.
        if (getAttachmentLinkFromEventTarget(target)) {
          return false;
        }

        // Read preference/viewport at click time so settings changes apply without remounting the editor.
        const isMobile =
          typeof window !== "undefined" && window.matchMedia(MOBILE_EDITOR_QUERY).matches;
        const requireModifier = resolveEditorLinkRequireModifier(isMobile);
        if (!shouldOpenEditorLink(event, _view.editable, { requireModifier })) {
          return false;
        }

        const href = target.getAttribute("href");
        const memoId = parseMemoLinkHref(href);
        event.preventDefault();
        if (memoId) {
          onOpenMemo?.(memoId);
        } else if (href) {
          window.open(target.href, "_blank", "noopener,noreferrer");
        }
        return true;
      },
      transformPastedHTML: (html) => wrapDetailsContentHtml(html),
      handlePaste: (_view, event) => {
        const files = getResourceFilesFromDataTransfer(event.clipboardData);

        if (files.length === 0) {
          return false;
        }

        event.preventDefault();
        insertResourceFiles(files);
        return true;
      },
      handleDrop: (view, event) => {
        if (!shouldInsertDroppedResourceFiles({
          dataTransfer: event.dataTransfer,
          isInternalNodeDrag: Boolean(view.dragging),
        })) {
          return false;
        }

        event.preventDefault();
        insertResourceFiles(getResourceFilesFromDataTransfer(event.dataTransfer));
        return true;
      },
    },
  }, [
    // The TipTap view is reused across memo switches (content is replaced in
    // place and undo history resets via resetEditorDocument). Entering or
    // leaving realtime mode is the only remount, because the Collaboration
    // binding is fixed at creation time and cannot be swapped afterwards.
    collabBinding,
  ]);

  const {
    applyMarkdownSourceToRichText,
    clearMarkdownSnapshot,
    handleMarkdownModeChange,
    hydrateMarkdownSource,
    isMarkdownMode,
    markdownModeSnapshotRef,
    markdownSource,
    markdownSourceEditorRef,
    resetMarkdownMode,
    setMarkdownSource,
  } = useEditorMarkdownMode({
    editor,
    editorScrollContainerRef,
    effectiveReadOnly,
    getMemoId: () => memoRef.current?.id,
    hydratingRef,
  });
  const useMarkdownSourceEditor = !useMobilePlainTextEditor && isMarkdownMode && !collabRealtimeBound && !memo?.snapshot;
  useEffect(() => {
    if (!isMobileViewport || !effectiveReadOnly || !memo || hydratedEditorMemoId !== memo.id || !isEditorReady(editor)) return;
    editor.registerPlugin(createMobileListPreview());
    return () => {
      if (isEditorReady(editor)) editor.unregisterPlugin(mobileListPreviewKey);
    };
  }, [editor, effectiveReadOnly, hydratedEditorMemoId, isMobileViewport, memo?.id]);

  const [arithmeticHintsEnabled, setArithmeticHintsEnabled] = useEditorArithmeticHints({
    editor,
    memoId: memo?.id ?? null,
    hydratedMemoId: hydratedEditorMemoId,
    documentVersion: editorDocumentState?.version ?? 0,
    richTextVisible: !useMobilePlainTextEditor && !useMarkdownSourceEditor,
    resultLabel: t("arithmeticHints.resultLabel"),
  });

  useEffect(() => {
    const container = editorScrollContainer;
    if (!container) return;

    let timer: number | null = null;
    let pendingMemoId: string | null = null;

    const save = () => {
      timer = null;
      const memoId = pendingMemoId ?? memoRef.current?.id ?? null;
      pendingMemoId = null;
      if (!memoId || hydratedMemoIdRef.current !== memoId || memoRef.current?.id !== memoId) return;
      const entry = captureEditorScrollMemory(container);
      if (entry) writeEditorScrollMemory(memoId, entry);
    };

    const handleScroll = () => {
      pendingMemoId = memoRef.current?.id ?? null;
      if (timer !== null) return;
      timer = window.setTimeout(save, 200);
    };

    persistEditorScrollRef.current = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      pendingMemoId = memoRef.current?.id ?? null;
      save();
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScroll);
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      save();
      persistEditorScrollRef.current = () => undefined;
    };
  }, [editorScrollContainer]);

  useEffect(() => {
    const currentMemoId = memo?.id ?? null;
    const container = editorScrollContainer;
    if (
      initialScrollRestoreDoneRef.current
      || !currentMemoId
      || !container
      || hydratedEditorMemoId !== currentMemoId
    ) {
      return;
    }

    if (useMarkdownSourceEditor || useMobilePlainTextEditor) return;

    if (contentSearchQuery.trim()) {
      // A list/content search owns the reading position: keep the active match
      // in view instead of jumping back to the note's old scroll offset.
      initialScrollRestoreDoneRef.current = true;
      return;
    }

    const entry = readEditorScrollMemory(currentMemoId);
    if (!entry) return;

    let secondFrame: number | null = null;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (!container.isConnected || memoRef.current?.id !== currentMemoId) return;
        restoreEditorScrollMemory(container, entry, isEditorReady(editor) ? editor.view : undefined);
        initialScrollRestoreDoneRef.current = true;
      });
    });

    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame !== null) window.cancelAnimationFrame(secondFrame);
    };
  }, [contentSearchQuery, editor, editorScrollContainer, hydratedEditorMemoId, memo?.id, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  // A workspace restored from bfcache keeps its frozen scroll position and has
  // already consumed the one-shot restore above. On a fresh mount the restore
  // effect handles the entry, so this only fires once the note is hydrated.
  useEffect(() => {
    const handleMobileEditorReturn = (event: Event) => {
      const detail = (event as CustomEvent<{ memoId?: string }>).detail;
      const currentMemoId = memo?.id ?? null;
      if (!currentMemoId || detail?.memoId !== currentMemoId) return;
      initialScrollRestoreDoneRef.current = false;
      if (hydratedEditorMemoId !== currentMemoId) return;
      const container = editorScrollContainerRef.current;
      const entry = readEditorScrollMemory(currentMemoId);
      if (container && entry) {
        restoreEditorScrollMemory(container, entry, isEditorReady(editor) ? editor.view : undefined);
        initialScrollRestoreDoneRef.current = true;
      }
    };

    window.addEventListener("edgeever:mobile-editor-return-preview", handleMobileEditorReturn);
    return () => window.removeEventListener("edgeever:mobile-editor-return-preview", handleMobileEditorReturn);
  }, [editor, hydratedEditorMemoId, memo?.id]);

  useEffect(() => {
    const syncPreference = (event?: Event) => {
      const detail = event && event.type === AI_SPACE_SHORTCUT_CHANGED_EVENT
        ? (event as CustomEvent<boolean>).detail
        : undefined;
      aiSpaceShortcutEnabledRef.current = typeof detail === "boolean"
        ? detail
        : readAiSpaceShortcutPreference();
      if (isEditorReady(editor)) {
        editor.view.dispatch(editor.state.tr);
      }
    };
    window.addEventListener(AI_SPACE_SHORTCUT_CHANGED_EVENT, syncPreference);
    window.addEventListener("storage", syncPreference);
    return () => {
      window.removeEventListener(AI_SPACE_SHORTCUT_CHANGED_EVENT, syncPreference);
      window.removeEventListener("storage", syncPreference);
    };
  }, [editor]);

  const insertMemoLink = useCallback((target: MemoSummary) => {
    if (!isEditorReady(editor) || effectiveReadOnly || target.id === memo?.id) {
      return;
    }

    const { from, to } = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to, " ").trim();
    editor
      .chain()
      .focus()
      .insertContent({
        type: "text",
        text: selectedText || target.title || t("common.untitledMemo"),
        marks: [{ type: "link", attrs: { href: createMemoLinkHref(target.id), class: "edgeever-note-link" } }],
      })
      .run();
    setNoteLinkPickerOpen(false);
    setNoteLinkQuery("");
  }, [editor, effectiveReadOnly, memo?.id, t]);

  const openExternalLinkDialog = useCallback(() => {
    if (effectiveReadOnly || !memo) {
      return;
    }

    if (useMarkdownSourceEditor) {
      const selection = markdownSourceEditorRef.current?.getSelection() ?? { from: markdownSource.length, to: markdownSource.length };
      const start = selection.from;
      const end = selection.to;
      const selected = markdownSource.slice(start, end);
      const looksLikeUrl = /^(https?:\/\/\S+|www\.\S+)$/i.test(selected.trim());
      setExternalLinkDraft({
        href: looksLikeUrl ? selected.trim() : "",
        text: looksLikeUrl ? "" : selected,
        showTextField: !selected.trim() || looksLikeUrl,
        canRemove: false,
      });
      setExternalLinkDialogOpen(true);
      return;
    }

    if (!isEditorReady(editor) || useMobilePlainTextEditor) {
      return;
    }

    if (editor.isActive("link")) {
      const href = String(editor.getAttributes("link").href ?? "");
      if (isAttachmentLinkHref(href)) {
        return;
      }
      editor.chain().focus().extendMarkRange("link").run();
    }

    const { from, to, empty } = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to, " ");
    const activeHref = editor.isActive("link") ? String(editor.getAttributes("link").href ?? "") : "";
    const looksLikeUrl = empty
      ? false
      : /^(https?:\/\/\S+|www\.\S+)$/i.test(selectedText.trim());

    setExternalLinkDraft({
      href: activeHref || (looksLikeUrl ? selectedText.trim() : ""),
      text: selectedText,
      showTextField: empty && !activeHref,
      canRemove: Boolean(activeHref) && !isAttachmentLinkHref(activeHref),
    });
    setExternalLinkDialogOpen(true);
  }, [
    editor,
    effectiveReadOnly,
    markdownSource,
    memo,
    useMarkdownSourceEditor,
    useMobilePlainTextEditor,
  ]);

  openExternalLinkDialogRef.current = openExternalLinkDialog;

  const openMathFormula = useCallback((kind: "inline" | "block" = "inline", range?: { from: number; to: number }) => {
    if (effectiveReadOnly || !isEditorReady(editor) || useMarkdownSourceEditor || useMobilePlainTextEditor) {
      return;
    }

    if (!range) {
      const existing = resolveMathFormulaTarget(editor);
      if (existing) {
        mathFormulaDraftRef.current = existing;
        setMathFormulaDraft(existing);
        setMathFormulaOpen(true);
        return;
      }
    }

    const from = range?.from ?? editor.state.selection.from;
    const to = range?.to ?? editor.state.selection.to;
    const draft: MathFormulaDraft = {
      kind,
      latex: range ? "" : selectedTextAsLatex(editor),
      from,
      to,
    };
    mathFormulaDraftRef.current = draft;
    setMathFormulaDraft(draft);
    setMathFormulaOpen(true);
  }, [editor, effectiveReadOnly, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  openMathFormulaRef.current = openMathFormula;
  insertImageGalleryAtSelectionRef.current = () => {
    if (effectiveReadOnly || !isEditorReady(editor) || useMarkdownSourceEditor || useMobilePlainTextEditor) return;
    const imageType = editor.schema.nodes.image;
    if (!imageType) return;
    // An empty gallery with one placeholder image; users pick files via the gallery UI.
    const placeholder = imageType.create({ src: "" });
    if (!placeholder) return;
    editor
      .chain()
      .focus()
      .insertContent({ type: "edgeeverImageGallery", attrs: { layout: "auto" }, content: [placeholder.toJSON()] })
      .run();
  };
  mathClickRef.current = (_node, pos, kind) => {
    if (effectiveReadOnly || !isEditorReady(editor) || useMarkdownSourceEditor || useMobilePlainTextEditor) {
      return;
    }
    const existing = resolveMathFormulaTarget(editor, pos) ?? {
      kind,
      latex: String(_node.attrs.latex ?? ""),
      pos,
    };
    mathFormulaDraftRef.current = existing;
    setMathFormulaDraft(existing);
    setMathFormulaOpen(true);
  };

  const applyExternalLink = useCallback(
    ({ href, text }: { href: string; text: string }) => {
      if (effectiveReadOnly) {
        return;
      }

      if (useMarkdownSourceEditor) {
        const selection = markdownSourceEditorRef.current?.getSelection() ?? { from: markdownSource.length, to: markdownSource.length };
        const start = selection.from;
        const end = selection.to;
        const selected = markdownSource.slice(start, end);
        const label = selected.trim() ? selected : text;
        const snippet = formatMarkdownLink(label, href);
        const { next, caret } = insertMarkdownSnippet(markdownSource, snippet, start, end);
        setMarkdownSource(next);
        markDirtyStatus();
        window.requestAnimationFrame(() => {
          markdownSourceEditorRef.current?.focus();
          markdownSourceEditorRef.current?.setSelection(caret, caret);
        });
        return;
      }

      if (!isEditorReady(editor)) {
        return;
      }

      const inLink = editor.isActive("link");
      if (inLink) {
        editor.chain().focus().extendMarkRange("link").run();
      }

      const { from, to, empty } = editor.state.selection;
      const selectedText = editor.state.doc.textBetween(from, to, "\n");

      if (!empty || inLink) {
        const label = selectedText || text || href;
        editor
          .chain()
          .focus()
          .insertContentAt(
            { from, to },
            {
              type: "text",
              text: label,
              marks: [{ type: "link", attrs: { href, target: "_blank" } }],
            }
          )
          .run();
        return;
      }

      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: text || href,
          marks: [{ type: "link", attrs: { href, target: "_blank" } }],
        })
        .run();
    },
    [editor, effectiveReadOnly, markdownSource, useMarkdownSourceEditor]
  );

  const removeExternalLink = useCallback(() => {
    if (!isEditorReady(editor) || effectiveReadOnly) {
      return;
    }
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
  }, [editor, effectiveReadOnly]);

  const externalLinkActive = useMemo(() => {
    if (!isEditorReady(editor) || useMarkdownSourceEditor || useMobilePlainTextEditor) {
      return false;
    }
    try {
      if (!editor.isActive("link")) {
        return false;
      }
      const href = String(editor.getAttributes("link").href ?? "");
      return Boolean(href) && !isAttachmentLinkHref(href);
    } catch {
      return false;
    }
  }, [editor, editorStateVersion, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  const cancelResourceMenuHide = useCallback(() => {
    if (resourceMenuHideTimerRef.current !== null) {
      window.clearTimeout(resourceMenuHideTimerRef.current);
      resourceMenuHideTimerRef.current = null;
    }
  }, []);

  const scheduleResourceMenuHide = useCallback(() => {
    cancelResourceMenuHide();
    resourceMenuHideTimerRef.current = window.setTimeout(() => {
      resourceMenuHideTimerRef.current = null;
      hideResourceMenu();
    }, 160);
  }, [cancelResourceMenuHide, hideResourceMenu]);

  useEffect(() => {
    const showImageMenu = (event: Event) => {
      if (isMobileViewport) return;
      const detail = (event as CustomEvent<ImageMenuRequestDetail>).detail;
      if (!detail?.element) return;
      cancelResourceMenuHide();
      const rect = detail.element.getBoundingClientRect();
      showResourceMenu({
        ...detail,
        kind: "image",
        position: {
          left: rect.left + rect.width / 2,
          top: rect.bottom + 8,
          placement: "below",
        },
      });
    };
    const hideImageMenu = () => scheduleResourceMenuHide();
    window.addEventListener(IMAGE_MENU_SHOW_EVENT, showImageMenu);
    window.addEventListener(IMAGE_MENU_HIDE_EVENT, hideImageMenu);
    return () => {
      window.removeEventListener(IMAGE_MENU_SHOW_EVENT, showImageMenu);
      window.removeEventListener(IMAGE_MENU_HIDE_EVENT, hideImageMenu);
    };
  }, [cancelResourceMenuHide, isMobileViewport, scheduleResourceMenuHide, showResourceMenu]);

  useEffect(() => {
    const showImageContextMenu = (event: Event) => {
      if (isMobileViewport) return;
      const detail = (event as CustomEvent<ImageContextMenuRequestDetail>).detail;
      if (!detail?.element || !detail.point) return;
      cancelResourceMenuHide();
      hideResourceMenu();
      setImageContextMenu({
        target: {
          ...detail,
          kind: "image",
          position: { left: detail.point.x, top: detail.point.y, placement: "below" },
        },
        point: detail.point,
      });
    };
    window.addEventListener(IMAGE_CONTEXT_MENU_SHOW_EVENT, showImageContextMenu);
    return () => window.removeEventListener(IMAGE_CONTEXT_MENU_SHOW_EVENT, showImageContextMenu);
  }, [cancelResourceMenuHide, hideResourceMenu, isMobileViewport]);

  useEffect(() => {
    const showImagePreview = (event: Event) => {
      const detail = (event as CustomEvent<ImagePreviewRequestDetail>).detail;
      if (!detail?.slides?.length) return;
      setImagePreview(detail);
    };
    window.addEventListener(IMAGE_PREVIEW_SHOW_EVENT, showImagePreview);
    return () => window.removeEventListener(IMAGE_PREVIEW_SHOW_EVENT, showImagePreview);
  }, []);

  useEffect(() => {
    setImagePreview(null);
  }, [memo?.id]);

  const showAttachmentMenu = useCallback((target: EventTarget | null) => {
    if (isMobileViewport) return false;
    const hover = getAttachmentHoverTarget(target);
    if (!hover) return false;
    // The right-click menu owns the attachment while it is open; pinning the
    // hover toolbar under it would stack two action sets on one click.
    if (attachmentContextMenu) return true;

    const href = hover.link.getAttribute("href") || "";
    cancelResourceMenuHide();
    setNoteLinkHintPosition(null);
    showResourceMenu({
      kind: "attachment",
      element: hover.toolbar ?? undefined,
      url: href,
      filename: resolveAttachmentMenuFilename(hover, href),
      resourceId: getAttachmentResourceId(href),
      position: hover.toolbar ? { left: 0, top: 0, placement: "above" } : getNoteLinkHintPosition(hover.link),
    });
    return true;
  }, [attachmentContextMenu, cancelResourceMenuHide, isMobileViewport, showResourceMenu]);

  const handleEditorContextMenuCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (useNativeEditorContextMenu) return;

    // Images open their own pointer-anchored menu from the node view.
    if (event.target instanceof Element && event.target.closest(".edgeever-image-node")) return;

    const hover = getAttachmentHoverTarget(event.target);
    if (!hover) {
      if (!editor || editor.isDestroyed || effectiveReadOnly) return;
      const position = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!position) return;
      const { from, to, empty } = editor.state.selection;
      if (empty || position.pos < from || position.pos > to) {
        editor.commands.setTextSelection(position.pos);
      }
      return;
    }

    // An attachment is not note body text: the body menu (cut, copy, paragraph
    // format, undo) must not open over a card or chip. Show the resource actions
    // the attachment itself offers instead.
    event.preventDefault();
    event.stopPropagation();
    hideResourceMenu();
    const href = hover.link.getAttribute("href") || "";
    setAttachmentContextMenu({
      target: {
        kind: "attachment",
        element: hover.toolbar ?? undefined,
        url: href,
        filename: resolveAttachmentMenuFilename(hover, href),
        resourceId: getAttachmentResourceId(href),
        position: { left: event.clientX, top: event.clientY, placement: "below" },
      },
      point: { x: event.clientX, y: event.clientY },
    });
  }, [editor, effectiveReadOnly, hideResourceMenu, useNativeEditorContextMenu]);

  const showEditorLinkOpenHint = useCallback((target: EventTarget | null) => {
    const link = getEditorNavigableLinkFromEventTarget(target);
    if (parseMemoLinkHref(link?.getAttribute("href"))) {
      setNoteLinkHintPosition(null);
      return;
    }

    if (!shouldShowEditorLinkOpenHint(Boolean(editor?.isEditable), isMobileViewport, editorLinkOpenMode)) {
      return;
    }

    if (link) {
      setNoteLinkHintPosition(getNoteLinkHintPosition(link));
    } else {
      setNoteLinkHintPosition(null);
    }
  }, [editor?.isEditable, editorLinkOpenMode, isMobileViewport]);

  const handleEditorMouseOver = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (showAttachmentMenu(event.target)) return;
    showEditorLinkOpenHint(event.target);
  }, [showAttachmentMenu, showEditorLinkOpenHint]);

  const handleEditorMouseOut = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const attachmentHover = getAttachmentHoverTarget(event.target);
    if (attachmentHover) {
      if (isInsideAttachmentHoverRegion(attachmentHover, event.relatedTarget)) return;
      scheduleResourceMenuHide();
      return;
    }

    const link = getEditorNavigableLinkFromEventTarget(event.target);
    if (!link || (event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) {
      return;
    }
    setNoteLinkHintPosition(null);
  }, [scheduleResourceMenuHide]);

  const handleEditorClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const noteLink = getNoteLinkFromEventTarget(event.target);
    const memoId = parseMemoLinkHref(noteLink?.getAttribute("href"));
    if (memoId && (effectiveReadOnly || shouldOpenInternalNoteLink(event, memoId))) {
      event.preventDefault();
      event.stopPropagation();
      setNoteLinkHintPosition(null);
      onOpenMemo?.(memoId);
      return;
    }

    const navigableLink = getEditorNavigableLinkFromEventTarget(event.target);
    const linkHref = navigableLink?.getAttribute("href");
    if (effectiveReadOnly && linkHref && !parseMemoLinkHref(linkHref)) {
      event.preventDefault();
      event.stopPropagation();
      setNoteLinkHintPosition(null);
      window.open(linkHref, "_blank", "noopener,noreferrer");
      return;
    }

    if (event.button === 0 && !event.ctrlKey && !event.metaKey) {
      showEditorLinkOpenHint(event.target);

      const target = event.target;
      const proseMirror = event.currentTarget.querySelector<HTMLElement>(".ProseMirror");
      const clickedEmptyCanvas = target === proseMirror || (
        target instanceof Node &&
        proseMirror !== null &&
        !proseMirror.contains(target)
      );
      if (clickedEmptyCanvas && !effectiveReadOnly) {
        editorCanvasInteractionVersionRef.current += 1;
        // This handler runs in capture phase, before ProseMirror translates the
        // click coordinates into a selection. In a desktop WebView that later
        // selection can map the empty area beside/below a block image back onto
        // the image, undoing an immediate clear. Reconcile after ProseMirror's
        // click handling has completed instead.
        window.requestAnimationFrame(() => {
          const activeEditor = editorRef.current;
          if (activeEditor !== editor || !isEditorReady(activeEditor)) {
            return;
          }
          if (clearNodeSelectionAtDocumentEnd(activeEditor)) {
            activeEditor.commands.focus();
          }
        });
      }
    }
  }, [editor, effectiveReadOnly, onOpenMemo, showEditorLinkOpenHint]);

  const handleEditorFocusCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    if (showAttachmentMenu(event.target)) return;
    showEditorLinkOpenHint(event.target);
  }, [showAttachmentMenu, showEditorLinkOpenHint]);

  const handleEditorBlurCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    if (!getEditorNavigableLinkFromEventTarget(event.relatedTarget)) {
      setNoteLinkHintPosition(null);
    }
  }, []);

  useEffect(() => {
    if (!noteLinkHintPosition) {
      return;
    }

    const hideHint = () => setNoteLinkHintPosition(null);
    window.addEventListener("resize", hideHint);
    window.addEventListener("scroll", hideHint, true);
    return () => {
      window.removeEventListener("resize", hideHint);
      window.removeEventListener("scroll", hideHint, true);
    };
  }, [noteLinkHintPosition]);

  useEffect(() => {
    if (!resourceMenuTarget) return;
    const hideMenu = () => hideResourceMenu();
    window.addEventListener("resize", hideMenu);
    window.addEventListener("scroll", hideMenu, true);
    return () => {
      window.removeEventListener("resize", hideMenu);
      window.removeEventListener("scroll", hideMenu, true);
    };
  }, [hideResourceMenu, resourceMenuTarget]);

  useEffect(() => {
    if (!imageContextMenu) return;
    // Native context menus leave with the page; scrolling inside the menu's
    // own scrollable body must not count as leaving.
    const hideMenu = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("[data-image-actions-menu]")) {
        return;
      }
      setImageContextMenu(null);
    };
    window.addEventListener("resize", hideMenu);
    window.addEventListener("scroll", hideMenu, true);
    return () => {
      window.removeEventListener("resize", hideMenu);
      window.removeEventListener("scroll", hideMenu, true);
    };
  }, [imageContextMenu]);

  useEffect(() => {
    if (!attachmentContextMenu) return;
    const hideMenu = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("[data-attachment-actions-menu]")) {
        return;
      }
      setAttachmentContextMenu(null);
    };
    window.addEventListener("resize", hideMenu);
    window.addEventListener("scroll", hideMenu, true);
    return () => {
      window.removeEventListener("resize", hideMenu);
      window.removeEventListener("scroll", hideMenu, true);
    };
  }, [attachmentContextMenu]);

  useEffect(() => {
    setNoteLinkHintPosition(null);
    setImageContextMenu(null);
    setAttachmentContextMenu(null);
    resetResourceActions();
  }, [memo?.id, isMarkdownMode, resetResourceActions]);

  useEffect(() => () => {
    if (resourceMenuHideTimerRef.current !== null) {
      window.clearTimeout(resourceMenuHideTimerRef.current);
    }
    if (resourceCopyNoticeTimerRef.current !== null) {
      window.clearTimeout(resourceCopyNoticeTimerRef.current);
    }
  }, []);

  useEffect(() => {
    imageCompressionEnabledRef.current = imageCompressionEnabled;
  }, [imageCompressionEnabled]);

  useEffect(() => {
    editorRef.current = editor;
    return () => {
      if (editorRef.current === editor) {
        editorRef.current = null;
      }
    };
  }, [editor]);

  useEffect(() => {
    if (!pendingInsertFiles || !pendingEditorInsertMatchesMemo(
      pendingInsertFiles,
      memo?.id,
      editorInstanceMemoIdentityRef.current.aliases,
    )) return;
    const files = usablePendingInsertFiles(pendingInsertFiles);
    if (files.length === 0) {
      onPendingInsertFilesConsumed?.();
      return;
    }
    if (!shouldInsertPendingEditorFiles({
      pendingInsertFiles,
      memoId: memo?.id,
      memoAliases: editorInstanceMemoIdentityRef.current.aliases,
      editorHydratedForMemo: editorIsHydratedForCurrentMemo,
      editorReady: isEditorReady(editor),
      readOnly: effectiveReadOnly,
    }) || !isEditorReady(editor)) return;
    // Hydration leaves the editor non-editable until a later effect calls
    // setEditable. That later effect does not re-render, so waiting on
    // editor.isEditable here would drop the screenshot forever.
    if (!editor.isEditable) editor.setEditable(true);
    if (!insertResourceFiles(files)) return;
    onPendingInsertFilesConsumed?.();
  }, [
    editor,
    editorIsHydratedForCurrentMemo,
    effectiveReadOnly,
    hydratedEditorMemoId,
    insertResourceFiles,
    memo?.id,
    onPendingInsertFilesConsumed,
    pendingInsertFiles,
  ]);

  useEffect(() => {
    if (!isEditorReady(editor)) {
      return;
    }

    const refreshCharacterCount = () => setEditorContentVersion((version) => version + 1);
    editor.on("update", refreshCharacterCount);

    return () => {
      editor.off("update", refreshCharacterCount);
    };
  }, [editor]);

  const {
    closeReplace: closeNoteReplace,
    closeSearch: closeNoteSearch,
    inputRef: noteSearchInputRef,
    matchLabel: noteSearchMatchLabel,
    matches: noteSearchMatches,
    moveMatch: moveNoteSearchMatch,
    openFromSelection: openNoteSearchFromSelection,
    openReplace: openNoteReplace,
    openSearch: openNoteSearch,
    openWithQuery: openNoteSearchWithQuery,
    query: noteSearchQuery,
    replaceAllMatches: replaceAllNoteSearchMatches,
    replaceOpen: noteSearchReplaceOpen,
    replacement: noteSearchReplacement,
    searchOpen: noteSearchOpen,
    setQuery: setNoteSearchQuery,
    setReplacement: setNoteSearchReplacement,
  } = useEditorNoteSearchController({
    contentSearchQuery,
    contentSearchCaseSensitive,
    contentSearchWholeWord,
    contentSearchHandoffToken,
    hydratedMemoId: hydratedEditorMemoId,
    editor,
    editorInstanceKey: editorInstanceMemoKey,
    editorScrollContainerRef,
    memoId: memo?.id ?? null,
    readOnly: effectiveReadOnly,
    replaceFocusToken,
    searchFocusToken,
  });
  openNoteSearchFromSelectionRef.current = openNoteSearchFromSelection;
  closeNoteReplaceRef.current = closeNoteReplace;

  useEffect(() => {
    if (
      !pluginNavigationRequest
      || !memo
      || pluginNavigationRequest.id === handledPluginNavigationRequestRef.current
      || pluginNavigationRequest.noteId !== memo.id
      || hydratedEditorMemoId !== memo.id
      || !isEditorReady(editor)
    ) return;
    handledPluginNavigationRequestRef.current = pluginNavigationRequest.id;
    openNoteSearchWithQuery(pluginNavigationRequest.search);
  }, [editor, hydratedEditorMemoId, memo?.id, openNoteSearchWithQuery, pluginNavigationRequest]);

  useEffect(() => {
    if (!isEditorReady(editor)) {
      return;
    }

    const refreshToolbar = () => setEditorStateVersion((version) => version + 1);
    editor.on("selectionUpdate", refreshToolbar);
    editor.on("transaction", refreshToolbar);

    return () => {
      editor.off("selectionUpdate", refreshToolbar);
      editor.off("transaction", refreshToolbar);
    };
  }, [editor]);

  useEffect(() => {
    if (!isEditorReady(editor)) {
      return;
    }

    // Remember where the user's caret actually was. Programmatic document
    // swaps also emit selectionUpdate, so only capture focused selections.
    const rememberCursor = () => {
      const memoId = memoRef.current?.id;
      if (!memoId || !editor.isEditable || !editor.view.hasFocus()) {
        return;
      }

      const { from, to } = editor.state.selection;
      writeEditorCursor(memoId, from, to);
    };

    editor.on("selectionUpdate", rememberCursor);
    return () => {
      editor.off("selectionUpdate", rememberCursor);
    };
  }, [editor]);

  const getMobilePlainTextValue = useCallback(
    () => (mobileTextAreaRef.current ? getMobilePlainTextElementValue(mobileTextAreaRef.current) : mobilePlainText),
    [mobilePlainText]
  );

  const persistCurrentDraft = useCallback(
    (nextTitle = title, nextTagsText = tagsText, nextMobilePlainText = getMobilePlainTextValue()) => {
      const currentMemo = memoRef.current;
      const currentEditor = editorRef.current;

      if (
        !currentMemo ||
        currentMemo.isDeleted ||
        hydratedMemoIdRef.current !== currentMemo.id ||
        (!useMobilePlainTextEditor && !isEditorReady(currentEditor))
      ) {
        return Promise.resolve();
      }

      return localDb.drafts.put({
        memoId: currentMemo.id,
        title: nextTitle,
        tagsText: nextTagsText,
        contentJson: useMobilePlainTextEditor
          ? markdownToDoc(nextMobilePlainText)
          : useMarkdownSourceEditor
            ? resolveMarkdownModeContent(
                markdownModeSnapshotRef.current,
                currentMemo.id,
                markdownSource,
              )
            : normalizeImageGalleries(currentEditor?.getJSON() as TiptapDoc),
        updatedAt: new Date().toISOString(),
      });
    },
    [getMobilePlainTextValue, markdownSource, tagsText, title, useMarkdownSourceEditor, useMobilePlainTextEditor]
  );

  const markDirty = useCallback(() => {
    const currentMemo = memoRef.current;
    if (
      hydratingRef.current ||
      currentMemo?.isDeleted ||
      !currentMemo ||
      hydratedMemoIdRef.current !== currentMemo.id
    ) {
      return;
    }

    markDirtyStatus();
  }, [markDirtyStatus]);

  const getCurrentMarkdownForAi = useCallback(() => {
    if (useMobilePlainTextEditor) return getMobilePlainTextValue();
    if (useMarkdownSourceEditor) return markdownSource;
    return isEditorReady(editor)
      ? docToMarkdown(editor.getJSON() as TiptapDoc)
      : memoRef.current?.contentMarkdown ?? "";
  }, [editor, getMobilePlainTextValue, markdownSource, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  const openAiAssistant = useCallback(() => {
    if (effectiveReadOnly) return;
    let selection: AiSelectionContext | null = null;
    let insertionTarget: AiInsertionTarget | null = null;

    if (useMobilePlainTextEditor) {
      const source = getMobilePlainTextValue();
      const plainTextElement = mobileTextAreaRef.current;
      const from = plainTextElement instanceof HTMLTextAreaElement ? plainTextElement.selectionStart : 0;
      const to = plainTextElement instanceof HTMLTextAreaElement ? plainTextElement.selectionEnd : from;
      insertionTarget = { kind: "plain", position: to };
      const contentMarkdown = source.slice(from, to).trim();
      if (to > from && contentMarkdown) selection = { kind: "plain", from, to, contentMarkdown };
    } else if (useMarkdownSourceEditor) {
      const selectionPos = markdownSourceEditorRef.current?.getSelection() ?? { from: 0, to: 0 };
      const from = selectionPos.from;
      const to = selectionPos.to;
      insertionTarget = { kind: "markdown", position: to };
      const contentMarkdown = markdownSource.slice(from, to).trim();
      if (to > from && contentMarkdown) selection = { kind: "markdown", from, to, contentMarkdown };
    } else if (isEditorReady(editor)) {
      insertionTarget = { kind: "rich", position: editor.state.selection.head };
      const richSelection = getRichTextAiSelectionContext(editor.state.doc, editor.state.selection);
      if (richSelection) selection = { kind: "rich", ...richSelection };
    }

    let anchor: AiAssistantAnchor | null = null;
    if (!useMobilePlainTextEditor && !useMarkdownSourceEditor && isEditorReady(editor)) {
      try {
        const coords = editor.view.coordsAtPos(editor.state.selection.head);
        const placeAbove = coords.bottom > window.innerHeight * 0.58;
        anchor = {
          left: coords.left,
          placement: placeAbove ? "above" : "below",
          top: placeAbove ? coords.top - 8 : coords.bottom + 8,
        };
      } catch {
        anchor = null;
      }
    }
    if (!anchor) {
      const fallback = useMarkdownSourceEditor
        ? markdownSourceEditorRef.current?.getSelectionCoordinates() ?? markdownSourceEditorRef.current?.getScrollContainer()?.getBoundingClientRect()
        : useMobilePlainTextEditor
          ? mobileTextAreaRef.current?.getBoundingClientRect()
          : editorScrollContainerRef.current?.getBoundingClientRect();
      anchor = {
        left: fallback?.left ?? 24,
        placement: "below",
        top: Math.min((fallback?.top ?? 72) + 48, window.innerHeight - 120),
      };
    }

    setAiAssistantAnchor(anchor);
    setAiSelection(selection);
    setAiInsertionTarget(insertionTarget);
    setAiAssistantOpen(true);
  }, [editor, effectiveReadOnly, getMobilePlainTextValue, markdownSource, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  useEffect(() => {
    openAiAssistantRef.current = openAiAssistant;
  }, [openAiAssistant]);

  const handleAiAssistantOpenChange = useCallback((nextOpen: boolean) => {
    setAiAssistantOpen(nextOpen);
    if (!nextOpen) {
      setAiSelection(null);
      setAiInsertionTarget(null);
    }
  }, []);

  const applyAiDraft = useCallback((draft: string, mode: "append" | "replace") => {
    if (effectiveReadOnly) return false;
    if (mode === "replace" && aiSelection) {
      const replacementDraft = normalizeAiSelectionReplacement(draft);
      if (!replacementDraft) return false;

      if (aiSelection.kind === "plain") {
        const source = getMobilePlainTextValue();
        const { next, caret } = insertMarkdownSnippet(source, replacementDraft, aiSelection.from, aiSelection.to);
        setMobilePlainText(next);
        setMobilePlainTextElementValue(mobileTextAreaRef.current, next);
        persistCurrentDraft(title, tagsText, next);
        window.requestAnimationFrame(() => {
          const plainTextElement = mobileTextAreaRef.current;
          plainTextElement?.focus();
          if (plainTextElement instanceof HTMLTextAreaElement) plainTextElement.setSelectionRange(caret, caret);
        });
      } else if (aiSelection.kind === "markdown") {
        const { next, caret } = insertMarkdownSnippet(markdownSource, replacementDraft, aiSelection.from, aiSelection.to);
        setMarkdownSource(next);
        window.requestAnimationFrame(() => {
          markdownSourceEditorRef.current?.focus();
          markdownSourceEditorRef.current?.setSelection(caret, caret);
        });
      } else if (aiSelection.kind === "rich" && isEditorReady(editor)) {
        const maxPos = editor.state.doc.content.size;
        const { from, to } = getRichTextAiReplacementRange(aiSelection.from, aiSelection.to, maxPos);
        try {
          const applied = editor.commands.insertContentAt(
            { from, to },
            getRichTextAiSelectionReplacement(replacementDraft, aiSelection.isInline),
          );
          if (!applied) return false;
          editor.commands.focus();
        } catch {
          return false;
        }
      } else {
        return false;
      }
      markDirty();
      setAiSelection(null);
      setAiInsertionTarget(null);
      setAiAssistantOpen(false);
      return true;
    }

    if (mode === "append" && aiInsertionTarget) {
      const insertionDraft = draft.trim();
      if (!insertionDraft) return false;

      if (aiInsertionTarget.kind === "plain") {
        const source = getMobilePlainTextValue();
        const { next, caret } = insertAiDraftAtTextCursor(source, insertionDraft, aiInsertionTarget.position);
        setMobilePlainText(next);
        setMobilePlainTextElementValue(mobileTextAreaRef.current, next);
        persistCurrentDraft(title, tagsText, next);
        window.requestAnimationFrame(() => {
          const plainTextElement = mobileTextAreaRef.current;
          plainTextElement?.focus();
          if (plainTextElement instanceof HTMLTextAreaElement) plainTextElement.setSelectionRange(caret, caret);
        });
      } else if (aiInsertionTarget.kind === "markdown") {
        const { next, caret } = insertAiDraftAtTextCursor(markdownSource, insertionDraft, aiInsertionTarget.position);
        setMarkdownSource(next);
        window.requestAnimationFrame(() => {
          markdownSourceEditorRef.current?.focus();
          markdownSourceEditorRef.current?.setSelection(caret, caret);
        });
      } else if (isEditorReady(editor)) {
        const position = Math.max(0, Math.min(aiInsertionTarget.position, editor.state.doc.content.size));
        try {
          const applied = editor.commands.insertContentAt(
            position,
            getRichTextAiSelectionReplacement(insertionDraft, false),
          );
          if (!applied) return false;
          editor.commands.focus();
        } catch {
          return false;
        }
      } else {
        return false;
      }

      markDirty();
      setAiSelection(null);
      setAiInsertionTarget(null);
      setAiAssistantOpen(false);
      return true;
    }

    const current = getCurrentMarkdownForAi();
    const next = mode === "append" && current.trim()
      ? `${current.replace(/\s+$/, "")}\n\n${draft}`
      : draft;
    if (useMobilePlainTextEditor) {
      setMobilePlainText(next);
      setMobilePlainTextElementValue(mobileTextAreaRef.current, next);
      persistCurrentDraft(title, tagsText, next);
    } else if (useMarkdownSourceEditor) {
      setMarkdownSource(next);
    } else if (isEditorReady(editor)) {
      try {
        if (!editor.commands.setContent(markdownToDoc(next))) return false;
      } catch {
        return false;
      }
    } else {
      return false;
    }
    markDirty();
    setAiSelection(null);
    setAiInsertionTarget(null);
    setAiAssistantOpen(false);
    return true;
  }, [aiInsertionTarget, aiSelection, editor, effectiveReadOnly, getCurrentMarkdownForAi, getMobilePlainTextValue, markDirty, markdownSource, persistCurrentDraft, tagsText, title, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  const getCurrentContentJson = useCallback((): TiptapDoc | null => {
    if (useMobilePlainTextEditor) {
      return markdownToDoc(getMobilePlainTextValue());
    }

    if (useMarkdownSourceEditor) {
      return resolveMarkdownModeContent(
        markdownModeSnapshotRef.current,
        memoRef.current?.id,
        markdownSource,
      );
    }

    const currentEditor = editorRef.current;
    if (!isEditorReady(currentEditor)) {
      return null;
    }

    return normalizeImageGalleries(currentEditor.getJSON() as TiptapDoc);
  }, [getMobilePlainTextValue, markdownSource, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  const characterCount = useMemo(() => {
    const contentJson = getCurrentContentJson()
      ?? (memo ? resolveMemoContentDoc(memo.contentJson, memo.contentMarkdown) : null);

    return countMemoCharacters(contentJson);
  }, [dirtyVersion, editorContentVersion, getCurrentContentJson, memo]);

  const currentSnapshot = useCallback(() => {
    const contentJson = getCurrentContentJson();
    if (!contentJson) {
      return null;
    }

    return JSON.stringify({
      title,
      tagsText,
      contentJson,
    });
  }, [getCurrentContentJson, tagsText, title]);

  // Pausing sync tears down the realtime binding, which remounts the editor
  // and would otherwise hydrate from a server snapshot that lags the CRDT.
  // Capture the live document synchronously (localStorage) before that
  // transition so no keystroke made in collaboration mode is dropped.
  useEffect(() => {
    const captureRealtimeDraft = () => {
      if (!collabRealtimeBoundRef.current) return;
      const currentMemo = memoRef.current;
      const contentJson = getCurrentContentJson();
      if (!currentMemo || currentMemo.isDeleted || !contentJson) return;
      if (!getSyncPreferences().pausePull && !getSyncPreferences().pausePush) return;
      persistEmergencyDraft({
        memoId: currentMemo.id,
        expectedRevision: currentMemo.revision,
        title,
        tagsText,
        contentJson,
        updatedAt: new Date().toISOString(),
      });
      void persistCurrentDraft();
      markDirty();
    };
    const onPreferenceChanged = () => captureRealtimeDraft();
    const onStorage = (event: StorageEvent) => {
      if (!event.key?.startsWith("edgeever.sync-preferences:")) return;
      captureRealtimeDraft();
    };
    window.addEventListener(SYNC_PREFERENCES_CHANGED_EVENT, onPreferenceChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SYNC_PREFERENCES_CHANGED_EVENT, onPreferenceChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, [getCurrentContentJson, markDirty, persistCurrentDraft, tagsText, title]);

  useEffect(() => {
    const handleLocalDatabaseInterrupted = () => {
      const currentMemo = memoRef.current;
      const contentJson = getCurrentContentJson();
      if (currentMemo && contentJson && !currentMemo.isDeleted) {
        persistEmergencyDraft({
          memoId: currentMemo.id,
          expectedRevision: currentMemo.revision,
          title,
          tagsText,
          contentJson,
          updatedAt: new Date().toISOString(),
        });
        setHasUnsavedChanges(true);
      }
      setStorageSaveError(true);
      setSaveConflictInfo(null);
      setSaveState("error");
    };

    window.addEventListener(LOCAL_DATABASE_INTERRUPTED_EVENT, handleLocalDatabaseInterrupted);
    return () => window.removeEventListener(LOCAL_DATABASE_INTERRUPTED_EVENT, handleLocalDatabaseInterrupted);
  }, [getCurrentContentJson, setHasUnsavedChanges, setSaveConflictInfo, setSaveState, tagsText, title]);

  useEffect(() => {
    const currentEditor = editorRef.current;
    let cancelled = false;

    if (!memo) {
      memoRef.current = null;
      editSessionRef.current = null;
      hydratedMemoIdRef.current = null;
      appliedEditorSourceKeyRef.current = null;
      resetMarkdownMode();
      setHydratedEditorMemoId(null);
      setEditorDocumentState(null);
      editingMemoIdRef.current = null;
      setHasUnsavedChanges(false);
      setTitle("");
      setTagsText("");
      setMobilePlainText("");
      setMobilePlainTextElementValue(mobileTextAreaRef.current, "");
      setSaveState("idle");
      setStorageSaveError(false);
      if (isEditorReady(currentEditor)) {
        releaseEditorMedia(currentEditor);
        currentEditor.commands.clearContent();
      }
      return;
    }

    const identity = editorInstanceMemoIdentityRef.current;
    // A remap can reach the editor before its parent stops emitting the local snapshot.
    if (identity.memoId !== memo.id && identity.aliases.has(memo.id)) return;

    const previousMemo = memoRef.current;
    const sameMemo = editingMemoIdRef.current === memo.id;

    if (!sameMemo) {
      hydratedMemoIdRef.current = null;
      appliedEditorSourceKeyRef.current = null;
      clearMarkdownSnapshot();
      const outgoingMemo = previousMemo && previousMemo.id !== memo.id ? previousMemo : null;
      if (outgoingMemo && isEditorReady(currentEditor) && currentEditor.isEditable) {
        const { from, to } = currentEditor.state.selection;
        writeEditorCursor(outgoingMemo.id, from, to);
      }
      const savedCursor = readEditorCursor(memo.id);
      const immediateDraft = resolveEditorDraftState({ memo, draft: null, queuedUpdate: null });
      editingMemoIdRef.current = memo.id;
      setImagePreview(null);
      setHasUnsavedChanges(false);
      setSaveState("idle");
      setSaveConflictInfo(null);
      setTitle(immediateDraft.title);
      setTagsText(immediateDraft.tagsText);
      setMobilePlainText(immediateDraft.contentMarkdown);
      setMobilePlainTextElementValue(mobileTextAreaRef.current, immediateDraft.contentMarkdown);
      hydrateMarkdownSource(memo.id, immediateDraft.contentJson, immediateDraft.contentMarkdown);
      if (isEditorReady(currentEditor)) {
        try {
          resetEditorDocument(currentEditor, immediateDraft.contentJson);
        } catch (err) {
          console.error("Failed to reset TipTap document, falling back to setContent:", err);
          currentEditor.commands.setContent(immediateDraft.contentJson);
        }

        // A note reopened later should put the caret back where the user last
        // left it instead of at the beginning/end of the document.
        if (savedCursor && !effectiveReadOnly && !contentSearchQuery.trim()) {
          const maxPos = Math.max(1, currentEditor.state.doc.content.size);
          const from = Math.min(Math.max(1, savedCursor.from), maxPos);
          const to = Math.min(Math.max(from, savedCursor.to), maxPos);
          currentEditor.commands.setTextSelection({ from, to });

          // The editor is usually unfocused after clicking the note list, so
          // ProseMirror does not push the restored selection into the DOM.
          // Mirror it there as well; focusing the editor later (Tab, shortcut)
          // then continues at the saved caret instead of the document start.
          try {
            const start = currentEditor.view.domAtPos(from);
            const end = currentEditor.view.domAtPos(to);
            window.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
          } catch {
            // Ignore DOM selection failures; the ProseMirror state is still set.
          }

          // ProseMirror's scrollIntoView is unreliable while the editor is
          // unfocused, and a note switch should also restore the previous
          // reading position. Restore the saved scroll first, then nudge the
          // pane only when the restored caret sits outside the viewport.
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              const container = editorScrollContainerRef.current;
              if (!container || !container.isConnected) {
                return;
              }

              const scrollEntry = readEditorScrollMemory(memo.id);
              if (scrollEntry) {
                restoreEditorScrollMemory(container, scrollEntry);
              }

              const caret = currentEditor.view.coordsAtPos(from);
              const containerRect = container.getBoundingClientRect();
              const outside = caret.top < containerRect.top + 24 || caret.top > containerRect.bottom - 24;
              if (!scrollEntry || outside) {
                const delta = caret.top - (containerRect.top + 120);
                container.scrollTo({ top: Math.max(0, container.scrollTop + delta), behavior: "auto" });
              }
            });
          });
        }
      }
      appliedEditorSourceKeyRef.current = immediateDraft.sourceKey;
      hydratedMemoIdRef.current = memo.id;
      setHydratedEditorMemoId(memo.id);
      publishEditorDocument(currentEditor, memo.id);
    }

    // Keep the optimistic save base paired with the live document while dirty.
    // Adopting only a remote revision/hash would let a stale body bypass conflicts.
    if (sameMemo && hasUnsavedChangesRef.current && !memo.isDeleted) {
      return;
    }

    // After local autosave clears dirty, reject stale remote props that would
    // call setContent and roll the document back (cursor jump / deleted text returns).
    if (
      sameMemo &&
      !memo.isDeleted &&
      previousMemo &&
      previousMemo.id === memo.id &&
      !shouldAcceptRemoteMemoDetail(previousMemo, memo)
    ) {
      return;
    }

    // Same memo already on screen and the query only re-emitted an equivalent
    // snapshot (common when switching away/back triggers a detail refetch).
    // Refresh the edit session quietly — never touch document or selection.
    if (
      sameMemo &&
      !memo.isDeleted &&
      hydratedMemoIdRef.current === memo.id &&
      previousMemo &&
      previousMemo.id === memo.id &&
      previousMemo.revision === memo.revision &&
      previousMemo.updatedAt === memo.updatedAt &&
      previousMemo.contentHash === memo.contentHash &&
      previousMemo.title === memo.title &&
      previousMemo.tags.length === memo.tags.length &&
      previousMemo.tags.every((tag, index) => tag === memo.tags[index])
    ) {
      memoRef.current = memo;
      publishEditorDocument(currentEditor, memo.id);
      if (!requiresLocalEditSession(memo)) {
        void api.createMemoEditSession(memo.id).then((response) => {
          if (cancelled || editingMemoIdRef.current !== memo.id) return;
          editSessionRef.current = response.editSession;
        }).catch(() => {
          // Keep the previous session; the next save can open a new one.
        });
      }
      return;
    }

    memoRef.current = memo;

    // Realtime mode: the Yjs document owns the body, so hydration never
    // touches editor content and never restores drafts — doing either would
    // clobber concurrent remote edits with a stale snapshot. Title and tags
    // still hydrate, and remote title/tags are adopted on a clean slate so a
    // peer's rename converges without fighting local keystrokes.
    if (collabRealtimeBoundRef.current && !memo.isDeleted) {
      if (cancelled) return;
      editingMemoIdRef.current = memo.id;
      appliedEditorSourceKeyRef.current = `collab:${memo.id}:${memo.revision}`;
      hydratedMemoIdRef.current = memo.id;
      setHydratedEditorMemoId(memo.id);
      publishEditorDocument(currentEditor, memo.id);
      editSessionRef.current = null;
      if (!hasUnsavedChangesRef.current) {
        setTitle(memo.title ?? "");
        setTagsText((memo.tags ?? []).join(", "));
        setSaveState("idle");
        setSaveConflictInfo(null);
      }
      return;
    }

    const hydrationStillTargetsMemo = () => !cancelled
      && editingMemoIdRef.current === memo.id
      && memoRef.current?.id === memo.id;

    void (async () => {
      let [indexedDbDraft, queuedUpdate] = memo.isDeleted
        ? [null, null]
        : await Promise.all([
            localDb.drafts.get(memo.id),
            localDb.syncQueue.get(getMemoUpdateQueueId(memo.id)),
          ]);
      let draft = selectNewestLocalDraft(indexedDbDraft, readEmergencyDraft(memo.id));

      if (!hydrationStillTargetsMemo()) {
        return;
      }

      const queuedPayload = queuedUpdate?.kind === "memo.update"
        ? queuedUpdate.payload as MemoUpdateSyncPayload
        : null;
      if (
        isDesktopResourceRuntime()
        && (
          contentReferencesStagedResourceUrl(draft?.contentJson)
          || contentReferencesStagedResourceUrl(queuedPayload?.contentJson)
          || contentReferencesStagedResourceUrl(queuedPayload?.contentMarkdown)
        )
      ) {
        const [listed, staged] = await Promise.all([
          repository.listResources().catch(() => ({ resources: [] as Array<{ memoId?: string; url: string; filename?: string | null; kind?: string | null }> })),
          window.edgeeverDesktop?.listStagedResources?.().catch(() => []) ?? Promise.resolve([]),
        ]);
        if (!hydrationStillTargetsMemo()) return;
        const liveStagedIds = new Set((staged ?? []).filter((item) => item.memoId === memo.id).map((item) => item.id));
        const memoResources = listed.resources.filter((resource) => resource.memoId === memo.id);
        if (draft && contentReferencesStagedResourceUrl(draft.contentJson)) {
          draft = {
            ...draft,
            contentJson: repairTiptapStagedResourceUrls(draft.contentJson, memoResources, liveStagedIds),
          };
        }
        if (queuedUpdate && queuedPayload) {
          const repairedQueue = repairMemoStagedResourceUrls({
            contentJson: queuedPayload.contentJson,
            contentMarkdown: queuedPayload.contentMarkdown,
          }, memoResources, liveStagedIds);
          queuedUpdate = {
            ...queuedUpdate,
            payload: {
              ...queuedPayload,
              contentJson: repairedQueue.contentJson ?? queuedPayload.contentJson,
              contentMarkdown: repairedQueue.contentMarkdown,
            },
          };
        }
      }

      if (queuedUpdate && isMemoUpdateAlreadyApplied(memo, queuedUpdate)) {
        await Promise.all([
          localDb.syncQueue.delete(queuedUpdate.id),
          localDb.drafts.delete(memo.id),
        ]);
        if (!hydrationStillTargetsMemo()) return;
        removeEmergencyDraft(memo.id);
        draft = null;
        queuedUpdate = undefined;
      }

      const resolvedDraft = resolveEditorDraftState({ memo, draft, queuedUpdate });
      if (draft && !queuedUpdate && resolvedDraft.source === "memo") {
        await localDb.drafts.delete(memo.id);
        if (!hydrationStillTargetsMemo()) return;
        removeEmergencyDraft(memo.id);
      }
      const {
        title: nextTitle,
        tagsText: nextTagsText,
        contentJson: nextContent,
        contentMarkdown: nextMarkdown,
        hasUnsavedChanges: nextHasUnsavedChanges,
        sourceKey,
      } = resolvedDraft;

      const alreadyHydratedSameMemo = sameMemo && hydratedMemoIdRef.current === memo.id;
      const currentEditorDocument = isEditorReady(currentEditor)
        ? currentEditor.getJSON() as TiptapDoc
        : null;
      const shouldReplaceDocument = shouldReplaceEditorDocument(currentEditorDocument, nextContent);
      const editorMarkdownMatches = Boolean(
        alreadyHydratedSameMemo &&
        currentEditorDocument &&
        docToMarkdown(currentEditorDocument) === nextMarkdown &&
        title === nextTitle &&
        tagsText === nextTagsText
      );
      const sourceAlreadyApplied = appliedEditorSourceKeyRef.current === sourceKey;

      // Skip a full document replace when content already matches — setContent
      // always resets the selection and feels like a line jump / jump-to-end.
      if (sourceAlreadyApplied || editorMarkdownMatches) {
        editingMemoIdRef.current = memo.id;
        appliedEditorSourceKeyRef.current = sourceKey;
        publishEditorDocument(currentEditor, memo.id);
        if (!queuedUpdate) {
          setSaveState((current) => {
            const reconciled = reconcileEditorSaveStateAfterSync({ current });
            if (reconciled !== current) setSaveConflictInfo(null);
            return reconciled;
          });
        }
        if (queuedUpdate) {
          const nextState = syncStatusToSaveState(queuedUpdate.status);
          setSaveState(nextState);
          setSaveConflictInfo(nextState === "conflict" ? getMemoSaveConflictInfoFromQueueItem(queuedUpdate) : null);
        }
        if (requiresLocalEditSession(memo)) {
          editSessionRef.current = editSessionRef.current ?? createLocalEditSession(memo);
        } else {
          void api.createMemoEditSession(memo.id).then((response) => {
            if (cancelled || editingMemoIdRef.current !== memo.id) return;
            editSessionRef.current = response.editSession;
          }).catch(() => {
            // Keep any previous session for this memo.
          });
        }
        return;
      }

      const previousSelection = alreadyHydratedSameMemo && isEditorReady(currentEditor)
        ? {
            from: currentEditor.state.selection.from,
            to: currentEditor.state.selection.to,
          }
        : null;

      hydratingRef.current = true;
      editingMemoIdRef.current = memo.id;
      if (nextHasUnsavedChanges) {
        // A recovered draft is a real save request, not merely a label state.
        // Incrementing dirtyVersion guarantees the autosave effect is armed
        // after the editor and local edit session finish hydrating.
        markDirtyStatus();
      } else {
        setHasUnsavedChanges(false);
      }
      if (queuedUpdate) {
        const nextState = syncStatusToSaveState(queuedUpdate.status);
        setSaveState(nextState);
        setSaveConflictInfo(nextState === "conflict" ? getMemoSaveConflictInfoFromQueueItem(queuedUpdate) : null);
      } else {
        setSaveState("idle");
        setSaveConflictInfo(null);
      }
      setTitle(nextTitle);
      setTagsText(nextTagsText);
      setMobilePlainText(nextMarkdown);
      const keptLiveMarkdown = hydrateMarkdownSource(memo.id, nextContent, nextMarkdown);
      setMobilePlainTextElementValue(mobileTextAreaRef.current, nextMarkdown);

      if (isEditorReady(currentEditor) && shouldReplaceDocument && !keptLiveMarkdown) {
        try {
          if (sameMemo) {
            currentEditor.commands.setContent(nextContent);
          } else {
            resetEditorDocument(currentEditor, nextContent);
          }
        } catch (err) {
          console.error("Failed to set TipTap contentJson, falling back to markdownToDoc:", err);
          releaseEditorMedia(currentEditor);
          currentEditor.commands.setContent(markdownToDoc(nextMarkdown));
        }

        // Re-applying content on an already-open note (e.g. draft vs server)
        // must not yank the caret to the document end.
        if (previousSelection) {
          const maxPos = currentEditor.state.doc.content.size;
          const from = Math.max(1, Math.min(previousSelection.from, maxPos));
          const to = Math.max(1, Math.min(previousSelection.to, maxPos));
          currentEditor.commands.setTextSelection({ from, to });
        }
      }

      appliedEditorSourceKeyRef.current = sourceKey;
      hydratedMemoIdRef.current = memo.id;
      setHydratedEditorMemoId(memo.id);
      publishEditorDocument(currentEditor, memo.id);

      if (requiresLocalEditSession(memo)) {
        editSessionRef.current = createLocalEditSession(memo);
      } else {
        // Do not block first paint / caret on the edit-session network round-trip.
        void api.createMemoEditSession(memo.id).then((response) => {
          if (cancelled || editingMemoIdRef.current !== memo.id) return;
          editSessionRef.current = response.editSession;
        }).catch(() => {
          if (cancelled || editingMemoIdRef.current !== memo.id) return;
          editSessionRef.current = createLocalEditSession(memo);
        });
      }

      window.setTimeout(() => {
        hydratingRef.current = false;
      }, 0);
    })();

    return () => {
      cancelled = true;
    };
    // title/tagsText are read only for same-content skip detection; re-running on
    // every keystroke would re-hydrate the editor while the user is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
  }, [isTrashView, memo, editor]);

  useEffect(() => {
    if (!useMobilePlainTextEditor) {
      return;
    }

    if (isEditorReady(editor)) {
      const nextMarkdown = docToMarkdown(editor.getJSON() as TiptapDoc);
      setMobilePlainText(nextMarkdown);
      setMobilePlainTextElementValue(mobileTextAreaRef.current, nextMarkdown);
      return;
    }

    if (memo) {
      const nextMarkdown = docToMarkdown(resolveMemoContentDoc(memo.contentJson, memo.contentMarkdown));
      setMobilePlainText(nextMarkdown);
      setMobilePlainTextElementValue(mobileTextAreaRef.current, nextMarkdown);
    }
  }, [editor, memo?.id, useMobilePlainTextEditor]);

  useEffect(() => {
    if (isEditorReady(editor)) {
      editor.setEditable(Boolean(
        memo
        && !effectiveReadOnly
        && isEditorInstanceHydratedForMemo(
          editorInstanceMemoIdentityRef.current,
          hydratedEditorMemoId,
          memo.id,
        )
        // A bound editor stays non-editable until the initial sync lands, so
        // the note never shows an empty document that accepts keystrokes.
        && (!collabRealtimeBound || collabSessionStatus === "live")
      ), false);
    }
  }, [editor, effectiveReadOnly, hydratedEditorMemoId, memo, collabRealtimeBound, collabSessionStatus]);

  useEffect(() => {
    if (!isEditorReady(editor) || !memo) {
      return;
    }

    const persistDraft = () => {
      if (hydratingRef.current || memoRef.current?.isDeleted) {
        return;
      }
      // Realtime mode persists the body through the CRDT room; a local draft
      // here would only arm a full-document save that fights the merge.
      // Title/tags inputs still mark dirty directly for their metadata save.
      if (collabRealtimeBoundRef.current) {
        return;
      }
      persistCurrentDraft();
      markDirty();
    };

    editor.on("update", persistDraft);
    return () => {
      editor.off("update", persistDraft);
    };
  }, [editor, markDirty, memo, persistCurrentDraft]);

  useEffect(() => {
    const advanceMemoSyncBase = (syncedMemo: MemoDetail | null | undefined) => {
      const currentMemo = memoRef.current;
      if (!syncedMemo || currentMemo?.id !== syncedMemo.id || syncedMemo.revision < currentMemo.revision) {
        return;
      }

      // Keep the live document, title, and tags intact while moving its
      // concurrency base to the revision acknowledged for this device.
      memoRef.current = {
        ...currentMemo,
        revision: syncedMemo.revision,
        contentHash: syncedMemo.contentHash,
        updatedAt: syncedMemo.updatedAt,
      };
      if (editSessionRef.current?.memoId === syncedMemo.id) {
        editSessionRef.current = {
          ...editSessionRef.current,
          baseRevision: syncedMemo.revision,
          baseContentHash: syncedMemo.contentHash,
        };
      }
    };

    const handleMemoSyncAcknowledged = (event: Event) => {
      advanceMemoSyncBase((event as CustomEvent<MemoDetail>).detail);
    };

    const handleSyncCompleted = (event: Event) => {
      const result = (event as CustomEvent<{
        failed?: number;
        conflicted?: number;
        syncedMemos?: ReadonlyMap<string, MemoDetail>;
      }>).detail;
      const memoId = memoRef.current?.id;

      const syncedMemo = memoId ? result?.syncedMemos?.get(memoId) : null;
      advanceMemoSyncBase(syncedMemo);

      // A newly created note keeps a local ID until its create request has
      // been acknowledged and remapped. A different queue item completing
      // must not make that note claim it is already synced.
      if (!memoId || isLocalMemoId(memoId)) {
        return;
      }

      if (memoId && (result?.conflicted ?? 0) > 0) {
        void localDb.syncQueue.get(getMemoUpdateQueueId(memoId)).then((item) => {
          if (!item || item.status !== "conflict" || memoRef.current?.id !== memoId) {
            return;
          }
          setSaveState("conflict");
          setSaveConflictInfo(getMemoSaveConflictInfoFromQueueItem(item));
        });
        return;
      }

      if ((result?.failed ?? 0) > 0 || hasUnsavedChangesRef.current) {
        return;
      }

      // Sync runs are workspace-wide. Confirm that this memo has no successor
      // request left in the outbox before changing its per-note status.
      void localDb.syncQueue.where("memoId").equals(memoId).first().then((item) => {
        if (item || memoRef.current?.id !== memoId || hasUnsavedChangesRef.current) {
          return;
        }
        setSaveState((current) => {
          const reconciled = reconcileEditorSaveStateAfterSync({ current });
          if (reconciled !== current) {
            setSaveConflictInfo(null);
            return reconciled;
          }
          if (current !== "queued") {
            return current;
          }
          setSaveConflictInfo(null);
          return "saved";
        });
      });
    };

    window.addEventListener(MEMO_SYNC_ACKNOWLEDGED_EVENT, handleMemoSyncAcknowledged);
    window.addEventListener("edgeever:sync-completed", handleSyncCompleted);
    return () => {
      window.removeEventListener(MEMO_SYNC_ACKNOWLEDGED_EVENT, handleMemoSyncAcknowledged);
      window.removeEventListener("edgeever:sync-completed", handleSyncCompleted);
    };
  }, []);

  const handleMarkdownSourceChange = useCallback((value: string) => {
    setMarkdownSource(value);
    markDirty();
  }, [markDirty]);

  const noteTasks = useMemo(() => {
    if (!tasksOpen || !memo || hydratedEditorMemoId !== memo.id) return [];
    const doc = getCurrentContentJson();
    return doc ? collectMemoTasks(doc, memo.id) : [];
  }, [tasksOpen, memo?.id, hydratedEditorMemoId, getCurrentContentJson, editorContentVersion, dirtyVersion]);

  const taskPosition = useCallback((task: MemoTask) => {
    const current = editorRef.current;
    if (!isEditorReady(current)) return null;
    let node = current.state.doc;
    let position = 0;
    for (let depth = 0; depth < task.path.length; depth++) {
      const index = task.path[depth];
      if (index >= node.childCount) return null;
      if (depth > 0) position++;
      for (let sibling = 0; sibling < index; sibling++) position += node.child(sibling).nodeSize;
      node = node.child(index);
    }
    return node.type.name === "taskItem" ? position : null;
  }, []);

  const changeNoteTaskMark = useCallback((task: MemoTask, mark: MemoTaskMark) => {
    if (effectiveReadOnly || memoRef.current?.id !== task.memoId || hydratedMemoIdRef.current !== task.memoId) return;
    const doc = getCurrentContentJson();
    const updated = doc ? updateMemoTaskDocument(doc, task, mark) : null;
    if (!updated) throw new Error(t("memoTasks.changed"));
    if (useMobilePlainTextEditor) {
      const markdown = docToMarkdown(updated);
      setMobilePlainText(markdown);
      setMobilePlainTextElementValue(mobileTextAreaRef.current, markdown);
      void persistCurrentDraft(title, tagsText, markdown);
      markDirty();
    } else if (useMarkdownSourceEditor) {
      const markdown = docToMarkdown(updated);
      hydrateMarkdownSource(task.memoId, updated, markdown, { force: true });
      handleMarkdownSourceChange(markdown);
    } else {
      const current = editorRef.current;
      const position = taskPosition(task);
      if (!isEditorReady(current) || position === null) throw new Error(t("memoTasks.changed"));
      // Rejecting also rejects the subtree; re-opening clears the cascade.
      setMemoTaskMark(current, position, mark);
    }
  }, [effectiveReadOnly, getCurrentContentJson, handleMarkdownSourceChange, hydrateMarkdownSource, markDirty, persistCurrentDraft, t, tagsText, taskPosition, title, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  const navigateNoteTask = useCallback((task: MemoTask) => {
    taskNavigatingRef.current = true;
    setTasksOpen(false);
    if (useMobilePlainTextEditor) {
      const element = mobileTextAreaRef.current;
      const from = getMobilePlainTextValue().indexOf(task.text);
      if (element instanceof HTMLTextAreaElement && from >= 0) {
        element.focus();
        element.setSelectionRange(from, from + task.text.length);
      }
      return;
    }
    if (useMarkdownSourceEditor) applyMarkdownSourceToRichText(0);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const current = editorRef.current;
      const position = taskPosition(task);
      if (!isEditorReady(current) || position === null || memoRef.current?.id !== task.memoId) return;
      let tr = current.state.tr;
      const resolved = current.state.doc.resolve(position + 1);
      const preview = mobileListPreviewKey.getState(current.state);
      const reveal: number[] = [];
      for (let depth = 1; depth < resolved.depth; depth++) {
        const ancestor = resolved.node(depth);
        const pos = resolved.before(depth);
        if (preview) {
          if ((ancestor.attrs.collapsed === true) !== preview.has(pos)) reveal.push(pos);
        } else if (ancestor.attrs.collapsed === true) {
          tr = tr.setNodeMarkup(pos, undefined, { ...ancestor.attrs, collapsed: false });
        }
      }
      if (reveal.length) current.view.dispatch(tr.setMeta(mobileListPreviewKey, reveal));
      else if (tr.docChanged) current.view.dispatch(tr);
      const node = current.state.doc.nodeAt(position);
      current.commands.setTextSelection({ from: position + 2, to: position + 2 + (node?.firstChild?.content.size ?? 0) });
      current.commands.scrollIntoView();
      current.view.dom.focus({ preventScroll: true });
    }));
  }, [applyMarkdownSourceToRichText, getMobilePlainTextValue, taskPosition, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  useEffect(() => {
    const request = taskNavigationRequest;
    if (!request || !memo || request.memoId !== memo.id || hydratedEditorMemoId !== memo.id || request.id === handledTaskNavigationRef.current) return;
    const doc = getCurrentContentJson();
    if (!doc) return;
    const target = collectMemoTasks(doc, memo.id).find(task => task.path.join(".") === request.path.join(".") && task.text === request.text);
    handledTaskNavigationRef.current = request.id;
    if (target) navigateNoteTask(target);
  }, [taskNavigationRequest, memo?.id, hydratedEditorMemoId, getCurrentContentJson, navigateNoteTask]);

  useEffect(() => { setTasksOpen(false); }, [memo?.id]);

  const {
    confirmHtmlExport,
    htmlExportSource,
    setHtmlExportSource,
    handleCopyToWeChat,
    handleExportHtml,
    handleExportMarkdown,
    handleExportPdf,
    handleOpenImageShare,
    handleSaveAsTemplate,
    imageShareOpen,
    imageShareSource,
    setImageShareOpen,
    setShareOpen,
    shareOpen,
    wechatCopyState,
  } = useEditorDocumentActions({
    documentActionRequest,
    editor,
    effectiveReadOnly,
    getMobilePlainTextValue,
    hydratedEditorMemoId,
    markdownSource,
    memo,
    notebookName: notebookOptions.find((notebook) => notebook.id === memo?.notebookId)?.name ?? "",
    onDocumentActionConsumed,
    onSaveAsTemplate,
    tagsText,
    title,
    useMarkdownSourceEditor,
    useMobilePlainTextEditor,
  });

  const handleCopyMemoId = useCallback(async () => {
    if (!memo || isLocalMemoId(memo.id)) {
      return;
    }
    const copied = await copyTextToClipboard(memo.id);
    setMemoIdCopyNotice({ status: copied ? "copied" : "error", id: memo.id });
    window.setTimeout(() => setMemoIdCopyNotice(null), copied ? 2200 : 3000);
  }, [memo]);

  const [saveCopyState, setSaveCopyState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // The sharer decides whether this note may be kept as a personal copy; the
  // server reports the decision through the share access payload.
  const canSaveCopy = sharedAccess?.allowCopy !== false;
  const handleSaveSharedCopy = useCallback(async () => {
    const currentMemo = memoRef.current;
    if (!currentMemo || !onSaveSharedCopy || !canSaveCopy) return;
    setSaveCopyState("saving");
    try {
      const saved = await onSaveSharedCopy(currentMemo);
      setSaveCopyState("saved");
      window.setTimeout(() => setSaveCopyState("idle"), 2600);
      void saved;
    } catch {
      setSaveCopyState("error");
      window.setTimeout(() => setSaveCopyState("idle"), 3200);
    }
  }, [canSaveCopy, onSaveSharedCopy]);

  useEffect(() => {
    const persistBeforeSuspend = () => {
      persistEditorScrollRef.current();
      if (canSaveCopy && hasUnsavedChangesRef.current) {
        void persistCurrentDraft(title, tagsText, getMobilePlainTextValue());
      }
    };
    const persistWhenHidden = () => {
      if (document.visibilityState === "hidden") {
        persistBeforeSuspend();
      }
    };

    window.addEventListener("pagehide", persistBeforeSuspend);
    document.addEventListener("visibilitychange", persistWhenHidden);
    const stopHibernatePrepare = window.edgeeverDesktop?.onHibernatePrepare?.(async () => {
      persistEditorScrollRef.current();
      // Realtime body edits bypass the normal dirty flag and still need a snapshot,
      // but shared-note recovery copies must honor the sharer's copy policy.
      if (canSaveCopy && (hasUnsavedChangesRef.current || collabRealtimeBoundRef.current)) {
        await persistCurrentDraft(title, tagsText, getMobilePlainTextValue());
      }
    });

    return () => {
      window.removeEventListener("pagehide", persistBeforeSuspend);
      document.removeEventListener("visibilitychange", persistWhenHidden);
      stopHibernatePrepare?.();
    };
  }, [canSaveCopy, getMobilePlainTextValue, persistCurrentDraft, tagsText, title]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const currentMemo = memoRef.current;
      const contentJson = getCurrentContentJson();
      const realtime = collabRealtimeBoundRef.current;

      if (!currentMemo || !contentJson || hydratedMemoIdRef.current !== currentMemo.id) {
        throw new Error("No memo selected");
      }

      if (currentMemo.isDeleted) {
        throw new Error("Deleted memos are read-only");
      }

      const snapshot = currentSnapshot();
      if (!snapshot) {
        throw new Error("Editor is not ready");
      }

      // Realtime mode: the CRDT room owns the body, so this save carries
      // metadata only (title/tags), straight through the API. No edit
      // session and no revision binding — the merged body converges through
      // the socket instead of the optimistic-lock path.
      if (realtime) {
        const { memo: savedMemo } = await api.updateMemo(currentMemo.id, {
          title,
          tags: parseTagsText(tagsText),
        });
        return { memo: savedMemo, snapshot, queued: false };
      }

      // Local saves can queue immediately; synchronization obtains the server edit session.
      const editSession = editSessionRef.current ?? createLocalEditSession(currentMemo);

      const payload: MemoUpdateSyncPayload = {
        memoId: currentMemo.id,
        expectedRevision: currentMemo.revision,
        expectedContentHash: currentMemo.contentHash,
        editSessionId: editSession.id,
        title,
        contentJson,
        contentMarkdown: useMarkdownSourceEditor ? markdownSource : undefined,
        tags: parseTagsText(tagsText),
      };
      persistEmergencyDraft({
        memoId: currentMemo.id,
        expectedRevision: currentMemo.revision,
        title,
        tagsText,
        contentJson,
        updatedAt: new Date().toISOString(),
      });
      const { memo: localMemo } = await repository.updateMemo(currentMemo, payload);
      return { memo: localMemo, snapshot, queued: true };
    },
    onMutate: () => {
      setStorageSaveError(false);
      setSaveState("saving");
    },
    onSuccess: async ({ memo: savedMemo, snapshot, queued }) => {
      setStorageSaveError(false);
      removeEmergencyDraft(savedMemo.id);
      memoRef.current = savedMemo;
      const currentEditSession = editSessionRef.current;
      if (currentEditSession) {
        editSessionRef.current = {
          ...currentEditSession,
          baseRevision: savedMemo.revision,
          baseContentHash: savedMemo.contentHash,
        };
      }

      if (useMobilePlainTextEditor && isEditorReady(editorRef.current)) {
        hydratingRef.current = true;
        try {
          editorRef.current.commands.setContent(savedMemo.contentJson);
        } catch (err) {
          console.error("Failed to update mobile editor contentJson, falling back to markdownToDoc:", err);
          editorRef.current.commands.setContent(markdownToDoc(savedMemo.contentMarkdown ?? ""));
        }
        window.setTimeout(() => {
          hydratingRef.current = false;
        }, 0);
      }

      await onSaved(savedMemo);

      // Realtime mode: content converges through the socket, so the snapshot
      // comparison below (which includes the live body) would never settle.
      // A metadata save only clears metadata dirtiness — and only when no
      // newer title/tags edit landed mid-save.
      if (collabRealtimeBoundRef.current) {
        const savedSnapshot = JSON.parse(snapshot) as { title?: string; tagsText?: string };
        if (title === (savedSnapshot.title ?? "") && tagsText === (savedSnapshot.tagsText ?? "")) {
          setHasUnsavedChanges(false);
        } else {
          persistCurrentDraft();
          setHasUnsavedChanges(true);
        }
        void localDb.drafts.delete(savedMemo.id).catch(() => undefined);
        setSaveConflictInfo(null);
        setSaveState(queued ? "queued" : "saved");
        if (!queued) {
          window.setTimeout(() => setSaveState("idle"), 1400);
        }
        return;
      }

      if (currentSnapshot() === snapshot) {
        setMobilePlainText(docToMarkdown(savedMemo.contentJson));
        setHasUnsavedChanges(false);
        void localDb.drafts.delete(savedMemo.id).catch(() => undefined);
        setSaveConflictInfo(null);
        setSaveState(queued ? "queued" : "saved");
        if (!queued) {
          window.setTimeout(() => setSaveState("idle"), 1400);
        }
        return;
      }

      persistCurrentDraft();
      setHasUnsavedChanges(true);
      setSaveConflictInfo(null);
      setSaveState("idle");
    },
    onError: async (error) => {
      const failure = classifyEditorSaveFailure(error);
      if (failure.kind === "storage") {
        setStorageSaveError(true);
        setSaveConflictInfo(null);
        setSaveState("error");
        return;
      }
      setStorageSaveError(false);

      if (failure.kind === "conflict") {
        setSaveConflictInfo(failure.conflict);
        setSaveState("conflict");
        return;
      }

      if (failure.kind === "queue") {
        await queueMemoUpdate(failure.payload);
        await localDb.drafts.put({
          memoId: failure.payload.memoId,
          title: failure.payload.title,
          tagsText: failure.tagsText,
          contentJson: failure.payload.contentJson,
          updatedAt: new Date().toISOString(),
        });
        removeEmergencyDraft(failure.payload.memoId);

        setHasUnsavedChanges(false);
        setSaveConflictInfo(null);
        setSaveState("queued");
        return;
      }

      setSaveConflictInfo(null);
      setSaveState("error");
    },
  });

  const handleMemoThemeChange = useCallback(
    (theme: string | null) => {
      const currentMemo = memoRef.current;
      if (!currentMemo) return;
      void repository.setMemoTheme(currentMemo.id, theme)
        .then(async ({ memo: updatedMemo }) => {
          memoRef.current = updatedMemo;
          await onSaved(updatedMemo);
        })
        .catch((error: unknown) => {
          console.error("Failed to save the note theme", error);
        });
    },
    [onSaved, repository]
  );

  const memoStatusMutation = useMutation({
    mutationFn: async (status: MemoStatus | null) => {
      const currentMemo = memoRef.current;
      if (!currentMemo || effectiveReadOnly || currentMemo.isDeleted) return null;
      return repository.setMemoStatus(currentMemo.id, status);
    },
    onSuccess: async (updatedMemo) => {
      if (!updatedMemo) return;
      if (memoRef.current?.id === updatedMemo.id) memoRef.current = updatedMemo;
      await onSaved(updatedMemo);
    },
  });

  const pluginEditorMemoId = memo?.id ?? null;
  useEffect(() => {
    if (!editor || !pluginEditorMemoId || effectiveReadOnly || hydratedEditorMemoId !== pluginEditorMemoId) {
      return;
    }

    const adapter: PluginEditorAdapter = {
      getSelection: () => {
        const { selection, doc } = editor.state;
        const context = getRichTextAiSelectionContext(doc, selection);
        return {
          noteId: pluginEditorMemoId,
          from: selection.from,
          to: selection.to,
          empty: selection.empty,
          text: doc.textBetween(selection.from, selection.to, "\n"),
          contentMarkdown: context?.contentMarkdown ?? "",
        };
      },
      getDocument: () => ({
        noteId: pluginEditorMemoId,
        contentMarkdown: isMarkdownMode
          ? markdownSource
          : docToMarkdown(editor.getJSON() as TiptapDoc),
        hasUnsavedChanges: hasUnsavedChanges || saveMutation.isPending,
      }),
      replaceDocument: (contentMarkdown) => {
        if (isMarkdownMode) setMarkdownSource(contentMarkdown);
        else editor.commands.setContent(markdownToDoc(contentMarkdown));
        markDirty();
      },
      insertEmbed: (embed) => {
        const attributes = {
          id: embed.id,
          pluginId: embed.pluginId,
          type: embed.type,
          resourceId: embed.resourceId,
          previewResourceId: embed.previewResourceId,
          title: embed.title,
          dataJson: JSON.stringify(embed.data),
        };
        if (isMarkdownMode) {
          setMarkdownSource((current) => `${current.trimEnd()}${current.trim() ? "\n\n" : ""}${pluginEmbedToMarkdown(attributes)}\n`);
        } else {
          editor.chain().focus().insertContent({ type: PLUGIN_EMBED_NODE_TYPE, attrs: attributes }).run();
        }
        markDirty();
      },
      replaceSelection: (contentMarkdown) => {
        const { selection, doc } = editor.state;
        const context = getRichTextAiSelectionContext(doc, selection);
        const content = getRichTextAiSelectionReplacement(contentMarkdown, context?.isInline ?? true);
        editor.chain().focus().insertContentAt({ from: selection.from, to: selection.to }, content).run();
      },
      insertAtCursor: (contentMarkdown) => {
        const content = getRichTextAiSelectionReplacement(contentMarkdown, true);
        editor.chain().focus().insertContent(content).run();
      },
    };
    return pluginHost.setEditorAdapter(adapter);
  }, [editor, effectiveReadOnly, hasUnsavedChanges, hydratedEditorMemoId, isMarkdownMode, markdownSource, markDirty, pluginEditorMemoId, pluginHost, saveMutation.isPending]);
  // useMutation returns a new result object on every render. Depending on the
  // whole object makes autosave timers restart during unrelated renders and
  // can starve a recovered draft indefinitely. These members are stable (or
  // primitive) and are safe effect dependencies.
  const mutateSave = saveMutation.mutate;
  const mutateSaveAsync = saveMutation.mutateAsync;
  const saveMutationPending = saveMutation.isPending;
  const saveMutationPendingRef = useRef(saveMutationPending);
  saveMutationPendingRef.current = saveMutationPending;

  const updateSnapshotRef = useRef(currentSnapshot);
  updateSnapshotRef.current = currentSnapshot;
  const updateConflictRef = useRef(false);
  updateConflictRef.current = saveState === "conflict";
  // Read live refs after every await, and never turn a conflicted draft into a
  // fresh queue write just because the user asked for a page refresh.
  useEffect(() => registerEditorUpdateFlush(async () => {
    persistEditorScrollRef.current();
    await flushEditorForSafeUpdate({
      isSaving: () => saveMutationPendingRef.current,
      isConflict: () => updateConflictRef.current,
      hasChanges: () => hasUnsavedChangesRef.current,
      isRealtime: () => collabRealtimeBoundRef.current,
      save: mutateSaveAsync,
    });
  }, () => updateSnapshotRef.current()), [mutateSaveAsync]);

  const editorShortcutBlocked = Boolean(
    historyOpen ||
      tasksOpen ||
      shareOpen ||
      aiAssistantOpen ||
      systemInfoOpen ||
      mobileNotebookSheetOpen ||
      noteLinkPickerOpen ||
      externalLinkDialogOpen ||
      resourceDialog ||
      imagePreview
  );

  useEffect(() => {
    if (handledAiAssistantOpenTokenRef.current === aiAssistantOpenToken) return;
    handledAiAssistantOpenTokenRef.current = aiAssistantOpenToken;
    if (editorShortcutBlocked || effectiveReadOnly || !memoRef.current) return;
    openAiAssistant();
  }, [aiAssistantOpenToken, editorShortcutBlocked, effectiveReadOnly, openAiAssistant]);

  useEffect(() => {
    if (handledReadingProtectionToggleTokenRef.current === readingProtectionToggleToken) return;
    handledReadingProtectionToggleTokenRef.current = readingProtectionToggleToken;
    if (editorShortcutBlocked || isMobileViewport || editModeLocked || !memoRef.current) return;
    toggleDesktopReadingProtection();
  }, [editModeLocked, editorShortcutBlocked, isMobileViewport, readingProtectionToggleToken, toggleDesktopReadingProtection]);

  useEffect(() => {
    if (handledEditorModeToggleTokenRef.current === editorModeToggleToken) {
      return;
    }

    handledEditorModeToggleTokenRef.current = editorModeToggleToken;
    // Markdown source mode rewrites the whole document through setContent,
    // which would clobber concurrent remote edits while realtime is bound.
    if (editorShortcutBlocked || useMobilePlainTextEditor || collabRealtimeBound) {
      return;
    }

    handleMarkdownModeChange();
  }, [editorModeToggleToken, collabRealtimeBound, editorShortcutBlocked, handleMarkdownModeChange, useMobilePlainTextEditor]);

  useEffect(() => {
    if (handledOutlineToggleTokenRef.current === outlineToggleToken) {
      return;
    }

    handledOutlineToggleTokenRef.current = outlineToggleToken;
    if (editorShortcutBlocked || isMobileViewport || useMobilePlainTextEditor || useMarkdownSourceEditor) {
      return;
    }

    toggleEditorOutline();
  }, [editorShortcutBlocked, isMobileViewport, outlineToggleToken, toggleEditorOutline, useMarkdownSourceEditor, useMobilePlainTextEditor]);

  useEffect(() => {
    if (handledSaveAndSyncTokenRef.current === saveAndSyncToken || saveMutationPending) {
      return;
    }

    handledSaveAndSyncTokenRef.current = saveAndSyncToken;
    if (
      editorShortcutBlocked ||
      effectiveReadOnly ||
      !memoRef.current ||
      !isEditorReady(editorRef.current) ||
      saveState === "conflict"
    ) {
      return;
    }

    void (async () => {
      try {
        await saveAndSyncEditor({
          hasUnsavedChanges: hasUnsavedChangesRef.current,
          save: mutateSaveAsync,
          sync: onSyncRequested,
        });
      } catch {
        // The save mutation owns its visible error/conflict state. Do not sync
        // after a failed save because the queue may not contain this snapshot.
      }
    })();
  }, [
    editorShortcutBlocked,
    effectiveReadOnly,
    mutateSaveAsync,
    onSyncRequested,
    saveAndSyncToken,
    saveMutationPending,
    saveState,
  ]);

  const replaceAttachmentLabel = useCallback((target: AttachmentMenuTarget, filename: string) => {
    const activeEditor = editorRef.current;
    if (!isEditorReady(activeEditor)) return;
    renameAttachmentAt(activeEditor, target, filename, t("editor.attachmentLabel", { filename }));
  }, [t]);

  const removeAttachmentLink = useCallback((target: AttachmentMenuTarget) => {
    const activeEditor = editorRef.current;
    if (!isEditorReady(activeEditor)) return;
    removeAttachmentAt(activeEditor, target);
  }, []);

  const getResourceActionFailure = useCallback((target: ResourceMenuTarget) =>
    target.kind === "image" ? t("editor.imageActions.failed") : t("editor.attachmentActions.failed"), [t]);

  const fetchResourceResponse = useCallback(async (target: ResourceMenuTarget) => {
    const response = target.url.startsWith("edgeever-resource:") || target.url.startsWith("edgeever-staged:")
      ? await fetch(target.url)
      : await api.getResourceResponse(target.url);
    if (!response.ok) throw new Error(response.statusText || getResourceActionFailure(target));
    return response;
  }, [getResourceActionFailure]);

  const downloadResourceDirectly = useCallback((target: ResourceMenuTarget) => {
    const anchor = document.createElement("a");
    anchor.href = toDesktopResourceDownloadUrl(target.url, target.filename);
    anchor.download = target.filename;
    anchor.click();
  }, []);

  const handleResourceDownload = useCallback(async (target: ResourceMenuTarget) => {
    hideResourceMenu();
    clearResourceActionError();
    downloadResourceDirectly(target);
  }, [clearResourceActionError, downloadResourceDirectly, hideResourceMenu]);

  // The in-editor preview zooms on wheel, so a native window (wheel = scroll,
  // Ctrl+wheel = zoom) is the escape hatch for reading tall screenshots.
  const handleResourceOpenInNewWindow = useCallback((target: ResourceMenuTarget) => {
    hideResourceMenu();
    clearResourceActionError();
    const url = target.url;
    if (typeof window !== "undefined" && window.edgeeverDesktop?.isAvailable) {
      window.open(url, "_blank");
      return;
    }
    const direct = /^(?:edgeever-resource:|edgeever-staged:|blob:|data:)/.test(url);
    if (!direct) {
      const officePreviewUrl = toOfficePreviewUrl(url, target.filename);
      if (officePreviewUrl) {
        // Open synchronously inside the click gesture so popup blockers allow it.
        window.open(officePreviewUrl, "_blank");
        return;
      }
      const mimeType = target.kind === "image" ? "image/*" : undefined;
      if (isInlineOpenableResource(mimeType, target.filename)) {
        // Open synchronously inside the click gesture so popup blockers allow it.
        window.open(toInlineResourceUrl(url), "_blank");
        return;
      }
      // Non-renderable types keep the download path instead of opening a blank tab.
      downloadResourceDirectly(target);
      return;
    }
    void (async () => {
      try {
        const response = await fetch(url);
        if (!response.ok) return;
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        window.open(objectUrl, "_blank");
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } catch {
        // ignore open failures
      }
    })();
  }, [clearResourceActionError, downloadResourceDirectly, hideResourceMenu]);

  const showResourceCopyNotice = useCallback((status: "copied" | "error") => {
    setResourceCopyNotice(status);
    if (resourceCopyNoticeTimerRef.current !== null) {
      window.clearTimeout(resourceCopyNoticeTimerRef.current);
    }
    resourceCopyNoticeTimerRef.current = window.setTimeout(() => {
      resourceCopyNoticeTimerRef.current = null;
      setResourceCopyNotice(null);
    }, status === "copied" ? 2200 : 3200);
  }, []);

  const handleResourceCopyImage = useCallback(async (target: ResourceMenuTarget) => {
    if (target.kind !== "image") return;
    hideResourceMenu();
    clearResourceActionError();
    try {
      const directUrl = /^(?:edgeever-resource:|edgeever-staged:|blob:|data:)/.test(target.url);
      const response = directUrl ? await fetch(target.url) : await api.getResourceResponse(target.url);
      if (!response.ok) throw new Error(response.statusText || getResourceActionFailure(target));
      const copied = await copyImageBlobToClipboard(await response.blob());
      if (!copied) throw new Error(t("editor.imageShare.copyFailed"));
      showResourceCopyNotice("copied");
    } catch (error) {
      console.warn("Failed to copy image to clipboard:", error);
      showResourceCopyNotice("error");
    }
  }, [clearResourceActionError, getResourceActionFailure, hideResourceMenu, showResourceCopyNotice, t]);

  const handleResourceSaveAs = useCallback(async (target: ResourceMenuTarget) => {
    hideResourceMenu();
    clearResourceActionError();
    try {
      const savePicker = (window as Window & {
        showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{
          createWritable: () => Promise<WritableStream<Uint8Array>>;
        }>;
      }).showSaveFilePicker;

      if (!savePicker) {
        downloadResourceDirectly(target);
        return;
      }

      const handle = await savePicker.call(window, { suggestedName: target.filename });
      const response = await fetchResourceResponse(target);
      if (!response.body) throw new Error(getResourceActionFailure(target));
      const writable = await handle.createWritable();
      await response.body.pipeTo(writable);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      failResourceAction(error instanceof Error ? error.message : getResourceActionFailure(target));
    }
  }, [clearResourceActionError, downloadResourceDirectly, failResourceAction, fetchResourceResponse, getResourceActionFailure, hideResourceMenu]);

  const openResourceDialog = useCallback((action: ResourceDialogState["action"], target: ResourceMenuTarget) => {
    openResourceActionDialog(action, target);
  }, [openResourceActionDialog]);

  const handleResourceRename = useCallback(async () => {
    const target = resourceDialog?.action === "rename" ? resourceDialog.target : null;
    const filename = resourceFilename.trim();
    if (!target?.resourceId || !filename || resourceActionPending) return;

    startResourceAction();
    try {
      const result = await repository.renameResource(target.resourceId, filename);
      const nextFilename = result.resource.filename || filename;
      if (target.kind === "image") {
        target.updateAttributes({ alt: nextFilename, title: nextFilename });
      } else {
        replaceAttachmentLabel(target, nextFilename);
      }
      await queryClient.invalidateQueries({ queryKey: ["resources"] });
      completeResourceAction();
    } catch (error) {
      failResourceAction(error instanceof Error ? error.message : getResourceActionFailure(target));
    }
  }, [completeResourceAction, failResourceAction, getResourceActionFailure, queryClient, replaceAttachmentLabel, repository, resourceActionPending, resourceDialog, resourceFilename, startResourceAction]);

  const handleResourceDelete = useCallback(async () => {
    const target = resourceDialog?.action === "delete" ? resourceDialog.target : null;
    if (!target || resourceActionPending) return;

    startResourceAction();
    try {
      if (target.kind === "image" && target.url.startsWith("edgeever-staged://") && window.edgeeverDesktop) {
        const stagedUrl = new URL(target.url);
        const stagedId = decodeURIComponent(stagedUrl.hostname || stagedUrl.pathname.replace(/^\//, ""));
        if (stagedId) await window.edgeeverDesktop.removeStagedResource(stagedId);
      } else if (target.resourceId && !target.resourceId.startsWith("local_resource_")) {
        await repository.deleteResource(target.resourceId);
        await queryClient.invalidateQueries({ queryKey: ["resources"] });
      }
      if (target.kind === "image") {
        target.deleteNode();
      } else {
        removeAttachmentLink(target);
      }
      completeResourceAction();
    } catch (error) {
      failResourceAction(error instanceof Error ? error.message : getResourceActionFailure(target));
    }
  }, [completeResourceAction, failResourceAction, getResourceActionFailure, queryClient, removeAttachmentLink, repository, resourceActionPending, resourceDialog, startResourceAction]);

  const clearMobileEditorTimers = useCallback(() => {
    if (mobileDraftTimerRef.current !== null) {
      window.clearTimeout(mobileDraftTimerRef.current);
      mobileDraftTimerRef.current = null;
    }

    if (mobileSaveTimerRef.current !== null) {
      window.clearTimeout(mobileSaveTimerRef.current);
      mobileSaveTimerRef.current = null;
    }
  }, []);

  const markMobilePlainTextDirty = useCallback(() => {
    const currentMemo = memoRef.current;
    if (hydratingRef.current || currentMemo?.isDeleted) {
      return;
    }

    if (!hasUnsavedChangesRef.current) {
      setHasUnsavedChanges(true);
      setSaveState((current) => (current === "conflict" ? current : "idle"));
    } else if (saveState === "saved" || saveState === "error") {
      setSaveState("idle");
    }

    if (mobileDraftTimerRef.current !== null) {
      window.clearTimeout(mobileDraftTimerRef.current);
    }
    mobileDraftTimerRef.current = window.setTimeout(() => {
      mobileDraftTimerRef.current = null;
      persistCurrentDraft(title, tagsText, getMobilePlainTextValue());
    }, MOBILE_DRAFT_PERSIST_DELAY_MS);

    if (mobileSaveTimerRef.current !== null) {
      window.clearTimeout(mobileSaveTimerRef.current);
    }
    mobileSaveTimerRef.current = window.setTimeout(() => {
      mobileSaveTimerRef.current = null;
      if (
        !memoRef.current ||
        memoRef.current.isDeleted ||
        !hasUnsavedChangesRef.current ||
        saveMutationPending ||
        saveState === "conflict" ||
        saveState === "error"
      ) {
        return;
      }

      mutateSave();
    }, EDITOR_LOCAL_SAVE_DELAY_MS);
  }, [getMobilePlainTextValue, mutateSave, persistCurrentDraft, saveMutationPending, saveState, tagsText, title]);

  useEffect(() => {
    if (!useMobilePlainTextEditor) {
      return;
    }

    const plainTextElement = mobileTextAreaRef.current;
    if (!plainTextElement) {
      return;
    }

    const handleNativeInput = () => markMobilePlainTextDirty();
    plainTextElement.addEventListener("input", handleNativeInput);

    return () => {
      plainTextElement.removeEventListener("input", handleNativeInput);
    };
  }, [markMobilePlainTextDirty, useMobilePlainTextEditor]);

  useEffect(() => () => clearMobileEditorTimers(), [clearMobileEditorTimers]);

  useEffect(() => {
    if (!useMobilePlainTextEditor) {
      clearMobileEditorTimers();
    }
  }, [clearMobileEditorTimers, useMobilePlainTextEditor]);

  useEffect(() => {
    if (
      !memo ||
      memo.isDeleted ||
      effectiveReadOnly ||
      useMobilePlainTextEditor ||
      !editor ||
      !hasUnsavedChanges ||
      saveMutationPending ||
      saveState === "conflict" ||
      saveState === "error"
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      mutateSave();
    }, EDITOR_LOCAL_SAVE_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [dirtyVersion, editor, effectiveReadOnly, hasUnsavedChanges, memo, mutateSave, saveMutationPending, saveState, useMobilePlainTextEditor]);

  const getLocalDraftMarkdown = useCallback(() => {
    if (useMobilePlainTextEditor) {
      return getMobilePlainTextValue();
    }
    if (useMarkdownSourceEditor) {
      return markdownSource;
    }
    const contentJson = getCurrentContentJson();
    if (contentJson) {
      return docToMarkdown(contentJson);
    }
    return memo?.contentMarkdown ?? "";
  }, [
    getCurrentContentJson,
    getMobilePlainTextValue,
    markdownSource,
    memo?.contentMarkdown,
    useMarkdownSourceEditor,
    useMobilePlainTextEditor,
  ]);

  const adoptCloudMemo = useCallback(async () => {
    const currentMemo = memoRef.current;
    if (!currentMemo) {
      return;
    }

    const { memo: remoteMemo } = await repository.adoptCloudMemo(currentMemo.id);
    await onSaved(remoteMemo);

    setHasUnsavedChanges(false);
    setSaveConflictInfo(null);
    setSaveState("idle");

    const nextTitle = getEditableMemoTitle(remoteMemo.title);
    const nextTagsText = remoteMemo.tags.join(", ");
    const nextContent = resolveMemoContentDoc(remoteMemo.contentJson, remoteMemo.contentMarkdown);
    const nextMarkdown = remoteMemo.contentMarkdown || docToMarkdown(nextContent);

    memoRef.current = remoteMemo;
    editSessionRef.current = null;
    hydratedMemoIdRef.current = remoteMemo.id;
    setHydratedEditorMemoId(remoteMemo.id);
    editingMemoIdRef.current = remoteMemo.id;
    appliedEditorSourceKeyRef.current = `memo:${remoteMemo.id}:${remoteMemo.revision}:${remoteMemo.updatedAt}:${remoteMemo.contentHash}:${nextTitle}:${nextTagsText}:${nextMarkdown}`;

    setTitle(nextTitle);
    setTagsText(nextTagsText);
    setMobilePlainText(nextMarkdown);
    hydrateMarkdownSource(remoteMemo.id, nextContent, nextMarkdown, { force: true });
    setMobilePlainTextElementValue(mobileTextAreaRef.current, nextMarkdown);

    const currentEditor = editorRef.current;
    if (isEditorReady(currentEditor)) {
      hydratingRef.current = true;
      try {
        currentEditor.commands.setContent(nextContent);
      } catch (err) {
        console.error("Failed to apply cloud memo after conflict resolve:", err);
        currentEditor.commands.setContent(markdownToDoc(nextMarkdown));
      }
      window.setTimeout(() => {
        hydratingRef.current = false;
      }, 0);
      publishEditorDocument(currentEditor, remoteMemo.id);
    }

    if (requiresLocalEditSession(remoteMemo)) {
      editSessionRef.current = createLocalEditSession(remoteMemo);
    } else {
      void api.createMemoEditSession(remoteMemo.id).then((response) => {
        if (editingMemoIdRef.current !== remoteMemo.id) return;
        editSessionRef.current = response.editSession;
      }).catch(() => {
        if (editingMemoIdRef.current !== remoteMemo.id) return;
        editSessionRef.current = createLocalEditSession(remoteMemo);
      });
    }

    await queryClient.invalidateQueries({ queryKey: ["memo", remoteMemo.id] });
  }, [hydrateMarkdownSource, onSaved, queryClient, repository]);

  // A conscious overwrite after a conflict: refresh the local edit session
  // against the remote revision, then save the local draft again.
  const forceOverwriteAfterConflict = useCallback(async () => {
    const currentMemo = memoRef.current;
    if (!currentMemo) return;
    try {
      const remote = await api.getMemo(currentMemo.id);
      const fresh = remote.memo;
      memoRef.current = fresh;
      editSessionRef.current = null;
      const session = await api.createMemoEditSession(fresh.id);
      editSessionRef.current = session.editSession;
      setSaveConflictInfo(null);
      setSaveState("idle");
      markDirty();
      setHasUnsavedChanges(true);
      // Re-arm the autosave path against the fresh revision.
      window.setTimeout(() => saveMutation.mutate(), 0);
    } catch {
      setSaveState("error");
    }
  }, [markDirty, saveMutation, setHasUnsavedChanges, setSaveConflictInfo, setSaveState]);

  const {
    conflictActionMessage,
    conflictActionPending,
    handleAdoptCloudAndReload,
    handleCopyLocalDraft,
    handleUploadLocalVersion,
    saveConflictReason,
  } = useEditorSaveConflictActions({
    adoptCloudMemo,
    getLocalDraftMarkdown,
    saveConflictInfo,
    saveState,
    tagsText,
    title,
    uploadLocalVersion: forceOverwriteAfterConflict,
  });

  // --- Yuque-style collaboration presence (shared notes only) ---
  // The heartbeat keeps running until the realtime session goes live, so the
  // peer badge never blinks during connect and reconnect windows.
  const collabEnabled = isGroupSharedNote && Boolean(sharedAccess?.canEdit) && !memo?.isDeleted && !syncPaused;
  const { peers: collabPeers } = useCollabPresence({
    memoId: collabEnabled && !collabRealtimeLive ? memo?.id ?? null : null,
    enabled: collabEnabled && !collabRealtimeLive,
  });
  const collabPeerNames = collabRealtimeLive && collabRealtimePeers.length > 0
    ? collabRealtimePeers.map((peer) => peer.name)
    : collabPeers
      .filter((peer) => !peer.isSelf)
      .map((peer) => peer.displayName || peer.actorId);
  const collabConflictPeerNames = collabPeerNames.length > 0 ? collabPeerNames : [t("collab.someone")];
  const [collabConflict, setCollabConflict] = useState<CollabConflictInfo | null>(null);
  const [collabCopiedMine, setCollabCopiedMine] = useState(false);

  // Surface collaborative conflicts through the Yuque-style bar instead of
  // the generic conflict UI. Personal notes keep the existing behaviour.
  useEffect(() => {
    if (saveState === "conflict" && isGroupSharedNote && saveConflictInfo) {
      setCollabConflict({
        currentRevision: null,
        occurredAt: Date.now(),
      });
    }
    if (saveState !== "conflict") {
      // Keep the bar when the user queued a follow-up; clear on recovery.
    }
  }, [isGroupSharedNote, saveConflictInfo, saveState]);

  if (isSelectionMode) {
    return (
      <div className="flex h-full min-w-0 flex-col bg-card">
        {selectionActionBar}
      </div>
    );
  }

  if (isLoading && !memo) {
    return (
      <div className="flex h-full min-w-0 flex-col bg-card">
        <EmptyEditorHeader />
        {selectionActionBar}
        <div className="min-h-0 flex-1">
          <LoadingSurface label={t("editor.loading")} variant="editor" className="h-full" />
        </div>
      </div>
    );
  }

  if (!memo) {
    return (
      <div className="flex h-full min-w-0 flex-col bg-card">
        <EmptyEditorHeader />
        {selectionActionBar}
        <div className="flex min-h-0 flex-1 items-center justify-center px-8 text-center">
          <div>
            <Sparkles className="mx-auto mb-3 h-8 w-8 text-slate-300 animate-pulse" />
            <div className="text-sm font-medium text-slate-400">{t("editor.emptySelection")}</div>
          </div>
        </div>
      </div>
    );
  }

  const { saveLabel: baseSaveLabel, saveStateClassName: baseSaveStateClassName } = getEditorSaveChrome({
    hasUnsavedChanges,
    saveState,
    t,
  });

  // Realtime mode reports socket sync instead of save state: when the pill
  // says synced, the body has already converged through the CRDT room.
  // (collabRealtimeBound already excludes the unavailable status.)
  const collabSyncing = collabRealtimeBound && collabSessionStatus !== "live";
  const saveLabel = collabRealtimeBound
    ? collabSessionStatus === "live"
      ? t("collab.synced")
      : t("collab.syncing")
    : baseSaveLabel;
  const saveStateClassName = collabRealtimeBound
    ? "bg-emerald-50 text-emerald-700"
    : baseSaveStateClassName;

  const imageUploadLabel =
    imageUploadState === "error"
      ? t("editor.uploadState.failed")
      : imageUploadState === "compressing"
        ? t("editor.uploadState.compressing")
        : imageUploadState === "uploading"
          ? t("editor.uploadState.uploading")
          : null;

  const mobileStatusLabel = imageUploadLabel ?? saveLabel;
  const mobileStatusClassName =
    imageUploadState === "error"
      ? "bg-rose-50 text-rose-700"
      : imageUploadState !== "idle"
        ? "bg-emerald-50 text-emerald-700"
        : saveStateClassName;

  const updatedLabel = formatDateTime(memo.updatedAt);
  const currentMarkdownForAi = getCurrentMarkdownForAi();

  const mobileDoneDisabled =
    saveMutation.isPending ||
    notebookUpdatePending ||
    imageUploadState === "compressing" ||
    imageUploadState === "uploading";
  const appendMobilePlainText = (nextText: string) => {
    const currentText = getMobilePlainTextValue();
    const nextValue = `${currentText}${currentText ? "\n" : ""}${nextText}`;
    setMobilePlainText(nextValue);
    setMobilePlainTextElementValue(mobileTextAreaRef.current, nextValue);
    markMobilePlainTextDirty();
    window.requestAnimationFrame(() => focusMobileInputTarget());
  };

  const handleMobilePromptInput = () => {
    const nextText = window.prompt(t("editor.typeInput"));
    if (!nextText) {
      focusMobileInputTarget();
      return;
    }

    appendMobilePlainText(nextText);
  };

  const handleMobileClipboardInput = async () => {
    try {
      const nextText = await navigator.clipboard?.readText();
      if (!nextText?.trim()) {
        focusMobileInputTarget();
        return;
      }

      appendMobilePlainText(nextText);
    } catch {
      window.alert(t("editor.clipboardReadFailed"));
      focusMobileInputTarget();
    }
  };

  const updateMemoNotebook = (notebookId: string, sourceMemo: MemoDetail = memoRef.current ?? memo) => {
    if (effectiveReadOnly || notebookId === sourceMemo.notebookId || notebookUpdatePending) {
      setMobileNotebookSheetOpen(false);
      return;
    }

    setNotebookUpdatePending(true);
    setSaveState("saving");

    void api
      .updateMemo(sourceMemo.id, {
        expectedRevision: sourceMemo.revision,
        notebookId,
      })
      .then(async (data) => {
        memoRef.current = data.memo;
        await onSaved(data.memo);
        setSaveState("saved");
        window.setTimeout(() => setSaveState("idle"), 1200);
      })
      .catch(() => setSaveState("error"))
      .finally(() => {
        setNotebookUpdatePending(false);
        setMobileNotebookSheetOpen(false);
      });
  };

  const handleNotebookChange = (notebookId: string) => {
    if (!hasUnsavedChanges || saveMutation.isPending) {
      updateMemoNotebook(notebookId);
      return;
    }

    saveMutation.mutate(undefined, {
      onSuccess: ({ memo: savedMemo }) => updateMemoNotebook(notebookId, savedMemo),
    });
  };

  const handleMobileBack = () => {
    if (readOnly || !editor || !hasUnsavedChanges) {
      onMobileDefaultEditConsumed();
      onBackToList();
      return;
    }

    saveMutation.mutate(undefined, {
      onSuccess: () => {
        onMobileDefaultEditConsumed();
        onBackToList();
      },
      onError: (error) => {
        if (shouldLeaveEditorAfterSaveError(error)) {
          onMobileDefaultEditConsumed();
          onBackToList();
        }
      },
    });
  };

  const handleMobileDone = () => {
    if (readOnly || !editor || !hasUnsavedChanges) {
      onMobileDefaultEditConsumed();
      setIsMobileEditing(false);
      setMobileToolbarOpen(false);
      return;
    }

    saveMutation.mutate(undefined, {
      onSuccess: () => {
        onMobileDefaultEditConsumed();
        setIsMobileEditing(false);
        setMobileToolbarOpen(false);
      },
      onError: (error) => {
        if (shouldLeaveEditorAfterSaveError(error)) {
          onMobileDefaultEditConsumed();
          setIsMobileEditing(false);
          setMobileToolbarOpen(false);
        }
      },
    });
  };

  const resourceMenuLabels = {
    copy: t("editor.resourceActions.copy"),
    download: t("editor.resourceActions.download"),
    saveAs: t("editor.resourceActions.saveAs"),
    openInNewWindow: t("editor.resourceActions.openInNewWindow"),
    rename: t("editor.resourceActions.rename"),
    delete: t("editor.resourceActions.delete"),
    unavailable: t("editor.resourceActions.unavailable"),
    reload: t("editor.reloadImage"),
  };
  const canRenameResource = (target: ResourceMenuTarget) => Boolean(
    target.resourceId &&
    !target.resourceId.startsWith("local_resource_") &&
    editor?.isEditable &&
    !effectiveReadOnly
  );
  const canDeleteResource = (target: ResourceMenuTarget) => Boolean(
    editor?.isEditable &&
    !effectiveReadOnly &&
    (target.kind === "image" || (
      target.resourceId && !target.resourceId.startsWith("local_resource_")
    ))
  );
  const resourceDialogLabels = resourceDialog?.target.kind === "image"
    ? {
        renameTitle: t("editor.imageActions.renameTitle"),
        renameDescription: t("editor.imageActions.renameDescription"),
        filenameLabel: t("editor.imageActions.filenameLabel"),
        deleteTitle: t("editor.imageActions.deleteTitle"),
        deleteDescription: t("editor.imageActions.deleteDescription"),
      }
    : {
        renameTitle: t("editor.attachmentActions.renameTitle"),
        renameDescription: t("editor.attachmentActions.renameDescription"),
        filenameLabel: t("editor.attachmentActions.filenameLabel"),
        deleteTitle: t("editor.attachmentActions.deleteTitle"),
        deleteDescription: t("editor.attachmentActions.deleteDescription"),
      };

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      {selectionActionBar}
      <ExternalLinkDialog
        open={externalLinkDialogOpen}
        onOpenChange={setExternalLinkDialogOpen}
        initialHref={externalLinkDraft.href}
        initialText={externalLinkDraft.text}
        showTextField={externalLinkDraft.showTextField}
        canRemove={externalLinkDraft.canRemove}
        onApply={applyExternalLink}
        onRemove={removeExternalLink}
      />
      <VideoEmbedDialog
        open={videoEmbedDialogOpen}
        onOpenChange={setVideoEmbedDialogOpen}
        onConfirm={(url, title) => {
          if (!isEditorReady(editor) || effectiveReadOnly || useMarkdownSourceEditor || useMobilePlainTextEditor) return;
          editor
            .chain()
            .focus()
            .insertContent({
              type: "edgeeverVideoEmbed",
              attrs: { url, title, start: 0 },
            })
            .run();
        }}
      />
      <MathFormulaDialog
        open={mathFormulaOpen}
        draft={mathFormulaDraft}
        onOpenChange={setMathFormulaOpen}
        onApply={(draft) => {
          if (!isEditorReady(editor) || effectiveReadOnly) return;
          const stored = mathFormulaDraftRef.current;
          applyMathFormula(editor, {
            ...draft,
            from: stored?.from ?? draft.from,
            to: stored?.to ?? draft.to,
            pos: stored?.pos ?? draft.pos,
          });
          editor.chain().focus(stored?.from ?? draft.from ?? null, { scrollIntoView: true }).run();
        }}
        onRemove={
          mathFormulaDraft && typeof mathFormulaDraft.pos === "number"
            ? () => {
              if (!isEditorReady(editor) || effectiveReadOnly) return;
              const stored = mathFormulaDraftRef.current;
              const pos = stored?.pos ?? mathFormulaDraft.pos;
              if (typeof pos !== "number") return;
              deleteMathFormula(editor, { kind: stored?.kind ?? mathFormulaDraft.kind, pos });
              editor.chain().focus(pos, { scrollIntoView: true }).run();
            }
            : undefined
        }
      />
      {noteLinkPickerOpen && (
        <EditorNoteLinkPicker
          query={noteLinkQuery}
          isLoading={noteLinkResultsQuery.isLoading}
          memos={noteLinkResultsQuery.data?.memos ?? []}
          currentMemoId={memo.id}
          onQueryChange={setNoteLinkQuery}
          onClose={() => setNoteLinkPickerOpen(false)}
          onInsert={insertMemoLink}
        />
      )}
      <header className="shrink-0 border-b border-slate-200 bg-card">
        <div className={MEMO_EDITOR_TOP_ROW_CLASS_NAME}>
          <MemoEditorTopRowLeading
            desktopFocusMode={desktopFocusMode}
            updatedLabel={updatedLabel}
            onToggleDesktopFocusMode={onToggleDesktopFocusMode}
            mobileBackButton={(
              <Button
                className="lg:hidden"
                size="icon"
                variant="ghost"
                title={hasUnsavedChanges && !readOnly ? t("editor.saveAndBack") : t("editor.backToList")}
                aria-label={hasUnsavedChanges && !readOnly ? t("editor.saveAndBack") : t("editor.backToList")}
                disabled={mobileDoneDisabled}
                onClick={handleMobileBack}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
            )}
          />

          <div className="flex shrink-0 items-center gap-1">
            {!isMobileViewport && !readOnly ? (
              <IconTooltip label={sharedReadOnly ? t("editor.readOnlyPreviewLocked") : t("editor.noteModeAria")}>
                <ToggleGroup
                  aria-label={t("editor.noteModeAria")}
                  className="hidden h-8 shrink-0 overflow-hidden rounded-md border border-border bg-card sm:flex"
                  type="single"
                  value={previewModeActive ? "preview" : "edit"}
                  onValueChange={(value) => {
                    if (value === "edit") setDesktopPreviewMode(false);
                    else if (value === "preview") setDesktopPreviewMode(true);
                  }}
                >
                  <ToggleGroupItem
                    aria-label={t("editor.editMode")}
                    className="gap-1 rounded-none border-0"
                    disabled={editModeLocked}
                    size="sm"
                    value="edit"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>{t("editor.editMode")}</span>
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    aria-label={t("editor.previewMode")}
                    className="gap-1 rounded-none border-0 border-l border-border"
                    size="sm"
                    value="preview"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>{t("editor.previewMode")}</span>
                  </ToggleGroupItem>
                </ToggleGroup>
              </IconTooltip>
            ) : null}
            {isMemoShared && (
              <button
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-emerald-50 px-2 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200 transition-colors hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                type="button"
                title={t("sharing.manage")}
                aria-label={t("sharing.manage")}
                disabled={effectiveReadOnly}
                onClick={() => setShareOpen(true)}
              >
                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{t("sharing.active")}</span>
              </button>
            )}
            <span
              className="hidden whitespace-nowrap px-1.5 text-xs tabular-nums text-slate-400 sm:inline-flex"
              title={t("editor.characterCount", { count: characterCount })}
            >
              {t("editor.characterCount", { count: characterCount })}
            </span>
            {imageUploadState !== "idle" && (
              <span
                className={cn(
                  "hidden rounded-md px-2 py-1 text-xs font-medium md:inline-flex",
                  imageUploadState === "error"
                    ? "bg-rose-50 text-rose-700"
                    : "bg-emerald-50 text-emerald-700"
                )}
              >
                {imageUploadState === "error"
                  ? t("editor.uploadState.fileFailed")
                  : imageUploadState === "compressing"
                    ? t("editor.uploadState.imageCompressing")
                    : t("editor.uploadState.fileUploading")}
              </span>
            )}
            <m.span
              key={`${saveState}-${String(hasUnsavedChanges)}`}
              className={cn("hidden items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium sm:inline-flex", saveStateClassName)}
              role="status"
              aria-live="polite"
              title={saveConflictReason ?? undefined}
              aria-label={saveState === "conflict" && saveConflictReason ? `${saveLabel}. ${saveConflictReason}` : undefined}
              {...statusSettleMotion}
            >
              {saveState === "saving" || collabSyncing ? (
                <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : saveState === "error" || saveState === "conflict" || saveState === "queued" ? (
                <CircleAlert className="h-3 w-3" aria-hidden="true" />
              ) : hasUnsavedChanges ? (
                <Pencil className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Check className="h-3 w-3" aria-hidden="true" />
              )}
              {saveLabel}
            </m.span>
            <m.span
              key={`${imageUploadState}-${saveState}-${String(hasUnsavedChanges)}`}
              className={cn("inline-flex max-w-[5.5rem] truncate rounded-full px-2 py-1 text-[11px] font-medium sm:hidden", mobileStatusClassName)}
              role="status"
              aria-live="polite"
              title={saveConflictReason ?? undefined}
              aria-label={saveState === "conflict" && saveConflictReason ? `${saveLabel}. ${saveConflictReason}` : undefined}
              {...statusSettleMotion}
            >
              {mobileStatusLabel}
            </m.span>
            {mobileEditingActive && !readOnly && (
              <button
                className="inline-flex h-8 items-center justify-center rounded-full bg-slate-950 px-3 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 sm:hidden"
                type="button"
                disabled={mobileDoneDisabled}
                onClick={handleMobileDone}
              >
                {saveMutation.isPending ? t("editor.saveState.saving") : t("editor.done")}
              </button>
            )}
            <input
              ref={fileInputRef}
              className="hidden"
              type="file"
              multiple
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                insertResourceFiles(files);
              }}
            />
            {mobileEditingActive && !readOnly && !useMobilePlainTextEditor && (
              <Button
                className="sm:hidden"
                size="icon"
                variant="ghost"
                title={t("editor.uploadAttachment")}
                aria-label={t("editor.uploadAttachment")}
                disabled={mobileDoneDisabled || effectiveReadOnly}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip className="h-4 w-4" />
              </Button>
            )}
            {mobileEditingActive && !readOnly && (
              <Button
                className="sm:hidden"
                size="icon"
                variant={mobileToolbarOpen ? "soft" : "ghost"}
                title={mobileToolbarOpen ? t("editor.collapseFormat") : t("editor.format")}
                aria-label={mobileToolbarOpen ? t("editor.collapseFormat") : t("editor.format")}
                aria-pressed={mobileToolbarOpen}
                disabled={effectiveReadOnly}
                onClick={() => setMobileToolbarOpen((open) => !open)}
              >
                <Type className="h-4 w-4" />
              </Button>
            )}
            <MemoEditorHeaderActions
              moreButtonClassName={cn(!mobileEditingActive && !readOnly && "hidden sm:inline-flex")}
              moreMenuClassName="w-44 rounded-md"
              onOpenExecutionCenter={onOpenExecutionCenter}
              onSearch={() => openNoteSearch()}
              onSystemInfoOpenChange={setSystemInfoOpen}
              textNoteActions={(
                <>
                  {!effectiveReadOnly && (
                    <IconTooltip label={`${t("aiAssistant.open")} (${formatShortcutBinding(shortcutSettings.openAiAssistant)})`}>
                      <Button className="hidden h-8 w-8 text-emerald-600 transition-colors hover:bg-emerald-50 hover:text-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-300 sm:inline-flex" size="icon" variant="ghost" aria-label={t("aiAssistant.open")} onClick={openAiAssistant}>
                        <Sparkles className="h-5 w-5" strokeWidth={2.25} />
                      </Button>
                    </IconTooltip>
                  )}
                  {!isMobileViewport && !useMobilePlainTextEditor && !useMarkdownSourceEditor && (
                    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            className={cn(
                              "hidden h-8 w-8 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-slate-300 xl:inline-flex",
                              phonePreviewOpen && "bg-emerald-50 text-emerald-800 hover:bg-emerald-50 hover:text-emerald-900",
                            )}
                            size="icon"
                            variant="ghost"
                            aria-label={phonePreviewOpen ? t("editor.hidePhonePreview") : t("editor.showPhonePreview")}
                            aria-pressed={phonePreviewOpen || undefined}
                            onClick={() => handlePhonePreviewChange(!phonePreviewOpen)}
                          >
                            <PhonePreviewGlyph className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="bottom">
                          {phonePreviewOpen ? t("editor.hidePhonePreview") : t("editor.showPhonePreview")}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                  <TooltipProvider delayDuration={0} skipDelayDuration={0}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          className={cn(
                            "hidden h-8 w-8 text-slate-500 transition-all hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-slate-300 min-[1600px]:inline-flex",
                            wechatCopyState === "copying" && "bg-slate-100 text-slate-700",
                            wechatCopyState === "copied" && "bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100",
                            wechatCopyState === "error" && "bg-rose-100 text-rose-700 ring-1 ring-rose-200 hover:bg-rose-100"
                          )}
                          size="icon"
                          variant="ghost"
                          aria-label={t("editor.copyToWeChat")}
                          onClick={() => void handleCopyToWeChat()}
                          disabled={!editor || useMobilePlainTextEditor || wechatCopyState === "copying"}
                        >
                          {wechatCopyState === "copying" ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" />
                          ) : wechatCopyState === "copied" ? (
                            <Check className="h-5 w-5" strokeWidth={2.75} />
                          ) : wechatCopyState === "error" ? (
                            <CircleAlert className="h-5 w-5" strokeWidth={2.25} />
                          ) : (
                            <WeChatIcon className="h-5 w-5" />
                          )}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">
                        {t(wechatCopyState === "copying" ? "editor.copyingToWeChat" : wechatCopyState === "copied" ? "editor.copiedToWeChat" : wechatCopyState === "error" ? "editor.copyToWeChatFailed" : "editor.copyToWeChat")}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </>
              )}
              textNoteMenuItems={(
                <>
                  <ArithmeticHintsMenuItem
                    checked={arithmeticHintsEnabled}
                    onCheckedChange={setArithmeticHintsEnabled}
                  />
                  {!effectiveReadOnly && (
                    <DropdownMenuItem
                      className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-emerald-700 hover:bg-emerald-50 cursor-pointer outline-none"
                      onClick={openAiAssistant}
                    >
                      <Sparkles className="h-4 w-4 text-emerald-600" />
                      {t("aiAssistant.title")}
                    </DropdownMenuItem>
                  )}
                </>
              )}
              moreMenuItems={(
                <>
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  disabled={isLocalMemoId(memo.id)}
                  onClick={() => void handleCopyMemoId()}
                >
                  <Copy className="h-4 w-4 text-slate-500" />
                  {t(isLocalMemoId(memo.id) ? "editor.copyNoteIdAfterSync" : "editor.copyNoteId")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={openNoteReplace}
                  disabled={effectiveReadOnly}
                >
                  <ReplaceAll className="h-4 w-4 text-slate-500" />
                  {t("editor.replaceCurrentMemo")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={() => {
                    setHistoryOpen(true);
                  }}
                >
                  <History className="h-4 w-4 text-slate-500" />
                  {t("editor.versionHistory")}
                </DropdownMenuItem>
                {!effectiveReadOnly && (
                  <DropdownMenuItem
                    className={cn(
                      "flex h-9 w-full items-center gap-2 px-3 text-left text-sm hover:bg-slate-50 cursor-pointer outline-none",
                      isMemoShared ? "bg-emerald-50 text-emerald-800" : "text-slate-700",
                    )}
                    disabled={isLocalMemoId(memo.id)}
                    onClick={() => setShareOpen(true)}
                  >
                    <Share2 className={cn("h-4 w-4", isMemoShared ? "text-emerald-600" : "text-slate-500")} />
                    {t(isLocalMemoId(memo.id) ? "sharing.afterSync" : isMemoShared ? "sharing.manage" : "sharing.action")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={handleExportMarkdown}
                >
                  <FileDown className="h-4 w-4 text-slate-500" />
                  {t("editor.exportMarkdown")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={() => void handleExportHtml()}
                >
                  <FileCode2 className="h-4 w-4 text-slate-500" />
                  {t("editor.exportHtml")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={() => handleExportPdf()}
                >
                  <Printer className="h-4 w-4 text-slate-500" />
                  {t("editor.exportPdf")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                  onClick={handleOpenImageShare}
                >
                  <ImageIcon className="h-4 w-4 text-slate-500" />
                  {t("editor.imageShare.action")}
                </DropdownMenuItem>
                {isTrashView ? (
                  <>
                    <DropdownMenuItem
                      className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                      onClick={() => void onRestored(memo.id)}
                    >
                      <RotateCcw className="h-4 w-4 text-slate-500" />
                      {t("editor.restoreMemo")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
                    <DropdownMenuItem
                      className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-rose-700 hover:bg-rose-50 cursor-pointer outline-none"
                      onClick={() => void onPermanentDeleted(memo.id)}
                    >
                      <Trash2 className="h-4 w-4 text-slate-500" />
                      {t("editor.deleteForever")}
                    </DropdownMenuItem>
                  </>
                ) : !effectiveReadOnly ? (
                  <>
                    <DropdownMenuItem
                      className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                      onClick={handleSaveAsTemplate}
                    >
                      <Pencil className="h-4 w-4 text-slate-500" />
                      {t("templates.saveAsTemplate")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
                    <DropdownMenuItem
                      className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-rose-700 hover:bg-rose-50 cursor-pointer outline-none"
                      onClick={() => void onDeleted(memo.id)}
                    >
                      <Trash2 className="h-4 w-4 text-slate-500" />
                      {t("editor.deleteMemo")}
                    </DropdownMenuItem>
                  </>
                ) : null}
                </>
              )}
            />
          </div>
        </div>

        {collabConflict && memo ? (
          <CollabConflictBar
            peerNames={collabConflictPeerNames}
            onCopyMine={() => {
              void navigator.clipboard?.writeText(getLocalDraftMarkdown()).then(() => {
                setCollabCopiedMine(true);
                window.setTimeout(() => setCollabCopiedMine(false), 2000);
              }).catch(() => undefined);
            }}
            onLoadLatest={async () => {
              setCollabConflict(null);
              await handleAdoptCloudAndReload();
            }}
            onOverwrite={async () => {
              setCollabConflict(null);
              await forceOverwriteAfterConflict();
            }}
          />
        ) : null}
        {memo?.snapshot ? (
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-600"
            role="status"
          >
            <CloudOff className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1">
              {t("editor.offlineSnapshot", { group: memo.snapshot.groupName ?? t("collab.someone") })}
            </span>
          </div>
        ) : null}
        {isGroupSharedNote ? (
          <div
            className={cn(
              "flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs",
              sharedReadOnly
                ? "border-amber-200 bg-amber-50/70 text-amber-900"
                : "border-emerald-200 bg-emerald-50/70 text-emerald-900",
            )}
            role="status"
          >
            <UsersRound className={cn("h-4 w-4 shrink-0", sharedReadOnly ? "text-amber-600" : "text-emerald-600")} />
            <span className="min-w-0 flex-1">
              {sharedAccess?.groupName
                ? t("editor.groupSharedNote", { group: sharedAccess.groupName })
                : t("editor.groupSharedNoteNoGroup")}
            </span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full border bg-card px-2 py-0.5 text-[11px] font-medium",
                sharedReadOnly
                  ? "border-amber-200 text-amber-800"
                  : "border-emerald-200 text-emerald-800",
              )}
            >
              {sharedReadOnly ? <Lock className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
              {t(sharedReadOnly ? "editor.groupSharedReadOnly" : "editor.groupSharedEditable")}
            </span>
            <CollabPresenceBadge peerNames={collabPeerNames} />
            {canSaveCopy ? (
              <Button
                className="h-7 shrink-0 px-2 text-xs"
                disabled={saveCopyState === "saving" || saveCopyState === "saved"}
                size="sm"
                variant="outline"
                onClick={() => void handleSaveSharedCopy()}
              >
                {saveCopyState === "saving" ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : saveCopyState === "saved" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {t(
                  saveCopyState === "saved"
                    ? "editor.saveSharedCopyDone"
                    : saveCopyState === "error"
                      ? "editor.saveSharedCopyFailed"
                      : "editor.saveSharedCopy",
                )}
              </Button>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-slate-500">
                <Lock className="h-3 w-3" />
                {t("editor.saveSharedCopyBlocked")}
              </span>
            )}
          </div>
        ) : null}

        <div className={cn(
          MEMO_EDITOR_TITLE_REGION_CLASS_NAME,
          (desktopFocusMode || editorContentAlignment === "center") && "mx-auto max-w-[960px]"
        )}>
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
            <MemoTitleInput
              value={title}
              readOnly={effectiveReadOnly}
              onValueChange={(nextTitle) => {
                setTitle(nextTitle);
                persistCurrentDraft(nextTitle, tagsText, getMobilePlainTextValue());
                markDirty();
              }}
              placeholder={t("common.untitledMemo")}
            />
            </div>
            <MemoStatusBadge status={memo.status} />
          </div>
          <MemoEditorMetadataRow
            contentMarkdown={currentMarkdownForAi}
            disabled={effectiveReadOnly}
            mobileNotebookPickerOpen={mobileNotebookSheetOpen}
            notebookOptions={notebookOptions}
            notebookUpdatePending={notebookUpdatePending || saveMutation.isPending}
            repository={repository}
            selectedNotebookId={memo.notebookId}
            tagsText={tagsText}
            title={title}
            onMobileNotebookPickerOpenChange={setMobileNotebookSheetOpen}
            onNotebookChange={handleNotebookChange}
            onRevealNotebook={
              !isTrashView
              && !memo.isDeleted
              && notebooks.some((notebook) => notebook.id === memo.notebookId)
                ? onRevealNotebook
                : undefined
            }
            onTagsChange={(nextTagsText) => {
              setTagsText(nextTagsText);
              persistCurrentDraft(title, nextTagsText, getMobilePlainTextValue());
              markDirty();
            }}
          />
        </div>
        {noteSearchOpen || (contentSearchQuery.trim() && !useMarkdownSourceEditor && !useMobilePlainTextEditor) ? (
          <EditorNoteSearchBar
            navigationOnly={!noteSearchOpen}
            onOpenSearch={openNoteSearch}
            inputRef={noteSearchInputRef}
            query={noteSearchQuery}
            replacement={noteSearchReplacement}
            replaceOpen={noteSearchReplaceOpen}
            readOnly={effectiveReadOnly}
            matchCount={noteSearchMatches.length}
            matchLabel={noteSearchMatchLabel}
            onQueryChange={setNoteSearchQuery}
            onReplacementChange={setNoteSearchReplacement}
            onMoveMatch={moveNoteSearchMatch}
            onReplaceAll={replaceAllNoteSearchMatches}
            onClose={closeNoteSearch}
          />
        ) : null}
        <div className="flex justify-end border-t px-4 py-1">
          <Button ref={tasksTriggerRef} type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-emerald-700 dark:text-emerald-400" aria-haspopup="dialog" aria-expanded={tasksOpen} disabled={hydratedEditorMemoId !== memo.id} onClick={() => { taskNavigatingRef.current = false; setTasksOpen(true); }}>
            <ListChecks className="h-4 w-4" />{t("memoTasks.inNote")}
          </Button>
        </div>
        <MemoTasksDialog key={memo.id} open={tasksOpen} onOpenChange={open => { if (open) taskNavigatingRef.current = false; setTasksOpen(open); }} memoTitle={title || t("common.untitledMemo")} tasks={noteTasks} readOnly={effectiveReadOnly} onMark={changeNoteTaskMark} onNavigate={navigateNoteTask} triggerRef={tasksTriggerRef} navigatingRef={taskNavigatingRef} />
        {!effectiveReadOnly && (!isMobileViewport || (mobileToolbarOpen && !useMobilePlainTextEditor)) && (
          <EditorToolbar
            editor={editor}
            readOnly={effectiveReadOnly}
            markdownMode={useMarkdownSourceEditor}
            onMarkdownModeChange={collabRealtimeBound ? undefined : handleMarkdownModeChange}
            markdownModeShortcut={shortcutSettings.toggleEditorMode}
            onPickAttachment={() => fileInputRef.current?.click()}
            onPickExternalLink={openExternalLinkDialog}
            externalLinkActive={externalLinkActive}
            onPickNoteLink={() => setNoteLinkPickerOpen(true)}
            onInsertHandwritingCanvas={() => {
              if (!editor || editor.isDestroyed) return;
              editor.chain().focus().insertContent({
                type: HANDWRITING_CANVAS_NODE_TYPE,
                attrs: createHandwritingCanvasAttributes(),
              }).run();
            }}
            onPickMathFormula={() => openMathFormula()}
            memoTheme={effectiveReadOnly ? undefined : memoEditorTheme}
            onMemoThemeChange={effectiveReadOnly ? undefined : handleMemoThemeChange}
            memoStatus={memo.status}
            onMemoStatusChange={effectiveReadOnly ? undefined : memoStatusMutation.mutateAsync}
            canToggleAllTasks={Boolean(editor && summarizeTaskCollapse(editor.state.doc).total > 0)}
            onToggleAllTasks={() => {
              if (!editor || editor.isDestroyed) return;
              editor.commands.command(({ state, dispatch }) => toggleAllTaskItemsCollapsed(state, dispatch));
            }}
            toggleAllTasksLabel={editor && summarizeTaskCollapse(editor.state.doc).allCollapsed
              ? t("editorToolbar.expandAllTasks")
              : t("editorToolbar.collapseAllTasks")}
            allTasksCollapsed={Boolean(editor && summarizeTaskCollapse(editor.state.doc).allCollapsed)}
            canToggleAllHeadings={Boolean(editor && resolveCollapsibleHeadingPositions(editor.state.doc).length > 0)}
            onToggleAllHeadings={() => {
              if (!editor || editor.isDestroyed) return;
              editor.commands.command(({ state, dispatch }) => toggleAllHeadingsCollapsed(state, dispatch));
            }}
            toggleAllHeadingsLabel={editor && resolveCollapsibleHeadingPositions(editor.state.doc)
              .every((pos) => getCollapsedHeadingPositions(editor.state).includes(pos))
              ? t("editorToolbar.expandAllHeadings")
              : t("editorToolbar.collapseAllHeadings")}
            allHeadingsCollapsed={Boolean(editor && resolveCollapsibleHeadingPositions(editor.state.doc).length > 0
              && resolveCollapsibleHeadingPositions(editor.state.doc)
                .every((pos) => getCollapsedHeadingPositions(editor.state).includes(pos)))}
          />
        )}
        <EditorSaveRecoveryBanner
          saveState={saveState}
          conflictReason={saveConflictReason}
          storageSaveError={storageSaveError}
          savePending={saveMutationPending}
          actionPending={conflictActionPending}
          actionMessage={conflictActionMessage}
          onAdoptCloud={handleAdoptCloudAndReload}
          onUploadLocal={handleUploadLocalVersion}
          canUploadLocal={saveConflictInfo?.code !== "memo_not_found"}
          onCopyDraft={handleCopyLocalDraft}
          onRetry={mutateSave}
        />
      </header>

      {/* The outline column sits beside the article scroller (not inside it)
       * so the outline keeps its own fixed height and independent scroll. */}
      <div className="flex min-h-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1">
      <div
        ref={setEditorScrollContainerRef}
        data-handwriting-host="true"
        data-editor-theme={isNamedEditorTheme(resolvedEditorTheme) ? resolvedEditorTheme : "custom"}
        data-paper-theme={isPaperEditorTheme(resolvedEditorTheme) ? "true" : undefined}
        data-theme-bg-image={!isNamedEditorTheme(resolvedEditorTheme) && customEditorTheme.backgroundImage ? "true" : undefined}
        data-publish-surface={isMobileViewport ? "phone" : "desktop"}
        style={{
          ...(isPaperEditorTheme(resolvedEditorTheme)
            ? publishEditorCssVars(
                resolvedEditorTheme,
                resolvePaperEditorTheme(resolvedEditorTheme)?.palette ?? "emerald",
                isMobileViewport ? "phone" : "desktop",
              )
            : {
                "--editor-body-font-size": `${MEMO_CONTENT_STYLE.body.fontSize}px`,
                 "--editor-body-line-height": defaultLineHeight,
                "--editor-paragraph-spacing": `${MEMO_CONTENT_STYLE.body.paragraphSpacing}px`,
              }),
          "--memo-content-divider-spacing": `${MEMO_CONTENT_STYLE.divider.marginVertical}px`,
          ...(!isNamedEditorTheme(resolvedEditorTheme)
            ? {
                "--editor-theme-light-bg": customEditorTheme.light.background,
                "--editor-theme-light-text": customEditorTheme.light.text,
                "--editor-theme-light-muted": customEditorTheme.light.muted,
                "--editor-theme-light-heading": customEditorTheme.light.heading,
                "--editor-theme-light-accent": customEditorTheme.light.accent,
                "--editor-theme-light-soft": customEditorTheme.light.soft,
                "--editor-theme-light-code-bg": customEditorTheme.light.codeBackground,
                "--editor-theme-light-border": customEditorTheme.light.border,
                "--editor-theme-dark-bg": customEditorTheme.dark.background,
                "--editor-theme-dark-text": customEditorTheme.dark.text,
                "--editor-theme-dark-muted": customEditorTheme.dark.muted,
                "--editor-theme-dark-heading": customEditorTheme.dark.heading,
                "--editor-theme-dark-accent": customEditorTheme.dark.accent,
                "--editor-theme-dark-soft": customEditorTheme.dark.soft,
                "--editor-theme-dark-code-bg": customEditorTheme.dark.codeBackground,
                "--editor-theme-dark-border": customEditorTheme.dark.border,
              }
            : {}),
          ...(!isNamedEditorTheme(resolvedEditorTheme) && customEditorTheme.backgroundImage
            ? buildBackgroundImageVars(customEditorTheme.backgroundImage)
            : {}),
        } as CSSProperties}
        className={cn(
          "edgeever-editor relative min-h-0 min-w-0 flex-1 bg-card",
          useMobilePlainTextEditor
            ? "overflow-visible"
            : useMarkdownSourceEditor
              // Source mode: fill the pane and scroll inside the textarea (not a 300px card).
              ? "flex flex-col overflow-hidden"
              : "overflow-y-auto lg:[scrollbar-gutter:stable_both-edges]"
        )}
      >
        {!isNamedEditorTheme(resolvedEditorTheme) && customEditorTheme.customCss && (
            <style
              data-theme-custom-css
              data-original-css={customEditorTheme.customCss}
              dangerouslySetInnerHTML={{ __html: sanitizeAndScopeCss(customEditorTheme.customCss) }}
            />
          )}
        <div
          data-handwriting-wrapper="true"
          onClickCapture={
            !useMobilePlainTextEditor && !useMarkdownSourceEditor
              ? handleEditorClickCapture
              : undefined
          }
          className={cn(
            "flex gap-8 transition-all duration-200",
            useMarkdownSourceEditor
              ? "h-full min-h-0 flex-1 items-stretch px-0 py-0"
              : "min-h-full items-start px-4 py-2 sm:px-7 lg:px-10",
            desktopFocusMode
              ? "mx-auto w-full max-w-[1400px] justify-center"
              : editorContentAlignment === "center"
                ? "w-full justify-center"
                : "w-full justify-start"
          )}
        >
          <div
            data-handwriting-wrapper="true"
            className={cn(
              // Keep the outline toggle from animating the article's max-width
              // at the same time as the outline column changes width.
              "min-w-0 flex-1",
              useMarkdownSourceEditor && "flex h-full min-h-0 flex-col",
              desktopFocusMode
                ? "max-w-[960px]"
                : "max-w-none"
            )}
            style={
              !desktopFocusMode && !useMarkdownSourceEditor
                ? {
                    maxWidth: editorOutlineCollapsed
                      ? EDITOR_CONTENT_MAX_WIDTH_COLLAPSED
                      : EDITOR_CONTENT_MAX_WIDTH,
                  }
                : undefined
            }
          >
            {useMobilePlainTextEditor ? (
              <>
                <textarea
                  ref={(element) => {
                    mobileTextAreaRef.current = element;
                  }}
                  defaultValue={mobilePlainText}
                  autoCapitalize="sentences"
                  autoComplete="on"
                  autoCorrect="on"
                  enterKeyHint="enter"
                  inputMode="text"
                  name="memo-body"
                  spellCheck
                  data-edgeever-mobile-editor="plain-textarea"
                  aria-label={t("editor.noteBodyAria")}
                  className="block min-h-[60dvh] w-full resize-none border border-slate-200 bg-card px-6 py-4 pr-32 text-base leading-7 text-slate-950 outline-none placeholder:text-slate-400 sm:px-10"
                  placeholder={t("editor.placeholder")}
                  style={{ WebkitUserSelect: "text", userSelect: "text", caretColor: "auto" }}
                />
                <div className="absolute right-3 top-3 flex gap-2">
                  <button
                    className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm font-semibold text-emerald-800 shadow-sm"
                    type="button"
                    onClick={() => void handleMobileClipboardInput()}
                  >
                      {t("editor.paste")}
                  </button>
                  <button
                    className="rounded-full border border-slate-200 bg-card px-3 py-1.5 text-sm font-semibold text-slate-700 shadow-sm"
                    type="button"
                    onClick={handleMobilePromptInput}
                  >
                      {t("editor.typeInput")}
                  </button>
                </div>
              </>
            ) : useMarkdownSourceEditor ? (
              <div className="relative min-h-0 flex-1">
                <Suspense fallback={<div className="h-full w-full" />}>
                  <MarkdownSourceEditor
                    ref={markdownSourceEditorRef}
                    value={markdownSource}
                    onChange={handleMarkdownSourceChange}
                    themeName={markdownTheme}
                    readOnly={effectiveReadOnly}
                    placeholder={`# ${t("editor.placeholder")}`}
                    ariaLabel={t("editor.markdownSourceAria")}
                    onSlashCommandTrigger={() => {
                      openAiAssistant();
                    }}
                    onLinkShortcut={openExternalLinkDialog}
                    className="absolute inset-0 h-full w-full"
                  />
                </Suspense>
              </div>
            ) : (
              <div
                className="relative"
                onMouseOver={handleEditorMouseOver}
                onMouseOut={handleEditorMouseOut}
                onFocusCapture={handleEditorFocusCapture}
                onBlurCapture={handleEditorBlurCapture}
              >
                <BubbleMenu
                  editor={editor}
                  shouldShow={aiBubbleMenu.shouldShow}
                  options={aiBubbleMenu.options}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="solid"
                    className="shadow-lg"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={openAiAssistant}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t("aiAssistant.openForSelection")}
                  </Button>
                </BubbleMenu>
                {!isMobileViewport && !effectiveReadOnly && isEditorReady(editor) ? (
                  <EditorBlockDragHandle editor={editor} />
                ) : null}
                <ContextMenu>
                  <ContextMenuTrigger
                    asChild
                    disabled={useNativeEditorContextMenu}
                    // Radix disables the iOS callout even on a disabled trigger.
                    style={useNativeEditorContextMenu ? { WebkitTouchCallout: "default" } : undefined}
                    onContextMenuCapture={handleEditorContextMenuCapture}
                  >
                    <div className="contents">
                      <EditorContent editor={editor} />
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent
                    className="max-h-[min(26rem,70vh)] w-64 overflow-y-auto"
                    ref={(el) => alignContextMenuToPoint(el, editorContextMenuPointRef.current)}
                  >
                    {!effectiveReadOnly && (
                      <ContextMenuItem
                        disabled={!editor || editor.state.selection.empty}
                        onSelect={() => {
                          if (!editor) return;
                          void copySelectionWithFormat(editor);
                          editor.commands.deleteSelection();
                        }}
                      >
                        <Scissors className="mr-2 h-4 w-4" />
                        {t("editorToolbar.cut")}
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem
                      disabled={!editor || editor.state.selection.empty}
                      onSelect={() => editor && void copySelectionWithFormat(editor)}
                    >
                      <Copy className="mr-2 h-4 w-4" />
                      {t("editorToolbar.copy")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!editor || editor.state.selection.empty}
                      onSelect={() => editor && void copySelectionAsPlainText(editor)}
                    >
                      <ClipboardCopy className="mr-2 h-4 w-4" />
                      {t("editorToolbar.copyPlainText")}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={!editor || editor.state.selection.empty}
                      onSelect={() => editor && void copySelectionAsPlainText(editor, "singleLine")}
                    >
                      <ClipboardType className="mr-2 h-4 w-4" />
                      {t("editorToolbar.copyPlainTextSingleLine")}
                    </ContextMenuItem>
                    {!effectiveReadOnly && (
                      <>
                        <ContextMenuSeparator />
                        <ContextMenuItem
                          onSelect={() => {
                            if (!editor) return;
                            editor.commands.focus();
                            document.execCommand("paste");
                          }}
                        >
                          <ClipboardPaste className="mr-2 h-4 w-4" />
                          {t("editorToolbar.paste")}
                        </ContextMenuItem>
                        <ContextMenuItem
                          onSelect={() => editor && void pasteClipboardAsPlainText(editor)}
                        >
                          <ClipboardPaste className="mr-2 h-4 w-4" />
                          {t("editorToolbar.pastePlainText")}
                        </ContextMenuItem>
                      </>
                    )}
                    {!effectiveReadOnly && editor && (
                      <>
                        <ContextMenuSeparator />
                        <EditorBlockTransformMenu editor={editor} context />
                      </>
                    )}
                    <ContextMenuSeparator />
                    <EditorParagraphFormatItems editor={editor} readOnly={effectiveReadOnly} context />
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => editor?.chain().focus().undo().run()}>{t("editorToolbar.undo")}</ContextMenuItem>
                    <ContextMenuItem onSelect={() => editor?.chain().focus().redo().run()}>{t("editorToolbar.redo")}</ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              </div>
            )}
          </div>
        </div>
      </div>
      {!isMobileViewport && !useMobilePlainTextEditor && !useMarkdownSourceEditor && phonePreviewOpen && (
        <EditorPhonePreview
          editor={editor}
          documentKey={memo?.id}
          documentState={editorDocumentState}
          title={getEditableMemoTitle(memo?.title)}
          scrollContainer={editorScrollContainer}
          onScrollerChange={setPhonePreviewScroller}
          editorTheme={resolvedEditorTheme}
        />
      )}
      {!useMobilePlainTextEditor && !useMarkdownSourceEditor && (
        <ScrollToEdgeButtons
          scrollContainer={editorScrollContainer}
          contentKey={memo?.id}
          className="absolute bottom-5 right-5 z-10 max-sm:bottom-[calc(5rem+env(safe-area-inset-bottom))] max-sm:right-4"
        />
      )}
      {isMobileViewport && !useMobilePlainTextEditor && !useMarkdownSourceEditor && (
        <MobileOutlineSheet
          editor={editor}
          scrollContainer={editorScrollContainer}
          documentKey={memo?.id}
          documentState={editorDocumentState}
          className="bottom-20"
        />
      )}
      </div>
      {!isMobileViewport && !useMobilePlainTextEditor && !useMarkdownSourceEditor && (
        <EditorOutline
          editor={editor}
          scrollContainer={editorScrollContainer}
          previewContainer={phonePreviewOpen && phonePreviewStageVisible ? phonePreviewScroller : null}
          collapsed={editorOutlineCollapsed}
          documentKey={memo?.id}
          documentState={editorDocumentState}
          shortcutLabel={formatShortcutBinding(shortcutSettings.toggleOutline)}
          docked
          onCollapsedChange={handleEditorOutlineCollapsedChange}
        />
      )}
      </div>

      {noteLinkHintPosition && (
        <NoteLinkInteractionHint
          label={t("noteLinkPicker.openHint", { modifier: noteLinkModifier })}
          position={noteLinkHintPosition}
        />
      )}

      <ImageViewer
        closeLabel={t("editor.closeImagePreview")}
        open={imagePreview}
        viewerLabel={t("editor.imageViewer")}
        zoomInLabel={t("editor.imageZoomIn")}
        zoomOutLabel={t("editor.imageZoomOut")}
        previousLabel={t("editor.imagePrevious")}
        nextLabel={t("editor.imageNext")}
        onClose={() => setImagePreview(null)}
      />

      {imageContextMenu && typeof document !== "undefined" ? createPortal(
        <div style={{ position: "fixed", left: imageContextMenu.point.x, top: imageContextMenu.point.y, zIndex: 100 }}>
          <DropdownMenu
            modal={false}
            open={true}
            onOpenChange={(open) => { if (!open) setImageContextMenu(null); }}
          >
            <DropdownMenuTrigger asChild>
              <span className="sr-only" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              ref={(el) => alignContextMenuToPoint(el, imageContextMenu.point)}
              align="start"
              className="w-52 max-h-[min(26rem,70vh)] overflow-y-auto bg-card border border-slate-200 rounded-md py-1 shadow-md duration-0 data-[state=open]:animate-none data-[state=closed]:animate-none"
              data-image-actions-menu
              onCloseAutoFocus={(event) => event.preventDefault()}
              // ProseMirror refocuses the editor after a right click on a leaf
              // node (selectClickedLeaf), which would otherwise dismiss this
              // menu immediately; keep it open until a real click closes it.
              onFocusOutside={(event) => event.preventDefault()}
            >
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  void handleResourceCopyImage(target);
                }}
              >
                <Copy className="h-4 w-4" />
                {resourceMenuLabels.copy}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  target.reloadImage();
                }}
              >
                <RefreshCw className="h-4 w-4" />
                {resourceMenuLabels.reload}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  void handleResourceDownload(target);
                }}
              >
                <FileDown className="h-4 w-4" />
                {resourceMenuLabels.download}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  handleResourceOpenInNewWindow(target);
                }}
              >
                <ExternalLinkIcon className="h-3.5 w-3.5" />
                {resourceMenuLabels.openInNewWindow}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  void handleResourceSaveAs(target);
                }}
              >
                <Save className="h-3.5 w-3.5" />
                {resourceMenuLabels.saveAs}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                disabled={!canRenameResource(imageContextMenu.target)}
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  openResourceDialog("rename", target);
                }}
              >
                <Pencil className="h-4 w-4" />
                {resourceMenuLabels.rename}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-rose-600 hover:bg-rose-50 cursor-pointer outline-none"
                disabled={!canDeleteResource(imageContextMenu.target)}
                onClick={() => {
                  const target = imageContextMenu.target;
                  setImageContextMenu(null);
                  openResourceDialog("delete", target);
                }}
              >
                <Trash2 className="h-4 w-4" />
                {resourceMenuLabels.delete}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>,
        document.body,
      ) : null}

      {attachmentContextMenu && typeof document !== "undefined" ? createPortal(
        <div style={{ position: "fixed", left: attachmentContextMenu.point.x, top: attachmentContextMenu.point.y, zIndex: 100 }}>
          <DropdownMenu
            modal={false}
            open={true}
            onOpenChange={(open) => { if (!open) setAttachmentContextMenu(null); }}
          >
            <DropdownMenuTrigger asChild>
              <span className="sr-only" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              ref={(el) => alignContextMenuToPoint(el, attachmentContextMenu.point)}
              align="start"
              className="w-52 max-h-[min(26rem,70vh)] overflow-y-auto bg-card border border-slate-200 rounded-md py-1 shadow-md duration-0 data-[state=open]:animate-none data-[state=closed]:animate-none"
              data-attachment-actions-menu
              onCloseAutoFocus={(event) => event.preventDefault()}
              // ProseMirror refocuses the editor after a right click on a leaf
              // node (selectClickedLeaf), which would otherwise dismiss this
              // menu immediately; keep it open until a real click closes it.
              onFocusOutside={(event) => event.preventDefault()}
            >
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = attachmentContextMenu.target;
                  setAttachmentContextMenu(null);
                  void handleResourceDownload(target);
                }}
              >
                <FileDown className="h-4 w-4" />
                {resourceMenuLabels.download}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = attachmentContextMenu.target;
                  setAttachmentContextMenu(null);
                  handleResourceOpenInNewWindow(target);
                }}
              >
                <ExternalLinkIcon className="h-3.5 w-3.5" />
                {resourceMenuLabels.openInNewWindow}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                onClick={() => {
                  const target = attachmentContextMenu.target;
                  setAttachmentContextMenu(null);
                  void handleResourceSaveAs(target);
                }}
              >
                <Save className="h-3.5 w-3.5" />
                {resourceMenuLabels.saveAs}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 h-px bg-slate-100" />
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-slate-700 hover:bg-slate-50 cursor-pointer outline-none"
                disabled={!canRenameResource(attachmentContextMenu.target)}
                onClick={() => {
                  const target = attachmentContextMenu.target;
                  setAttachmentContextMenu(null);
                  openResourceDialog("rename", target);
                }}
              >
                <Pencil className="h-4 w-4" />
                {resourceMenuLabels.rename}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-sm text-rose-600 hover:bg-rose-50 cursor-pointer outline-none"
                disabled={!canDeleteResource(attachmentContextMenu.target)}
                onClick={() => {
                  const target = attachmentContextMenu.target;
                  setAttachmentContextMenu(null);
                  openResourceDialog("delete", target);
                }}
              >
                <Trash2 className="h-4 w-4" />
                {resourceMenuLabels.delete}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>,
        document.body,
      ) : null}

      {resourceMenuTarget && (
        <ResourceActionMenu
          target={resourceMenuTarget}
          canRename={canRenameResource(resourceMenuTarget)}
          canDelete={canDeleteResource(resourceMenuTarget)}
          labels={resourceMenuLabels}
          showCopy={resourceMenuTarget.kind === "image"}
          onCopy={() => void handleResourceCopyImage(resourceMenuTarget)}
          onDownload={() => void handleResourceDownload(resourceMenuTarget)}
          onSaveAs={() => void handleResourceSaveAs(resourceMenuTarget)}
          onRename={() => openResourceDialog("rename", resourceMenuTarget)}
          onDelete={() => openResourceDialog("delete", resourceMenuTarget)}
          onMouseEnter={cancelResourceMenuHide}
          onMouseLeave={scheduleResourceMenuHide}
        />
      )}

      <EditorResourceDialogs
        dialog={resourceDialog}
        labels={resourceDialogLabels}
        filename={resourceFilename}
        pending={resourceActionPending}
        error={resourceActionError}
        onFilenameChange={setResourceFilename}
        onClose={closeResourceDialog}
        onRename={handleResourceRename}
        onDelete={handleResourceDelete}
      />

      {memoIdCopyNotice && (
        <ClipboardCopyNotice status={memoIdCopyNotice.status}>
          {t(memoIdCopyNotice.status === "copied" ? "editor.noteIdCopied" : "editor.noteIdCopyFailed", { id: memoIdCopyNotice.id })}
        </ClipboardCopyNotice>
      )}

      {resourceCopyNotice && (
        <ClipboardCopyNotice status={resourceCopyNotice}>
          {t(resourceCopyNotice === "copied" ? "editor.imageShare.copied" : "editor.imageShare.copyFailed")}
        </ClipboardCopyNotice>
      )}

      {isMobileViewport && !mobileEditingActive && !readOnly && !sharedReadOnly && (
        <Button
          className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-30 h-12 w-12 rounded-full shadow-lg sm:hidden"
          size="icon"
          variant="solid"
          title={t("editor.editMemo")}
          aria-label={t("editor.editMemo")}
          onClick={() => {
            if (onRequestMobileNativeEdit) {
              onRequestMobileNativeEdit();
              return;
            }
            setIsMobileEditing(true);
            window.requestAnimationFrame(() => focusMobileInputTarget());
          }}
        >
          <Pencil className="h-5 w-5" />
        </Button>
      )}

      {historyOpen && (
        <RevisionHistoryDialog
          currentMarkdown={
            useMobilePlainTextEditor
              ? getMobilePlainTextValue()
              : isEditorReady(editor)
                ? docToMarkdown(editor.getJSON() as TiptapDoc)
                : memo.contentMarkdown
          }
          memo={memo}
          repository={repository}
          readOnly={effectiveReadOnly}
          remoteRestore={collabRealtimeBound}
          onClose={() => setHistoryOpen(false)}
          onRestored={async (restoredMemo) => {
            await localDb.drafts.delete(restoredMemo.id);
            setHasUnsavedChanges(false);
            await onSaved(restoredMemo);
            setHistoryOpen(false);
          }}
        />
      )}

      <AiAssistantDialog
        open={aiAssistantOpen}
        anchor={aiAssistantAnchor}
        title={title}
        contentMarkdown={currentMarkdownForAi}
        selectionMarkdown={aiSelection?.contentMarkdown}
        memoId={memo?.id}
        notebookId={memo?.notebookId}
        notebookTitle={notebookOptions.find((notebook) => notebook.id === memo?.notebookId)?.name}
        companionAvailable={companionAvailable}
        onOpenChange={handleAiAssistantOpenChange}
        onApply={applyAiDraft}
        onOpenPromptLibrary={onOpenAiPrompts}
        beforeCompanionApply={beforeCompanionApply}
        onCompanionNotesChanged={onCompanionNotesChanged}
        onOpenCompanionNote={onOpenCompanionNote}
      />

      <ShareMemoDialog memoId={memo.id} memoTitle={title} open={shareOpen} onOpenChange={setShareOpen} />

      {htmlExportSource && (
        <ExportNoteHtmlDialog
          onClose={() => setHtmlExportSource(null)}
          onExport={confirmHtmlExport}
        />
      )}

      {imageShareSource && (
        <ShareNoteImageDialog
          open={imageShareOpen}
          source={imageShareSource}
          onOpenChange={setImageShareOpen}
        />
      )}

    </div>
  );
};
