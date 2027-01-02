import { z } from "zod";
import {
  AI_ACTIONS,
  AI_ATTACHMENT_MEDIA_TYPES,
  AI_PROMPT_PARAMETER_KINDS,
  AI_PROMPT_RESULT_MODES,
  AI_TARGET_LANGUAGES,
  AI_TONES,
  MAX_AI_ATTACHMENTS,
  MAX_AI_ATTACHMENTS_TOTAL_BYTES,
  MAX_AI_ATTACHMENT_BYTES,
  MAX_AI_TEXT_ATTACHMENT_BYTES,
  getBase64DecodedByteLength,
  isAiTextAttachment,
} from "./ai-assistant";

export const NotebookCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.string().trim().min(1).nullable().optional(),
});

export const NotebookUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  parentId: z.string().trim().min(1).nullable().optional(),
  sortOrder: z.number().int().optional(),
});

export const MemoStatusSchema = z.enum(["in_progress", "completed", "cancelled"]);

export const MemoCreateSchema = z.object({
  creationId: z.string().trim().min(1).max(160).optional(),
  notebookId: z.string().trim().min(1),
  status: MemoStatusSchema.nullable().optional(),
  title: z.string().trim().max(160).optional(),
  contentJson: z.unknown().optional(),
  contentMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
});

export const MemoUpdateSchema = z.object({
  expectedRevision: z.number().int().min(0).optional(),
  expectedContentHash: z.string().length(64).optional(),
  editSessionId: z.string().trim().min(1).optional(),
  notebookId: z.string().trim().min(1).optional(),
  title: z.string().trim().max(160).optional(),
  isPinned: z.boolean().optional(),
  theme: z.string().trim().max(64).nullable().optional(),
  status: MemoStatusSchema.nullable().optional(),
  contentJson: z.unknown().optional(),
  contentMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  allowDestructiveOverwrite: z.boolean().optional(),
});

export const TemplateCreateSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional(),
  memoId: z.string().trim().min(1).optional(),
  title: z.string().trim().max(160).nullable().optional(),
  contentMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
}).refine((input) => input.memoId || input.contentMarkdown !== undefined, {
  message: "memoId or contentMarkdown is required",
});

export const TemplateUpdateSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  title: z.string().trim().max(160).nullable().optional(),
  contentMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

export const TemplateUseSchema = z.object({
  notebookId: z.string().trim().min(1),
});

const ScheduledPluginCommandPayloadSchema = z.object({
  pluginId: z.string().trim().min(3).max(200),
  commandId: z.string().trim().min(1).max(200),
});

export const ScheduledTaskCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  taskType: z.literal("plugin-command"),
  taskPayload: ScheduledPluginCommandPayloadSchema,
  cronExpression: z.string().trim().min(1).max(160),
  timezone: z.string().trim().min(1).max(80),
  executorDeviceId: z.string().trim().min(16).max(160),
  missedRunPolicy: z.enum(["run-once", "skip"]).default("run-once"),
  isEnabled: z.boolean().default(true),
});

export const ScheduledTaskUpdateSchema = ScheduledTaskCreateSchema.omit({
  taskType: true,
  taskPayload: true,
  executorDeviceId: true,
}).partial().extend({
  taskPayload: ScheduledPluginCommandPayloadSchema.optional(),
  executorDeviceId: z.string().trim().min(16).max(160).optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: "At least one field is required.",
});

export const PluginScheduleUpsertSchema = z.object({
  pluginId: z.string().trim().min(3).max(200),
  scheduleKey: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]*$/i).max(120),
  name: z.string().trim().min(1).max(120),
  commandId: z.string().trim().min(1).max(200),
  cronExpression: z.string().trim().min(1).max(160),
  timezone: z.string().trim().min(1).max(80),
  executorDeviceId: z.string().trim().min(16).max(160),
  missedRunPolicy: z.enum(["run-once", "skip"]).default("run-once"),
  isEnabled: z.boolean().optional(),
});

export const ScheduledTaskClaimSchema = z.object({
  scheduledFor: z.string().datetime(),
  executorDeviceId: z.string().trim().min(16).max(160),
});

export const ScheduledTaskFinishSchema = z.object({
  executorDeviceId: z.string().trim().min(16).max(160),
  status: z.enum(["succeeded", "failed"]),
  errorMessage: z.string().trim().max(2_000).nullable().optional(),
});

