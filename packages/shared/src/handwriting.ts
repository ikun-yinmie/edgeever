import { mergeAttributes, Node, type Editor, type NodeViewRenderer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const HANDWRITING_CANVAS_NODE_TYPE = "edgeeverHandwritingCanvas" as const;
export const HANDWRITING_CANVAS_MARKDOWN_LANGUAGE = "edgeever-handwriting-canvas" as const;
export const HANDWRITING_CANVAS_LABEL = "Handwriting canvas" as const;
export const HANDWRITING_CANVAS_WIDTH = 1024;
export const HANDWRITING_CANVAS_HEIGHT = 512;
export const MAX_HANDWRITING_CANVAS_WIDTH = 8192;
export const MAX_HANDWRITING_CANVAS_HEIGHT = 8192;
export const MIN_HANDWRITING_WINDOW_WIDTH = 240;
export const MIN_HANDWRITING_WINDOW_HEIGHT = 180;
export const MAX_HANDWRITING_WINDOW_SIZE = 4096;
export const MAX_HANDWRITING_STROKES = 500;
export const MAX_HANDWRITING_POINTS_PER_STROKE = 2048;
export const MAX_HANDWRITING_POINTS_TOTAL = 20_000;
export const MAX_HANDWRITING_JSON_LENGTH = 2_000_000;

export type HandwritingPoint = { x: number; y: number; pressure: number };
export type HandwritingStroke = {
  id: string;
  points: HandwritingPoint[];
  color: string;
  width: number;
};
export type HandwritingCanvasLayout = "window" | "page";
export type HandwritingCanvasAttributes = {
  id: string;
  strokesJson: string;
  layout: HandwritingCanvasLayout;
  width?: number;
  height: number;
  originX?: number;
  originY?: number;
  windowWidth: number | null;
  windowHeight: number | null;
};

export type HandwritingCanvasLabels = {
  canvas: string;
  pen: string;
  color: string;
  width: string;
  eraserWidth: string;
  eraser: string;
  pan: string;
  undo: string;
  clear: string;
  window: string;
  page: string;
  pageHint: string;
  resize: string;
  resizeHint: string;
};

export type HandwritingCanvasOptions = {
  /** Overrides built-in English/Chinese labels; unspecified labels use the editor DOM language. */
  labels?: Partial<HandwritingCanvasLabels>;
  initialColor?: string;
  initialWidth?: number;
};

const DEFAULT_COLOR = "#1f2937";
const MIN_STROKE_WIDTH = 0.5;

export const HANDWRITING_CANVAS_COMMON_COLORS = [
  "#1f2937", "#6b7280", "#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899",
] as const;

type IconDefinition = { tag: "path"; attrs: Record<string, string> }[];
const ICON_PATHS: Record<"pen" | "eraser" | "pan" | "undo" | "clear", IconDefinition> = {
  pen: [
    { tag: "path", attrs: { d: "M14.7 6.3 17.7 9.3M4 20l4.1-1 9.6-9.6a2.12 2.12 0 0 0-3-3L5.1 16 4 20Z" } },
    { tag: "path", attrs: { d: "m12 8 4 4" } },
  ],
  eraser: [
    { tag: "path", attrs: { d: "m7 16 8.9-8.9a2.12 2.12 0 0 1 3 3L10 19H5a2 2 0 0 1-1.4-3.4L7 12" } },
    { tag: "path", attrs: { d: "M12 19h8" } },
  ],
  pan: [
    { tag: "path", attrs: { d: "M18 11V7a2 2 0 0 0-4 0M14 10V5a2 2 0 0 0-4 0v7M10 10V7a2 2 0 0 0-4 0v10" } },
    { tag: "path", attrs: { d: "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L6 15" } },
  ],
  undo: [
    { tag: "path", attrs: { d: "M9 14 4 9l5-5" } },
    { tag: "path", attrs: { d: "M4 9h9a6 6 0 0 1 6 6v1" } },
  ],
  clear: [
    { tag: "path", attrs: { d: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7l1-3h4l1 3" } },
  ],
};

const appendIcon = (owner: Document, kind: keyof typeof ICON_PATHS) => {
  const icon = owner.createElementNS(SVG_NAMESPACE, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  icon.style.cssText = "width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none;";
  for (const definition of ICON_PATHS[kind]) {
    const path = owner.createElementNS(SVG_NAMESPACE, definition.tag);
    for (const [attribute, value] of Object.entries(definition.attrs)) path.setAttribute(attribute, value);
    icon.appendChild(path);
  }
  return icon;
};

const setIconButton = (element: HTMLButtonElement, owner: Document, kind: keyof typeof ICON_PATHS) => {
  element.replaceChildren(appendIcon(owner, kind));
  element.dataset.iconAction = kind;
};


const MAX_STROKE_WIDTH = 48;
const COLOR_PATTERN = /^#[\da-f]{6}$/i;
const ID_PATTERN = /^[\w.:@-]{1,160}$/;
const FENCE_PATTERN = /^```edgeever-handwriting-canvas[ \t]*\n([\s\S]*?)\n```(?:\n|$)/;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 100) / 100;

export const normalizeHandwritingColor = (value: unknown, fallback = DEFAULT_COLOR): string =>
  typeof value === "string" && COLOR_PATTERN.test(value) ? value.toLowerCase() : fallback;

export const normalizeHandwritingWidth = (value: unknown, fallback = 3): number => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? round(clamp(number, MIN_STROKE_WIDTH, MAX_STROKE_WIDTH)) : fallback;
};

export const normalizeHandwritingCanvasLayout = (value: unknown): HandwritingCanvasLayout =>
  value === "page" ? "page" : "window";

const canvasDimension = (value: unknown, minimum: number, maximum: number) => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.ceil(clamp(number, minimum, maximum)) : minimum;
};

export const normalizeHandwritingCanvasWidth = (value: unknown) =>
  canvasDimension(value, HANDWRITING_CANVAS_WIDTH, MAX_HANDWRITING_CANVAS_WIDTH);
export const normalizeHandwritingCanvasHeight = (value: unknown) =>
  canvasDimension(value, HANDWRITING_CANVAS_HEIGHT, MAX_HANDWRITING_CANVAS_HEIGHT);

// Expanding left/up moves the SVG origin, never the stored ink. The original
// 1024 × 512 sheet must remain inside even an imported canvas's bounds.
const canvasOrigin = (value: unknown, minimum: number) => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? Math.round(clamp(number, minimum, 0)) : 0;
};
const canvasBounds = (attrs: Record<string, unknown>) => {
  const width = normalizeHandwritingCanvasWidth(attrs.width);
  const height = normalizeHandwritingCanvasHeight(attrs.height);
  return {
    width, height,
    originX: canvasOrigin(attrs.originX, HANDWRITING_CANVAS_WIDTH - width),
    originY: canvasOrigin(attrs.originY, HANDWRITING_CANVAS_HEIGHT - height),
  };
};
type CanvasBounds = ReturnType<typeof canvasBounds>;
const canvasViewBox = ({ originX, originY, width, height }: CanvasBounds) => `${originX} ${originY} ${width} ${height}`;

// Keep legacy Markdown unchanged until a canvas is actually extended.
const storedBounds = ({ width, height, originX, originY }: CanvasBounds) => ({
  height,
  ...(width !== HANDWRITING_CANVAS_WIDTH && { width }),
  ...(originX !== 0 && { originX }),
  ...(originY !== 0 && { originY }),
});

/** Window pixels are presentation only; logical ink coordinates never shrink. */
const normalizeWindowSize = (value: unknown, minimum: number): number | null => {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? Math.round(clamp(number, minimum, MAX_HANDWRITING_WINDOW_SIZE)) : null;
};

export const normalizeHandwritingWindowWidth = (value: unknown): number | null =>
  normalizeWindowSize(value, MIN_HANDWRITING_WINDOW_WIDTH);

export const normalizeHandwritingWindowHeight = (value: unknown): number | null =>
  normalizeWindowSize(value, MIN_HANDWRITING_WINDOW_HEIGHT);

const normalizePoint = (value: unknown, bounds: CanvasBounds): HandwritingPoint | null => {
  if (!isRecord(value)) return null;
  const { x, y, pressure } = value;
  if (typeof x !== "number" || !Number.isFinite(x) || typeof y !== "number" || !Number.isFinite(y)) {
    return null;
  }
  const finitePressure = typeof pressure === "number" && Number.isFinite(pressure) ? pressure : 0.5;
  return {
    x: round(clamp(x, bounds.originX, bounds.originX + bounds.width)),
    y: round(clamp(y, bounds.originY, bounds.originY + bounds.height)),
    pressure: round(clamp(finitePressure, 0, 1)),
  };
};

const parseUnknownStrokes = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  if (value.length > MAX_HANDWRITING_JSON_LENGTH) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

/** Validate and bound untrusted stroke data before it reaches a DOM or SVG attribute. */
export const normalizeHandwritingStrokes = (
  value: unknown, extent: number | Record<string, unknown> = HANDWRITING_CANVAS_HEIGHT,
): HandwritingStroke[] => {
  const bounds = canvasBounds(isRecord(extent) ? extent : { height: extent });
  const parsed = parseUnknownStrokes(value);
  if (!Array.isArray(parsed)) return [];
  const strokes: HandwritingStroke[] = [];
  const ids = new Set<string>();
  let totalPoints = 0;

  for (const candidate of parsed.slice(0, MAX_HANDWRITING_STROKES)) {
    if (!isRecord(candidate)) continue;
    const rawId = candidate.id;
    const id = typeof rawId === "string" && ID_PATTERN.test(rawId) ? rawId : "";
    if (!id || ids.has(id) || !Array.isArray(candidate.points)) continue;
    const remaining = MAX_HANDWRITING_POINTS_TOTAL - totalPoints;
    if (remaining <= 0) break;
    const points: HandwritingPoint[] = [];
    for (const point of candidate.points.slice(0, Math.min(MAX_HANDWRITING_POINTS_PER_STROKE, remaining))) {
      const normalized = normalizePoint(point, bounds);
      if (normalized) points.push(normalized);
    }
    if (!points.length) continue;
    ids.add(id);
    totalPoints += points.length;
    strokes.push({
      id,
      points,
      color: normalizeHandwritingColor(candidate.color),
      width: normalizeHandwritingWidth(candidate.width),
    });
  }
  return strokes;
};

