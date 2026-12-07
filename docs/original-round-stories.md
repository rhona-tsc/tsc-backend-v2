# Public Originals round stories

`OriginalStorySettings` singleton `original-rounds` explicitly enables public Instagram announcements for selected project IDs. `activationDate` prevents old rounds being backfilled. Set `enabled` false to pause all Originals stories; remove a project ID to pause that project. Booking-story settings and Facebook publishing remain unchanged.

The minute worker discovers a current approved open instrument round and creates one `OriginalRoundStory` per round (unique index). It uses the latest active audio guide, uploads only a 20-second public excerpt, and composes an Instagram portrait video. At 70 seconds or longer, the excerpt begins at 0:50; shorter guides begin at zero. Full private recordings remain authenticated. No guide means queued with an explanatory lastError, rather than posting a silent story.

Jobs claim a ten-minute lease across processes. Closed/superseded rounds are skipped; guide/current-round/settings are rechecked immediately before publishing. Published jobs never repeat. Interrupted final provider requests become needs_check; inspect the live Instagram account before any manual retry. Job instagram.mediaId/publishedAt record confirmed publication. Queued/processing jobs with lastError need operational attention if they do not advance.

The publisher uses the existing verified TSC Meta connection on the deployed server. Do not copy tokens into local scripts. This feature posts Instagram only, publicly; it cannot target Close Friends. It does not send recruitment emails.

Rendering uses persisted background stages. First request an authenticated eager MP3 trim with eager_async=true, wait for the exact signed derivative, then copy only that 20-second excerpt publicly. Request the final MP4 composition with eager_async=true and wait for its media response before starting an Instagram container. Requests are not repeated on normal polling. A stage pending for over 30 minutes is held as needs_check, and updatedAt ordering lets other stories proceed. No complete private source is re-uploaded publicly.