const httpUrl = z.string().trim().max(2000).refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}, { message: "URL must use http or https." });

export const WorkspaceExtensionUpsertSchema = z.object({
  type: z.enum(["plugin", "theme"]),
  version: z.string().trim().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/).max(80),
  enabled: z.boolean(),
  installedAt: z.string().datetime(),
  manifestUrl: httpUrl,
  sourceKind: z.enum(["marketplace", "github", "manifest"]),
  verified: z.boolean(),
  repositoryUrl: httpUrl.max(500).nullable().optional(),
  releaseTag: z.string().trim().min(1).max(80).nullable().optional(),
  publisher: z.literal("edgeever").nullable().optional(),
}).refine((input) => {
  if (input.sourceKind === "github") return Boolean(input.repositoryUrl);
  if (input.sourceKind === "marketplace") return Boolean(input.repositoryUrl || input.manifestUrl);
  return true;
}, { message: "GitHub and marketplace extensions require a source URL." });

export const MoveMemosSchema = z.object({
  memoIds: z.array(z.string().trim().min(1)).min(1).max(100),
  notebookId: z.string().trim().min(1),
});

export const DeleteMemosSchema = z.object({
  memoIds: z.array(z.string().trim().min(1)).min(1).max(100),
  permanent: z.boolean().optional(),
});

export const MergeMemosSchema = z.object({
  memoIds: z.array(z.string().trim().min(1)).min(2).max(50),
  notebookId: z.string().trim().min(1).optional(),
  title: z.string().trim().max(160).optional(),
});

export const LoginSchema = z.object({
  username: z.string().trim().min(1).max(80),
  password: z.string().min(1).max(512),
  deviceId: z.string().trim().min(16).max(160).optional(),
  // Native shells report their terminal explicitly; browsers are classified
  // from their user agent when this is missing.
  clientKind: z.enum(["desktop", "web", "mobile"]).optional(),
  clientPlatform: z.enum(["windows", "macos", "linux", "android", "ios", "unknown"]).optional(),
  // Browser origin (for example https://notes.example.com) so a same-platform
  // conflict can tell the user which domain holds the active session.
  clientOrigin: z.string().trim().max(300).optional(),
  // Explicit user consent to replace that conflicting session during login.
  revokeConflictSessionId: z.string().trim().min(1).max(160).optional(),
});

export const LoginSessionPolicyUpdateSchema = z.object({
  sessionTtlDays: z.number().int().min(1).max(400),
});

export const LoginDeviceSessionUpdateSchema = z.object({
  label: z.string().trim().max(80).nullable(),
});

// Preserve address case: users.email and its unique index use exact matching.
export const AccountEmailCodeRequestSchema = z.object({
  email: z.string().trim().email("A valid email address is required.").max(200),
  currentPassword: z.string().min(1).max(512),
});

export const AccountEmailVerifySchema = AccountEmailCodeRequestSchema.extend({
  code: z.string().trim().regex(/^\d{6}$/, "A six-digit verification code is required."),
});

export type AccountEmailCodeRequestInput = z.infer<typeof AccountEmailCodeRequestSchema>;
export type AccountEmailVerifyInput = z.infer<typeof AccountEmailVerifySchema>;

export const ChangePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(512),
    newPassword: z.string().min(8).max(512),
    confirmPassword: z.string().min(8).max(512),
  })
  .refine((input) => input.newPassword === input.confirmPassword, {
    message: "New passwords do not match.",
    path: ["confirmPassword"],
  });

/**
 * The shared-account namespace is reserved: personal accounts may neither
 * register nor be renamed into it, otherwise anyone could squat the name an
 * administrator needs — or impersonate the team's shared credential.
 */
export const isReservedSharedAccountName = (username: string) =>
  username.trim().toLowerCase().startsWith("shared_");

export const UserCreateSchema = z.object({
  username: z.string().trim().min(1).max(80),
  displayName: z.string().trim().max(80).nullable().optional(),
  password: z.string().min(8).max(512),
  accountType: z.enum(["user", "group"]).optional(),
}).refine((input) => !isReservedSharedAccountName(input.username), {
  message: "Usernames starting with 'shared_' are reserved for shared group accounts.",
  path: ["username"],
}).refine((input) => input.accountType !== "group" || input.username.length <= 73, {
  message: "Shared account names must be at most 73 characters before the shared_ prefix.",
  path: ["username"],
});

