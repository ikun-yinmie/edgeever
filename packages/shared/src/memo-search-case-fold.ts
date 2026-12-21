// Unicode 16.0.0 default simple case-fold mappings (CaseFolding.txt C + S).
// Source: https://www.unicode.org/Public/16.0.0/ucd/CaseFolding.txt
import SIMPLE_CASE_FOLD_DATA from "./unicode-simple-case-fold.json";

const simpleFold = new Map<number, number>();
for (const [start, end, delta] of SIMPLE_CASE_FOLD_DATA.simpleCaseFoldRanges) {
  for (let codePoint = start; codePoint <= end; codePoint += 1) {
    simpleFold.set(codePoint, codePoint + delta);
  }
}

const canonicalFold = (codePoint: number) => {
  let folded = simpleFold.get(codePoint) ?? codePoint;
  for (let index = 0; index < 4; index += 1) {
    const next = simpleFold.get(folded);
    if (next === undefined || next === folded) break;
    folded = next;
  }
  return folded;
};

const foldVariants = new Map<number, Set<number>>();
for (const codePoint of [...simpleFold.keys(), ...simpleFold.values()]) {
  const folded = canonicalFold(codePoint);
  const variants = foldVariants.get(folded) ?? new Set<number>();
  variants.add(codePoint);
  variants.add(folded);
  foldVariants.set(folded, variants);
  simpleFold.set(codePoint, folded);
}

const escapeGlobLiteral = (value: string) => value.replace(/[*?\[\]]/g, (character) => {
  if (character === "*") return "[*]";
  if (character === "?") return "[?]";
  if (character === "[") return "[[]";
  return "[]]";
});

export const foldMemoSearchCase = (value: string) => Array.from(value, (character) =>
  String.fromCodePoint(simpleFold.get(character.codePointAt(0)!) ?? character.codePointAt(0)!)
).join("");

export const memoSearchCaseInsensitiveGlobLiteral = (value: string) => Array.from(value, (character) => {
  const folded = simpleFold.get(character.codePointAt(0)!);
  if (folded === undefined) return escapeGlobLiteral(character);
  const variants = [...(foldVariants.get(folded) ?? new Set([folded]))].sort((left, right) => left - right);
  return variants.length > 1
    ? `[${variants.map((codePoint) => String.fromCodePoint(codePoint)).join("")}]`
    : escapeGlobLiteral(character);
}).join("");
