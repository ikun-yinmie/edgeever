import XCTest
@testable import EdgeEver

final class LocalMirrorTests: XCTestCase {
    func testUpsertListAndSearch() throws {
        let db = try AppDatabase.makeEmpty()
        let mirror = LocalMirrorRepository(dbQueue: db)
        let scope = "https://demo.example|u1"
        let now = EdgeEverDate.nowString()
        let notebook = Notebook(
            id: "nb1",
            parentId: nil,
            name: "Inbox",
            slug: nil,
            icon: nil,
            color: nil,
            sortOrder: 0,
            memoCount: 0,
            lastMemoUpdatedAt: nil,
            createdAt: now,
            updatedAt: now
        )
        try mirror.applyBootstrapBatch(scope: scope, notebooks: [notebook], memos: [
            MemoDetail.localPlaceholder(
                id: "m1",
                notebookId: "nb1",
                title: "Hello",
                contentMarkdown: "world content",
                tags: ["a"],
                createdAt: now
            ),
        ])
        try mirror.setCursor(scope: scope, cursor: 1)
        try mirror.setIdentity(scope: scope, identity: "id1")
        XCTAssertTrue(try mirror.isInitialized(scope: scope))

        let notebooks = try mirror.listNotebooks(scope: scope)
        XCTAssertEqual(notebooks.count, 1)
        XCTAssertEqual(notebooks[0].memoCount, 1)

        let listed = try mirror.listMemos(scope: scope, params: .init(q: "world"))
        XCTAssertEqual(listed.totalCount, 1)
        XCTAssertEqual(listed.memos.first?.title, "Hello")

        let tags = try mirror.listTags(scope: scope)
        XCTAssertEqual(tags, [TagSummary(name: "a", memoCount: 1, updatedAt: now)])
    }

    func testListMemosFiltersOneExactTagCaseInsensitively() throws {
        let db = try AppDatabase.makeEmpty()
        let mirror = LocalMirrorRepository(dbQueue: db)
        let scope = "https://demo.example|tag-filter"
        let now = EdgeEverDate.nowString()
        let memos = [
            MemoDetail.localPlaceholder(
                id: "exact",
                notebookId: "nb1",
                title: "Exact",
                contentMarkdown: "",
                tags: ["Project Alpha", "Work"],
                createdAt: now
            ),
            MemoDetail.localPlaceholder(
                id: "substring",
                notebookId: "nb1",
                title: "Substring",
                contentMarkdown: "",
                tags: ["Project"],
                createdAt: now
            ),
        ]
        try mirror.applyBootstrapBatch(scope: scope, notebooks: [], memos: memos)

        let result = try mirror.listMemos(
            scope: scope,
            params: LocalMemoListParams(tag: "project alpha")
        )

        XCTAssertEqual(result.memos.map(\.id), ["exact"])
    }