export const normalizeHandwritingCanvasAttributes = (value: unknown): HandwritingCanvasAttributes | null => {
  if (!isRecord(value)) return null;
  const rawId = value.id;
  const id = typeof rawId === "string" && ID_PATTERN.test(rawId) ? rawId : "";
  if (!id) return null;
  const rawStrokes = value.strokesJson ?? value.strokes ?? "[]";
  if (typeof rawStrokes === "string" && rawStrokes.length > MAX_HANDWRITING_JSON_LENGTH) return null;
  const parsed = parseUnknownStrokes(rawStrokes);
  if (!Array.isArray(parsed)) return null;
  const bounds = canvasBounds(value);
  return {
    id,
    strokesJson: JSON.stringify(normalizeHandwritingStrokes(parsed, bounds)),
    layout: normalizeHandwritingCanvasLayout(value.layout),
    ...storedBounds(bounds),
    windowWidth: normalizeHandwritingWindowWidth(value.windowWidth),
    windowHeight: normalizeHandwritingWindowHeight(value.windowHeight),
  };
};

const escapeHtmlAttribute = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll('"', "&quot;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;");

export const handwritingCanvasToMarkdown = (attributes: HandwritingCanvasAttributes): string => {
  const normalized = normalizeHandwritingCanvasAttributes(attributes);
  if (!normalized) return "";
  return `\`\`\`${HANDWRITING_CANVAS_MARKDOWN_LANGUAGE}\n${JSON.stringify({
    id: normalized.id,
    strokes: JSON.parse(normalized.strokesJson),
    layout: normalized.layout,
    ...storedBounds(canvasBounds(normalized)),
    windowWidth: normalized.windowWidth,
    windowHeight: normalized.windowHeight,
  })}\n\`\`\``;
};

type StrokeShape = { tag: "circle" | "path"; attrs: Record<string, string | number> };

/** Share geometry between the live preview, DOMOutputSpec, and standalone SVG. */
const strokeShapes = (stroke: HandwritingStroke): StrokeShape[] => {
  const pressureWidth = (pressure: number) => round(stroke.width * (0.25 + pressure * 0.75));
  if (stroke.points.length === 1) {
    const point = stroke.points[0]!;
    return [{ tag: "circle", attrs: {
      cx: point.x, cy: point.y, r: round(pressureWidth(point.pressure) / 2), fill: stroke.color,
    } }];
  }
  const shapes: StrokeShape[] = [];
  for (let index = 1; index < stroke.points.length; index += 1) {
    const point = stroke.points[index]!;
    const previous = stroke.points[index - 1]!;
    const width = pressureWidth((previous.pressure + point.pressure) / 2);
    const last = shapes[shapes.length - 1];
    // Mouse/touch and equal-pressure pen segments can share a single path.
    if (last?.attrs["stroke-width"] === width) {
      last.attrs.d += ` L${point.x} ${point.y}`;
    } else {
      shapes.push({ tag: "path", attrs: {
        d: `M${previous.x} ${previous.y} L${point.x} ${point.y}`,
        fill: "none",
        stroke: stroke.color,
        "stroke-width": width,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      } });
    }
  }
  return shapes;
};

const svgFallbackMarkup = (strokes: HandwritingStroke[], bounds = canvasBounds({})) => {
  const shapes = strokes.flatMap(strokeShapes).map(({ tag, attrs }) =>
    `<${tag} ${Object.entries(attrs).map(([key, value]) => `${key}="${escapeHtmlAttribute(String(value))}"`).join(" ")}/>`).join("");
  return `<svg xmlns="${SVG_NAMESPACE}" viewBox="${canvasViewBox(bounds)}" role="img" aria-label="${HANDWRITING_CANVAS_LABEL}" style="display:block;width:100%;height:auto">${shapes}</svg>`;
};

const labelsForLanguage = (language: string): HandwritingCanvasLabels => {
  const normalized = language.toLowerCase();
  if (normalized.startsWith("zh")) {
    return { canvas: "手写画布", pen: "画笔", color: "颜色", width: "画笔粗细", eraserWidth: "橡皮粗细", eraser: "橡皮擦", pan: "移动画布", undo: "撤销", clear: "清空", window: "窗口画布", page: "整篇画布", pageHint: "正文已保留，切回窗口画布即可继续编辑文字。", resize: "调整画布大小", resizeHint: "拖动右下角调整大小；方向键微调，Shift 加速，Enter 重置，Esc 取消。" };
  }
  if (normalized.startsWith("ja")) {
    return { canvas: "手書きキャンバス", pen: "ペン", color: "色", width: "ペンの太さ", eraserWidth: "消しゴムの太さ", eraser: "消しゴム", pan: "キャンバスを移動", undo: "元に戻す", clear: "クリア", window: "ウィンドウ表示", page: "ノート全体", pageHint: "本文は保持されています。ウィンドウ表示に戻すと編集できます。", resize: "キャンバスのサイズを変更", resizeHint: "右下をドラッグ、矢印キーで調整、Shift で加速、Enter でリセット、Esc でキャンセル。" };
  }
  return { canvas: HANDWRITING_CANVAS_LABEL, pen: "Pen", color: "Color", width: "Pen width", eraserWidth: "Eraser size", eraser: "Eraser", pan: "Pan canvas", undo: "Undo", clear: "Clear", window: "Window canvas", page: "Full note canvas", pageHint: "Your text is preserved. Switch to window canvas to edit it.", resize: "Resize canvas", resizeHint: "Drag the corner or use arrow keys; Shift for larger steps, Enter to reset, Esc to cancel." };
};

const createId = () => {
  const crypto = globalThis.crypto;
  if (crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
};

/** Build fresh node attributes (including a unique canvas ID) for insertion. */
export const createHandwritingCanvasAttributes = (
  strokes: unknown = [],
  options: Partial<Omit<HandwritingCanvasAttributes, "id" | "strokesJson">> = {},
): HandwritingCanvasAttributes => ({
  id: createId(),
  strokesJson: JSON.stringify(normalizeHandwritingStrokes(strokes, options)),
  layout: normalizeHandwritingCanvasLayout(options.layout),
  ...storedBounds(canvasBounds(options)),
  windowWidth: normalizeHandwritingWindowWidth(options.windowWidth),
  windowHeight: normalizeHandwritingWindowHeight(options.windowHeight),
});

const pointSegmentDistanceSquared = (point: HandwritingPoint, start: HandwritingPoint, end: HandwritingPoint) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0
    ? 0
    : clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
  const x = start.x + t * dx;
  const y = start.y + t * dy;
  return (point.x - x) ** 2 + (point.y - y) ** 2;
};

const segmentDistanceSquared = (
  start: HandwritingPoint, end: HandwritingPoint,
  otherStart: HandwritingPoint, otherEnd: HandwritingPoint,
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const otherDx = otherEnd.x - otherStart.x;
  const otherDy = otherEnd.y - otherStart.y;
  const cross = dx * otherDy - dy * otherDx;
  if (cross !== 0) {
    const offsetX = otherStart.x - start.x;
    const offsetY = otherStart.y - start.y;
    const t = (offsetX * otherDy - offsetY * otherDx) / cross;
    const u = (offsetX * dy - offsetY * dx) / cross;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(
    pointSegmentDistanceSquared(start, otherStart, otherEnd),
    pointSegmentDistanceSquared(end, otherStart, otherEnd),
    pointSegmentDistanceSquared(otherStart, start, end),
    pointSegmentDistanceSquared(otherEnd, start, end),
  );
};

const DEFAULT_ERASER_WIDTH = 28;
const MIN_ERASER_WIDTH = 1;
const MAX_ERASER_WIDTH = 96;
const GEOMETRY_EPSILON = 1e-9;

/** Parameter interval of an ink segment inside a swept circular eraser. */
const erasedInterval = (
  from: HandwritingPoint, to: HandwritingPoint,
  start: HandwritingPoint, end: HandwritingPoint, radius: number,
): [number, number] | null => {
  if (segmentDistanceSquared(from, to, start, end) >= radius * radius) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const ex = end.x - start.x;
  const ey = end.y - start.y;
  const lengthSquared = ex * ex + ey * ey;
  const projection = lengthSquared ? ((from.x - start.x) * ex + (from.y - start.y) * ey) / lengthSquared : 0;
  const delta = lengthSquared ? (dx * ex + dy * ey) / lengthSquared : 0;
  // Distance to a capsule is quadratic within each endpoint/interior region.
  const cuts = [0, 1];
  if (Math.abs(delta) > GEOMETRY_EPSILON) {
    for (const boundary of [0, 1]) {
      const t = (boundary - projection) / delta;
      if (t > 0 && t < 1) cuts.push(t);
    }
  }
  cuts.sort((a, b) => a - b);
  let low = Infinity;
  let high = -Infinity;
  for (let index = 1; index < cuts.length; index += 1) {
    let left = cuts[index - 1]!;
    let right = cuts[index]!;
    const middleProjection = projection + delta * (left + right) / 2;
    const endpoint = !lengthSquared || middleProjection <= 0 ? 0 : middleProjection >= 1 ? 1 : null;
    const qx = from.x - start.x - ex * (endpoint ?? projection);
    const qy = from.y - start.y - ey * (endpoint ?? projection);
    const vx = dx - (endpoint === null ? ex * delta : 0);
    const vy = dy - (endpoint === null ? ey * delta : 0);
    const a = vx * vx + vy * vy;
    const b = 2 * (qx * vx + qy * vy);
    const c = qx * qx + qy * qy - radius * radius;
    if (a <= GEOMETRY_EPSILON) {
      if (c > 0) continue;
    } else {
      const discriminant = b * b - 4 * a * c;
      if (discriminant <= 0) continue;
      const root = Math.sqrt(discriminant);
      left = Math.max(left, (-b - root) / (2 * a));
      right = Math.min(right, (-b + root) / (2 * a));
    }
    if (right - left > GEOMETRY_EPSILON) {
      low = Math.min(low, left);
      high = Math.max(high, right);
    }
  }
  return low <= high ? [low, high] : null;
};

/** Split surviving polylines, retaining the existing portable stroke format. */
const eraseHandwritingSweep = (
  strokes: HandwritingStroke[], start: HandwritingPoint, end: HandwritingPoint, radius: number,
): HandwritingStroke[] => {
  const result: HandwritingStroke[] = [];
  const ids = new Set(strokes.map((stroke) => stroke.id));
  for (const stroke of strokes) {
    const pressureWidth = (pressure: number) => round(stroke.width * (0.25 + pressure * 0.75));
    if (stroke.points.length === 1) {
      if (pointSegmentDistanceSquared(stroke.points[0]!, start, end)
        >= (radius + pressureWidth(stroke.points[0]!.pressure) / 2) ** 2) result.push(stroke);
      continue;
    }
    const fragments: HandwritingPoint[][] = [];
    let fragment: HandwritingPoint[] = [];
    let changed = false;
    const flush = () => {
      if (fragment.length) fragments.push(fragment);
      fragment = [];
    };
    for (let index = 1; index < stroke.points.length; index += 1) {
      const from = stroke.points[index - 1]!;
      const to = stroke.points[index]!;
      const interval = erasedInterval(from, to, start, end,
        radius + pressureWidth((from.pressure + to.pressure) / 2) / 2);
      if (!interval) {
        if (!fragment.length) fragment.push(from);
        fragment.push(to);
        continue;
      }
      changed = true;
      // Preserve endpoint pressures instead of interpolating them: the renderer
      // uses their average, so untouched portions retain their original width.
      const cutPoint = (t: number, pressure: number): HandwritingPoint => ({
        x: round(from.x + (to.x - from.x) * t),
        y: round(from.y + (to.y - from.y) * t), pressure,
      });
      if (interval[0] > GEOMETRY_EPSILON) {
        if (!fragment.length) fragment.push(from);
        fragment.push(cutPoint(interval[0], to.pressure));
      }
      flush();
      if (interval[1] < 1 - GEOMETRY_EPSILON) {
        fragment.push(cutPoint(interval[1], from.pressure), to);
      }
    }
    flush();
    if (!changed) {
      result.push(stroke);
    } else {
      fragments.forEach((points, index) => {
        let id = stroke.id;
        if (index > 0) {
          do { id = createId(); } while (ids.has(id));
          ids.add(id);
        }
        result.push({ ...stroke, id, points });
      });
    }
  }
  return result;
};

// Plugin view updates also run for setEditable(..., false), which emits no event.
const pageCanvasPosition = (doc: ProseMirrorNode): number | null => {
  let position: number | null = null;
  doc.descendants((node, pos) => {
    if (position !== null) return false;
    if (node.type.name === HANDWRITING_CANVAS_NODE_TYPE && node.attrs.layout === "page") {
      position = pos;
      return false;
    }
    return true;
  });
  return position;
};

const pageCanvasDecorations = (doc: ProseMirrorNode, position: number) => {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (pos === position) return false;
    if (pos < position && pos + node.nodeSize > position) return true;
    if (node.isBlock) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { style: "display:none", "aria-hidden": "true" }));
      return false;
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
};

