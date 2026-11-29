import { QueryClient } from "@tanstack/react-query";

/** Kept outside the persisted workspace client, including when panels share keys. */
export const createMobileSettingsQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: { gcTime: 0, staleTime: 0, retry: false },
    mutations: { retry: false },
  },
});

export const clearMobileSettingsQueryClient = (cache: QueryClient) => {
  void cache.cancelQueries();
  cache.clear();
};
