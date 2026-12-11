import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSocialVideoUrl } from './videoParser';

test('parses YouTube, Facebook, TikTok, Instagram, and Vimeo product video URLs', () => {
  const yt = parseSocialVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(yt?.platform, 'youtube');
  assert.equal(yt?.videoId, 'dQw4w9WgXcQ');
  assert.equal(yt?.embedUrl, 'https://www.youtube.com/embed/dQw4w9WgXcQ');

  const ytShort = parseSocialVideoUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(ytShort?.platform, 'youtube');

  const fb = parseSocialVideoUrl('https://www.facebook.com/watch/?v=1234567890');
  assert.equal(fb?.platform, 'facebook');
  assert.ok(fb?.embedUrl.includes('facebook.com/plugins/video.php'));

  const tt = parseSocialVideoUrl('https://www.tiktok.com/@tinneys/video/7234567890123456789');
  assert.equal(tt?.platform, 'tiktok');
  assert.equal(tt?.videoId, '7234567890123456789');

  const ig = parseSocialVideoUrl('https://www.instagram.com/reel/CxYz123AbCd/');
  assert.equal(ig?.platform, 'instagram');
  assert.equal(ig?.embedUrl, 'https://www.instagram.com/reel/CxYz123AbCd/embed');

  const vm = parseSocialVideoUrl('https://vimeo.com/76979871');
  assert.equal(vm?.platform, 'vimeo');
  assert.equal(vm?.embedUrl, 'https://player.vimeo.com/video/76979871');
});

test('rejects unsafe javascript: or invalid URLs', () => {
  assert.equal(parseSocialVideoUrl('javascript:alert(1)'), null);
  assert.equal(parseSocialVideoUrl('https://example.com/unknown-page'), null);
});
