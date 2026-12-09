/// <reference types="vite/client" />
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { PublicSharePage } from "../../../apps/web/src/components/PublicSharePage";
import { ThemeProvider } from "../../../apps/web/src/components/ThemeProvider";
import { TooltipProvider } from "../../../apps/web/src/components/ui/tooltip";
import { zhCN } from "../../../apps/web/src/i18n/resources/zh-CN";
import "../../../apps/web/src/styles/globals.css";

const locale = i18next.createInstance();
await locale.init({
  lng: "zh-CN", fallbackLng: "zh-CN",
  resources: { "zh-CN": { translation: zhCN } },
  interpolation: { escapeValue: false },
});
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
createRoot(document.querySelector("#root")!).render(
  <I18nextProvider i18n={locale}>
    <ThemeProvider><TooltipProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/share/layout-fixture"]}>
          <Routes><Route path="/share/:token" element={<PublicSharePage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </TooltipProvider></ThemeProvider>
  </I18nextProvider>,
);
