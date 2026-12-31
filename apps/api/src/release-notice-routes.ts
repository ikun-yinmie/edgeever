import type { Hono } from "hono";
import type { AppEnv } from "./api-context";
import { authenticateRequest } from "./auth-service";
import { apiError } from "./http-errors";
import {
  getReleaseMetadata,
  getReleaseNoticeStatus,
  markReleaseNoticeSeen,
} from "./release-notice-service";

type ReleaseNoticeRouteDependencies = {
  authenticateRequest: typeof authenticateRequest;
};

export const registerReleaseNoticeRoutes = (
  app: Hono<AppEnv>,
  dependencies: ReleaseNoticeRouteDependencies = { authenticateRequest },
) => {
  app.get("/api/v1/release-notice", async (context) => {
    let auth = null;
    try {
      auth = await dependencies.authenticateRequest(context, false);
    } catch {
      auth = null;
    }
    const userId = auth?.kind === "user" && auth.actorId ? auth.actorId : null;
    const status = await getReleaseNoticeStatus(context.env.storage?.db, userId);
    context.header("cache-control", "no-store");
    return context.json(status);
  });

  app.post("/api/v1/release-notice/seen", async (context) => {
    let auth = null;
    try {
      auth = await dependencies.authenticateRequest(context, true);
    } catch {
      auth = null;
    }
    if (!auth || auth.kind !== "user" || !auth.actorId) {
      return apiError(context, "unauthorized", "Authentication required.", 401);
    }
    const release = await getReleaseMetadata(context.env.storage?.db);
    if (release.releasedAt && context.env.storage?.db) {
      await markReleaseNoticeSeen(context.env.storage.db, auth.actorId, release);
    }
    context.header("cache-control", "no-store");
    return context.json({ ok: true });
  });
};
