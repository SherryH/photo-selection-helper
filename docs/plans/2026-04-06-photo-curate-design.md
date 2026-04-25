# Photo Curate — Design Document (v8)

## Problem

A makeup artist receives 300-600 wedding photos via public cloud gallery links (GoFile, Google Drive, Pic-Time, etc.). She downloads them as a zip, then manually scrolls through all of them on her phone, saving portfolio-worthy shots one by one. This takes 30-60 minutes per batch. She needs the best photos that showcase her bride makeup work for social media posting.

## Solution

A mobile-first PWA where the artist uploads a zip of wedding photos, AI ranks them by makeup portfolio quality, and she downloads the curated set as a zip — ready to post to social media from her Files app.

**Target time:** Under 5 minutes from upload to scored results on screen (excluding download time).

## Core Flow

1. **Upload zip** — artist downloads photos from gallery site, then uploads the zip to the PWA
2. **AI curates** — model-agnostic scoring pipeline ranks all photos by portfolio quality
3. **Review grid** — photos shown in ranked grid with a "cut line" the artist can adjust
4. **Download** — one tap to download curated zip to Files app

## UX Screens

### Screen 1: Upload
- Large drop zone / file picker, centered
- "Select zip file" button (opens iOS file picker)
- Accepts `.zip` files only
- Shows file name + size after selection
- Big "Curate" button
- No signup, no login

### Screen 2: Processing
- Three-phase progress:
  - Phase 1: "Uploading zip..." (upload to R2 via presigned URL, shows % uploaded)
  - Phase 2: "Extracting and processing photos..." (unzip + resize on Fly.io)
  - Phase 3: "Scoring 412 photos..." (AI scoring phase)
- Real-time count as photos are scored (frontend polls Fly.io every 2 seconds)
- Estimated time remaining (scoring phase only — calculated from photos_scored / total_photos x average_time_per_batch)
- **Cancel button** — sends cancel request to Fly.io; worker stops between batches, cleans up R2 storage
- Processing continues server-side if phone is locked
- **Resume mechanism:** session URL (e.g., `/session/{uuid}`, valid 24hrs) — if she closes the browser, she can reopen the same URL to check progress or retrieve results. Session IDs are cryptographically random UUIDs. No auth required (acceptable for single-user MVP; acknowledged as a security tradeoff — anyone with the URL can view results)

### Screen 3: Curated Grid
- 3-column thumbnail grid, large enough to judge faces at a glance
- Ranked best-first (top-left to bottom-right)
- **Adjustable cut line:** AI recommends a default selection — place the cut line at the largest score gap in the top 50% of photos, or default to top 25% if no clear gap exists (gap = >10 point drop between consecutive sorted scores). Artist can drag the divider or tap "Show more" to include/exclude photos
- Small X on each thumbnail to deselect (one tap)
- Tap a deselected/below-the-line photo to add it back
- Long-press to preview larger without navigating away
- Sticky bottom bar: selected count + "Download" button
- Estimated zip size shown (e.g., "~150MB — WiFi recommended")

### Screen 4: Error States
- **Invalid file:** "Please upload a .zip file containing photos."
- **No photos found:** "No photos found in this zip. Make sure it contains JPEG, PNG, HEIC, or WebP images."
- **Processing timeout (>15 min):** "Still working — this is a large set. We'll keep processing. Bookmark this page and check back."
- **Partial failure:** "Scored 380 of 412 photos. 32 couldn't be processed. Showing results for available photos."
- **Too many photos:** "This zip has over 600 photos. We'll process the first 600 to keep things fast."
- **Too few photos (< 5):** Skip scoring, show all photos directly in the grid. No cut line needed.
- **Zip too large:** "Max zip size is 2GB. Try downloading fewer photos or compressing them first."

### Click Savings

| Traditional workflow | Photo Curate |
|---------------------|-------------|
| Scroll through 400 photos manually (30-60 min) | Upload zip → AI scores in 2-5 min |
| Tap photo, enlarge, save, go back (4 taps x 100) | "Download" = 1 tap |
| Open each photo to judge quality | Grid thumbnails large enough to judge |
| Download keepers one by one | Single zip download of curated set |

## Architecture

