import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, chmod, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const version = "2026.11.23";
const releases = {
  "linux-x64": [
    "yt-dlp_linux",
    "249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d",
  ],
  "darwin-arm64": [
    "yt-dlp_macos",
    "57654854886d0398a798895aadf5173e2749fbb5e249b9f3728022ab376e11fb",
  ],
  "darwin-x64": [
    "yt-dlp_macos",
    "57654854886d0398a798895aadf5173e2749fbb5e249b9f3728022ab376e11fb",
  ],
};
const release = releases[`${process.platform}-${process.arch}`];
if (!release)
  throw new Error(
    "Social video import requires a supported Linux or macOS runtime",
  );
const target = fileURLToPath(
  new URL("../.social-video-bin/yt-dlp", import.meta.url),
);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const existing = await readFile(target).catch(() => null);
if (!existing || sha(existing) !== release[1]) {
  const response = await fetch(
    `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/${release[0]}`,
    { signal: AbortSignal.timeout(120000) },
  );
  if (!response.ok)
    throw new Error("Could not install the official social video downloader");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha(bytes) !== release[1])
    throw new Error("Social video downloader checksum mismatch");
  await mkdir(
    fileURLToPath(new URL("../.social-video-bin/", import.meta.url)),
    { recursive: true },
  );
  await writeFile(`${target}.tmp`, bytes, { mode: 0o755 });
  await rename(`${target}.tmp`, target);
}
await chmod(target, 0o755);
console.log(`Social video downloader ${version} ready`);
