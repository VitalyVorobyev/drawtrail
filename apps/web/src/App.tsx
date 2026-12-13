import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";

import { ApiError } from "./api/errors";
import { OutboxProvider } from "./outbox/OutboxProvider";
import { paths } from "./paths";
import { ProfileProvider } from "./profile/ProfileProvider";
import { AppShell } from "./shell/AppShell";
import { SetupPage } from "./shell/SetupPage";
import { ImportProvider } from "./studio/import/ImportProvider";
import { StudioPage } from "./studio/StudioPage";
import { TrashPage } from "./studio/TrashPage";
import { TagsPage } from "./tags/TagsPage";
import { Toaster } from "./ui/Toaster";
import { ArtworkViewer } from "./viewer/ArtworkViewer";

/**
 * Server state lives in the query cache per view. What the browser keeps: pictures waiting to be
 * sent (the outbox), the last list of profiles, and this device's preferences.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // The server is at home, often on this very machine: "no internet" says nothing about reaching it.
      mutations: { networkMode: "always" },
      queries: {
        networkMode: "always",
        // One home server, one family: data changes when someone here changes it.
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      },
    },
  });
}

/** The routes, without a router around them, so tests can supply their own. */
export function AppRoutes() {
  return (
    <ProfileProvider>
      <OutboxProvider>
        <ImportProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/" element={<StudioPage />}>
                <Route path="works/:id" element={<ArtworkViewer />} />
              </Route>
              <Route path={paths.trash} element={<TrashPage />} />
              <Route path={paths.tags} element={<TagsPage />} />
              <Route path={paths.setup} element={<SetupPage />} />
              {/* The app is the Studio for now: any other address leads back to it. */}
              <Route path="*" element={<Navigate to={paths.studio} replace />} />
            </Route>
          </Routes>
        </ImportProvider>
      </OutboxProvider>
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
