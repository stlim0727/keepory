import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

import {
  PREVIEW_IMAGE_RETRY_MS,
  MAX_AUTOMATIC_PREVIEW_IMAGE_RETRIES,
  selectPreviewImageUri,
  clearPreviewImageFailed,
  didPreviewImageLoad,
  getPreviewImageFailuresVersion,
  isExpiredSignedImageUrl,
  isPreviewImageFailed,
  markPreviewImageFailed,
  markPreviewImageLoaded,
  resetPreviewImageFailuresForTest,
  shouldAutoRefreshPreviewImage,
  subscribePreviewImageFailures,
} from './preview-image-cache.ts';

beforeEach(() => {
  resetPreviewImageFailuresForTest();
});

test('markPreviewImageFailed records failed URIs and notifies subscribers', () => {
  let notified = 0;
  const unsubscribe = subscribePreviewImageFailures(() => {
    notified += 1;
  });

  assert.equal(isPreviewImageFailed('https://example.com/img1.jpg'), false);
  assert.equal(getPreviewImageFailuresVersion(), 0);

  markPreviewImageFailed('https://example.com/img1.jpg');
  assert.equal(isPreviewImageFailed('https://example.com/img1.jpg'), true);
  assert.equal(notified, 1);
  assert.equal(getPreviewImageFailuresVersion(), 1);

  // Duplicate mark should no-op and not re-notify
  markPreviewImageFailed('https://example.com/img1.jpg');
  assert.equal(notified, 1);
  assert.equal(getPreviewImageFailuresVersion(), 1);

  // Null/empty URIs are ignored
  markPreviewImageFailed(null);
  markPreviewImageFailed(undefined);
  markPreviewImageFailed('');
  assert.equal(notified, 1);

  unsubscribe();
});

test('clearPreviewImageFailed removes failed URIs and notifies subscribers', () => {
  markPreviewImageFailed('https://example.com/img2.jpg');
  assert.equal(isPreviewImageFailed('https://example.com/img2.jpg'), true);

  let notified = 0;
  const unsubscribe = subscribePreviewImageFailures(() => {
    notified += 1;
  });

  clearPreviewImageFailed('https://example.com/img2.jpg');
  assert.equal(isPreviewImageFailed('https://example.com/img2.jpg'), false);
  assert.equal(notified, 1);

  // Clearing non-existent URI no-ops
  clearPreviewImageFailed('https://example.com/img2.jpg');
  assert.equal(notified, 1);

  unsubscribe();
});

test('didPreviewImageLoad validates native dimensions', () => {
  assert.equal(didPreviewImageLoad({ source: { width: 100, height: 100 } }), true);
  assert.equal(didPreviewImageLoad({ source: { width: 0, height: 100 } }), false);
  assert.equal(didPreviewImageLoad({ source: { width: 100, height: 0 } }), false);
  assert.equal(didPreviewImageLoad({ source: { width: 0, height: 0 } }), false);
  assert.equal(didPreviewImageLoad({}), false);
  assert.equal(didPreviewImageLoad(undefined), false);
});

test('failed local image falls through to its uploaded copy', () => {
  const local = 'file:///missing.jpg';
  const remote = 'https://example.com/upload.jpg';
  assert.equal(selectPreviewImageUri(local, remote), local);
  markPreviewImageFailed(local);
  assert.equal(selectPreviewImageUri(local, remote), remote);
  markPreviewImageFailed(remote);
  assert.equal(selectPreviewImageUri(local, remote), null);
  assert.equal(selectPreviewImageUri(null, null), null);
});

test('missing local images stay failed while an uploaded fallback is available', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const local = 'file:///missing.jpg';
  const remote = 'https://example.com/upload.jpg';
  markPreviewImageFailed(local);
  t.mock.timers.tick(PREVIEW_IMAGE_RETRY_MS);
  assert.equal(isPreviewImageFailed(local), true);
  assert.equal(selectPreviewImageUri(local, remote), remote);
});

test('temporary failures expire and notify mounted previews to retry', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const uri = 'https://example.com/transient.jpg';
  markPreviewImageFailed(uri);
  let notified = 0;
  const unsubscribe = subscribePreviewImageFailures(() => notified++);
  t.mock.timers.tick(PREVIEW_IMAGE_RETRY_MS - 1);
  assert.equal(isPreviewImageFailed(uri), true);
  t.mock.timers.tick(1);
  assert.equal(isPreviewImageFailed(uri), false);
  assert.equal(selectPreviewImageUri(null, uri), uri);
  assert.equal(notified, 1);
  unsubscribe();
});

