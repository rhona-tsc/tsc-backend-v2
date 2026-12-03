import { randomUUID } from "node:crypto";
import musicianModel from "../models/musicianModel.js";
import jobs from "../models/socialHighlightImportModel.js";
import cloudinary from "../config/cloudinary.js";
import {
  importSubmittedSocialVideo,
  socialVideoSource,
} from "./socialHighlightVideoDownload.js";

import {
  eligibleSocialHighlight,
  socialHighlightMatch,
} from "./socialHighlightSubmission.js";
async function markPost(musicianId, postId, sourceUrl, fields) {
  return musicianModel.updateOne(
    {
      _id: musicianId,
      socialHighlightPostLinks: {
        $elemMatch: {
          _id: postId,
          url: sourceUrl,
          visible: { $ne: false },
          moderationStatus: { $ne: "rejected" },
        },
      },
    },
    {
      $set: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [
          `socialHighlightPostLinks.$[post].${key}`,
          value,
        ]),
      ),
    },
    { arrayFilters: [socialHighlightMatch(postId, sourceUrl)] },
  );
}
export async function enqueueSocialHighlight(
  musicianId,
  post,
  { retry = false } = {},
) {
  if (!eligibleSocialHighlight(post)) return null;
  const source = socialVideoSource(post.url);
  const identity = { musicianId, postId: post._id, sourceKey: source.key };
  let job = await jobs.findOne(identity);
  if (!job) {
    try {
      job = await jobs.create({
        ...identity,
        sourceUrl: post.url,
        status: "queued",
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      job = await jobs.findOne(identity);
    }
  }
  if (
    (retry && job.status === "needs_file") ||
    ["ready", "superseded"].includes(job.status) ||
    (job.sourceUrl !== post.url && job.status !== "processing")
  ) {
    // A restored/edited source may reuse a previous job identity after its
    // media fields were cleared. Queue it again without creating a duplicate.
    job =
      (await jobs.findOneAndUpdate(
        { _id: job._id, status: job.status },
        {
          $set: {
            sourceUrl: post.url,
            status: "queued",
            lastError: "",
            leaseUntil: null,
            leaseId: null,
            finishedAt: null,
          },
        },
        { new: true },
      )) || job;
  }
  if (job.status === "queued" && post.importStatus !== "queued")
    await markPost(musicianId, post._id, post.url, {
      importStatus: "queued",
      importError: "",
    });
  return job;
}
export async function discoverSocialHighlightImports() {
  const profiles = await musicianModel
    .find({
      "socialHighlightPostLinks.url":
        /^https:\/\/(?:www\.)?(?:instagram\.com|(?:m\.|web\.)?facebook\.com|fb\.watch|(?:vm\.|vt\.|m\.)?tiktok\.com)\//i,
      profileDeletedAt: null,
      privateTestProfile: { $ne: true },
    })
    .select("socialHighlightPostLinks")
    .lean()
    .cursor();
  let queued = 0;
  for await (const profile of profiles)
    for (const post of profile.socialHighlightPostLinks || []) {
      const job = await enqueueSocialHighlight(profile._id, post);
      if (job?.status === "queued") queued++;
    }
  return queued;
}
export async function processSocialHighlightImport(
  job,
  { importVideo = importSubmittedSocialVideo } = {},
) {
  const profile = await musicianModel
    .findById(job.musicianId)
    .select("socialHighlightPostLinks profileDeletedAt privateTestProfile")
    .lean();
  const post = profile?.socialHighlightPostLinks?.find(
    (post) =>
      String(post._id) === String(job.postId) && post.url === job.sourceUrl,
  );
  if (
    !post ||
    profile.profileDeletedAt ||
    profile.privateTestProfile ||
    !eligibleSocialHighlight(post)
  ) {
    await jobs.updateOne(
      { _id: job._id, leaseId: job.leaseId },
      { $set: { status: "superseded", finishedAt: new Date() } },
    );
    return;
  }
  await markPost(job.musicianId, post._id, post.url, {
    importStatus: "processing",
    importError: "",
  });
  try {
    const saved = await importVideo(post.url, {
      musicianId: String(profile._id),
      postId: String(post._id),
      upload: (path, options) => cloudinary.uploader.upload(path, options),
    });
    const stillOwned = await jobs.exists({
      _id: job._id,
      status: "processing",
      leaseId: job.leaseId,
    });
    if (!stillOwned) return;
    const result = await markPost(job.musicianId, post._id, post.url, saved);
    await jobs.updateOne(
      { _id: job._id, leaseId: job.leaseId },
      {
        $set: {
          status: result.modifiedCount ? "ready" : "superseded",
          finishedAt: new Date(),
          lastError: "",
        },
      },
    );
  } catch (error) {
    const nextStep =
      socialVideoSource(post.url).platform === "instagram"
        ? "Supply the original file or connect Instagram to import it."
        : "Supply the original video file to import it.";
    const message = `${error.message} ${nextStep}`.slice(0, 350);
    await markPost(job.musicianId, post._id, post.url, {
      importStatus: "needs_file",
      importError: message,
    });
    await jobs.updateOne(
      { _id: job._id, leaseId: job.leaseId },
      {
        $set: {
          status: "needs_file",
          lastError: message,
          finishedAt: new Date(),
        },
      },
    );
  }
}
let busy = false;
export async function runSocialHighlightImports() {
  if (busy || process.env.SOCIAL_HIGHLIGHT_IMPORTS_ENABLED === "false") return;
  busy = true;
  try {
    await discoverSocialHighlightImports();
    const now = new Date();
    const job = await jobs
      .findOneAndUpdate(
        {
          $or: [
            { status: "queued" },
            { status: "processing", leaseUntil: { $lt: now } },
          ],
        },
        {
          $set: {
            status: "processing",
            leaseId: randomUUID(),
            leaseUntil: new Date(now.getTime() + 6 * 60000),
          },
          $inc: { attempts: 1 },
        },
        { sort: { createdAt: 1 }, new: true },
      )
      .lean();
    if (job) await processSocialHighlightImport(job);
  } finally {
    busy = false;
  }
}
export function startSocialHighlightImportWorker() {
  const tick = () =>
    runSocialHighlightImports().catch((error) =>
      console.error("Social highlight import worker:", error.message),
    );
  setTimeout(tick, 5000).unref();
  setInterval(tick, 30000).unref();
}