/** How a shared HTML/Markdown block reaches the audience of a share. */
export const ShareDisplayModeSchema = z.enum(["rendered", "source", "hidden"]);

export const ShareDisplayPolicySchema = z.object({
  html: ShareDisplayModeSchema.default("rendered"),
  markdown: ShareDisplayModeSchema.default("rendered"),
});

/** Shared (public) group account: one credential, many simultaneous sign-ins. */
export const GroupAccountCreateSchema = z.object({
  name: z.string().trim().min(1).max(66),
  displayName: z.string().trim().max(80).nullable().optional(),
  password: z.string().min(8).max(512),
  groupIds: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
});

export const GroupAccountUpdateSchema = z
  .object({
    displayName: z.string().trim().max(80).nullable().optional(),
    password: z.string().min(8).max(512).optional(),
    isDisabled: z.boolean().optional(),
    groupIds: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required.");

export const RegisterSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(2, "Username must be at least 2 characters.")
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/, "Username may only contain letters, numbers, dashes and underscores."),
    displayName: z.string().trim().max(80).optional(),
    email: z.string().trim().toLowerCase().email("A valid email address is required.").max(200),
    password: z.string().min(8, "Password must be at least 8 characters.").max(512),
    emailCode: z.string().trim().min(1).max(12),
    inviteCode: z.string().trim().min(4).max(80).optional(),
    deviceId: z.string().trim().min(8).max(160).optional(),
  })
  .refine((input) => !input.displayName || !input.displayName.includes(":"), {
    message: "Display name may not contain colons.",
    path: ["displayName"],
  })
  .refine((input) => !isReservedSharedAccountName(input.username), {
    message: "Usernames starting with 'shared_' are reserved for shared group accounts.",
    path: ["username"],
  });

export const RegistrationEmailCodeRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email("A valid email address is required.").max(200),
  deviceId: z.string().trim().min(8).max(160).optional(),
});

export const RegistrationInviteCreateSchema = z.object({
  note: z.string().trim().max(200).nullable().optional(),
  maxUses: z.number().int().min(1).max(1000).default(1),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

export const RegistrationInviteDeleteSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(80)).min(1).max(500),
});

export const SITE_ICON_DATA_URL_PATTERN =
  /^data:image\/(?:png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/;

export const ShareServerUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "Share server URLs must use http or https.");

export const ShareServerEntrySchema = z.object({
  url: ShareServerUrlSchema,
  label: z.string().trim().max(60).nullable().optional(),
});

export const FeedbackSubmitSchema = z.object({
  requestId: z.string().uuid(),
  content: z.string().trim().min(1).max(5000),
  replyTo: z.string().trim().email().max(200).nullable().optional(),
  systemInfo: z.string().trim().max(6000).nullable().optional(),
});

export const DEFAULT_ANNOUNCEMENT_REFRESH_TOAST_SECONDS = 10;
export const MIN_ANNOUNCEMENT_REFRESH_TOAST_SECONDS = 1;
export const MAX_ANNOUNCEMENT_REFRESH_TOAST_SECONDS = 60;

