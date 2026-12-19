import { lazy, Suspense, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import * as m from "motion/react-m";
import {
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Plus,
  BookUser,
  Clock,
  LayoutGrid,
  LayoutList,
  LayoutTemplate,
  BookPlus,
  Boxes,
  ArrowDownWideNarrow,
  Notebook as NotebookIcon,
  Tags,
  Archive,
  Trash2,
  KeyRound,
  LogOut,
  CloudOff,
  CloudUpload,
  AlertTriangle,
  PauseCircle,
  RefreshCw,
  CircleUserRound,
  Download,
  ExternalLink,
  RotateCcw,
  FileText,
  PenLine,
  Network,
  Workflow,
  ShieldCheck,
  Search,
  X,
  Users,
  Share2,
  Link2,
  ListChecks,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { AppConfirmDialog } from "@/components/dialogs/ConfirmDialogs";
import type { DesktopMemoUploadProps } from "./DesktopSyncIssuesDialog";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotebookTreeItem } from "./NotebookTreeItem";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Notebook, AuthUser, DiagramKind, MemberNotesMember } from "@edgeever/shared";
import type { NotebookNode, NotebookDropPosition, NotebookSortMode } from "@/lib/app-helpers";
import type { SyncQueueSummary } from "@/lib/sync-queue";
import {
  buildNotebookTree,
  filterNotebookTree,
  findFirstNotebookSearchMatchId,
  getExpandableNotebookIds,
  getNotebookAncestorIds,
  getNotebookSortOptions,
  getNotebookSortComparator,
  hasEdgeEverDragData,
  readNotebookSortPreference,
  writeNotebookSortPreference,
} from "@/lib/app-helpers";
import type { EdgeEverRepository } from "@/lib/repository";
import type { EdgeEverPluginHost } from "@/lib/plugins/plugin-host";
import type { SharedPaneTarget } from "@/lib/shared-with-me";
import { statusSettleMotion } from "@/lib/motion";
import { DesktopUpdateNotice } from "./DesktopUpdateNotice";
import { PluginToolbarMenu } from "./plugins/PluginToolbarMenu";
import { useDesktopSyncPresentation } from "@/hooks/useDesktopSyncPresentation";

const DesktopSyncIssuesDialog = lazy(() => import("./DesktopSyncIssuesDialog").then((module) => ({ default: module.DesktopSyncIssuesDialog })));

const NOTEBOOK_SIDEBAR_ID = "edgeever-notebook-sidebar";
const NOTEBOOK_DRAG_SCROLL_EDGE_PX = 56;
const NOTEBOOK_DRAG_SCROLL_MAX_STEP_PX = 18;
const DESKTOP_DOWNLOAD_URL = "https://github.com/ikun-yinmie/edgeever/releases/latest";
const ANDROID_PLAY_URL = "https://play.google.com/store/apps/details?id=org.edgeever.mobile";
const ANDROID_APK_URL = "https://github.com/ikun-yinmie/edgeever/releases/latest";
const IOS_DOWNLOAD_URL = "https://apps.apple.com/us/app/edgeever/id6792625631";
const CHROMIUM_CLIPPER_URL = "https://chromewebstore.google.com/detail/edgeever-web-clipper/gjadpfmanienmlofajibkfkkpfdkclgo";
const FIREFOX_CLIPPER_URL = "https://addons.mozilla.org/firefox/addon/edgeever-web-clipper/";

const BrandIconContainer = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span
    className={cn(
      "flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-700  ",
      className
    )}
  >
    {children}
  </span>
);

const BrandIcon = ({ path, color, className }: { path: string; color?: string; className?: string }) => (
  <svg
    className={cn("h-3.5 w-3.5 shrink-0", className)}
    viewBox="0 0 24 24"
    aria-hidden="true"
    style={color ? { color } : undefined}
  >
    <path fill="currentColor" d={path} />
  </svg>
);

const AppStoreIcon = () => (
  <svg className="h-3.5 w-3.5 shrink-0 rounded-[2px] bg-[#0D96F6] p-[1.5px] text-white" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" d="m8.809 14.92l6.11-11.037c.084-.152.168-.302.244-.459c.069-.142.127-.285.165-.44c.08-.326.058-.666-.066-.977a1.5 1.5 0 0 0-.62-.735a1.42 1.42 0 0 0-.922-.193c-.32.043-.613.194-.844.43c-.11.11-.2.235-.283.368c-.092.146-.175.298-.259.45l-.386.697l-.387-.698c-.084-.151-.167-.303-.259-.449a2.2 2.2 0 0 0-.283-.369a1.45 1.45 0 0 0-.844-.429a1.42 1.42 0 0 0-.921.193a1.5 1.5 0 0 0-.62.735a1.6 1.6 0 0 0-.066.977c.038.155.096.298.164.44c.076.157.16.307.244.459l1.248 2.254l-4.862 8.782H2.03c-.168 0-.336 0-.503.01c-.152.009-.3.028-.448.071c-.31.09-.582.28-.778.548A1.58 1.58 0 0 0 .3 17.404c.197.268.468.457.779.548c.148.043.296.062.448.071c.167.01.335.01.503.01h13.097a2 2 0 0 0 .1-.27c.415-1.416-.616-2.844-2.035-2.844zm-5.696 3.622l-.792 1.5c-.082.156-.165.31-.239.471a2.4 2.4 0 0 0-.16.452a1.7 1.7 0 0 0 .064 1.003c.121.318.334.583.607.755s.589.242.901.197c.314-.044.6-.198.826-.44c.108-.115.196-.242.278-.378c.09-.15.171-.306.253-.462L6 19.464c-.09-.15-.947-1.47-2.887-.922m20.586-3.006a1.47 1.47 0 0 0-.779-.54a2 2 0 0 0-.448-.071c-.168-.01-.335-.01-.503-.01h-3.321L14.258 7.1a4.06 4.06 0 0 0-1.076 2.198a4.64 4.64 0 0 0 .546 3l5.274 9.393c.084.15.167.3.259.444c.084.13.174.253.283.364c.231.232.524.38.845.423s.643-.024.922-.19a1.5 1.5 0 0 0 .621-.726c.125-.307.146-.642.066-.964a2.2 2.2 0 0 0-.165-.434c-.075-.155-.16-.303-.244-.453l-1.216-2.166h1.596c.168 0 .335 0 .503-.009c.152-.009.3-.028.448-.07a1.47 1.47 0 0 0 .78-.541a1.54 1.54 0 0 0 .3-.916a1.54 1.54 0 0 0-.3-.916" />
  </svg>
);

const GooglePlayIcon = () => (
  <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 28.99 31.99" aria-hidden="true">
    <path fill="#EA4335" d="M13.54 15.28.12 29.34a3.66 3.66 0 0 0 5.33 2.16l15.1-8.6Z" />
    <path fill="#FBBC04" d="m27.11 12.89l-6.53-3.74l-7.35 6.45l7.38 7.28l6.48-3.7a3.54 3.54 0 0 0 1.5-4.79a3.62 3.62 0 0 0-1.5-1.5" />
    <path fill="#4285F4" d="M.12 2.66a3.57 3.57 0 0 0-.12.92v24.84a3.57 3.57 0 0 0 .12.92L14 15.64Z" />
    <path fill="#34A853" d="m13.64 16l6.94-6.85L5.5.51A3.73 3.73 0 0 0 3.63 0A3.64 3.64 0 0 0 .12 2.65Z" />
  </svg>
);

