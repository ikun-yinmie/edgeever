import { useState } from "react";
import { ArrowLeft, BookUser, Database, Globe, Keyboard, KeyRound, Mail, Megaphone, MessageSquareText, MonitorSmartphone, Share2, ShieldCheck, UserPlus, Users, UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate } from "react-router";
import { GroupManagementCard } from "@/components/settings/GroupManagementCard";
import { GroupAccountsCard } from "@/components/settings/GroupAccountsCard";
import { DesktopClientSettingsCard } from "@/components/settings/DesktopClientSettingsCard";
import { EditorShortcutsAdminCard } from "@/components/settings/EditorShortcutsAdminCard";
import { AppShortcutsAdminCard } from "@/components/settings/AppShortcutsAdminCard";
import { ObjectStorageCard } from "@/components/settings/ObjectStorageCard";
import { EmailSettingsCard } from "@/components/settings/EmailSettingsCard";
import { MemberNotesAccessCard } from "@/components/settings/MemberNotesAccessCard";
import { AnnouncementSettingsCard } from "@/components/settings/AnnouncementSettingsCard";
import { MessagesSettingsCard } from "@/components/settings/MessagesSettingsCard";
import { RegistrationInvitesCard } from "@/components/settings/RegistrationInvitesCard";
import { RegistrationSettingsCard } from "@/components/settings/RegistrationSettingsCard";
import { ShareServerSettingsCard } from "@/components/settings/ShareServerSettingsCard";
import { SiteSettingsCard } from "@/components/settings/SiteSettingsCard";
import { UserManagementCard } from "@/components/settings/UserManagementCard";
import { Button } from "@/components/ui/button";
import type { AuthUser } from "@edgeever/shared";

type AdminTabKey =
  | "members"
  | "member-notes"
  | "site"
  | "client"
  | "share"
  | "groups"
  | "invites"
  | "registration"
  | "email"
  | "messages"
  | "announcement"
  | "storage"
  | "shortcuts";

type AdminTab = { key: AdminTabKey; label: string; icon: React.ComponentType<{ className?: string }> };

export const AdminConsolePane = ({ user }: { user: AuthUser | null }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<AdminTabKey>("site");

  if (!user || (user.role !== "owner" && user.role !== "admin")) {
    return <Navigate to="/" replace />;
  }

  // Registration, email delivery and object storage stay with the site owner.
  const isOwner = user.role === "owner";
  const ownerOnlyTabs: AdminTab[] = isOwner
    ? [
        { key: "registration", label: t("adminConsole.navRegistration"), icon: UserPlus },
        { key: "email", label: t("adminConsole.navEmail"), icon: Mail },
      ]
    : [];
  const ownerOnlyStorageTab: AdminTab[] = isOwner
    ? [{ key: "storage", label: t("adminConsole.navStorage"), icon: Database }]
    : [];
  const ownerOnlyMemberNotesTab: AdminTab[] = isOwner
    ? [{ key: "member-notes", label: t("adminConsole.navMemberNotes"), icon: BookUser }]
    : [];
  const tabs: AdminTab[] = [
    { key: "site", label: t("adminConsole.navSite"), icon: Globe },
    { key: "announcement", label: t("adminConsole.navAnnouncement"), icon: Megaphone },
    { key: "client", label: t("adminConsole.navClient"), icon: MonitorSmartphone },
    { key: "share", label: t("adminConsole.navShare"), icon: Share2 },
    { key: "members", label: t("adminConsole.navMembers"), icon: Users },
    ...ownerOnlyMemberNotesTab,
    { key: "groups", label: t("adminConsole.navGroups"), icon: UsersRound },
    { key: "invites", label: t("adminConsole.navInvites"), icon: KeyRound },
    ...ownerOnlyTabs,
    { key: "messages", label: t("adminConsole.navMessages"), icon: MessageSquareText },
    ...ownerOnlyStorageTab,
    { key: "shortcuts", label: t("adminConsole.navShortcuts"), icon: Keyboard },
  ];

  const renderTab = () => {
    switch (activeTab) {
      case "site":
        return <SiteSettingsCard />;
      case "client":
        return <DesktopClientSettingsCard />;
      case "share":
        return <ShareServerSettingsCard />;
      case "member-notes":
        return <MemberNotesAccessCard />;
      case "groups":
        return (
          <>
            <GroupManagementCard />
            <GroupAccountsCard />
          </>
        );
      case "invites":
        return <RegistrationInvitesCard />;
      case "registration":
        return <RegistrationSettingsCard />;
      case "email":
        return <EmailSettingsCard />;
      case "announcement":
        return <AnnouncementSettingsCard />;
      case "messages":
        return <MessagesSettingsCard />;
      case "storage":
        return <ObjectStorageCard demoMode={false} />;
      case "shortcuts":
        return (
          <>
            <EditorShortcutsAdminCard />
            <AppShortcutsAdminCard />
          </>
        );
      default:
        return (
          <UserManagementCard
            currentUserId={user.id}
            currentUserRole={user.role}
            demoMode={false}
          />
        );
    }
  };

  return (
    <main className="flex h-[100dvh] flex-col bg-slate-50 text-slate-900">
      <header className="flex items-center gap-3 border-b border-slate-200 bg-card px-4 py-3 sm:px-6">
        <Button
          aria-label={t("adminConsole.backToWorkspace")}
          className="h-9 w-9 shrink-0 p-0"
          onClick={() => navigate("/")}
          size="icon"
          variant="ghost"
        >
          <ArrowLeft className="h-4.5 w-4.5" />
        </Button>
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-white shadow-[0_8px_18px_-8px_rgb(var(--brand-green-rgb)/0.45)]">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-base font-bold leading-tight text-slate-900">{t("adminConsole.pageTitle")}</h1>
          <p className="truncate text-xs text-slate-500">{t("adminConsole.pageSubtitle")}</p>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="hidden w-56 shrink-0 border-r border-slate-200 bg-card p-3 sm:block">
          <div className="space-y-1">
            {tabs.map((tab) => (
              <button
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  activeTab === tab.key
                    ? "bg-emerald-50 text-emerald-800"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                }`}
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                type="button"
              >
                <tab.icon className="h-4 w-4" />
                {tab.label}
              </button>
            ))}
          </div>
        </nav>

        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl space-y-4 p-4 sm:p-6">
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:hidden">
              {tabs.map((tab) => (
                <button
                  className={`flex shrink-0 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition ${
                    activeTab === tab.key
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-slate-200 bg-card text-slate-600"
                  }`}
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  type="button"
                >
                  <tab.icon className="h-4 w-4" />
                  {tab.label}
                </button>
              ))}
            </div>

            {renderTab()}
          </div>
        </div>
      </div>
    </main>
  );
};
