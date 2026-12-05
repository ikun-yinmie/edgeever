import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { evaluateSimpleArithmetic } from "./simple-arithmetic.ts";

describe("evaluateSimpleArithmetic", () => {
  test("evaluates binary addition", () => {
    assert.equal(evaluateSimpleArithmetic("1 + 2"), "3");
  });

  test("subtracts signed decimal operands", () => {
    assert.equal(evaluateSimpleArithmetic("-2.5 - +1.25"), "-3.75");
    assert.equal(evaluateSimpleArithmetic("2 - -3"), "5");
  });

  test("uses multiplication precedence and parentheses", () => {
    assert.equal(evaluateSimpleArithmetic("2 + 3 * 4"), "14");
    assert.equal(evaluateSimpleArithmetic("(2 + 3) * 4"), "20");
    assert.equal(evaluateSimpleArithmetic("-.5 * (+2.)"), "-1");
  });

  test("divides with left associativity", () => {
    assert.equal(evaluateSimpleArithmetic("12 / 3 / 2"), "2");
    assert.equal(evaluateSimpleArithmetic("1 / (2 + 2)"), "0.25");
  });

  test("normalizes Chinese arithmetic symbols", () => {
    assert.equal(evaluateSimpleArithmetic("（1.5 + 2.5）× 3 ÷ 2"), "6");
    assert.equal(evaluateSimpleArithmetic("\u3000（-2）×（+3）\t"), "-6");
  });

  for (const expression of [
    "1 + 2 # ignored",
    "add(1, 2)",
    "x = 1 + 2",
    "x + 1",
    "globalThis.process.exit()",
    "constructor.constructor('return 1')()",
    "1e3 + 2",
    "0x10 + 1",
    "2 ^ 3",
    "2 ** 3",
    "7 % 2",
    "2! + 1",
    "[1 + 2]",
    "1 + 2; 3 + 4",
    "1 + 2 =",
    "1 + 2＝",
    "１ + ２",
    "1 − 2",
    "1 + 2\u200b",
  ]) {
    test(`rejects non-whitelisted syntax: ${JSON.stringify(expression)}`, () => {
      assert.equal(evaluateSimpleArithmetic(expression), null);
    });
  }

  for (const expression of ["2(3 + 4)", "(1 + 2)(3 + 4)", "2 .5 + 1", "1 2 + 3", "2 .* 3", "2 ./ 3"]) {
    test(`rejects implicit or non-simple operators: ${expression}`, () => {
      assert.equal(evaluateSimpleArithmetic(expression), null);
    });
  }

  for (const expression of ["42", "-3.5", "+2", "((2))", "--2", "-(-2)"]) {
    test(`requires a binary operation: ${expression}`, () => {
      assert.equal(evaluateSimpleArithmetic(expression), null);
    });
  }

  for (const expression of ["1 / 0", "0 / 0", "1 / (2 - 2)", "-1 / +0", "1 / (1 / 0)", "0 / (1 / 0)"]) {
    test(`rejects division by zero throughout the tree: ${expression}`, () => {
      assert.equal(evaluateSimpleArithmetic(expression), null);
    });
  }

  test("rejects non-finite numeric literals", () => {
    assert.equal(evaluateSimpleArithmetic(`${"9".repeat(400)} + 1`), null);
    assert.equal(evaluateSimpleArithmetic(`1 / ${"9".repeat(400)}`), null);
  });

  test("rejects non-finite intermediate results", () => {
    const large = "9".repeat(155);
    assert.equal(evaluateSimpleArithmetic(`${large} * ${large}`), null);
    assert.equal(evaluateSimpleArithmetic(`1 / (${large} * ${large})`), null);
    assert.equal(evaluateSimpleArithmetic(`0 * (${large} * ${large})`), null);
  });

  test("formats decimal results without floating-point tails", () => {
    assert.equal(evaluateSimpleArithmetic("0.1 + 0.2"), "0.3");
    assert.equal(evaluateSimpleArithmetic("0.3 - 0.1"), "0.2");
    assert.equal(evaluateSimpleArithmetic("0.1 * 0.2"), "0.02");
    assert.equal(evaluateSimpleArithmetic("1 / 3"), "0.333333333333333");
    assert.equal(evaluateSimpleArithmetic("1234567890123456 + 1"), "1234567890123457");
  });

  test("does not display negative zero", () => {
    assert.equal(evaluateSimpleArithmetic("-0 * 2"), "0");
    assert.equal(evaluateSimpleArithmetic("0 / -3"), "0");
    assert.equal(evaluateSimpleArithmetic("2 - 2"), "0");
  });

  test("bounds raw expression length at 512 characters", () => {
    assert.equal(evaluateSimpleArithmetic("1+2".padEnd(512)), "3");
    assert.equal(evaluateSimpleArithmetic("1+2".padEnd(513)), null);
  });

  test("bounds total AST nodes at 128 independently of depth", () => {
    function balancedSum(terms: number): string {
      if (terms === 1) return "1";
      const left = Math.floor(terms / 2);
      return `(${balancedSum(left)}+${balancedSum(terms - left)})`;
    }
    assert.equal(evaluateSimpleArithmetic(`(${balancedSum(43)})`), "43");
    assert.equal(evaluateSimpleArithmetic(balancedSum(44)), null);
  });

  test("bounds parenthesized AST depth at 32", () => {
    assert.equal(evaluateSimpleArithmetic(`${"(".repeat(30)}1+2${")".repeat(30)}`), "3");
    assert.equal(evaluateSimpleArithmetic(`${"(".repeat(31)}1+2${")".repeat(31)}`), null);
  });

  test("bounds unary AST depth at 32", () => {
    assert.equal(evaluateSimpleArithmetic(`${"-".repeat(30)}1+2`), "3");
    assert.equal(evaluateSimpleArithmetic(`${"-".repeat(31)}1+2`), null);
  });

  test("bounds flat operator-chain AST depth at 32", () => {
    assert.equal(evaluateSimpleArithmetic(Array(32).fill("1").join("+")), "32");
    assert.equal(evaluateSimpleArithmetic(Array(33).fill("1").join("+")), null);
  });

  for (const expression of ["", " \t\n", ".", "()", "1 +", "* 2", "1 /", "(1 + 2", "1 + 2)", "1 + ()", "1..2 + 3", "1 + * 2"]) {
    test(`rejects incomplete arithmetic: ${JSON.stringify(expression)}`, () => {
      assert.equal(evaluateSimpleArithmetic(expression), null);
    });
  }
});
