import { afterEach, describe, expect, test } from "bun:test";
import StarterKit from "@tiptap/starter-kit";
import { getSchema } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { baseKeymap } from "@tiptap/pm/commands";
import { history, redo, undo } from "@tiptap/pm/history";
import {
  docToMarkdown,
  docToText,
  markdownToDoc,
} from "./content.ts";
import { createEdgeEverDocumentExtensions } from "./document-extensions.ts";
import {
  createHandwritingCanvasAttributes,
  HANDWRITING_CANVAS_LABEL,
  HANDWRITING_CANVAS_MARKDOWN_LANGUAGE,
  HANDWRITING_CANVAS_NODE_TYPE,
  MAX_HANDWRITING_STROKES,
  MAX_HANDWRITING_CANVAS_HEIGHT,
  MAX_HANDWRITING_POINTS_PER_STROKE,
  MAX_HANDWRITING_POINTS_TOTAL,
  HandwritingCanvas,
  handwritingCanvasToMarkdown,
  handwritingCanvasToSvg,
  normalizeHandwritingCanvasAttributes,
  normalizeHandwritingCanvasHeight,
  normalizeHandwritingCanvasLayout,
  normalizeHandwritingWindowWidth,
  normalizeHandwritingWindowHeight,
  normalizeHandwritingColor,
  normalizeHandwritingStrokes,
  normalizeHandwritingWidth,
} from "./handwriting.ts";

const stroke = {
  id: "stroke-1",
  points: [
    { x: 10.25, y: 20.5, pressure: 0.3 },
    { x: 900, y: 440, pressure: 1 },
  ],
  color: "#16a06e",
  width: 4,
};

describe("handwriting canvas", () => {
  test("is part of the default shared document schema and can be disabled", () => {
    const options = { mathematics: [] };
    const defaults = createEdgeEverDocumentExtensions(options).map((extension) => extension.name);
    expect(defaults).toContain(HANDWRITING_CANVAS_NODE_TYPE);
    expect(createEdgeEverDocumentExtensions({ ...options, handwriting: false }).map((extension) => extension.name))
      .not.toContain(HANDWRITING_CANVAS_NODE_TYPE);
  });

  test("round-trips bounded stroke JSON through the fenced Markdown codec", () => {
    const attributes = createHandwritingCanvasAttributes([stroke]);
    const markdown = handwritingCanvasToMarkdown(attributes);
    expect(markdown).toStartWith(`\`\`\`${HANDWRITING_CANVAS_MARKDOWN_LANGUAGE}\n`);
    const doc = markdownToDoc(markdown);
    expect(doc.content).toHaveLength(1);
    expect(doc.content[0]?.type).toBe(HANDWRITING_CANVAS_NODE_TYPE);
    expect(doc.content[0]?.attrs?.id).toBe(attributes.id);
    expect(JSON.parse(doc.content[0]?.attrs?.strokesJson ?? "[]")).toEqual([stroke]);
    expect(JSON.stringify(docToMarkdown(doc))).toContain(HANDWRITING_CANVAS_MARKDOWN_LANGUAGE);
    expect(markdownToDoc(docToMarkdown(doc))).toEqual(doc);
  });

  test("wide ink keeps its coordinates through Markdown, HTML and SVG independently of the window", () => {
    const ink = [dotStroke("right", 1200, 620)];
    const attrs = { ...createHandwritingCanvasAttributes([], { height: 782, windowWidth: 380 }), width: 1460, strokesJson: JSON.stringify(ink) };
    const doc = { type: "doc", content: [{ type: HANDWRITING_CANVAS_NODE_TYPE, attrs }] };
    const reloaded = markdownToDoc(docToMarkdown(doc)).content[0].attrs;
    expect(JSON.parse(reloaded.strokesJson)).toEqual(ink);
    expect(reloaded).toMatchObject({ width: 1460, height: 782, windowWidth: 380 });
    expect(JSON.parse(createHandwritingCanvasAttributes(ink, { width: 1460, height: 782 }).strokesJson)).toEqual(ink);
    expect(handwritingCanvasToSvg(attrs)).toContain('viewBox="0 0 1460 782"');
    expect(handwritingCanvasToSvg(attrs)).toContain('cx="1200"');
    const schema = getSchema([StarterKit, HandwritingCanvas]);
    const figure = DOMSerializer.fromSchema(schema).serializeNode(schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create(attrs), { document: testDocument() });
    expect(figure.childNodes[1].getAttribute("viewBox")).toBe("0 0 1460 782");
    const definitions = HandwritingCanvas.config.addAttributes.call({});
    const imported = Object.fromEntries(Object.entries(definitions).map(([name, spec]) => [name, spec.parseHTML(figure)]));
    expect(normalizeHandwritingCanvasAttributes(imported)).toEqual(reloaded);
  });

  test("negative ink stays inside expanded left and top edges across reload and export", () => {
    const ink = [dotStroke("left-top", -120, -66), stroke];
    const bounds = { width: 1300, height: 720, originX: -240, originY: -180 };
    const attrs = { id: "expanded", ...bounds, strokesJson: JSON.stringify(ink) };
    const reloaded = markdownToDoc(handwritingCanvasToMarkdown(attrs)).content[0].attrs;
    expect(JSON.parse(reloaded.strokesJson)).toEqual(ink);
    expect(reloaded).toMatchObject(bounds);
    expect(handwritingCanvasToSvg(attrs)).toContain('viewBox="-240 -180 1300 720"');
    const schema = getSchema([StarterKit, HandwritingCanvas]);
    const figure = DOMSerializer.fromSchema(schema).serializeNode(schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create(attrs), { document: testDocument() });
    expect(figure.childNodes[1].getAttribute("viewBox")).toBe("-240 -180 1300 720");
    const definitions = HandwritingCanvas.config.addAttributes.call({});
    const imported = Object.fromEntries(Object.entries(definitions).map(([name, spec]) => [name, spec.parseHTML(figure)]));
    expect(normalizeHandwritingCanvasAttributes(imported)).toEqual(reloaded);
    const clamped = normalizeHandwritingCanvasAttributes({ id: "bad-bounds", width: 1e9, height: 720, originX: -1e9, originY: 1e9,
      strokes: [dotStroke("min", -1e9, -1e9), dotStroke("max", 1e9, 1e9)] });
    expect(clamped.width).toBe(8192);
    expect(JSON.parse(clamped.strokesJson).map((s) => s.points[0])).toEqual([
      { x: -7168, y: 0, pressure: 0.5 }, { x: 1024, y: 720, pressure: 0.5 },
    ]);
  });

  test("text exports identify a canvas without exposing stroke coordinates", () => {
    const attributes = createHandwritingCanvasAttributes([stroke]);
    const doc = markdownToDoc(handwritingCanvasToMarkdown(attributes));
    const text = docToText(doc);
    expect(text).toContain(HANDWRITING_CANVAS_LABEL);
    expect(text).not.toContain("10.25");
    expect(text).not.toContain("stroke-1");
  });

  test("normalizes coordinates, pressure, IDs, colors, and widths safely", () => {
    expect(normalizeHandwritingStrokes([
      { ...stroke, points: [
        { x: -20, y: 9000, pressure: 2 },
        { x: Infinity, y: 4, pressure: 0.5 },
        { x: 12.345, y: 30, pressure: -3 },
      ], color: "url(javascript:alert(1))", width: Infinity },
      { ...stroke, id: "stroke-1" },
      { ...stroke, id: "bad id" },
    ])).toEqual([{
      id: "stroke-1",
      points: [
        { x: 0, y: 512, pressure: 1 },
        { x: 12.35, y: 30, pressure: 0 },
      ],
      color: "#1f2937",
      width: 3,
    }]);
    expect(normalizeHandwritingColor("#AABBCC")).toBe("#aabbcc");
    expect(normalizeHandwritingColor("red")).toBe("#1f2937");
    expect(normalizeHandwritingWidth(-5)).toBe(0.5);
    expect(normalizeHandwritingWidth(900)).toBe(48);
    expect(normalizeHandwritingCanvasAttributes({ id: "bad id", strokesJson: "[]" })).toBeNull();
    expect(normalizeHandwritingCanvasAttributes({ id: "ok", strokesJson: "{malformed" })).toBeNull();
    expect(normalizeHandwritingCanvasAttributes({ id: "ok", strokesJson: "x".repeat(2_000_001) })).toBeNull();
  });

  test("exports read-only SVG with validated paths and coordinates", () => {
    const svg = handwritingCanvasToSvg({ id: "safe", strokes: [stroke] });
    expect(svg).toContain("<svg");
    expect(svg).toContain("stroke=\"#16a06e\"");
    expect(svg).toContain("M10.25 20.5 L900 440");
    expect(svg).not.toContain("url(");
    expect(handwritingCanvasToSvg({ id: "safe", strokes: [{ ...stroke, points: [{ x: NaN, y: 0 }] }] }))
      .not.toContain("NaN");
  });

  test("HTML serialization includes a safe, portable SVG snapshot", () => {
    const schema = getSchema([StarterKit, HandwritingCanvas]);
    const attrs = createHandwritingCanvasAttributes([stroke]);
    const node = schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create(attrs);
    const serialized = schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].spec.toDOM(node);
    const markup = JSON.stringify(serialized);
    expect(markup).toContain("data-strokes");
    expect(markup).toContain("stroke-1");
    expect(serialized[0]).toBe("figure");
    expect(serialized[3]?.[0]).toBe("http://www.w3.org/2000/svg svg");
    expect(markup).toContain("#16a06e");
    expect(markup).not.toContain("javascript:");
  });
});

const SVG_NS = "http://www.w3.org/2000/svg";
const HTML_NS = "http://www.w3.org/1999/xhtml";

// Only the DOM operations used by this NodeView/DOMSerializer are implemented.
// Transactions, schema validation, and serialization use real ProseMirror code.
class TestElement extends EventTarget {
  constructor(ownerDocument, localName, namespaceURI = HTML_NS, nodeType = 1) {
    super();
    this.ownerDocument = ownerDocument;
    this.localName = localName;
    this.namespaceURI = namespaceURI;
    this.nodeType = nodeType;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.lang = "";
    this.value = "";
    this.captures = new Set();
    this.rect = { left: 100, top: 50, width: 512, height: 256 };
    this.text = "";
  }
  get textContent() { return this.text + this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this.text = String(value); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  focus() { this.ownerDocument.activeElement = this; }
  appendChild(child) {
    if (child.nodeType === 11) {
      const children = child.childNodes;
      child.childNodes = [];
      for (const item of children) {
        item.parentNode = null;
        this.appendChild(item);
      }
    } else {
      if (child.parentNode) child.parentNode.childNodes = child.parentNode.childNodes.filter((item) => item !== child);
      child.parentNode = this;
      this.childNodes.push(child);
    }
    return child;
  }
  removeChild(child) {
    if (child.parentNode !== this) throw new Error("Not a child");
    this.childNodes = this.childNodes.filter((item) => item !== child);
    child.parentNode = null;
    return child;
  }
  replaceChildren(...children) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this.text = "";
    for (const child of children) this.appendChild(child);
  }
  setAttribute(key, value) {
    this.attributes.set(key, String(value));
    if (key === "style") this.style.cssText = String(value);
  }
  setAttributeNS(_namespace, key, value) { this.setAttribute(key, value); }
  getAttribute(key) { return key === "style" ? this.style.cssText ?? null : this.attributes.get(key) ?? null; }
  closest(selector) {
    if (selector === "[data-handwriting-host]") {
      return this.attributes.has("data-handwriting-host") ? this : this.parentNode?.closest(selector) ?? null;
    }
    if (selector !== "[lang]") throw new Error(`Unsupported selector: ${selector}`);
    return this.lang ? this : this.parentNode?.closest(selector) ?? null;
  }
  contains(target) { return target === this || this.childNodes.some((child) => child.contains(target)); }
  getBoundingClientRect() { return this.rect; }
  setPointerCapture(id) { this.captures.add(id); }
  releasePointerCapture(id) {
    if (this.captures.delete(id)) fire(this, "lostpointercapture", { pointerId: id });
  }
  click() { if (!this.disabled) fire(this, "click"); }
}