export const InstanceAdminSettingsUpdateSchema = z
  .object({
    registrationEnabled: z.boolean().optional(),
    registrationCodeRequired: z.boolean().optional(),
    siteName: z.string().trim().max(60).nullable().optional(),
    siteDescription: z.string().trim().max(300).nullable().optional(),
    announcementEnabled: z.boolean().optional(),
    announcementTitle: z.string().trim().max(120).optional(),
    announcementContent: z.string().trim().max(5000).optional(),
    announcementRefreshToastSeconds: z
      .number()
      .int()
      .min(MIN_ANNOUNCEMENT_REFRESH_TOAST_SECONDS)
      .max(MAX_ANNOUNCEMENT_REFRESH_TOAST_SECONDS)
      .optional(),
    releaseNoticeEnabled: z.boolean().optional(),
    announcementClientVersion: z.string().trim().refine(
      (value) => !value || /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value),
      "Client version must use X.Y.Z without a prefix, suffix or leading zeros.",
    ).transform((value) => value || null).nullable().optional(),
    siteIcon: z
      .string()
      .max(400_000)
      .refine((value) => SITE_ICON_DATA_URL_PATTERN.test(value), "Site icon must be an image data URL.")
      .nullable()
      .optional(),
    smtpHost: z.string().trim().max(253).nullable().optional(),
    smtpPort: z.number().int().min(1).max(65535).refine((value) => ![110, 143, 993, 995].includes(value), "Use an SMTP port, not an IMAP/POP3 mailbox port.").nullable().optional(),
    smtpSecure: z.boolean().optional(),
    smtpUsername: z.string().trim().max(200).nullable().optional(),
    smtpPassword: z.string().max(512).nullable().optional(),
    smtpFromAddress: z
      .string()
      .trim()
      .toLowerCase()
      .email("SMTP from address must be a valid email.")
      .max(200)
      .nullable()
      .optional(),
    smtpFromName: z.string().trim().max(80).nullable().optional(),
    verificationEmailSubject: z.string().trim().max(200).refine((value) => !/[\r\n]/.test(value), "Email subject cannot contain line breaks.").refine((value) => !value.includes("{code}"), "Email subject cannot contain the code placeholder.").nullable().optional(),
    verificationEmailText: z.string().trim().max(10000).refine((value) => !value || value.includes("{code}"), "Email body must include {code}.").nullable().optional(),
    feedbackEnabled: z.boolean().optional(),
    feedbackRecipientEmail: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
    contactEmail: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
    shareMissingMessage: z.string().trim().max(500).nullable().optional(),
    shareLinkedMissingMessage: z.string().trim().max(500).nullable().optional(),
    editorShortcuts: z
      .record(
        z.string().regex(/^[a-z0-9-]+$/),
        z.object({
          key: z.string().trim().min(1).max(20),
          ctrlOrMeta: z.boolean(),
          shift: z.boolean(),
          alt: z.boolean(),
        }),
      )
      .nullable()
      .optional(),
    appShortcuts: z
      .record(
        z.string().regex(/^[a-zA-Z]+$/),
        z.object({
          key: z.string().trim().min(1).max(20),
          ctrlOrMeta: z.boolean(),
          shift: z.boolean(),
          alt: z.boolean(),
        }),
      )
      .nullable()
      .optional(),
    registrationInviteRequired: z.boolean().optional(),
    codeTtlSeconds: z.number().int().min(30).max(3600).optional(),
    codeResendCooldownSeconds: z.number().int().min(10).max(3600).optional(),
    codeBindIp: z.boolean().optional(),
    codeBindDevice: z.boolean().optional(),
    abuseGuardEnabled: z.boolean().optional(),
    codeIpHourlyLimit: z.number().int().min(1).max(1000).optional(),
    codeIpDailyLimit: z.number().int().min(1).max(10000).optional(),
    // Admin-owned lifetime for desktop-client sessions (personal accounts).
    desktopSessionTtlDays: z.number().int().min(1).max(3650).nullable().optional(),
    emailAllowlistEnabled: z.boolean().optional(),
    emailAllowlist: z.string().max(4000).nullable().optional(),
    emailBlocklist: z.string().max(4000).nullable().optional(),
    shareServers: z.array(ShareServerEntrySchema).max(8).nullable().optional(),
    defaultShareServerUrl: ShareServerUrlSchema.nullable().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required.");

export const MemberNotesAccessUpdateSchema = z.object({
  mode: z.enum(["off", "all", "selected"]),
  selectedUserIds: z.array(z.string().trim().min(1).max(80)).max(1000).optional(),
});

export const UserUpdateSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(2, "Username must be at least 2 characters.")
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/, "Username may only contain letters, numbers, dashes and underscores.")
      .refine((value) => !isReservedSharedAccountName(value), {
        message: "Usernames starting with 'shared_' are reserved for shared group accounts.",
      })
      .optional(),
    displayName: z.string().trim().max(80).nullable().optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email("A valid email address is required.")
      .max(200)
      .nullable()
      .optional(),
    password: z.string().min(8).max(512).optional(),
    isDisabled: z.boolean().optional(),
    isDeleted: z.boolean().optional(),
    role: z.enum(["admin", "member"]).optional(),
    accountType: z.enum(["user", "group"]).optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required.");

export const GroupCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().optional(),
});

export const GroupUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).nullable().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required.");

export const GroupMembersAddSchema = z.object({
  userIds: z.array(z.string().trim().min(1).max(80)).min(1).max(200),
});

export const GroupShareCreateSchema = z.object({
  targetType: z.enum(["notebook", "memo"]),
  targetId: z.string().trim().min(1).max(80),
  editMode: z.enum(["author", "group"]).default("author"),
  editorUserIds: z.array(z.string().trim().min(1).max(80)).max(200).default([]),
  note: z.string().trim().max(200).nullable().optional(),
  displayPolicy: ShareDisplayPolicySchema.optional(),
  /** Whether readers may save this shared item as their own note. */
  allowCopy: z.boolean().default(true),
});

