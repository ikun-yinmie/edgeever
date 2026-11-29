import {
  GroupAccountCreateSchema,
  GroupAccountUpdateSchema,
  UserBulkUpdateSchema,
  UserCreateSchema,
  UserUpdateSchema,
  type GroupAccount,
  type InstanceUser,
} from "@edgeever/shared";
import { zValidator } from "@hono/zod-validator";
import type { Hono } from "hono";
import { auditStatement } from "./audit";
import type { AppContext, AppEnv, AuthContext } from "./api-context";
import { hashPassword } from "./auth-crypto";
import { isProtectedDemoAccount } from "./demo-mode";
import {
  addGroupAccountToGroups,
  createGroupAccount,
  listGroupAccountGroups,
  listGroupAccounts,
} from "./group-account-service";
import { createId, isoNow } from "./entity-utils";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "./http-errors";
import { deleteStoredObjects } from "./object-storage";
import { requireInstanceAdmin } from "./request-auth";
import type { DatabaseAdapter, PreparedStatementAdapter } from "./storage-contract";
import {
  createDefaultNotebookRows,
  createWorkspaceDefaultSeedStatements,
} from "./workspace-provisioning";

export type InstanceUserRow = {
  id: string;
  username: string;
  password_hash: string;
  display_name: string | null;
  email: string | null;
  is_disabled: number;
  is_deleted: number;
  last_login_at: string | null;
  created_at: string;
  role: "owner" | "admin" | "member";
  account_type: "user" | "group" | null;
};

type UserRouteDependencies = {
  authenticateRequest: (context: AppContext, touch: boolean) => Promise<AuthContext | null>;
  getInstanceUser: (database: DatabaseAdapter, userId: string) => Promise<InstanceUserRow | null>;
};

export const mapInstanceUser = (row: InstanceUserRow): InstanceUser => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  email: row.email,
  role: row.role,
  isDisabled: Boolean(row.is_disabled),
  isDeleted: Boolean(row.is_deleted),
  lastLoginAt: row.last_login_at,
  createdAt: row.created_at,
  accountType: row.account_type === "group" ? "group" : "user",
});

/**
 * Statements that permanently remove a member: their personal workspace with
 * everything inside it, then the account itself. Workspace-scoped tables that
 * carry no cascade from `workspaces` are listed explicitly, memo rows go first
 * because `resources` and `notebooks` both RESTRICT, and sync rows are cleared
 * last because the notebook/memo delete triggers queue them again.
 */
export const permanentUserDeletionStatements = (
  database: DatabaseAdapter,
  input: { userId: string; workspaceIds: string[]; auditActorId: string | null; metadata?: unknown },
): PreparedStatementAdapter[] => {
  const statements: PreparedStatementAdapter[] = [];
  const { workspaceIds } = input;
  if (workspaceIds.length > 0) {
    const placeholders = workspaceIds.map(() => "?").join(", ");
    statements.push(
      database
        .prepare(`DELETE FROM resources WHERE memo_id IN (SELECT id FROM memos WHERE workspace_id IN (${placeholders}))`)
        .bind(...workspaceIds),
      database.prepare(`DELETE FROM memos WHERE workspace_id IN (${placeholders})`).bind(...workspaceIds),
      database.prepare(`UPDATE notebooks SET parent_id = NULL WHERE workspace_id IN (${placeholders})`).bind(...workspaceIds),
      database.prepare(`DELETE FROM notebooks WHERE workspace_id IN (${placeholders})`).bind(...workspaceIds),
      database.prepare(`DELETE FROM api_tokens WHERE workspace_id IN (${placeholders})`).bind(...workspaceIds),
      database.prepare(`DELETE FROM group_shares WHERE source_workspace_id IN (${placeholders})`).bind(...workspaceIds),
      database.prepare(`DELETE FROM workspaces WHERE id IN (${placeholders})`).bind(...workspaceIds),
      database.prepare(`DELETE FROM mobile_sync_changes WHERE workspace_id IN (${placeholders})`).bind(...workspaceIds),
    );
  }
  statements.push(
    // Sessions, workspace membership and group membership cascade from users,
    // but revoking sessions first keeps any in-flight request failing closed.
    database.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(input.userId),
    database.prepare(`DELETE FROM users WHERE id = ?`).bind(input.userId),
    auditStatement(database, "user", input.auditActorId, "user.delete", "user", input.userId, {
      workspaces: workspaceIds.length,
      ...(input.metadata && typeof input.metadata === "object" ? input.metadata : {}),
    }),
  );
  return statements;
};

