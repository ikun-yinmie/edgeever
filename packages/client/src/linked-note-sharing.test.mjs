import { describe, expect, test } from "bun:test";
import { createMemoShareSelection, LinkedMemoShareSelectionError } from "./linked-note-sharing.ts";

const candidates = [
  { id: "a", title: "A", alreadyShared: false },
  { id: "b", title: "B", alreadyShared: true },
  { id: "c", title: "C", alreadyShared: false },
];
const setup = () => {
  const writes = [];
  const loads = [];
  return {
    writes,
    loads,
    options: {
      memoId: "source",
      loadCandidates: async () => { loads.push(true); return { candidates }; },
      shareMemo: async (id) => { writes.push(id); return { id }; },
    },
  };
};

describe("explicit linked-note share selection", () => {
  test("defaults to sharing only the source, without fetching or selecting links", async () => {
    const { options, writes, loads } = setup();
    expect(await createMemoShareSelection(options)).toEqual({ id: "source" });
    expect(writes).toEqual(["source"]);
    expect(loads).toEqual([]);
  });

  test("shares only checked direct candidates once without rewriting existing grants", async () => {
    const { options, writes, loads } = setup();
    await createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a", "a", "b"],
      shareMemo: async (id) => {
        writes.push(id);
        if (id === "b") throw Object.assign(new Error("already shared"), { code: "already_shared" });
        return { id };
      },
    });
    expect(writes).toEqual(["source", "a", "b"]);
    expect(loads).toEqual([true]); // Never loads A's outgoing links.
  });

  test.each(["foreign", "deleted", "transitive", "backlink", "source"])("rejects %s before any grant", async (id) => {
    const { options, writes } = setup();
    await expect(createMemoShareSelection({ ...options, selectedMemoIds: ["a", id] }))
      .rejects.toBeInstanceOf(LinkedMemoShareSelectionError);
    expect(writes).toEqual([]);
  });

  test("fails closed before writing when revalidation fails", async () => {
    const { options, writes } = setup();
    await expect(createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a"],
      loadCandidates: async () => { throw new Error("offline"); },
    })).rejects.toThrow("offline");
    expect(writes).toEqual([]);
  });

  test("creates selected public shares through one batch callback", async () => {
    const { options, writes, loads } = setup();
    const result = await createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a", "included", "a"],
      loadCandidates: async () => {
        loads.push(true);
        return { candidates: [
          ...candidates,
          { id: "included", title: "Included elsewhere", alreadyShared: true, independent: false },
        ] };
      },
      shareMemo: async (id) => { writes.push(`single:${id}`); return { id }; },
      shareMemoBatch: async (sourceId, linkedMemoIds) => {
        writes.push({ sourceId, linkedMemoIds: [...linkedMemoIds] });
        return { id: sourceId };
      },
    });
    expect(result).toEqual({ id: "source" });
    expect(writes).toEqual([{ sourceId: "source", linkedMemoIds: ["a", "included"] }]);
    expect(loads).toEqual([true]);
  });

  test("rejects newly independent public candidates before invoking the batch callback", async () => {
    const { options, writes } = setup();
    await expect(createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a"],
      loadCandidates: async () => ({ candidates: [{ ...candidates[0], alreadyShared: true, independent: true }] }),
      shareMemoBatch: async (...args) => { writes.push(args); },
    })).rejects.toBeInstanceOf(LinkedMemoShareSelectionError);
    expect(writes).toEqual([]);
  });

  test("revalidates active grants and uses idempotent create calls", async () => {
    const { options, writes } = setup();
    await createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a"],
      loadCandidates: async () => ({ candidates: [{ ...candidates[0], alreadyShared: true }] }),
      shareMemo: async (id) => {
        writes.push(id);
        if (id === "a") throw Object.assign(new Error("already shared"), { code: "already_shared" });
      },
    });
    expect(writes).toEqual(["source", "a"]);
  });

  test("retries selected notes whose existing grant was revoked after the picker loaded", async () => {
    const { options } = setup();
    const writes = [];
    await createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a"],
      loadCandidates: async () => ({ candidates: [{ ...candidates[0], alreadyShared: true }] }),
      shareMemo: async (id) => { writes.push(id); },
    });
    expect(writes).toEqual(["source", "a"]);
  });

  test("tolerates a racing group grant without updating its policy", async () => {
    const { options } = setup();
    const writes = [];
    await createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a", "c"],
      shareMemo: async (id) => {
        writes.push(id);
        if (id !== "c") throw Object.assign(new Error("duplicate"), { code: "already_shared" });
        return { id };
      },
    });
    expect(writes).toEqual(["source", "a", "c"]);
  });

  test("stops on failure and retries using independent completed grants", async () => {
    const shared = new Set();
    const writes = [];
    let fail = true;
    const options = {
      memoId: "source",
      selectedMemoIds: ["a", "c"],
      loadCandidates: async () => ({ candidates: candidates.map((item) => ({ ...item, alreadyShared: shared.has(item.id) })) }),
      shareMemo: async (id) => {
        writes.push(id);
        if (id === "c" && fail) throw new Error("network failure");
        if (shared.has(id)) throw Object.assign(new Error("duplicate"), { code: "already_shared" });
        shared.add(id);
      },
    };
    await expect(createMemoShareSelection(options)).rejects.toThrow("network failure");
    expect([...shared]).toEqual(["source", "a"]);
    fail = false;
    await createMemoShareSelection(options);
    expect(writes).toEqual(["source", "a", "c", "source", "a", "c"]);
    expect([...shared]).toEqual(["source", "a", "c"]);
  });

  test("does not grant selected targets if source creation fails", async () => {
    const { options } = setup();
    const writes = [];
    await expect(createMemoShareSelection({
      ...options,
      selectedMemoIds: ["a"],
      shareMemo: async (id) => { writes.push(id); throw new Error("forbidden"); },
    })).rejects.toThrow("forbidden");
    expect(writes).toEqual(["source"]);
  });
});
