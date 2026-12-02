import { expect, test } from "@playwright/test";

const paragraph = (text = "") => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const task = (text: string, children: object[] = []) => ({ type: "taskItem", content: [paragraph(text), ...children] });

for (const kind of ["image", "file", "pdf"] as const) {
  test(`${kind}: Enter then Tab creates a child after media without indenting its parent`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/task-indent-image.svg", route => route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>',
    }));
    const media = kind === "image"
      ? { type: "image", attrs: { src: "/task-indent-image.svg", alt: "Evidence" } }
      : { type: "paragraph", content: [{
        type: kind === "file" ? "edgeeverFileAttachment" : "edgeeverPdfAttachment",
        attrs: { url: "/task-indent-attachment", filename: `evidence.${kind === "file" ? "zip" : "pdf"}`, label: "Evidence", displayMode: "compact" },
      }] };
    const { notebooks } = await (await page.request.get("/api/v1/notebooks")).json();
    const created = await page.request.post("/api/v1/memos", { data: {
      notebookId: notebooks[0].id,
      title: `task-media-indent-${kind}-${Date.now()}`,
      contentJson: { type: "doc", content: [
        { type: "taskList", content: [task("Previous"), task("Parent", [media])] },
        paragraph("Outside"),
      ] },
    } });
    expect(created.status()).toBe(201);
    const { memo } = await created.json();
    try {
      await page.goto("/");
      await page.getByRole("button", { name: "全部笔记", exact: true }).click();
      await page.locator(`[data-memo-id="${memo.id}"]`).locator("button").first().click();
      await page.getByRole("radio", { name: "编辑", exact: true }).click();
      const editor = page.locator(".ProseMirror").first();
      await expect(editor).toContainText("Parent");
      await expect(editor.locator(".edgeever-task-add-child")).toHaveCount(0);
      const rootTasks = editor.locator(':scope > ul[data-type="taskList"] > li');
      const parent = rootTasks.nth(1);
      const original = await editor.evaluate(element => (element as any).editor.getJSON().content[0].content[1]);
      await editor.evaluate((element, mediaKind) => {
        const instance = (element as any).editor;
        const content = element.querySelectorAll(':scope > ul[data-type="taskList"] > li > div')[1];
        const mediaElement = content.children[1];
        if (mediaKind === "image") instance.commands.setNodeSelection(instance.view.posAtDOM(content, 1));
        else instance.commands.setTextSelection(instance.view.posAtDOM(mediaElement, mediaElement.childNodes.length));
        instance.view.focus();
      }, kind);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.insertText("New child");
      await expect(rootTasks).toHaveCount(2);
      await expect(parent.locator(':scope > div > ul[data-type="taskList"] > li')).toHaveCount(1);
      const after = await editor.evaluate(element => (element as any).editor.getJSON().content[0].content[1]);
      expect(after.attrs).toEqual(original.attrs);
      expect(after.content[0]).toEqual(original.content[0]);
      expect(after.content[1]).toEqual(original.content[1]);
      expect(after.content[2].type).toBe("taskList");
      expect(after.content[2].content[0].content[0].content[0].text).toBe("New child");
      await expect(editor.locator(":scope > p")).toHaveText(["Outside"]);
      await expect.poll(async () => {
        const { memo: saved } = await (await page.request.get(`/api/v1/memos/${memo.id}`)).json();
        return saved.contentJson.content[0].content[1];
      }, { timeout: 60_000 }).toEqual(after);
      await page.screenshot({ path: test.info().outputPath(`task-media-${kind}.png`) });
      expect(errors).toEqual([]);
    } finally {
      await page.request.delete(`/api/v1/memos/${memo.id}`);
      await page.request.delete(`/api/v1/memos/${memo.id}?permanent=1`);
    }
  });
}
