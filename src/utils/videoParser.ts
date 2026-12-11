export type SocialVideoPlatform =
  | 'youtube'
  | 'facebook'
  | 'tiktok'
  | 'instagram'
  | 'vimeo'
  | 'direct';

export interface ParsedProductVideo {
  platform: SocialVideoPlatform;
  originalUrl: string;
  embedUrl: string;
  videoId?: string;
  title?: string;
  thumbnailUrl?: string;
}

const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'youtube-nocookie.com'];
const FACEBOOK_HOSTS = ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch'];
const TIKTOK_HOSTS = ['tiktok.com', 'www.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'];
const INSTAGRAM_HOSTS = ['instagram.com', 'www.instagram.com'];
const VIMEO_HOSTS = ['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'];

export function parseSocialVideoUrl(rawUrl: string, title?: string): ParsedProductVideo | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const cleanUrl = parsed.toString();

  // YouTube (watch, shorts, live, youtu.be)
  if (YOUTUBE_HOSTS.includes(host)) {
    let videoId: string | null = null;
    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] || null;
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/')[2] || null;
    } else if (parsed.pathname.startsWith('/embed/')) {
      videoId = parsed.pathname.split('/')[2] || null;
    } else if (parsed.pathname.startsWith('/live/')) {
      videoId = parsed.pathname.split('/')[2] || null;
    } else {
      videoId = parsed.searchParams.get('v');
    }

    if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return null;

    return {
      platform: 'youtube',
      originalUrl: cleanUrl,
      videoId,
      embedUrl: `https://www.youtube.com/embed/${videoId}`,
      thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      title,
    };
  }

  // Facebook & fb.watch
  if (FACEBOOK_HOSTS.includes(host)) {
    const encoded = encodeURIComponent(cleanUrl);
    const match = parsed.pathname.match(/\/(?:videos|reel|watch)\/?(\d+)?/);
    return {
      platform: 'facebook',
      originalUrl: cleanUrl,
      videoId: match?.[1] || undefined,
      embedUrl: `https://www.facebook.com/plugins/video.php?href=${encoded}&show_text=false`,
      title,
    };
  }

  // TikTok
  if (TIKTOK_HOSTS.includes(host)) {
    const match = parsed.pathname.match(/\/video\/(\d+)/);
    const videoId = match?.[1];
    return {
      platform: 'tiktok',
      originalUrl: cleanUrl,
      videoId,
      embedUrl: videoId ? `https://www.tiktok.com/embed/v2/${videoId}` : cleanUrl,
      title,
    };
  }

  // Instagram (Reels / Posts / TV)
  if (INSTAGRAM_HOSTS.includes(host)) {
    const match = parsed.pathname.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    if (!match) return null;
    const shortcode = match[2];
    const segment = match[1] === 'reels' ? 'reel' : match[1];
    return {
      platform: 'instagram',
      originalUrl: cleanUrl,
      videoId: shortcode,
      embedUrl: `https://www.instagram.com/${segment}/${shortcode}/embed`,
      title,
    };
  }

  // Vimeo
  if (VIMEO_HOSTS.includes(host)) {
    const match = parsed.pathname.match(/\/(?:video\/)?(\d+)/);
    const videoId = match?.[1];
    if (!videoId) return null;
    return {
      platform: 'vimeo',
      originalUrl: cleanUrl,
      videoId,
      embedUrl: `https://player.vimeo.com/video/${videoId}`,
      title,
    };
  }

  // Direct MP4 / WebM video hosted on CDN (Cloudinary / R2)
  if (/\.(mp4|webm|m3u8)(\?.*)?$/i.test(parsed.pathname)) {
    return {
      platform: 'direct',
      originalUrl: cleanUrl,
      embedUrl: cleanUrl,
      title,
    };
  }

  return null;
}