const testDocument = () => {
  const doc = {
    documentElement: { lang: "en" },
    defaultView: new EventTarget(),
    createElement: (tag) => new TestElement(doc, tag),
    createElementNS: (namespace, tag) => new TestElement(doc, tag, namespace),
    createDocumentFragment: () => new TestElement(doc, "#fragment", null, 11),
    createTextNode: (text) => {
      const node = new TestElement(doc, "#text", null, 3);
      node.textContent = text;
      return node;
    },
  };
  doc.defaultView.getComputedStyle = (element) => ({
    paddingLeft: "0px", paddingRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px",
    ...element.style,
  });
  return doc;
};

const fire = (target, type, properties = {}) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, properties);
  target.dispatchEvent(event);
  return event;
};

const fixtures = [];
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.view.destroy();
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else delete globalThis.document;
});

const canvasFixture = ({ initial = [], editable = true, options = {}, layout = "window", height = 512, windowWidth = null, windowHeight = null, parentWidth = 512, trailingText = "Untouched paragraph", plugins = [] } = {}) => {
  const doc = testDocument();
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: doc });
  const extension = HandwritingCanvas.configure(options).extend({
    addAttributes() { return { ...this.parent(), other: { default: "original" } }; },
  });
  const schema = getSchema([StarterKit, extension]);
  let state = EditorState.create({
    schema,
    plugins,
    doc: schema.node("doc", null, [
      schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create({ id: "canvas", strokesJson: JSON.stringify(initial), layout, height, windowWidth, windowHeight }),
      ...(trailingText === null ? [] : [schema.node("paragraph", null, trailingText ? [schema.text(trailingText)] : [])]),
    ]),
  });
  const listeners = new Map();
  const transactions = [];
  let view;
  let pluginView;
  let pos = 0;
  let mounted = false;
  const editor = {
    get state() { return state; },
    get isEditable() { return editable; },
    isDestroyed: false,
    on(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
      return editor;
    },
    off(type, handler) { listeners.get(type)?.delete(handler); return editor; },
    get view() {
      if (!mounted) throw new Error("The editor view is not available before mount");
      return editorView;
    },
  };
  const editorView = {
    dom: doc.createElement("div"),
    dispatch(transaction) {
      transactions.push(transaction);
      state = state.apply(transaction);
      view.update(state.doc.nodeAt(0));
      pluginView.update(editor.view, state);
      for (const handler of listeners.get("transaction") ?? []) handler();
    },
  };
  editorView.dom.rect.width = parentWidth;
  const plugin = extension.config.addProseMirrorPlugins.call({ editor })[0];
  pluginView = plugin.spec.view(editorView);
  view = extension.config.addNodeView.call({ options: extension.options })({
    editor,
    view: editorView,
    node: state.doc.nodeAt(0),
    getPos: () => {
      if (pos === "throw") throw new Error("Node has been detached");
      return pos;
    },
  });
  mounted = true;
  editorView.dom.appendChild(view.dom);
  const [toolbar, surface, status, pageHint, resizeRow] = view.dom.childNodes;
  const resizeHandle = resizeRow?.lastChild;
  // The surface border is outside the SVG's actual drawable viewport.
  surface.rect = { left: 99, top: 49, width: 514, height: 258 };
  const svg = surface.firstChild;
  const [pen, eraser, pan, colorLabel, widthLabel, undo, clear, windowCanvas, pageCanvas] = toolbar.childNodes;
  const fixture = {
    doc, editor, schema, view, toolbar, surface, svg, status, pageHint, resizeRow, resizeHandle, transactions, listeners, plugin, windowCanvas, pageCanvas,
    pen, eraser, pan, colorLabel, widthLabel, undo, clear,
    color: colorLabel.childNodes[1],
    colorSwatches: colorLabel.childNodes.slice(2),
    width: widthLabel.childNodes[1],
    strokes: () => JSON.parse(state.doc.nodeAt(0).attrs.strokesJson),
    attrs: () => state.doc.nodeAt(0).attrs,
    key(key, properties = {}) {
      const event = new Event("keydown", { cancelable: true });
      Object.assign(event, { key, ...properties });
      const handled = plugin.props.handleKeyDown(editorView, event);
      if (!handled) baseKeymap[key]?.(state, (transaction) => editorView.dispatch(transaction));
      return handled;
    },
    type(text) {
      const { from, to } = state.selection;
      const handled = plugin.props.handleTextInput(editorView, from, to, text);
      if (!handled) editorView.dispatch(state.tr.insertText(text));
      return handled;
    },
    pointer(type, { x = 20, y = 30, ...properties } = {}) {
      return fire(surface, type, {
        pointerId: 1, button: 0, pointerType: "pen", pressure: 0.5,
        clientX: 100 + x / 2, clientY: 50 + y / 2,
        ...properties,
      });
    },
    resize(type, { dx = 0, dy = 0, ...properties } = {}) {
      return fire(resizeHandle, type, {
        pointerId: 7, isPrimary: true, button: 0, pointerType: "mouse",
        clientX: 600 + dx, clientY: 320 + dy, ...properties,
      });
    },
    resizeKey(key, properties = {}) { return fire(resizeHandle, "keydown", { key, ...properties }); },
    setEditable(value, emitUpdate = true) {
      editable = value;
      pluginView.update(editor.view, state);
      if (emitUpdate) for (const handler of listeners.get("update") ?? []) handler();
    },
    externalAttrs(attrs, notify = true) {
      state = state.apply(state.tr.setNodeMarkup(0, undefined, { ...state.doc.nodeAt(0).attrs, ...attrs }));
      if (notify) {
        view.update(state.doc.nodeAt(0));
        pluginView.update(editor.view, state);
      }
    },
    setPos(value) { pos = value; },
  };
  fixtures.push(fixture);
  return fixture;
};

const dotStroke = (id, x = 100, y = 100) => ({
  id, points: [{ x, y, pressure: 0.5 }], color: "#16a06e", width: 4,
});
const drawDot = (fixture, point) => {
  fixture.pointer("pointerdown", point);
  fixture.pointer("pointerup", { ...point, pressure: 0 });
};

const attrsOf = (element) => Object.fromEntries(element.attributes);
const descendants = (element) => element.childNodes.flatMap((child) => [child, ...descendants(child)]);
const eraserCursor = (fixture) => descendants(fixture.surface)
  .find((element) => element.getAttribute("data-handwriting-eraser-cursor") !== null);

describe("handwriting DOM serialization", () => {
  test("DOMSerializer creates actual SVG nodes, including paths and dots, in the SVG namespace", () => {
    const doc = testDocument();
    const schema = getSchema([StarterKit, HandwritingCanvas]);
    const node = schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create(createHandwritingCanvasAttributes([stroke, dotStroke("dot")]));
    const figure = DOMSerializer.fromSchema(schema).serializeNode(node, { document: doc });
    const [caption, svg] = figure.childNodes;
    expect(figure.namespaceURI).toBe(HTML_NS);
    expect(caption.namespaceURI).toBe(HTML_NS);
    expect(svg.localName).toBe("svg");
    expect(svg.namespaceURI).toBe(SVG_NS);
    expect(svg.childNodes.map((child) => child.localName)).toEqual(["path", "circle"]);
    expect(svg.childNodes.every((child) => child.namespaceURI === SVG_NS)).toBe(true);
    expect(svg.getAttribute("style")).not.toContain("touch-action:none");
    expect(handwritingCanvasToSvg(node.attrs)).not.toContain("touch-action:none");
  });

  test("standalone export and DOM serialization retain pressure changes along a stroke", () => {
    const variable = { ...stroke, points: [
      { x: 10, y: 20, pressure: 0 },
      { x: 40, y: 50, pressure: 0.4 },
      { x: 70, y: 80, pressure: 1 },
    ], width: 8 };
    const f = canvasFixture({ initial: [variable] });
    const serialized = DOMSerializer.fromSchema(f.schema).serializeNode(f.editor.state.doc.nodeAt(0), { document: f.doc });
    const exportedPaths = serialized.childNodes[1].childNodes;
    expect(exportedPaths.map(attrsOf)).toEqual(f.svg.childNodes.map(attrsOf));
    expect(exportedPaths.map((path) => path.getAttribute("stroke-width"))).toEqual(["3.2", "6.2"]);
    const markup = handwritingCanvasToSvg({ id: "canvas", strokes: [variable] });
    for (const path of exportedPaths) {
      expect(markup).toContain(`d="${path.getAttribute("d")}"`);
      expect(markup).toContain(`stroke-width="${path.getAttribute("stroke-width")}"`);
    }
  });
});

