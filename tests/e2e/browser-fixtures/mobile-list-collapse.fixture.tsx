import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import type { MemoDetail } from "@edgeever/shared";
import { EditorPane } from "../../../apps/web/src/components/EditorPane";
import { MobileStandaloneTiptapEditor } from "../../../apps/web/src/components/MobileStandaloneTiptapEditor";
import { ThemeProvider } from "../../../apps/web/src/components/ThemeProvider";
import { TooltipProvider } from "../../../apps/web/src/components/ui/tooltip";
import i18n from "../../../apps/web/src/i18n";
import { DEFAULT_SHORTCUT_SETTINGS } from "../../../apps/web/src/lib/app-helpers";
import { EdgeEverPluginHost } from "../../../apps/web/src/lib/plugins/plugin-host";
import { createWebRepository } from "../../../apps/web/src/lib/repository";

const scope = "mobile-list-collapse";
const repository = createWebRepository(scope);
const pluginHost = new EdgeEverPluginHost({ scope, repository });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const root = createRoot(document.getElementById("root")!);
const noop = () => {};
const done = async () => {};

declare global {
  interface Window { showListMemo: (memo: MemoDetail) => void }
}

window.showListMemo = memo => root.render(
  <I18nextProvider i18n={i18n}>
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          {location.pathname === "/mobile-edit.html" ? <MobileStandaloneTiptapEditor memoId={memo.id} /> : (
            <EditorPane
              memo={memo} repository={repository} pluginHost={pluginHost} notebooks={[]}
              desktopFocusMode={false} onToggleDesktopFocusMode={noop} editorContentAlignment="start"
              mobileDefaultEditMemoId={null} onMobileDefaultEditConsumed={noop}
              isTrashView={false} isLoading={false} imageCompressionEnabled={false}
              onBackToList={noop} onSaved={done} onDeleted={done} onPermanentDeleted={done}
              onRestored={done} onSaveAsTemplate={done} onSyncRequested={done} onOpenExecutionCenter={noop}
              searchFocusToken={0} replaceFocusToken={0} aiAssistantOpenToken={0} saveAndSyncToken={0}
              readingProtectionToggleToken={0} editorModeToggleToken={0} outlineToggleToken={0}
              shortcutSettings={DEFAULT_SHORTCUT_SETTINGS}
            />
          )}
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </I18nextProvider>,
);