export const GroupShareUpdateSchema = z
  .object({
    editMode: z.enum(["author", "group"]).optional(),
    editorUserIds: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
    note: z.string().trim().max(200).nullable().optional(),
    displayPolicy: ShareDisplayPolicySchema.optional(),
    allowCopy: z.boolean().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required.");

export const MemoShareDisplayPolicyUpdateSchema = z.object({
  displayPolicy: ShareDisplayPolicySchema,
});

export const UserBulkUpdateSchema = z
  .object({
    ids: z.array(z.string().trim().min(1).max(80)).min(1).max(500),
    isDisabled: z.boolean().optional(),
    isDeleted: z.boolean().optional(),
  })
  .refine(
    (input) => input.isDisabled !== undefined || input.isDeleted !== undefined,
    "At least one change is required.",
  );

export const ApiTokenCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.string().trim().min(1).max(80)).min(1).max(32),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const TagRenameSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const ResourceUpdateSchema = z.object({
  filename: z.string().trim().min(1).max(160),
});

const ObjectStorageEndpointSchema = z.string().trim().url().max(500).refine(
  (value) => value.startsWith("https://") || value.startsWith("http://"),
  "Object storage endpoint must use HTTP or HTTPS.",
);

export const ObjectStorageSettingsUpdateSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("builtin") }),
  z.object({
    provider: z.literal("s3"),
    displayName: z.string().trim().min(1).max(80),
    endpoint: ObjectStorageEndpointSchema,
    region: z.string().trim().min(1).max(80),
    bucket: z.string().trim().min(1).max(255),
    accessKeyId: z.string().trim().min(1).max(256),
    secretAccessKey: z.string().min(1).max(1024).optional(),
    forcePathStyle: z.boolean().default(true),
    objectPrefix: z.string().trim().max(500).default(""),
  }),
]);

export const ObjectStorageConnectionTestSchema = z.object({
  endpoint: ObjectStorageEndpointSchema,
  region: z.string().trim().min(1).max(80),
  bucket: z.string().trim().min(1).max(255),
  accessKeyId: z.string().trim().min(1).max(256),
  secretAccessKey: z.string().min(1).max(1024).optional(),
  forcePathStyle: z.boolean().default(true),
  objectPrefix: z.string().trim().max(500).default(""),
});

export const AiProviderSchema = z.enum(["openai-compatible", "anthropic", "google"]);

const AiBaseUrlSchema = z.string().trim().url().max(500).superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    context.addIssue({ code: "custom", message: "AI Base URL must use HTTP or HTTPS." });
  }
  if (url.username || url.password) {
    context.addIssue({ code: "custom", message: "AI Base URL must not contain credentials." });
  }
});

const AiProviderConfigFieldsSchema = z.object({
  provider: AiProviderSchema,
  displayName: z.string().trim().min(1).max(80),
  baseUrl: AiBaseUrlSchema,
  isEnabled: z.boolean().default(true),
});

export const AiProviderConfigCreateSchema = AiProviderConfigFieldsSchema.extend({
  apiKey: z.string().min(1).max(4096),
  initialModelId: z.string().trim().min(1).max(200).optional(),
});

export const AiProviderConfigUpdateSchema = AiProviderConfigFieldsSchema.extend({
  apiKey: z.string().min(1).max(4096).optional(),
});

export const AiProviderConnectionTestSchema = z.object({
  modelId: z.string().trim().min(1).max(200),
  provider: AiProviderSchema.optional(),
  baseUrl: AiBaseUrlSchema.optional(),
  apiKey: z.string().min(1).max(4096).optional(),
});

export const AiModelConfigCreateSchema = z.object({
  modelId: z.string().trim().min(1).max(200),
  displayName: z.string().trim().min(1).max(200).optional(),
});

export const AiDefaultModelUpdateSchema = z.object({
  modelConfigId: z.string().trim().min(1).nullable(),
});