describe("handwriting NodeView", () => {
  test("constructs before the editor view is mounted and accepts ink after mount", () => {
    const f = canvasFixture();
    expect(f.toolbar.getAttribute("aria-label")).toBe(HANDWRITING_CANVAS_LABEL);
    drawDot(f);
    expect(f.strokes()).toHaveLength(1);
  });

  test("renders compact icon actions, a common color palette, and a custom color picker", () => {
    const f = canvasFixture();
    for (const control of [f.pen, f.eraser, f.pan, f.undo, f.clear]) {
      expect(control.firstChild?.localName).toBe("svg");
      expect(control.getAttribute("data-tooltip")).toBeTruthy();
      expect(control.getAttribute("title")).toBeNull();
    }
    expect(f.pen.style.cssText).toContain("width:34px");
    expect(f.pen.style.color).toContain("brand-green");
    expect(f.eraser.style.color).toBe("");
    expect(f.windowCanvas.style.cssText).not.toContain("width:34px");
    expect(f.colorLabel.getAttribute("role")).toBe("group");
    expect(f.colorSwatches).toHaveLength(10);
    expect(f.colorSwatches.every((swatch) => swatch.localName === "button")).toBe(true);
    expect(f.colorSwatches.every((swatch) => !swatch.style.cssText.includes("border:") && !swatch.style.cssText.includes("box-shadow"))).toBe(true);
    expect(f.colorSwatches.every((swatch) => /^#[\da-f]{6}$/i.test(swatch.getAttribute("data-color") ?? ""))).toBe(true);
    expect(f.color.type).toBe("color");
    expect(f.color.getAttribute("data-custom-color")).toBe("true");
    const selectedColor = f.colorSwatches.find((swatch) => swatch.getAttribute("data-color") === "#ef4444");
    expect(selectedColor).toBeTruthy();
    selectedColor.click();
    expect(f.color.value).toBe("#ef4444");
    expect(selectedColor.getAttribute("aria-pressed")).toBe("true");
    drawDot(f, { x: 240, y: 120 });
    expect(f.strokes()[0]).toMatchObject({ color: "#ef4444" });
    f.color.value = "#AABBCC";
    fire(f.color, "input");
    expect(f.colorSwatches.every((swatch) => swatch.getAttribute("aria-pressed") !== "true")).toBe(true);
  });

  test.each(["mouse", "pen"])("pan drags with %s without mutating the document and releases capture", (pointerType) => {
    const f = canvasFixture({ initial: [dotStroke("original")], height: 2200 });
    const before = f.editor.state.doc.toJSON();
    f.surface.scrollTop = 200;
    f.surface.scrollLeft = 0;
    f.pan.click();
    expect(f.surface.style.cursor).toBe("grab");
    expect(f.pointer("pointerdown", { pointerType, x: 100, y: 200 }).defaultPrevented).toBe(true);
    expect(f.surface.captures.size).toBe(1);
    expect(f.surface.style.cursor).toBe("grabbing");
    f.pointer("pointermove", { pointerType, pointerId: 2, x: 100, y: 50 });
    expect(f.surface.scrollTop).toBe(200);
    f.pointer("pointermove", { pointerType, x: 100, y: 100 });
    expect(f.surface.scrollTop).toBe(250);
    f.pointer("pointerup", { pointerType, x: 100, y: 100 });
    expect(f.surface.captures.size).toBe(0);
    expect(f.surface.style.cursor).toBe("grab");
    f.pointer("pointermove", { pointerType, x: 100, y: 50 });
    expect(f.surface.scrollTop).toBe(250);
    expect(f.editor.state.doc.toJSON()).toEqual(before);
    expect(f.transactions).toHaveLength(0);
  });

  test("a grab extends below the page once at release and keeps concurrent ink and metadata", () => {
    const f = canvasFixture({ layout: "page" });
    f.pan.click();
    f.surface.scrollTop = 0;
    f.surface.scrollLeft = 0;
    f.surface.clientWidth = 512;
    f.surface.clientHeight = 240;
    const initial = f.svg.getAttribute("viewBox").split(" ").map(Number);
    f.svg.rect.height = initial[3] / 2;
    f.surface.scrollHeight = f.svg.rect.height;
    f.surface.scrollWidth = 512;
    f.surface.scrollTop = f.surface.scrollHeight - f.surface.clientHeight;
    f.pointer("pointerdown", { x: 320, y: 320 });
    f.pointer("pointermove", { x: 320, y: 160 });
    expect(f.svg.getAttribute("viewBox")).toBe(`0 0 1024 ${initial[3] + 160}`);
    const remote = dotStroke("incoming");
    f.externalAttrs({ strokesJson: JSON.stringify([remote]), other: "latest" });
    expect(f.transactions).toHaveLength(0);
    f.pointer("pointerup", { x: 320, y: 120 });
    expect(f.transactions).toHaveLength(1);
    expect(f.attrs()).toMatchObject({ height: initial[3] + 200, width: 1024, other: "latest", layout: "page" });
    expect(f.strokes()).toEqual([remote]);
    expect(f.editor.state.doc.textContent).toBe("Untouched paragraph");
  });

  test.each(["pointercancel", "lostpointercapture", "blur", "readonly", "pen", "destroy"])("pan ends on %s without leaving a captured gesture", (end) => {
    const f = canvasFixture();
    f.surface.scrollTop = 200;
    f.surface.scrollLeft = 0;
    f.pan.click();
    f.pointer("pointerdown", { pointerType: "mouse" });
    expect(f.surface.captures.size).toBe(1);
    if (end === "blur") fire(f.doc.defaultView, "blur");
    else if (end === "readonly") f.setEditable(false, false);
    else if (end === "pen") f.pen.click();
    else if (end === "destroy") f.view.destroy();
    else f.pointer(end, { pointerType: "mouse" });
    expect(f.surface.captures.size).toBe(0);
    f.pointer("pointermove", { pointerType: "mouse", y: 200 });
    expect(f.surface.scrollTop).toBe(200);
    expect(f.transactions).toHaveLength(0);
  });

  test.each(["pointercancel", "lostpointercapture", "blur", "readonly", "pen", "remote", "reverse"])("a previewed extension is discarded on %s", (end) => {
    const f = canvasFixture({ initial: [stroke] });
    f.pan.click();
    const original = f.svg.getAttribute("viewBox");
    Object.assign(f.surface, { scrollLeft: 0, scrollTop: 0, scrollWidth: 512, clientWidth: 512, scrollHeight: 256, clientHeight: 256 });
    f.pointer("pointerdown", { x: 100, y: 100 });
    f.pointer("pointermove", { x: 300, y: 200 });
    expect(f.svg.getAttribute("viewBox")).toBe("-200 -100 1224 612");
    if (end === "blur") fire(f.doc.defaultView, "blur");
    else if (end === "readonly") f.setEditable(false, false);
    else if (end === "pen") f.pen.click();
    else if (end === "remote") f.externalAttrs({ width: 1540 });
    else if (end === "reverse") f.pointer("pointerup", { x: 100, y: 100 });
    else f.pointer(end);
    f.pointer("pointerup", { x: 300, y: 200 });
    expect(f.svg.getAttribute("viewBox")).toBe(end === "remote" ? "0 0 1540 512" : original);
    expect(f.surface.captures.size).toBe(0);
    expect(f.transactions).toHaveLength(0);
    expect(f.strokes()).toEqual([stroke]);
  });

  test("a late pan cannot shrink a newer sheet or clip remote ink before the view refreshes", () => {
    const f = canvasFixture({ initial: [stroke] });
    Object.assign(f.surface, { scrollLeft: 0, scrollTop: 0, scrollWidth: 512, clientWidth: 512, scrollHeight: 256, clientHeight: 256 });
    f.pan.click();
    f.pointer("pointerdown", { x: 480 });
    f.pointer("pointermove", { x: 280 });
    const latest = { width: 2000, originX: -200, strokesJson: JSON.stringify([stroke, dotStroke("far", 1700, 350)]) };
    f.externalAttrs(latest, false);
    f.pointer("pointerup", { x: 280 });
    expect(f.attrs()).toMatchObject(latest);
    expect(f.transactions).toHaveLength(0);
    expect(f.surface.captures.size).toBe(0);
  });

  test("a very large grab respects both dimension limits and can be undone as one edit", () => {
    const f = canvasFixture({ initial: [stroke], plugins: [history()] });
    Object.assign(f.surface, { scrollLeft: 0, scrollTop: 0, scrollWidth: 512, clientWidth: 512, scrollHeight: 256, clientHeight: 256 });
    f.pan.click();
    const original = f.editor.state.doc.toJSON();
    f.pointer("pointerdown");
    f.pointer("pointerup", { x: 50000, y: -50000 });
    expect(f.attrs()).toMatchObject({ width: 8192, originX: -7168, height: 8192, originY: 0 });
    expect(f.strokes()).toEqual([stroke]);
    const expanded = f.editor.state.doc.toJSON();
    expect(undo(f.editor.state, f.editor.view.dispatch)).toBe(true);
    expect(f.editor.state.doc.toJSON()).toEqual(original);
    expect(redo(f.editor.state, f.editor.view.dispatch)).toBe(true);
    expect(f.editor.state.doc.toJSON()).toEqual(expanded);
  });

  test("pan enables native touch scrolling without ink or captures and switches back to pen and eraser", () => {
    const original = dotStroke("original");
    const f = canvasFixture({ initial: [original] });
    const selectedStyle = { color: f.pen.style.color, borderColor: f.pen.style.borderColor, background: f.pen.style.background };
    f.pan.click();
    expect(f.pan.getAttribute("aria-label")).toBe("Pan canvas");
    expect(f.pan.getAttribute("data-tooltip")).toBe("Pan canvas");
    expect(f.pan.getAttribute("aria-pressed")).toBe("true");
    expect(f.pan.dataset.active).toBe("true");
    for (const [property, value] of Object.entries(selectedStyle)) expect(f.pan.style[property]).toBe(value);
    expect(f.pen.getAttribute("aria-pressed")).toBe("false");
    expect(f.eraser.getAttribute("aria-pressed")).toBe("false");
    expect(f.surface.style.touchAction).toBe("pan-y");
    expect(f.svg.style.touchAction).toBe("pan-y");
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
      expect(f.pointer(type, { pointerType: "touch", x: 100, y: 100 }).defaultPrevented).toBe(false);
    }
    expect(f.surface.captures.size).toBe(0);
    expect(f.transactions).toHaveLength(0);
    expect(f.strokes()).toEqual([original]);

    f.pen.click();
    expect(f.pan.getAttribute("aria-pressed")).toBe("false");
    expect(f.pan.style.background).toBe("");
    expect(f.surface.style.touchAction).toBe("none");
    expect(f.svg.style.touchAction).toBe("none");
    drawDot(f, { x: 300, y: 300 });
    const drawn = f.strokes()[1];
    f.eraser.click();
    expect(f.surface.style.touchAction).toBe("none");
    expect(f.svg.style.touchAction).toBe("none");
    drawDot(f, { x: 100, y: 100 });
    expect(f.strokes()).toEqual([drawn]);
    f.pan.click();
    drawDot(f, { x: 300, y: 300, pointerType: "touch" });
    expect(f.strokes()).toEqual([drawn]);
  });

  test.each(["pen", "eraser"])("switching an active %s draft to pan finishes it exactly once", (mode) => {
    const f = canvasFixture({ initial: [dotStroke("original")] });
    f[mode].click();
    f.pointer("pointerdown", { x: 100, y: 100 });
    f.pointer("pointermove", { x: 200, y: 100 });
    expect(f.transactions).toHaveLength(0);
    f.pan.click();
    expect(f.transactions).toHaveLength(1);
    expect(f.strokes()).toHaveLength(mode === "pen" ? 2 : 0);
    expect(f.surface.captures.size).toBe(0);
    expect(f.surface.style.touchAction).toBe("pan-y");
    f.pointer("lostpointercapture");
    f.pointer("pointerup", { x: 300, y: 100, pressure: 0 });
    expect(f.transactions).toHaveLength(1);
  });

  test("pan labels localize, accept overrides, and follow editable/readonly transitions", () => {
    const f = canvasFixture();
    for (const [language, label] of [["en", "Pan canvas"], ["zh-CN", "移动画布"], ["ja", "キャンバスを移動"]]) {
      f.doc.documentElement.lang = language;
      f.setEditable(true, false);
      expect(f.pan.getAttribute("aria-label")).toBe(label);
      expect(f.pan.getAttribute("data-tooltip")).toBe(label);
    }
    f.pan.click();
    f.setEditable(false, false);
    expect(f.pan.disabled).toBe(true);
    expect(f.toolbar.style.display).toBe("none");
    expect(f.surface.style.touchAction).toBe("auto");
    expect(f.svg.style.touchAction).toBe("auto");
    f.pen.click();
    f.setEditable(true, false);
    expect(f.pan.disabled).toBe(false);
    expect(f.pan.getAttribute("aria-pressed")).toBe("true");
    expect(f.surface.style.touchAction).toBe("pan-y");
    expect(f.svg.style.touchAction).toBe("pan-y");
    expect(f.transactions).toHaveLength(0);
    const custom = canvasFixture({ options: { labels: { pan: "Move ink" } } });
    expect(custom.pan.getAttribute("aria-label")).toBe("Move ink");
    expect(custom.pan.getAttribute("data-tooltip")).toBe("Move ink");
  });

  test("read-only canvases hide the flex toolbar, allow touch scrolling, and ignore drawing", () => {
    const f = canvasFixture({ editable: false, initial: [stroke] });
    expect(f.toolbar.hidden).toBe(true);
    expect(f.toolbar.style.display).toBe("none");
    expect(f.surface.style.touchAction).toBe("auto");
    expect(f.svg.style.touchAction).toBe("auto");
    expect(f.pen.disabled).toBe(true);
    expect(f.pointer("pointerdown").defaultPrevented).toBe(false);
    f.pointer("pointerup");
    f.clear.click();
    expect(f.transactions).toHaveLength(0);
    expect(f.strokes()).toEqual([stroke]);
  });

  test("plugin view updates handle editable switches without update events and discard an in-flight draft", () => {
    const f = canvasFixture();
    f.pointer("pointerdown");
    expect(f.surface.captures.size).toBe(1);
    f.setEditable(false, false);
    expect(f.toolbar.style.display).toBe("none");
    expect(f.surface.style.touchAction).toBe("auto");
    expect(f.svg.style.touchAction).toBe("auto");
    expect(f.surface.captures.size).toBe(0);
    expect(f.svg.childNodes).toHaveLength(0);
    f.pointer("pointerup");
    expect(f.transactions).toHaveLength(0);
    f.setEditable(true, false);
    expect(f.toolbar.hidden).toBe(false);
    expect(f.toolbar.style.display).toBe("flex");
    expect(f.surface.style.touchAction).toBe("none");
    expect(f.svg.style.touchAction).toBe("none");
    drawDot(f);
    expect(f.strokes()).toHaveLength(1);
  });

  test("pen movement retains saved ink and extends the live path instead of replacing the canvas", () => {
    const initial = [{ ...stroke, points: [
      { x: 10, y: 20, pressure: 0.5 }, { x: 100, y: 80, pressure: 0.5 },
    ] }];
    const f = canvasFixture({ initial });
    const saved = f.svg.firstChild;
    f.pointer("pointerdown", { x: 200, y: 200 });
    expect(f.svg.firstChild === saved).toBe(true);
    f.pointer("pointermove", { x: 300, y: 200 });
    const livePath = f.svg.lastChild;
    expect(livePath.localName).toBe("path");
    expect(livePath.getAttribute("d")).toBe("M200 200 L300 200");
    f.pointer("pointermove", { x: 400, y: 240 });
    expect(f.svg.firstChild === saved).toBe(true);
    expect(f.svg.lastChild === livePath).toBe(true);
    expect(livePath.getAttribute("d")).toBe("M200 200 L300 200 L400 240");
    expect(f.transactions).toHaveLength(0);
    expect(f.strokes()).toEqual(initial);
    f.pointer("pointerup", { x: 400, y: 240, pressure: 0 });
    expect(f.strokes()[1].points).toEqual([
      { x: 200, y: 200, pressure: 0.5 }, { x: 300, y: 200, pressure: 0.5 },
      { x: 400, y: 240, pressure: 0.5 },
    ]);
    expect(f.transactions).toHaveLength(1);
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph");
  });

  test("a coalesced pen batch reads drawable geometry once and keeps every pressure sample", () => {
    const f = canvasFixture({ options: { initialWidth: 8 } });
    f.pointer("pointerdown", { x: 100, y: 100, pressure: 0.2 });
    let reads = 0;
    const rect = f.svg.rect;
    f.svg.getBoundingClientRect = () => { reads++; return rect; };
    f.pointer("pointermove", {
      x: 400, y: 250, pressure: 1,
      getCoalescedEvents: () => [
        { clientX: 200, clientY: 125, pressure: 0.4 },
        { clientX: 250, clientY: 150, pressure: 0.6 },
        { clientX: 300, clientY: 175, pressure: 1 },
      ],
    });
    expect(reads).toBe(1);
    const preview = f.svg.childNodes.map(attrsOf);
    expect(preview.map((attrs) => attrs["stroke-width"])).toEqual(["3.8", "5", "6.8"]);
    f.pointer("pointerup", { x: 400, y: 250, pressure: 0 });
    expect(f.strokes()[0].points).toEqual([
      { x: 100, y: 100, pressure: 0.2 }, { x: 200, y: 150, pressure: 0.4 },
      { x: 300, y: 200, pressure: 0.6 }, { x: 400, y: 250, pressure: 1 },
    ]);
    expect(f.svg.childNodes.map(attrsOf)).toEqual(preview);
    expect(f.transactions).toHaveLength(1);
  });

  test("maps the SVG viewport to bounded coordinates and renders coalesced pen pressures", () => {
    const f = canvasFixture({ options: { initialWidth: 8 } });
    f.pointer("pointerdown", { x: -10, y: -20, pressure: 0 });
    f.pointer("pointermove", {
      getCoalescedEvents: () => [
        { clientX: 228, clientY: 114, pressure: 0.4 },
        { clientX: 700, clientY: 400, pressure: 1 },
      ],
    });
    const preview = f.svg.childNodes.map(attrsOf);
    expect(preview.map((attrs) => attrs["stroke-width"])).toEqual(["3.2", "6.2"]);
    f.pointer("pointerup", { x: 1200, y: 700, pressure: 0 });
    expect(f.strokes()[0].points).toEqual([
      { x: 0, y: 0, pressure: 0 },
      { x: 256, y: 128, pressure: 0.4 },
      { x: 1024, y: 512, pressure: 1 },
    ]);
    expect(f.svg.childNodes.map(attrsOf)).toEqual(preview);
    expect(f.transactions).toHaveLength(1);
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph");
  });

  test("preserves taps as circles and handles empty coalesced events and mouse pressure", () => {
    const f = canvasFixture({ options: { initialWidth: 8 } });
    drawDot(f, { x: 40, y: 60, pressure: 0 });
    expect(f.strokes()[0].points).toEqual([{ x: 40, y: 60, pressure: 0 }]);
    expect(f.svg.firstChild.localName).toBe("circle");
    expect(f.svg.firstChild.getAttribute("r")).toBe("1");
    f.pointer("pointerdown", { pointerType: "mouse", pressure: 0 });
    f.pointer("pointermove", { x: 60, pointerType: "mouse", pressure: 0, getCoalescedEvents: () => [] });
    f.pointer("pointerup", { x: 60, pointerType: "mouse", pressure: 0 });
    expect(f.strokes()[1].points).toEqual([
      { x: 20, y: 30, pressure: 0.5 }, { x: 60, y: 30, pressure: 0.5 },
    ]);
  });

  test("color and width labels keep their input wiring and active strokes retain their starting settings", () => {
    const f = canvasFixture({ options: { labels: { color: "Ink", width: "Size" } } });
    expect(f.colorLabel.firstChild.textContent).toBe("Ink ");
    expect(f.widthLabel.firstChild.textContent).toBe("Size ");
    f.color.value = "#AABBCC";
    fire(f.color, "input");
    f.width.value = "12";
    fire(f.width, "input");
    f.pointer("pointerdown");
    f.color.value = "#ff0000";
    fire(f.color, "input");
    f.width.value = "3";
    fire(f.width, "input");
    f.pointer("pointerup", { pressure: 0 });
    expect(f.strokes()[0]).toMatchObject({ color: "#aabbcc", width: 12 });
    f.doc.documentElement.lang = "zh-CN";
    f.setEditable(true, false);
    expect(f.colorLabel.childNodes[1]).toBe(f.color);
    expect(f.widthLabel.childNodes[1]).toBe(f.width);
    expect(f.color.getAttribute("aria-label")).toBe("Ink");
    expect(f.width.getAttribute("aria-label")).toBe("Size");
    drawDot(f, { x: 200 });
    expect(f.strokes()[1]).toMatchObject({ color: "#ff0000", width: 3 });
  });

  test.each(["pointerup", "pointercancel", "blur", "readonly", "destroy"])("native width dragging restores node draggability on %s", (end) => {
    const f = canvasFixture();
    f.view.dom.draggable = true;
    const before = f.editor.state.doc.toJSON();
    fire(f.width, "pointerdown", { pointerId: 4, button: 0, isPrimary: true });
    expect(f.view.dom.draggable).toBe(false);
    fire(f.doc.defaultView, "pointerup", { pointerId: 99 });
    expect(f.view.dom.draggable).toBe(false);
    if (end === "readonly") f.setEditable(false, false);
    else if (end === "destroy") f.view.destroy();
    else fire(f.doc.defaultView, end, { pointerId: 4 });
    expect(f.view.dom.draggable).toBe(true);
    expect(f.editor.state.doc.toJSON()).toEqual(before);
    expect(f.transactions).toHaveLength(0);
  });

  test("width labels localize for both tools and allow an eraser label override", () => {
    const f = canvasFixture();
    for (const [language, penLabel, eraserLabel] of [["en", "Pen width", "Eraser size"], ["zh-CN", "画笔粗细", "橡皮粗细"], ["ja", "ペンの太さ", "消しゴムの太さ"]]) {
      f.doc.documentElement.lang = language;
      f.pen.click();
      expect(f.width.getAttribute("aria-label")).toBe(penLabel);
      f.eraser.click();
      expect(f.width.getAttribute("aria-label")).toBe(eraserLabel);
    }
    const custom = canvasFixture({ options: { labels: { eraserWidth: "Erase diameter" } } });
    custom.eraser.click();
    expect(custom.width.getAttribute("aria-label")).toBe("Erase diameter");
  });

  test("eraser artwork follows hover and dragging without putting a red circle in the ink", () => {
    const original = dotStroke("original", 100, 100);
    const f = canvasFixture({ initial: [original] });
    f.eraser.click();
    f.pointer("pointermove", { pointerType: "mouse", x: 300, y: 200, pressure: 0 });
    const cursor = eraserCursor(f);
    expect(cursor).toBeDefined();
    expect(cursor.getAttribute("display")).not.toBe("none");
    expect(cursor.getAttribute("transform")).toStartWith("translate(300 200)");
    expect(cursor.getAttribute("data-eraser-width")).toBe("28");
    expect(cursor.getAttribute("pointer-events")).toBe("none");
    expect(descendants(cursor).some((node) => node.localName === "polygon" || node.localName === "rect")).toBe(true);
    expect(descendants(cursor).some((node) => node.localName === "circle")).toBe(false);
    expect(f.surface.style.cursor).toBe("none");
    expect(f.strokes()).toEqual([original]);
    expect(f.transactions).toHaveLength(0);
    f.pointer("pointerdown", { x: 300, y: 200 });
    f.pointer("pointermove", { x: 400, y: 250 });
    expect(eraserCursor(f)).toBe(cursor);
    expect(cursor.getAttribute("transform")).toStartWith("translate(400 250)");
    expect(f.svg.childNodes.some((node) => node.getAttribute("pointer-events") === "none")).toBe(false);
    f.pointer("pointerup", { x: 400, y: 250, pressure: 0 });
    expect(f.strokes()).toEqual([original]);
  });

  test.each(["pointerleave", "pointercancel", "blur", "readonly", "pen", "pan", "destroy"])("eraser cursor hides on %s and never persists in saved ink", (end) => {
    const original = dotStroke("original");
    const f = canvasFixture({ initial: [original] });
    f.eraser.click();
    f.pointer("pointermove", { pointerType: "mouse", x: 300, y: 200, pressure: 0 });
    const cursor = eraserCursor(f);
    expect(cursor.getAttribute("display")).toBe("inline");
    if (end === "blur") fire(f.doc.defaultView, "blur");
    else if (end === "readonly") f.setEditable(false, false);
    else if (end === "pen" || end === "pan") f[end].click();
    else if (end === "destroy") f.view.destroy();
    else f.pointer(end);
    expect(cursor.getAttribute("display")).toBe("none");
    expect(f.surface.style.cursor).not.toBe("none");
    expect(f.strokes()).toEqual([original]);
    expect(f.transactions).toHaveLength(0);
    const exported = handwritingCanvasToSvg(f.attrs());
    expect(exported).not.toContain("eraser-cursor");
    expect(exported).not.toContain("polygon");
  });

  test.each(["surface scroll", "ancestor scroll", "resize"])("eraser hover hides on %s until fresh pointer coordinates arrive", (change) => {
    const initial = [dotStroke("original")];
    const f = canvasFixture({ initial, height: 2048 });
    f.svg.rect.height = 1024;
    f.eraser.click();
    f.pointer("pointermove", { pointerType: "mouse", x: 300, y: 200, pressure: 0 });
    const cursor = eraserCursor(f);
    expect(cursor.getAttribute("display")).toBe("inline");
    if (change === "surface scroll") fire(f.surface, "scroll");
    else fire(f.doc.defaultView, change === "resize" ? "resize" : "scroll");
    expect(cursor.getAttribute("display")).toBe("none");
    expect(f.surface.style.cursor).not.toBe("none");
    f.pointer("pointermove", { pointerType: "mouse", x: 320, y: 240, pressure: 0 });
    expect(cursor.getAttribute("display")).toBe("inline");
    expect(cursor.getAttribute("transform")).toStartWith("translate(320 240)");
    expect(f.strokes()).toEqual(initial);
    expect(f.transactions).toHaveLength(0);
  });

  test("a touch eraser disappears on lift and its hover size follows the slider", () => {
    const f = canvasFixture();
    f.eraser.click();
    f.pointer("pointermove", { pointerType: "mouse", pressure: 0 });
    const cursor = eraserCursor(f);
    f.width.value = "64";
    fire(f.width, "input");
    expect(cursor.getAttribute("data-eraser-width")).toBe("64");
    f.pointer("pointerdown", { pointerType: "touch" });
    expect(cursor.getAttribute("display")).toBe("inline");
    f.pointer("pointerup", { pointerType: "touch", pressure: 0 });
    expect(cursor.getAttribute("display")).toBe("none");
    expect(f.strokes()).toEqual([]);
  });

  test("width controls remember independent pen and eraser sizes and size the entire eraser sweep", () => {
    const original = { id: "line", color: "#ef4444", width: 8,
      points: [{ x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 }] };
    const f = canvasFixture({ initial: [original] });
    f.doc.documentElement.lang = "zh-CN";
    f.setEditable(true, false);
    f.width.value = "12";
    fire(f.width, "input");
    f.eraser.click();
    expect(f.width.getAttribute("aria-label")).toBe("橡皮粗细");
    expect(f.width.value).toBe("28");
    f.width.value = "4";
    fire(f.width, "input");
    f.pointer("pointerdown", { x: 500, y: 100 });
    expect(eraserCursor(f).getAttribute("data-eraser-width")).toBe("4");
    // Changing the control during a gesture must not resize a started erasure.
    f.width.value = "96";
    fire(f.width, "input");
    f.pointer("pointerup", { x: 500, y: 100, pressure: 0 });
    const narrow = f.strokes();
    expect(narrow).toHaveLength(2);
    const narrowGap = narrow[1].points[0].x - narrow[0].points.at(-1).x;
    expect(narrowGap).toBeCloseTo(9, 1);
    f.undo.click();
    expect(f.strokes()).toEqual([original]);
    f.pointer("pointerdown", { x: 500, y: 80 });
    f.pointer("pointermove", { x: 500, y: 120 });
    expect(eraserCursor(f).getAttribute("data-eraser-width")).toBe("96");
    f.pointer("pointerup", { x: 500, y: 120, pressure: 0 });
    const wide = f.strokes();
    expect(wide).toHaveLength(2);
    expect(wide[1].points[0].x - wide[0].points.at(-1).x).toBeCloseTo(101, 1);
    f.pen.click();
    expect(f.width.getAttribute("aria-label")).toBe("画笔粗细");
    expect(f.width.value).toBe("12");
    drawDot(f, { x: 200, y: 250 });
    expect(f.strokes().at(-1).width).toBe(12);
    f.eraser.click();
    expect(f.width.value).toBe("96");
    f.pan.click();
    expect(f.width.value).toBe("96");
    expect(f.width.getAttribute("aria-label")).toBe("橡皮粗细");
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph");
  });

  test("eraser width controls the footprint on dots, not only polyline splitting", () => {
    const original = dotStroke("dot", 100, 100);
    const f = canvasFixture({ initial: [original] });
    f.eraser.click();
    f.width.value = "2";
    fire(f.width, "input");
    drawDot(f, { x: 112, y: 100 });
    expect(f.strokes()).toEqual([original]);
    f.width.value = "40";
    fire(f.width, "input");
    drawDot(f, { x: 112, y: 100 });
    expect(f.strokes()).toEqual([]);
    f.undo.click();
    expect(f.strokes()).toEqual([original]);
  });

  test("undo restores erasures and clear, then reverses drawing one action at a time", () => {
    const original = dotStroke("original");
    const f = canvasFixture({ initial: [original] });
    expect(f.undo.disabled).toBe(true);
    drawDot(f, { x: 300, y: 300 });
    const withDrawing = f.strokes();
    f.eraser.click();
    drawDot(f, { x: 100, y: 100 });
    expect(f.strokes()).toEqual([withDrawing[1]]);
    f.undo.click();
    expect(f.strokes()).toEqual(withDrawing);
    f.clear.click();
    expect(f.strokes()).toEqual([]);
    expect(f.undo.disabled).toBe(false);
    f.undo.click();
    expect(f.strokes()).toEqual(withDrawing);
    f.undo.click();
    expect(f.strokes()).toEqual([original]);
    expect(f.undo.disabled).toBe(true);
    const count = f.transactions.length;
    f.undo.click();
    expect(f.transactions).toHaveLength(count);
  });

  test("eraser cuts only the swept portion of a sparse stroke and previews the same surviving ink", () => {
    const line = { ...stroke, points: [
      { x: 100, y: 100, pressure: 0.2 }, { x: 900, y: 100, pressure: 0.8 },
    ], width: 8 };
    const untouched = dotStroke("untouched", 200, 300);
    const f = canvasFixture({ initial: [line, untouched] });
    f.eraser.click();
    f.pointer("pointerdown", { x: 500, y: 40 });
    f.pointer("pointermove", { x: 500, y: 160 });
    const previewPaths = f.svg.childNodes.filter((node) => node.localName === "path").map(attrsOf);
    expect(previewPaths).toHaveLength(2);
    expect(f.transactions).toHaveLength(0);
    f.pointer("pointerup", { x: 500, y: 160, pressure: 0 });
    const remaining = f.strokes();
    expect(remaining).toHaveLength(3);
    expect(remaining[0].points[0]).toEqual(line.points[0]);
    expect(remaining[0].points.at(-1).x).toBeCloseTo(483.5, 2);
    expect(remaining[1].points[0].x).toBeCloseTo(516.5, 2);
    expect(remaining[1].points.at(-1)).toEqual(line.points.at(-1));
    expect(remaining.slice(0, 2).every((item) => item.width === 8 && item.color === line.color)).toBe(true);
    expect(f.svg.childNodes.filter((node) => node.localName === "path").map(attrsOf)).toEqual(previewPaths);
    expect(previewPaths.map((attrs) => attrs["stroke-width"])).toEqual(["5", "5"]);
    expect(remaining[2]).toEqual(untouched);
    expect(new Set(remaining.map((item) => item.id)).size).toBe(remaining.length);
    const roundTrip = markdownToDoc(docToMarkdown(f.editor.state.doc.toJSON()));
    expect(JSON.parse(roundTrip.content[0].attrs.strokesJson)).toEqual(remaining);
    expect(f.transactions).toHaveLength(1);
    f.undo.click();
    expect(f.strokes()).toEqual([line, untouched]);
  });

  test("eraser sweeps hit dots and crossing ink between sparse pointer samples", () => {
    const crossing = {
      ...dotStroke("crossing"),
      points: [{ x: 200, y: 20, pressure: 0.5 }, { x: 200, y: 180, pressure: 0.5 }],
    };
    const parallel = {
      ...crossing, id: "parallel",
      points: [{ x: 20, y: 200, pressure: 0.5 }, { x: 300, y: 200, pressure: 0.5 }],
    };
    const thick = { ...dotStroke("thick", 300, 128), width: 48 };
    const initial = [dotStroke("dot"), crossing, parallel, thick];
    const f = canvasFixture({ initial });
    f.eraser.click();
    f.pointer("pointerdown", { x: 20, y: 100 });
    f.pointer("pointerup", { x: 400, y: 100, pressure: 0 });
    expect(f.strokes()).toHaveLength(3);
    expect(f.strokes()[0].points).toEqual([
      { x: 200, y: 20, pressure: 0.5 }, { x: 200, y: 84.75, pressure: 0.5 },
    ]);
    expect(f.strokes()[1].points).toEqual([
      { x: 200, y: 115.25, pressure: 0.5 }, { x: 200, y: 180, pressure: 0.5 },
    ]);
    expect(f.strokes()[2]).toEqual(parallel);
    f.undo.click();
    expect(f.strokes()).toEqual(initial);
  });

  test("eraser tap preserves both ends of a line without reconnecting them", () => {
    const line = { ...dotStroke("line"), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 500, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
    ] };
    const f = canvasFixture({ initial: [line] });
    f.eraser.click();
    drawDot(f, { x: 500, y: 100 });
    expect(f.strokes()).toHaveLength(2);
    expect(f.strokes()[0].points.at(-1).x).toBe(484.75);
    expect(f.strokes()[1].points[0].x).toBe(515.25);
    f.pen.click();
    drawDot(f, { x: 700, y: 300 });
    expect(f.strokes()).toHaveLength(3);
    f.undo.click();
    expect(f.strokes()).toHaveLength(2);
    f.undo.click();
    expect(f.strokes()).toEqual([line]);
  });

  test("eraser cuts a retraced polyline at each crossing and retains surviving vertices", () => {
    const line = { ...dotStroke("zigzag"), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
      { x: 900, y: 300, pressure: 0.5 }, { x: 100, y: 300, pressure: 0.5 },
    ] };
    const f = canvasFixture({ initial: [line] });
    f.eraser.click();
    f.pointer("pointerdown", { x: 500, y: 20 });
    f.pointer("pointerup", { x: 500, y: 400, pressure: 0 });
    expect(f.strokes()).toHaveLength(3);
    expect(f.strokes()[1].points).toEqual([
      { x: 515.25, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
      { x: 900, y: 300, pressure: 0.5 }, { x: 515.25, y: 300, pressure: 0.5 },
    ]);
    expect(f.strokes().at(-1).points.at(-1)).toEqual(line.points.at(-1));
  });

  test.each([false, true])("eraser clips parallel and diagonal sweeps without deleting distant ink (diagonal=%s)", (diagonal) => {
    const line = { ...dotStroke("line"), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
    ] };
    const f = canvasFixture({ initial: [line] });
    f.eraser.click();
    f.pointer("pointerdown", { x: 400, y: diagonal ? 50 : 100 });
    f.pointer("pointerup", { x: 600, y: diagonal ? 150 : 100, pressure: 0 });
    expect(f.strokes()).toHaveLength(2);
    expect(f.strokes()[0].points[0]).toEqual(line.points[0]);
    expect(f.strokes()[0].points.at(-1).x).toBeLessThan(500);
    expect(f.strokes()[1].points[0].x).toBeGreaterThan(500);
    expect(f.strokes()[1].points.at(-1)).toEqual(line.points.at(-1));
  });

  test("eraser rebases on remote ink and unrelated attributes, and read-only cancels the preview", () => {
    const line = { ...dotStroke("line"), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
    ] };
    const f = canvasFixture({ initial: [line] });
    f.eraser.click();
    f.pointer("pointerdown", { x: 500, y: 100 });
    const remote = dotStroke("remote", 200, 300);
    f.externalAttrs({ strokesJson: JSON.stringify([line, remote]), other: "remote" });
    f.pointer("pointerup", { x: 500, y: 100, pressure: 0 });
    expect(f.strokes()).toHaveLength(3);
    expect(f.strokes().at(-1)).toEqual(remote);
    expect(f.attrs().other).toBe("remote");
    f.undo.click();
    expect(f.strokes()).toEqual([line, remote]);
    f.pointer("pointerdown", { x: 500, y: 100 });
    f.setEditable(false, false);
    f.pointer("pointerup", { x: 500, y: 100, pressure: 0 });
    expect(f.strokes()).toEqual([line, remote]);
    expect(f.transactions).toHaveLength(2);
  });

  test("eraser refuses fragmentation beyond the stroke budget without truncating or showing doomed ink", () => {
    const line = { ...dotStroke("line"), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
    ] };
    const initial = [line, ...Array.from({ length: MAX_HANDWRITING_STROKES - 1 }, (_, index) => dotStroke(`dot-${index}`, 200, 300))];
    const f = canvasFixture({ initial });
    f.eraser.click();
    f.pointer("pointerdown", { x: 500, y: 100 });
    expect(f.svg.childNodes.filter((node) => node.localName === "path")).toHaveLength(1);
    f.pointer("pointerup", { x: 500, y: 100, pressure: 0 });
    expect(f.strokes()).toEqual(initial);
    expect(f.transactions).toHaveLength(0);
    expect(f.status.hidden).toBe(false);
    expect(f.undo.disabled).toBe(true);
    // Erasing a whole dot still works and releases capacity.
    drawDot(f, { x: 200, y: 300 });
    expect(f.strokes()).toEqual([line]);
  });

  test("eraser retains 160-character IDs and does not generate duplicate fragment IDs on repeated cuts", () => {
    const line = { ...dotStroke("a".repeat(160)), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
    ] };
    const f = canvasFixture({ initial: [line] });
    f.eraser.click();
    drawDot(f, { x: 400, y: 100 });
    drawDot(f, { x: 600, y: 100 });
    expect(f.strokes()).toHaveLength(3);
    expect(f.strokes()[0].id).toBe(line.id);
    expect(new Set(f.strokes().map((item) => item.id)).size).toBe(3);
    expect(normalizeHandwritingStrokes(f.strokes())).toEqual(f.strokes());
    f.undo.click();
    f.undo.click();
    expect(f.strokes()).toEqual([line]);
  });

  test("eraser refuses extra cut points at the total point budget without deleting unrelated ink", () => {
    const line = { ...dotStroke("line"), points: [
      { x: 100, y: 100, pressure: 0.5 }, { x: 900, y: 100, pressure: 0.5 },
    ] };
    const initial = [line];
    let remaining = MAX_HANDWRITING_POINTS_TOTAL - 2;
    while (remaining > 0) {
      const count = Math.min(MAX_HANDWRITING_POINTS_PER_STROKE, remaining);
      initial.push({ ...dotStroke(`filler-${initial.length}`), points: Array.from({ length: count }, () => ({ x: 200, y: 300, pressure: 0.5 })) });
      remaining -= count;
    }
    const f = canvasFixture({ initial });
    f.eraser.click();
    drawDot(f, { x: 500, y: 100 });
    expect(f.strokes()).toEqual(initial);
    expect(f.transactions).toHaveLength(0);
    expect(f.status.hidden).toBe(false);
  });

  test("eraser handles zero-length paths without NaN or affecting distant ink", () => {
    const zero = { ...dotStroke("zero"), points: [
      { x: 100, y: 100, pressure: 0 }, { x: 100, y: 100, pressure: 1 },
    ] };
    const distant = dotStroke("distant", 500, 300);
    const f = canvasFixture({ initial: [zero, distant] });
    f.eraser.click();
    drawDot(f, { x: 100, y: 100 });
    expect(f.strokes()).toEqual([distant]);
    expect(f.svg.childNodes.map(attrsOf).some((attrs) => JSON.stringify(attrs).includes("NaN"))).toBe(false);
    f.undo.click();
    expect(f.strokes()).toEqual([zero, distant]);
  });

  test("an eraser gesture that hits nothing does not consume an undo step", () => {
    const f = canvasFixture();
    drawDot(f, { x: 100, y: 100 });
    f.eraser.click();
    drawDot(f, { x: 800, y: 400 });
    expect(f.transactions).toHaveLength(1);
    f.undo.click();
    expect(f.strokes()).toEqual([]);
    expect(f.undo.disabled).toBe(true);
  });

  test("commits on fresh remote state, preserves other attrs, and invalidates history on external ink changes", () => {
    const f = canvasFixture();
    f.pointer("pointerdown");
    const remote = dotStroke("remote");
    f.externalAttrs({ strokesJson: JSON.stringify([remote]), other: "remote attribute" });
    f.pointer("pointerup", { pressure: 0 });
    expect(f.strokes()).toHaveLength(2);
    expect(f.strokes()[0]).toEqual(remote);
    expect(f.attrs().other).toBe("remote attribute");
    f.externalAttrs({ other: "newer unrelated attribute" });
    f.undo.click();
    expect(f.strokes()).toEqual([remote]);
    expect(f.attrs().other).toBe("newer unrelated attribute");
    drawDot(f, { x: 600 });
    f.externalAttrs({ strokesJson: JSON.stringify([remote, dotStroke("remote-2", 900, 400)]) });
    expect(f.undo.disabled).toBe(true);
    f.undo.click();
    expect(f.strokes().map((item) => item.id)).toEqual(["remote", "remote-2"]);
  });

  test("destroy discards a captured draft without dispatch and removes editor/window listeners", () => {
    const f = canvasFixture();
    f.pointer("pointerdown");
    f.view.destroy();
    expect(f.transactions).toHaveLength(0);
    expect(f.surface.captures.size).toBe(0);
    expect([...f.listeners.values()].every((handlers) => handlers.size === 0)).toBe(true);
    fire(f.doc.defaultView, "blur");
    fire(f.view.dom, "focusout");
    f.pointer("pointerup");
    f.clear.click();
    drawDot(f);
    f.setEditable(false, false);
    expect(f.transactions).toHaveLength(0);
    expect(f.view.update(f.editor.state.doc.nodeAt(0))).toBe(false);
  });

  test("stale positions and replacement canvas IDs cannot receive a draft from the old NodeView", () => {
    for (const kind of ["throw", "undefined", "replacement"]) {
      const f = canvasFixture();
      f.pointer("pointerdown");
      if (kind === "replacement") f.externalAttrs({ id: "replacement" }, false);
      else f.setPos(kind === "throw" ? "throw" : undefined);
      f.pointer("pointerup");
      expect(f.transactions).toHaveLength(0);
      expect(f.strokes()).toEqual([]);
    }
  });

  test("capture loss from another pointer does not finish the active pen stroke", () => {
    const f = canvasFixture();
    f.pointer("pointerdown", { pointerId: 1, x: 100, y: 100 });
    fire(f.surface, "lostpointercapture", { pointerId: 2 });
    expect(f.transactions).toHaveLength(0);
    expect(f.surface.captures.has(1)).toBe(true);
    f.pointer("pointermove", { pointerId: 1, x: 200, y: 100 });
    f.pointer("pointerup", { pointerId: 1, x: 200, y: 100, pressure: 0 });
    expect(f.transactions).toHaveLength(1);
    expect(f.strokes()[0].points.map(({ x, y }) => [x, y])).toEqual([[100, 100], [200, 100]]);
  });

  test("pointer cancellation never invents a final coordinate and repeated capture loss commits once", () => {
    const f = canvasFixture();
    f.pointer("pointerdown", { x: 120, y: 200 });
    f.pointer("pointercancel", { x: 0, y: 0 });
    expect(f.strokes()[0].points).toEqual([{ x: 120, y: 200, pressure: 0.5 }]);
    fire(f.surface, "lostpointercapture", { pointerId: 1 });
    expect(f.transactions).toHaveLength(1);
    f.pointer("pointerdown", { x: 200 });
    fire(f.doc.defaultView, "blur");
    expect(f.transactions).toHaveLength(2);
  });
});

