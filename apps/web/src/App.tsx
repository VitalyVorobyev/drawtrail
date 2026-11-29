import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { BrowserRouter, Link, Route, Routes } from "react-router";

import { ApiError } from "./api/errors";
import { t } from "./messages";
import { paths } from "./paths";
import { ProfileProvider } from "./profile/ProfileProvider";
import { AppShell } from "./shell/AppShell";
import { ExhibitionsPage, WorldsPage } from "./spaces/ComingSpace";
import { ImportProvider } from "./studio/import/ImportProvider";
import { StudioPage } from "./studio/StudioPage";
import { EmptyState } from "./ui/EmptyState";
import { Toaster } from "./ui/Toaster";
import { ArtworkViewer } from "./viewer/ArtworkViewer";

/** Server state lives in the query cache per view; nothing is stored durably in the browser. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // One home server, one family: data changes when someone here changes it.
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      },
    },
  });
}

function NotFound() {
  return (
    <EmptyState
      title={t("notFound.title")}
      action={
        <Link to={paths.studio} className="font-display font-semibold text-accent underline underline-offset-4">
          {t("notFound.action")}
        </Link>
      }
    />
  );
}

/** The routes, without a router around them, so tests can supply their own. */
export function AppRoutes() {
  return (
    <ProfileProvider>
      <ImportProvider>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<StudioPage />}>
              <Route path="works/:id" element={<ArtworkViewer />} />
            </Route>
            <Route path={paths.worlds} element={<WorldsPage />} />
            <Route path={paths.exhibitions} element={<ExhibitionsPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </ImportProvider>
    </ProfileProvider>
  );
}

export function Providers({ children, client }: { children: ReactNode; client?: QueryClient }) {
  const [ownClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={client ?? ownClient}>
      {children}
      <Toaster />
    </QueryClientProvider>
  );
}

export function App() {
  return (
    <Providers>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </Providers>
  );
}
