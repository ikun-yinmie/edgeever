import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const toolbarSource = readFileSync(new URL("./EditorToolbar.tsx", import.meta.url), "utf8");

describe("editor list toolbar order", () => {
  test("places unordered, ordered, todo, child-todo, and reject controls in sequence", () => {
    const controls = [
      't("editorToolbar.bulletList")',
      't("editorToolbar.orderedList")',
      't("editorToolbar.taskList")',
      't("editorToolbar.taskAddChild")',
      't("editorToolbar.taskRejected")',
    ];
    const positions = controls.map((control) => toolbarSource.indexOf(control));

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });
});
