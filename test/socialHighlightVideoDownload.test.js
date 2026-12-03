import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, access, symlink } from "node:fs/promises";
import { join } from "node:path";
import {
  socialVideoSource,
  downloaderArguments,
  importSubmittedSocialVideo,
} from "../services/socialHighlightVideoDownload.js";
import {
  eligibleSocialHighlight,
  mergeSocialHighlightSubmissions,
  socialHighlightMatch,
} from "../services/socialHighlightSubmission.js";
const url = "https://www.instagram.com/reel/example/?tracking=ignored";
const hosted = "https://res.cloudinary.com/tsc/video/upload/v1/clip.mp4";
test("accepts individual public social video links and strips tracking", () => {
  for (const [url, platform] of [
    ["https://www.instagram.com/reel/ABC/", "instagram"],
    ["https://www.tiktok.com/@artist/video/123", "tiktok"],
    ["https://vm.tiktok.com/ABC/", "tiktok"],
    ["https://www.tiktok.com/t/ABC/", "tiktok"],
    ["https://www.facebook.com/reel/123", "facebook"],
    ["https://www.facebook.com/artist/videos/123/", "facebook"],
    ["https://fb.watch/ABC/", "facebook"],
    ["https://www.facebook.com/watch/?v=123", "facebook"],
    ["https://www.facebook.com/share/v/ABC/", "facebook"],
  ])
    assert.equal(socialVideoSource(url).platform, platform);
  assert.equal(
    socialVideoSource(url).url,
    "https://instagram.com/reel/example/",
  );
  for (const url of [
    "file:///etc/passwd",
    "https://127.0.0.1/video",
    "https://instagram.com.evil.com/reel/a",
    "https://user:pass@instagram.com/reel/a",
    "https://instagram.com/artist/",
    "http://tiktok.com/@artist/video/123",
    "https://facebook.com/artist",
  ])
    assert.throws(() => socialVideoSource(url));
});
test("download arguments disable user configs/plugins/playlists and never borrow browser credentials", () => {
  const args = downloaderArguments(socialVideoSource(url), "/tmp/testing");
  assert.ok(args.includes("--ignore-config"));
  assert.ok(args.includes("--no-plugin-dirs"));
  assert.ok(args.includes("--no-playlist"));
  assert.ok(args.includes("--max-filesize"));
  assert.ok(
    !args.some((v) =>
      /cookies|proxy|password|exec|no-check-certificates/.test(v),
    ),
  );
  assert.deepEqual(args.slice(-2), [
    "--",
    "https://instagram.com/reel/example/",
  ]);
});
test("stores a downloaded video on our host and cleans temporary files on success", async () => {
  let folder;
  const saved = await importSubmittedSocialVideo(url, {
    musicianId: "m",
    postId: "p",
    run: async (args, dir) => {
      folder = dir;
      await writeFile(join(dir, "video.mp4"), "test video");
    },
    upload: async (path, options) => {
      assert.equal(options.resource_type, "video");
      assert.equal(options.overwrite, false);
      assert.ok(
        options.public_id.startsWith("musicians/m/social/instagram/p-"),
      );
      return { secure_url: hosted };
    },
  });
  assert.equal(saved.mediaType, "video");
  assert.equal(saved.importStatus, "ready");
  assert.equal(
    saved.thumbnailUrl,
    "https://res.cloudinary.com/tsc/video/upload/so_0/v1/clip.jpg",
  );
  assert.ok(!("url" in saved));
  await assert.rejects(access(folder));
});
test("failed extraction or upload cleans temporary files without publishing anything", async () => {
  let folder;
  await assert.rejects(
    importSubmittedSocialVideo(url, {
      musicianId: "m",
      postId: "p",
      run: async (args, dir) => {
        folder = dir;
        throw Error("Login required");
      },
      upload: () => assert.fail("must not upload"),
    }),
    /Login required/,
  );
  await assert.rejects(access(folder));
  await assert.rejects(
    importSubmittedSocialVideo(url, {
      musicianId: "m",
      postId: "p",
      run: async (args, dir) => writeFile(join(dir, "video.mp4"), "video"),
      upload: async () => ({ secure_url: "https://instagram.com/profile/" }),
    }),
    /TSC media hosting/,
  );
});
test("refuses a symbolic link supplied instead of an actual downloaded video", async () => {
  await assert.rejects(
    importSubmittedSocialVideo(url, {
      musicianId: "m",
      postId: "p",
      run: async (args, dir) => symlink("/etc/hosts", join(dir, "video.mp4")),
      upload: () => assert.fail("must not upload"),
    }),
    /empty or exceeds/,
  );
});
test("profile edits keep imported media, review status and identity despite stale browser fields", () => {
  const prior = {
    _id: "same",
    url,
    mediaUrl: hosted,
    mediaType: "video",
    importStatus: "ready",
    moderationStatus: "approved",
    visible: true,
  };
  const [saved] = mergeSocialHighlightSubmissions(
    [
      {
        _id: "same",
        url,
        mediaUrl: "",
        moderationStatus: "pending",
        visible: false,
        title: "Edited",
      },
    ],
    [prior],
  );
  assert.equal(saved._id, "same");
  assert.equal(saved.mediaUrl, hosted);
  assert.equal(saved.moderationStatus, "approved");
  assert.equal(saved.visible, false);
  const [changed] = mergeSocialHighlightSubmissions(
    [{ _id: "same", url: "https://instagram.com/reel/other/" }],
    [prior],
  );
  assert.equal(changed._id, "same");
  assert.equal(changed.mediaUrl, "");
  assert.equal(changed.moderationStatus, "pending");
  assert.equal(changed.importStatus, "");
});
test("queue skips hidden, rejected, already imported or unsupported media; writes check source identity", () => {
  const post = { _id: "a", url, visible: true, moderationStatus: "approved" };
  assert.equal(eligibleSocialHighlight(post), true);
  for (const change of [
    { visible: false },
    { moderationStatus: "rejected" },
    { url: "https://example.com/video.mp4" },
    { mediaType: "video", mediaUrl: hosted },
  ])
    assert.equal(eligibleSocialHighlight({ ...post, ...change }), false);
  const match = socialHighlightMatch("a", url);
  assert.equal(match["post._id"], "a");
  assert.equal(match["post.url"], url);
  assert.deepEqual(match["post.visible"], { $ne: false });
  assert.deepEqual(match["post.moderationStatus"], { $ne: "rejected" });
});
test("keeps a completed video from a mixed album despite errors for its photo entries", async () => {
  const saved = await importSubmittedSocialVideo(url, {
    musicianId: "m",
    postId: "p",
    run: async (args, dir) => {
      assert.ok(args.includes("--max-downloads"));
      await writeFile(join(dir, "video.mp4"), "completed video");
      return { error: "A photo entry has no video formats" };
    },
    upload: async () => ({ secure_url: hosted }),
  });
  assert.equal(saved.importStatus, "ready");
  await assert.rejects(
    importSubmittedSocialVideo(url, {
      musicianId: "m",
      postId: "p",
      run: async () => ({ error: "This post has no videos" }),
      upload: () => assert.fail("no complete video"),
    }),
    /no videos/,
  );
});

test("a stale profile form cannot re-enable a highlight hidden during review", () => {
  const [post] = mergeSocialHighlightSubmissions(
    [{ _id: "same", url, visible: true }],
    [
      {
        _id: "same",
        url,
        visible: false,
        moderationStatus: "approved",
        mediaUrl: hosted,
        mediaType: "video",
      },
    ],
  );
  assert.equal(post.visible, false);
  assert.equal(post.mediaUrl, hosted);
});

test("tracking-only URL edits keep the approved clip instead of restarting review", () => {
  const [post] = mergeSocialHighlightSubmissions(
    [
      {
        _id: "same",
        url: "https://www.instagram.com/reel/example/?new_tracking=1",
      },
    ],
    [
      {
        _id: "same",
        url,
        mediaType: "video",
        mediaUrl: hosted,
        moderationStatus: "approved",
      },
    ],
  );
  assert.equal(post.mediaUrl, hosted);
  assert.equal(post.moderationStatus, "approved");
});