```
Artist's Phone (PWA)
  |
  | HTTPS
  v
Vercel (Frontend + Light API)
  |-- Serves PWA (Next.js)
  |-- POST /api/upload
  |     → Generates presigned R2 URL for zip upload
  |     → Returns { uploadUrl, sessionId } to frontend
  |-- POST /api/process/:sessionId
  |     → Sends process request to Fly.io with R2 zip path
  |     → Fly.io auto-starts VM on incoming request (autostart/autostop config)
  |     → Returns immediately
  |-- GET /api/status/:sessionId
  |     → Proxies to Fly.io for progress, returns JSON
  |     → Frontend polls this every 2 seconds
  |-- GET /api/results/:sessionId
  |     → Returns thumbnail URLs (R2 presigned) + scores from Fly.io
  |-- POST /api/cancel/:sessionId
  |     → Forwards cancel to Fly.io
  |
  | (Browser uploads zip directly to R2 via presigned URL)
  v
Cloudflare R2 (temp storage)
  |
  v (Fly.io autostart — VM wakes on incoming HTTP request)
Fly.io Worker (Hono on Node.js, scale-to-zero)
  |
  |-- POST /process — receives job request from Vercel
  |-- GET /status/:sessionId — returns progress
  |-- POST /cancel/:sessionId — stops processing
  |
  |-- Zip Processing
  |     |-- Downloads zip from R2
  |     |-- Extracts photos (filters non-image files)
  |     |-- Convert all images to JPEG (handles HEIC from iPhones, WebP from web sources)
  |     |-- Resize to 1024px (longest edge) — used for download, scoring, and collage source
  |     +-- Generate 300px JPEG thumbnails for grid → upload to R2
  |
  |-- AI Scoring Pipeline (model-agnostic)
  |     |-- Batch collage scoring:
  |     |   - Create 2x2 grid collages (4 photos per image, 1024px each quadrant)
  |     |   - Last collage may have 1-3 photos (prompt adapts: "Score these N photos labeled A[, B, C, D]")
  |     |   - AI scores all photos in one call: filter + rank in single pass
  |     |   - Eliminates blurry, no-face, back-of-head AND ranks for portfolio quality
  |     |   - 10 concurrent requests (40 photos scored in parallel)
  |     |   - Model swappable via config (see Model Selection Strategy)
  |     |
  |     +-- Scoring criteria:
  |           Face clarity: 40%
  |           Makeup visibility: 25%
  |           Composition: 20%
  |           Lighting: 15%
  |
  |-- Zip Generator
  |     +-- Server-side zip of selected 1024px JPEGs → R2
  |
  |-- Job State
  |     +-- In-memory for active job + checkpointed to R2 (photos, scores.json)
  |     +-- On crash/retry: resume from R2 checkpoint, skip already-processed work
  |     +-- Max 1 concurrent job; auto-stops VM after idle timeout
  |
  +-- Progress → Fly.io HTTP endpoint (frontend polls via Vercel proxy)

Shared Services:
  - Cloudflare R2 (temp file storage, 24hr auto-cleanup via lifecycle rule, presigned URLs for access)
```

## Communication Flow Detail

### Vercel ↔ Fly.io: How They Talk

Vercel communicates with Fly.io via **direct HTTP**. No Redis needed — Fly.io holds active job state in memory and checkpoints progress to R2 (photos + scores.json). Single VM, max 1 concurrent job.

```
1. Artist selects zip file and taps "Curate"
   → Vercel POST /api/upload → returns { uploadUrl (R2 presigned), sessionId }
   → Browser uploads zip directly to R2 via presigned URL
   → Frontend shows upload progress (XHR progress events)

2. Upload complete
   → Vercel POST /api/process/:sessionId
   → Sends POST to Fly.io /process with { sessionId, r2ZipPath }
   → Fly.io auto-starts VM on incoming request (autostart/autostop, no Machines API needed)

3. Fly.io VM starts (1-3s cold start)
   → Downloads zip from R2
   → Extracts + resizes photos
   → Scores via Gemini Flash-Lite
   → Stores processed photos (1024px) + thumbnails (300px) to R2 as each completes
   → Saves scores to R2 (sessions/{id}/scores.json) after each batch

4. Frontend starts polling GET /api/status/:sessionId every 2 seconds (only after /process returns success)
   → Vercel proxies to Fly.io GET /status/:sessionId
   → If Fly.io is still cold-starting or unreachable, Vercel returns { status: "starting" } (not an error)
   → Returns progress JSON: { status, photosExtracted, photosScored, totalPhotos }

5. Worker finishes scoring
   → Uploads result zip + thumbnails to R2
   → Returns final results via /status endpoint: { status: "complete", scores, thumbnailUrls }
   → Auto-stops VM after idle timeout

6. Artist taps "Download"
   → Vercel generates R2 presigned URL for the curated zip
   → Frontend opens presigned URL via <a target="_blank"> → Safari downloads
```

### Cancel Flow

```
1. Artist taps "Cancel"
   → Frontend POST /api/cancel/:sessionId
   → Vercel forwards to Fly.io POST /cancel/:sessionId

2. Worker checks cancel flag between scoring batches (every 10 photos)
   → Stops processing
   → Deletes session files from R2
   → Sets status: "cancelled"
   → Auto-stops VM after idle timeout
```

## Tech Stack