    func testListMemosMatchesAllSortDirectionsAndKeepsTrashOrdering() throws {
        let db = try AppDatabase.makeEmpty()
        let mirror = LocalMirrorRepository(dbQueue: db)
        let scope = "ios-sort-parity"
        let timestamp = { (day: Int) in String(format: "2026-01-%02dT00:00:00.000Z", day) }
        let fixtures: [(id: String, title: String?, excerpt: String, isPinned: Bool, created: Int, updated: Int)] = [
            ("memo_p2", "alpha pin", "", true, 1, 3),
            ("memo_p1", "Zulu pin", "", true, 2, 3),
            ("memo_c", nil, "alpha", false, 2, 3),
            ("memo_b", "ALPHA", "", false, 2, 3),
            ("memo_a", " alpha ", "", false, 2, 1),
            ("memo_d", nil, "beta", false, 3, 2),
            ("memo_e", "Beta", "", false, 4, 2),
            ("memo_f", " ", "Fallback", false, 1, 4),
        ]
        let memos = fixtures.map { fixture -> MemoDetail in
            var memo = MemoDetail.localPlaceholder(
                id: fixture.id,
                notebookId: "nb1",
                title: fixture.title ?? "",
                contentMarkdown: fixture.excerpt,
                tags: [],
                createdAt: timestamp(fixture.created)
            )
            memo.title = fixture.title
            memo.excerpt = fixture.excerpt
            memo.isPinned = fixture.isPinned
            memo.createdAt = timestamp(fixture.created)
            memo.updatedAt = timestamp(fixture.updated)
            return memo
        }
        try mirror.applyBootstrapBatch(scope: scope, notebooks: [], memos: memos)

        XCTAssertEqual(MemoSortMode.allCases.map(\.rawValue), [
            "updated-desc", "updated-asc", "created-desc", "created-asc", "title-asc", "title-desc",
        ])
        let expectedOrders: [(String, [String])] = [
            ("updated-desc", ["memo_p2", "memo_p1", "memo_f", "memo_c", "memo_b", "memo_e", "memo_d", "memo_a"]),
            ("updated-asc", ["memo_p2", "memo_p1", "memo_a", "memo_e", "memo_d", "memo_c", "memo_b", "memo_f"]),
            ("created-desc", ["memo_p1", "memo_p2", "memo_e", "memo_d", "memo_c", "memo_b", "memo_a", "memo_f"]),
            ("created-asc", ["memo_p2", "memo_p1", "memo_f", "memo_c", "memo_b", "memo_a", "memo_d", "memo_e"]),
            ("title-asc", ["memo_p2", "memo_p1", "memo_f", "memo_a", "memo_b", "memo_e", "memo_c", "memo_d"]),
            ("title-desc", ["memo_p1", "memo_p2", "memo_c", "memo_d", "memo_e", "memo_b", "memo_a", "memo_f"]),
        ]
        for (rawMode, expectedIds) in expectedOrders {
            guard let mode = MemoSortMode(rawValue: rawMode) else {
                XCTFail("Missing native sort mode: \(rawMode)")
                continue
            }
            let result = try mirror.listMemos(
                scope: scope,
                params: LocalMemoListParams(sort: mode, limit: fixtures.count)
            )
            XCTAssertEqual(result.memos.map(\.id), expectedIds, rawMode)
        }

        let trashMemos = memos.map { memo -> MemoDetail in
            var deleted = memo
            deleted.isDeleted = true
            deleted.deletedAt = timestamp(5)
            return deleted
        }
        try mirror.applyBootstrapBatch(scope: scope, notebooks: [], memos: trashMemos)
        let expectedTrashIds = ["memo_p2", "memo_p1", "memo_f", "memo_e", "memo_d", "memo_c", "memo_b", "memo_a"]
        for mode in MemoSortMode.allCases {
            let result = try mirror.listMemos(
                scope: scope,
                params: LocalMemoListParams(trash: true, sort: mode, limit: fixtures.count)
            )
            XCTAssertEqual(result.memos.map(\.id), expectedTrashIds, "trash ignores \(mode.rawValue) and pins")
        }
    }

    func testTitleSortSkipsCorruptCachedJSONInBothDirections() throws {
        let db = try AppDatabase.makeEmpty()
        let mirror = LocalMirrorRepository(dbQueue: db)
        let scope = "ios-title-sort-corruption"
        let now = "2026-01-01T00:00:00.000Z"
        let memos = [("valid-a", "Alpha"), ("valid-b", "Beta"), ("corrupt", "Between")].map { id, title in
            MemoDetail.localPlaceholder(
                id: id,
                notebookId: "nb1",
                title: title,
                contentMarkdown: "",
                tags: ["Work"],
                createdAt: now
            )
        }
        try mirror.applyBootstrapBatch(scope: scope, notebooks: [], memos: memos)
        try db.write { database in
            try database.execute(
                sql: "UPDATE mobile_memos SET data_json = ? WHERE scope = ? AND id = ?",
                arguments: ["{\"title\":", scope, "corrupt"]
            )
        }

        let cases: [(MemoSortMode, [String])] = [
            (.titleAsc, ["valid-a", "valid-b"]),
            (.titleDesc, ["valid-b", "valid-a"]),
        ]
        for (mode, expectedIds) in cases {
            for tag in [nil, "work"] as [String?] {
                let result = try mirror.listMemos(
                    scope: scope,
                    params: LocalMemoListParams(tag: tag, sort: mode, limit: 10)
                )
                XCTAssertEqual(result.memos.map(\.id), expectedIds, mode.rawValue)
                XCTAssertEqual(result.totalCount, tag == nil ? 3 : 2)
                XCTAssertNil(result.nextOffset)
            }
        }
    }

    func testOutboxCreateAbsorbsUpdate() throws {
        let db = try AppDatabase.makeEmpty()
        let outbox = SyncOutboxRepository(dbQueue: db)
        let scope = "s"
        try outbox.enqueueCreate(
            scope: scope,
            payload: MemoCreatePayload(
                memoId: "local:1",
                title: "A",
                contentMarkdown: "one",
                notebookId: "nb",
                tags: [],
                createdAt: EdgeEverDate.nowString()
            )
        )
        try outbox.enqueueUpdate(
            scope: scope,
            payload: MemoUpdatePayload(
                memoId: "local:1",
                expectedRevision: 0,
                expectedContentHash: "",
                title: "B",
                contentMarkdown: "two",
                notebookId: "nb",
                tags: ["t"]
            )
        )
        let items = try outbox.listItems(scope: scope)
        XCTAssertEqual(items.count, 1)
        XCTAssertEqual(items[0].kind, .memoCreate)
        let payload = try items[0].createPayload()
        XCTAssertEqual(payload.title, "B")
        XCTAssertEqual(payload.contentMarkdown, "two")
        XCTAssertEqual(payload.tags, ["t"])
    }
}