test('remote preview retries automatically once, then remains failed until explicitly cleared', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const uri = 'https://example.com/permanently-missing.jpg';
  markPreviewImageFailed(uri);
  t.mock.timers.tick(PREVIEW_IMAGE_RETRY_MS);
  assert.equal(isPreviewImageFailed(uri), false);

  // The attempted reload fails again. It must not schedule another timer.
  markPreviewImageFailed(uri);
  t.mock.timers.tick(PREVIEW_IMAGE_RETRY_MS * 2);
  assert.equal(MAX_AUTOMATIC_PREVIEW_IMAGE_RETRIES, 1);
  assert.equal(isPreviewImageFailed(uri), true);

  clearPreviewImageFailed(uri);
  assert.equal(isPreviewImageFailed(uri), false);
});

test('a successful decoded load restores the automatic retry budget', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const uri = 'https://example.com/intermittent.jpg';
  markPreviewImageFailed(uri);
  t.mock.timers.tick(PREVIEW_IMAGE_RETRY_MS);
  assert.equal(isPreviewImageFailed(uri), false);

  // The retry decoded successfully. A later transient failure should be able
  // to schedule one more automatic retry instead of becoming permanent.
  markPreviewImageLoaded(uri);
  markPreviewImageFailed(uri);
  t.mock.timers.tick(PREVIEW_IMAGE_RETRY_MS);
  assert.equal(isPreviewImageFailed(uri), false);
});

test('isExpiredSignedImageUrl detects expired TikTok, S3, and Meta CDN signatures', () => {
  const nowMs = Date.UTC(2026, 11, 17, 8, 0, 0);
  const pastSec = Math.floor((nowMs - 60_000) / 1000);
  const futureSec = Math.floor((nowMs + 60_000) / 1000);

  assert.equal(
    isExpiredSignedImageUrl(`https://p16-sign.tiktokcdn-us.com/thumb.jpg?x-expires=${pastSec}&x-signature=abc`, nowMs),
    true,
  );
  assert.equal(
    isExpiredSignedImageUrl(`https://p16-sign.tiktokcdn-us.com/thumb.jpg?x-expires=${futureSec}&x-signature=abc`, nowMs),
    false,
  );
  assert.equal(
    isExpiredSignedImageUrl(`https://cdn.example.com/a.jpg?X-Amz-Date=20261217T070000Z&X-Amz-Expires=60`, nowMs),
    true,
  );
  assert.equal(
    isExpiredSignedImageUrl(`https://scontent.cdninstagram.com/v/t51.jpg?oe=${pastSec.toString(16)}`, nowMs),
    true,
  );
  assert.equal(isExpiredSignedImageUrl('https://example.com/plain.jpg', nowMs), false);
});

test('shouldAutoRefreshPreviewImage targets TikTok and expired signed URLs, not image bookmarks or plain 404s', () => {
  const nowMs = Date.UTC(2026, 11, 17, 8, 0, 0);
  const pastSec = Math.floor((nowMs - 60_000) / 1000);
  const tikTokThumb = 'https://p16-sign.tiktokcdn-us.com/thumb.jpg';

  assert.equal(
    shouldAutoRefreshPreviewImage(
      { url: 'https://vt.tiktok.com/ZSJ1234/', content_type: 'url', preview_image_url: tikTokThumb },
      tikTokThumb,
      nowMs,
    ),
    true,
  );
  assert.equal(
    shouldAutoRefreshPreviewImage(
      {
        url: 'https://www.instagram.com/p/abc/',
        content_type: 'url',
        preview_image_url: `https://scontent.cdninstagram.com/v/a.jpg?oe=${pastSec.toString(16)}`,
      },
      `https://scontent.cdninstagram.com/v/a.jpg?oe=${pastSec.toString(16)}`,
      nowMs,
    ),
    true,
  );
  assert.equal(
    shouldAutoRefreshPreviewImage(
      { url: 'https://example.com/post', content_type: 'url', preview_image_url: 'https://example.com/404.jpg' },
      'https://example.com/404.jpg',
      nowMs,
    ),
    false,
  );
  assert.equal(
    shouldAutoRefreshPreviewImage(
      { url: 'https://vt.tiktok.com/ZSJ1234/', content_type: 'image', preview_image_url: tikTokThumb },
      tikTokThumb,
      nowMs,
    ),
    false,
  );
});
