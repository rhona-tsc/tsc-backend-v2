import "dotenv/config";
import mongoose from "mongoose";
import "../config/cloudinary.js";
import Video from "../models/musicianVideoSubmissionModel.js";
import { thumbnailMediaUrl, isSupportedThumbnail } from "../services/musicianVideoThumbnailService.js";

const apply = process.argv.includes("--apply");
let failures = 0;
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
try {
  const videos = Video.find({
    status: "published",
    youtubeVideoId: /^[a-zA-Z0-9_-]{11}$/,
    cloudinaryPublicId: /^musician-video-submissions\//,
  }).cursor();
  for await (const video of videos) {
    const entry = {
      id: String(video._id),
      youtubeVideoId: video.youtubeVideoId,
      visibility: video.youtubePrivacyStatus,
      sourcePublicId: video.cloudinaryPublicId,
      sourceBytes: video.bytes,
      thumbnail: video.thumbnailPublicId ? "custom" : video.savedStillPublicId ? "saved still" : "needs independent still",
    };
    if (!apply) {
      console.log(JSON.stringify(entry));
      continue;
    }
    try {
      const response = await fetch(await thumbnailMediaUrl(video), { signal: AbortSignal.timeout(30000) });
      if (!response.ok || !isSupportedThumbnail({ mimetype: "image/jpeg", buffer: Buffer.from(await response.arrayBuffer()) })) {
        throw new Error("Independent thumbnail could not be read as a JPEG");
      }
      console.log(JSON.stringify({ ...entry, independentThumbnailVerified: true }));
    } catch (error) {
      failures++;
      console.error(JSON.stringify({ ...entry, thumbnailError: error.message }));
    }
  }
} finally {
  await mongoose.disconnect();
}
if (failures) process.exitCode = 1;
