# TrainingPeaks to Intervals.icu Syncer

Daily, authoritative synchronization of future TrainingPeaks calendar entries into
Intervals.icu. TrainingPeaks wins when a matching event differs.

## Behavior

- Syncs today's and future, uncompleted TrainingPeaks workouts by default.
- Does not recreate workouts already completed in Intervals: matches an exact
  pairing, or an unpaired activity on the same day with the same sport and title
  (including a platform prefix such as `MyWhoosh - `). `VirtualRide`/`VirtualRun`
  count as `Ride`/`Run`. Other workouts on the same day are still synced.
- Uses `external_id=tp:<workoutId>` for idempotent creates and updates.
- Adopts one uniquely matching untagged Intervals.icu event instead of duplicating it.
- Converts structured swim, bike, and run sessions to Intervals workout syntax.
- Lets Intervals calculate structured-workout distance from the steps, preserving
  TrainingPeaks' planned distance in the notes instead of repeatedly overwriting it.
- Assigns planned local start times: Sunday/Monday/Wednesday workouts sequentially
  from 05:00, Tuesday/Thursday swims at 06:15, and Friday/Saturday workouts
  sequentially from 06:00 using their planned durations and TrainingPeaks order.
- Converts TrainingPeaks notes to Intervals notes and Day Off entries to `Rest Day`.
- Formats compact, pipe-separated `WU:` / `MS:` / `CD:` instructions with headings
  and line breaks, preserving the wording, prescriptions, and structured workout steps.
- Deletes stale future events only when they are explicitly managed by this sync
  (`external_id` starts with `tp:`). Manual and unrelated Intervals events are preserved.
- Reports planned HR targets against the athlete's sport-specific Intervals.icu
  zones without changing workouts. It checks unpaired calendar workouts within
  the sync window, including manually added ones. In a dry run it checks the
  current calendar, not proposed changes.
- Supports a no-write dry run.

## Configuration

Create one GitHub Actions repository secret named `TP_INTERVALS_SYNC_CONFIG`:

```json
{
  "trainingPeaks": {
    "username": "your-login",
    "password": "your-password"
  },
  "intervals": {
    "apiKey": "your-api-key",
    "athleteId": "i123456"
  },
  "telegram": {
    "botToken": "your-bot-token",
    "chatId": "your-chat-id"
  },
  "sync": {
    "daysAhead": 90,
    "includeToday": true,
    "skipDates": [],
    "timeZone": "Asia/Jerusalem"
  }
}
```

The workflow is scheduled at 02:00 UTC (05:00 Israel daylight time, 04:00 standard
time). GitHub may delay scheduled runs.
Manual runs default to dry-run.

Telegram notifications report sync start, completion statistics, and failures. Each
message from Actions links to the current run. Sync controls live in Telegram's
bottom **Menu**, rather than being repeated on every notification. Old URL buttons
in existing messages still open GitHub; use the menu commands instead.

## Persistent Telegram bot

Run one bot instance on an always-on Docker host. It polls Telegram without needing
an inbound port or GitHub token. Only the configured `telegram.chatId` can trigger
sync; commands run sequentially. `/start` shows help, `/sync` writes changes,
and `/dry_run` previews them. `/hr_zones` checks the current Intervals.icu plan
within the configured date window and replies in Telegram without running a
sync or writing to Intervals.icu. The bot menu is changed from a web link to
commands. An existing webhook must be removed before polling can start.

```powershell
docker build -t tp-intervals-syncer:run .
$env:TP_INTERVALS_SYNC_CONFIG = Get-Content -Raw .\local-config.json
docker run -d --name tp-intervals-bot --restart unless-stopped --shm-size=2g `
  -e TP_INTERVALS_SYNC_CONFIG --mount source=tp-intervals-bot-state,target=/app/state `
  --entrypoint node tp-intervals-syncer:run dist/bot.js
```

The state volume prevents processed Telegram commands from replaying after restart.
A request interrupted by a restart is not automatically retried; send it again.
The bot runs sync directly; daily scheduled GitHub runs remain enabled separately.
Keep the same configuration in GitHub and on the host, and set `includeToday` to
`true` if an older configuration explicitly disabled it.

## Local validation

```powershell
npm ci
npm run check
npm run sync -- --validate-export C:\path\to\trainingpeaks-export.json
```

To compare an export with the current Intervals.icu calendar without changing it:

```powershell
$env:TP_INTERVALS_SYNC_CONFIG = Get-Content -Raw .\local-config.json
npm run sync -- --export-json C:\path\to\trainingpeaks-export.json --dry-run
```

Run without `--dry-run` only after reviewing the generated create/update report.

To check the current Intervals.icu plan without syncing, signing into TrainingPeaks,
or sending Telegram notifications, use the same configuration and run:

```powershell
npm run sync -- --check-hr-zones
```

The JSON report lists the BPM and configured zones that Intervals.icu maps each
structured HR step to. If a native HR zone or an unambiguous zone label is present,
the check reports whether the target matches, is below or above, or crosses the
zone boundary. A workout title can supply the label for a single-step workout.
Unlabeled HR steps still show their actual zones; pace/power-only or unstructured
workouts are not assessed for HR. Sync notifications summarize the check and list
mismatches without adjusting the program.

## Authentication notes

The runner signs in through headless Chromium, then obtains the TrainingPeaks API token
from the authenticated browser session. Credentials and tokens are never logged or
written to disk. TrainingPeaks CAPTCHA or mandatory MFA can prevent unattended login;
test a manual dry run after configuring the secret.
