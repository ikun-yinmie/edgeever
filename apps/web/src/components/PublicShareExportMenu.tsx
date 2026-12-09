import type { Editor } from "@tiptap/react";
import type { PublicMemoShare } from "@edgeever/shared";
import { Download, FileCode2, FileText, ImageDown, LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { buildPublicShareExportContent } from "@/lib/public-share-export";
import { downloadMarkdownFile } from "@/lib/note-markdown-export";
import { openNotePrintPreview } from "@/lib/note-print";

const formats = [
  { id: "html", text: "HTML", label: "editor.exportHtml", icon: FileCode2, left: "50%", top: "18%" },
  { id: "pdf", text: "PDF", label: "editor.exportPdf", icon: FileText, left: "82%", top: "50%" },
  { id: "image", text: "PNG", label: "editor.exportPng", icon: ImageDown, left: "50%", top: "82%" },
  { id: "markdown", text: "MD", label: "editor.exportMarkdown", icon: FileText, left: "18%", top: "50%" },
] as const;
type ExportFormat = typeof formats[number]["id"];

export function PublicShareExportMenu({ share, token, editor }: { share: PublicMemoShare; token: string; editor: Editor | null }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const inFlight = useRef(false);

  const exportNote = async (format: ExportFormat) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const content = buildPublicShareExportContent(share, token, editor);
      const language = i18n.resolvedLanguage || i18n.language;
      const meta = {
        title: share.title?.trim() || t("common.untitledMemo"),
        fallbackTitle: t("common.untitledMemo"), tags: share.tags,
        updatedAt: new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(share.updatedAt)),
        language,
      };
      if (format === "markdown") {
        downloadMarkdownFile(content.markdown, meta.title, meta.fallbackTitle);
      } else if (format === "pdf") {
        // Keep window.open in the trusted activation, before any asynchronous work.
        const opened = openNotePrintPreview({
          ...meta, notebook: "", html: content.bodyHtml,
          labels: {
            close: t("editor.pdfExport.close"), error: t("editor.pdfExport.error"), hint: t("editor.pdfExport.hint"),
            preparing: t("editor.pdfExport.preparing"), print: t("editor.pdfExport.print"), ready: t("editor.pdfExport.ready"),
          },
        });
        if (!opened) throw new Error(t("editor.pdfExport.popupBlocked"));
      } else {
        const [{ NOTE_HTML_FULL_STYLES, NOTE_HTML_INTERACTION_SCRIPT }, html] = await Promise.all([
          import("@/lib/note-html-export-assets"), import("@/lib/note-html-export"),
        ]);
        let images;
        if (format === "html") {
          const result = await html.downloadNoteHtmlFile({
            ...meta, bodyHtml: content.bodyHtml, styles: NOTE_HTML_FULL_STYLES,
            interactionScript: NOTE_HTML_INTERACTION_SCRIPT, includeOutline: true, outlineLabel: t("editor.outline"),
            outlineLabels: {
              show: t("editor.showOutline"), hide: t("editor.hideOutline"), expandAll: t("editor.expandAllOutline"),
              collapseAll: t("editor.collapseAllOutline"), expandHeading: t("editor.expandOutlineHeading", { name: "{name}" }),
              collapseHeading: t("editor.collapseOutlineHeading", { name: "{name}" }),
            },
            interactionLabels: {
              copy: t("editorToolbar.copyCode"), copied: t("editorToolbar.codeCopied"), copyFailed: t("editorToolbar.codeCopyFailed"),
              preview: t("editorToolbar.codePreview"), source: t("editorToolbar.codeSource"), close: t("editor.closeImagePreview"),
              viewer: t("editor.imageViewer"), zoomIn: t("editor.imageZoomIn"), zoomOut: t("editor.imageZoomOut"),
              resetZoom: t("sharing.imageResetZoom"), previous: t("editor.imagePrevious"), next: t("editor.imageNext"),
            },
          });
          images = result.images;
        } else {
          const { downloadNoteImage } = await import("@/lib/note-image-export");
          const result = await downloadNoteImage({
            ...meta, bodyHtml: content.bodyHtml, styles: NOTE_HTML_FULL_STYLES,
            format: "png", theme: "slate", cardWidth: "wide", fontStyle: "sans", fontSize: "md", showTags: true,
          });
          images = result.images;
        }
        const notice = html.getHtmlImageEmbedNoticeKind(images);
        if (notice !== "none") {
          const prefix = format === "html" ? "editor.htmlExport" : "editor.imageExport";
          setFeedback({ text: t(`${prefix}.${notice === "partial" ? "imageEmbedPartial" : "imageEmbedFailed"}`, images) });
          return;
        }
      }
      setFeedback({ text: t(format === "pdf" ? "shareExport.pdfReady" : "shareExport.complete") });
    } catch (error) {
      const popupBlocked = error instanceof Error && error.message === t("editor.pdfExport.popupBlocked");
      setFeedback({ text: popupBlocked ? error.message : t("shareExport.error"), error: true });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return <>
    <div className="shrink-0" data-public-share-export="true">
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" disabled={busy} aria-busy={busy} aria-label={t("shareExport.label")} className="shrink-0 rounded-full border-emerald-200 text-emerald-700 hover:bg-emerald-50">
          {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
          {busy ? t("editor.htmlExport.exporting") : t("shareExport.shortLabel")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={t("shareExport.label")} align="end" sideOffset={10} collisionPadding={12}
        className="relative h-[232px] w-[232px] rounded-full border-emerald-100 bg-card p-0 shadow-xl motion-reduce:animate-none">
        <div aria-hidden="true" className="pointer-events-none absolute inset-[22%] rounded-full border border-dashed border-emerald-200" />
        <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
          <Download className="h-6 w-6" />
        </div>
        {formats.map(({ id, text, label, icon: Icon, left, top }) => <DropdownMenuItem key={id}
          aria-label={t(label)} textValue={text} onSelect={() => void exportNote(id)}
          style={{ position: "absolute", left, top, transform: "translate(-50%, -50%)" }}
          className="flex h-[68px] w-[68px] cursor-pointer flex-col justify-center gap-1 rounded-full border border-slate-200 bg-card p-1 text-slate-700 focus:border-emerald-400 focus:bg-emerald-50 focus:text-emerald-800">
          <Icon aria-hidden="true" className="h-5 w-5" />
          <span className="text-[11px] font-semibold">{id === "image" ? t("shareExport.image") : text}</span>
        </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    </div>
    {feedback ? <p role={feedback.error ? "alert" : "status"} className={`col-span-2 min-w-0 break-words text-right text-xs leading-5 ${feedback.error ? "text-rose-600" : "text-slate-500"}`}>{feedback.text}</p> : null}
  </>;
}