const handwritingViewUpdates = new WeakMap<Editor, Set<() => void>>();

const handwritingView = (options: HandwritingCanvasOptions): NodeViewRenderer => ({ editor, node, view, getPos }) => {
  let current = node;
  let strokes = normalizeHandwritingStrokes(node.attrs.strokesJson, node.attrs);
  let displayBounds = canvasBounds(node.attrs);
  let mode: "pen" | "eraser" | "pan" = "pen";
  let color = normalizeHandwritingColor(options.initialColor);
  let width = normalizeHandwritingWidth(options.initialWidth);
  let eraserWidth = DEFAULT_ERASER_WIDTH;
  let cursorPoint: HandwritingPoint | null = null;
  let widthMode: "pen" | "eraser" = "pen";
  type Draft = { pointerId: number; points: HandwritingPoint[]; mode: "pen" | "eraser"; color: string; width: number };
  let active: Draft | null = null;
  let eraserPreview: { draft: Draft; source: HandwritingStroke[]; strokes: HandwritingStroke[]; processed: number; limited: boolean } | null = null;
  let destroyed = false;
  let panning: {
    pointerId: number; x: number; y: number; left: number; top: number;
    maxLeft: number; maxTop: number; scale: number; bounds: CanvasBounds;
    pendingTouch: boolean;
  } | null = null;
  let widthDrag: { pointerId: number; draggable: boolean } | null = null;
  let resizing: {
    pointerId: number; x: number; y: number; width: number; height: number;
    nextWidth: number; nextHeight: number; maxWidth: number;
  } | null = null;
  const undoHistory: { before: HandwritingStroke[]; after: string }[] = [];
  let limitReached = false;

  const dom = document.createElement("figure");
  dom.className = "edgeever-handwriting-canvas";
  dom.dataset.type = HANDWRITING_CANVAS_NODE_TYPE;
  dom.contentEditable = "false";
  dom.style.cssText = "display:block;margin:1em 0;padding:12px;border:1px solid #8885;border-radius:12px;box-sizing:border-box;max-width:100%;";

  const toolbar = document.createElement("div");
  toolbar.className = "edgeever-handwriting-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.style.cssText = "display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;";
  const surface = document.createElement("div");
  surface.className = "edgeever-handwriting-surface";
  // Keep the drawable width stable when ink first overflows. Only reserve space
  // for an actual vertical scrollbar, including on systems with overlay scrollbars.
  surface.style.cssText = "position:relative;box-sizing:border-box;width:100%;min-height:180px;aspect-ratio:2/1;overflow-x:auto;overflow-y:scroll;overflow-anchor:none;border:1px solid #8884;border-radius:8px;background:transparent;touch-action:none;user-select:none;-webkit-user-select:none;";
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", `0 0 ${HANDWRITING_CANVAS_WIDTH} ${HANDWRITING_CANVAS_HEIGHT}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg.setAttribute("aria-hidden", "true");
  // One original sheet always spans the viewport. Extra paper scrolls at the
  // same scale as the ink already under the pointer.
  svg.style.cssText = "display:block;max-width:none;height:auto;overflow:hidden;touch-action:none;";
  surface.appendChild(svg);
  // A separate, non-interactive overlay never becomes ink or exported content.
  const cursorLayer = document.createElement("div");
  cursorLayer.style.cssText = "position:absolute;left:0;top:0;width:100%;pointer-events:none;";
  const cursorSvg = document.createElementNS(SVG_NAMESPACE, "svg");
  cursorSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  cursorSvg.setAttribute("aria-hidden", "true");
  cursorSvg.style.cssText = "display:block;width:100%;height:auto;overflow:hidden;pointer-events:none;";
  const eraserCursor = document.createElementNS(SVG_NAMESPACE, "g");
  eraserCursor.setAttribute("data-handwriting-eraser-cursor", "true");
  eraserCursor.setAttribute("pointer-events", "none");
  eraserCursor.setAttribute("display", "none");
  eraserCursor.setAttribute("stroke", "#475569");
  eraserCursor.setAttribute("stroke-width", "1.25");
  eraserCursor.setAttribute("stroke-linejoin", "round");
  for (const [points, fill] of [
    ["-11,2 1,-10 11,-2 -1,10", "#fda4af"],
    ["-11,2 -6,-3 4,5 -1,10", "#f8fafc"],
    ["-1,10 11,-2 11,2 1,12", "#fb7185"],
  ]) {
    const face = document.createElementNS(SVG_NAMESPACE, "polygon");
    face.setAttribute("points", points!);
    face.setAttribute("fill", fill!);
    eraserCursor.appendChild(face);
  }
  cursorSvg.appendChild(eraserCursor);
  cursorLayer.appendChild(cursorSvg);
  surface.appendChild(cursorLayer);
  const updateCursor = () => {
    const visible = !destroyed && editor.isEditable && mode === "eraser" && cursorPoint !== null;
    eraserCursor.setAttribute("display", visible ? "inline" : "none");
    if (visible) {
      const size = active?.mode === "eraser" ? active.width : eraserWidth;
      // Keep tiny erasers recognizable without changing their actual cut size.
      const scale = svg.getBoundingClientRect().width / displayBounds.width;
      const iconWidth = Math.max(size, scale > 0 ? 18 / scale : 24);
      eraserCursor.setAttribute("data-eraser-width", String(size));
      eraserCursor.setAttribute("transform", `translate(${cursorPoint!.x} ${cursorPoint!.y}) scale(${iconWidth / 24})`);
    }
    surface.style.cursor = visible ? "none" : !destroyed && editor.isEditable && mode === "pan" ? panning ? "grabbing" : "grab" : "";
  };

  const hideCursor = () => {
    cursorPoint = null;
    updateCursor();
  };
  surface.addEventListener("pointerleave", hideCursor);
  surface.addEventListener("pointercancel", hideCursor);
  surface.addEventListener("scroll", hideCursor, { passive: true });
  // Logical hover coordinates become stale when this or an ancestor scrolls.
  dom.ownerDocument.defaultView?.addEventListener("scroll", hideCursor, true);
  dom.ownerDocument.defaultView?.addEventListener("blur", hideCursor);

  const button = (icon = false) => {
    const element = document.createElement("button");
    element.type = "button";
    element.style.cssText = `display:inline-flex;align-items:center;justify-content:center;flex:none;${icon ? "width:34px;padding:0;" : "min-width:fit-content;padding:0 10px;"}min-height:34px;border:1px solid #8886;border-radius:8px;background:transparent;color:inherit;font:inherit;touch-action:manipulation;transition:background .15s,border-color .15s,color .15s;`;
    element.addEventListener("pointerdown", (event) => event.stopPropagation());
    element.addEventListener("mousedown", (event) => event.preventDefault());
    return element;
  };
  const penButton = button(true);
  const eraserButton = button(true);
  const panButton = button(true);
  const undoButton = button(true);
  const clearButton = button(true);
  const windowButton = button();
  const pageButton = button();
  setIconButton(penButton, dom.ownerDocument, "pen");
  setIconButton(eraserButton, dom.ownerDocument, "eraser");
  setIconButton(panButton, dom.ownerDocument, "pan");
  setIconButton(undoButton, dom.ownerDocument, "undo");
  setIconButton(clearButton, dom.ownerDocument, "clear");
  const colorLabel = document.createElement("div");
  colorLabel.setAttribute("role", "group");
  colorLabel.setAttribute("data-color-group", "true");
  colorLabel.style.cssText = "display:inline-flex;align-items:center;gap:5px;min-height:34px;padding:0 4px;border:1px solid #8884;border-radius:8px;";
  const colorText = document.createElement("span");
  colorText.style.cssText = "font-size:12px;opacity:.72;";
  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.value = color;
  colorInput.setAttribute("data-custom-color", "true");
  colorInput.style.cssText = "width:26px;height:26px;padding:1px;border:1px solid #8886;border-radius:6px;background:transparent;cursor:pointer;";
  const colorSwatches = HANDWRITING_CANVAS_COMMON_COLORS.map((swatch) => {
    const element = document.createElement("button");
    element.type = "button";
    element.setAttribute("data-color", swatch);
    element.style.cssText = `width:20px;height:20px;padding:0;border-radius:999px;background:${swatch};cursor:pointer;touch-action:manipulation;`;
    element.addEventListener("pointerdown", (event) => event.stopPropagation());
    element.addEventListener("mousedown", (event) => event.preventDefault());
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (destroyed || !editor.isEditable) return;
      color = swatch;
      colorInput.value = color;
      updateControls();
    });
    return element;
  });
  const widthLabel = document.createElement("label");
  const widthText = document.createElement("span");
  const widthInput = document.createElement("input");
  widthInput.type = "range";
  widthInput.min = String(MIN_STROKE_WIDTH);
  widthInput.max = String(MAX_STROKE_WIDTH);
  widthInput.step = "0.5";
  widthInput.value = String(width);
  widthInput.style.cssText = "width:88px;vertical-align:middle;touch-action:none;accent-color:#16a06e;";
  colorLabel.appendChild(colorText);
  colorLabel.appendChild(colorInput);
  for (const swatch of colorSwatches) colorLabel.appendChild(swatch);
  widthLabel.appendChild(widthText);
  widthLabel.appendChild(widthInput);
  toolbar.appendChild(penButton);
  toolbar.appendChild(eraserButton);
  toolbar.appendChild(panButton);
  toolbar.appendChild(colorLabel);
  toolbar.appendChild(widthLabel);
  toolbar.appendChild(undoButton);
  toolbar.appendChild(clearButton);
  toolbar.appendChild(windowButton);
  toolbar.appendChild(pageButton);
  const status = document.createElement("div");
  status.className = "edgeever-handwriting-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.style.cssText = "margin-top:8px;font-size:0.875em;";
  status.hidden = true;
  dom.appendChild(toolbar);
  dom.appendChild(surface);
  dom.appendChild(status);
  const pageHint = document.createElement("p");
  pageHint.style.cssText = "margin:8px 0 0;font-size:0.875em;opacity:0.7;";
  pageHint.hidden = true;
  dom.appendChild(pageHint);
  const resizeRow = document.createElement("div");
  resizeRow.className = "edgeever-handwriting-resize";
  resizeRow.style.cssText = "display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:6px;";
  const resizeHint = document.createElement("span");
  resizeHint.id = `handwriting-resize-${createId()}`;
  resizeHint.style.cssText = "font-size:12px;opacity:0.7;min-width:0;";
  const resizeSize = document.createElement("span");
  resizeSize.style.cssText = "font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums;";
  resizeSize.setAttribute("aria-hidden", "true");
  const resizeHandle = document.createElement("button");
  resizeHandle.type = "button";
  resizeHandle.textContent = "↘";
  resizeHandle.style.cssText = "flex:none;width:36px;height:36px;padding:0;border:1px solid #8886;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:22px;cursor:nwse-resize;touch-action:none;user-select:none;-webkit-user-select:none;";
  resizeHandle.setAttribute("aria-describedby", resizeHint.id);
  resizeHandle.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter Space Escape");
  resizeRow.appendChild(resizeHint);
  resizeRow.appendChild(resizeSize);
  resizeRow.appendChild(resizeHandle);
  dom.appendChild(resizeRow);

  const locale = () => {
    const language = view.dom.closest<HTMLElement>("[lang]")?.lang
      || view.dom.lang
      || view.dom.ownerDocument.documentElement.lang
      || "en";
    return { ...labelsForLanguage(language), ...options.labels };
  };

  const withinStrokeLimits = (items: HandwritingStroke[]) => items.length <= MAX_HANDWRITING_STROKES
    && items.reduce((total, stroke) => total + stroke.points.length, 0) <= MAX_HANDWRITING_POINTS_TOTAL
    && items.every((stroke) => stroke.points.length <= MAX_HANDWRITING_POINTS_PER_STROKE);
  const erasedDraft = (draft: Draft, source: HandwritingStroke[]) => {
    if (!eraserPreview || eraserPreview.draft !== draft || eraserPreview.source !== source) {
      eraserPreview = { draft, source, strokes: source, processed: 0, limited: false };
    }
    // Process only newly received capsules; do not replay the full gesture on
    // every pointermove. Remote ink resets this cache and is rebased at commit.
    while (eraserPreview.processed < draft.points.length && !eraserPreview.limited) {
      const index = eraserPreview.processed++;
      const next = eraseHandwritingSweep(eraserPreview.strokes,
        draft.points[Math.max(0, index - 1)]!, draft.points[index]!, draft.width / 2);
      if (!withinStrokeLimits(next)) {
        eraserPreview.limited = true;
        eraserPreview.strokes = source;
      } else {
        eraserPreview.strokes = next;
      }
    }
    return eraserPreview;
  };
  let renderedSource: HandwritingStroke[] | null = null;
  let penPreview: { draft: Draft; processed: number; shapes: SVGElement[] } | null = null;
  const renderStrokes = () => {
    const visible = active?.mode === "eraser" ? erasedDraft(active, strokes).strokes : strokes;
    if (visible !== renderedSource) {
      const fragment = document.createDocumentFragment();
      for (const stroke of visible) {
        for (const { tag, attrs } of strokeShapes(stroke)) {
          const shape = document.createElementNS(SVG_NAMESPACE, tag);
          for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, String(value));
          fragment.appendChild(shape);
        }
      }
      svg.replaceChildren(fragment);
      renderedSource = visible;
      penPreview = null;
    }
    const draft = active?.mode === "pen" ? active : null;
    if (penPreview && penPreview.draft !== draft) {
      for (const shape of penPreview.shapes) svg.removeChild(shape);
      penPreview = null;
    }
    if (draft) {
      penPreview ??= { draft, processed: 0, shapes: [] };
      // Saved ink stays mounted. Process only new samples and extend the last
      // equal-pressure path, instead of rebuilding every stroke on each move.
      while (penPreview.processed < draft.points.length) {
        const index = penPreview.processed++;
        const point = draft.points[index]!;
        if (index === 1) svg.removeChild(penPreview.shapes.pop()!);
        const { tag, attrs } = strokeShapes({
          id: "__draft__", color: draft.color, width: draft.width,
          points: index === 0 ? [point] : [draft.points[index - 1]!, point],
        })[0]!;
        const last = penPreview.shapes[penPreview.shapes.length - 1];
        if (tag === "path" && last?.getAttribute("stroke-width") === String(attrs["stroke-width"])) {
          last.setAttribute("d", `${last.getAttribute("d")} L${point.x} ${point.y}`);
        } else {
          const shape = document.createElementNS(SVG_NAMESPACE, tag);
          for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, String(value));
          svg.appendChild(shape);
          penPreview.shapes.push(shape);
        }
      }
    }
    svg.setAttribute("aria-label", locale().canvas);
    updateCursor();
  };

  const freshNode = (): { pos: number; node: ProseMirrorNode } | null => {
    if (destroyed || editor.isDestroyed || typeof getPos !== "function") return null;
    try {
      const pos = getPos();
      if (typeof pos !== "number") return null;
      const target = editor.state.doc.nodeAt(pos);
      return target?.type.name === HANDWRITING_CANVAS_NODE_TYPE && target.attrs.id === current.attrs.id
        ? { pos, node: target } : null;
    } catch {
      return null;
    }
  };

  const displayPaper = (bounds: CanvasBounds) => {
    displayBounds = bounds;
    const viewBox = canvasViewBox(bounds);
    const paperWidth = `${100 * bounds.width / HANDWRITING_CANVAS_WIDTH}%`;
    svg.style.width = paperWidth;
    cursorLayer.style.width = paperWidth;
    svg.setAttribute("viewBox", viewBox);
    cursorSvg.setAttribute("viewBox", viewBox);
  };

  const updateLayout = (page: boolean) => {
    dom.dataset.layout = page ? "page" : "window";
    dom.style.margin = page ? "0" : "1em 0";
    const windowWidth = resizing?.nextWidth ?? normalizeHandwritingWindowWidth(current.attrs.windowWidth);
    const windowHeight = resizing?.nextHeight ?? normalizeHandwritingWindowHeight(current.attrs.windowHeight);
    dom.style.width = !page && windowWidth !== null ? `${windowWidth}px` : "";
    surface.style.aspectRatio = page || windowHeight !== null ? "auto" : "2/1";
    // Clearing a page's height even briefly expands it to the SVG's full height
    // and resets scrollTop when the host is measured during a transaction.
    if (!page) surface.style.height = windowHeight !== null ? `${windowHeight}px` : "";
    if (page) {
      const host = view.dom.closest<HTMLElement>("[data-handwriting-host]");
      const viewport = dom.ownerDocument.defaultView;
      // A content-sized, non-scrolling host follows its children. Measuring it
      // as a viewport would shrink the canvas again on every editor update.
      const hostRect = host && viewport?.getComputedStyle(host).overflowY !== "visible"
        ? host.getBoundingClientRect() : null;
      const visualViewport = viewport?.visualViewport;
      const viewportBottom = visualViewport
        ? visualViewport.offsetTop + visualViewport.height
        : viewport?.innerHeight ?? 900;
      const bottom = Math.min(hostRect ? hostRect.top + hostRect.height : viewportBottom, viewportBottom);
      const hintHeight = pageHint.getBoundingClientRect().height + 8;
      const availableHeight = Math.max(240, bottom - surface.getBoundingClientRect().top - hintHeight - 16);
      surface.style.height = `${Math.floor(availableHeight)}px`;
    }
    const rect = surface.getBoundingClientRect();
    if (!panning) {
      const bounds = canvasBounds(current.attrs);
      // Account for the minimum window height and space reserved for a scrollbar.
      const drawableWidth = surface.clientWidth || rect.width - 2;
      if (drawableWidth > 0) {
        const visibleHeight = (rect.height - 2) / drawableWidth * HANDWRITING_CANVAS_WIDTH;
        bounds.height = Math.max(bounds.height, normalizeHandwritingCanvasHeight(visibleHeight));
      }
      displayPaper(bounds);
    }
    resizeSize.textContent = `${Math.round(dom.getBoundingClientRect().width)} × ${Math.round(rect.height)}`;
  };

  const pointCount = (items: HandwritingStroke[]) => items.reduce((sum, stroke) => sum + stroke.points.length, 0);
  const atCapacity = () => strokes.length >= MAX_HANDWRITING_STROKES || pointCount(strokes) >= MAX_HANDWRITING_POINTS_TOTAL;
  const showLimit = () => {
    limitReached = true;
    updateControls();
  };
  const commitStrokes = (next: HandwritingStroke[], recordHistory = true) => {
    const fresh = freshNode();
    if (!fresh || !editor.isEditable) return false;
    // Normalization bounds untrusted imports; it must never silently truncate a
    // locally drawn stroke or the user would see ink disappear on pointerup.
    if (!withinStrokeLimits(next)) {
      showLimit();
      return false;
    }
    const bounds = canvasBounds(fresh.node.attrs);
    bounds.height = Math.max(displayBounds.height, bounds.height);
    const normalized = normalizeHandwritingStrokes(next, bounds);
    const strokesJson = JSON.stringify(normalized);
    if (strokesJson.length > MAX_HANDWRITING_JSON_LENGTH) {
      showLimit();
      return false;
    }
    const before = normalizeHandwritingStrokes(fresh.node.attrs.strokesJson, fresh.node.attrs);
    const beforeJson = JSON.stringify(before);
    if (undoHistory.length && undoHistory[undoHistory.length - 1]!.after !== beforeJson) undoHistory.length = 0;
    if (strokesJson === beforeJson) return false;
    if (recordHistory) {
      undoHistory.push({ before, after: strokesJson });
      if (undoHistory.length > 100) undoHistory.shift();
    }
    limitReached = false;
    strokes = normalized;
    // Preserve the latest other attrs. strokesJson itself is still one LWW
    // value across devices; this is not per-stroke collaborative merging.
    editor.view.dispatch(editor.state.tr.setNodeMarkup(fresh.pos, undefined, {
      ...fresh.node.attrs,
      strokesJson,
      height: bounds.height,
    }));
    if (!destroyed) {
      renderStrokes();
      updateControls();
    }
    return true;
  };

  const takePan = () => {
    const draft = panning;
    panning = null;
    if (draft) {
      try { surface.releasePointerCapture(draft.pointerId); } catch { /* capture may already be lost */ }
      surface.style.cursor = !destroyed && editor.isEditable && mode === "pan" ? "grab" : "";
    }
    return draft;
  };
  const finishPan = () => {
    const draft = takePan();
    if (!draft || destroyed) return;
    displayPaper(draft.bounds);
    surface.scrollLeft = draft.left;
    surface.scrollTop = draft.top;
  };

  const updateControls = () => {
    const labels = locale();
    toolbar.setAttribute("aria-label", labels.canvas);
    const iconLabels: Array<[HTMLButtonElement, keyof typeof ICON_PATHS, string]> = [
      [penButton, "pen", labels.pen],
      [eraserButton, "eraser", labels.eraser],
      [panButton, "pan", labels.pan],
      [undoButton, "undo", labels.undo],
      [clearButton, "clear", labels.clear],
    ];
    for (const [control, kind, label] of iconLabels) {
      setIconButton(control, dom.ownerDocument, kind);
      control.setAttribute("aria-label", label);
      control.setAttribute("data-tooltip", label);
    }
    colorLabel.setAttribute("aria-label", labels.color);
    colorLabel.dataset.label = labels.color;
    colorText.textContent = `${labels.color} `;
    colorInput.setAttribute("aria-label", labels.color);
    colorInput.setAttribute("data-tooltip", `${labels.color} · custom`);
    const widthLabelText = widthMode === "eraser" ? labels.eraserWidth : labels.width;
    widthLabel.setAttribute("aria-label", widthLabelText);
    widthLabel.dataset.label = widthLabelText;
    widthText.textContent = `${widthLabelText} `;
    widthInput.setAttribute("aria-label", widthLabelText);
    widthInput.min = String(widthMode === "eraser" ? MIN_ERASER_WIDTH : MIN_STROKE_WIDTH);
    widthInput.max = String(widthMode === "eraser" ? MAX_ERASER_WIDTH : MAX_STROKE_WIDTH);
    const editable = editor.isEditable;
    toolbar.hidden = !editable;
    // Inline display:flex overrides the browser's [hidden] rule.
    toolbar.style.display = editable ? "flex" : "none";
    if (!editable && panning) finishPan();
    if (!editable) finishWidthDrag();
    surface.style.cursor = editable && mode === "pan" ? panning ? "grabbing" : "grab" : "";
    const touchAction = !editable ? "auto" : mode === "pan" ? "pan-y" : "none";
    surface.style.touchAction = touchAction;
    svg.style.touchAction = touchAction;
    for (const control of [penButton, eraserButton, panButton, undoButton, clearButton, colorInput, widthInput, windowButton, pageButton, ...colorSwatches]) {
      control.disabled = !editable;
    }
    dom.dataset.editable = String(editable);
    windowButton.textContent = labels.window;
    windowButton.setAttribute("aria-label", labels.window);
    pageButton.textContent = labels.page;
    pageButton.setAttribute("aria-label", labels.page);
    const page = editable && pageCanvasPosition(editor.state.doc) === freshNode()?.pos;
    windowButton.setAttribute("aria-pressed", String(!page));
    pageButton.setAttribute("aria-pressed", String(page));
    pageHint.textContent = labels.pageHint;
    pageHint.hidden = !page;
    resizeRow.hidden = !editable || page;
    resizeRow.style.display = editable && !page ? "flex" : "none";
    resizeHandle.disabled = !editable || page;
    resizeHandle.setAttribute("aria-label", labels.resize);
    resizeHint.textContent = labels.resizeHint;
    if ((!editable || page) && resizing) cancelResize();
    updateLayout(page);
    penButton.disabled = !editable || atCapacity();
    penButton.setAttribute("aria-pressed", String(mode === "pen"));
    eraserButton.setAttribute("aria-pressed", String(mode === "eraser"));
    panButton.setAttribute("aria-pressed", String(mode === "pan"));
    penButton.dataset.active = String(mode === "pen");
    eraserButton.dataset.active = String(mode === "eraser");
    panButton.dataset.active = String(mode === "pan");
    for (const [control, active] of [[penButton, mode === "pen"], [eraserButton, mode === "eraser"], [panButton, mode === "pan"]] as const) {
      control.style.color = active ? "var(--brand-green, #16a06e)" : "";
      control.style.borderColor = active ? "rgb(22 160 110 / 0.45)" : "";
      control.style.background = active ? "rgb(22 160 110 / 0.1)" : "";
    }
    undoButton.disabled = !editable || undoHistory.length === 0;
    clearButton.disabled = !editable || strokes.length === 0;
    colorInput.value = normalizeHandwritingColor(color);
    for (const swatch of colorSwatches) {
      const selected = swatch.getAttribute("data-color") === color;
      swatch.setAttribute("aria-label", `${labels.color} ${swatch.getAttribute("data-color")}`);
      swatch.setAttribute("aria-pressed", String(selected));
      swatch.setAttribute("data-tooltip", swatch.getAttribute("data-color") ?? "");
      swatch.dataset.active = String(selected);
    }
    widthInput.value = String(widthMode === "eraser" ? eraserWidth : width);
    status.hidden = !editable || !(limitReached || atCapacity());
    status.textContent = status.hidden ? "" : `Canvas limit reached (${strokes.length}/${MAX_HANDWRITING_STROKES} strokes; ${pointCount(strokes)}/${MAX_HANDWRITING_POINTS_TOTAL} points; ${MAX_HANDWRITING_POINTS_PER_STROKE} points/stroke). ${labels.undo} / ${labels.eraser} / ${labels.clear}`;
    updateCursor();
  };
  const setMode = (next: "pen" | "eraser" | "pan") => {
    if (destroyed || !editor.isEditable) return;
    finishPan();
    finishDraft();
    mode = next;
    hideCursor();
    if (next !== "pan") widthMode = next;
    updateControls();
  };
  const setLayout = (layout: HandwritingCanvasLayout) => {
    if (destroyed || !editor.isEditable) return;
    finishPan();
    cancelResize();
    finishDraft();
    const latest = freshNode();
    if (!latest || normalizeHandwritingCanvasLayout(latest.node.attrs.layout) === layout
      && (layout !== "page" || pageCanvasPosition(editor.state.doc) === latest.pos)) return;
    const transaction = editor.state.tr;
    if (layout === "page") {
      editor.state.doc.descendants((other, pos) => {
        if (pos !== latest.pos && other.type.name === HANDWRITING_CANVAS_NODE_TYPE && other.attrs.layout === "page") {
          transaction.setNodeMarkup(pos, undefined, { ...other.attrs, layout: "window" });
        }
      });
    }
    transaction.setNodeMarkup(latest.pos, undefined, { ...latest.node.attrs, layout });
    if (layout === "page") {
      transaction.setSelection(NodeSelection.create(transaction.doc, latest.pos));
    } else {
      // Returning to prose must not leave the entire canvas selected for the
      // next character/delete key. Prefer nearby text without changing its body.
      const after = latest.pos + latest.node.nodeSize;
      const selection = Selection.findFrom(transaction.doc.resolve(after), 1, true)
        ?? Selection.findFrom(transaction.doc.resolve(latest.pos), -1, true);
      if (selection) {
        transaction.setSelection(TextSelection.create(transaction.doc, selection.$head.end()));
      } else {
        // Imported canvas-only documents have no text cursor destination.
        transaction.insert(after, editor.state.schema.nodes.paragraph!.create());
        transaction.setSelection(TextSelection.create(transaction.doc, after + 1));
      }
    }
    editor.view.dispatch(transaction.scrollIntoView());
  };
  windowButton.addEventListener("click", () => setLayout("window"));
  pageButton.addEventListener("click", () => setLayout("page"));
  penButton.addEventListener("click", () => setMode("pen"));
  eraserButton.addEventListener("click", () => setMode("eraser"));
  panButton.addEventListener("click", () => setMode("pan"));
  colorInput.addEventListener("input", () => {
    if (!destroyed && editor.isEditable) {
      color = normalizeHandwritingColor(colorInput.value);
      updateControls();
    }
  });
  // A draggable atom otherwise starts HTML drag-and-drop after the first
  // slider movement, cancelling the browser's native range gesture.
  const finishWidthDrag = () => {
    if (!widthDrag) return;
    const draft = widthDrag;
    widthDrag = null;
    dom.draggable = draft.draggable;
  };
  widthInput.addEventListener("pointerdown", (event) => {
    if (destroyed || !editor.isEditable || widthDrag || event.button !== 0 || event.isPrimary === false) return;
    event.stopPropagation();
    widthDrag = { pointerId: event.pointerId, draggable: dom.draggable };
    dom.draggable = false;
    // Do not preventDefault: retain native dragging, focus, and keyboard input.
  });
  const endWidthDrag = (event: PointerEvent) => {
    if (widthDrag?.pointerId === event.pointerId) finishWidthDrag();
  };
  const widthWindow = dom.ownerDocument.defaultView;
  widthWindow?.addEventListener("pointerup", endWidthDrag, true);
  widthWindow?.addEventListener("pointercancel", endWidthDrag, true);
  widthWindow?.addEventListener("blur", finishWidthDrag);
  widthInput.addEventListener("input", () => {
    if (destroyed || !editor.isEditable) return;
    if (widthMode === "eraser") {
      const value = Number(widthInput.value);
      eraserWidth = clamp(Number.isFinite(value) ? value : DEFAULT_ERASER_WIDTH, MIN_ERASER_WIDTH, MAX_ERASER_WIDTH);
    } else {
      width = normalizeHandwritingWidth(widthInput.value);
    }
    updateCursor();
  });
  undoButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    finishDraft();
    const latest = freshNode();
    if (!latest || !editor.isEditable) return;
    const history = undoHistory[undoHistory.length - 1];
    if (!history || history.after !== JSON.stringify(normalizeHandwritingStrokes(latest.node.attrs.strokesJson, latest.node.attrs))) {
      undoHistory.length = 0;
    } else if (commitStrokes(history.before, false)) {
      undoHistory.pop();
    }
    updateControls();
  });
  clearButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    finishDraft();
    commitStrokes([]);
  });

  const eventPoint = (event: PointerEvent, rect = svg.getBoundingClientRect()): HandwritingPoint | null => {
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rawPressure = event.pointerType === "mouse" && event.pressure === 0 ? 0.5 : event.pressure;
    const { width, height, originX, originY } = displayBounds;
    const scale = Math.min(rect.width / width, rect.height / height);
    const left = rect.left + (rect.width - width * scale) / 2;
    const top = rect.top + (rect.height - height * scale) / 2;
    return normalizePoint({
      x: originX + (event.clientX - left) / scale,
      y: originY + (event.clientY - top) / scale,
      pressure: rawPressure,
    }, displayBounds);
  };
  const takeDraft = () => {
    const draft = active;
    active = null;
    eraserPreview = null;
    if (draft) {
      try { surface.releasePointerCapture(draft.pointerId); } catch { /* capture may already be lost */ }
    }
    return draft;
  };
  const finishDraft = () => {
    const draft = takeDraft();
    if (!draft || destroyed) return;
    if (draft.mode === "pen" && draft.points.length) {
      const latest = freshNode();
      if (latest && editor.isEditable) {
        const remoteStrokes = normalizeHandwritingStrokes(latest.node.attrs.strokesJson, latest.node.attrs);
        const newStroke: HandwritingStroke = {
          id: createId(),
          points: draft.points,
          color: draft.color,
          width: draft.width,
        };
        commitStrokes([...remoteStrokes, newStroke]);
      }
    } else if (draft.mode === "eraser" && draft.points.length) {
      const latest = freshNode();
      if (latest && editor.isEditable) {
        const currentStrokes = normalizeHandwritingStrokes(latest.node.attrs.strokesJson, latest.node.attrs);
        const remaining = erasedDraft(draft, currentStrokes);
        if (remaining.limited) showLimit();
        else commitStrokes(remaining.strokes);
        eraserPreview = null;
      }
    }
    renderStrokes();
    updateControls();
  };

  const resizeWindow = dom.ownerDocument.defaultView;
  const windowActive = () => {
    const latest = freshNode();
    return !!latest && editor.isEditable && normalizeHandwritingCanvasLayout(latest.node.attrs.layout) === "window";
  };
  const availableWidth = () => {
    const parent = dom.parentElement ?? view.dom;
    const style = resizeWindow?.getComputedStyle?.(parent);
    const padding = (parseFloat(style?.paddingLeft ?? "0") || 0) + (parseFloat(style?.paddingRight ?? "0") || 0);
    return Math.max(1, Math.min(MAX_HANDWRITING_WINDOW_SIZE, Math.floor(parent.getBoundingClientRect().width - padding)));
  };
  const takeResize = () => {
    const draft = resizing;
    resizing = null;
    if (draft) {
      try { resizeHandle.releasePointerCapture(draft.pointerId); } catch { /* capture may already be lost */ }
    }
    return draft;
  };
  const cancelResize = () => {
    if (!takeResize() || destroyed) return;
    updateLayout(editor.isEditable && pageCanvasPosition(editor.state.doc) === freshNode()?.pos);
  };
  const commitWindowSize = (windowWidth: number | null, windowHeight: number | null) => {
    const latest = freshNode();
    if (!latest || !windowActive()) return;
    const nextWidth = normalizeHandwritingWindowWidth(windowWidth);
    const nextHeight = normalizeHandwritingWindowHeight(windowHeight);
    if (nextWidth === normalizeHandwritingWindowWidth(latest.node.attrs.windowWidth)
      && nextHeight === normalizeHandwritingWindowHeight(latest.node.attrs.windowHeight)) return;
    editor.view.dispatch(editor.state.tr.setNodeMarkup(latest.pos, undefined, {
      ...latest.node.attrs, windowWidth: nextWidth, windowHeight: nextHeight,
    }));
  };
  const resizeDown = (event: PointerEvent) => {
    if (!windowActive() || resizing || event.button !== 0 || event.isPrimary === false) return;
    finishDraft();
    const rect = dom.getBoundingClientRect();
    const surfaceRect = surface.getBoundingClientRect();
    if (rect.width <= 0 || surfaceRect.height <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    resizeHandle.focus({ preventScroll: true });
    resizing = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      width: rect.width, height: surfaceRect.height,
      nextWidth: rect.width, nextHeight: surfaceRect.height, maxWidth: availableWidth(),
    };
    try { resizeHandle.setPointerCapture(event.pointerId); } catch { /* window listeners cover WebView capture failures */ }
  };
  const resizeMove = (event: PointerEvent) => {
    if (!resizing || resizing.pointerId !== event.pointerId) return;
    if (!windowActive()) { cancelResize(); return; }
    event.preventDefault();
    event.stopPropagation();
    const maxWidth = Math.min(resizing.maxWidth, availableWidth());
    resizing.nextWidth = Math.round(clamp(resizing.width + event.clientX - resizing.x, Math.min(MIN_HANDWRITING_WINDOW_WIDTH, maxWidth), maxWidth));
    resizing.nextHeight = Math.round(clamp(resizing.height + event.clientY - resizing.y, MIN_HANDWRITING_WINDOW_HEIGHT, MAX_HANDWRITING_WINDOW_SIZE));
    updateLayout(false);
  };
  const resizeUp = (event: PointerEvent) => {
    if (!resizing || resizing.pointerId !== event.pointerId) return;
    resizeMove(event);
    const draft = takeResize();
    if (draft && (draft.nextWidth !== draft.width || draft.nextHeight !== draft.height)) {
      commitWindowSize(draft.nextWidth, draft.nextHeight);
    }
    if (!destroyed) updateControls();
  };
  const resizeCancel = (event: PointerEvent) => {
    if (resizing?.pointerId === event.pointerId) cancelResize();
  };
  const resizeKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && resizing) {
      event.preventDefault();
      event.stopPropagation();
      cancelResize();
      return;
    }
    if (event.target !== resizeHandle || !windowActive()) return;
    const step = event.shiftKey ? 48 : 16;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    const reset = event.key === "Home" || event.key === "Enter" || event.key === " ";
    if (!dx && !dy && !reset && event.key !== "End") return;
    event.preventDefault();
    event.stopPropagation();
    cancelResize();
    finishDraft();
    if (reset) { commitWindowSize(null, null); return; }
    const maxWidth = availableWidth();
    commitWindowSize(
      event.key === "End" ? maxWidth : clamp(dom.getBoundingClientRect().width + dx, Math.min(MIN_HANDWRITING_WINDOW_WIDTH, maxWidth), maxWidth),
      event.key === "End" ? MAX_HANDWRITING_WINDOW_SIZE : clamp(surface.getBoundingClientRect().height + dy, MIN_HANDWRITING_WINDOW_HEIGHT, MAX_HANDWRITING_WINDOW_SIZE),
    );
  };
  resizeHandle.addEventListener("pointerdown", resizeDown, { passive: false });
  resizeHandle.addEventListener("pointermove", resizeMove, { passive: false });
  resizeHandle.addEventListener("pointerup", resizeUp, { passive: false });
  resizeHandle.addEventListener("pointercancel", resizeCancel);
  resizeHandle.addEventListener("lostpointercapture", resizeCancel);
  resizeHandle.addEventListener("keydown", resizeKey);
  resizeHandle.addEventListener("blur", cancelResize);
  resizeHandle.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); });
  resizeWindow?.addEventListener("pointermove", resizeMove, { passive: false });
  resizeWindow?.addEventListener("pointerup", resizeUp, { passive: false });
  resizeWindow?.addEventListener("pointercancel", resizeCancel);
  resizeWindow?.addEventListener("keydown", resizeKey, true);
  resizeWindow?.addEventListener("blur", cancelResize);

  const windowChanged = (next: ProseMirrorNode) => next.attrs.id !== current.attrs.id
    || next.attrs.layout !== current.attrs.layout || next.attrs.windowWidth !== current.attrs.windowWidth
    || next.attrs.windowHeight !== current.attrs.windowHeight;
  const panGeometryChanged = (next: ProseMirrorNode) => windowChanged(next)
    || next.attrs.width !== current.attrs.width || next.attrs.height !== current.attrs.height
    || next.attrs.originX !== current.attrs.originX || next.attrs.originY !== current.attrs.originY;

  const panDown = (event: PointerEvent) => {
    if (destroyed || !editor.isEditable || mode !== "pan"
      || panning || active || resizing || event.button !== 0 || event.isPrimary === false) return;
    const scale = svg.getBoundingClientRect().width / displayBounds.width;
    if (!(scale > 0)) return;
    const pendingTouch = event.pointerType === "touch";
    if (!pendingTouch) event.preventDefault();
    event.stopPropagation();
    panning = {
      pendingTouch, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: surface.scrollLeft, top: surface.scrollTop, scale, bounds: displayBounds,
      maxLeft: surface.scrollWidth - surface.clientWidth,
      maxTop: surface.scrollHeight - surface.clientHeight,
    };
    if (pendingTouch) return;
    surface.style.cursor = "grabbing";
    try { surface.setPointerCapture(event.pointerId); } catch { /* window listeners cover capture failures */ }
  };
  // Keep native vertical scrolling and inertia while there is paper to scroll.
  // Claim horizontal grabs and outward swipes starting at a vertical edge
  // before the browser cancels pointer events.
  const panTouchMove = (event: TouchEvent) => {
    if (!panning || !editor.isEditable) return;
    if (event.touches.length !== 1 || !event.cancelable) { finishPan(); return; }
    if (panning.pendingTouch) {
      const touch = event.touches[0]!;
      const dy = touch.clientY - panning.y;
      const room = dy > 0 ? panning.top : panning.maxTop - panning.top;
      if (Math.abs(dy) > Math.abs(touch.clientX - panning.x) && room > 1) {
        takePan();
        return;
      }
      panning.pendingTouch = false;
    }
    event.preventDefault();
  };
  const panMove = (event: PointerEvent) => {
    if (!panning || panning.pointerId !== event.pointerId || panning.pendingTouch) return;
    if (destroyed || !editor.isEditable || mode !== "pan") { finishPan(); return; }
    event.preventDefault();
    event.stopPropagation();
    // Measure overshoot against the original scroll range, not the growing
    // preview. Reversing a grab before release can then undo its expansion.
    const { bounds, scale, maxLeft, maxTop } = panning;
    const left = panning.left + panning.x - event.clientX;
    const top = panning.top + panning.y - event.clientY;
    const grow = (pixels: number, room: number) => pixels > 0 ? Math.min(room, Math.ceil(pixels / scale)) : 0;
    const addLeft = grow(-left, MAX_HANDWRITING_CANVAS_WIDTH - bounds.width);
    const addTop = grow(-top, MAX_HANDWRITING_CANVAS_HEIGHT - bounds.height);
    const width = bounds.width + addLeft + grow(left - maxLeft, MAX_HANDWRITING_CANVAS_WIDTH - bounds.width);
    const height = bounds.height + addTop + grow(top - maxTop, MAX_HANDWRITING_CANVAS_HEIGHT - bounds.height);
    const originX = bounds.originX - addLeft;
    const originY = bounds.originY - addTop;
    if (width !== displayBounds.width || height !== displayBounds.height
      || originX !== displayBounds.originX || originY !== displayBounds.originY) {
      displayPaper({ width, height, originX, originY });
    }
    surface.scrollLeft = left + addLeft * scale;
    surface.scrollTop = top + addTop * scale;
  };
  const panUp = (event: PointerEvent) => {
    if (panning?.pointerId !== event.pointerId) return;
    panMove(event);
    const latest = freshNode();
    if (!latest || !editor.isEditable || panGeometryChanged(latest.node)) { finishPan(); return; }
    const draft = takePan();
    if (!draft) return;
    const horizontal = displayBounds.width !== draft.bounds.width;
    const vertical = displayBounds.height !== draft.bounds.height;
    if (!horizontal && !vertical) return;
    // Keep viewport-only motion out of the document and commit growth once.
    editor.view.dispatch(editor.state.tr.setNodeMarkup(latest.pos, undefined, {
      ...latest.node.attrs,
      ...(horizontal && { width: displayBounds.width, originX: displayBounds.originX }),
      ...(vertical && { height: displayBounds.height, originY: displayBounds.originY }),
    }));
  };
  const panCancel = (event: PointerEvent) => {
    if (panning?.pointerId === event.pointerId) finishPan();
  };
  surface.addEventListener("touchmove", panTouchMove, { passive: false });
  surface.addEventListener("pointerdown", panDown, { passive: false });
  surface.addEventListener("pointermove", panMove, { passive: false });
  surface.addEventListener("pointerup", panUp, { passive: false });
  surface.addEventListener("pointercancel", panCancel);
  surface.addEventListener("lostpointercapture", panCancel);
  dom.addEventListener("focusout", finishPan);
  resizeWindow?.addEventListener("pointermove", panMove, { passive: false });
  resizeWindow?.addEventListener("pointerup", panUp, { passive: false });
  resizeWindow?.addEventListener("pointercancel", panCancel);
  resizeWindow?.addEventListener("blur", finishPan);

  const draftPointLimit = () => active?.mode === "eraser" ? MAX_HANDWRITING_POINTS_PER_STROKE
    : Math.min(MAX_HANDWRITING_POINTS_PER_STROKE, MAX_HANDWRITING_POINTS_TOTAL - pointCount(strokes));
  const finishAtLimit = () => {
    finishDraft();
    showLimit();
  };
  const pointerDown = (event: PointerEvent) => {
    if (destroyed || !editor.isEditable || mode === "pan" || active || resizing || event.button !== 0) return;
    if (mode === "pen" && atCapacity()) {
      showLimit();
      return;
    }
    const point = eventPoint(event);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    limitReached = false;
    active = { pointerId: event.pointerId, points: [point], mode, color, width: mode === "eraser" ? eraserWidth : width };
    cursorPoint = mode === "eraser" ? point : null;
    try { surface.setPointerCapture(event.pointerId); } catch { /* iOS WebViews can capture only attached pointers */ }
    renderStrokes();
    updateControls();
    if (active.points.length >= draftPointLimit()) finishAtLimit();
  };
  const appendPoint = (point: HandwritingPoint) => {
    if (!active) return;
    if (active.points.length >= draftPointLimit()) {
      finishAtLimit();
      return;
    }
    const previous = active.points[active.points.length - 1]!;
    if (point.x === previous.x && point.y === previous.y && point.pressure === previous.pressure) return;
    active.points.push(point);
    if (active.points.length >= draftPointLimit()) finishAtLimit();
  };
  const pointerMove = (event: PointerEvent) => {
    if (destroyed || active && active.pointerId !== event.pointerId) return;
    if (!active && (!editor.isEditable || mode !== "eraser")) return;
    // All coalesced samples share the same drawable viewport for this event.
    const rect = svg.getBoundingClientRect();
    if (editor.isEditable && mode === "eraser") {
      cursorPoint = eventPoint(event, rect);
      updateCursor();
    }
    if (!active) return;
    if (!editor.isEditable) { takeDraft(); renderStrokes(); return; }
    event.preventDefault();
    event.stopPropagation();
    const samples = event.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) {
      if (!active) break;
      const point = eventPoint(sample, rect);
      if (point) appendPoint(point);
    }
    renderStrokes();
  };
  const pointerUp = (event: PointerEvent) => {
    if (destroyed || !active || active.pointerId !== event.pointerId) return;
    if (!editor.isEditable) { takeDraft(); renderStrokes(); return; }
    const point = eventPoint(event);
    // Pen-up pressure is normally zero, not a new low-pressure sample. Avoid
    // changing a tap into a zero-length path or altering the last ink pressure.
    if (point) {
      if (event.pressure === 0) point.pressure = active.points[active.points.length - 1]!.pressure;
      appendPoint(point);
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.pointerType === "touch") hideCursor();
    finishDraft();
  };
  const pointerCancel = (event: PointerEvent) => {
    if (active?.pointerId !== event.pointerId) return;
    finishDraft();
  };
  surface.addEventListener("pointerdown", pointerDown, { passive: false });
  surface.addEventListener("pointermove", pointerMove, { passive: false });
  surface.addEventListener("pointerup", pointerUp, { passive: false });
  surface.addEventListener("pointercancel", pointerCancel, { passive: false });
  surface.addEventListener("lostpointercapture", pointerCancel);
  dom.addEventListener("focusout", finishDraft);
  const window = dom.ownerDocument.defaultView;
  window?.addEventListener("blur", finishDraft);
  const resizeLayout = () => {
    if (destroyed) return;
    hideCursor();
    updateLayout(editor.isEditable && pageCanvasPosition(editor.state.doc) === freshNode()?.pos);
  };
  window?.addEventListener("resize", resizeLayout);
  window?.visualViewport?.addEventListener("resize", resizeLayout);
  window?.visualViewport?.addEventListener("scroll", resizeLayout);
  const ResizeObserver = window?.ResizeObserver;
  const resizeObserver = ResizeObserver ? new ResizeObserver(resizeLayout) : null;
  resizeObserver?.observe(surface);
  resizeObserver?.observe(toolbar);

  const syncEditable = () => {
    if (destroyed) return;
    if (!editor.isEditable && active) {
      takeDraft();
      renderStrokes();
    }
    updateControls();
  };
  const viewUpdates = handwritingViewUpdates.get(editor) ?? new Set<() => void>();
  handwritingViewUpdates.set(editor, viewUpdates);
  viewUpdates.add(syncEditable);
  editor.on("transaction", syncEditable);
  editor.on("update", syncEditable);
  const update = (next: ProseMirrorNode) => {
    if (destroyed || next.type !== current.type) return false;
    const nextStrokes = normalizeHandwritingStrokes(next.attrs.strokesJson, next.attrs);
    if (resizing && windowChanged(next)) takeResize();
    if (panning && panGeometryChanged(next)) finishPan();
    if (next.attrs.id !== current.attrs.id) takeDraft();
    // External history or remote ink invalidates local snapshots. Never undo a
    // local action by restoring stale strokes over newly received remote ink.
    if (next.attrs.id !== current.attrs.id || JSON.stringify(nextStrokes) !== JSON.stringify(strokes)) {
      undoHistory.length = 0;
      limitReached = false;
    }
    current = next;
    strokes = nextStrokes;
    syncEditable();
    renderStrokes();
    return true;
  };
  updateControls();
  renderStrokes();

  return {
    dom,
    update,
    stopEvent: (event) => dom.contains(event.target as globalThis.Node),
    ignoreMutation: () => true,
    destroy: () => {
      // Teardown can run inside dispatch while the node is being removed.
      // Discard its draft before releasing capture; never dispatch here.
      destroyed = true;
      hideCursor();
      surface.removeEventListener("pointerleave", hideCursor);
      surface.removeEventListener("pointercancel", hideCursor);
      surface.removeEventListener("scroll", hideCursor);
      dom.ownerDocument.defaultView?.removeEventListener("scroll", hideCursor, true);
      dom.ownerDocument.defaultView?.removeEventListener("blur", hideCursor);
      finishWidthDrag();
      widthWindow?.removeEventListener("pointerup", endWidthDrag, true);
      widthWindow?.removeEventListener("pointercancel", endWidthDrag, true);
      widthWindow?.removeEventListener("blur", finishWidthDrag);
      finishPan();
      surface.removeEventListener("touchmove", panTouchMove);
      surface.removeEventListener("pointerdown", panDown);
      surface.removeEventListener("pointermove", panMove);
      surface.removeEventListener("pointerup", panUp);
      surface.removeEventListener("pointercancel", panCancel);
      surface.removeEventListener("lostpointercapture", panCancel);
      dom.removeEventListener("focusout", finishPan);
      resizeWindow?.removeEventListener("pointermove", panMove);
      resizeWindow?.removeEventListener("pointerup", panUp);
      resizeWindow?.removeEventListener("pointercancel", panCancel);
      resizeWindow?.removeEventListener("blur", finishPan);
      viewUpdates.delete(syncEditable);
      takeDraft();
      takeResize();
      resizeHandle.removeEventListener("pointerdown", resizeDown);
      resizeHandle.removeEventListener("pointermove", resizeMove);
      resizeHandle.removeEventListener("pointerup", resizeUp);
      resizeHandle.removeEventListener("pointercancel", resizeCancel);
      resizeHandle.removeEventListener("lostpointercapture", resizeCancel);
      resizeHandle.removeEventListener("keydown", resizeKey);
      resizeHandle.removeEventListener("blur", cancelResize);
      resizeWindow?.removeEventListener("pointermove", resizeMove);
      resizeWindow?.removeEventListener("pointerup", resizeUp);
      resizeWindow?.removeEventListener("pointercancel", resizeCancel);
      resizeWindow?.removeEventListener("keydown", resizeKey, true);
      resizeWindow?.removeEventListener("blur", cancelResize);
      undoHistory.length = 0;
      editor.off("transaction", syncEditable);
      editor.off("update", syncEditable);
      surface.removeEventListener("pointerdown", pointerDown);
      surface.removeEventListener("pointermove", pointerMove);
      surface.removeEventListener("pointerup", pointerUp);
      surface.removeEventListener("pointercancel", pointerCancel);
      surface.removeEventListener("lostpointercapture", pointerCancel);
      dom.removeEventListener("focusout", finishDraft);
      window?.removeEventListener("blur", finishDraft);
      window?.removeEventListener("resize", resizeLayout);
      window?.visualViewport?.removeEventListener("resize", resizeLayout);
      window?.visualViewport?.removeEventListener("scroll", resizeLayout);
      resizeObserver?.disconnect();
    },
  };
};