describe("handwriting input limits", () => {
  test("a full canvas exposes its limit and blocks new ink while eraser and undo still work", () => {
    const initial = Array.from({ length: MAX_HANDWRITING_STROKES }, (_, i) => dotStroke(`dot-${i}`, i + 100, 100));
    const f = canvasFixture({ initial });
    expect(f.pen.disabled).toBe(true);
    expect(f.status.hidden).toBe(false);
    expect(f.status.textContent).toContain("Canvas limit reached");
    expect(f.pan.disabled).toBe(false);
    drawDot(f);
    expect(f.transactions).toHaveLength(0);
    expect(f.strokes()).toEqual(initial);
    f.eraser.click();
    drawDot(f, { x: 100, y: 100 });
    expect(f.strokes().length).toBeLessThan(MAX_HANDWRITING_STROKES);
    expect(f.pen.disabled).toBe(false);
    f.undo.click();
    expect(f.strokes()).toEqual(initial);
    expect(f.status.hidden).toBe(false);
  });

  test("stops at the remaining total point budget without truncating previous strokes or drawing a doomed preview", () => {
    const initial = Array.from({ length: 10 }, (_, i) => ({
      ...dotStroke(`long-${i}`),
      points: Array.from({ length: i === 0 ? 1997 : 2000 }, (_, j) => ({ x: j % 1024, y: 100, pressure: 0.5 })),
    }));
    const f = canvasFixture({ initial });
    f.pointer("pointerdown", { x: 1, y: 200 });
    f.pointer("pointermove", { getCoalescedEvents: () => [2, 3, 4, 5].map((x) => ({
      clientX: 100 + x / 2, clientY: 150, pressure: 0.5,
    })) });
    expect(f.strokes().slice(0, -1)).toEqual(initial);
    expect(f.strokes().at(-1).points.map((point) => point.x)).toEqual([1, 2, 3]);
    expect(f.strokes().reduce((count, item) => count + item.points.length, 0)).toBe(MAX_HANDWRITING_POINTS_TOTAL);
    expect(f.surface.captures.size).toBe(0);
    expect(f.pen.disabled).toBe(true);
    expect(f.status.hidden).toBe(false);
    f.pointer("pointerup", { x: 5, y: 200 });
    expect(f.transactions).toHaveLength(1);
    f.undo.click();
    expect(f.strokes()).toEqual(initial);
    expect(f.pen.disabled).toBe(false);
  });

  test("per-stroke capacity finishes the accepted ink with visible feedback instead of replacing its tail", () => {
    const f = canvasFixture();
    f.pointer("pointerdown", { x: 0, y: 50 });
    f.pointer("pointermove", { getCoalescedEvents: () =>
      Array.from({ length: MAX_HANDWRITING_POINTS_PER_STROKE + 5 }, (_, i) => ({
        clientX: 100 + ((i + 1) % 1024) / 2, clientY: 75, pressure: 0.5,
      })),
    });
    expect(f.strokes()[0].points).toHaveLength(MAX_HANDWRITING_POINTS_PER_STROKE);
    expect(f.strokes()[0].points.at(-1).x).toBe((MAX_HANDWRITING_POINTS_PER_STROKE - 1) % 1024);
    expect(f.status.hidden).toBe(false);
    expect(f.status.textContent).toContain("points/stroke");
    expect(f.surface.captures.size).toBe(0);
    f.pointer("pointerup");
    expect(f.transactions).toHaveLength(1);
    drawDot(f, { x: 500, y: 300 });
    expect(f.strokes()).toHaveLength(2);
    expect(f.status.hidden).toBe(true);
  });
});


