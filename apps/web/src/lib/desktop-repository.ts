import type {
  DesktopMemoCreateParams,
  DesktopMemoListParams,
  DesktopMemoUpdateParams,
  DesktopRpcMethod,
  DesktopRpcParams,
  DesktopRpcResponses,
} from "@edgeever/shared";
import { docToMarkdown, docToText, MEMO_SEARCH_WORD_GLOB_CLASS, type MemoDetail } from "@edgeever/shared";
import type { EdgeEverRepository } from "@/lib/repository";
import { api, getConfiguredDesktopApiBaseUrl } from "@/lib/api";
import { createStagedResourceListItem, mapMarkdownResourceUrls, mapTiptapResourceUrls, stageDesktopResource, toApiResourceUrl, toDesktopResourceUrl } from "@/lib/desktop-resources";
import {
  contentReferencesStagedResourceUrl,
  repairMemoStagedResourceUrls,
  stagedResourceIdFromUrl,
} from "@/lib/staged-resource-repair";
import type { ResourceListItem, ResourceStorageSummary } from "@edgeever/shared";
import type { ShareDisplayPolicySummary, SharedMemoAccess } from "@edgeever/client";
import { notifyDesktopMemoAvailabilityChanged, notifyMemoSyncAcknowledged, notifySyncQueueDeferred } from "@/lib/sync-events";
import {
  SyncPausedError,
  canPullFromServer,
  canPushToServer,
  getActiveSyncScope,
  requireSyncDirection,
} from "@/lib/sync-preferences";

const syncScope = () => getActiveSyncScope() ?? undefined;

const resolveResourceUrls = <T extends { resources: Array<{ url: string }> }>(result: T): T => {
  const baseUrl = getConfiguredDesktopApiBaseUrl();
  return {
    ...result,
    resources: result.resources.map((resource) => ({ ...resource, url: toDesktopResourceUrl(resource.url.startsWith("/") ? `${baseUrl}${resource.url}` : resource.url) })),
  };
};

const toDisplayMemo = (memo: MemoDetail): MemoDetail => ({
  ...memo,
  contentJson: mapTiptapResourceUrls(memo.contentJson, toDesktopResourceUrl),
  contentMarkdown: mapMarkdownResourceUrls(memo.contentMarkdown, toDesktopResourceUrl) ?? "",
});

const liveStagedIdsForMemo = async (memoId: string) => {
  const staged = await listStagedResources();
  return new Set(
    staged
      .filter((resource) => resource.memoId === memoId)
      .map((resource) => stagedResourceIdFromUrl(resource.url))
      .filter((id): id is string => Boolean(id)),
  );
};

const resourcesForMemo = async (memoId: string) => {
  const listed = await request("resource.list", { limit: 500 });
  return listed.resources.filter((resource) => resource.memoId === memoId);
};

const repairDisplayedMemo = async (memo: MemoDetail): Promise<MemoDetail> => {
  if (
    !contentReferencesStagedResourceUrl(memo.contentJson)
    && !contentReferencesStagedResourceUrl(memo.contentMarkdown)
  ) {
    return toDisplayMemo(memo);
  }
  const [resources, liveStagedIds] = await Promise.all([
    resourcesForMemo(memo.id),
    liveStagedIdsForMemo(memo.id),
  ]);
  return toDisplayMemo(repairMemoStagedResourceUrls(memo, resources, liveStagedIds));
};

const listStagedResources = async (): Promise<ResourceListItem[]> => {
  const bridge = window.edgeeverDesktop;
  if (!bridge?.isAvailable) return [];
  const staged = await bridge.listStagedResources();
  const now = new Date().toISOString();
  return staged.map((item) => createStagedResourceListItem(item, now));
};

const mergeStagedResources = async <T extends { resources: ResourceListItem[]; summary: ResourceStorageSummary }>(result: T): Promise<T> => {
  const staged = await listStagedResources();
  if (staged.length === 0) return result;
  const stagedSummary: ResourceStorageSummary = {
    totalCount: staged.length,
    totalBytes: staged.reduce((total, resource) => total + resource.byteSize, 0),
    imageCount: staged.filter((resource) => resource.kind === "image").length,
    attachmentCount: staged.filter((resource) => resource.kind === "attachment").length,
  };
  return {
    ...result,
    resources: [...staged, ...result.resources],
    summary: {
      totalCount: result.summary.totalCount + stagedSummary.totalCount,
      totalBytes: result.summary.totalBytes + stagedSummary.totalBytes,
      imageCount: result.summary.imageCount + stagedSummary.imageCount,
      attachmentCount: result.summary.attachmentCount + stagedSummary.attachmentCount,
    },
  };
};