export const HandwritingCanvas = Node.create<HandwritingCanvasOptions>({
  name: HANDWRITING_CANVAS_NODE_TYPE,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addOptions() {
    return { labels: {}, initialColor: DEFAULT_COLOR, initialWidth: 3 };
  },

  addAttributes() {
    return {
      id: {
        default: "",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-canvas-id") ?? "",
        renderHTML: (attributes: { id?: unknown }) => {
          const id = typeof attributes.id === "string" && ID_PATTERN.test(attributes.id) ? attributes.id : "";
          return id ? { "data-canvas-id": id } : {};
        },
      },
      layout: {
        default: "window",
        parseHTML: (element: HTMLElement) => normalizeHandwritingCanvasLayout(element.getAttribute("data-layout")),
        renderHTML: (attributes: { layout?: unknown }) => ({ "data-layout": normalizeHandwritingCanvasLayout(attributes.layout) }),
      },
      width: {
        default: HANDWRITING_CANVAS_WIDTH,
        parseHTML: (element: HTMLElement) => normalizeHandwritingCanvasWidth(element.getAttribute("data-canvas-width")),
        renderHTML: (attrs) => ({ "data-canvas-width": normalizeHandwritingCanvasWidth(attrs.width) }),
      },
      originX: {
        default: 0,
        parseHTML: (element: HTMLElement) => canvasOrigin(element.getAttribute("data-canvas-x"),
          HANDWRITING_CANVAS_WIDTH - normalizeHandwritingCanvasWidth(element.getAttribute("data-canvas-width"))),
        renderHTML: (attrs) => ({ "data-canvas-x": canvasBounds(attrs).originX }),
      },
      originY: {
        default: 0,
        parseHTML: (element: HTMLElement) => canvasOrigin(element.getAttribute("data-canvas-y"),
          HANDWRITING_CANVAS_HEIGHT - normalizeHandwritingCanvasHeight(element.getAttribute("data-canvas-height"))),
        renderHTML: (attrs) => ({ "data-canvas-y": canvasBounds(attrs).originY }),
      },
      height: {
        default: HANDWRITING_CANVAS_HEIGHT,
        parseHTML: (element: HTMLElement) => normalizeHandwritingCanvasHeight(element.getAttribute("data-canvas-height")),
        renderHTML: (attributes: { height?: unknown }) => ({ "data-canvas-height": normalizeHandwritingCanvasHeight(attributes.height) }),
      },
      windowWidth: {
        default: null,
        parseHTML: (element: HTMLElement) => normalizeHandwritingWindowWidth(element.getAttribute("data-window-width")),
        renderHTML: (attributes: { windowWidth?: unknown }) => {
          const width = normalizeHandwritingWindowWidth(attributes.windowWidth);
          return width === null ? {} : { "data-window-width": width };
        },
      },
      windowHeight: {
        default: null,
        parseHTML: (element: HTMLElement) => normalizeHandwritingWindowHeight(element.getAttribute("data-window-height")),
        renderHTML: (attributes: { windowHeight?: unknown }) => {
          const height = normalizeHandwritingWindowHeight(attributes.windowHeight);
          return height === null ? {} : { "data-window-height": height };
        },
      },
      strokesJson: {
        default: "[]",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-strokes") ?? "[]",
        renderHTML: (attributes) => {
          const normalized = normalizeHandwritingCanvasAttributes({ ...attributes, id: "html-canvas" });
          return normalized ? { "data-strokes": normalized.strokesJson } : { "data-strokes": "[]" };
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: `figure[data-type="${HANDWRITING_CANVAS_NODE_TYPE}"]` }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const normalized = normalizeHandwritingCanvasAttributes({ ...node.attrs, id: node.attrs.id || "html-canvas" });
    const strokes: HandwritingStroke[] = normalized ? JSON.parse(normalized.strokesJson) : [];
    const shapes = strokes.flatMap(strokeShapes).map(({ tag, attrs }) => [`${SVG_NAMESPACE} ${tag}`, attrs]);
    // The inner SVG elements are emitted as a DOMOutputSpec so serializers don't
    // have to parse string HTML; all stroke data is validated before use.
    return ["figure", mergeAttributes(HTMLAttributes, {
      "data-type": HANDWRITING_CANVAS_NODE_TYPE,
      class: "edgeever-handwriting-canvas",
      contenteditable: "false",
      style: `max-width:100%;${normalized?.layout === "window" && normalized.windowWidth !== null ? `width:${normalized.windowWidth}px;` : ""}`,
    }), ["figcaption", {}, HANDWRITING_CANVAS_LABEL], [`${SVG_NAMESPACE} svg`, {
      xmlns: SVG_NAMESPACE,
      viewBox: canvasViewBox(canvasBounds(normalized ?? {})),
      preserveAspectRatio: "xMidYMid meet",
      role: "img",
      "aria-label": HANDWRITING_CANVAS_LABEL,
      style: `display:block;width:100%;height:${normalized?.layout === "window" && normalized.windowHeight !== null ? `${normalized.windowHeight}px` : "auto"}`,
    }, ...shapes]];
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const pageActive = () => editor.isEditable && pageCanvasPosition(editor.state.doc) !== null;
    return [new Plugin({
      props: {
        // Page mode exposes ink controls, not an editable prose selection. Keep
        // undo/redo and other modifier shortcuts, but do not let typing replace
        // the selected canvas or modify the hidden surrounding body.
        handleKeyDown: (_view, event) => pageActive() && (
          event.key === "Backspace" || event.key === "Delete"
          || !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "Enter" || event.key.length === 1)
        ),
        handleTextInput: () => pageActive(),
        handlePaste: () => pageActive(),
        handleDOMEvents: {
          beforeinput: (_view, event) => {
            if (!pageActive() || !/^(insert|delete)/.test(event.inputType)) return false;
            event.preventDefault();
            return true;
          },
          cut: (_view, event) => {
            if (!pageActive()) return false;
            event.preventDefault();
            return true;
          },
        },
        attributes: (state): Record<string, string> => editor.isEditable && pageCanvasPosition(state.doc) !== null
          ? { "data-handwriting-page": "true" } : {},
        decorations: (state) => {
          const position = editor.isEditable ? pageCanvasPosition(state.doc) : null;
          return position === null ? null : pageCanvasDecorations(state.doc, position);
        },
      },
      view: () => ({
        update: () => handwritingViewUpdates.get(editor)?.forEach((sync) => sync()),
      }),
    })];
  },

  addNodeView() {
    return handwritingView(this.options);
  },

  parseMarkdown: (token) => {
    const attributes = normalizeHandwritingCanvasAttributes(token.attrs);
    return attributes ? { type: HANDWRITING_CANVAS_NODE_TYPE, attrs: attributes } : { type: HANDWRITING_CANVAS_NODE_TYPE, attrs: { id: "invalid-canvas", strokesJson: "[]" } };
  },

  renderMarkdown: (node) => {
    const attributes = normalizeHandwritingCanvasAttributes(node.attrs);
    return attributes ? handwritingCanvasToMarkdown(attributes) : "";
  },

  markdownTokenizer: {
    name: HANDWRITING_CANVAS_NODE_TYPE,
    level: "block",
    start(source: string) {
      return source.indexOf(`\`\`\`${HANDWRITING_CANVAS_MARKDOWN_LANGUAGE}`);
    },
    tokenize(source: string) {
      const match = FENCE_PATTERN.exec(source);
      if (!match) return undefined;
      try {
        const attributes = normalizeHandwritingCanvasAttributes(JSON.parse(match[1]!));
        if (!attributes) return undefined;
        return {
          type: HANDWRITING_CANVAS_NODE_TYPE,
          raw: match[0],
          attrs: attributes,
        };
      } catch {
        return undefined;
      }
    },
  },
});

/** Create an extension instance that uses the built-in localized toolbar. */
export const createHandwritingCanvasExtension = (options: HandwritingCanvasOptions = {}) =>
  HandwritingCanvas.configure(options);

/** Convenience predicate for callers working with untyped document JSON. */
export const isHandwritingCanvasNode = (node: unknown): node is { type: typeof HANDWRITING_CANVAS_NODE_TYPE; attrs?: Record<string, unknown> } =>
  isRecord(node) && node.type === HANDWRITING_CANVAS_NODE_TYPE;

/** Render a safe, standalone SVG fallback for HTML consumers that do not load a NodeView. */
export const handwritingCanvasToSvg = (value: unknown): string => {
  const attributes = normalizeHandwritingCanvasAttributes(value);
  return attributes ? svgFallbackMarkup(JSON.parse(attributes.strokesJson), canvasBounds(attributes)) : svgFallbackMarkup([]);
};

/** Stable helper for callers that want to normalize a single stroke before insertion. */
export const normalizeHandwritingStroke = (value: unknown): HandwritingStroke | null =>
  normalizeHandwritingStrokes([value])[0] ?? null;

/** The canonical default used by HTML and text-only exports. */
export const handwritingCanvasTextLabel = (value?: unknown) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 160) : HANDWRITING_CANVAS_LABEL;
