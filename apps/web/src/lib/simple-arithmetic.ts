import {
  addDependencies,
  create,
  divideDependencies,
  formatDependencies,
  isConstantNode,
  isOperatorNode,
  isParenthesisNode,
  multiplyDependencies,
  parseDependencies,
  subtractDependencies,
  unaryMinusDependencies,
  unaryPlusDependencies,
  type MathNode,
} from "mathjs/number";

const MAX_EXPRESSION_LENGTH = 512;
const MAX_AST_NODES = 128;
const MAX_AST_DEPTH = 32;

// Only load number arithmetic, parsing and formatting into this private instance.
const arithmetic = create({
  addDependencies,
  divideDependencies,
  formatDependencies,
  multiplyDependencies,
  parseDependencies,
  subtractDependencies,
  unaryMinusDependencies,
  unaryPlusDependencies,
});

// Keep mathjs evaluation, but reject invalid intermediate arithmetic too.
for (const name of ["add", "subtract", "multiply", "divide", "unaryMinus", "unaryPlus"] as const) {
  const operation = arithmetic[name] as (...operands: number[]) => number;
  arithmetic.import({
    [name]: (...operands: number[]) => {
      if (name === "divide" && operands[1] === 0) throw new RangeError("Division by zero");
      const value = operation(...operands);
      if (!Number.isFinite(value)) throw new RangeError("Non-finite arithmetic result");
      return value;
    },
  }, { override: true });
}

const binaryOperators = new Set(["+:add", "-:subtract", "*:multiply", "/:divide"]);
const unaryOperators = new Set(["+:unaryPlus", "-:unaryMinus"]);

function isSimpleArithmeticTree(root: MathNode): boolean {
  const pending = [{ node: root, depth: 1 }];
  let nodeCount = 0;
  let hasBinaryOperation = false;
  while (pending.length > 0) {
    if (++nodeCount > MAX_AST_NODES) return false;
    const { node, depth } = pending.pop()!;
    if (depth > MAX_AST_DEPTH) return false;
    if (isConstantNode(node)) {
      if (typeof node.value !== "number" || !Number.isFinite(node.value)) return false;
    } else if (isParenthesisNode(node)) {
      pending.push({ node: node.content, depth: depth + 1 });
    } else if (isOperatorNode(node)) {
      if (node.implicit) return false;
      const signature = `${node.op}:${node.fn}`;
      if (node.args.length === 2 && binaryOperators.has(signature)) {
        hasBinaryOperation = true;
      } else if (node.args.length !== 1 || !unaryOperators.has(signature)) {
        return false;
      }
      pending.push(...node.args.map((child) => ({ node: child, depth: depth + 1 })));
    } else {
      return false;
    }
  }
  return hasBinaryOperation;
}

/** Evaluate only an expression (without its triggering '='); invalid input has no result. */
export function evaluateSimpleArithmetic(expression: string): string | null {
  if (expression.length > MAX_EXPRESSION_LENGTH || /[^0-9\s.+\-*/()×÷（）]/.test(expression)) return null;

  try {
    const normalized = expression
      .replaceAll("×", "*")
      .replaceAll("÷", "/")
      .replaceAll("（", "(")
      .replaceAll("）", ")")
      .replace(/\s/g, " ");
    const root = arithmetic.parse(normalized);
    if (!isSimpleArithmeticTree(root)) return null;
    const value: number = root.evaluate();
    if (value === 0) return "0";
    if (Number.isInteger(value)) return String(value);
    // This is a number-based hint, not arbitrary-precision financial arithmetic.
    return arithmetic.format(value, { precision: 15, lowerExp: -9, upperExp: 21 });
  } catch {
    return null;
  }
}
