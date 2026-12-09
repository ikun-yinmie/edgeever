import React from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { PublicSharePage } from "../../../apps/web/src/components/PublicSharePage";
import { TooltipProvider } from "../../../apps/web/src/components/ui/tooltip";
import { enUS } from "../../../apps/web/src/i18n/resources/en-US";
import { zhCN } from "../../../apps/web/src/i18n/resources/zh-CN";
import { ja } from "../../../apps/web/src/i18n/resources/ja";
import "../../../apps/web/src/styles/globals.css";

const i18n = createInstance();
await i18n.init({ lng: new URLSearchParams(location.search).get("locale") || "en-US", resources: {
  "en-US": { translation: enUS }, "zh-CN": { translation: zhCN }, ja: { translation: ja },
}});
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
createRoot(document.getElementById("root")!).render(
  <I18nextProvider i18n={i18n}><QueryClientProvider client={client}><TooltipProvider>
    <MemoryRouter initialEntries={["/share/export-fixture"]}><Routes>
      <Route path="/share/:token" element={<PublicSharePage />} />
    </Routes></MemoryRouter>
  </TooltipProvider></QueryClientProvider></I18nextProvider>,
);
