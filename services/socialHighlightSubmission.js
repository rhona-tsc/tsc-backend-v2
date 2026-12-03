import {
  hostedSocialVideo,
  socialVideoSource,
} from "./socialHighlightVideoDownload.js";
const text = (value) => String(value || "").trim();
const plain = (value) => (value?.toObject ? value.toObject() : value);
export function mergeSocialHighlightSubmissions(submitted, previous = []) {
  const old = previous.map(plain),
    used = new Set();
  return (Array.isArray(submitted) ? submitted : []).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const url = text(item.url);
    const previousId = text(item._id);
    const prior =
      old.find(
        (post) =>
          previousId &&
          String(post._id) === previousId &&
          !used.has(String(post._id)),
      ) ||
      old.find(
        (post) => url && post.url === url && !used.has(String(post._id)),
      );
    let unchanged = prior && text(prior.url) === url;
    if (prior && !unchanged) {
      try {
        unchanged =
          socialVideoSource(prior.url).key === socialVideoSource(url).key;
      } catch {}
    }
    if (prior) used.add(String(prior._id));
    // Keep server imports and review decisions when an old browser form is saved.
    // Changing the source always creates a fresh review/import, using the same row.
    const row = {
      ...(unchanged ? prior : {}),
      ...(prior ? { _id: prior._id } : {}),
      url,
      title: text(item.title),
      tag: text(item.tag || item.title).slice(0, 60),
      visible: prior?.visible !== false && item.visible !== false,
    };
    if (!unchanged)
      Object.assign(row, {
        mediaUrl: "",
        thumbnailUrl: "",
        mediaType: "unknown",
        platform: "",
        providerMediaId: "",
        importStatus: "",
        importError: "",
        importedAt: null,
        vetting: null,
        moderationStatus: "pending",
        moderatedAt: null,
      });
    return url || row.mediaUrl || row.thumbnailUrl ? [row] : [];
  });
}
export function eligibleSocialHighlight(post) {
  if (
    !post?._id ||
    !post.url ||
    post.visible === false ||
    post.moderationStatus === "rejected" ||
    hostedSocialVideo(post)
  )
    return false;
  try {
    socialVideoSource(post.url);
    return true;
  } catch {
    return false;
  }
}
export const socialHighlightMatch = (postId, sourceUrl) => ({
  "post._id": postId,
  "post.url": sourceUrl,
  "post.visible": { $ne: false },
  "post.moderationStatus": { $ne: "rejected" },
});
