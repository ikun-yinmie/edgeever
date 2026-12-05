import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { evaluateSimpleArithmetic } from "../../lib/simple-arithmetic.ts";
import "./arithmetic-hints.css";

type ArithmeticHintsPluginState = {
  enabled: boolean;
  resultLabel: string;
  decorations: DecorationSet;
};

type ArithmeticHintsTransactionMeta = {
  enabled?: boolean;
  resultLabel?: string;
};

type ArithmeticHintsOptions = {
  enabled: boolean;
  resultLabel: string;
};

const MAX_EXPRESSION_LENGTH = 160;
const MAX_HINTS = 50;
const PURE_ARITHMETIC_EXPRESSION = /^[0-9\s.+\-*/()×÷（）]+$/;
const ARITHMETIC_OPERATOR = /[+\-*/×÷]/;

export const ARITHMETIC_HINTS_PLUGIN_KEY = new PluginKey<ArithmeticHintsPluginState>(
  "edgeever-arithmetic-hints",
);

function renderArithmeticHint(result: string, resultLabel: string): HTMLElement {
  const element = document.createElement("span");
  element.className = "ee-arithmetic-hint";
  element.contentEditable = "false";
  element.setAttribute("aria-label", `${resultLabel}：${result}`);
  element.textContent = result;
  return element;
}

function evaluateLine(text: string): string | null {
  if (text.length === 0 || text.length > MAX_EXPRESSION_LENGTH) return null;
  const line = text.trim();
  const terminator = line.at(-1);
  if (terminator !== "=" && terminator !== "＝") return null;

  const expression = line.slice(0, -1).trim();
  if (!PURE_ARITHMETIC_EXPRESSION.test(expression)) return null;
  if (!/[0-9]/.test(expression) || !ARITHMETIC_OPERATOR.test(expression)) return null;
  return evaluateSimpleArithmetic(expression);
}

function createArithmeticHintDecorations(
  doc: ProseMirrorNode,
  resultLabel: string,
): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((block, blockPosition) => {
    if (!block.isTextblock) return true;
    if (block.type.name === "codeBlock" || block.type.spec.code === true) return false;

    let lineText = "";
    let invalidLine = false;
    let lineEnd = blockPosition + block.nodeSize - 1;

    const finishLine = () => {
      if (!invalidLine && decorations.length < MAX_HINTS) {
        const result = evaluateLine(lineText);
        if (result !== null) {
          const position = Math.max(blockPosition + 1, lineEnd);
          decorations.push(Decoration.widget(
            position,
            () => renderArithmeticHint(result, resultLabel),
            {
              key: JSON.stringify(["arithmetic-hint", position, result, resultLabel]),
              side: 1,
              ignoreSelection: true,
              result,
            },
          ));
        }
      }
      lineText = "";
      invalidLine = false;
    };

    block.forEach((inlineNode, offset) => {
      const inlinePosition = blockPosition + 1 + offset;

      if (inlineNode.type.name === "hardBreak") {
        finishLine();
        lineEnd = inlinePosition + inlineNode.nodeSize;
        return;
      }

      lineEnd = inlinePosition + inlineNode.nodeSize;
      if (inlineNode.isText) {
        if (inlineNode.marks.some((mark) =>
          mark.type.name === "code" || mark.type.spec.code === true || mark.type.name === "link")) {
          invalidLine = true;
        }
        lineText += inlineNode.text ?? "";
        return;
      }

      // Inline media and other atoms make this entire hard-break-delimited line ineligible.
      invalidLine = true;
    });

    finishLine();
    return false;
  });

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

export const createArithmeticHintsPlugin = (
  options: Partial<ArithmeticHintsOptions> = {},
) => {
  const initialEnabled = options.enabled ?? false;
  const resultLabel = options.resultLabel ?? "计算结果";

  return new Plugin<ArithmeticHintsPluginState>({
    key: ARITHMETIC_HINTS_PLUGIN_KEY,
    state: {
      init: (_config, state) => ({
        enabled: initialEnabled,
        resultLabel,
        decorations: initialEnabled
          ? createArithmeticHintDecorations(state.doc, resultLabel)
          : DecorationSet.empty,
      }),
      apply: (transaction, previousState) => {
        const action = transaction.getMeta(
          ARITHMETIC_HINTS_PLUGIN_KEY,
        ) as ArithmeticHintsTransactionMeta | undefined;
        const enabled = action?.enabled ?? previousState.enabled;
        const nextResultLabel = action?.resultLabel ?? previousState.resultLabel;
        const labelChanged = nextResultLabel !== previousState.resultLabel;

        if (enabled === previousState.enabled && !labelChanged && !transaction.docChanged) return previousState;
        if (!enabled) return { enabled: false, resultLabel: nextResultLabel, decorations: DecorationSet.empty };
        return {
          enabled: true,
          resultLabel: nextResultLabel,
          decorations: createArithmeticHintDecorations(transaction.doc, nextResultLabel),
        };
      },
    },
    props: {
      decorations: (state) => ARITHMETIC_HINTS_PLUGIN_KEY.getState(state)?.decorations ?? null,
    },
  });
};

export const ArithmeticHints = Extension.create<ArithmeticHintsOptions>({
  name: "arithmeticHints",

  addOptions() {
    return {
      enabled: false,
      resultLabel: "计算结果",
    };
  },

  addCommands() {
    return {
      setArithmeticHintsEnabled: (enabled: boolean) => ({ state, tr, dispatch }) => {
        const current = ARITHMETIC_HINTS_PLUGIN_KEY.getState(state);
        if (!current || current.enabled === enabled) return true;
        if (dispatch) dispatch(tr.setMeta(ARITHMETIC_HINTS_PLUGIN_KEY, { enabled } satisfies ArithmeticHintsTransactionMeta));
        return true;
      },
      setArithmeticHintsResultLabel: (resultLabel: string) => ({ state, tr, dispatch }) => {
        const current = ARITHMETIC_HINTS_PLUGIN_KEY.getState(state);
        if (!current || current.resultLabel === resultLabel) return true;
        if (dispatch) dispatch(tr.setMeta(ARITHMETIC_HINTS_PLUGIN_KEY, { resultLabel } satisfies ArithmeticHintsTransactionMeta));
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    return [createArithmeticHintsPlugin(this.options)];
  },
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    arithmeticHints: {
      setArithmeticHintsEnabled: (enabled: boolean) => ReturnType;
      setArithmeticHintsResultLabel: (resultLabel: string) => ReturnType;
    };
  }
}