const requireAdminRequest = async (
  context: AppContext,
  authenticateRequest: UserRouteDependencies["authenticateRequest"],
) => {
  const auth = await authenticateRequest(context, true);
  if (!auth) return unauthorized(context, "Authentication required.");
  context.set("auth", auth);
  return requireInstanceAdmin(context);
};

export const registerUserRoutes = (
  app: Hono<AppEnv>,
  dependencies: UserRouteDependencies,
) => {
  app.get("/api/v1/users", async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;

    // Archived members stay out of the way unless the console asks for them.
    const includeDeleted = context.req.query("includeDeleted") === "1";
    const rows = await context.env.storage.db.prepare(
      `SELECT u.id, u.username, u.password_hash, u.display_name, u.email, u.is_disabled,
              u.is_deleted, u.last_login_at, u.created_at, u.account_type, wm.role
       FROM users u
       INNER JOIN workspace_members wm ON wm.user_id = u.id
       WHERE (? = 1 OR u.is_deleted = 0)
       ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.created_at ASC`,
    ).bind(includeDeleted ? 1 : 0).all<InstanceUserRow>();

    return context.json({ users: rows.results.map(mapInstanceUser) });
  });

  app.post("/api/v1/users", zValidator("json", UserCreateSchema), async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;

    const input = context.req.valid("json");
    if (input.accountType === "group") {
      // Keep the legacy shared-account creation path and its username policy.
      const created = await createGroupAccount(context.env.storage.db, {
        name: input.username,
        displayName: input.displayName ?? null,
        password: input.password,
        createdBy: context.get("auth").actorId,
      });
      if (!created.ok) return conflict(context, "username_exists", "Username already exists.");
      const user = await dependencies.getInstanceUser(context.env.storage.db, created.userId);
      return context.json({ user: user ? mapInstanceUser(user) : null }, 201);
    }
    const existing = await context.env.storage.db.prepare(`SELECT id FROM users WHERE username = ?`)
      .bind(input.username)
      .first();
    if (existing) return conflict(context, "username_exists", "Username already exists.");

    const userId = createId("usr");
    const workspaceId = createId("ws");
    const now = isoNow();
    const passwordHash = await hashPassword(input.password);
    const notebooks = createDefaultNotebookRows(workspaceId);
    const statements = [
      context.env.storage.db.prepare(
        `INSERT INTO users (id, username, password_hash, display_name, account_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(userId, input.username, passwordHash, input.displayName ?? input.username, input.accountType ?? "user", now, now),
      context.env.storage.db.prepare(
        `INSERT INTO workspaces (id, name, is_personal, created_at, updated_at) VALUES (?, ?, 1, ?, ?)`,
      ).bind(workspaceId, `${input.displayName ?? input.username}'s workspace`, now, now),
      context.env.storage.db.prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)`,
      ).bind(workspaceId, userId, now),
      ...notebooks.map((notebook) => context.env.storage.db.prepare(
        `INSERT INTO notebooks (id, workspace_id, parent_id, name, slug, icon, color, sort_order, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, 'notebook', ?, ?, ?, ?)`,
      ).bind(notebook.id, workspaceId, notebook.name, notebook.slug, notebook.color, notebook.sortOrder, now, now)),
      ...createWorkspaceDefaultSeedStatements(
        context.env.storage.db,
        workspaceId,
        now,
        context.req.header("accept-language"),
      ),
      auditStatement(context.env.storage.db, "user", context.get("auth").actorId, "user.create", "user", userId, {
        username: input.username,
      }),
    ];
    await context.env.storage.db.batch(statements);

    const user = await dependencies.getInstanceUser(context.env.storage.db, userId);
    return context.json({ user: user ? mapInstanceUser(user) : null }, 201);
  });

  app.patch("/api/v1/users/:id", zValidator("json", UserUpdateSchema), async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;

    const userId = context.req.param("id");
    const input = context.req.valid("json");
    const current = await dependencies.getInstanceUser(context.env.storage.db, userId);
    if (!current) return notFound(context, "User not found");
    if (
      isProtectedDemoAccount(
        context.env.EDGE_EVER_DEMO_MODE,
        context.env.EDGE_EVER_AUTH_USERNAME,
        current.username,
      ) && (
        input.username !== undefined
        || input.password !== undefined
        || input.isDisabled !== undefined
      )
    ) {
      return forbidden(context, "The demo owner account uses fixed credentials and cannot be modified.");
    }
    const actor = context.get("auth")!;
    const actorId = actor.actorId;
    const actorRole = actor.role;
    // Administrators manage regular members only: the site owner and fellow
    // administrators are off-limits in every field, including role changes.
    if (actorRole !== "owner" && (current.role === "owner" || current.role === "admin")) {
      return forbidden(context, "Administrators cannot modify the site owner or other administrators.");
    }
    // Only the site owner appoints or removes administrators.
    if (input.role !== undefined && actorRole !== "owner") {
      return forbidden(context, "Only the site owner can change member roles.");
    }
    if (input.accountType !== undefined && current.role !== "member") {
      return badRequest(context, "Only regular member accounts can change account identity.");
    }
    const nextAccountType = input.accountType ?? current.account_type ?? "user";
    const nextRole = input.role ?? current.role;
    if (nextRole !== "member" && nextAccountType === "group") {
      return badRequest(context, "Shared accounts must remain regular members.");
    }
    if (current.role === "owner" && (input.isDisabled === true || input.isDeleted === true)) {
      return badRequest(context, "The instance owner cannot be disabled.");
    }
    // The single site owner role is fixed when the instance is bootstrapped.
    if (current.role === "owner" && input.role !== undefined) {
      return badRequest(context, "The site owner role cannot be changed.");
    }
    if (actorId === userId && (input.isDisabled === true || input.isDeleted === true)) {
      return badRequest(context, "You cannot disable or archive your own account.");
    }
    if (input.username !== undefined && input.username !== current.username) {
      const takenUsername = await context.env.storage.db
        .prepare(`SELECT id FROM users WHERE username = ? AND id <> ?`)
        .bind(input.username, userId)
        .first<{ id: string }>();
      if (takenUsername) return conflict(context, "username_exists", "Username already exists.");
    }
    if (input.email !== undefined && input.email !== null) {
      const takenEmail = await context.env.storage.db
        .prepare(`SELECT id FROM users WHERE email = ? AND id <> ?`)
        .bind(input.email, userId)
        .first<{ id: string }>();
      if (takenEmail) return conflict(context, "email_exists", "Email already exists.");
    }

    const updates: string[] = [];
    const binds: unknown[] = [];
    if (input.username !== undefined) {
      updates.push("username = ?");
      binds.push(input.username);
    }
    if (input.displayName !== undefined) {
      updates.push("display_name = ?");
      binds.push(input.displayName);
    }
    if (input.email !== undefined) {
      // Compare against the row at write time, not the earlier admin read: a
      // concurrent verification must not leave a replacement address verified.
      updates.push("email_verified_at = CASE WHEN email IS NOT ? THEN NULL ELSE email_verified_at END", "email = ?");
      binds.push(input.email, input.email);
    }
    if (input.password !== undefined) {
      updates.push("password_hash = ?");
      binds.push(await hashPassword(input.password));
    }
    if (input.isDisabled !== undefined) {
      updates.push("is_disabled = ?");
      binds.push(input.isDisabled ? 1 : 0);
    }
    if (input.isDeleted !== undefined) {
      updates.push("is_deleted = ?");
      binds.push(input.isDeleted ? 1 : 0);
    }
    if (input.accountType !== undefined) {
      updates.push("account_type = ?");
      binds.push(input.accountType);
    }
    updates.push("updated_at = ?");
    binds.push(isoNow(), userId);

    // Recheck the role at write time: a simultaneous promotion must not turn
    // an administrator into a shared account after the earlier read.
    const identityGuard = input.accountType !== undefined
      ? " AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE user_id = users.id AND role IN ('owner', 'admin'))"
      : "";
    const statements = [
      context.env.storage.db.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?${identityGuard}`).bind(...binds),
      auditStatement(context.env.storage.db, "user", context.get("auth").actorId, "user.update", "user", userId, {
        username: input.username,
        displayName: input.displayName,
        email: input.email,
        passwordReset: input.password !== undefined,
        isDisabled: input.isDisabled,
        isDeleted: input.isDeleted,
        role: input.role,
        accountType: input.accountType,
      }),
    ];
    if (input.role !== undefined) {
      statements.push(
        context.env.storage.db
          .prepare(`UPDATE workspace_members SET role = ? WHERE user_id = ?${input.role === "admin"
            ? " AND EXISTS (SELECT 1 FROM users WHERE id = workspace_members.user_id AND COALESCE(account_type, 'user') = 'user')"
            : ""}`)
          .bind(input.role, userId),
      );
    }
    if (input.password !== undefined || input.isDisabled === true || input.isDeleted === true) {
      statements.push(
        context.env.storage.db.prepare(
          `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
        ).bind(isoNow(), userId),
      );
    }
    if (current.account_type === "group" && (input.password !== undefined || input.isDisabled === true || input.isDeleted === true)) {
      // The member console must keep the same credential-rotation guarantees
      // as the dedicated legacy shared-account endpoint.
      statements.push(context.env.storage.db.prepare(
        `UPDATE api_tokens SET is_revoked = 1
         WHERE is_revoked = 0 AND workspace_id IN (
           SELECT workspace_id FROM workspace_members WHERE user_id = ?
         )`,
      ).bind(userId));
    }
    const results = await context.env.storage.db.batch(statements);
    if (
      (input.accountType !== undefined && results[0]?.meta?.changes === 0)
      || (input.role === "admin" && results[2]?.meta?.changes === 0)
    ) {
      return conflict(context, "user_changed", "Account identity or role changed. Refresh the member list and retry.");
    }

    const user = await dependencies.getInstanceUser(context.env.storage.db, userId);
    return context.json({ user: user ? mapInstanceUser(user) : null });
  });

  // Bulk actions for the member list. The site owner and administrators are
  // never touched in bulk, and the acting administrator is always excluded,
  // so a single mis-click cannot lock the instance out.
  app.post("/api/v1/users/bulk", zValidator("json", UserBulkUpdateSchema), async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;

    const input = context.req.valid("json");
    const actorId = context.get("auth")!.actorId;
    const database = context.env.storage.db;
    const targetIds = input.ids.filter((id) => id !== actorId);
    if (targetIds.length === 0) {
      return badRequest(context, "Select at least one member other than yourself.");
    }

    const placeholders = targetIds.map(() => "?").join(", ");
    const protectedRows = await database
      .prepare(
        `SELECT u.id FROM users u
         INNER JOIN workspace_members wm ON wm.user_id = u.id
         WHERE u.id IN (${placeholders}) AND wm.role IN ('owner', 'admin')`,
      )
      .bind(...targetIds)
      .all<{ id: string }>();
    const skipped = (protectedRows.results ?? []).map((row) => row.id);
    const skippedSet = new Set(skipped);
    const affected = targetIds.filter((id) => !skippedSet.has(id));
    if (affected.length === 0) {
      return badRequest(context, "Site owner and administrator accounts cannot be changed in bulk.");
    }

    const affectedPlaceholders = affected.map(() => "?").join(", ");
    const updates: string[] = [];
    const binds: unknown[] = [];
    if (input.isDisabled !== undefined) {
      updates.push("is_disabled = ?");
      binds.push(input.isDisabled ? 1 : 0);
    }
    if (input.isDeleted !== undefined) {
      updates.push("is_deleted = ?");
      binds.push(input.isDeleted ? 1 : 0);
    }
    updates.push("updated_at = ?");
    binds.push(isoNow());

    const statements = [
      database.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id IN (${affectedPlaceholders})`).bind(...binds, ...affected),
      auditStatement(database, "user", actorId, "user.bulk_update", "user", affected.join(","), {
        count: affected.length,
        isDisabled: input.isDisabled ?? null,
        isDeleted: input.isDeleted ?? null,
      }),
    ];
    if (input.isDisabled === true || input.isDeleted === true) {
      statements.push(
        database
          .prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id IN (${affectedPlaceholders}) AND revoked_at IS NULL`)
          .bind(isoNow(), ...affected),
      );
    }
    await database.batch(statements);

    return context.json({ ok: true, updated: affected.length, skipped });
  });

  // Permanent removal of a single member: the account, its personal workspace
  // and everything inside it. The site owner is never deleted, administrators
  // cannot delete other administrators, and the acting account is always
  // refused so the console can never delete the last way back in.
  app.delete("/api/v1/users/:id", async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;

    const userId = context.req.param("id");
    const actorId = context.get("auth")!.actorId;
    const actorRole = context.get("auth")!.role;
    if (userId === actorId) return badRequest(context, "You cannot delete your own account.");

    const current = await dependencies.getInstanceUser(context.env.storage.db, userId);
    if (!current) return notFound(context, "User not found");
    if (current.role === "owner") {
      return badRequest(context, "The site owner account cannot be deleted.");
    }
    if (current.role === "admin" && actorRole !== "owner") {
      return forbidden(context, "Administrators cannot delete other administrators.");
    }
    if (
      isProtectedDemoAccount(
        context.env.EDGE_EVER_DEMO_MODE,
        context.env.EDGE_EVER_AUTH_USERNAME,
        current.username,
      )
    ) {
      return forbidden(context, "The demo owner account uses fixed credentials and cannot be deleted.");
    }

    const database = context.env.storage.db;
    const workspaceRows = await database
      .prepare(
        `SELECT w.id AS workspace_id
         FROM workspaces w
         INNER JOIN workspace_members wm ON wm.workspace_id = w.id
         WHERE wm.user_id = ?`,
      )
      .bind(userId)
      .all<{ workspace_id: string }>();
    const workspaceIds = (workspaceRows.results ?? []).map((row) => row.workspace_id);

    // Attachments live outside the database, so collect their object keys before
    // the owning rows disappear.
    if (workspaceIds.length > 0) {
      const resourcePlaceholders = workspaceIds.map(() => "?").join(", ");
      const resourceRows = await database
        .prepare(
          `SELECT r.object_key, r.storage_config_id
           FROM resources r
           INNER JOIN memos m ON m.id = r.memo_id
           WHERE m.workspace_id IN (${resourcePlaceholders})`,
        )
        .bind(...workspaceIds)
        .all<{ object_key: string; storage_config_id: string | null }>();
      if ((resourceRows.results ?? []).length > 0) {
        await deleteStoredObjects(context.env, resourceRows.results);
      }
    }

    await database.batch(
      permanentUserDeletionStatements(database, {
        userId,
        workspaceIds,
        auditActorId: actorId,
        metadata: { username: current.username },
      }),
    );

    return context.json({ ok: true });
  });

  // --- Shared (public) group accounts: one credential, many live sessions ---

  app.get("/api/v1/group-accounts", async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;

    const rows = await listGroupAccounts(context.env.storage.db);
    const accounts: GroupAccount[] = rows.map((row) => ({
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      isDisabled: Boolean(row.is_disabled),
      createdAt: row.created_at,
      groupCount: row.group_count,
    }));
    return context.json({ accounts });
  });

  app.post("/api/v1/group-accounts", zValidator("json", GroupAccountCreateSchema), async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;
    const auth = context.get("auth")!;
    const input = context.req.valid("json");

    // Only existing groups can be joined; group ids are validated in one query.
    if (input.groupIds.length > 0) {
      const placeholders = input.groupIds.map(() => "?").join(", ");
      const found = await context.env.storage.db
        .prepare(`SELECT id FROM groups WHERE id IN (${placeholders})`)
        .bind(...input.groupIds)
        .all<{ id: string }>();
      const known = new Set((found.results ?? []).map((row) => row.id));
      const missing = input.groupIds.filter((groupId) => !known.has(groupId));
      if (missing.length > 0) return notFound(context, "Group not found");
    }

    const created = await createGroupAccount(context.env.storage.db, {
      name: input.name,
      displayName: input.displayName ?? null,
      password: input.password,
      createdBy: auth.actorId,
    });
    if (!created.ok) {
      return conflict(context, "username_exists", "Username already exists.");
    }
    await addGroupAccountToGroups(context.env.storage.db, created.userId, input.groupIds);

    return context.json({ username: created.username }, 201);
  });

  app.patch("/api/v1/group-accounts/:id", zValidator("json", GroupAccountUpdateSchema), async (context) => {
    const denied = await requireAdminRequest(context, dependencies.authenticateRequest);
    if (denied) return denied;
    const database = context.env.storage.db;
    const accountId = context.req.param("id");

    const current = await database
      .prepare(`SELECT id, username, account_type FROM users WHERE id = ? AND account_type = 'group' AND is_deleted = 0`)
      .bind(accountId)
      .first<{ id: string; username: string; account_type: "user" | "group" | null }>();
    if (!current) return notFound(context, "Shared account not found");

    const input = context.req.valid("json");
    const updates: string[] = [];
    const binds: unknown[] = [];
    if (input.displayName !== undefined) {
      updates.push("display_name = ?");
      binds.push(input.displayName);
    }
    if (input.password !== undefined) {
      updates.push("password_hash = ?");
      binds.push(await hashPassword(input.password));
    }
    if (input.isDisabled !== undefined) {
      updates.push("is_disabled = ?");
      binds.push(input.isDisabled ? 1 : 0);
    }

    const statements = [];
    if (updates.length > 0) {
      updates.push("updated_at = ?");
      binds.push(isoNow(), accountId);
      statements.push(
        database.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`).bind(...binds),
        auditStatement(database, "user", context.get("auth")!.actorId, "user.update_group_account", "user", accountId, {
          passwordReset: input.password !== undefined,
          isDisabled: input.isDisabled ?? null,
        }),
      );
    }
    // Revoking sessions locks everyone sharing the credential out immediately.
    // API tokens would survive a password rotation, so they are revoked too.
    if (input.password !== undefined || input.isDisabled === true) {
      statements.push(
        database
          .prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`)
          .bind(isoNow(), accountId),
        database
          .prepare(
            `UPDATE api_tokens SET is_revoked = 1
             WHERE is_revoked = 0 AND workspace_id IN (
               SELECT workspace_id FROM workspace_members WHERE user_id = ?
             )`,
          )
          .bind(accountId),
      );
    }
    if (input.groupIds !== undefined) {
      const placeholders = input.groupIds.map(() => "?").join(", ");
      if (input.groupIds.length > 0) {
        const found = await database
          .prepare(`SELECT id FROM groups WHERE id IN (${placeholders})`)
          .bind(...input.groupIds)
          .all<{ id: string }>();
        const known = new Set((found.results ?? []).map((row) => row.id));
        const missing = input.groupIds.filter((groupId) => !known.has(groupId));
        if (missing.length > 0) return notFound(context, "Group not found");
      }
      statements.push(
        database.prepare(`DELETE FROM group_members WHERE user_id = ?`).bind(accountId),
      );
      if (input.groupIds.length > 0) {
        await addGroupAccountToGroups(database, accountId, input.groupIds);
      }
    }
    if (statements.length > 0) {
      await database.batch(statements);
    }

    const groups = await listGroupAccountGroups(database, accountId);
    return context.json({ ok: true, groups });
  });
};