| Layer | Choice | Reason |
|-------|--------|--------|
| Frontend | Next.js (latest stable) + PWA | App-like feel, SSR, good mobile support |
| UI | Tailwind CSS + Radix UI | Fast to build, mobile-friendly |
| Image grid | CSS Grid + custom gestures | Simple 3-column grid with deselect overlay and long-press |
| Frontend hosting | Vercel | Free tier, great Next.js support, handles light API routes |
| Worker backend | Fly.io Machines | Firecracker micro-VMs, true scale-to-zero via autostart/autostop, no timeout limits |
| Worker framework | Hono (on Node.js) | Lightweight HTTP framework (~14KB). 3 endpoints: /process, /status, /cancel. Not tied to Cloudflare despite origins. |
| Progress updates | Polling (GET /api/status every 2s) | Vercel proxies to Fly.io. Simple and reliable. |
| Job state | R2 checkpointed + in-memory | Photos + scores checkpointed to R2 as processed. In-memory for active job. Resume from checkpoint on crash. |
| R2 SDK | @aws-sdk/client-s3 | R2 is S3-compatible — same SDK, same API. Works from both Fly.io and Vercel. |
| AI Scoring | **Model-agnostic** (default: Gemini 2.5 Flash-Lite, see Model Selection Strategy) | Swappable via config. Collage scoring: filter + rank in one call |
| Image processing | sharp (Node.js) + heic-convert | sharp for resize/convert (WebP, PNG → JPEG). heic-convert (pure JS) as preprocessing step for HEIC → JPEG before sharp. Sharp's prebuilt binary does not include HEIC decoding. |
| Zip handling | yauzl-promise (unzip) + archiver (zip) | yauzl-promise for extracting uploaded zip, archiver for creating curated zip |
| Temp storage | Cloudflare R2 | Cheap, 24hr lifecycle rule auto-cleanup, $0 egress (key advantage over S3), presigned URLs for secure access |

## Fly.io Worker Detail

### VM Specification

| Config | Value | Reason |
|---|---|---|
| Machine size | `shared-cpu-1x` with 2GB RAM | Sharp decompresses 6000x4000px photos to ~72MB raw pixel data each. 2GB provides safe headroom for sequential processing + Node.js overhead. Cost difference vs 1GB is negligible (~$0.003/month). |
| Docker image | Node.js + Hono + sharp + heic-convert | ~200-300MB image. Much smaller without Playwright/Chromium. |
| Scale-to-zero | Fly.io autostart/autostop — VM auto-starts on incoming HTTP request, auto-stops after idle timeout | ~$0 cost when not processing (small rootfs storage fee of $0.15/GB/mo applies to stopped machines). No Machines API management needed from Vercel. |
| Region | Single region, closest to Cloudflare R2 region | Minimize latency for R2 uploads |
| Cold start | **1-3s** (VM only, no Chromium to init) | Much faster than before — artist barely notices |

### Fly.io Cost (verified April 2026)

| VM Type | Price/second | Price/hour | 30 min/month |
|---|---|---|---|
| `shared-cpu-1x` 256MB | ~$0.0000016/s | ~$0.006/hr | ~$0.003 — too small |
| `shared-cpu-1x` 1GB | ~$0.0000027/s | ~$0.010/hr | ~$0.005 — tight for large photos |
| **`shared-cpu-1x` 2GB** | ~$0.0000035/s | ~$0.013/hr | **~$0.007** |

**Actual cost:** ~$0.007/month for 10 jobs (30 min) on `shared-cpu-1x` 2GB, plus ~$0.05/GB/mo for rootfs storage on stopped machines. **Total MVP cost: under $0.25/month.** Fly.io no longer offers a $5/month free allowance (deprecated mid-2024) — new accounts are pay-as-you-go after a one-time free trial (2 VM hours or 7 days, whichever comes first).

When the VM is stopped (between jobs), CPU/RAM charges are $0. Rootfs storage ($0.15/GB/mo) still applies — for a ~200-300MB Docker image (no Chromium), this is ~$0.05/mo.

### Why Fly.io Over Alternatives

| Platform | Scale-to-zero | Cost (50 min/mo) | Cold start | Verdict |
|---|---|---|---|---|
| **Fly.io** | Yes (Machines API) | ~$0.15 (rootfs only) | 1-3s | **Best fit** |
| Google Cloud Run | Yes | ~$0 (free tier) | 5-15s | Good alternative, more GCP setup |
| Railway | No (always-on) | $5/mo floor | None | $5/mo minimum even for near-zero use |

**Fly.io selected because:** True scale-to-zero (only rootfs storage charges when idle), no timeout limits, simple Dockerfile deploy, total MVP cost under $0.50/month.

**Fallback plan:** If Fly.io becomes problematic, Google Cloud Run is the closest equivalent (free tier, same scale-to-zero). Main migration cost: replacing Fly Machines API calls with Cloud Run API calls (~2 hours of work).

## Zip Upload & Processing

### Upload Flow

1. Artist selects a `.zip` file from the Files app (downloaded from any gallery site)
2. Vercel generates a presigned R2 URL for direct upload
3. Browser uploads zip directly to R2 (progress shown via XHR progress events)
4. On completion, Vercel triggers Fly.io to process the zip

### Zip Extraction

Fly.io downloads the zip from R2 **to local disk** (ephemeral storage), then extracts using `yauzl-promise`. yauzl-promise requires random access to the zip file (reads Central Directory from the end) — streaming from R2 is not possible.

- Downloads zip to `/tmp/sessions/{sessionId}/upload.zip`
- Opens with `yauzl-promise.open(filePath)` for file-based random access
- Filters entries by file extension: `.jpg`, `.jpeg`, `.png`, `.webp`, `.heic`, `.heif`
- Skips macOS resource forks (`__MACOSX/`, `._*` files)
- Skips files smaller than 50KB (thumbnails, icons)
- Handles nested folders within the zip (flattens to a single list)
- Max 600 photos extracted (stops with warning if more)
- **Stream-and-convert:** Extract one image at a time from the zip, convert/resize it to 1024px JPEG, save the result, delete the raw extracted file, then move to the next entry. This keeps disk usage to: zip file (up to 2GB) + one raw photo (~15MB) + processed 1024px JPEGs (~200MB total) ≈ **~2.2GB peak**. Fly.io ephemeral disk is sufficient. Cleaned up after job completes.

