import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { registerTagRoutes } from "./tag-routes.ts";

const auth = {
  kind: "agent",
  actorType: "agent",
  actorId: "tag-agent",
  username: "tag-agent",
  displayName: null,
  scopes: ["read:tags", "write:tags"],
  workspaceId: "ws_1",
  role: "member",
};

const createDatabase = () => {
  const calls = [];
  return {
    calls,
    prepare: (sql) => {
      const statement = {
        sql,
        bindings: [],
        bind(...bindings) {
          statement.bindings = bindings;
          calls.push({ sql, bindings });
          return statement;
        },
        async all() {
          return { results: [{ name: "alpha", memo_count: 2, updated_at: "2026-01-01T00:00:00.000Z" }] };
        },
        async first() {
          return { count: 1 };
        },
      };
      return statement;
    },
  };
};

const createApp = (database) => {
  const app = new Hono();
  app.use("/api/v1/*", async (context, next) => {
    context.set("auth", auth);
    await next();
  });
  registerTagRoutes(app);
  return app;
};

describe("tag list route", () => {
  test("passes search and pagination to tag summaries and returns page metadata", async () => {
    const database = createDatabase();
    const response = await createApp(database).request(
      "/api/v1/tags?q=alp&limit=20&offset=40",
      {},
      { storage: { db: database } },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tags: [{ name: "alpha", memoCount: 2, updatedAt: "2026-01-01T00:00:00.000Z" }],
      totalCount: 1,
      nextOffset: null,
    });
    expect(database.calls.some(({ sql, bindings }) => sql.includes("LIKE") && bindings.includes("%alp%"))).toBe(true);
    expect(database.calls.some(({ sql }) => sql.includes("LIMIT ?") && sql.includes("OFFSET ?"))).toBe(true);
  });
});
