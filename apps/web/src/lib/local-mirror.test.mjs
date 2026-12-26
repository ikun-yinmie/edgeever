import { afterEach, describe, expect, test } from "bun:test";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { listMemos } from "../../../api/src/memo-list-service.ts";
import { createSelfHostedStorageAdapter } from "../../../api/src/self-hosted-storage-adapter.ts";

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const { localDb } = await import("./local-db.ts");
const {
  createLocalDataScope,
  clearLocalScope,
  createLocalMemo,
  getLocalMemo,
  listLocalTemplates,
  listLocalTags,
  listLocalMemos,
  putLocalTemplate,
  putLocalMemo,
  putLocalMemoUpdate,
  cacheSavedLocalMemo,
  applyLocalTagRename,
  applyLocalMemoMove,
  applyLocalMemoPin,
  applyLocalMemoTheme,
  applyLocalMemoStatus,
  putLocalMemoIfNotStale,
  applyLocalMemoDeleteBatch,
  applyLocalEmptyTrash,
  updateLocalNotebook,
  getLocalNotebook,
  deleteLocalNotebook,
  putLocalNotebook,
  mergeLocalMemos,
  putLocalMemoRevisions,
  listLocalMemoRevisions,
  getLocalMemoRevision,
  putLocalResource,
  createLocalResource,
  listLocalResources,
  listLocalMemoIdMappings,
  observeLocalMemoIdMappings,
  replaceLocalResources,
  remapLocalDraftMemoId,
  replaceLocalMemoId,
  hasLocalSyncCursorRewound,
  syncLocalMirror,
} = await import("./local-mirror.ts");
const { api } = await import("./api.ts");
const { queueLocalAction } = await import("./sync-queue.ts");
const { setSyncPause } = await import("./sync-preferences.ts");
const { getCachedLocalResourceBytes } = await import("./local-resource-cache.ts");

afterEach(async () => {
  await localDb.transaction(
    "rw",
    [localDb.drafts, localDb.syncQueue, localDb.notebooks, localDb.memos, localDb.templates, localDb.revisions, localDb.resources, localDb.syncMeta, localDb.idMappings],
    async () => {
      await Promise.all([
        localDb.drafts.clear(),
        localDb.syncQueue.clear(),
        localDb.notebooks.clear(),
        localDb.memos.clear(),
        localDb.templates.clear(),
        localDb.revisions.clear(),
        localDb.resources.clear(),
        localDb.syncMeta.clear(),
        localDb.idMappings.clear(),
      ]);
    },
  );
});

