import { createHandwritingCanvasAttributes, HANDWRITING_CANVAS_NODE_TYPE, handwritingCanvasToMarkdown, type MemoTemplate, type TiptapDoc } from "@edgeever/shared";

export type MobileCreateMemoSeed = {
  title: string;
  contentMarkdown: string;
  contentJson?: TiptapDoc;
  tagsText: string;
};

/** Explicit canvas-note creation; ordinary blank and template seeds stay unchanged. */
export const createMobileCanvasNoteSeed = (title: string): MobileCreateMemoSeed & { contentJson: TiptapDoc } => {
  const attrs = createHandwritingCanvasAttributes([], { layout: "page" });
  return {
    title,
    contentMarkdown: handwritingCanvasToMarkdown(attrs),
    contentJson: { type: "doc", content: [
      { type: HANDWRITING_CANVAS_NODE_TYPE, attrs },
      { type: "paragraph" },
    ] },
    tagsText: "",
  };
};

export type MobileSelectableTemplate = {
  id: string;
  name: string;
  description: string;
  title: string;
  contentMarkdown: string;
  tags: string[];
};

export const toMobileSelectableTemplate = (
  template: MemoTemplate,
): MobileSelectableTemplate => {
  return {
    id: template.id,
    name: template.name,
    description: template.description ?? "",
    title: template.title ?? template.name,
    contentMarkdown: template.contentMarkdown,
    tags: template.tags,
  };
};

export const mobileTemplateToCreateSeed = (template: MobileSelectableTemplate): MobileCreateMemoSeed => ({
  title: template.title,
  contentMarkdown: template.contentMarkdown,
  tagsText: template.tags.join(", "),
});

export const createMemoSeedHasContent = (seed: Pick<MobileCreateMemoSeed, "title" | "contentMarkdown" | "tagsText">) =>
  Boolean(seed.title.trim() || seed.contentMarkdown.trim() || seed.tagsText.trim());