export const AiAttachmentSchema = z.object({
  filename: z.string().trim().min(1).max(255).regex(/^[^\u0000-\u001F\u007F]+$/),
  mediaType: z.enum(AI_ATTACHMENT_MEDIA_TYPES),
  base64Data: z.string().min(1).max(Math.ceil(MAX_AI_ATTACHMENT_BYTES / 3) * 4),
}).superRefine((attachment, context) => {
  const byteLength = getBase64DecodedByteLength(attachment.base64Data);
  if (byteLength === null) {
    context.addIssue({ code: "custom", path: ["base64Data"], message: "Attachment data must be valid base64." });
    return;
  }
  const limit = isAiTextAttachment(attachment.mediaType)
    ? MAX_AI_TEXT_ATTACHMENT_BYTES
    : MAX_AI_ATTACHMENT_BYTES;
  if (byteLength > limit) {
    context.addIssue({ code: "custom", path: ["base64Data"], message: "The attachment is too large." });
  }
});

export const AiGenerateSchema = z.object({
  action: z.enum(AI_ACTIONS),
  promptId: z.string().trim().min(1).max(200).optional(),
  locale: z.string().trim().min(2).max(35).optional(),
  title: z.string().trim().max(160).default(""),
  contentMarkdown: z.string().max(300_000),
  stream: z.boolean().default(false),
  targetLanguage: z.enum(AI_TARGET_LANGUAGES).optional(),
  tone: z.enum(AI_TONES).optional(),
  instruction: z.string().trim().min(1).max(2_000).optional(),
  attachments: z.array(AiAttachmentSchema).max(MAX_AI_ATTACHMENTS).default([]),
}).superRefine((input, context) => {
  if (!input.promptId && input.action === "translate" && !input.targetLanguage) {
    context.addIssue({ code: "custom", path: ["targetLanguage"], message: "A target language is required for translation." });
  }
  if (!input.promptId && input.action === "change-tone" && !input.tone) {
    context.addIssue({ code: "custom", path: ["tone"], message: "A tone is required when changing tone." });
  }
  if (!input.promptId && input.action === "custom" && !input.instruction) {
    context.addIssue({ code: "custom", path: ["instruction"], message: "An instruction is required for a custom action." });
  }
  const canGenerateWithoutSource = input.action === "custom" && Boolean(input.instruction || input.promptId);
  if (!input.title && !input.contentMarkdown.trim() && input.attachments.length === 0 && !canGenerateWithoutSource) {
    context.addIssue({ code: "custom", path: ["contentMarkdown"], message: "Note content is required." });
  }
  const totalAttachmentBytes = input.attachments.reduce(
    (total, attachment) => total + (getBase64DecodedByteLength(attachment.base64Data) ?? 0),
    0,
  );
  if (totalAttachmentBytes > MAX_AI_ATTACHMENTS_TOTAL_BYTES) {
    context.addIssue({ code: "custom", path: ["attachments"], message: "The attachments are too large in total." });
  }
});

export const AiTagSuggestionsRequestSchema = z.object({
  title: z.string().trim().max(160).default(""),
  contentMarkdown: z.string().max(300_000),
  currentTags: z.array(z.string().trim().min(1).max(200)).max(24).default([]),
  locale: z.string().trim().min(2).max(35).optional(),
}).superRefine((input, context) => {
  if (!input.title && !input.contentMarkdown.trim()) {
    context.addIssue({
      code: "custom",
      path: ["contentMarkdown"],
      message: "Note content is required.",
    });
  }
});

export const AiTagSuggestionPromptUpdateSchema = z.object({
  prompt: z.string().trim().min(1).max(4_000).nullable(),
});

export const AiPromptTemplateCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(200).optional(),
  instruction: z.string().trim().min(1).max(2_000),
  parameterKind: z.enum(AI_PROMPT_PARAMETER_KINDS).default("none"),
  resultMode: z.enum(AI_PROMPT_RESULT_MODES).default("both"),
});

export const AiPromptTemplateUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(200).nullable().optional(),
  instruction: z.string().trim().min(1).max(2_000).optional(),
  parameterKind: z.enum(AI_PROMPT_PARAMETER_KINDS).optional(),
  resultMode: z.enum(AI_PROMPT_RESULT_MODES).optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: "At least one field is required.",
});

export const MemoShareUpdateSchema = z.object({
  passwordProtected: z.boolean(),
});

export const PublicShareUnlockSchema = z.object({
  password: z.string().min(1).max(64),
});

