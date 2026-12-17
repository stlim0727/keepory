import { useSyncExternalStore } from 'react';
import { isTikTokUrl } from './tiktok.ts';

export const PREVIEW_IMAGE_RETRY_MS = 60_000;
export const MAX_AUTOMATIC_PREVIEW_IMAGE_RETRIES = 1;
const failedImageUris = new Map<string, ReturnType<typeof setTimeout> | null>();
const automaticRetryCounts = new Map<string, number>();
const listeners = new Set<() => void>();
let failureVersion = 0;

function notify() {
  failureVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Record that a preview image URI failed to load (e.g. 403 Forbidden, 404, or expired CDN signature).
 * This prevents React Native <Image> from leaving a blank empty box occupying screen space (STASH-6P).
 */
export function markPreviewImageFailed(uri: string | null | undefined): void {
  if (!uri || failedImageUris.has(uri)) {
    return;
  }
  // Missing device files cannot recover without a new local preview. Retain
  // that failure so a working uploaded fallback is not replaced every minute.
  if (uri.startsWith('file://')) {
    failedImageUris.set(uri, null);
    notify();
    return;
  }
  // We cannot distinguish HTTP 404/expired URLs from transient transport
  // failures here. Allow one automatic retry, then retain the fallback until
  // a user refresh clears the record. This avoids a permanent URI repeatedly
  // mounting and flickering every minute.
  const attempts = (automaticRetryCounts.get(uri) ?? 0) + 1;
  automaticRetryCounts.set(uri, attempts);
  const retryable = attempts <= MAX_AUTOMATIC_PREVIEW_IMAGE_RETRIES;
  const timer = retryable
    ? setTimeout(() => expirePreviewImageFailure(uri), PREVIEW_IMAGE_RETRY_MS)
    : null;
  (timer as (ReturnType<typeof setTimeout> & { unref?: () => void }) | null)?.unref?.();
  failedImageUris.set(uri, timer);
  notify();
}

function expirePreviewImageFailure(uri: string): void {
  const timer = failedImageUris.get(uri);
  if (!timer) return;
  failedImageUris.delete(uri);
  notify();
}

/**
 * Check if a preview image URI is known to have failed loading.
 */
export function isPreviewImageFailed(uri: string | null | undefined): boolean {
  if (!uri) {
    return false;
  }
  return failedImageUris.has(uri);
}

/**
 * Clear the failure record for a URI (e.g. when the user explicitly requests preview refresh).
 */
export function clearPreviewImageFailed(uri: string | null | undefined): void {
  if (!uri || !failedImageUris.has(uri)) {
    return;
  }
  const timer = failedImageUris.get(uri);
  if (timer) clearTimeout(timer);
  failedImageUris.delete(uri);
  automaticRetryCounts.delete(uri);
  notify();
}

/**
 * Record a decoded image load. A URI that later fails should get its one
 * automatic retry again: a successful load proves the previous failure was
 * transient rather than a permanently broken URL.
 */
export function markPreviewImageLoaded(uri: string | null | undefined): void {
  if (!uri || !automaticRetryCounts.has(uri)) {
    return;
  }
  automaticRetryCounts.delete(uri);
}

/** Prefer the local copy, but retain a usable uploaded image after local failure. */
export function selectPreviewImageUri(
  localUri: string | null | undefined,
  remoteUri: string | null | undefined,
): string | null {
  return [localUri, remoteUri].find((uri) => uri && !isPreviewImageFailed(uri)) ?? null;
}

type PreviewImageLoadEvent = {
  source?: { width: number; height: number };
};

/**
 * Check if an image decoded with non-zero dimensions.
 *
 * Keepory's react-native-web patch makes its ImageLoader match the native
 * event shape, preserving the original request's decoded dimensions instead
 * of forwarding a browser event whose target has already been cleared.
 */
export function didPreviewImageLoad(event: PreviewImageLoadEvent | undefined): boolean {
  return Boolean(event?.source && event.source.width > 0 && event.source.height > 0);
}

export function subscribePreviewImageFailures(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

export function getPreviewImageFailuresVersion(): number {
  return failureVersion;
}

/**
 * React hook to reactively track whether a specific preview URI has failed.
 */
export function useIsPreviewImageFailed(uri: string | null | undefined): boolean {
  return useSyncExternalStore(
    subscribePreviewImageFailures,
    () => isPreviewImageFailed(uri),
    () => isPreviewImageFailed(uri),
  );
}

/**
 * React hook to re-render a component when any preview image failure occurs.
 */
export function usePreviewImageFailuresVersion(): number {
  return useSyncExternalStore(
    subscribePreviewImageFailures,
    getPreviewImageFailuresVersion,
    getPreviewImageFailuresVersion,
  );
}

export function resetPreviewImageFailuresForTest(): void {
  for (const timer of failedImageUris.values()) {
    if (timer) clearTimeout(timer);
  }
  failedImageUris.clear();
  automaticRetryCounts.clear();
  listeners.clear();
  failureVersion = 0;
}

function parseAmzDateMs(raw: string | null): number | null {
  if (!raw) return null;
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
}

/**
 * Returns true if `uri` carries a signed CDN expiration parameter (`x-expires`,
 * `Expires`, `X-Amz-Date` + `X-Amz-Expires`, or Meta `oe`) that is already in
 * the past at `nowMs`.
 */
export function isExpiredSignedImageUrl(
  uri: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!uri) return false;
  try {
    const parsed = new URL(uri);
    const params = parsed.searchParams;
    const xExpires = params.get('x-expires') ?? params.get('Expires') ?? params.get('expires');
    if (xExpires && /^\d{10,}$/.test(xExpires)) {
      return Number(xExpires) * 1000 <= nowMs;
    }
    const amzDateMs = parseAmzDateMs(params.get('X-Amz-Date'));
    const amzExpires = params.get('X-Amz-Expires');
    if (amzDateMs !== null && amzExpires && /^\d+$/.test(amzExpires)) {
      return amzDateMs + Number(amzExpires) * 1000 <= nowMs;
    }
    const oe = params.get('oe');
    if (oe && /^[0-9a-fA-F]{8}$/.test(oe)) {
      const expiresSec = Number.parseInt(oe, 16);
      if (expiresSec >= 1_000_000_000) {
        return expiresSec * 1000 <= nowMs;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Returns true when a failed preview image load on a URL bookmark should
 * automatically re-fetch fresh metadata (e.g. TikTok or other expiring signed
 * CDN thumbnails), rather than permanently hiding the thumbnail.
 */
export function shouldAutoRefreshPreviewImage(
  bookmark: { url?: string | null; content_type?: string | null; preview_image_url?: string | null } | null | undefined,
  failedUri: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!bookmark?.url || bookmark.content_type === 'image') {
    return false;
  }
  if (!failedUri || failedUri !== bookmark.preview_image_url) {
    return false;
  }
  return isTikTokUrl(bookmark.url) || isExpiredSignedImageUrl(failedUri, nowMs);
}