## Image Handling Strategy

### Image Format

All photos are **converted to JPEG** during processing. Rationale:
- HEIC (from iPhones) is not universally supported by social media platforms
- WebP has limited support in some older Instagram/LINE versions
- JPEG is universally accepted, good quality-to-size ratio
- **HEIC handling:** sharp's prebuilt npm binary does not include HEIC decoding (HEVC patent licensing). Use `heic-convert` (pure JS HEIC decoder) to convert HEIC → JPEG buffer first, then pass to sharp for resize. This adds ~1-2s per HEIC photo but avoids custom libvips builds. **Must process HEIC photos strictly one at a time** — `heic-convert` decodes to ~72MB raw pixel data per photo, and sharp allocates another buffer during resize. Sequential processing with `await` between photos prevents memory pressure on the 2GB VM.
- Non-HEIC formats (WebP, PNG, JPEG): converted and resized by `sharp` directly (one operation)

### Resolution Strategy

All photos are resized to **1024px** (longest edge). This single size is used for everything: download, scoring collages, and as the source for thumbnails.

| Platform | Max useful resolution |
|---|---|
| Instagram | 1080 x 1350px |
| Facebook | 2048px wide |
| LINE | 2048px wide |
| TikTok photo mode | 1080px wide |

1024px is sufficient for Instagram (primary use case). Facebook/LINE accept it without upscaling artifacts.

| Stage | Resolution | Format | Purpose |
|-------|-----------|--------|---------|
| Uploaded zip | Original (3000-6000px) | Various (HEIC, JPEG, WebP) | Temporary — resized/converted immediately |
| Processed photos | **1024px** (longest edge) | JPEG (quality 90) | Used for download, scoring collages, and as thumbnail source |
| AI scoring (batch collages) | 1024px per photo (2048px collage) | JPEG | 2x2 grid collage |
| Grid thumbnails | 300px | JPEG (quality 80) | Fast loading on mobile |
| Zip download | **1024px** | JPEG | Artist downloads this |

**Impact on zip size:** 100 photos at 1024px JPEG ≈ **30-60MB**. Fast download even on mobile data.

## AI Scoring Detail

### Model Selection Strategy

The scoring pipeline is **model-agnostic** — the model can be swapped via a config variable without code changes. This matters because:
- No public benchmarks exist for "aesthetic photo judgment" — the best model must be found through testing
- A well-tuned prompt on a cheaper model can outperform a generic prompt on an expensive model
- Pricing and capabilities change frequently

```typescript
// config.ts — swap scoring model without code changes
export const SCORING_CONFIG = {
  provider: 'google',              // 'google' | 'openai' | 'anthropic'
  model: 'gemini-2.5-flash-lite',  // swappable per provider
  maxConcurrent: 10,               // parallel API requests
  collageSize: 4,                  // photos per collage (2x2). Set to 2 for 2x1 if detail needed.
  photoSize: 1024,                 // longest edge in px (used for download + scoring)
  thumbnailSize: 300,              // grid thumbnail size
};
```

### Model Comparison (for scoring — 100 collages / 400 photos)

| Model | Cost/batch | Batch API | JSON enforcement | Aesthetic quality | Speed |
|---|---|---|---|---|---|
| **Gemini 2.5 Flash-Lite** (default) | **~$0.04** | No | Native schema | Fair — lighter model | Fastest |
| Gemini 2.5 Flash | ~$0.13 | No | Native schema | Good — best vision benchmarks | Fast (~1-2s) |
| GPT-4.1-mini | ~$0.14 | Yes → ~$0.07 | Native structured outputs | Good — balanced | ~1.5-3s |
| Claude Haiku 4.5 | ~$0.28 | Yes → ~$0.14 | Native schema (structured outputs GA) | Good — may be more nuanced | ~1.5-3s |

*Note: Costs are estimates based on current published pricing and token count assumptions. Actual costs depend on exact image token counting per provider. Verify with real API calls during calibration testing.*

**Default: Gemini 2.5 Flash-Lite** — cheapest option (~$0.04/batch), fastest response time, native JSON schema. If calibration testing shows quality is insufficient for makeup detail judgment, upgrade to Gemini 2.5 Flash (~$0.13/batch) — same API, one config change.

**Prompt caching note:** Anthropic and OpenAI offer prompt caching that can reduce repeated system prompt costs by 50-90%. Gemini offers "context caching" which is a different mechanism (you create a cache object). Caching behavior varies by provider — verify actual savings during calibration, don't assume a fixed percentage.

### Single-Pass Batch Collage Scoring

Filter and rank in a single pass using batch collages:

1. Use the 1024px JPEG copies (already resized during zip extraction)
2. Arrange into 2x2 grid collages (4 photos per collage image, 2048x2048 total)
3. **Remainder handling:** If photo count is not divisible by 4, the last collage has 1-3 photos. The prompt adapts: "Score these N wedding photos (labeled A[, B][, C][, D])..."
4. Send each collage to scoring model with prompt:
   ```
   Score these 4 wedding photos (labeled A, B, C, D) for a makeup artist's portfolio.
   For each photo, evaluate: face clarity, makeup visibility, skin detail, composition, lighting.
   Return JSON: [{"label": "A", "score": 0-100, "reason": "one line"}, ...]
   Score 0 for: no face visible, extreme blur, back-of-head, crowd shots with no clear subject.
   ```
