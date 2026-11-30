import { createHandwritingCanvasAttributes, HANDWRITING_CANVAS_NODE_TYPE, handwritingCanvasToMarkdown, ImageGallery, MergeDivider, type TiptapDoc } from "@edgeever/shared";
import { createNativeImageGalleryView } from "@edgeever/shared/native-image-gallery";

export { ImageGallery, MergeDivider };

/** Pure factory: creating a note must not mutate the warm editor's previous document. */
export const createIosCanvasNoteSeed = () => {
  const attrs = createHandwritingCanvasAttributes([], { layout: "page" });
  const doc: TiptapDoc = { type: "doc", content: [
    { type: HANDWRITING_CANVAS_NODE_TYPE, attrs },
    { type: "paragraph" },
  ] };
  return { md: handwritingCanvasToMarkdown(attrs), json: JSON.stringify(doc) };
};

/** Same schema as shared `ImageGallery`; only the native node view differs. */
export const createIosImageGallery = (getLocale: () => string) =>
  ImageGallery.extend({
    addNodeView() {
      return createNativeImageGalleryView(getLocale);
    },
  });
