import { spawn } from "node:child_process";
import { mkdtemp, readdir, lstat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

export const SOCIAL_VIDEO_LIMIT = 95 * 1024 * 1024;
export function socialVideoSource(raw) {
  const url = new URL(String(raw || "").trim());
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw new Error("Use a public Instagram, Facebook or TikTok video link.");
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let platform, path;
  if (
    host === "instagram.com" &&
    /^\/(?:reel|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
  ) {
    platform = "instagram";
    path = url.pathname;
  } else if (
    ["tiktok.com", "m.tiktok.com"].includes(host) &&
    (/^\/@[A-Za-z0-9._-]+\/video\/\d+\/?$/.test(url.pathname) ||
      /^\/t\/[A-Za-z0-9_-]+\/?$/.test(url.pathname))
  ) {
    platform = "tiktok";
    path = url.pathname;
  } else if (
    ["vm.tiktok.com", "vt.tiktok.com"].includes(host) &&
    /^\/[A-Za-z0-9]+\/?$/.test(url.pathname)
  ) {
    platform = "tiktok";
    path = url.pathname;
  } else if (
    ["facebook.com", "m.facebook.com", "web.facebook.com"].includes(host) &&
    (/^\/share\/(?:v|r)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) ||
      /^\/(?:reel|watch)\/\d+\/?$/.test(url.pathname) ||
      /^\/[^/]+\/videos\/(?:[^/]+\/)?\d+\/?$/.test(url.pathname))
  ) {
    platform = "facebook";
    path = url.pathname;
  } else if (
    ["facebook.com", "m.facebook.com", "web.facebook.com"].includes(host) &&
    /^\/(?:watch\/|video\.php)$/.test(url.pathname) &&
    /^\d+$/.test(url.searchParams.get("v") || "")
  ) {
    platform = "facebook";
    path = `/watch/?v=${url.searchParams.get("v")}`;
  } else if (
    host === "fb.watch" &&
    /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
  ) {
    platform = "facebook";
    path = url.pathname;
  } else
    throw new Error(
      "Choose an individual public Instagram, Facebook or TikTok video.",
    );
  const canonical = `https://${host}${path}`;
  return {
    platform,
    url: canonical,
    key: createHash("sha256").update(canonical).digest("hex"),
  };
}
export const hostedSocialVideo = (post) =>
  post?.mediaType === "video" &&
  /^https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\/.+\.mp4(?:\?.*)?$/.test(
    String(post.mediaUrl || ""),
  );

export function downloaderArguments(source, directory) {
  return [
    "--ignore-config",
    "--no-plugin-dirs",
    "--no-cache-dir",
    "--no-playlist",
    "--no-warnings",
    "--no-progress",
    "--no-colors",
    "--use-extractors",
    "Instagram.*,TikTok.*,Facebook.*",
    "--max-filesize",
    "95M",
    "--max-downloads",
    "1",
    "--socket-timeout",
    "15",
    "--retries",
    "1",
    "--extractor-retries",
    "1",
    "--format",
    "best[ext=mp4]/best",
    "--output",
    join(directory, "video.%(ext)s"),
    "--",
    source.url,
  ];
}
async function executeDownload(args, directory) {
  const executable = fileURLToPath(
    new URL("../.social-video-bin/yt-dlp", import.meta.url),
  );
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
      env: { PATH: process.env.PATH || "/usr/bin:/bin", LANG: "C.UTF-8" },
    });
    let stderr = "",
      limitError = "";
    const kill = (reason) => {
      limitError = reason;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timeout = setTimeout(
      () => kill("The video import timed out."),
      120000,
    );
    let checking = false;
    const monitor = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        let bytes = 0;
        for (const name of await readdir(directory)) {
          const stat = await lstat(join(directory, name));
          if (stat.isFile()) bytes += stat.size;
        }
        if (bytes > SOCIAL_VIDEO_LIMIT)
          kill("The video exceeds the 95 MB import limit.");
      } catch {
      } finally {
        checking = false;
      }
    }, 500);
    const finish = (error, outcome) => {
      clearTimeout(timeout);
      clearInterval(monitor);
      error ? reject(error) : resolve(outcome);
    };
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-6000);
    });
    child.on("error", () =>
      finish(new Error("The video downloader is not available.")),
    );
    child.on("close", (code) => {
      if (limitError) return finish(new Error(limitError));
      // A mixed album can report photo-entry errors after successfully saving
      // a video. Validate the completed file below rather than discarding it.
      const error =
        code === 0
          ? ""
          : /private|login|log in|sign in|cookies|unavailable|not available|not found/i.test(
                stderr,
              )
            ? "The platform did not expose a public downloadable file."
            : "The post did not supply a downloadable video.";
      finish(null, { error });
    });
  });
}

export async function importSubmittedSocialVideo(
  raw,
  { musicianId, postId, upload, run = executeDownload },
) {
  const source = socialVideoSource(raw);
  const directory = await mkdtemp(join(tmpdir(), "tsc-social-video-"));
  try {
    const outcome = await run(
      downloaderArguments(source, directory),
      directory,
    );
    const files = (await readdir(directory)).filter((name) =>
      /^video\.(?:mp4|mov|webm|m4v)$/i.test(name),
    );
    if (files.length !== 1)
      throw new Error(
        outcome?.error || "The platform did not provide one playable video.",
      );
    const path = join(directory, files[0]);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size === 0 || stat.size > SOCIAL_VIDEO_LIMIT)
      throw new Error("The video is empty or exceeds the 95 MB import limit.");
    const saved = await upload(path, {
      resource_type: "video",
      format: "mp4",
      public_id: `musicians/${musicianId}/social/${source.platform}/${postId}-${source.key.slice(0, 16)}`,
      overwrite: false,
      timeout: 120000,
    });
    if (
      !saved?.secure_url ||
      !/^https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\//.test(
        saved.secure_url,
      )
    )
      throw new Error("The video could not be stored on TSC media hosting.");
    return {
      mediaUrl: saved.secure_url,
      thumbnailUrl: saved.secure_url
        .replace("/video/upload/", "/video/upload/so_0/")
        .replace(/\.[a-z0-9]+(?:\?.*)?$/i, ".jpg"),
      mediaType: "video",
      platform: source.platform,
      importedAt: new Date(),
      importStatus: "ready",
      importError: "",
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