// listLocalMemos only returns notes whose notebook exists in the mirror, so a
// listed note needs its notebook row first — exactly like a real workspace.
const seedNotebook = (scope, id) => putLocalNotebook(scope, {
  id,
  parentId: null,
  name: id,
  slug: null,
  icon: null,
  color: null,
  sortOrder: 0,
  memoCount: 0,
  lastMemoUpdatedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const seedMemoSortRows = async (scope) => {
  await seedNotebook(scope, "inbox");
  const template = await createLocalMemo(scope, { notebookId: "inbox" });
  await localDb.memos.delete([scope, template.id]);
  const rows = [
    ["memo_4", "Alpha", false, "03", "02"],
    ["memo_p1", "ALPHA", true, "01", "01"],
    ["memo_6", "", false, "05", "05"],
    ["memo_2", "alpha", false, "01", "03"],
    ["memo_p3", "Zulu", true, "03", "02"],
    ["memo_1", "Zulu", false, "04", "01"],
    ["memo_7", null, false, "05", "05"],
    ["memo_5", "bravo", false, "02", "04"],
    ["memo_p2", "Alpha", true, "01", "01"],
    ["memo_3", "ALPHA", false, "02", "02"],
  ].map(([id, title, isPinned, createdDay, updatedDay]) => ({
    ...template, scope, id, title, isPinned, excerpt: `Excerpt ${id}`,
    createdAt: `2026-08-${createdDay}T00:00:00.000Z`,
    updatedAt: `2026-08-${updatedDay}T01:00:00.000Z`,
  }));
  await localDb.memos.bulkPut(rows);
  return rows;
};

const createMemoSortApiDatabase = (rows) => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE memos (
      id TEXT PRIMARY KEY, workspace_id TEXT, notebook_id TEXT, title TEXT, excerpt TEXT,
      tags_json TEXT, theme TEXT, status TEXT, is_pinned INTEGER, is_archived INTEGER,
      is_deleted INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE memo_contents (memo_id TEXT PRIMARY KEY, revision INTEGER, content_text TEXT, content_markdown TEXT);
  `);
  for (const memo of rows) {
    sqlite.query("INSERT INTO memos VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      memo.id, "sort-workspace", memo.notebookId, memo.title, memo.excerpt, JSON.stringify(memo.tags),
      memo.theme ?? null, memo.status ?? null, Number(memo.isPinned), Number(memo.isArchived),
      Number(memo.isDeleted), memo.createdAt, memo.updatedAt, memo.deletedAt,
    );
    sqlite.query("INSERT INTO memo_contents VALUES (?, ?, ?, ?)").run(
      memo.id, memo.revision, memo.contentText, memo.contentMarkdown,
    );
  }
  return { sqlite, database: createSelfHostedStorageAdapter(sqlite, tmpdir()).db };
};

const memoSortModes = ["updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc"];

describe("local memo sorting", () => {
  test.each(memoSortModes.flatMap((sort) => [[sort, false], [sort, true]]))(
    "%s compares timestamp text using API binary order (trash=%p)",
    async (sort, trash) => {
      const scope = createLocalDataScope("https://notes.example.org", "sort-user");
      const [template] = await seedMemoSortRows(scope);
      const rows = [
        "2026-08-01T00:00:00+00:00", "2026-08-01T00:00:00.000Z",
        "2026-08-01T00:00:00Z", "2026-08-01T00:00:00-00:00",
      ].map((timestamp, index) => ({
        ...template, id: `memo_${index}`, createdAt: timestamp, updatedAt: timestamp,
        isDeleted: trash, deletedAt: trash ? timestamp : null,
      }));
      await localDb.memos.clear();
      await localDb.memos.bulkPut(rows);
      const { sqlite, database } = createMemoSortApiDatabase(rows);
      try {
        const remote = await listMemos(database, { workspaceId: "sort-workspace", sort, includeTrash: trash });
        const local = await listLocalMemos(scope, { sort, trash });
        expect(local.memos.map((memo) => memo.id)).toEqual(remote.memos.map((memo) => memo.id));
      } finally {
        sqlite.close();
      }
    },
  );

  test.each(memoSortModes.flatMap((sort) => [[sort, false], [sort, true]]))(
    "%s preserves API order and totals across every cached page (trash=%p)",
    async (sort, trash) => {
      const scope = createLocalDataScope("https://notes.example.org", "sort-user");
      const rows = (await seedMemoSortRows(scope)).map((memo, index) => ({
        ...memo, isDeleted: trash, deletedAt: trash ? `2026-09-0${index % 3 + 1}T00:00:00.000Z` : null,
      }));
      await localDb.memos.bulkPut(rows);
      const { sqlite, database } = createMemoSortApiDatabase(rows);
      const ids = [];
      let cursor;
      try {
        for (let offset = 0; offset < rows.length; offset += 2) {
          const remote = await listMemos(database, { workspaceId: "sort-workspace", sort, includeTrash: trash, limit: 2, cursor });
          const local = await listLocalMemos(scope, { sort, trash, limit: 2, offset });
          expect(local.memos.map((memo) => memo.id)).toEqual(remote.memos.map((memo) => memo.id));
          expect(local.totalCount).toBe(rows.length);
          expect(local.totalCount).toBe(remote.totalCount);
          expect(Boolean(local.nextCursor)).toBe(Boolean(remote.nextCursor));
          ids.push(...local.memos.map((memo) => memo.id));
          cursor = remote.nextCursor;
        }
        expect(new Set(ids).size).toBe(rows.length);
      } finally {
        sqlite.close();
      }
    },
  );

  test.each(memoSortModes.flatMap(
    (sort) => [[sort, false], [sort, true]],
  ))(
    "%s matches API binary descending id ties, independent of locale (trash=%p)",
    async (sort, trash) => {
      const scope = createLocalDataScope("https://notes.example.org", "sort-user");
      const [template] = await seedMemoSortRows(scope);
      const rows = ["memo_A", "memo_a", "memo-9", "memo_9", "memo_😀", "memo_\uE000"].map((id) => ({
        ...template, id, isDeleted: trash, deletedAt: trash ? template.updatedAt : null,
      }));
      await localDb.memos.clear();
      await localDb.memos.bulkPut(rows);
      const { sqlite, database } = createMemoSortApiDatabase(rows);
      try {
        const remote = await listMemos(database, { workspaceId: "sort-workspace", sort, includeTrash: trash });
        const local = await listLocalMemos(scope, { sort, trash });
        expect(local.memos.map((memo) => memo.id)).toEqual(remote.memos.map((memo) => memo.id));
      } finally {
        sqlite.close();
      }
    },
  );

  test.each(["title-asc", "title-desc"])("%s matches API binary collation, ASCII-only case folding, and untrimmed titles", async (sort) => {
    const scope = createLocalDataScope("https://notes.example.org", "sort-user");
    const [template] = await seedMemoSortRows(scope);
    const rows = ["ÉCLAIR", "éclair", " ALPHA ", "alpha", "中", "\uE000", "😀", "", null].map((title, index) => ({
      ...template, id: `memo_${index}`, title, excerpt: `Not a sort key ${index}`,
    }));
    await localDb.memos.clear();
    await localDb.memos.bulkPut(rows);
    const { sqlite, database } = createMemoSortApiDatabase(rows);
    try {
      const remote = await listMemos(database, { workspaceId: "sort-workspace", sort });
      const local = await listLocalMemos(scope, { sort });
      expect(local.memos.map((memo) => memo.id)).toEqual(remote.memos.map((memo) => memo.id));
    } finally {
      sqlite.close();
    }
  });

  test("title-desc reverses only title order, not pins or update/id ties", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "sort-user");
    await seedMemoSortRows(scope);
    const result = await listLocalMemos(scope, { sort: "title-desc" });
    expect(result.memos.map((memo) => memo.id)).toEqual([
      "memo_p3", "memo_p2", "memo_p1", "memo_7", "memo_6", "memo_1", "memo_5", "memo_2", "memo_4", "memo_3",
    ]);
  });

  test("title-asc keeps pins first with case-insensitive titles and stable update/id ties", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "sort-user");
    await seedMemoSortRows(scope);
    const result = await listLocalMemos(scope, { sort: "title-asc" });
    expect(result.memos.map((memo) => memo.id)).toEqual([
      "memo_p2", "memo_p1", "memo_p3", "memo_2", "memo_4", "memo_3", "memo_5", "memo_1", "memo_7", "memo_6",
    ]);
  });

  test("created-asc uses creation time without reversing pins or id ties", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "sort-user");
    await seedMemoSortRows(scope);
    const result = await listLocalMemos(scope, { sort: "created-asc" });
    expect(result.memos.map((memo) => memo.id)).toEqual([
      "memo_p2", "memo_p1", "memo_p3", "memo_2", "memo_5", "memo_3", "memo_4", "memo_1", "memo_7", "memo_6",
    ]);
  });

  test("created-desc keeps pins ahead of newer unpinned notes", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "sort-user");
    await seedMemoSortRows(scope);
    const result = await listLocalMemos(scope, { sort: "created-desc" });
    expect(result.memos.map((memo) => memo.id)).toEqual([
      "memo_p3", "memo_p2", "memo_p1", "memo_7", "memo_6", "memo_1", "memo_4", "memo_5", "memo_3", "memo_2",
    ]);
  });

  test("updated-asc keeps pins first and descending ids for equal update times", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "sort-user");
    await seedMemoSortRows(scope);
    const result = await listLocalMemos(scope, { sort: "updated-asc" });
    expect(result.memos.map((memo) => memo.id)).toEqual([
      "memo_p2", "memo_p1", "memo_p3", "memo_1", "memo_4", "memo_3", "memo_2", "memo_5", "memo_7", "memo_6",
    ]);
  });
});

describe("local mirror", () => {
  test("defaults old and new notes to no status and preserves summary metadata", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    await seedNotebook(scope, "inbox");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    expect(memo.status).toBeNull();
    const { status: _status, ...legacy } = memo;
    await localDb.memos.put({ ...legacy, scope });
    expect((await getLocalMemo(scope, memo.id)).status).toBeNull();
    expect((await listLocalMemos(scope, {})).memos[0].status).toBeNull();
    await putLocalMemo(scope, { ...memo, theme: "letter", status: "in_progress" });
    expect((await listLocalMemos(scope, {})).memos[0]).toMatchObject({ theme: "letter", status: "in_progress" });
  });

  test("preserves omitted status, honors null, and rejects older status snapshots after a clear", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    const selected = await applyLocalMemoStatus(scope, memo.id, "completed");
    await putLocalMemo(scope, { ...selected, status: undefined, title: "Unrelated update" });
    expect((await getLocalMemo(scope, memo.id)).status).toBe("completed");
    await putLocalMemo(scope, { ...selected, status: null });
    expect((await getLocalMemo(scope, memo.id)).status).toBeNull();
    const cleared = await applyLocalMemoStatus(scope, memo.id, null);
    await putLocalMemoIfNotStale(scope, { ...selected, status: "completed" });
    expect((await getLocalMemo(scope, memo.id))).toMatchObject({ status: null, updatedAt: cleared.updatedAt });
    // A content autosave may still hold the detail from before the clear.
    const saved = await putLocalMemoUpdate(scope, selected, { title: "Saved content", contentJson: memo.contentJson, tags: [] });
    expect(saved.status).toBeNull();
    expect((await getLocalMemo(scope, memo.id)).status).toBeNull();
  });

  for (const bootstrap of [false, true]) {
    for (const status of ["in_progress", "completed", "cancelled", null]) {
      test(`overlays queued status ${status} during ${bootstrap ? "bootstrap" : "incremental pull"}`, async () => {
        const scope = createLocalDataScope("https://notes.example.org", "user-1");
        await seedNotebook(scope, "inbox");
        const created = await createLocalMemo(scope, { notebookId: "inbox" });
        const memo = { ...created, id: "remote-status", status: "completed" };
        await putLocalMemo(scope, memo);
        await applyLocalMemoStatus(scope, memo.id, status);
        await queueLocalAction(scope, "memo.status", memo.id, { memoId: memo.id, status });
        const original = { syncBootstrap: api.syncBootstrap, syncChanges: api.syncChanges };
        const stale = { ...memo, revision: 9, title: "New remote content", updatedAt: "2099-01-01T00:00:00.000Z" };
        if (!bootstrap) {
          await localDb.syncMeta.bulkPut([
            { scope, key: "cursor", value: "1", updatedAt: memo.updatedAt },
            { scope, key: "identity", value: "workspace", updatedAt: memo.updatedAt },
          ]);
        }
        api.syncBootstrap = async () => ({ notebooks: [], memos: [stale], snapshotCursor: 2, syncIdentity: "workspace", nextAfterId: null });
        api.syncChanges = async () => ({ changes: [{ entityType: "memo", entityId: memo.id, operation: "upsert", memo: stale }], cursor: 2, serverCursor: 2, hasMore: false, syncIdentity: "workspace" });
        try {
          await syncLocalMirror(scope);
          expect((await getLocalMemo(scope, memo.id))).toMatchObject({ status, title: "New remote content", revision: 9 });
        } finally {
          api.syncBootstrap = original.syncBootstrap;
          api.syncChanges = original.syncChanges;
        }
      });
    }
  }

  test("keeps an acknowledged clear when an older pull response arrives after the queue is empty", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    const remote = { ...memo, id: "late-status-pull", status: "completed", revision: 1 };
    await putLocalMemo(scope, remote);
    await localDb.syncMeta.bulkPut([
      { scope, key: "cursor", value: "1", updatedAt: memo.updatedAt },
      { scope, key: "identity", value: "workspace", updatedAt: memo.updatedAt },
    ]);
    const original = { syncChanges: api.syncChanges, updateMemo: api.updateMemo };
    let started;
    let release;
    const startedPromise = new Promise((resolve) => { started = resolve; });
    const response = new Promise((resolve) => { release = resolve; });
    api.syncChanges = async () => { started(); return response; };
    api.updateMemo = async () => ({ memo: { ...remote, status: null, updatedAt: "2099-01-01T00:00:00.000Z" } });
    const stalePage = { changes: [{ entityType: "memo", entityId: remote.id, operation: "upsert", memo: remote }], cursor: 2, serverCursor: 2, hasMore: false, syncIdentity: "workspace" };
    try {
      const pulling = syncLocalMirror(scope);
      await startedPromise;
      await applyLocalMemoStatus(scope, remote.id, null);
      await queueLocalAction(scope, "memo.status", remote.id, { memoId: remote.id, status: null });
      const { syncQueuedChanges } = await import("./sync-queue.ts");
      expect(await syncQueuedChanges({ scope })).toMatchObject({ synced: 1 });
      expect(await localDb.syncQueue.count()).toBe(0);
      release(stalePage);
      await pulling;
      expect((await getLocalMemo(scope, remote.id))).toMatchObject({ status: null, updatedAt: "2099-01-01T00:00:00.000Z" });
      await syncLocalMirror(scope);
      expect((await getLocalMemo(scope, remote.id)).status).toBeNull();
    } finally {
      release(stalePage);
      api.syncChanges = original.syncChanges;
      api.updateMemo = original.updateMemo;
    }
  });

  test("preserves a cleared temporary status when create acknowledgement is applied twice", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    await applyLocalMemoStatus(scope, memo.id, "completed");
    await applyLocalMemoStatus(scope, memo.id, null);
    const remote = { ...memo, id: "remote-cleared-status", status: "completed", revision: 1 };
    expect((await replaceLocalMemoId(scope, memo.id, remote)).status).toBeNull();
    expect((await replaceLocalMemoId(scope, memo.id, remote)).status).toBeNull();
  });

  test("records a durable mapping when a new memo receives its remote id", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const localMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "New note" });
    const remoteMemo = {
      ...localMemo,
      id: "memo-remote",
      revision: 1,
      contentHash: "remote-hash",
    };

    await replaceLocalMemoId(scope, localMemo.id, remoteMemo);

    expect(await listLocalMemoIdMappings(scope)).toEqual(new Map([[localMemo.id, remoteMemo.id]]));
  });

  test("observes a new memo id mapping so another live workspace can recover", async () => {
    const scope = createLocalDataScope("https://notes.example.org", "user-1");
    const localMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "New note" });
    const remoteMemo = {
      ...localMemo,
      id: "memo-remote",
      revision: 1,
      contentHash: "remote-hash",
    };
    const observedMapping = new Promise((resolve) => {
      const unsubscribe = observeLocalMemoIdMappings(scope, (mappings) => {
        if (mappings.get(localMemo.id) !== remoteMemo.id) return;
        unsubscribe();
        resolve(mappings);
      });
    });

    await replaceLocalMemoId(scope, localMemo.id, remoteMemo);

    expect(await observedMapping).toEqual(new Map([[localMemo.id, remoteMemo.id]]));
  });

  test("clears cached data, drafts, and pending changes for a reset scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const otherScope = createLocalDataScope("https://notes.example.org", "user-2");
    const scopedMemo = await createLocalMemo(scope, { notebookId: "demo-notebook", title: "Changed demo note" });
    const otherMemo = await createLocalMemo(otherScope, { notebookId: "private-notebook", title: "Keep me" });
    await localDb.drafts.bulkPut([
      { memoId: scopedMemo.id, title: "Demo draft", contentJson: { type: "doc", content: [] }, tagsText: "", updatedAt: "2026-01-01T00:00:00.000Z" },
      { memoId: otherMemo.id, title: "Private draft", contentJson: { type: "doc", content: [] }, tagsText: "", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    await localDb.syncQueue.bulkPut([
      {
        id: `memo.update:${scopedMemo.id}`,
        kind: "memo.update",
        scope,
        memoId: scopedMemo.id,
        status: "pending",
        payload: {},
        attemptCount: 0,
        lastError: null,
        nextAttemptAt: null,
        claimId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: `memo.update:${otherMemo.id}`,
        kind: "memo.update",
        scope: otherScope,
        memoId: otherMemo.id,
        status: "pending",
        payload: {},
        attemptCount: 0,
        lastError: null,
        nextAttemptAt: null,
        claimId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);

    await clearLocalScope(scope);

    expect(await getLocalMemo(scope, scopedMemo.id)).toBeNull();
    expect(await localDb.drafts.get(scopedMemo.id)).toBeUndefined();
    expect(await localDb.syncQueue.get(`memo.update:${scopedMemo.id}`)).toBeUndefined();
    expect(await getLocalMemo(otherScope, otherMemo.id)).not.toBeNull();
    expect(await localDb.drafts.get(otherMemo.id)).toBeDefined();
    expect(await localDb.syncQueue.get(`memo.update:${otherMemo.id}`)).toBeDefined();
  });

  test("rebuilds the browser mirror when the server change cursor rewinds", () => {
    expect(hasLocalSyncCursorRewound(42, 7)).toBe(true);
    expect(hasLocalSyncCursorRewound(42, 42)).toBe(false);
    expect(hasLocalSyncCursorRewound(42, 64)).toBe(false);
    expect(hasLocalSyncCursorRewound(42)).toBe(false);
  });

  test("replaces stale IndexedDB data after the server change log is reset", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await createLocalMemo(scope, { notebookId: "old-notebook", title: "Stale cached note" });
    await localDb.syncMeta.bulkPut([
      { scope, key: "cursor", value: "42", updatedAt: "2026-01-01T00:00:00.000Z" },
      { scope, key: "identity", value: "same-workspace", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const originalSyncChanges = api.syncChanges;
    const originalSyncBootstrap = api.syncBootstrap;
    api.syncChanges = async () => ({
      changes: [],
      cursor: 42,
      hasMore: false,
      serverCursor: 7,
      syncIdentity: "same-workspace",
    });
    api.syncBootstrap = async () => ({
      notebooks: [],
      memos: [],
      snapshotCursor: 7,
      syncIdentity: "same-workspace",
      totalCount: 0,
      nextAfterId: null,
    });

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: true, changed: 0 });
      expect((await listLocalMemos(scope, {})).totalCount).toBe(0);
      expect((await localDb.syncMeta.get([scope, "cursor"]))?.value).toBe("7");
    } finally {
      api.syncChanges = originalSyncChanges;
      api.syncBootstrap = originalSyncBootstrap;
    }
  });

  test("keeps a locally deleted memo deleted while its delete is queued", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Deleted offline" });
    await putLocalMemo(scope, { ...memo, isDeleted: true, deletedAt: "2026-01-02T00:00:00.000Z" });
    await localDb.syncQueue.put({
      id: `memo.delete:${memo.id}`,
      kind: "memo.delete",
      scope,
      memoId: memo.id,
      status: "pending",
      payload: { memoId: memo.id, permanent: false },
      attemptCount: 0,
      lastError: null,
      nextAttemptAt: null,
      claimId: null,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    await localDb.syncMeta.bulkPut([
      { scope, key: "cursor", value: "1", updatedAt: "2026-01-01T00:00:00.000Z" },
      { scope, key: "identity", value: "same-workspace", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const originalSyncChanges = api.syncChanges;
    api.syncChanges = async () => ({
      changes: [{
        entityType: "memo",
        operation: "upsert",
        entityId: memo.id,
        memo: { ...memo, isDeleted: false, revision: 9, title: "Resurrected?" },
        notebook: null,
      }],
      cursor: 2,
      hasMore: false,
      serverCursor: 2,
      syncIdentity: "same-workspace",
    });

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: false, changed: 1 });
      const stored = await getLocalMemo(scope, memo.id);
      // A stale alive snapshot must not undo the queued delete.
      expect(stored?.isDeleted).toBe(true);
      expect(stored?.title).toBe("Deleted offline");
      expect(stored?.revision).not.toBe(9);
    } finally {
      api.syncChanges = originalSyncChanges;
    }
  });

  test("keeps a queued theme while a stale remote snapshot arrives", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Themed offline" });
    await putLocalMemo(scope, { ...memo, theme: "letter" });
    await localDb.syncQueue.put({
      id: `action:${scope}:memo.setTheme:${memo.id}`,
      kind: "memo.setTheme",
      scope,
      memoId: memo.id,
      status: "pending",
      payload: { memoId: memo.id, theme: "letter" },
      attemptCount: 0,
      lastError: null,
      nextAttemptAt: null,
      claimId: null,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    await localDb.syncMeta.bulkPut([
      { scope, key: "cursor", value: "1", updatedAt: "2026-01-01T00:00:00.000Z" },
      { scope, key: "identity", value: "same-workspace", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const originalSyncChanges = api.syncChanges;
    api.syncChanges = async () => ({
      changes: [{
        entityType: "memo",
        operation: "upsert",
        entityId: memo.id,
        memo: { ...memo, theme: null, revision: 9, title: "Themed offline" },
        notebook: null,
      }],
      cursor: 2,
      hasMore: false,
      serverCursor: 2,
      syncIdentity: "same-workspace",
    });

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: false, changed: 1 });
      expect((await getLocalMemo(scope, memo.id))?.theme).toBe("letter");
    } finally {
      api.syncChanges = originalSyncChanges;
    }
  });

  test("keeps a queued delete across a bootstrap rebuild", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Deleted offline" });
    await putLocalMemo(scope, { ...memo, isDeleted: true, deletedAt: "2026-01-02T00:00:00.000Z" });
    await localDb.syncQueue.put({
      id: `memo.delete:${memo.id}`,
      kind: "memo.delete",
      scope,
      memoId: memo.id,
      status: "pending",
      payload: { memoId: memo.id, permanent: false },
      attemptCount: 0,
      lastError: null,
      nextAttemptAt: null,
      claimId: null,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    await localDb.syncMeta.bulkPut([
      { scope, key: "cursor", value: "1", updatedAt: "2026-01-01T00:00:00.000Z" },
      { scope, key: "identity", value: "old-workspace", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    const originalSyncChanges = api.syncChanges;
    const originalSyncBootstrap = api.syncBootstrap;
    api.syncChanges = async () => ({
      changes: [],
      cursor: 1,
      hasMore: false,
      serverCursor: 1,
      syncIdentity: "rebuilt-workspace",
    });
    api.syncBootstrap = async () => ({
      notebooks: [],
      memos: [{ ...memo, isDeleted: false, revision: 7, title: "Resurrected?" }],
      snapshotCursor: 3,
      syncIdentity: "rebuilt-workspace",
      totalCount: 1,
      nextAfterId: null,
    });

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: true, changed: 1 });
      const stored = await getLocalMemo(scope, memo.id);
      // The rebuild may refresh content, but the memo must stay in the trash
      // until the queued delete reaches the server.
      expect(stored?.isDeleted).toBe(true);
      expect(stored?.deletedAt).toBeTruthy();
    } finally {
      api.syncChanges = originalSyncChanges;
      api.syncBootstrap = originalSyncBootstrap;
    }
  });

  test("keeps the newest draft when memo ids are remapped more than once", async () => {
    await localDb.drafts.put({
      memoId: "local-memo",
      title: "Older draft",
      tagsText: "",
      contentJson: { type: "doc", content: [] },
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await localDb.drafts.put({
      memoId: "remote-memo",
      title: "Newer draft",
      tagsText: "",
      contentJson: { type: "doc", content: [] },
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    await remapLocalDraftMemoId("local-memo", "remote-memo");

    expect(await localDb.drafts.get("local-memo")).toBeUndefined();
    expect(await localDb.drafts.get("remote-memo")).toMatchObject({ title: "Newer draft" });
  });

  test("creates and lists a memo without a network request", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const memo = await createLocalMemo(scope, {
      notebookId: "nb-inbox",
      title: "Local note",
      contentMarkdown: "Hello local first",
      tags: ["draft"],
    });

    const result = await listLocalMemos(scope, { notebookId: "nb-inbox" });
    expect(result.totalCount).toBe(1);
    expect(result.memos[0]?.id).toBe(memo.id);
    expect(result.memos[0]?.excerpt).toContain("Hello local first");
  });

  test("searches local memo IDs and respects selected title/content fields", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const byId = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Unrelated", contentMarkdown: "Other" });
    const byTitle = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "title-search-token", contentMarkdown: "Other" });
    const byContent = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Unrelated", contentMarkdown: "content-search-token" });

    const idMatches = await listLocalMemos(scope, {
      q: byId.id, searchId: true, searchTitle: false, searchContent: false,
      caseSensitive: false, wholeWord: false,
    });
    const titleMatches = await listLocalMemos(scope, {
      q: "title-search-token", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: false,
    });
    const contentMatches = await listLocalMemos(scope, {
      q: "content-search-token", searchId: false, searchTitle: false, searchContent: true,
      caseSensitive: false, wholeWord: false,
    });
    const excludedTitleMatches = await listLocalMemos(scope, {
      q: "title-search-token", searchId: false, searchTitle: false, searchContent: true,
      caseSensitive: false, wholeWord: false,
    });

    expect(idMatches.memos.map((memo) => memo.id)).toEqual([byId.id]);
    expect(titleMatches.memos.map((memo) => memo.id)).toEqual([byTitle.id]);
    expect(contentMatches.memos.map((memo) => memo.id)).toEqual([byContent.id]);
    expect(excludedTitleMatches.memos).toEqual([]);
  });

  test("searches local memo tags when the tag field is selected", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-tag-search");
    await seedNotebook(scope, "nb-inbox");
    const byTag = await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "Unrelated", contentMarkdown: "Other", tags: ["Project Alpha"],
    });
    await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "Project Alpha", contentMarkdown: "Other",
    });

    const result = await listLocalMemos(scope, {
      q: "alpha", searchId: false, searchTitle: false, searchContent: false, searchTags: true,
    });

    expect(result.memos.map((memo) => memo.id)).toEqual([byTag.id]);
  });

  test("does not match a phrase across separate tags", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-tag-boundary");
    await seedNotebook(scope, "nb-inbox");
    await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "Unrelated", contentMarkdown: "Other", tags: ["alpha", "beta"],
    });

    const result = await listLocalMemos(scope, {
      q: "alpha beta", searchId: false, searchTitle: false, searchContent: false, searchTags: true,
    });

    expect(result.memos).toEqual([]);
  });

  test("defaults to title and content when match options omit field flags", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const byTitle = await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "Needle in title", contentMarkdown: "Other",
    });
    const byContent = await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "Other title", contentMarkdown: "Needle in body",
    });

    const result = await listLocalMemos(scope, { q: "Needle", caseSensitive: true });

    expect(result.memos.map((memo) => memo.id).sort()).toEqual([byContent.id, byTitle.id].sort());
  });

  test("treats a partial field mask as explicit and does not search omitted fields", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const byTitle = await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "title-token", contentMarkdown: "Other",
    });
    await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "Other", contentMarkdown: "content-token",
    });

    const titleMatches = await listLocalMemos(scope, { q: "title-token", searchTitle: true });
    const omittedContentMatches = await listLocalMemos(scope, { q: "content-token", searchTitle: true });

    expect(titleMatches.memos.map((memo) => memo.id)).toEqual([byTitle.id]);
    expect(omittedContentMatches.memos).toEqual([]);
  });

  test("finds later whole-word phrases after an earlier overlapping boundary miss", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const memo = await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: "xa a a", contentMarkdown: "Other",
    });

    const result = await listLocalMemos(scope, {
      q: "a a", searchTitle: true, wholeWord: true,
    });

    expect(result.memos.map((item) => item.id)).toEqual([memo.id]);
  });

  test("keeps long repeated whole-word searches bounded", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const memo = await createLocalMemo(scope, {
      notebookId: "nb-inbox", title: `${"a".repeat(6000)}!`, contentMarkdown: "Other",
    });

    const startedAt = performance.now();
    const result = await listLocalMemos(scope, {
      q: "a", searchTitle: true, wholeWord: true,
    });
    const elapsedMs = performance.now() - startedAt;

    expect(result.memos).toEqual([]);
    expect(elapsedMs).toBeLessThan(1500);
  });

  test("clamps local memo list page limits to the remote range", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-page-limits");
    await seedNotebook(scope, "inbox");
    const template = await createLocalMemo(scope, { notebookId: "inbox" });
    await localDb.memos.delete([scope, template.id]);
    await localDb.memos.bulkPut(Array.from({ length: 201 }, (_, index) => ({
      ...template,
      scope,
      id: `page-${String(index).padStart(3, "0")}`,
      title: `Page ${index}`,
    })));

    const zero = await listLocalMemos(scope, { limit: 0 });
    const negative = await listLocalMemos(scope, { limit: -10 });
    const oversized = await listLocalMemos(scope, { limit: 500 });
    const defaultLimit = await listLocalMemos(scope, {});

    expect(zero.memos).toHaveLength(1);
    expect(zero.nextCursor).toBe("1");
    expect(negative.memos).toHaveLength(1);
    expect(oversized.memos).toHaveLength(200);
    expect(oversized.nextCursor).toBe("200");
    expect(defaultLimit.memos).toHaveLength(100);
  });

  test("applies Unicode-safe case and whole-word rules to local memo search", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const exactCase = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Needle", contentMarkdown: "Other" });
    await createLocalMemo(scope, { notebookId: "nb-inbox", title: "needle", contentMarkdown: "Other" });
    await createLocalMemo(scope, { notebookId: "nb-inbox", title: "concatenate", contentMarkdown: "Other" });
    const wholeWord = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "CAT!", contentMarkdown: "Other" });
    await createLocalMemo(scope, { notebookId: "nb-inbox", title: "我的笔记本", contentMarkdown: "Other" });
    const accentUpper = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Éclair", contentMarkdown: "Other" });
    const accentLower = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "éclair", contentMarkdown: "Other" });
    const accentInside = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "caté", contentMarkdown: "Other" });
    const sharpS = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "ẞeta", contentMarkdown: "Other" });
    const finalSigma = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "ςigma", contentMarkdown: "Other" });
    const kelvin = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Kelvin", contentMarkdown: "Other" });
    await createLocalMemo(scope, { notebookId: "nb-inbox", title: "cafe\u0301", contentMarkdown: "Other" });
    const hyphenated = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "foo-bar", contentMarkdown: "Other" });
    const spaced = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "foo bar", contentMarkdown: "Other" });
    await createLocalMemo(scope, { notebookId: "nb-inbox", title: "foo𐐀", contentMarkdown: "Other" });
    const temporaryId = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Other", contentMarkdown: "Other" });
    await localDb.memos.delete([scope, temporaryId.id]);
    await putLocalMemo(scope, { ...temporaryId, id: "memo-123" });

    const caseSensitiveMatches = await listLocalMemos(scope, {
      q: "Needle", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: true, wholeWord: false,
    });
    const wholeWordMatches = await listLocalMemos(scope, {
      q: "cat", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: true,
    });
    const cjkWholeWordMatches = await listLocalMemos(scope, {
      q: "笔记", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: true,
    });
    const accentMatches = await listLocalMemos(scope, {
      q: "é", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: false,
    });
    const sharpSMatches = await listLocalMemos(scope, {
      q: "ß", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: false,
    });
    const sigmaMatches = await listLocalMemos(scope, {
      q: "Σ", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: false,
    });
    const kelvinMatches = await listLocalMemos(scope, {
      q: "k", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: false,
    });
    const accentedWordMatches = await listLocalMemos(scope, {
      q: "cat", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: true, wholeWord: true,
    });
    const combiningMarkMatches = await listLocalMemos(scope, {
      q: "cafe", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: true,
    });
    const punctuationMatches = await listLocalMemos(scope, {
      q: "foo-bar", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: true,
    });
    const supplementaryMatches = await listLocalMemos(scope, {
      q: "foo", searchId: false, searchTitle: true, searchContent: false,
      caseSensitive: false, wholeWord: true,
    });
    const partialIdMatches = await listLocalMemos(scope, {
      q: "memo", searchId: true, searchTitle: false, searchContent: false,
      caseSensitive: false, wholeWord: true,
    });

    expect(caseSensitiveMatches.memos.map((memo) => memo.id)).toEqual([exactCase.id]);
    expect(wholeWordMatches.memos.map((memo) => memo.id)).toEqual([wholeWord.id]);
    expect(cjkWholeWordMatches.memos).toEqual([]);
    expect(accentMatches.memos.map((memo) => memo.id).sort()).toEqual([
      accentLower.id, accentUpper.id, accentInside.id,
    ].sort());
    expect(sharpSMatches.memos.map((memo) => memo.id)).toContain(sharpS.id);
    expect(sigmaMatches.memos.map((memo) => memo.id)).toContain(finalSigma.id);
    expect(kelvinMatches.memos.map((memo) => memo.id)).toContain(kelvin.id);
    expect(accentedWordMatches.memos).toEqual([]);
    expect(combiningMarkMatches.memos).toEqual([]);
    expect(punctuationMatches.memos.map((memo) => memo.id)).toEqual([hyphenated.id]);
    expect(supplementaryMatches.memos.map((memo) => memo.id).sort()).toEqual([hyphenated.id, spaced.id].sort());
    expect(partialIdMatches.memos.map((memo) => memo.id)).toEqual(["memo-123"]);
  });

  test("filters memos for direct notebook vs sub-notebook hierarchy", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await Promise.all([
      seedNotebook(scope, "nb-parent"),
      seedNotebook(scope, "nb-child"),
    ]);
    await localDb.notebooks.update([scope, "nb-child"], { parentId: "nb-parent" });

    const parentMemo = await createLocalMemo(scope, { notebookId: "nb-parent", title: "Parent Note" });
    const childMemo = await createLocalMemo(scope, { notebookId: "nb-child", title: "Child Note" });

    // Direct only: pass notebookId without notebookIds
    const directResult = await listLocalMemos(scope, { notebookId: "nb-parent" });
    expect(directResult.totalCount).toBe(1);
    expect(directResult.memos.map((m) => m.id)).toEqual([parentMemo.id]);

    // Include sub-notebooks: pass notebookIds containing [parent, child]
    const allDescendantsResult = await listLocalMemos(scope, {
      notebookId: "nb-parent",
      notebookIds: ["nb-parent", "nb-child"],
    });
    const implicitDescendantsResult = await listLocalMemos(scope, {
      notebookId: "nb-parent",
      includeDescendants: true,
    });
    expect(allDescendantsResult.totalCount).toBe(2);
    expect(allDescendantsResult.memos.map((m) => m.id).sort()).toEqual([parentMemo.id, childMemo.id].sort());
    expect(implicitDescendantsResult.totalCount).toBe(2);
    expect(implicitDescendantsResult.memos.map((m) => m.id).sort()).toEqual([parentMemo.id, childMemo.id].sort());
  });

  test("filters local memos by an exact tag across notebooks", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await Promise.all([seedNotebook(scope, "nb-a"), seedNotebook(scope, "nb-b")]);
    const expected = await createLocalMemo(scope, { notebookId: "nb-a", tags: ["Demo"] });
    await createLocalMemo(scope, { notebookId: "nb-b", tags: ["demo-extra"] });
    await createLocalMemo(scope, { notebookId: "nb-b", title: "Demo without tag" });

    const result = await listLocalMemos(scope, { tag: "demo" });

    expect(result.totalCount).toBe(1);
    expect(result.memos.map((memo) => memo.id)).toEqual([expected.id]);
  });

  test("filters local memos by status before counting and paging", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await seedNotebook(scope, "nb-inbox");
    const statuses = ["in_progress", "completed", "completed", "cancelled", null];
    const created = await Promise.all(statuses.map((status, index) => createLocalMemo(scope, {
      notebookId: "nb-inbox",
      title: `Status ${index}`,
    })));
    for (let index = 0; index < created.length - 1; index += 1) {
      await putLocalMemo(scope, { ...created[index], status: statuses[index] });
    }
    const { status: _status, ...legacyNoStatus } = created[created.length - 1];
    await localDb.memos.put({ ...legacyNoStatus, scope });

    const completed = await listLocalMemos(scope, { filter: "completed", limit: 1 });
    expect(completed.totalCount).toBe(2);
    expect(completed.memos).toHaveLength(1);
    expect(completed.nextCursor).toBe("1");
    expect((await listLocalMemos(scope, { filter: "in_progress" })).memos.map((memo) => memo.id)).toEqual([created[0].id]);
    expect((await listLocalMemos(scope, { filter: "cancelled" })).memos.map((memo) => memo.id)).toEqual([created[3].id]);
    expect((await listLocalMemos(scope, { filter: "no-status" })).memos.map((memo) => memo.id)).toEqual([created[4].id]);
  });

  test("updates local content and preserves the memo identity", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox" });
    const updated = await putLocalMemoUpdate(scope, memo, {
      title: "Updated locally",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Changed" }] }] },
      tags: ["updated"],
    });

    expect(updated.id).toBe(memo.id);
    expect((await getLocalMemo(scope, memo.id))?.title).toBe("Updated locally");
    expect((await getLocalMemo(scope, memo.id))?.tags).toEqual(["updated"]);
    expect((await getLocalMemo(scope, memo.id))?.contentMarkdown).toContain("Changed");
  });

  test("caches a memo the standalone editor saved over the pre-edit mirror row", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Before editing" });
    const saved = {
      ...memo,
      title: "Saved from the phone",
      contentMarkdown: "Saved from the phone",
      revision: memo.revision + 1,
      updatedAt: "2026-01-02T00:00:00.000Z",
    };

    expect(await cacheSavedLocalMemo(scope, saved)).toBe(true);
    expect((await getLocalMemo(scope, memo.id))?.title).toBe("Saved from the phone");
    expect((await getLocalMemo(scope, memo.id))?.revision).toBe(1);
  });

  test("does not regress a newer saved row to an older server snapshot", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Before editing" });
    const saved = { ...memo, title: "Saved on the phone", revision: 4, updatedAt: "2026-01-02T00:00:00.000Z" };
    expect(await cacheSavedLocalMemo(scope, saved)).toBe(true);

    // A detail response that was already in flight can be older than the save.
    expect(await cacheSavedLocalMemo(scope, { ...memo, title: "Stale server", revision: 3 })).toBe(false);
    expect((await getLocalMemo(scope, memo.id))?.title).toBe("Saved on the phone");
    expect((await getLocalMemo(scope, memo.id))?.revision).toBe(4);
  });

  test("does not overwrite a mirror row with a newer queued local update", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "nb-inbox", title: "Queued locally" });
    await localDb.syncQueue.put({
      id: `memo.update:${memo.id}`,
      kind: "memo.update",
      scope,
      memoId: memo.id,
      status: "pending",
      payload: { memoId: memo.id, title: "Queued locally", contentMarkdown: "Queued locally", tags: [] },
      attemptCount: 0,
      lastError: null,
      nextAttemptAt: null,
      claimId: null,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    expect(await cacheSavedLocalMemo(scope, { ...memo, title: "Server snapshot", revision: 2 })).toBe(false);
    expect((await getLocalMemo(scope, memo.id))?.title).toBe("Queued locally");
  });

  test("caches templates inside the same local data scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalTemplate(scope, {
      id: "template-1",
      name: "Daily note",
      description: null,
      title: "Daily",
      contentJson: { type: "doc", content: [] },
      contentMarkdown: "# Daily",
      tags: ["journal"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect((await listLocalTemplates(scope)).templates[0]?.id).toBe("template-1");
  });

  test("derives tags from the local memo mirror", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await createLocalMemo(scope, { notebookId: "nb-inbox", tags: ["offline", "offline"] });
    expect((await listLocalTags(scope)).tags).toEqual([{ name: "offline", memoCount: 1, updatedAt: expect.any(String) }]);
  });

  test("applies batch mutations to the local mirror immediately", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const first = await createLocalMemo(scope, { notebookId: "inbox", tags: ["old"] });
    const second = await createLocalMemo(scope, { notebookId: "inbox" });
    expect(await applyLocalTagRename(scope, "old", "new")).toBe(1);
    expect(await applyLocalMemoMove(scope, [first.id, second.id], "archive")).toBe(2);
    expect(await applyLocalMemoPin(scope, [first.id], true)).toBe(1);
    expect((await getLocalMemo(scope, first.id))?.tags).toEqual(["new"]);
    expect((await getLocalMemo(scope, first.id))?.notebookId).toBe("archive");
    expect((await getLocalMemo(scope, first.id))?.isPinned).toBe(true);
  });

  test("applies a memo theme to the local mirror immediately", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    const themed = await applyLocalMemoTheme(scope, memo.id, "letter");
    expect(themed?.theme).toBe("letter");
    expect((await getLocalMemo(scope, memo.id))?.theme).toBe("letter");
    expect((await applyLocalMemoTheme(scope, memo.id, null))?.theme).toBeNull();
  });

  test("deletes and empties trash locally without waiting for the API", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const activeMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "Keep me" });
    const trashedMemo = await createLocalMemo(scope, { notebookId: "inbox", title: "Delete me" });
    expect(await applyLocalMemoDeleteBatch(scope, [trashedMemo.id])).toBe(1);
    expect((await getLocalMemo(scope, trashedMemo.id))?.isDeleted).toBe(true);
    expect(await applyLocalEmptyTrash(scope)).toBe(1);
    expect(await getLocalMemo(scope, trashedMemo.id)).toBeNull();
    expect(await applyLocalEmptyTrash(scope)).toBe(0);
    expect((await getLocalMemo(scope, activeMemo.id))?.title).toBe("Keep me");
  });

  test("treats empty batch selections as no-ops", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox", title: "Keep me", tags: ["old"] });

    expect(await applyLocalMemoMove(scope, [], "archive")).toBe(0);
    expect(await applyLocalMemoPin(scope, [], true)).toBe(0);
    expect(await applyLocalMemoDeleteBatch(scope, [])).toBe(0);
    expect(await applyLocalMemoDeleteBatch(scope, [], true)).toBe(0);
    expect(await applyLocalTagRename(scope, "missing", "new")).toBe(0);

    expect(await getLocalMemo(scope, memo.id)).toMatchObject({
      notebookId: "inbox",
      isPinned: false,
      isDeleted: false,
      tags: ["old"],
    });
  });

  test("updates and removes notebooks in the local mirror immediately", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalNotebook(scope, {
      id: "notebook-1",
      parentId: null,
      name: "Inbox",
      slug: "inbox",
      icon: null,
      color: null,
      sortOrder: 0,
      memoCount: 0,
      lastMemoUpdatedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect((await updateLocalNotebook(scope, "notebook-1", { name: "Archive" }))?.name).toBe("Archive");
    expect((await getLocalNotebook(scope, "notebook-1"))?.name).toBe("Archive");
    expect(await deleteLocalNotebook(scope, "notebook-1")).toBe(true);
    expect(await getLocalNotebook(scope, "notebook-1")).toBeNull();
  });

  test("merges memos locally and marks source notes as deleted", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const first = await createLocalMemo(scope, { notebookId: "inbox", title: "First", contentMarkdown: "one", tags: ["a"] });
    const second = await createLocalMemo(scope, { notebookId: "inbox", title: "Second", contentMarkdown: "two", tags: ["b"] });
    const merged = await mergeLocalMemos(scope, { memoIds: [first.id, second.id], title: "Merged" });
    expect(merged?.title).toBe("Merged");
    expect(merged?.contentMarkdown).toContain("one");
    expect(merged?.contentMarkdown).toContain("two");
    expect(merged?.contentMarkdown).toContain("edgeever:merge-divider");
    expect(merged?.contentJson?.content?.some((node) => node.type === "edgeeverMergeDivider")).toBe(true);
    expect(merged?.sourceMemoIds).toEqual([first.id, second.id]);
    expect((await getLocalMemo(scope, first.id))?.isDeleted).toBe(true);
    expect((await getLocalMemo(scope, second.id))?.mergedIntoMemoId).toBe(merged?.id);
  });

  test("uses a custom source title when the first merged memo is untitled", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const untitled = await createLocalMemo(scope, { notebookId: "inbox", title: "无标题笔记", contentMarkdown: "one" });
    const titled = await createLocalMemo(scope, { notebookId: "inbox", title: "手动设置的标题", contentMarkdown: "two" });

    const merged = await mergeLocalMemos(scope, { memoIds: [untitled.id, titled.id] });

    expect(merged?.title).toBe("手动设置的标题");
  });

  test("recovers rich content when source Markdown copies are empty", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const first = await createLocalMemo(scope, { notebookId: "inbox", title: "First" });
    const second = await createLocalMemo(scope, { notebookId: "inbox", title: "Second" });
    first.contentJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "第一篇真实正文" }] }] };
    first.contentText = "第一篇真实正文";
    second.contentJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "第二篇真实正文" }] }] };
    second.contentText = "第二篇真实正文";
    await putLocalMemo(scope, first);
    await putLocalMemo(scope, second);

    const merged = await mergeLocalMemos(scope, { memoIds: [first.id, second.id] });

    expect(merged?.contentMarkdown).toContain("第一篇真实正文");
    expect(merged?.contentMarkdown).toContain("第二篇真实正文");
    expect(merged?.contentText).toContain("第一篇真实正文");
    expect((await getLocalMemo(scope, first.id))?.isDeleted).toBe(true);
  });

  test("cancels a merge before deleting sources when cached content is inconsistent", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const unsafe = await createLocalMemo(scope, { notebookId: "inbox", title: "Unsafe" });
    const second = await createLocalMemo(scope, { notebookId: "inbox", title: "Second", contentMarkdown: "正常正文" });
    unsafe.contentText = "缓存声称这里有正文";
    await putLocalMemo(scope, unsafe);

    await expect(mergeLocalMemos(scope, { memoIds: [unsafe.id, second.id] }))
      .rejects.toThrow("Merge was cancelled");
    expect((await getLocalMemo(scope, unsafe.id))?.isDeleted).toBe(false);
    expect((await getLocalMemo(scope, second.id))?.isDeleted).toBe(false);
  });

  test("caches memo revisions by account scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    const memo = await createLocalMemo(scope, { notebookId: "inbox" });
    const revision = {
      id: "revision-local-1",
      memoId: memo.id,
      revision: 1,
      title: "Old title",
      tags: ["old"],
      contentMarkdown: "old body",
      contentText: "old body",
      contentHash: "hash",
      createdBy: "user-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    await putLocalMemoRevisions(scope, memo.id, [revision]);
    expect((await listLocalMemoRevisions(scope, memo.id)).revisions[0]?.id).toBe(revision.id);
    expect((await getLocalMemoRevision(scope, memo.id, revision.id))?.contentMarkdown).toBe("old body");

    const newer = { ...revision, id: "revision-local-2", revision: 2 };
    await putLocalMemoRevisions(scope, memo.id, [newer]);
    expect((await listLocalMemoRevisions(scope, memo.id)).revisions.map((item) => item.id)).toEqual([newer.id]);
    expect(await getLocalMemoRevision(scope, memo.id, revision.id)).toBeNull();
  });

  test("caches resource metadata without storing resource bytes", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalResource(scope, {
      id: "resource-1",
      memoId: "memo-1",
      originalMemoId: null,
      kind: "attachment",
      mimeType: "text/plain",
      filename: "readme.txt",
      byteSize: 12,
      sha256: "hash",
      width: null,
      height: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      url: "/api/v1/resources/resource-1/blob",
      memoTitle: "Memo",
      memoExcerpt: "Excerpt",
      memoDeleted: false,
    });
    const result = await listLocalResources(scope);
    expect(result.resources[0]?.filename).toBe("readme.txt");
    expect(result.summary).toEqual({ totalCount: 1, totalBytes: 12, imageCount: 0, attachmentCount: 1 });
  });

  test("stages resource bytes for offline upload", async () => {
    const previousCaches = globalThis.caches;
    const entries = new Map();
    globalThis.caches = {
      open: async () => ({
        put: async (key, response) => entries.set(key, response),
        match: async (key) => entries.get(key) ?? undefined,
        delete: async (key) => entries.delete(key),
      }),
    };
    try {
      const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
      const resource = await createLocalResource(scope, "memo-1", new File(["offline bytes"], "offline.txt", { type: "text/plain" }));
      const cached = await getCachedLocalResourceBytes(resource.url);
      expect(resource.id).toStartWith("local_resource_");
      expect(await cached?.text()).toBe("offline bytes");
      expect((await listLocalResources(scope)).resources[0]?.url).toBe(resource.url);
      await replaceLocalResources(scope, []);
      expect((await listLocalResources(scope)).resources[0]?.id).toBe(resource.id);
    } finally {
      globalThis.caches = previousCaches;
    }
  });
});

describe("local mirror pull pause", () => {
  test("never contacts the server while pulling is paused", async () => {
    const previousOnline = globalThis.navigator?.onLine;
    if (globalThis.navigator) Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: true });
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-pull-paused");
    const original = { syncBootstrap: api.syncBootstrap, syncChanges: api.syncChanges };
    let calls = 0;
    api.syncBootstrap = async () => { calls += 1; throw new Error("must not pull"); };
    api.syncChanges = async () => { calls += 1; throw new Error("must not pull"); };
    setSyncPause("pull", true, scope);

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: false, changed: 0 });
      expect(calls).toBe(0);
    } finally {
      api.syncBootstrap = original.syncBootstrap;
      api.syncChanges = original.syncChanges;
      setSyncPause("all", false, scope);
      if (globalThis.navigator) Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: previousOnline });
    }
  });

  test("stops between bootstrap pages without committing a partial mirror", async () => {
    const previousOnline = globalThis.navigator?.onLine;
    if (globalThis.navigator) Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: true });
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-pull-paused-pages");
    const original = api.syncBootstrap;
    let calls = 0;
    api.syncBootstrap = async () => {
      calls += 1;
      setSyncPause("pull", true, scope);
      return {
        notebooks: [],
        memos: [],
        snapshotCursor: 1,
        syncIdentity: "paused-workspace",
        totalCount: 0,
        nextAfterId: "page-2",
      };
    };
    setSyncPause("pull", false, scope);

    try {
      expect(await syncLocalMirror(scope)).toEqual({ bootstrapped: false, changed: 0 });
      expect(calls).toBe(1);
      expect((await listLocalMemos(scope, {})).totalCount).toBe(0);
      expect(await localDb.syncMeta.get([scope, "cursor"])).toBeUndefined();
    } finally {
      api.syncBootstrap = original;
      setSyncPause("all", false, scope);
      if (globalThis.navigator) Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: previousOnline });
    }
  });
});