export type NotebookCreateInput = z.infer<typeof NotebookCreateSchema>;
export type NotebookUpdateInput = z.infer<typeof NotebookUpdateSchema>;
export type MemoCreateInput = z.infer<typeof MemoCreateSchema>;
export type MemoUpdateInput = z.infer<typeof MemoUpdateSchema>;
export type TemplateCreateInput = z.infer<typeof TemplateCreateSchema>;
export type TemplateUpdateInput = z.infer<typeof TemplateUpdateSchema>;
export type ScheduledTaskCreateInput = z.input<typeof ScheduledTaskCreateSchema>;
export type ScheduledTaskUpdateInput = z.infer<typeof ScheduledTaskUpdateSchema>;
export type PluginScheduleUpsertInput = z.input<typeof PluginScheduleUpsertSchema>;
export type ScheduledTaskClaimInput = z.infer<typeof ScheduledTaskClaimSchema>;
export type ScheduledTaskFinishInput = z.infer<typeof ScheduledTaskFinishSchema>;
export type WorkspaceExtensionUpsertInput = z.infer<typeof WorkspaceExtensionUpsertSchema>;
export type MoveMemosInput = z.infer<typeof MoveMemosSchema>;
export type DeleteMemosInput = z.infer<typeof DeleteMemosSchema>;
export type MergeMemosInput = z.infer<typeof MergeMemosSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type LoginDeviceSessionUpdateInput = z.infer<typeof LoginDeviceSessionUpdateSchema>;
export type ChangePasswordInput = z.infer<typeof ChangePasswordSchema>;
export type UserCreateInput = z.infer<typeof UserCreateSchema>;
export type GroupAccountCreateInput = z.infer<typeof GroupAccountCreateSchema>;
export type GroupAccountUpdateInput = z.infer<typeof GroupAccountUpdateSchema>;
export type UserUpdateInput = z.infer<typeof UserUpdateSchema>;
export type ApiTokenCreateInput = z.infer<typeof ApiTokenCreateSchema>;
export type TagRenameInput = z.infer<typeof TagRenameSchema>;
export type ResourceUpdateInput = z.infer<typeof ResourceUpdateSchema>;
export type ObjectStorageSettingsUpdateInput = z.infer<typeof ObjectStorageSettingsUpdateSchema>;
export type ObjectStorageConnectionTestInput = z.infer<typeof ObjectStorageConnectionTestSchema>;
export type AiProviderConfigCreateInput = z.infer<typeof AiProviderConfigCreateSchema>;
export type AiProviderConfigUpdateInput = z.infer<typeof AiProviderConfigUpdateSchema>;
export type AiProviderConnectionTestInput = z.infer<typeof AiProviderConnectionTestSchema>;
export type AiModelConfigCreateInput = z.infer<typeof AiModelConfigCreateSchema>;
export type AiDefaultModelUpdateInput = z.infer<typeof AiDefaultModelUpdateSchema>;
export type AiGenerateInput = z.input<typeof AiGenerateSchema>;
export type AiAttachmentInput = z.infer<typeof AiAttachmentSchema>;
export type AiTagSuggestionsRequestInput = z.infer<typeof AiTagSuggestionsRequestSchema>;
export type AiTagSuggestionPromptUpdateInput = z.infer<typeof AiTagSuggestionPromptUpdateSchema>;
export type AiPromptTemplateCreateInput = z.input<typeof AiPromptTemplateCreateSchema>;
export type AiPromptTemplateUpdateInput = z.infer<typeof AiPromptTemplateUpdateSchema>;
export type MemoShareUpdateInput = z.infer<typeof MemoShareUpdateSchema>;
export type PublicShareUnlockInput = z.infer<typeof PublicShareUnlockSchema>;
export type RegistrationInviteCreateInput = z.input<typeof RegistrationInviteCreateSchema>;
export type RegistrationInviteDeleteInput = z.infer<typeof RegistrationInviteDeleteSchema>;
export type UserBulkUpdateInput = z.infer<typeof UserBulkUpdateSchema>;
export type GroupCreateInput = z.infer<typeof GroupCreateSchema>;
export type GroupUpdateInput = z.infer<typeof GroupUpdateSchema>;
export type GroupMembersAddInput = z.infer<typeof GroupMembersAddSchema>;
export type GroupShareCreateInput = z.infer<typeof GroupShareCreateSchema>;
export type GroupShareUpdateInput = z.infer<typeof GroupShareUpdateSchema>;
export type ShareDisplayMode = z.infer<typeof ShareDisplayModeSchema>;
export type ShareDisplayPolicy = z.infer<typeof ShareDisplayPolicySchema>;