describe("handwriting canvas layouts", () => {
  test("defaults legacy and inserted canvases to window mode and bounds imported dimensions", () => {
    expect(createHandwritingCanvasAttributes()).toMatchObject({ layout: "window", height: 512 });
    expect(normalizeHandwritingCanvasAttributes({ id: "old", strokesJson: "[]" }))
      .toEqual({ id: "old", strokesJson: "[]", layout: "window", height: 512, windowWidth: null, windowHeight: null });
    expect(normalizeHandwritingCanvasLayout("page")).toBe("page");
    expect(normalizeHandwritingCanvasLayout("<script>")).toBe("window");
    expect(normalizeHandwritingCanvasHeight(Infinity)).toBe(512);
    expect(normalizeHandwritingCanvasHeight(-10)).toBe(512);
    expect(normalizeHandwritingCanvasHeight(90000)).toBe(MAX_HANDWRITING_CANVAS_HEIGHT);
  });

  test.each(["window", "page"])("round-trips %s layout, tall ink, and surrounding prose through Markdown", (layout) => {
    const tallStroke = dotStroke("tall", 200, 1100);
    const attrs = createHandwritingCanvasAttributes([stroke, tallStroke], { layout, height: 1400 });
    const markdown = `Before canvas\n\n${handwritingCanvasToMarkdown(attrs)}\n\nAfter canvas`;
    const doc = markdownToDoc(markdown);
    expect(doc.content[1]).toMatchObject({ type: HANDWRITING_CANVAS_NODE_TYPE, attrs });
    expect(doc.content[0].content[0].text).toBe("Before canvas");
    expect(doc.content[2].content[0].text).toBe("After canvas");
    expect(markdownToDoc(docToMarkdown(doc))).toEqual(doc);
    expect(handwritingCanvasToSvg(attrs)).toContain('viewBox="0 0 1024 1400"');
    expect(handwritingCanvasToSvg(attrs)).toContain('cy="1100"');
    const schema = getSchema([StarterKit, HandwritingCanvas]);
    const node = schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create(attrs);
    const serialized = JSON.stringify(schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].spec.toDOM(node));
    expect(serialized).toContain(`"data-layout":"${layout}"`);
    expect(serialized).toContain('"data-canvas-height":1400');
    expect(serialized).toContain('"cy":1100');
  });

  test("switches page and window with reversible decorations while preserving all text and ink", () => {
    const f = canvasFixture({ initial: [stroke] });
    const before = f.editor.state.doc.toJSON();
    expect(f.plugin.props.decorations(f.editor.state)).toBeNull();
    f.pageCanvas.click();
    expect(f.attrs().layout).toBe("page");
    expect(f.view.dom.dataset.layout).toBe("page");
    expect(f.pageCanvas.getAttribute("aria-pressed")).toBe("true");
    expect(f.plugin.props.attributes(f.editor.state)).toEqual({ "data-handwriting-page": "true" });
    const decorations = f.plugin.props.decorations(f.editor.state).find();
    expect(decorations).toHaveLength(1);
    expect(decorations[0].from).toBe(1);
    expect(decorations[0].type.attrs.style).toBe("display:none");
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph");
    expect(f.strokes()).toEqual([stroke]);
    f.windowCanvas.click();
    expect(f.attrs().layout).toBe("window");
    expect(f.view.dom.dataset.layout).toBe("window");
    expect(f.plugin.props.decorations(f.editor.state)).toBeNull();
    expect(f.plugin.props.attributes(f.editor.state)).toEqual({});
    expect(f.editor.state.doc.toJSON()).toEqual(before);
  });

  test("page mode blocks text replacement, deletion, paste and mobile beforeinput while retaining ink and prose", () => {
    const f = canvasFixture({ initial: [stroke] });
    f.pageCanvas.click();
    expect(f.editor.state.selection).toBeInstanceOf(NodeSelection);
    const before = f.editor.state.doc.toJSON();
    for (const key of ["Backspace", "Delete", "Enter", "x"]) expect(f.key(key)).toBe(true);
    expect(f.key("Backspace", { metaKey: true })).toBe(true);
    expect(f.type("replacement")).toBe(true);
    expect(f.plugin.props.handlePaste(f.editor.view, new Event("paste"))).toBe(true);
    for (const inputType of ["insertText", "insertCompositionText", "insertFromPaste", "insertParagraph", "deleteContentBackward", "deleteContentForward"]) {
      const event = new Event("beforeinput", { cancelable: true });
      Object.assign(event, { inputType });
      expect(f.plugin.props.handleDOMEvents.beforeinput(f.editor.view, event)).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    }
    const cut = new Event("cut", { cancelable: true });
    expect(f.plugin.props.handleDOMEvents.cut(f.editor.view, cut)).toBe(true);
    expect(cut.defaultPrevented).toBe(true);
    // Keyboard navigation/Select All can still reach a hidden text selection;
    // it must not turn page mode into invisible prose editing either.
    f.editor.view.dispatch(f.editor.state.tr.setSelection(TextSelection.create(f.editor.state.doc, 2)));
    expect(f.type("hidden edit")).toBe(true);
    expect(f.key("Delete")).toBe(true);
    expect(f.editor.state.doc.toJSON()).toEqual(before);
  });

  test("page mode passes modifier shortcuts and native history events through, including real undo/redo", () => {
    const f = canvasFixture({ initial: [stroke], plugins: [history()] });
    f.pageCanvas.click();
    drawDot(f, { x: 300, y: 300 });
    const beforeUndo = f.editor.state.doc.toJSON();
    for (const properties of [{ ctrlKey: true }, { metaKey: true }]) {
      for (const key of ["z", "y", "a", "c", "b", "v"]) expect(f.key(key, properties)).toBe(false);
    }
    for (const inputType of ["historyUndo", "historyRedo"]) {
      const event = new Event("beforeinput", { cancelable: true });
      Object.assign(event, { inputType });
      expect(f.plugin.props.handleDOMEvents.beforeinput(f.editor.view, event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(undo(f.editor.state, f.editor.view.dispatch)).toBe(true);
    expect(f.strokes()).toEqual([stroke]);
    expect(redo(f.editor.state, f.editor.view.dispatch)).toBe(true);
    expect(f.editor.state.doc.toJSON()).toEqual(beforeUndo);
  });

  test("returning to window restores a text cursor instead of replacing the selected canvas on typing or deletion", () => {
    const f = canvasFixture({ initial: [stroke] });
    f.pageCanvas.click();
    f.windowCanvas.click();
    expect(f.editor.state.selection).toBeInstanceOf(TextSelection);
    expect(f.editor.state.selection.empty).toBe(true);
    expect(f.type("!")).toBe(false);
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph!");
    expect(f.key("Backspace")).toBe(false);
    // A collapsed cursor's character deletion is native DOM input, not baseKeymap.
    const cursor = f.editor.state.selection.from;
    f.editor.view.dispatch(f.editor.state.tr.delete(cursor - 1, cursor));
    expect(f.key("Delete")).toBe(false);
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph");
    expect(f.strokes()).toEqual([stroke]);
    // Window mode still allows deliberately selecting/deleting the canvas.
    f.editor.view.dispatch(f.editor.state.tr.setSelection(NodeSelection.create(f.editor.state.doc, 0)));
    expect(f.key("Delete")).toBe(false);
    expect(f.editor.state.doc.firstChild.type.name).toBe("paragraph");
  });

  test.each([null, ""])("returning to window makes canvas-only/empty-prose documents writable (%s)", (trailingText) => {
    const f = canvasFixture({ initial: [stroke], layout: "page", trailingText });
    f.windowCanvas.click();
    expect(f.editor.state.selection).toBeInstanceOf(TextSelection);
    expect(f.editor.state.doc.childCount).toBe(2);
    expect(f.type("Body")).toBe(false);
    expect(f.editor.state.doc.child(1).textContent).toBe("Body");
    expect(f.strokes()).toEqual([stroke]);
  });

  test("window and read-only modes do not consume ordinary editor input events", () => {
    for (const options of [{}, { layout: "page", editable: false }]) {
      const f = canvasFixture(options);
      const event = new Event("beforeinput", { cancelable: true });
      Object.assign(event, { inputType: "insertText" });
      expect(f.plugin.props.handleKeyDown(f.editor.view, Object.assign(new Event("keydown"), { key: "Backspace" }))).toBe(false);
      expect(f.plugin.props.handleTextInput(f.editor.view, 0, 0, "x")).toBe(false);
      expect(f.plugin.props.handlePaste(f.editor.view, new Event("paste"))).toBe(false);
      expect(f.plugin.props.handleDOMEvents.beforeinput(f.editor.view, event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
  });

  test("finishes an active stroke before changing layout without overwriting other attributes", () => {
    const f = canvasFixture();
    f.pointer("pointerdown", { x: 40, y: 60 });
    f.pageCanvas.click();
    expect(f.attrs()).toMatchObject({ layout: "page", other: "original" });
    expect(f.strokes()[0].points).toEqual([{ x: 40, y: 60, pressure: 0.5 }]);
    expect(f.surface.captures.size).toBe(0);
    const count = f.transactions.length;
    f.pageCanvas.click();
    expect(f.transactions).toHaveLength(count);
    f.undo.click();
    expect(f.strokes()).toEqual([]);
    expect(f.attrs().layout).toBe("page");
  });

  test("keeps tall page ink writable in window mode without stretching or clipping its coordinates", () => {
    const f = canvasFixture({ height: 1400, initial: [dotStroke("tall", 200, 1100)] });
    const scale = 256 / 1400;
    const left = 100 + (512 - 1024 * scale) / 2;
    const point = { clientX: left + 740 * scale, clientY: 50 + 900 * scale };
    f.pointer("pointerdown", point);
    f.pointer("pointerup", { ...point, pressure: 0 });
    expect(f.strokes()[0].points[0].y).toBe(1100);
    expect(f.strokes()[1].points).toEqual([{ x: 740, y: 900, pressure: 0.5 }]);
    expect(f.attrs().height).toBe(1400);
    expect(f.svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
  });

  test("read-only page layouts preserve visible prose and prevent layout writes", () => {
    const f = canvasFixture({ editable: false, layout: "page", initial: [stroke] });
    expect(f.windowCanvas.disabled).toBe(true);
    expect(f.pageCanvas.disabled).toBe(true);
    expect(f.plugin.props.decorations(f.editor.state)).toBeNull();
    expect(f.plugin.props.attributes(f.editor.state)).toEqual({});
    f.windowCanvas.click();
    expect(f.attrs().layout).toBe("page");
    expect(f.transactions).toHaveLength(0);
    f.setEditable(true);
    expect(f.plugin.props.decorations(f.editor.state).find()).toHaveLength(1);
    f.windowCanvas.click();
    expect(f.plugin.props.decorations(f.editor.state)).toBeNull();
  });

  test("receives remote layout updates without generating additional document changes", () => {
    const f = canvasFixture({ initial: [stroke] });
    f.externalAttrs({ layout: "page" });
    expect(f.view.dom.dataset.layout).toBe("page");
    f.externalAttrs({ layout: "window" });
    expect(f.view.dom.dataset.layout).toBe("window");
    expect(f.strokes()).toEqual([stroke]);
    expect(f.transactions).toHaveLength(0);
  });

  test("preserves the ancestor chain for a page canvas nested in a quote", () => {
    const f = canvasFixture();
    const doc = f.schema.node("doc", null, [
      f.schema.node("paragraph", null, [f.schema.text("Before")]),
      f.schema.node("blockquote", null, [
        f.schema.node("paragraph", null, [f.schema.text("Inside before")]),
        f.schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create({ id: "nested", layout: "page" }),
        f.schema.node("paragraph", null, [f.schema.text("Inside after")]),
      ]),
      f.schema.node("paragraph", null, [f.schema.text("After")]),
    ]);
    const state = EditorState.create({ schema: f.schema, doc });
    const hidden = f.plugin.props.decorations(state).find();
    expect(hidden).toHaveLength(4);
    expect(hidden.every((decoration) => state.doc.nodeAt(decoration.from).type.name === "paragraph")).toBe(true);
    expect(state.doc.textContent).toBe("BeforeInside beforeInside afterAfter");
  });
});

// Resize cases model the figure's border-box width and surface's border-box
// height separately. Keep the original fixture rectangles for existing ink tests.
const resizeFixture = (options = {}) => {
  const f = canvasFixture(options);
  const initialHeight = options.windowHeight ?? 258;
  f.view.dom.getBoundingClientRect = () => ({
    left: 80, top: 20,
    width: Math.min(parseFloat(f.view.dom.style.width) || options.windowWidth || 512, f.editor.view.dom.rect.width),
    height: 400,
  });
  f.surface.getBoundingClientRect = () => ({
    left: 93, top: 80, width: f.view.dom.getBoundingClientRect().width - 26,
    height: parseFloat(f.surface.style.height) || initialHeight,
  });
  f.svg.getBoundingClientRect = () => {
    const rect = f.surface.getBoundingClientRect();
    return { left: rect.left + 1, top: rect.top + 1, width: rect.width - 2, height: rect.height - 2 };
  };
  fire(f.doc.defaultView, "resize");
  return f;
};

const expectResizeIdle = (f, attributes, count = 0) => {
  expect(f.transactions).toHaveLength(count);
  expect(f.attrs()).toEqual(attributes);
  expect(f.resizeHandle.captures.size).toBe(0);
};

describe("handwriting window dimensions", () => {
  test("defaults legacy/schema/insertion dimensions to null and normalizes independent pixel bounds", () => {
    expect(createHandwritingCanvasAttributes()).toMatchObject({ windowWidth: null, windowHeight: null });
    const schema = getSchema([StarterKit, HandwritingCanvas]);
    expect(schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create({ id: "legacy" }).attrs)
      .toMatchObject({ windowWidth: null, windowHeight: null });
    for (const [normalize, minimum] of [[normalizeHandwritingWindowWidth, 240], [normalizeHandwritingWindowHeight, 180]]) {
      for (const value of [undefined, null, "", "   ", NaN, Infinity, -Infinity, "invalid", "240px", {}, [], true, false]) {
        expect(normalize(value)).toBeNull();
      }
      for (const value of [-100, 0, minimum - 1, String(minimum)]) expect(normalize(value)).toBe(minimum);
      expect(normalize(640)).toBe(640);
      expect(normalize(" 720 ")).toBe(720);
      expect(normalize(9000)).toBe(4096);
    }
    expect(normalizeHandwritingCanvasAttributes({ id: "sized", strokesJson: "[]", height: 2200, windowWidth: "9999", windowHeight: 20 }))
      .toMatchObject({ height: 2200, windowWidth: 4096, windowHeight: 180 });
    expect(createHandwritingCanvasAttributes([], { windowWidth: 9000, windowHeight: 1 }))
      .toMatchObject({ windowWidth: 4096, windowHeight: 180 });
  });

  test.each(["window", "page"])("round-trips explicit and automatic %s dimensions through Markdown and HTML attributes", (layout) => {
    for (const dimensions of [{ windowWidth: 640, windowHeight: 360 }, { windowWidth: null, windowHeight: null }]) {
      const attrs = createHandwritingCanvasAttributes([dotStroke("tall", 300, 1900)], { layout, height: 2200, ...dimensions });
      const markdown = handwritingCanvasToMarkdown(attrs);
      const encoded = JSON.parse(markdown.split("\n")[1]);
      expect(encoded).toMatchObject(dimensions);
      const doc = markdownToDoc(markdown);
      expect(doc.content[0].attrs).toEqual(attrs);
      expect(markdownToDoc(docToMarkdown(doc))).toEqual(doc);

      const schema = getSchema([StarterKit, HandwritingCanvas]);
      const figure = DOMSerializer.fromSchema(schema).serializeNode(schema.nodes[HANDWRITING_CANVAS_NODE_TYPE].create(attrs), { document: testDocument() });
      for (const [name, value] of Object.entries(dimensions)) {
        const dataName = name === "windowWidth" ? "data-window-width" : "data-window-height";
        expect(figure.getAttribute(dataName)).toBe(value === null ? null : String(value));
      }
      // Exercise the same attribute parsers Tiptap uses for imported figures.
      const definitions = HandwritingCanvas.config.addAttributes.call({});
      const imported = Object.fromEntries(Object.entries(definitions).map(([name, spec]) => [name, spec.parseHTML(figure)]));
      expect(normalizeHandwritingCanvasAttributes(imported)).toEqual(attrs);
      expect(figure.childNodes[1].getAttribute("viewBox")).toBe("0 0 1024 2200");
    }
  });
});

describe("handwriting window resize NodeView", () => {
  test("appends the accessible resize row after the original four children", () => {
    const f = resizeFixture();
    expect(f.view.dom.childNodes).toEqual([f.toolbar, f.surface, f.status, f.pageHint, f.resizeRow]);
    expect(f.resizeRow.className).toBe("edgeever-handwriting-resize");
    expect(f.resizeHandle.localName).toBe("button");
    expect(f.resizeHandle.type).toBe("button");
    expect(f.resizeHandle.getAttribute("aria-label")).toBeTruthy();
    expect(f.resizeHandle.getAttribute("title")).toBeNull();
    expect(f.resizeRow.childNodes.slice(0, -1).every((child) => child.textContent.length > 0 && child.localName !== "button")).toBe(true);
    expect(f.view.dom.style.cssText).toContain("max-width:100%");
    expect(f.resizeRow.hidden).toBe(false);
    expect(f.resizeRow.style.display).toBe("flex");
  });

  test("previews without transactions and commits outer width and surface height exactly once on pointerup", () => {
    const f = resizeFixture({ initial: [stroke] });
    const before = { ...f.attrs() };
    expect(f.resize("pointerdown").defaultPrevented).toBe(true);
    expect(f.doc.activeElement).toBe(f.resizeHandle);
    expect(f.resizeHandle.captures.has(7)).toBe(true);
    f.resize("pointermove", { dx: -64, dy: 64 });
    expect(f.view.dom.style.width).toBe("448px");
    expect(f.surface.style.height).toBe("322px");
    expect(f.transactions).toHaveLength(0);
    expect(f.attrs()).toEqual(before);
    f.resize("pointerup", { dx: -64, dy: 64 });
    expect(f.transactions).toHaveLength(1);
    expect(f.attrs()).toMatchObject({ windowWidth: 448, windowHeight: 322, other: "original" });
    expect(f.strokes()).toEqual([stroke]);
    expect(f.resizeHandle.captures.size).toBe(0);
    f.resize("pointerup", { dx: -64, dy: 64 });
    f.resize("lostpointercapture");
    expect(f.transactions).toHaveLength(1);
    expect(f.editor.state.doc.child(1).textContent).toBe("Untouched paragraph");
  });

  test("a click without movement leaves automatic dimensions automatic", () => {
    const f = resizeFixture();
    const before = { ...f.attrs() };
    f.resize("pointerdown");
    f.resize("pointerup");
    expectResizeIdle(f, before);
  });

  test.each([{ button: 1 }, { button: 2 }, { isPrimary: false }])("ignores an ineligible resize pointer %j", (properties) => {
    const f = resizeFixture();
    const before = { ...f.attrs() };
    expect(f.resize("pointerdown", properties).defaultPrevented).toBe(false);
    f.resize("pointermove", { dx: -64, dy: 64 });
    f.resize("pointerup", { dx: -64, dy: 64 });
    expectResizeIdle(f, before);
  });

  test("filters competing pointer IDs for moves, releases, cancellation and capture loss", () => {
    const f = resizeFixture();
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
      f.resize(type, { pointerId: 8, dx: -200, dy: 200 });
    }
    expect(f.view.dom.style.width).toBe("448px");
    expect(f.surface.style.height).toBe("322px");
    expect(f.transactions).toHaveLength(0);
    expect(f.resizeHandle.captures.has(7)).toBe(true);
    f.resize("pointerup", { dx: -64, dy: 64 });
    expect(f.transactions).toHaveLength(1);
    expect(f.attrs()).toMatchObject({ windowWidth: 448, windowHeight: 322 });
  });

  test.each(["pointercancel", "lostpointercapture", "Escape", "blur"])("%s cancels preview and restores saved dimensions without dispatch", (reason) => {
    const f = resizeFixture({ windowWidth: 480, windowHeight: 300 });
    const before = { ...f.attrs() };
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    if (reason === "Escape") f.resizeKey("Escape");
    else if (reason === "blur") fire(f.doc.defaultView, "blur");
    else f.resize(reason);
    expectResizeIdle(f, before);
    expect(f.view.dom.style.width).toBe("480px");
    expect(f.surface.style.height).toBe("300px");
    f.resize("pointerup", { dx: -64, dy: 64 });
    expectResizeIdle(f, before);
  });

  test("read-only mode hides resize controls, blocks pointer/keyboard writes and cancels active resize without an update event", () => {
    const f = resizeFixture();
    const before = { ...f.attrs() };
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    f.setEditable(false, false);
    expect(f.resizeRow.hidden).toBe(true);
    expect(f.resizeRow.style.display).toBe("none");
    expect(f.resizeHandle.disabled).toBe(true);
    expectResizeIdle(f, before);
    f.resize("pointerup", { dx: -64, dy: 64 });
    expect(f.resize("pointerdown").defaultPrevented).toBe(false);
    for (const key of ["ArrowRight", "ArrowDown", "Home", "End", "Enter", " "]) f.resizeKey(key);
    expectResizeIdle(f, before);
    f.setEditable(true, false);
    expect(f.resizeHandle.disabled).toBe(false);
    expect(f.resizeRow.style.display).toBe("flex");
  });

  test("destroy discards preview, releases capture and removes event effects", () => {
    const f = resizeFixture();
    const before = { ...f.attrs() };
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    f.view.destroy();
    expectResizeIdle(f, before);
    expect([...f.listeners.values()].every((handlers) => handlers.size === 0)).toBe(true);
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]) f.resize(type, { dx: -64, dy: 64 });
    f.resizeKey("ArrowRight");
    fire(f.doc.defaultView, "blur");
    fire(f.doc.defaultView, "resize");
    expectResizeIdle(f, before);
  });

  test.each([true, false])("commits on the latest remote ink and unrelated attrs (notify=%s)", (notify) => {
    const f = resizeFixture({ height: 2200 });
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    const remote = dotStroke("remote", 700, 1900);
    f.externalAttrs({ strokesJson: JSON.stringify([remote]), other: "remote attribute", height: 2400 }, notify);
    f.resize("pointerup", { dx: -64, dy: 64 });
    expect(f.transactions).toHaveLength(1);
    expect(f.attrs()).toMatchObject({ windowWidth: 448, windowHeight: 322, other: "remote attribute", height: 2400 });
    expect(f.strokes()).toEqual([remote]);
  });

  test.each([{ windowWidth: 400 }, { windowHeight: 400 }, { windowWidth: 400, windowHeight: 400 }])("remote dimension change %j cancels a concurrent preview", (dimensions) => {
    const f = resizeFixture();
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    f.externalAttrs(dimensions);
    const remote = { ...f.attrs() };
    expectResizeIdle(f, remote);
    f.resize("pointerup", { dx: -64, dy: 64 });
    expectResizeIdle(f, remote);
    expect(f.view.dom.style.width).toBe(dimensions.windowWidth ? `${dimensions.windowWidth}px` : "");
    expect(f.surface.style.height).toBe(dimensions.windowHeight ? `${dimensions.windowHeight}px` : "");
  });

  test.each([true, false])("page transition cancels resize and preserves saved dimensions on return (local=%s)", (local) => {
    const f = resizeFixture({ windowWidth: 480, windowHeight: 300, initial: [stroke] });
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -64, dy: 64 });
    if (local) f.pageCanvas.click();
    else f.externalAttrs({ layout: "page" });
    expect(f.attrs()).toMatchObject({ layout: "page", windowWidth: 480, windowHeight: 300 });
    expect(f.resizeHandle.captures.size).toBe(0);
    expect(f.resizeRow.hidden).toBe(true);
    expect(f.resizeRow.style.display).toBe("none");
    expect(f.resizeHandle.disabled).toBe(true);
    expect(f.view.dom.style.width).toBe("");
    const count = f.transactions.length;
    f.resize("pointerup", { dx: -64, dy: 64 });
    f.resize("pointerdown");
    f.resizeKey("End");
    expect(f.transactions).toHaveLength(count);
    f.windowCanvas.click();
    expect(f.view.dom.style.width).toBe("480px");
    expect(f.surface.style.height).toBe("300px");
    expect(f.resizeRow.hidden).toBe(false);
    expect(f.attrs()).toMatchObject({ layout: "window", windowWidth: 480, windowHeight: 300 });
    expect(f.strokes()).toEqual([stroke]);
  });

  test("clamps to the container and pixel bounds, persisting a 240px minimum in a narrower container", () => {
    const f = resizeFixture();
    f.resize("pointerdown");
    f.resize("pointermove", { dx: 9000, dy: 9000 });
    expect(f.view.dom.style.width).toBe("512px");
    expect(f.surface.style.height).toBe("4096px");
    f.resize("pointerup", { dx: 9000, dy: 9000 });
    expect(f.attrs()).toMatchObject({ windowWidth: 512, windowHeight: 4096 });
    const narrow = resizeFixture({ parentWidth: 200 });
    narrow.resize("pointerdown");
    narrow.resize("pointermove", { dx: -9000, dy: -9000 });
    expect(narrow.view.dom.getBoundingClientRect().width).toBe(200);
    expect(narrow.surface.style.height).toBe("180px");
    narrow.resize("pointerup", { dx: -9000, dy: -9000 });
    expect(narrow.attrs()).toMatchObject({ windowWidth: 240, windowHeight: 180 });
  });

  test("keyboard arrows use 16px steps and Shift uses 48px steps", () => {
    const f = resizeFixture({ windowWidth: 400, windowHeight: 300 });
    for (const [key, shiftKey, windowWidth, windowHeight] of [
      ["ArrowRight", false, 416, 300], ["ArrowDown", false, 416, 316],
      ["ArrowLeft", true, 368, 316], ["ArrowUp", true, 368, 268],
    ]) {
      const count = f.transactions.length;
      expect(f.resizeKey(key, { shiftKey }).defaultPrevented).toBe(true);
      expect(f.transactions).toHaveLength(count + 1);
      expect(f.attrs()).toMatchObject({ windowWidth, windowHeight });
    }
    expect(f.resizeKey("a").defaultPrevented).toBe(false);
    expect(f.transactions).toHaveLength(4);
  });

  test.each(["Enter", " ", "Home"])("keyboard %s resets both dimensions to automatic while preserving ink and logical extent", (key) => {
    const tall = dotStroke("tall", 200, 1900);
    const f = resizeFixture({ windowWidth: 400, windowHeight: 300, height: 2200, initial: [tall] });
    expect(f.resizeKey(key).defaultPrevented).toBe(true);
    expect(f.transactions).toHaveLength(1);
    expect(f.attrs()).toMatchObject({ windowWidth: null, windowHeight: null, height: 2200, other: "original" });
    expect(f.view.dom.style.width).toBe("");
    expect(f.surface.style.height).toBe("");
    expect(f.strokes()).toEqual([tall]);
    f.resizeKey(key);
    expect(f.transactions).toHaveLength(1);
  });

  test("End selects maximum dimensions within available width", () => {
    const f = resizeFixture({ parentWidth: 5000 });
    expect(f.resizeKey("End").defaultPrevented).toBe(true);
    expect(f.attrs()).toMatchObject({ windowWidth: 4096, windowHeight: 4096 });
    const constrained = resizeFixture({ parentWidth: 400 });
    constrained.resizeKey("End");
    expect(constrained.attrs()).toMatchObject({ windowWidth: 400, windowHeight: 4096 });
  });

  test("shrinking a tall canvas retains full ink, logical extent and meet mapping for subsequent drawing", () => {
    const tall = dotStroke("tall", 200, 1900);
    const f = resizeFixture({ height: 2200, windowWidth: 480, windowHeight: 600, initial: [tall] });
    f.resize("pointerdown");
    f.resize("pointermove", { dx: -160, dy: -400 });
    f.resize("pointerup", { dx: -160, dy: -400 });
    expect(f.attrs()).toMatchObject({ windowWidth: 320, windowHeight: 200, height: 2200 });
    expect(f.strokes()).toEqual([tall]);
    expect(f.svg.getAttribute("viewBox")).toBe("0 0 1024 2200");
    expect(f.svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
    expect(f.svg.firstChild.getAttribute("cy")).toBe("1900");
    const rect = f.svg.getBoundingClientRect();
    const scale = Math.min(rect.width / 1024, rect.height / 2200);
    const point = {
      clientX: rect.left + (rect.width - 1024 * scale) / 2 + 740 * scale,
      clientY: rect.top + (rect.height - 2200 * scale) / 2 + 1800 * scale,
    };
    f.pointer("pointerdown", point);
    f.pointer("pointerup", { ...point, pressure: 0 });
    expect(f.strokes()[1].points).toEqual([{ x: 740, y: 1800, pressure: 0.5 }]);
    expect(f.strokes()[0]).toEqual(tall);
    expect(f.attrs().height).toBe(2200);
    const roundTrip = markdownToDoc(docToMarkdown(f.editor.state.doc.toJSON()));
    expect(roundTrip.content[0].attrs.height).toBe(2200);
    expect(JSON.parse(roundTrip.content[0].attrs.strokesJson)).toEqual(f.strokes());
  });
});