const APPLE_ICON_PATH = "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04c-2.04.027-3.91 1.183-4.961 3.014c-2.117 3.675-.546 9.103 1.519 12.09c1.013 1.454 2.208 3.09 3.792 3.039c1.52-.065 2.09-.987 3.935-.987c1.831 0 2.35.987 3.96.948c1.637-.026 2.676-1.48 3.676-2.948c1.156-1.688 1.636-3.325 1.662-3.415c-.039-.013-3.182-1.221-3.22-4.857c-.026-3.04 2.48-4.494 2.597-4.559c-1.429-2.09-3.623-2.324-4.39-2.376c-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83c-1.207.052-2.662.805-3.532 1.818c-.78.896-1.454 2.338-1.273 3.714c1.338.104 2.715-.688 3.559-1.701";
const LINUX_ICON_PATH = "M19 16c0 1.72-.63 3.3-1.66 4.5c.41.39.66.91.66 1.5H6c0-.59.25-1.11.66-1.5A6.9 6.9 0 0 1 5 16H3c0-1.25.57-2.36 1.46-3.09l.01-.02A6 6 0 0 0 7 8V7a5 5 0 0 1 5-5a5 5 0 0 1 5 5v1c0 2 1 3.81 2.53 4.89l.01.02c.89.73 1.46 1.84 1.46 3.09zm-3 0a4 4 0 0 0-4-4a4 4 0 0 0-4 4a4 4 0 0 0 4 4a4 4 0 0 0 4-4m-6-7l2 1.5L14 9l-2-1.5zm0-4a1 1 0 0 0-1 1a1 1 0 0 0 1 1a1 1 0 0 0 1-1a1 1 0 0 0-1-1m4 0a1 1 0 0 0-1 1a1 1 0 0 0 1 1a1 1 0 0 0 1-1a1 1 0 0 0-1-1";
const WINDOWS_ICON_PATH = "M0 0h11.377v11.372H0Zm12.623 0H24v11.372H12.623ZM0 12.623h11.377V24H0Zm12.623 0H24V24H12.623";
const CHROME_ICON_PATH = "M12 0C8.21 0 4.831 1.757 2.632 4.501l3.953 6.848A5.454 5.454 0 0 1 12 6.545h10.691A12 12 0 0 0 12 0M1.931 5.47A11.94 11.94 0 0 0 0 12c0 6.012 4.42 10.991 10.189 11.864l3.953-6.847a5.45 5.45 0 0 1-6.865-2.29zm13.342 2.166a5.446 5.446 0 0 1 1.45 7.09l.002.001h-.002l-5.344 9.257q.309.015.621.016c6.627 0 12-5.373 12-12c0-1.54-.29-3.011-.818-4.364zM12 16.364a4.364 4.364 0 1 1 0-8.728a4.364 4.364 0 0 1 0 8.728";
const EDGE_ICON_PATH = "M21.86 17.86q.14 0 .25.12q.1.13.1.25t-.11.33l-.32.46l-.43.53l-.44.5q-.21.25-.38.42l-.22.23q-.58.53-1.34 1.04t-1.6.91q-.86.4-1.74.64t-1.67.24q-.9 0-1.69-.28q-.8-.28-1.48-.78T9.57 21.3q-.53-.66-.92-1.44q-.38-.77-.58-1.6t-.2-1.67q0-1 .32-1.96q.33-.97.87-1.8q.14.95.55 1.77t1.02 1.5q.6.68 1.38 1.21q.78.54 1.64.9t1.77.56q.92.2 1.8.2q1.12 0 2.18-.24q1.06-.23 2.06-.72l.2-.1zm-15.5-1.27q0 1.1.27 2.15q.27 1.06.78 2.03q.51.96 1.24 1.77q.74.82 1.66 1.4q-1.47-.2-2.8-.74q-1.33-.55-2.48-1.37q-1.15-.83-2.08-1.9q-.92-1.07-1.58-2.33T.36 14.94Q0 13.54 0 12.06q0-.81.32-1.49q.31-.68.83-1.23q.53-.55 1.2-.96q.66-.4 1.35-.66q.74-.27 1.5-.39q.78-.12 1.55-.12q.7 0 1.42.1q.72.12 1.4.35t1.32.57q.63.35 1.16.83q-.35 0-.7.07q-.33.07-.65.23v-.02q-.63.28-1.2.74t-1.05 1.04t-.87 1.26q-.38.67-.65 1.39q-.27.71-.42 1.44q-.15.72-.15 1.38M11.96.06q1.7 0 3.33.39q1.63.38 3.07 1.15q1.43.77 2.62 1.93q1.18 1.16 1.98 2.7q.49.94.76 1.96q.28 1 .28 2.08q0 .89-.23 1.7q-.24.8-.69 1.48t-1.1 1.22q-.64.53-1.45.88q-.54.24-1.11.36q-.58.13-1.16.13q-.42 0-.97-.03q-.54-.03-1.1-.12q-.55-.1-1.05-.28q-.5-.19-.84-.5q-.12-.09-.23-.24q-.1-.16-.1-.33q0-.15.16-.35t.35-.5q.2-.28.36-.68t.16-.95q0-1.06-.4-1.96q-.4-.91-1.06-1.64q-.66-.74-1.52-1.28q-.86-.55-1.79-.89q-.84-.3-1.72-.44q-.87-.14-1.76-.14q-1.55 0-3.06.45T.94 7.55q.71-1.74 1.81-3.13q1.1-1.38 2.52-2.35Q6.68 1.1 8.37.58q1.7-.52 3.58-.52Z";
const FIREFOX_ICON_PATH = "M8.824 7.287c.008 0 .004 0 0 0m-2.8-1.4c.006 0 .003 0 0 0m16.754 2.161c-.505-1.215-1.53-2.528-2.333-2.943c.654 1.283 1.033 2.57 1.177 3.53l.002.02c-1.314-3.278-3.544-4.6-5.366-7.477c-.091-.147-.184-.292-.273-.446a4 4 0 0 1-.13-.24a2 2 0 0 1-.172-.46a.03.03 0 0 0-.027-.03a.04.04 0 0 0-.021 0l-.006.001l-.01.005l.005-.008c-2.585 1.515-3.657 4.168-3.932 5.856a6.2 6.2 0 0 0-2.305.587a.297.297 0 0 0-.147.37c.057.162.24.24.396.17a5.6 5.6 0 0 1 2.008-.523l.067-.005a5.9 5.9 0 0 1 1.957.222l.095.03a6 6 0 0 1 .616.228q.12.054.238.112l.107.055a6 6 0 0 1 .368.211a5.95 5.95 0 0 1 2.034 2.104c-.62-.437-1.733-.868-2.803-.681c4.183 2.09 3.06 9.292-2.737 9.02a5.2 5.2 0 0 1-1.513-.292a4 4 0 0 1-.538-.232c-1.42-.735-2.593-2.121-2.74-3.806c0 0 .537-2 3.845-2c.357 0 1.38-.998 1.398-1.287c-.005-.095-2.029-.9-2.817-1.677c-.422-.416-.622-.616-.8-.767a4 4 0 0 0-.301-.227a5.4 5.4 0 0 1-.032-2.842c-1.195.544-2.124 1.403-2.8 2.163h-.006c-.46-.584-.428-2.51-.402-2.913c-.006-.025-.343.176-.389.206a8.4 8.4 0 0 0-1.136.974q-.596.606-1.085 1.303a9.8 9.8 0 0 0-1.562 3.52c-.003.013-.11.487-.19 1.073q-.02.135-.037.272a8 8 0 0 0-.069.667l-.002.034l-.023.387l-.001.06C.386 18.795 5.593 24 12.016 24c5.752 0 10.527-4.176 11.463-9.661q.028-.223.052-.448c.232-1.994-.025-4.09-.753-5.844z";

const SidebarNavButton = ({
  active = false,
  tone = "default",
  icon,
  label,
  onClick,
}: {
  active?: boolean;
  tone?: "default" | "warning";
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) => (
  <button
    className={cn(
      "flex h-9 w-full items-center gap-2.5 rounded-full px-3 text-left text-sm font-medium leading-none transition-all duration-200",
      tone === "warning"
        ? "text-amber-700 hover:bg-amber-50/70 hover:text-amber-800"
        : active
          ? "edgeever-sidebar-row-active"
          : "text-slate-600 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950"
    )}
    type="button"
    aria-current={active ? "page" : undefined}
    onClick={onClick}
  >
    <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center transition-colors duration-200", active && "text-emerald-600 ")}>{icon}</span>
    <span className="min-w-0 flex-1 truncate">{label}</span>
  </button>
);

const SidebarShortcutButton = ({
  active = false,
  icon,
  label,
  onClick,
  showTooltip = true,
}: {
  active?: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  showTooltip?: boolean;
}) => {
  const button = (
    <button
      className={cn(
        "flex h-9 min-w-0 w-full items-center justify-center rounded-lg px-0 text-xs font-medium transition-colors duration-200",
        active ? "edgeever-sidebar-row-active text-emerald-600" : "text-slate-600 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950"
      )}
      type="button"
      aria-current={active ? "page" : undefined}
      aria-label={label}
      onClick={onClick}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
      <span className="sr-only">{label}</span>
    </button>
  );

  return showTooltip ? (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  ) : (
    button
  );
};

const SidebarTrashShortcut = ({
  active = false,
  onOpenTrash,
  onEmptyTrash,
}: {
  active?: boolean;
  onOpenTrash: () => void;
  onEmptyTrash: () => void;
}) => {
  const { t } = useTranslation();

  return (
    <div className="group relative min-w-0">
      <SidebarShortcutButton active={active} icon={<Trash2 className="h-4 w-4" />} label={t("notebookPane.trash")} onClick={onOpenTrash} showTooltip={false} />
      {!active && (
        <div className="pointer-events-none absolute right-0 top-full z-20 w-max pt-1 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100">
          <button
            className="relative flex h-8 items-center gap-1.5 rounded-md border border-rose-200 bg-card px-2 text-xs font-medium text-rose-700 shadow-lg shadow-slate-900/10 transition-colors before:absolute before:-top-1 before:right-16 before:h-2 before:w-2 before:rotate-45 before:border-l before:border-t before:border-rose-200 before:bg-card hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400/70"
            type="button"
            onClick={onEmptyTrash}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("notebookPane.emptyTrash")}
          </button>
        </div>
      )}
    </div>
  );
};

