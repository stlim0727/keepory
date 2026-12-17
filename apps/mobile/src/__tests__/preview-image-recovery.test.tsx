import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import type { Bookmark, MetadataStatus } from "@/domain/types";

const mockEnrichBookmark = jest.fn<
  Promise<{ patch: Partial<Bookmark>; metadata_status: MetadataStatus }>,
  [Bookmark, unknown?]
>(async () => ({ patch: {}, metadata_status: "complete" }));
const SYNCED_ID = "7e64cf1e-0000-4000-8000-000000000001";

jest.mock("@/storage/repository", () =>
  require("./helpers/fake-repository").createFakeRepositoryModule(),
);
jest.mock("@/supabase/auth-provider", () => ({
  useSupabaseAuth: () => ({
    status: "not_configured",
    session: null,
    userId: null,
    message: "not configured",
    ensureAnonymousSession: async () => null,
  }),
  SupabaseAuthProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/domain/enrichment", () => ({
  ...jest.requireActual("@/domain/enrichment"),
  enrichBookmark: (bookmark: Bookmark, fetcher?: unknown) =>
    mockEnrichBookmark(bookmark, fetcher),
}));

import { BookmarksProvider, useBookmarks } from "@/store/bookmarks";
import {
  makeStoredBookmark,
  type FakeRepositoryModule,
} from "./helpers/fake-repository";

const fakeRepo = jest.requireMock(
  "@/storage/repository",
) as FakeRepositoryModule;

function wrapper({ children }: { children: ReactNode }) {
  return <BookmarksProvider>{children}</BookmarksProvider>;
}

async function renderStore() {
  const utils = await renderHook(() => useBookmarks(), { wrapper });
  await waitFor(() => expect(utils.result.current.isLoading).toBe(false));
  return utils;
}

beforeEach(() => {
  mockEnrichBookmark.mockReset();
  mockEnrichBookmark.mockResolvedValue({
    patch: {},
    metadata_status: "complete",
  });
  fakeRepo.__reset();
});

test("recoverExpiredPreviewImage refreshes a failed TikTok thumbnail locally without bumping updated_at or queuing sync (STASH-8F)", async () => {
  const id = SYNCED_ID;
  const expiredThumb = "https://p16-sign.tiktokcdn-us.com/expired.jpg?x-expires=1700000000";
  const freshThumb = "https://p16-sign.tiktokcdn-us.com/fresh.jpg?x-expires=1900000000";
  const originalUpdatedAt = "2026-12-07T03:12:18.851Z";
  fakeRepo.__reset([
    makeStoredBookmark({
      id,
      url: "https://vt.tiktok.com/ZSJ1234/",
      title: "Cool TikTok",
      title_is_derived: false,
      preview_image_url: expiredThumb,
      updated_at: originalUpdatedAt,
    }),
  ]);
  mockEnrichBookmark.mockResolvedValueOnce({
    patch: {
      preview_image_url: freshThumb,
    },
    metadata_status: "complete",
  });
  const { result } = await renderStore();

  await act(async () => {
    await result.current.recoverExpiredPreviewImage(id, expiredThumb);
  });

  await waitFor(() =>
    expect(result.current.getBookmark(id)).toMatchObject({
      preview_image_url: freshThumb,
      updated_at: originalUpdatedAt,
      sync_status: "synced",
    }),
  );
  expect(result.current.queue).toHaveLength(0);

  // A second call for the same failed URI is deduplicated in this session.
  await act(async () => {
    await result.current.recoverExpiredPreviewImage(id, expiredThumb);
  });
  expect(mockEnrichBookmark).toHaveBeenCalledTimes(1);
});