5. 10 concurrent requests = 40 photos scored in parallel
6. 400 photos = 100 collages = ~100 API calls at 10 concurrent = 10 rounds ≈ **15-30 seconds of API time** (at 1.5-3s per call)

**Collage detail note:** At 2x2, each photo occupies 1024x1024 pixels in the collage. The AI model sees each photo at 1024px resolution (the collage is 2048x2048 total). This is sufficient for evaluating makeup detail like eye shadow, lip color, and skin texture. If calibration testing shows issues, switch to 2x1 collages (2 photos per call at 1024px each). This doubles API calls but preserves individual photo context — still cheap.

### Estimated Cost Per Batch (400 photos)

| Component | Cost (Gemini 2.5 Flash-Lite) |
|---|---|
| Scoring (100 collages) | ~$0.04 |
| Fly.io compute (3 min) | ~$0.001 |
| R2 storage + egress | $0.00 |
| **Total per batch** | **~$0.04-0.08** |
| **10 batches/month** | **~$0.40-0.80** |
| **100 users x 10 batches/mo** | **~$40-80** |

*Scoring cost range: depends on actual image tile count (Gemini's tiling varies by model version — a 2048x2048 image may produce 9-16 tiles). Use Google's `countTokens` API during calibration to get exact numbers. If 2x1 fallback collages are used (200 calls), cost roughly doubles.*

### Rate Limiting & Retry Strategy
- Scoring model: max 10 concurrent requests, queue the rest
- **Retry policy:** Exponential backoff starting at 1s, doubling to max 30s, up to 3 retries per request
- **Retryable errors:** 429 (rate limit), 500, 502, 503, 529 (overloaded). Respect `Retry-After` and `x-ratelimit-reset` headers when present.
- **Terminal errors (no retry):** 400 (bad request), 401 (auth), 403 (forbidden)
- Skip individual collage on 3 consecutive failures (log it, don't block the batch)
- **Incremental checkpointing:** After each collage batch, append scores to `sessions/{id}/scores.json` on R2. Progress available via HTTP endpoint and durable across crashes.

## Download Strategy

### Zip Download to Files App
- Server generates zip of selected photos (1024px JPEGs) on R2
- Vercel generates a **presigned R2 URL** (valid 1 hour) for the zip
- If in PWA standalone mode: opens the presigned URL in Safari via `<a target="_blank">` (more reliable than `window.open()` across iOS versions — PWA WKWebView can't handle large downloads directly)
- If in Safari browser: downloads directly
- Safari's native download manager saves the zip to Files app
- Artist opens social media app → picks photos from Files app → posts
- Estimated zip size shown before download (e.g., "~150MB — WiFi recommended")
- One tap on the zip in Files app auto-expands into a folder of photos

## Temp Storage & Cleanup

### Cloudflare R2 Configuration
- **Lifecycle Rule** (Cloudflare dashboard): delete all objects after 24 hours. Safety net — nothing persists beyond 1 day. No code needed.
- **Presigned URLs:** All R2 objects are private. Frontend accesses thumbnails and zip via presigned URLs generated by Vercel API routes. No public bucket access.
- **$0 egress:** R2 does not charge for data transfer out. This is a key advantage over S3 for serving zip downloads. (Note: Fly.io charges ~$0.02/GB for outbound data to R2, but at MVP volumes this is under $0.01/job.)
- **CORS policy:** Must be configured on the R2 bucket to allow PUT requests from the Vercel frontend domain for browser-direct zip uploads. Do not sign the `Content-Type` header in presigned URLs (causes browser upload failures).

### On-Demand Cleanup (in code)
- After artist downloads zip → API call deletes that session's folder on R2
- After artist taps "Cancel" on processing screen → worker stops, deletes session folder
- Frees space immediately instead of waiting for lifecycle rule

### Storage Estimates
- Per session: uploaded zip (30-400MB) + 400 photos at 1024px JPEG (~100MB) + 300px thumbnails (~10MB) ≈ **150-500MB total**
- Cleanup within 24hrs guaranteed
- R2 free tier: 10GB storage, 10M Class B reads/mo, 1M Class A writes/mo — sufficient for single-user MVP

## Security Considerations (MVP)

| Concern | Status | Mitigation |
|---|---|---|
| Session URL = bearer token (anyone with URL sees photos) | Accepted for MVP | Cryptographically random UUIDs (128-bit). No sensitive data beyond the photos themselves. |
| Fly.io worker authentication | Shared secret | Vercel includes a shared API key in requests to Fly.io. Simple bearer token auth. |
| R2 bucket access | Private + presigned URLs | No public bucket. All access via time-limited presigned URLs (1hr for zip, 24hr for thumbnails). |
| Uploaded zip contents | Accepted risk | User uploads their own photos. Zip extraction filters by file extension only. Max 600 photos, max 2GB zip size. |

## Secrets Management (MVP)

| Secret | Used by | Storage |
|---|---|---|
| Scoring model API key (Gemini) | Fly.io worker (scoring pipeline) | Fly.io secret (`fly secrets set`) |
| Cloudflare R2 access key + secret | Fly.io worker + Vercel (presigned URLs) | Fly.io secret + Vercel env var |
| Fly.io shared auth secret | Vercel → Fly.io (request auth) | Fly.io secret + Vercel env var |

All secrets stored as environment variables via each platform's native secrets mechanism (Fly.io `fly secrets`, Vercel project env vars). No secrets in code or config files. Rotation: manual for MVP, no automated rotation needed at this scale.

## Monitoring & Alerting (MVP)

Lightweight monitoring sufficient for single-user MVP:

- **Job failure alerting:** If a job ends in error status, log the error to stdout (visible in `fly logs`). For MVP, check logs manually after each batch. Future: add a simple webhook to Slack/LINE on failure.
- **Cost monitoring:** Check Google Cloud dashboard weekly (Gemini API). Set billing alert at $10/mo to catch runaway loops.
- **R2 storage monitoring:** Cloudflare dashboard shows current usage vs free tier limits. Check monthly.
- **Fly.io VM health:** `fly status` and `fly logs` for worker health. Fly.io sends email alerts for persistent VM failures.

No Datadog/Grafana needed for MVP. Upgrade to structured logging + alerts when adding more users.

## Worker Crash Recovery (Resume from Checkpoint)

The Fly.io worker may crash mid-processing (OOM, VM preemption, unhandled error). Since processed photos and scores are checkpointed to R2 as they complete, the worker can resume without redoing work:

### Checkpoint strategy

Each processing phase saves progress to R2 incrementally:

- **Photo processing:** After each photo is resized/converted, the 1024px JPEG and 300px thumbnail are uploaded to R2 under `sessions/{id}/photos/{filename}.jpg` and `sessions/{id}/thumbs/{filename}.jpg`. Progress is durable.
- **Scoring:** After each collage batch (4 photos) is scored, results are appended to `sessions/{id}/scores.json` on R2. This file is a JSON array of `{filename, score, reason}` objects.

### Resume logic

On job start (including retry after crash), the worker checks existing R2 state:

```
1. List R2 keys under sessions/{id}/photos/
   → Found 250 of 400 already processed? Skip to photo 251.

2. Read sessions/{id}/scores.json from R2
   → Found 200 already scored? Skip to collage 51 (photos 201-204).

3. Continue processing/scoring from the checkpoint.
```

yauzl-promise must re-scan the zip's Central Directory on restart (fast — reads the index, doesn't re-extract), but skips writing files that already exist in R2.

### Crash UX

- Frontend detects stale status (no progress update for >60 seconds) → shows "Something went wrong. Tap to retry."
- Artist taps "Try again" → Vercel sends new /process request → Fly.io resumes from checkpoint
- No re-upload needed — original zip is still in R2 (24hr TTL)

## Concurrent Job UX

The system supports max 1 concurrent job on the Fly.io worker. When the artist submits a second zip while the first is processing:

- **Fly.io** returns HTTP 429 to Vercel.
- **Frontend** shows: "Another batch is still processing. Please wait for it to finish before uploading a new one."
- No queueing for MVP — one job at a time, simple.

## Testing & Calibration Plan

### Test Data Sources

Download photos from these real wedding galleries (artist's actual workflow) and create test zip files:

| Source | URL | Notes |
|---|---|---|
| GoFile | `http://gofile.me/6Xgav/5GTVYyAZk` | Download as zip from GoFile UI |
| Google Drive | `https://drive.google.com/drive/folders/13704Qw74OC2Qo1r-mwEDU8B3zkToZ-A0?usp=sharing` | Download as zip from Drive UI |
| Pic-Time | `https://malone_photogaphy_5.pic-time.com/WnQVIhnaSRs0s` | Download if available (may require purchase) |

*Note: The Pic-Time URL contains a typo in the photographer's name ("photogaphy" not "photography") — this is the actual account name, not a document error.*

### Phase 1: Zip Processing Tests (build phase)

- Upload zip with mixed formats (JPEG, HEIC, WebP, PNG) → verify all convert to 1024px JPEG
- Upload zip with nested folders → verify photos are extracted from all levels
- Upload zip with macOS resource forks (`__MACOSX/`) → verify these are skipped
- Upload zip with >600 photos → verify limit is enforced with warning
- Upload zip with non-image files (PDFs, videos) → verify these are skipped
- Upload large zip (~500MB) → verify upload progress and processing complete

### Phase 2: Model Calibration Test (before choosing default model)

**Purpose:** Find which scoring model best matches the artist's own taste for "good makeup portfolio photos."

**Method:**
1. Extract 50 photos from the test galleries above (mix of ceremony, portrait, group shots)
2. Ask the artist to manually rank her top 20 favorites (ground truth)
3. Score all 50 with Gemini 2.5 Flash-Lite (default) and Gemini 2.5 Flash (upgrade candidate) using identical prompt
4. Compare each model's top 20 against the artist's top 20
5. Measure: overlap count (how many of artist's picks are in model's top 20)
6. If Flash-Lite overlap is acceptable (≥14/20), keep as default. Otherwise upgrade to Flash.
7. **Record actual API costs** per model during this test — verify the cost estimates in this document

**Also test during calibration:**
- 2x2 collage (4 photos, each shown at 1024px in a 2048px collage) vs 2x1 collage (2 photos, each at 1024px in a 2048x1024 collage) — does collage size affect scoring consistency for makeup detail?
- Prompt variations — test 2-3 prompt phrasings to find which produces the most differentiated scores (avoid all-80s clustering)
- Score distribution — check if scores use the full 0-100 range or cluster in a narrow band

### Phase 3: End-to-End Smoke Test (pre-launch)

Full pipeline test:
1. Upload zip → verify upload progress → processing starts
2. Scoring pipeline runs → verify all photos get scores → check score distribution
3. Grid displays correctly on iPhone (Safari + PWA mode)
4. Adjustable cut line works — can include/exclude photos
5. Download zip → verify zip contains correct photos at 1024px JPEG
6. Zip opens in Files app → photos are accessible → can be shared to Instagram
7. Test cancel flow mid-processing
8. Test resume flow (close browser, reopen session URL)
9. Test on slow network (3G simulation) — does upload + polling still work?

## MVP Scope

### In scope
- Zip file upload (presigned R2 URL, direct browser-to-R2 upload)
- Server-side unzip + image processing (sharp: resize to 1024px, convert to JPEG)
- Model-agnostic batch collage scoring (single-pass filter + rank)
- Mobile-optimized grid with adjustable cut line
- Long-press preview
- Zip download via Safari to Files app (presigned R2 URLs)
- Cancel button on processing screen
- Polling progress updates (GET /api/status every 2s, Vercel proxies to Fly.io)
- Session URL for resume (24hr validity, UUID)
- PWA installable on home screen
- Error states: invalid file, no photos, too many photos, zip too large
- R2 auto-cleanup (lifecycle rule + on-demand) with presigned URL access
- Vercel (frontend) + Fly.io Machines (worker, scale-to-zero) split architecture
- R2-checkpointed job state (photos + scores.json), in-memory for active job. No Redis.
- Photo limit: max 600 photos per session
- All images converted to 1024px JPEG during processing

### Out of scope (future)
- AI-powered link parser (paste gallery URL instead of uploading zip)
- User accounts and authentication
- Direct social media posting
- Billing / subscription
- Photo editing
- Custom scoring preferences / weights
- Batch processing (multiple zips at once)
- Near-duplicate detection (perceptual hashing)

## Key Technical Risks

1. **Large zip upload on mobile** — uploading a 200-400MB zip on mobile data could be slow or fail. MVP uses a single presigned PUT URL (simplest). Limitation: if connection drops, the entire upload must restart. Mitigation: upload progress bar, recommend WiFi for zips >100MB. Future: add R2 multipart upload for resumable uploads.
2. **Processing time** — unzip + resize + AI scoring = 2-5 min for 400 photos (plus 1-3s cold start). Mitigation: polling progress updates, server-side processing survives phone lock, session URL for resume, cancel button.
3. **Cost at scale** — ~$0.04/batch is fine for one user, but 100 users x 10 batches/month = ~$40/mo. Mitigation: add usage limits or pricing before scaling.
4. **R2 storage spikes** — 500MB per session (zip + processed images). Mitigation: 24hr lifecycle rule, on-demand cleanup after download, max 600 photos per session, max 2GB zip size.
5. **Fly.io cold start** — VM start 1-3s. Mitigation: show "Starting up..." in progress UI. Acceptable for a tool used a few times per month.
6. **Scoring model quality unknown** — Flash-Lite is the cheapest/fastest but rated "Fair" for aesthetics. Mitigation: calibration test with real photos. If quality is insufficient, one-config-change upgrade to Flash (~$0.13/batch).
7. **Collage resolution tradeoff** — 2x2 collages show each photo at 1024px within a 2048px collage. If makeup detail is still insufficient, switch to 2x1 (doubles API calls, still cheap). Test in calibration phase.
8. **Zip format variations** — different gallery sites produce zips with different internal structures (nested folders, macOS resource forks, etc.). Mitigation: flatten all entries, skip non-image files, handle common edge cases.

## Decisions Log

| Decision | Rationale |
|----------|-----------|
| Zip upload instead of link parser (v8) | Removes the entire 3-tier parser (Playwright, Claude Vision, Google Drive API), Redis, and Chromium dependency. Cuts complexity in half. Artist already downloads zips from gallery sites — adding one upload step is an acceptable tradeoff for MVP simplicity. Link parser moved to future scope. |
| Direct HTTP between Vercel and Fly.io (no Redis) | Without the parser, there's no async job queue or password relay needed. Fly.io holds active job state in-memory, checkpoints photos + scores to R2. Vercel proxies status requests. No queue system, no Redis. |
| 1024px resolution for everything | Single resize target for download, scoring, and collage source. Instagram (primary use case) max is 1080px. Simplifies pipeline to two sizes: 1024px + 300px thumbnails. Zip size drops to ~30-60MB. |
| PWA with zip download to Files app, no Capacitor | Artist posts to social media from Files app — camera roll not needed. Zip downloads via Safari. No app store needed. Capacitor adds complexity without benefit. |
| Vercel + Fly.io split (not Vercel-only) | Photo processing takes 2-5 min and needs memory for sharp image resizing. Vercel functions have 60s/300s timeout and 1GB memory limit. Fly.io Machines: true scale-to-zero, no timeout limits. |
| Fly.io over Railway/Cloud Run | True scale-to-zero, under $0.50/mo for MVP usage. Railway has $5/mo floor (no scale-to-zero). Cloud Run works but has more GCP setup complexity. |
| Polling (not SSE) for progress | Polling every 2s via GET /api/status is simple and reliable. SSE is now feasible on Vercel, but polling is simpler for MVP with no connection management needed. |
| Model-agnostic scoring (default: Gemini 2.5 Flash-Lite) | No benchmarks exist for aesthetic photo judgment. Build pipeline to swap models via config. Default to Flash-Lite (cheapest + fastest). Upgrade to Flash if calibration shows quality is insufficient. |
| Single-pass collage scoring | One AI call handles both filtering (no face, blur) AND ranking (aesthetics). One API key, one billing account, no need for two scoring pipelines. |
| All images converted to JPEG | HEIC (iPhones) and WebP (web) have inconsistent social media support. JPEG is universally accepted. Conversion is a single `sharp` operation during resize. |
| Presigned R2 URLs (not public bucket) | All R2 objects are private. Thumbnails and zip served via time-limited presigned URLs. Prevents unauthorized access to photos. |
| Zip-only download (no camera roll save) | Artist posts to social media from Files app, not camera roll. One download method keeps the code simple. PWA opens Safari for large zip downloads. |
| `<a target="_blank">` for Safari download | More reliable than `window.open()` across iOS versions for PWA-to-Safari handoff. |
| Max 600 photos per session | Prevents excessive processing time and R2 storage spikes. Covers the artist's typical 300-600 range. |
| Adjustable cut line instead of fixed 80-100 | Different weddings produce different numbers of good photos. AI ranks all, artist decides where to cut. |
| CSS Grid instead of react-photo-album | Need fixed 3-column layout with custom overlays and gestures. A library adds complexity without benefit here. |
| R2 lifecycle rule + on-demand cleanup | Lifecycle rule is zero-code safety net. On-demand cleanup frees space immediately after download or cancel. |
| 10 concurrent scoring requests | Balances speed (~15-30s of API time for 400 photos) vs rate limits. Configurable per provider. |
| Max 1 concurrent worker job | Fly.io VM has 2GB RAM. Concurrent image processing sessions would exhaust memory. Reject additional jobs with 429. |

---

## Review Log

### Round 1 (ISSUES_FOUND — 8 issues)
- Fixed [CRITICAL]: HEIC support — sharp doesn't decode HEIC. Added `heic-convert` as preprocessing step, documented in tech stack and image format sections.
- Fixed [IMPORTANT]: yauzl-promise needs random file access — added explicit disk download step, documented disk usage (~2.5GB max), specified `/tmp/sessions/` path.
- Fixed [IMPORTANT]: Bumped VM from 1GB to 2GB RAM — sharp decompresses large photos to ~72MB raw pixel data. Cost difference negligible (~$0.003/mo).
- Fixed [IMPORTANT]: Added cost derivation showing token math for Gemini collage pricing. Noted 2x1 fallback doubles cost to ~$0.08.
- Fixed [IMPORTANT]: Replaced Machines API lifecycle management with Fly.io autostart/autostop. Vercel sends HTTP directly, VM auto-starts. Removed Machines API token from secrets.
- Fixed [MINOR]: Added R2 CORS policy requirement for browser-direct uploads. Noted Content-Type signing gotcha.
- Fixed [MINOR]: Noted Fly.io egress cost (~$0.02/GB) is negligible at MVP volumes.
- Fixed [MINOR]: Specified cut line algorithm — largest score gap in top 50%, fallback to top 25%.

### Round 2 (ISSUES_FOUND — 6 issues, 0 critical)
- Fixed [IMPORTANT]: Cost estimate now shows range ($0.04-0.08) since Gemini tile count varies. Added note to use `countTokens` API during calibration.
- Fixed [IMPORTANT]: Added stream-and-convert constraint — extract one image at a time, delete raw before next. Peak disk ~2.2GB.
- Fixed [IMPORTANT]: Added explicit sequential HEIC processing constraint (one at a time with await) to prevent memory pressure.
- Fixed [MINOR]: Status polling only starts after /process returns success. Vercel returns "starting" status if Fly.io unreachable.
- Fixed [MINOR]: Clarified MVP uses single PUT upload (no multipart). Documented limitation: connection drop requires full restart.
- Fixed [MINOR]: Corrected Fly.io free trial to "2 VM hours or 7 days, whichever comes first."

### Post-review update: Resume from checkpoint
- Replaced "retry from scratch" crash recovery with R2-based checkpointing.
- Photos + scores saved to R2 incrementally. On retry, worker checks R2 for existing work and skips it.
- No re-upload needed — zip stays in R2 for 24hrs.
- Resolved open decisions: Hono (worker framework), @aws-sdk/client-s3 (R2 SDK), no queue system.