const SidebarSectionLabel = ({ icon, label }: { icon: ReactNode; label: string }) => (
  <div className="flex h-9 items-center gap-3 px-3 text-xs font-medium leading-none tracking-wide text-slate-500">
    <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
    <span className="min-w-0 flex-1 truncate">{label}</span>
  </div>
);

const SidebarCollapseButton = ({
  collapsed,
  onToggle,
  className,
  tooltipSide = "bottom",
}: {
  collapsed: boolean;
  onToggle: () => void;
  className?: string;
  tooltipSide?: "top" | "right" | "bottom" | "left";
}) => {
  const { t } = useTranslation();
  const label = t(collapsed ? "notebookPane.expandSidebar" : "notebookPane.collapseSidebar");

  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-full text-slate-600 transition-colors duration-150 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70",
              className
            )}
            aria-label={label}
            aria-expanded={!collapsed}
            aria-controls={NOTEBOOK_SIDEBAR_ID}
            onClick={onToggle}
          >
            {collapsed ? <ChevronsRight className="h-4 w-4" aria-hidden="true" /> : <ChevronsLeft className="h-4 w-4" aria-hidden="true" />}
          </button>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide}>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

const SidebarRailButton = ({
  active = false,
  icon,
  label,
  onClick,
  disabled = false,
}: {
  active?: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        type="button"
        disabled={disabled}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        onClick={onClick}
        className={cn(
          "flex h-9 w-9 items-center justify-center rounded-full text-slate-600 transition-colors duration-150 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:cursor-not-allowed disabled:opacity-50",
          active && "edgeever-sidebar-row-active text-emerald-600"
        )}
      >
        {icon}
      </button>
    </TooltipTrigger>
    <TooltipContent side="right">{label}</TooltipContent>
  </Tooltip>
);

const CreateMemoTypeItems = ({ onCreateMemo }: { onCreateMemo: (kind?: DiagramKind | "handwriting") => void }) => {
  const { t } = useTranslation();

  return (
    <>
      <DropdownMenuItem onSelect={() => onCreateMemo()}>
        <FileText className="h-4 w-4" />
        {t("diagram.normalNote")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onCreateMemo("handwriting")}>
        <PenLine className="h-4 w-4" />
        {t("diagram.handwritingNote")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onCreateMemo("mind-map")}>
        <Network className="h-4 w-4" />
        {t("diagram.mindMap")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onCreateMemo("flowchart")}>
        <Workflow className="h-4 w-4" />
        {t("diagram.flowchart")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onCreateMemo("architecture")}>
        <Boxes className="h-4 w-4" />
        {t("diagram.architecture")}
      </DropdownMenuItem>
    </>
  );
};

const getSyncStatusLabel = (
  summary: SyncQueueSummary,
  isOnline: boolean,
  isSyncing: boolean,
  t: ReturnType<typeof useTranslation>["t"],
  paused?: { pull: boolean; push: boolean },
  unqueuedDrafts = 0,
) => {
  if (paused?.pull && paused?.push) return t("syncControl.statusAll");
  if (paused?.pull) return t("syncControl.statusPull");
  if (paused?.push) return t("syncControl.statusPush");

  if (!isOnline) {
    return summary.total > 0 ? t("notebookPane.sync.offlineWithPending", { count: summary.total }) : t("notebookPane.sync.offline");
  }

  if (isSyncing || summary.syncing > 0) {
    return t("notebookPane.sync.syncing");
  }

  if (summary.conflict > 0) {
    return t("notebookPane.sync.conflicts", { count: summary.conflict });
  }

  if (summary.error > 0) {
    return t("notebookPane.sync.retry", { count: summary.error });
  }

  if (unqueuedDrafts > 0) {
    return t("notebookPane.sync.localWork", { count: summary.total });
  }

  if (summary.pending > 0) {
    return t("notebookPane.sync.pending", { count: summary.pending });
  }

  return t("notebookPane.sync.synced");
};

const SyncStatusBar = ({
  summary,
  currentMemo,
  onMemoUploaded,
  onOpenMemo,
  isOnline,
  isSyncing,
  onSyncNow,
  onDiscardConflicts,
  onUploadLocalConflicts,
  notebooks,
  syncPaused,
  syncScope,
  accountId,
  accountType,
  authRequired,
  demoMode,
}: DesktopMemoUploadProps & {
  summary: SyncQueueSummary;
  isOnline: boolean;
  isSyncing: boolean;
  onSyncNow: () => void;
  onDiscardConflicts: () => void;
  onUploadLocalConflicts: () => void;
  notebooks: Notebook[];
  syncPaused?: { pull: boolean; push: boolean };
  syncScope: string;
  accountId?: string | null;
  accountType?: "user" | "group";
  authRequired: boolean;
  demoMode: boolean;
}) => {
  const { t } = useTranslation();
  const nativeSummary = summary;
  const { summary: displaySummary, webState } = useDesktopSyncPresentation(nativeSummary, syncScope);
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => window.edgeeverDesktop?.onOpenSyncDetails?.(() => setDetailsOpen(true)), []);
  const [uploadConfirmOpen, setUploadConfirmOpen] = useState(false);
  const webStateReady = webState.status === "ready";
  const hasWebConflict = webStateReady && webState.summary.conflict > 0;
  const canUseNativeConflictActions = webStateReady && nativeSummary.conflict > 0 && !hasWebConflict;
  const hasQueuedWork = displaySummary.total > 0;
  const isPaused = Boolean(syncPaused?.pull || syncPaused?.push);
  const pushPaused = Boolean(syncPaused?.push);
  const pullPaused = Boolean(syncPaused?.pull);
  const label = webStateReady
    ? getSyncStatusLabel(displaySummary, isOnline, isSyncing, t, syncPaused, webState.unqueuedDrafts)
    : t(webState.status === "error"
      ? "notebookPane.syncDetails.localStateUnavailable"
      : "notebookPane.syncDetails.localStateChecking");
  const statusClassName = isPaused
    ? "bg-amber-50 text-amber-800"
    : !isOnline
    ? "bg-slate-100 text-slate-600"
    : displaySummary.conflict > 0
      ? "bg-amber-50 text-amber-800"
      : hasQueuedWork
        ? "bg-slate-100 text-slate-700"
        : "bg-transparent text-slate-400 hover:bg-[var(--sidebar-row-hover)]";

  return (
    <div
      className={cn("flex h-8 items-center gap-2 rounded-full px-3 transition-all duration-200", statusClassName)}
      role="status"
      aria-live="polite"
    >
      <m.span
        key={label}
        className="flex h-4 w-4 shrink-0 items-center justify-center"
        aria-hidden="true"
        {...statusSettleMotion}
      >
        {!isOnline ? (
          <CloudOff className="h-4 w-4" />
        ) : isPaused ? (
          <PauseCircle className="h-4 w-4" />
        ) : displaySummary.conflict > 0 ? (
          <AlertTriangle className="h-4 w-4" />
        ) : hasQueuedWork || isSyncing ? (
          <RefreshCw className={cn("h-4 w-4", isSyncing && "animate-spin")} />
        ) : (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
        )}
      </m.span>
      <button
        className="min-w-0 flex-1 truncate text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40"
        type="button"
        onClick={() => setDetailsOpen(true)}
      >
        {label}
      </button>
      {canUseNativeConflictActions && (
        <div className="flex shrink-0 items-center gap-1">
          <TooltipProvider delayDuration={0}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="flex h-6 w-6 items-center justify-center rounded-md text-amber-800 transition-colors hover:bg-card/70 disabled:opacity-50"
                  type="button"
                  aria-label={t("notebookPane.sync.uploadConflicts")}
                  disabled={!isOnline || isSyncing || pushPaused}
                  onClick={() => setUploadConfirmOpen(true)}
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("notebookPane.sync.uploadConflicts")}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <button
            className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold leading-none text-amber-800 transition-colors hover:bg-card/70 disabled:opacity-50"
            type="button"
            disabled={!isOnline || isSyncing || pullPaused || pushPaused}
            onClick={onDiscardConflicts}
          >
            {t("notebookPane.sync.discardConflicts")}
          </button>
        </div>
      )}
      {hasQueuedWork && (
        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md hover:bg-card/70 disabled:opacity-50 transition-colors"
                type="button"
                aria-label={t("notebookPane.syncNow")}
                disabled={!isOnline || isSyncing || (pushPaused && pullPaused)}
                onClick={onSyncNow}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("notebookPane.syncNow")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      {detailsOpen && (
        <Suspense fallback={null}>
          <DesktopSyncIssuesDialog
            open={detailsOpen}
            currentMemo={currentMemo}
            onMemoUploaded={onMemoUploaded}
            onOpenMemo={onOpenMemo}
            isOnline={isOnline}
            isSyncing={isSyncing || nativeSummary.syncing > 0}
            pushPaused={pushPaused}
            onOpenChange={setDetailsOpen}
            notebooks={notebooks}
            onSyncNow={onSyncNow}
            syncScope={syncScope}
            accountId={accountId}
            accountType={accountType}
            authRequired={authRequired}
            demoMode={demoMode}
            webRefreshState={webState}
          />
        </Suspense>
      )}
      {uploadConfirmOpen && (
        <AppConfirmDialog
          title={t("notebookPane.syncDetails.uploadLocalTitle")}
          description={t("notebookPane.syncDetails.uploadLocalDescription")}
          confirmLabel={t("notebookPane.syncDetails.uploadLocal")}
          onCancel={() => setUploadConfirmOpen(false)}
          onConfirm={() => {
            setUploadConfirmOpen(false);
            onUploadLocalConflicts();
          }}
        />
      )}
    </div>
  );
};

export const NotebookPane = ({
  repository,
  user,
  view,
  selectedNotebookId,
  onSelect,
  onCreateNotebook,
  onRenameNotebook,
  onDeleteNotebook,
  onMoveNotebook,
  onMoveMemos,
  onBackToList,
  onOpenRecent,
  recentActive,
  onOpenTasks,
  tasksActive = false,
  onOpenTags,
  onOpenAssets,
  onOpenTemplates,
  pluginHost,
  onOpenPluginManager,
  onOpenTrash,
  onEmptyTrash,
  onOpenSettings,
  onOpenAdmin,
  onOpenShared,
  isOwner,
  activeMemberNotesUserId,
  onOpenMemberNotes,
  onCreateMemo,
  onSearchMemos,
  onCreateMemoInNotebook,
  canCreateMemo,
  isCreatingMemo,
  syncSummary,
  currentMemo,
  onMemoUploaded,
  onOpenMemo,
  syncPaused,
  syncScope,
  isOnline,
  isSyncingQueuedChanges,
  onSyncQueuedChanges,
  onDiscardConflicts,
  onUploadLocalConflicts,
  imageCompressionEnabled,
  onImageCompressionChange,
  authRequired,
  onLogout,
  isLoggingOut,
  demoMode = false,
  onResetDemo,
  isResettingDemo = false,
  collapsed = false,
  onToggleCollapsed,
  revealRequest = null,
}: DesktopMemoUploadProps & {
  repository: EdgeEverRepository;
  user: AuthUser | null;
  view: string;
  selectedNotebookId: string | null;
  revealRequest?: { notebookId: string; token: number } | null;
  onSelect: (notebookId: string) => void;
  onCreateNotebook: (parentId?: string | null) => void;
  onRenameNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
  onMoveNotebook: (notebookId: string, targetNotebookId: string, position: NotebookDropPosition) => void;
  onMoveMemos: (memoIds: string[], targetNotebookId: string) => void;
  onBackToList: () => void;
  onOpenRecent: () => void;
  recentActive: boolean;
  onOpenTasks: () => void;
  tasksActive?: boolean;
  onOpenTags: () => void;
  onOpenAssets: () => void;
  onOpenTemplates: () => void;
  pluginHost: EdgeEverPluginHost;
  onOpenPluginManager: () => void;
  onOpenTrash: () => void;
  onEmptyTrash: () => void;
  onOpenSettings: () => void;
  onOpenAdmin?: () => void;
  onOpenShared?: (target?: SharedPaneTarget) => void;
  isOwner?: boolean;
  activeMemberNotesUserId?: string | null;
  onOpenMemberNotes?: (member: MemberNotesMember) => void;
  onCreateMemo: (kind?: DiagramKind | "handwriting") => void;
  onSearchMemos: () => void;
  onCreateMemoInNotebook?: (notebookId: string, kind?: DiagramKind | "handwriting") => void;
  canCreateMemo: boolean;
  isCreatingMemo: boolean;
  syncSummary: SyncQueueSummary;
  syncPaused?: { pull: boolean; push: boolean };
  syncScope: string;
  isOnline: boolean;
  isSyncingQueuedChanges: boolean;
  onSyncQueuedChanges: () => void;
  onDiscardConflicts: () => void;
  onUploadLocalConflicts: () => void;
  imageCompressionEnabled: boolean;
  onImageCompressionChange: (enabled: boolean) => void;
  authRequired: boolean;
  onLogout: () => void;
  isLoggingOut: boolean;
  demoMode?: boolean;
  onResetDemo?: () => void;
  isResettingDemo?: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}) => {
  const { t } = useTranslation();
  // Temporarily keep template actions out of the primary workspace navigation.
  const showTemplateEntry = true;
  const notebookScrollRef = useRef<HTMLDivElement | null>(null);
  const notebookDragScrollFrameRef = useRef<number | null>(null);
  const [expandSiblingsRequest, setExpandSiblingsRequest] = useState<{ parentId: string | null; token: number; searchQuery: string } | null>(null);
  const expandedPathNotebookIdRef = useRef<string | null>(null);
  const scrolledSelectionRef = useRef<string | null>(null);
  const [notebookSortMode, setNotebookSortMode] = useState<NotebookSortMode>(readNotebookSortPreference);
  const [expandedNotebookIds, setExpandedNotebookIds] = useState<Set<string>>(() => new Set());
  const [searchExpandedNotebookIds, setSearchExpandedNotebookIds] = useState<Set<string>>(() => new Set());
  const initializedNotebookSearchRef = useRef("");
  const selectedNotebookFromTreeRef = useRef<string | null>(null);
  const [notebookSearch, setNotebookSearch] = useState("");
  const [groupSectionOpen, setGroupSectionOpen] = useState(false);
  const [mySharesSectionOpen, setMySharesSectionOpen] = useState(false);
  const [memberDirectoryOpen, setMemberDirectoryOpen] = useState(true);
  const linkSharesQuery = useQuery({
    queryKey: ["memo-link-shares"],
    queryFn: api.listMemoLinkShares,
    staleTime: 60_000,
  });

  const handleMoveNotebook = useCallback((notebookId: string, targetNotebookId: string, position: NotebookDropPosition) => {
    setNotebookSortMode("custom");
    onMoveNotebook(notebookId, targetNotebookId, position);
  }, [onMoveNotebook]);

  const stopNotebookDragAutoScroll = useCallback(() => {
    if (notebookDragScrollFrameRef.current === null) {
      return;
    }

    window.cancelAnimationFrame(notebookDragScrollFrameRef.current);
    notebookDragScrollFrameRef.current = null;
  }, []);

  useEffect(() => () => stopNotebookDragAutoScroll(), [stopNotebookDragAutoScroll]);

  const handleExpandNotebookSiblings = useCallback((parentId: string | null) => {
    setExpandSiblingsRequest((current) => ({ parentId, token: (current?.token ?? 0) + 1, searchQuery: notebookSearch.trim() }));
  }, [notebookSearch]);

  const handleNotebookScrollDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasEdgeEverDragData(event.dataTransfer)) {
      stopNotebookDragAutoScroll();
      return;
    }

    const scrollContainer = notebookScrollRef.current;

    if (!scrollContainer) {
      return;
    }

    const rect = scrollContainer.getBoundingClientRect();
    const distanceToTop = event.clientY - rect.top;
    const distanceToBottom = rect.bottom - event.clientY;
    const topPressure = Math.max(0, NOTEBOOK_DRAG_SCROLL_EDGE_PX - distanceToTop);
    const bottomPressure = Math.max(0, NOTEBOOK_DRAG_SCROLL_EDGE_PX - distanceToBottom);
    const direction = bottomPressure > 0 ? 1 : topPressure > 0 ? -1 : 0;

    if (direction === 0) {
      stopNotebookDragAutoScroll();
      return;
    }

    event.preventDefault();

    const pressure = Math.max(topPressure, bottomPressure) / NOTEBOOK_DRAG_SCROLL_EDGE_PX;
    const scrollStep = Math.max(4, Math.ceil(pressure * NOTEBOOK_DRAG_SCROLL_MAX_STEP_PX)) * direction;
    const tick = () => {
      scrollContainer.scrollTop += scrollStep;
      notebookDragScrollFrameRef.current = window.requestAnimationFrame(tick);
    };

    if (notebookDragScrollFrameRef.current !== null) {
      return;
    }

    notebookDragScrollFrameRef.current = window.requestAnimationFrame(tick);
  };

  const notebooksQuery = useQuery({
    queryKey: ["notebooks"],
    queryFn: () => repository.listNotebooks(),
  });

  const sharedWithMeQuery = useQuery({
    queryKey: ["shared-with-me"],
    queryFn: api.getSharedWithMe,
    staleTime: 60_000,
  });
  const sharedGroups = sharedWithMeQuery.data?.groups ?? [];
  const sharedNotebookCount = sharedWithMeQuery.data?.notebooks.length ?? 0;
  const sharedMemoCount = sharedWithMeQuery.data?.memos.length ?? 0;
  const sharedTotalCount = sharedNotebookCount + sharedMemoCount;
  const memberNotesQuery = useQuery({
    queryKey: ["member-notes-members"],
    queryFn: api.getMemberNotesMembers,
    enabled: user?.role === "owner",
    staleTime: 60_000,
  });
  const memberNotesMembers = memberNotesQuery.data?.members ?? [];
  const showMemberDirectory = Boolean(
    user?.role === "owner"
      && memberNotesQuery.data?.mode
      && memberNotesQuery.data.mode !== "off"
      && memberNotesMembers.length > 0,
  );

  const notebooks = notebooksQuery.data?.notebooks ?? [];
  const notebookSortOptions = useMemo(() => getNotebookSortOptions(t), [t]);
  const tree = useMemo(() => buildNotebookTree(notebooks, getNotebookSortComparator(notebookSortMode)), [notebooks, notebookSortMode]);
  const isLoading = notebooksQuery.isLoading;
  const activeNotebookSortLabel = notebookSortOptions.find((option) => option.value === notebookSortMode)?.label ?? t("options.notebookSort.nameAsc");
  const notebookSearchQuery = notebookSearch.trim();
  const notebookSearchActive = notebookSearchQuery.length > 0;
  const visibleTree = useMemo(() => filterNotebookTree(tree, notebookSearchQuery), [notebookSearchQuery, tree]);
  const treeExpandedNotebookIds = notebookSearchActive ? searchExpandedNotebookIds : expandedNotebookIds;

  useEffect(() => {
    if (initializedNotebookSearchRef.current === notebookSearchQuery) {
      return;
    }

    initializedNotebookSearchRef.current = notebookSearchQuery;
    setExpandSiblingsRequest(null);
    setSearchExpandedNotebookIds(new Set(notebookSearchActive ? getExpandableNotebookIds(visibleTree) : []));
  }, [notebookSearchActive, notebookSearchQuery, visibleTree]);

  useEffect(() => {
    writeNotebookSortPreference(notebookSortMode);
  }, [notebookSortMode]);

  useEffect(() => {
    const selectedFromTree = selectedNotebookFromTreeRef.current === selectedNotebookId;
    selectedNotebookFromTreeRef.current = null;
    if (!selectedNotebookId) {
      return;
    }

    if (selectedFromTree) {
      if (initializedNotebookSearchRef.current) {
        // Search selections must not expand branches in the unfiltered tree.
        expandedPathNotebookIdRef.current = selectedNotebookId;
      }
      return;
    }

    setNotebookSearch((current) => (current ? "" : current));
  }, [selectedNotebookId]);

  useEffect(() => {
    if (!selectedNotebookId || tree.length === 0) {
      return;
    }

    if (expandedPathNotebookIdRef.current === selectedNotebookId) {
      return;
    }

    expandedPathNotebookIdRef.current = selectedNotebookId;
    const ancestorIds = getNotebookAncestorIds(tree, selectedNotebookId);
    setExpandedNotebookIds((current) => {
      if (ancestorIds.every((notebookId) => current.has(notebookId))) {
        return current;
      }

      const next = new Set(current);
      for (const notebookId of ancestorIds) {
        next.add(notebookId);
      }
      return next;
    });
  }, [selectedNotebookId, tree]);

  const handleNotebookOpenChange = useCallback((notebookId: string, open: boolean) => {
    if (!notebookSearchActive && !open) {
      // Re-selecting a notebook later should reveal its path again instead of
      // leaving the selected row hidden inside a manually collapsed branch.
      expandedPathNotebookIdRef.current = null;
    }

    const setOpenNotebookIds = notebookSearchActive ? setSearchExpandedNotebookIds : setExpandedNotebookIds;
    setOpenNotebookIds((current) => {
      if (current.has(notebookId) === open) {
        return current;
      }

      const next = new Set(current);
      if (open) {
        next.add(notebookId);
      } else {
        next.delete(notebookId);
      }
      return next;
    });
  }, [notebookSearchActive]);

  const handleSelectNotebookFromSearch = useCallback((notebookId: string) => {
    selectedNotebookFromTreeRef.current = notebookId === selectedNotebookId ? null : notebookId;
    onSelect(notebookId);
  }, [onSelect, selectedNotebookId]);

  const handleNotebookSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      if (!notebookSearch) {
        return;
      }
      event.preventDefault();
      setNotebookSearch("");
      return;
    }

    if (event.key !== "Enter") {
      return;
    }

    const matchId = findFirstNotebookSearchMatchId(visibleTree, notebookSearchQuery);
    if (!matchId) {
      return;
    }

    event.preventDefault();
    handleSelectNotebookFromSearch(matchId);
  };

  useEffect(() => {
    if (!selectedNotebookId) {
      scrolledSelectionRef.current = null;
      return;
    }

    if (scrolledSelectionRef.current === selectedNotebookId) {
      return;
    }

    // Only follow the selection itself. Expanding or collapsing an unrelated
    // branch must keep the tree where the user left it instead of scrolling
    // back to the selected notebook.
    window.setTimeout(() => {
      if (scrolledSelectionRef.current === selectedNotebookId) {
        return;
      }

      const selectedNode = notebookScrollRef.current?.querySelector<HTMLElement>(
        `[data-notebook-id="${CSS.escape(selectedNotebookId)}"]`
      );

      if (!selectedNode) {
        return;
      }

      scrolledSelectionRef.current = selectedNotebookId;
      selectedNode.scrollIntoView({ block: "nearest" });
    }, 0);
  }, [expandedNotebookIds, selectedNotebookId, tree]);

  useEffect(() => {
    if (!revealRequest) {
      return;
    }

    setNotebookSearch("");
    setExpandedNotebookIds((current) => {
      const ancestorIds = getNotebookAncestorIds(tree, revealRequest.notebookId);
      if (ancestorIds.every((notebookId) => current.has(notebookId))) {
        return current;
      }

      const next = new Set(current);
      for (const notebookId of ancestorIds) {
        next.add(notebookId);
      }
      return next;
    });

    window.setTimeout(() => {
      const targetNode = notebookScrollRef.current?.querySelector<HTMLElement>(
        `[data-notebook-id="${CSS.escape(revealRequest.notebookId)}"]`
      );
      targetNode?.scrollIntoView({ block: "nearest" });
    }, 0);
  }, [revealRequest, tree]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-notebook-sidebar-collapsed={collapsed ? "true" : "false"}>
      <div className={cn("flex min-h-0 flex-1 flex-col", collapsed && "hidden")}>
      <header className="flex h-[calc(4rem+env(safe-area-inset-top))] shrink-0 items-end justify-between border-b border-slate-200 px-4 pb-3 pt-[env(safe-area-inset-top)] lg:hidden">
        <div>
          <div className="text-base font-semibold tracking-normal">{t("notebookPane.notebooks")}</div>
          <div className="text-xs text-slate-500">{user?.username ?? t("notebookPane.workspaceFallback")}</div>
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" title={t("notebookPane.backToList")} aria-label={t("notebookPane.backToList")} onClick={onBackToList}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" title={t("notebookPane.newNotebook")} aria-label={t("notebookPane.newNotebook")} onClick={() => onCreateNotebook(null)}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
      </header>

      <TooltipProvider delayDuration={0} skipDelayDuration={0}>
        <nav className="grid shrink-0 grid-cols-2 gap-0.5 border-b border-slate-100 px-2 py-1.5 sm:grid-cols-3 lg:grid-cols-5" aria-label={t("notebookPane.secondaryEntries")}>
          <SidebarShortcutButton icon={<Tags className="h-4 w-4" />} label={t("mobileSheets.tags")} onClick={onOpenTags} />
          <SidebarShortcutButton icon={<Archive className="h-4 w-4" />} label={t("mobileSheets.assets")} onClick={onOpenAssets} />
          {showTemplateEntry && <SidebarShortcutButton icon={<LayoutTemplate className="h-4 w-4" />} label={t("nav.templates")} onClick={onOpenTemplates} />}
          <PluginToolbarMenu
            host={pluginHost}
            onManage={onOpenPluginManager}
            align="start"
            className="h-9 w-full rounded-lg px-0 text-slate-600"
          />
          <SidebarTrashShortcut active={view === "trash"} onOpenTrash={onOpenTrash} onEmptyTrash={onEmptyTrash} />
        </nav>
      </TooltipProvider>

      {window.edgeeverDesktop?.isAvailable && (
        <div className="px-3 pt-1.5">
          <SyncStatusBar
            summary={syncSummary}
            currentMemo={currentMemo}
            onMemoUploaded={onMemoUploaded}
            onOpenMemo={onOpenMemo}
            isOnline={isOnline}
            isSyncing={isSyncingQueuedChanges}
            onSyncNow={onSyncQueuedChanges}
            onDiscardConflicts={onDiscardConflicts}
            onUploadLocalConflicts={onUploadLocalConflicts}
            notebooks={notebooks}
            syncPaused={syncPaused}
            syncScope={syncScope}
            accountId={user?.id}
            accountType={user?.accountType}
            authRequired={authRequired}
            demoMode={demoMode}
          />
        </div>
      )}

      <div className="hidden shrink-0 px-3 pb-2 pt-2 lg:block">
        <div className="edgeever-create-memo-split select-none flex h-10 items-center gap-2">
          <div className="flex h-full min-w-0 flex-[3] items-center rounded-full border border-emerald-300/80 bg-emerald-100 text-emerald-700">
            <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-l-full pl-3 pr-0.5 text-left text-sm font-medium transition-colors duration-150 hover:bg-emerald-200/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:cursor-not-allowed disabled:opacity-50"
                    type="button"
                    aria-label={t("notebookPane.newMemo")}
                    onClick={() => onCreateMemo()}
                    disabled={!canCreateMemo || isCreatingMemo}
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{t("notebookPane.newMemo")}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t("notebookPane.newMemo")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            {/* Keep rapid presses on the trigger instead of a modal pointer-disabled body selecting nearby text. */}
            <DropdownMenu modal={false}>
              <TooltipProvider delayDuration={0} skipDelayDuration={0}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="flex h-full w-6 shrink-0 items-center justify-center rounded-r-full transition-colors duration-150 hover:bg-emerald-200/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 data-[state=open]:bg-emerald-200/60 disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        aria-label={t("diagram.createType")}
                        disabled={!canCreateMemo || isCreatingMemo}
                      >
                        <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{t("diagram.moreTypes")}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <DropdownMenuContent align="start" sideOffset={8} className="w-52">
                <CreateMemoTypeItems onCreateMemo={onCreateMemo} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <button
            type="button"
            aria-label={t("memoSearch.title")}
            onClick={onSearchMemos}
            className="flex h-full min-w-0 flex-[2] items-center justify-center gap-1.5 rounded-full border border-emerald-300/80 bg-emerald-50 px-2 text-sm font-semibold text-emerald-800 shadow-sm transition-colors hover:border-emerald-400 hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{t("memoSearch.button")}</span>
          </button>
        </div>
      </div>

      <div
        ref={notebookScrollRef}
        className="flex-1 overflow-y-auto px-3 py-4 lg:pt-0"
        onDragEnd={stopNotebookDragAutoScroll}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            stopNotebookDragAutoScroll();
          }
        }}
        onDragOver={handleNotebookScrollDragOver}
        onDrop={stopNotebookDragAutoScroll}
      >
        {showTemplateEntry && (
          <button
            className="mb-1 hidden h-8 w-full items-center justify-start gap-2 rounded-full px-3 text-xs font-medium text-slate-500 transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-50 lg:flex"
            type="button"
            title={t("templates.useTemplate")}
            onClick={onOpenTemplates}
            disabled={isCreatingMemo}
          >
            <LayoutTemplate className="h-4 w-4" />
            {t("templates.useTemplate")}
          </button>
        )}

        <nav className="mb-1 space-y-1" aria-label={t("notebookPane.entries")}>
          <SidebarNavButton
            active={recentActive}
            icon={<Clock className="h-4 w-4" />}
            label={t("recentMemos.title")}
            onClick={onOpenRecent}
          />
          <SidebarNavButton
            active={!recentActive && !tasksActive && view === "notebook" && selectedNotebookId === null}
            icon={<LayoutList className="h-4 w-4" />}
            label={t("notebookPane.allMemos")}
            onClick={onBackToList}
          />
          <SidebarNavButton active={tasksActive} icon={<ListChecks className="h-4 w-4" />} label={t("memoTasks.title")} onClick={onOpenTasks} />
          {demoMode && onResetDemo && (
            <SidebarNavButton
              tone="warning"
              icon={<RotateCcw className={cn("h-4 w-4 text-amber-600", isResettingDemo && "animate-spin")} />}
              label={isResettingDemo ? t("demo.resetting") : t("demo.resetButton")}
              onClick={onResetDemo}
            />
          )}
        </nav>

        <div className="group mb-2 flex items-center justify-between gap-2">
          <SidebarSectionLabel icon={<NotebookIcon className="h-4 w-4" />} label={t("notebookPane.notebooks")} />
          <div className="flex items-center gap-1 opacity-100 transition-opacity duration-200 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
            <button
              className="flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition-colors duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
              type="button"
              title={t("notebookPane.newNotebook")}
              aria-label={t("notebookPane.newNotebook")}
              onClick={() => onCreateNotebook(null)}
            >
              <BookPlus className="h-3.5 w-3.5" />
            </button>
            <DropdownMenu>
              <TooltipProvider delayDuration={0} skipDelayDuration={0}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition-colors duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                        type="button"
                        aria-label={t("notebookPane.sortTitle", { label: activeNotebookSortLabel })}
                      >
                        <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {t("notebookPane.sortTitle", { label: activeNotebookSortLabel })}
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <DropdownMenuContent align="end" className="w-36">
                {notebookSortOptions.map((option) => (
                  <DropdownMenuCheckboxItem
                    key={option.value}
                    checked={notebookSortMode === option.value}
                    onSelect={() => setNotebookSortMode(option.value)}
                  >
                    {option.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {!isLoading && notebooks.length > 0 ? (
          <div
            className={cn(
              "mb-2 flex h-8 w-full items-center gap-2 rounded-full border px-3 text-xs transition-all duration-200 focus-within:ring-2",
              notebookSearchActive
                ? "border-emerald-400 bg-emerald-50/80 text-emerald-700 ring-1 ring-emerald-200 focus-within:ring-emerald-300/50"
                : "border-slate-200 bg-slate-100/70 text-slate-500 hover:border-slate-300 focus-within:border-emerald-400/90 focus-within:bg-card focus-within:ring-emerald-200/60",
            )}
            data-notebook-search
          >
            <Search className={cn("h-3.5 w-3.5 shrink-0", notebookSearchActive && "text-emerald-600")} />
            <input
              className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 lg:text-[13px]"
              type="text"
              role="searchbox"
              value={notebookSearch}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={t("mobileNotebookPicker.searchPlaceholder")}
              aria-label={t("mobileNotebookPicker.searchPlaceholder")}
              onChange={(event) => setNotebookSearch(event.target.value)}
              onKeyDown={handleNotebookSearchKeyDown}
            />
            {notebookSearch ? (
              <button
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-card hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                type="button"
                title={t("mobileNotebookPicker.clearSearch")}
                aria-label={t("mobileNotebookPicker.clearSearch")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setNotebookSearch("")}
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        ) : null}

        {isLoading ? (
          <LoadingIndicator label={t("notebookPane.loading")} className="mb-4 px-2 py-3" />
        ) : notebookSearchActive && visibleTree.length === 0 ? (
          <p className="mb-4 px-2 py-2 text-xs text-slate-400" data-notebook-search-empty>{t("notebookPane.searchEmpty")}</p>
        ) : (
          <div className="mb-4 space-y-1" data-notebook-tree>
            {visibleTree.map((node) => (
              <NotebookTreeItem
                key={node.id}
                node={node}
                depth={0}
                selectedNotebookId={selectedNotebookId}
                onSelect={handleSelectNotebookFromSearch}
                onCreateNotebook={onCreateNotebook}
                onCreateMemo={onCreateMemoInNotebook}
                onRenameNotebook={onRenameNotebook}
                onDeleteNotebook={onDeleteNotebook}
                onMoveNotebook={handleMoveNotebook}
                onMoveMemos={onMoveMemos}
                onDragScroll={handleNotebookScrollDragOver}
                expandedNotebookIds={treeExpandedNotebookIds}
                onOpenChange={handleNotebookOpenChange}
                expandSiblingsRequest={expandSiblingsRequest?.searchQuery === notebookSearchQuery ? expandSiblingsRequest : null}
                onExpandSiblings={handleExpandNotebookSiblings}
              />
            ))}
          </div>
        )}

        {showMemberDirectory ? (
          <div className="mb-4" data-member-notes-section>
            <button
              className="group mb-1 flex w-full items-center justify-between gap-2 rounded-full py-0.5 pl-2 pr-1 text-left transition-colors hover:bg-[var(--sidebar-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
              type="button"
              aria-expanded={memberDirectoryOpen}
              onClick={() => setMemberDirectoryOpen((open) => !open)}
            >
              <SidebarSectionLabel icon={<BookUser className="h-4 w-4" />} label={t("memberNotes.title")} />
              {memberDirectoryOpen ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
            </button>
            {memberDirectoryOpen ? (
              <div className="space-y-1">
                {memberNotesMembers.map((member) => {
                  const active = activeMemberNotesUserId === member.id;
                  return (
                    <button
                      className={cn(
                        "flex h-9 w-full items-center gap-2 rounded-full px-2 text-sm transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 lg:text-[13px]",
                        active
                          ? "edgeever-sidebar-row-active"
                          : "text-slate-700 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950",
                      )}
                      type="button"
                      key={member.id}
                      onClick={() => onOpenMemberNotes?.(member)}
                    >
                      <span className="flex h-6 w-5 shrink-0 items-center justify-center">
                        <CircleUserRound className={cn("h-4 w-4", active ? "text-emerald-600" : "text-slate-500")} />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {member.displayName || member.username}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums text-slate-400">{member.memoCount}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="mb-4" data-group-section>
          {sharedGroups.length > 0 ? (
            <>
              <button
                className="group mb-1 flex w-full items-center justify-between gap-2 rounded-full py-0.5 pl-2 pr-1 text-left transition-colors hover:bg-[var(--sidebar-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                type="button"
                aria-expanded={groupSectionOpen}
                onClick={() => setGroupSectionOpen((open) => !open)}
              >
                <SidebarSectionLabel icon={<Users className="h-4 w-4" />} label={t("sharedPane.sidebarSection")} />
                {groupSectionOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
              </button>
              {groupSectionOpen ? (
                <div className="space-y-1">
                  {sharedGroups.map((group) => (
                                          <button
                        className="flex h-9 w-full items-center gap-1 rounded-full px-2 text-sm text-slate-700 transition-all duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 lg:text-[13px]"
                        type="button"
                        onClick={() => onOpenShared?.({ groupId: group.id })}
                      >
                        <span className="flex h-6 w-5 shrink-0 items-center justify-center" aria-hidden="true" />
                        <Users className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
                        <span className="shrink-0 text-xs tabular-nums text-slate-400">{group.shareCount}</span>
                    </button>
                  ))}
                  {sharedTotalCount === 0 ? (
                    <p className="py-1 pl-[3.25rem] pr-2 text-xs text-slate-400">{t("sharedPane.sidebarEmpty")}</p>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}

          {onOpenShared ? (
            <>
              <button
                className="group mb-1 mt-3 flex w-full items-center justify-between gap-2 rounded-full py-0.5 pl-2 pr-1 text-left transition-colors hover:bg-[var(--sidebar-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
                type="button"
                aria-expanded={mySharesSectionOpen}
                onClick={() => setMySharesSectionOpen((open) => !open)}
              >
                <SidebarSectionLabel icon={<Share2 className="h-4 w-4" />} label={t("sharedPane.mySharesSection")} />
                {mySharesSectionOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
              </button>
              {mySharesSectionOpen ? (
                <div className="space-y-1">
                  {linkSharesQuery.data?.shares.filter((share) => !share.memoDeleted).length ? (
                                          <button
                        className="flex h-9 w-full items-center gap-1 rounded-full px-2 text-sm text-slate-700 transition-all duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 lg:text-[13px]"
                        type="button"
                        onClick={() => onOpenShared?.("link")}
                      >
                        <span className="flex h-6 w-5 shrink-0 items-center justify-center" aria-hidden="true" />
                        <Link2 className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="min-w-0 flex-1 truncate font-medium">{t("sharedPane.mySharesLinkLabel")}</span>
                        <span className="shrink-0 text-xs tabular-nums text-slate-400">
                          {linkSharesQuery.data.shares.filter((share) => !share.memoDeleted).length}
                        </span>
                    </button>
                  ) : null}
                  {sharedWithMeQuery.data?.sharedByMe.length ? (
                                          <button
                        className="flex h-9 w-full items-center gap-1 rounded-full px-2 text-sm text-slate-700 transition-all duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 lg:text-[13px]"
                        type="button"
                        onClick={() => onOpenShared?.("group")}
                      >
                        <span className="flex h-6 w-5 shrink-0 items-center justify-center" aria-hidden="true" />
                        <Users className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="min-w-0 flex-1 truncate font-medium">{t("sharedPane.mySharesGroupLabel")}</span>
                        <span className="shrink-0 text-xs tabular-nums text-slate-400">
                          {sharedWithMeQuery.data.sharedByMe.length}
                        </span>
                    </button>
                  ) : null}
                  {!linkSharesQuery.data?.shares.filter((share) => !share.memoDeleted).length &&
                  !sharedWithMeQuery.data?.sharedByMe.length ? (
                    <p className="py-1 pl-[3.25rem] pr-2 text-xs text-slate-400">{t("sharedPane.mySharesEmpty")}</p>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>

      </div>
      </div>

      {collapsed && onToggleCollapsed ? (
        <TooltipProvider delayDuration={0} skipDelayDuration={0}>
          <div className="flex min-h-0 flex-1 flex-col items-center px-1.5 pt-4" data-notebook-sidebar-rail>
            <div className="flex shrink-0 flex-col items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 transition-colors duration-150 hover:bg-emerald-200/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={t("notebookPane.newMemo")}
                    onClick={() => onCreateMemo()}
                    disabled={!canCreateMemo || isCreatingMemo}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">{t("notebookPane.newMemo")}</TooltipContent>
              </Tooltip>
              <DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={t("diagram.createType")}
                        disabled={!canCreateMemo || isCreatingMemo}
                      >
                        <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="right">{t("diagram.createType")}</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start" side="right" sideOffset={8} className="w-52">
                  <CreateMemoTypeItems onCreateMemo={onCreateMemo} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <SidebarRailButton
              icon={<Search className="h-4 w-4" />}
              label={t("memoSearch.title")}
              onClick={onSearchMemos}
            />

            <nav className="mt-3 flex min-h-0 flex-1 flex-col items-center gap-1" aria-label={t("notebookPane.entries")}>
              <SidebarRailButton
                active={recentActive}
                icon={<Clock className="h-4 w-4" />}
                label={t("recentMemos.title")}
                onClick={onOpenRecent}
              />
              <SidebarRailButton
                active={!recentActive && !tasksActive && view === "notebook" && selectedNotebookId === null}
                icon={<LayoutList className="h-4 w-4" />}
                label={t("notebookPane.allMemos")}
                onClick={onBackToList}
              />
              <SidebarRailButton active={tasksActive} icon={<ListChecks className="h-4 w-4" />} label={t("memoTasks.title")} onClick={onOpenTasks} />
              <SidebarRailButton
                active={view === "notebook" && selectedNotebookId !== null}
                icon={<NotebookIcon className="h-4 w-4" />}
                label={t("notebookPane.notebooks")}
                onClick={onToggleCollapsed}
              />
              <SidebarRailButton icon={<Tags className="h-4 w-4" />} label={t("mobileSheets.tags")} onClick={onOpenTags} />
              <SidebarRailButton icon={<Archive className="h-4 w-4" />} label={t("mobileSheets.assets")} onClick={onOpenAssets} />
              {showTemplateEntry ? (
                <SidebarRailButton icon={<LayoutTemplate className="h-4 w-4" />} label={t("nav.templates")} onClick={onOpenTemplates} />
              ) : null}
              <PluginToolbarMenu
                host={pluginHost}
                onManage={onOpenPluginManager}
                align="start"
                side="right"
                tooltipSide="right"
                className="h-9 w-9 text-slate-600"
              />
              <div className="mt-auto flex flex-col items-center gap-1 border-t border-slate-200/80 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
                <SidebarRailButton
                  active={view === "trash"}
                  icon={<Trash2 className="h-4 w-4" />}
                  label={t("notebookPane.trash")}
                  onClick={onOpenTrash}
                />
                {onOpenShared ? (
                  <SidebarRailButton
                    icon={<Users className="h-4 w-4" />}
                    label={t("sharedPane.title")}
                    onClick={() => onOpenShared?.()}
                  />
                ) : null}
                {isOwner && onOpenAdmin ? (
                  <SidebarRailButton
                    icon={<ShieldCheck className="h-4 w-4" />}
                    label={t("adminConsole.pageTitle")}
                    onClick={onOpenAdmin}
                  />
                ) : null}
                <SidebarRailButton
                  icon={<CircleUserRound className="h-4 w-4" />}
                  label={t("notebookPane.profile")}
                  onClick={onOpenSettings}
                />
                <SidebarCollapseButton collapsed onToggle={onToggleCollapsed} className="h-9 w-9" tooltipSide="right" />
              </div>
            </nav>
          </div>
        </TooltipProvider>
      ) : (
      <footer className="edgeever-workspace-sidebar-footer border-t border-slate-200 px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 backdrop-blur-sm">
        <div className="space-y-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="flex h-8 w-full items-center gap-3 rounded-full px-3 text-left text-sm font-medium leading-none text-slate-700 transition-colors duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 data-[state=open]:bg-[var(--sidebar-row-hover)] data-[state=open]:text-slate-950"
                type="button"
                aria-label={t("pwa.sidebarDownloadsTitle") || "下载 EdgeEver 客户端与浏览器插件"}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center text-emerald-600 ">
                  <Download className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 truncate">{t("pwa.sidebarDownloads") || "下载客户端"}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="start"
              sideOffset={6}
              className="w-64 rounded-lg border border-slate-200 bg-card p-1.5 shadow-xl  "
            >
              <TooltipProvider delayDuration={0} skipDelayDuration={0}>
              <DropdownMenuGroup>
                <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 ">
                  {t("pwa.sidebarGroupApps") || "客户端应用"}
                </DropdownMenuLabel>
                <DropdownMenuItem asChild>
                  <a
                    href={DESKTOP_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandIconContainer>
                        <BrandIcon path={APPLE_ICON_PATH} />
                      </BrandIconContainer>
                      <span className="truncate font-medium">{t("pwa.sidebarMac") || "macOS"}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                      <span className="text-[11px]">DMG</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </div>
                  </a>
                </DropdownMenuItem>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuItem asChild>
                      <a
                        href={DESKTOP_DOWNLOAD_URL}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${t("pwa.sidebarLinux")}: ${t("pwa.sidebarLinuxAvailability")}`}
                        className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <BrandIconContainer>
                            <BrandIcon path={LINUX_ICON_PATH} className="h-4 w-4" />
                          </BrandIconContainer>
                          <span className="truncate font-medium">{t("pwa.sidebarLinux") || "Linux"}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                          <span className="text-[11px]">AppImage</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </div>
                      </a>
                    </DropdownMenuItem>
                  </TooltipTrigger>
                  <TooltipContent side="right" className="max-w-xs whitespace-normal">
                    {t("pwa.sidebarLinuxAvailability")}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DropdownMenuItem asChild>
                      <a
                        href={DESKTOP_DOWNLOAD_URL}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${t("pwa.sidebarWindows")}: ${t("pwa.sidebarWindowsAvailability")}`}
                        className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <BrandIconContainer>
                            <BrandIcon path={WINDOWS_ICON_PATH} color="#0078D4" />
                          </BrandIconContainer>
                          <span className="truncate font-medium">{t("pwa.sidebarWindows") || "Windows"}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                          <span className="text-[11px]">EXE</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </div>
                      </a>
                    </DropdownMenuItem>
                  </TooltipTrigger>
                  <TooltipContent side="right" className="max-w-xs whitespace-normal">
                    {t("pwa.sidebarWindowsAvailability")}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenuItem asChild>
                  <a
                    href={ANDROID_PLAY_URL}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t("pwa.sidebarAndroidTitle") || "在 Google Play 下载 EdgeEver 安卓端"}
                    className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandIconContainer>
                        <GooglePlayIcon />
                      </BrandIconContainer>
                      <span className="truncate font-medium">{t("pwa.sidebarAndroid") || "Android"}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                      <span className="text-[11px]">{t("pwa.sidebarAndroidGooglePlay") || "Google Play"}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </div>
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a
                    href={ANDROID_APK_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandIconContainer>
                        <Download className="h-3.5 w-3.5 text-emerald-600 " />
                      </BrandIconContainer>
                      <span className="truncate font-medium">{t("pwa.sidebarAndroidApk") || "APK 下载"}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                      <span className="text-[11px]">Releases</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </div>
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a
                    href={IOS_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t("pwa.sidebarIosTitle") || "在 App Store 下载 EdgeEver iOS 端（仅支持非大陆区 Apple ID）"}
                    className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <BrandIconContainer>
                        <AppStoreIcon />
                      </BrandIconContainer>
                      <span className="truncate font-medium">{t("pwa.sidebarIos") || "iOS"}</span>
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500  ">
                        {t("pwa.sidebarIosRegionBadge") || "非大陆区"}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                      <span className="text-[11px]">{t("pwa.sidebarIosBadge") || "App Store"}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </div>
                  </a>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator className="my-1 bg-slate-100 " />
              <DropdownMenuGroup>
                <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 ">
                  {t("pwa.sidebarGroupClippers") || "浏览器剪藏插件"}
                </DropdownMenuLabel>
                <DropdownMenuItem asChild>
                  <a
                    href={CHROMIUM_CLIPPER_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandIconContainer>
                        <div className="flex items-center -space-x-1">
                          <BrandIcon path={CHROME_ICON_PATH} color="#4285F4" className="h-3 w-3" />
                          <BrandIcon path={EDGE_ICON_PATH} color="#0C59A4" className="h-3 w-3" />
                        </div>
                      </BrandIconContainer>
                      <span className="truncate font-medium">{t("pwa.sidebarChromeEdge") || "Chrome / Edge"}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                      <span className="text-[11px]">{t("pwa.sidebarWebStoreBadge") || "扩展商店"}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </div>
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a
                    href={FIREFOX_CLIPPER_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-sm text-slate-700 outline-none transition-colors hover:bg-slate-100 hover:text-slate-900 focus:bg-slate-100 focus:text-slate-900   "
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BrandIconContainer>
                        <BrandIcon path={FIREFOX_ICON_PATH} color="#FF7139" />
                      </BrandIconContainer>
                      <span className="truncate font-medium">{t("pwa.sidebarFirefox") || "Firefox"}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-slate-400 group-hover:text-slate-600 ">
                      <span className="text-[11px]">{t("pwa.sidebarAddonsBadge") || "附加组件"}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </div>
                  </a>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              </TooltipProvider>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="flex items-center gap-1">
            <button
              onClick={onOpenSettings}
              className="flex h-8 min-w-0 flex-1 items-center gap-3 rounded-full px-3 text-left text-sm font-medium leading-none text-slate-700 transition-colors duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
              type="button"
              aria-label={t("notebookPane.profile")}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <CircleUserRound className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1 truncate">{t("notebookPane.profile")}</span>
            </button>
            {onOpenShared ? (
              <button
                onClick={() => onOpenShared()}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-700 transition-colors duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                type="button"
                aria-label={t("sharedPane.title")}
                title={t("sharedPane.title")}
              >
                <Users className="h-4 w-4" />
              </button>
            ) : null}
            {isOwner && onOpenAdmin ? (
              <button
                onClick={onOpenAdmin}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-700 transition-colors duration-200 hover:bg-[var(--sidebar-row-hover)] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70"
                type="button"
                aria-label={t("adminConsole.pageTitle")}
                title={t("adminConsole.pageTitle")}
              >
                <ShieldCheck className="h-4 w-4" />
              </button>
            ) : null}
            <DesktopUpdateNotice />
            {onToggleCollapsed ? (
              <SidebarCollapseButton collapsed={collapsed} onToggle={onToggleCollapsed} className="hidden lg:inline-flex" />
            ) : null}
          </div>
        </div>
      </footer>
      )}
    </div>
  );
};
