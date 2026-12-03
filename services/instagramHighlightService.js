const sourceKey = value => String(value || '').match(/\/social\/instagram\/([A-Za-z0-9_-]+)(?:\.[a-z0-9]+)?(?:\?|$)/i)?.[1] || '';

const postCode = value => {
  try {
    const url = new URL(String(value || ''));
    return /(?:^|\.)instagram\.com$/.test(url.hostname) ? url.pathname.match(/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/)?.[1] || '' : '';
  } catch { return ''; }
};

const instagramMediaUrl = raw => {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) {
    throw new Error('Instagram returned an unsupported media host');
  }
  return url.href;
};

// Provider URLs expire. Copy the actual media to our host so public playback
// never needs an Instagram player, session, username or outbound profile link.
export async function buildInstagramHighlights(media, { musicianId, upload, existingPosts = [] }) {
  const posts = [];
  const reusedIds = new Set();
  const items = media.flatMap(item => item.media_type === 'CAROUSEL_ALBUM' && item.children?.data?.length
    ? item.children.data.map(child => ({ ...child, parentPermalink: item.permalink })) : [item]);
  const importItem = async item => {
    const isVideo = String(item.media_type).toUpperCase() === 'VIDEO';
    const source = item.media_url;
    // Instagram can omit files it cannot make available. Never substitute a
    // thumbnail for a video while claiming that the saved item is playable.
    if (!source) return null;
    const mediaUrl = instagramMediaUrl(source);
    if (!/^[A-Za-z0-9_-]+$/.test(String(item.id || ''))) throw new Error('Instagram returned an invalid media identifier');
    const id = String(item.id);
    const shortcode = postCode(item.permalink || item.parentPermalink);
    const previous = existingPosts.find(post => String(post.providerMediaId || sourceKey(post.mediaUrl)) === id ||
      (shortcode && (postCode(post.url) === shortcode || sourceKey(post.mediaUrl) === shortcode)));
    const reuseId = previous?._id && !reusedIds.has(String(previous._id));
    if (reuseId) reusedIds.add(String(previous._id));
    const saved = await upload(mediaUrl, {
      resource_type: isVideo ? 'video' : 'image',
      public_id: `musicians/${musicianId}/social/instagram/${id}`,
      // A provider media id identifies an immutable video. Reuse its hosted
      // copy on refresh or retry instead of downloading and encoding it again.
      overwrite: !isVideo,
      ...(isVideo ? { format: 'mp4', timeout: 120000 } : {}),
    });
    if (!saved?.secure_url) throw new Error(`Instagram ${isVideo ? 'video' : 'image'} could not be saved`);
    // A Cloudinary still from the saved video also stays on our media host.
    const thumbnailUrl = isVideo
      ? saved.secure_url.replace('/video/upload/', '/video/upload/so_0/').replace(/\.[a-z0-9]+(?:\?.*)?$/i, '.jpg')
      : saved.secure_url;
    const now = new Date();
    return {
      ...(reuseId ? { _id: previous._id } : {}),
      title: previous?.title || '', tag: previous?.tag || 'Performance highlight', url: previous?.url || '',
      providerMediaId: id,
      mediaUrl: saved.secure_url, thumbnailUrl,
      mediaType: isVideo ? 'video' : 'image', platform: 'instagram', visible: previous?.visible !== false,
      vetting: previous?.vetting || null,
      importedAt: now, moderationStatus: previous?.moderationStatus || (isVideo ? 'pending' : 'approved'), moderatedAt: previous?.moderatedAt || (isVideo ? null : now),
    };
  };
  // Video encoding can take seconds per clip. Bound concurrency while retaining
  // source order, so a feed refresh does not serialize every large upload.
  for (let offset = 0; offset < items.length; offset += 3) {
    posts.push(...(await Promise.all(items.slice(offset, offset + 3).map(importItem))).filter(Boolean));
  }
  if (media.length && !posts.length) throw new Error('Instagram returned no importable photos or videos. Reconnect Instagram or supply the original video file.');
  return posts;
}