const request = async <M extends DesktopRpcMethod>(method: M, params: DesktopRpcParams[M]) => {
  const bridge = window.edgeeverDesktop;
  if (!bridge?.isAvailable) throw new Error("EdgeEver desktop bridge is unavailable");
  return bridge.sidecarRequest<DesktopRpcResponses[M]>(method, params);
};

export const createDesktopRepository = (): EdgeEverRepository => ({
  listNotebooks: () => request("notebook.list", {}),

  createNotebook: (input) => request("notebook.create", input).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),

  updateNotebook: (notebookId, input) => request("notebook.update", { notebookId, ...input }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),

  deleteNotebook: (notebookId) => request("notebook.delete", { notebookId }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),

  restoreNotebook: (notebookId) => request("notebook.restore", { notebookId }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),

  listTemplates: async () => {
    const local = await request("template.list", {});
    const refresh = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      if (!canPullFromServer(syncScope())) return;
      try {
        const remote = await api.listTemplates();
        await Promise.all(remote.templates.map((template) => request("template.cache", { template })));
      } catch {
        // The local snapshot remains the durable fallback for the next open.
      }
    };
    if (local.templates.length > 0) {
      void refresh();
      return local;
    }
    if ((typeof navigator !== "undefined" && !navigator.onLine) || !canPullFromServer(syncScope())) return local;
    try {
      const remote = await api.listTemplates();
      await Promise.all(remote.templates.map((template) => request("template.cache", { template })));
      return remote;
    } catch (error) {
      throw error;
    }
  },
  createTemplate: (input) => request("template.create", input).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  updateTemplate: (templateId, input) => request("template.update", { templateId, ...input }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  deleteTemplate: (templateId) => request("template.delete", { templateId }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  useTemplate: async (templateId, notebookId) => {
    const templates = await createDesktopRepository().listTemplates();
    const template = templates.templates.find((candidate) => candidate.id === templateId);
    if (!template) throw new Error(`Template not found: ${templateId}`);
    return createDesktopRepository().createMemo({ notebookId, title: template.title ?? "", contentMarkdown: template.contentMarkdown, tags: template.tags });
  },
  uploadMemoResource: async (memoId, file) => {
    if (!canPushToServer(syncScope())) {
      const staged = await stageDesktopResource(memoId, file);
      if (!staged) throw new SyncPausedError("push");
      const now = new Date().toISOString();
      return {
        resource: {
          id: `staged_${staged.id}`,
          memoId,
          originalMemoId: null,
          kind: file.type.startsWith("image/") ? "image" : "attachment",
          mimeType: file.type || null,
          filename: file.name || null,
          byteSize: file.size,
          sha256: null,
          width: null,
          height: null,
          createdAt: now,
          updatedAt: now,
          url: `edgeever-staged://${staged.id}`,
        },
      };
    }
    const result = await api.uploadMemoResource(memoId, file);
    await request("resource.cache", { resource: result.resource });
    return { resource: { ...result.resource, url: toDesktopResourceUrl(result.resource.url) } };
  },

  readResource: async (resourceId) => {
    if (!canPullFromServer(syncScope())) throw new SyncPausedError("pull");
    return (
      await api.getResourceResponse(`/api/v1/resources/${encodeURIComponent(resourceId)}/blob`, { cache: "no-store" })
    ).blob();
  },

  updateResource: async (resourceId, file, expectedContentHash) => {
    requireSyncDirection("push", syncScope());
    const result = await api.updateResourceContent(resourceId, file, expectedContentHash);
    await request("resource.delete", { resourceId });
    await request("resource.cache", { resource: result.resource });
    return { resource: { ...result.resource, url: toDesktopResourceUrl(result.resource.url) } };
  },

  listResources: async () => {
    const local = await request("resource.list", { limit: 500 });
    const staged = await listStagedResources();
    const localResult = () => mergeStagedResources(resolveResourceUrls(local));
    const refresh = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      if (!canPullFromServer(syncScope())) return;
      try {
        const remote = await api.listResources();
        await Promise.all(remote.resources.map((resource) => request("resource.cache", { resource })));
      } catch {
        // Keep the last local resource index available for offline and startup use.
      }
    };
    if (local.resources.length > 0 || staged.length > 0) {
      void refresh();
      return localResult();
    }
    if ((typeof navigator !== "undefined" && !navigator.onLine) || !canPullFromServer(syncScope())) return localResult();
    try {
      const remote = await api.listResources();
      await Promise.all(remote.resources.map((resource) => request("resource.cache", { resource })));
      return mergeStagedResources(resolveResourceUrls(remote));
    } catch (error) {
      if (staged.length > 0) {
        return mergeStagedResources({ resources: [], summary: { totalCount: 0, totalBytes: 0, imageCount: 0, attachmentCount: 0 } });
      }
      throw error;
    }
  },
  renameResource: async (resourceId, filename) => {
    requireSyncDirection("push", syncScope());
    const result = await api.renameResource(resourceId, filename);
    await request("resource.cache", { resource: result.resource });
    return { resource: { ...result.resource, url: toDesktopResourceUrl(result.resource.url) } };
  },
  deleteResource: async (resourceId) => {
    requireSyncDirection("push", syncScope());
    const result = await api.deleteResource(resourceId);
    await request("resource.delete", { resourceId });
    return result;
  },
  listTags: (params = {}) => request("tag.list", params),
  renameTag: (tag, name) => request("tag.rename", { tag, name }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  deleteTag: (tag) => request("tag.delete", { tag }).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  moveMemos: (input) => request("memo.moveBatch", input).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  deleteMemos: (input) => request("memo.deleteBatch", input).then((result) => {
    if (input.permanent) notifyDesktopMemoAvailabilityChanged();
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  emptyTrash: () => request("memo.emptyTrash", {}).then((result) => {
    notifyDesktopMemoAvailabilityChanged();
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  pinMemos: (input) => request("memo.pinBatch", input).then((result) => {
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),
  setMemoTheme: async (memoId, theme) => {
    const result = await request("memo.setTheme", { memoId, theme });
    notifySyncQueueDeferred();
    return { memo: await repairDisplayedMemo(result.memo) };
  },
  setMemoStatus: async (memoId, status) => {
    const result = await request("memo.setStatus", { memoId, status });
    notifySyncQueueDeferred();
    return repairDisplayedMemo(result.memo);
  },
  mergeMemos: async (input) => {
    const result = await request("memo.merge", input);
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { memo: await repairDisplayedMemo(result.memo) };
  },

  listMemos: (params) => {
    const rpcParams: DesktopMemoListParams = {
      ...params,
      notebookId: params.notebookIds?.length ? null : (params.notebookId ?? null),
      wordCharacterGlobClass: params.wholeWord ? MEMO_SEARCH_WORD_GLOB_CLASS : undefined,
    };
    return request("memo.list", rpcParams);
  },

  getMemo: async (memoId, includeDeleted = false) => {
    let result: { memo: MemoDetail; displayPolicy?: ShareDisplayPolicySummary | null; access?: SharedMemoAccess };
    try {
      result = await request("memo.get", { memoId, includeDeleted });
    } catch (localError) {
      // Notes shared through a group live in their author's workspace and are
      // never mirrored into the local sidecar database. A synced snapshot
      // keeps them readable offline (marked read-only); otherwise the live
      // API is the only remaining source.
      try {
        const snapshot = await request("shared.snapshot.get", { memoId });
        const repaired = await repairDisplayedMemo(snapshot.memo);
        return {
          memo: { ...repaired, snapshot: { groupName: snapshot.groupName } },
          displayPolicy: null,
        };
      } catch {
        // No snapshot: fall through to the live API below.
      }
      // Notes shared through a group live in their author's workspace and are
      // never mirrored into the local sidecar database. Fetch them from the
      // API so the shared reader can still open them. The group share display
      // policy rides along so realtime collaboration can stay out of filtered
      // views (it would otherwise leak the raw shared document).
      if (!canPullFromServer(syncScope())) throw new SyncPausedError("pull");
      const remote = await api.getMemo(memoId, { includeDeleted }).catch(() => { throw localError; });
      return {
        memo: await repairDisplayedMemo(remote.memo),
        displayPolicy: remote.displayPolicy ?? null,
        access: remote.access,
      };
    }
    return {
      memo: await repairDisplayedMemo(result.memo),
      displayPolicy: result.displayPolicy ?? null,
      access: result.access,
    };
  },

  createMemo: (input) => {
    const rpcParams: DesktopMemoCreateParams = {
      ...input,
      contentMarkdown: mapMarkdownResourceUrls(input.contentMarkdown, toApiResourceUrl),
      contentText: input.contentJson ? docToText(input.contentJson) : undefined,
    };
    return request("memo.create", rpcParams).then((result) => {
      window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
      return result;
    });
  },

  updateMemo: async (memo: MemoDetail, input) => {
    const needsStagedRepair = contentReferencesStagedResourceUrl(input.contentJson)
      || contentReferencesStagedResourceUrl(input.contentMarkdown);
    const repairedInput = needsStagedRepair
      ? repairMemoStagedResourceUrls(
        { contentJson: input.contentJson, contentMarkdown: input.contentMarkdown },
        ...(await Promise.all([resourcesForMemo(memo.id), liveStagedIdsForMemo(memo.id)])),
      )
      : input;
    const portableContentJson = mapTiptapResourceUrls(repairedInput.contentJson ?? input.contentJson, toApiResourceUrl);
    const contentMarkdown = repairedInput.contentMarkdown === undefined && input.contentMarkdown === undefined
      ? docToMarkdown(portableContentJson)
      : mapMarkdownResourceUrls(
        typeof repairedInput.contentMarkdown === "string" ? repairedInput.contentMarkdown : input.contentMarkdown,
        toApiResourceUrl,
      );
    const rpcParams: DesktopMemoUpdateParams & { contentText: string } = {
      memoId: memo.id,
      expectedRevision: memo.revision,
      expectedContentHash: memo.contentHash,
      title: input.title,
      contentJson: portableContentJson,
      contentMarkdown,
      contentText: docToText(portableContentJson),
      tags: input.tags,
    };
    const result = await request("memo.update", rpcParams);
    notifySyncQueueDeferred();
    return { memo: await repairDisplayedMemo(result.memo), queued: true as const };
  },

  adoptCloudMemo: async (memoId) => {
    const { discardDesktopMemoConflict } = await import("@/lib/desktop-sync");
    const memo = await discardDesktopMemoConflict(memoId);
    return { memo: await repairDisplayedMemo(memo) };
  },

  deleteMemo: (memoId, permanent = false) => request("memo.delete", { memoId, permanent }).then((result) => {
    if (permanent) notifyDesktopMemoAvailabilityChanged();
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return result;
  }),

  restoreMemo: async (memoId) => {
    const result = await request("memo.restore", { memoId });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { ...result, queued: true as const };
  },

  listMemoRevisions: async (memoId) => {
    const local = await request("memo.revisions", { memoId, limit: 100 });
    if (typeof navigator !== "undefined" && !navigator.onLine) return local;
    if (!canPullFromServer(syncScope())) return local;
    try {
      const remote = await api.listMemoRevisions(memoId);
      await Promise.all(remote.revisions.map((revision) => request("memo.revision.cache", { revision })));
      return remote;
    } catch (error) {
      if (local.revisions.length > 0) return local;
      throw error;
    }
  },
  restoreMemoRevision: async (memoId, revisionId, options) => {
    if (options?.remote) {
      requireSyncDirection("pull", syncScope());
      requireSyncDirection("push", syncScope());
      const remote = await api.restoreMemoRevision(memoId, revisionId);
      const pending = await request("sync.outbox.list", { limit: 200, includeConflicts: true });
      for (const item of pending.items) {
        const payloadMemoId = typeof item.payload?.memoId === "string" ? item.payload.memoId : item.entityId;
        if (payloadMemoId !== memoId) continue;
        try {
          await request("sync.outbox.discard", { id: item.id });
        } catch {
          // A claimed item cannot be discarded; the push path will surface it.
        }
      }
      await request("sync.apply", {
        changes: [{ entityType: "memo", operation: "upsert", entityId: memoId, memo: remote.memo, notebook: null }],
      });
      notifyMemoSyncAcknowledged(remote.memo);
      return { memo: toDisplayMemo(remote.memo) };
    }
    const result = await request("memo.restoreRevision", { memoId, revisionId });
    window.dispatchEvent(new CustomEvent("edgeever:sync-queue-changed"));
    return { memo: toDisplayMemo(result.memo) };
  },

  sync: async () => ({ bootstrapped: false, changed: 0 }),
});
