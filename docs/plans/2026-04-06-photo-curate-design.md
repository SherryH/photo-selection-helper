# Photo Curate — Design Document (v6)

## Problem

A makeup artist receives 300-600 wedding photos via public cloud gallery links (GoFile, Google Drive, Pic-Time, etc.). She manually scrolls through all of them on her phone, saving portfolio-worthy shots one by one. This takes 30-60 minutes per batch. She needs the best photos that showcase her bride makeup work for social media posting.

## Solution

A mobile-first PWA where the artist pastes any public gallery link, an AI-powered universal parser extracts all photos (regardless of source), AI ranks them by makeup portfolio quality, and she downloads the curated set as a zip — ready to post to social media from her Files app.

**Target time:** Under 10 minutes from paste to scored results on screen (excluding download time — zip download depends on file size and network speed).

## Core Flow

1. **Paste link** — artist pastes any public gallery URL (GoFile, Google Drive, Pic-Time, WeTransfer, any site)
2. **AI extracts** — universal parser uses Playwright + Claude Vision to intelligently extract all photos from any page format
3. **AI curates** — model-agnostic scoring pipeline ranks all photos by portfolio quality
4. **Review grid** — photos shown in ranked grid with a "cut line" the artist can adjust
5. **Download** — one tap to download zip to Files app

## UX Screens

### Screen 1: Paste & Go
- Single input field, large and centered
- Paste button pre-fills from clipboard (one tap)
- Big "Curate" button
- No signup, no login
- No source detection needed — universal parser handles any link

### Screen 2: Processing
- Two-phase progress:
  - Phase 1: "Extracting photos from link..." (parser phase)
  - Phase 2: "Scoring 412 photos..." (AI scoring phase)
- Real-time count as photos are found and scored (frontend polls every 2 seconds)
- Estimated time remaining (scoring phase only — calculated from photos_scored / total_photos x average_time_per_batch)
- **Cancel button** — sets a cancel flag in Redis; worker checks flag between batches, stops processing, cleans up R2 storage
- Processing continues server-side if phone is locked
- **Resume mechanism:** session URL (e.g., `/session/{uuid}`, valid 24hrs) — if she closes the browser, she can reopen the same URL to check progress or retrieve results. Session IDs are cryptographically random UUIDs. No auth required (acceptable for single-user MVP; acknowledged as a security tradeoff — anyone with the URL can view results)

### Screen 3: Curated Grid
- 3-column thumbnail grid, large enough to judge faces at a glance
- Ranked best-first (top-left to bottom-right)
- **Adjustable cut line:** AI recommends a selection, but artist can drag the divider or tap "Show more" to include/exclude photos
- Small X on each thumbnail to deselect (one tap)
- Tap a deselected/below-the-line photo to add it back
- Long-press to preview larger without navigating away
- Sticky bottom bar: selected count + "Download" button
- Estimated zip size shown (e.g., "~150MB — WiFi recommended")

### Screen 4: Error States
- **Invalid link:** "We couldn't find photos at this link. Check the URL and make sure it's a public gallery."
- **Password-protected gallery:** "This gallery needs a password." + password input field (see Password Flow below)
- **Parser exhausted (3 retries failed):** "We couldn't automatically extract photos from this site. Try downloading the photos yourself and re-sharing via Google Drive."
- **Processing timeout (>15 min):** "Still working — this is a large gallery. We'll keep processing. Bookmark this page and check back."
- **Partial failure:** "Scored 380 of 412 photos. 32 couldn't be loaded. Showing results for available photos."
- **Gallery too large:** "This gallery has over 800 photos. We'll process the first 600 to keep things fast."
- **Gallery too small (< 5 photos):** Skip scoring, show all photos directly in the grid. No cut line needed.

### Click Savings

| Traditional workflow | Photo Curate |
|---------------------|-------------|
| Tap photo, enlarge, save, go back (4 taps x 100) | "Download" = 1 tap |
| Scroll and select each keeper manually | AI pre-selects, artist only adjusts the cut line |
| Open each photo to judge quality | Grid thumbnails large enough to judge |
| Download one by one | Single zip download |

## Architecture

```
Artist's Phone (PWA)
  |
  | HTTPS
  v
Vercel (Frontend + Light API)
  |-- Serves PWA (Next.js)
  |-- POST /api/curate
  |     → Writes job to Redis queue (session ID, URL, status: "queued")
  |     → Calls Fly.io Machines API to start worker VM (if stopped)
  |     → Returns session ID to frontend
  |-- GET /api/status/:sessionId
  |     → Reads progress from Redis, returns JSON
  |     → Frontend polls this every 2 seconds (NOT SSE — Vercel can't hold long connections)
  |-- GET /api/results/:sessionId
  |     → Returns thumbnail URLs (R2 presigned) + scores from Redis
  |-- POST /api/cancel/:sessionId
  |     → Sets cancel flag in Redis
  |-- POST /api/password/:sessionId
  |     → Writes password to Redis key for this session
  |
  v (Fly.io Machines API — wake on demand)
Fly.io Worker (Heavy Backend, scale-to-zero)
  |
  |-- Polls Redis for queued jobs on startup
  |-- Between each processing batch: checks Redis for cancel flag
  |
  |-- Universal Parser (API + Playwright + Claude Vision)
  |     |-- Tier 0: API shortcut (no browser needed)
  |     |     URL matches drive.google.com? → Google Drive API v3 (instant file listing)
  |     |     Filter: only files with mimeType starting with "image/" and imageMediaMetadata.width ≥ 800
  |     |     Fallback to Tier 2 if API returns 403 (file listing → AI parser needed)
  |     |
  |     |-- Tier 1: Quick DOM analysis (no AI)
  |     |     Check if >10 images with dimensions ≥800x600 on page
  |     |     YES → scroll-and-extract (fast path, skip Claude)
  |     |     NO → fall through to Tier 2
  |     |     Max scroll: 60 iterations or 5 minutes, whichever comes first
  |     |     End detection: no new images found for 3 consecutive scroll attempts
  |     |
  |     |-- Tier 2: AI-powered analysis (Claude Vision)
  |     |     Screenshot page → ask Claude what to do
  |     |     Claude returns action plan (click buttons, navigate folders, etc.)
  |     |     Playwright executes plan
  |     |     Retry up to 3 times if actions fail (re-screenshot, re-ask)
  |     |
  |     |-- Handles: galleries, file listings, subfolders, download buttons,
  |     |   password walls, infinite scroll, bulk download buttons
  |     |
  |     +-- Downloads photos → R2
  |
  |-- Image Processing
  |     |-- If source has multiple sizes: keep closest to 2048px
  |     |-- If only original (3000-6000px): resize to 2048px
  |     |-- Convert all images to JPEG (handles HEIC from iPhones, WebP from web sources)
  |     |-- Generate 1024px JPEG copies for AI scoring
  |     +-- Generate 300px JPEG thumbnails for grid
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
  |     +-- Server-side zip of selected 2048px JPEGs → R2
  |
  |-- Job Queue
  |     +-- Max 1 concurrent job; checks cancel flag between scoring batches
  |     +-- Auto-stops Fly.io VM after job completes and queue is empty
  |
  +-- Progress → Upstash Redis (frontend polls via Vercel)

Shared Services:
  - Cloudflare R2 (temp file storage, 24hr auto-cleanup via lifecycle rule, presigned URLs for access)
  - Upstash Redis (job queue + progress tracking + cancel flags + password relay, 24hr TTL on all keys)
```

## Communication Flow Detail

### Vercel ↔ Fly.io: How They Talk

The two services communicate **indirectly via Redis**, not direct HTTP. This avoids authentication complexity and works naturally with scale-to-zero.

```
1. Artist taps "Curate"
   → Vercel POST /api/curate
   → Writes job to Redis: { sessionId, url, status: "queued" }
   → Calls Fly.io Machines API: POST https://api.machines.dev/v1/apps/{app}/machines/{id}/start
   → Returns sessionId to frontend

2. Fly.io VM starts (1-3s cold start for VM + 5-10s for Playwright/Chromium init)
   → Worker polls Redis for queued jobs
   → Picks up job, sets status: "extracting"
   → Writes progress updates to Redis: { photosFound: 142, status: "extracting" }

3. Frontend polls GET /api/status/:sessionId every 2 seconds
   → Vercel reads from Redis, returns progress JSON
   → No long-lived connection needed (each poll is a fast Redis read)

4. Worker finishes scoring
   → Writes final results to Redis: { scores: [...], thumbnailUrls: [...], status: "complete" }
   → Auto-stops VM if no more queued jobs

5. Artist taps "Download"
   → Vercel generates R2 presigned URL for the zip
   → Frontend opens presigned URL via <a target="_blank"> → Safari downloads
```

### Password-Protected Gallery Flow

```
1. Worker encounters password wall
   → Claude Vision detects needs_password: true
   → Worker writes to Redis: { status: "needs_password", prompt: "Enter gallery password" }
   → Worker pauses, polls Redis for password (checks every 2 seconds, max 5 min timeout)

2. Frontend poll picks up status: "needs_password"
   → Shows password input field to artist
   → Artist types password, taps submit
   → Frontend POST /api/password/:sessionId → writes password to Redis

3. Worker picks up password from Redis
   → Playwright enters password on the page
   → Deletes password from Redis immediately
   → Continues parsing
```

### Cancel Flow

```
1. Artist taps "Cancel"
   → Frontend POST /api/cancel/:sessionId
   → Sets Redis key: cancel:{sessionId} = true

2. Worker checks cancel flag between scoring batches (every 10 photos)
   → Finds cancel flag
   → Stops processing
   → Deletes session files from R2
   → Sets status: "cancelled"
   → Closes Playwright browser
   → Auto-stops VM if no more queued jobs
```

## Tech Stack

| Layer | Choice | Reason |
|-------|--------|--------|
| Frontend | Next.js (latest stable) + PWA | App-like feel, SSR, good mobile support |
| UI | Tailwind CSS + Radix UI | Fast to build, mobile-friendly |
| Image grid | CSS Grid + custom gestures | Simple 3-column grid with deselect overlay and long-press |
| Frontend hosting | Vercel | Free tier, great Next.js support, handles light API routes |
| Worker backend | Fly.io Machines | Firecracker micro-VMs, true scale-to-zero via Machines API, no timeout limits, native Chromium support (no sandbox issues) |
| Progress updates | Polling (GET /api/status every 2s) | Vercel can't hold long SSE connections (10-60s timeout). Polling is simple and reliable. Each poll is a fast Redis read (~1ms). |
| Job state | Upstash Redis | Shared state between Vercel and Fly.io. Job queue, progress, cancel flags, password relay. Free tier sufficient. 24hr TTL on all keys. |
| Universal parser | Google Drive API + Playwright + Claude Vision | API shortcut for Drive links, AI-powered page understanding for everything else |
| AI Scoring | **Model-agnostic** (default: Gemini 2.5 Flash, see Model Selection Strategy) | Swappable via config. Collage scoring: filter + rank in one call |
| Image processing | sharp (Node.js) | Fast JPEG resize/convert. Handles HEIC, WebP, PNG → JPEG |
| Temp storage | Cloudflare R2 | Cheap, 24hr lifecycle rule auto-cleanup, $0 egress (key advantage over S3), presigned URLs for secure access |
| Zip generation | archiver (server-side on Fly.io) | Stream zip creation, upload to R2, serve presigned download link |

## Fly.io Worker Detail

### VM Specification

| Config | Value | Reason |
|---|---|---|
| Machine size | `shared-cpu-2x` with 2GB RAM | Image resizing + Playwright needs 2GB minimum |
| Docker image | Node.js + Playwright (Chromium only) + sharp | ~800MB-1GB image. Install only Chromium, not Firefox/WebKit. |
| Scale-to-zero | VM stopped when idle, started via Machines API | $0 cost when not processing |
| Region | Single region, closest to Cloudflare R2 region | Minimize latency for R2 uploads |
| Cold start | 1-3s (VM) + 5-10s (Chromium init) ≈ **6-13s total** | Acceptable — artist sees "Starting up..." during this time |

### Fly.io Cost (corrected)

| VM Type | Price/second | Price/hour | 50 min/month |
|---|---|---|---|
| `shared-cpu-1x` 256MB | $0.0000022/s | $0.008/hr | $0.007 — **too small** |
| `shared-cpu-2x` 2GB | $0.0000120/s | $0.043/hr | **$0.036** |
| `performance-2x` 4GB | $0.0000350/s | $0.126/hr | $0.105 |

**Actual cost:** ~$0.04/month for 10 jobs (50 min) on `shared-cpu-2x` 2GB. Fly.io's free allowance of $5/month covers this entirely. **$0 out of pocket for MVP.**

When the VM is stopped (between jobs), cost is $0. Only the Docker image stored on Fly.io's registry incurs a negligible storage fee.

### Why Fly.io Over Alternatives

| Platform | Playwright support | Scale-to-zero | Cost (50 min/mo) | Cold start | Verdict |
|---|---|---|---|---|---|
| **Fly.io** | Native (real VM, no sandbox issues) | Yes (Machines API) | ~$0 (free tier) | 6-13s | **Best fit** |
| Google Cloud Run Jobs | Yes (`--no-sandbox` needed) | Yes | ~$0 (free tier) | 5-15s | Good alternative, more GCP setup |
| Hetzner VPS | Native (real VM) | No ($4.35/mo always-on) | $4.35 flat | None | Simplest, but wasteful for MVP |
| Railway | Yes (`--no-sandbox` needed) | Partial | $5/mo floor | 5-15s | $5/mo minimum even for near-zero use |
| Render | Yes | No ($25/mo always-on) | $25 flat | None | Way too expensive |

**Fly.io selected because:** Native Playwright support (no `--no-sandbox` hack), true scale-to-zero ($0 when idle), no timeout limits, and the free $5/month credit covers the entire MVP workload.

**Fallback plan:** If Fly.io becomes problematic, Google Cloud Run Jobs is the closest equivalent (same $0 cost, same scale-to-zero). Main migration cost: replacing Fly Machines API calls with Cloud Run Jobs API calls (~2 hours of work).

## AI-Powered Universal Parser

### Why AI-Powered Instead of Per-Source Parsers

| Per-source parsers (v2 approach) | AI-powered universal parser (v3+) |
|---|---|
| Must reverse-engineer each platform's API | Works on any site that renders in a browser |
| Breaks when site APIs/structure change | Only breaks if site blocks headless Chrome entirely |
| Need separate code for GoFile, Drive, Pic-Time, etc. | One parser handles all sources |
| New source = 50-100 lines of new code + maintenance | New sources work automatically |
| Hard-coded button text ("Download All") breaks on variations | Claude reads the page and understands any button text |
| Cannot handle subfolders without per-site logic | Claude detects and navigates subfolders automatically |

### Three-Tier Parsing Strategy

**Tier 0: API Shortcut (no browser needed)**
- URL matches `drive.google.com/drive/folders/*` → use Google Drive API v3
- List files with API key (free, no OAuth for public folders)
- Filter using `imageMediaMetadata` from API response: width ≥ 800, height ≥ 600, mimeType starts with `image/`
- Returns file IDs + download URLs instantly
- **Note:** Files >100MB may trigger Google's virus scan interstitial — handle by extracting the confirmation token and retrying
- Falls back to **Tier 2** if API returns 403 (Google Drive web UI shows a file listing, not a gallery — needs AI parser)
- Time: 1-3 seconds

**Tier 1: Quick DOM Analysis (no AI)**
- Playwright loads the page and waits for network idle
- **GoFile/NAS URLs** (gofile.me, *.synology.me, *.quickconnect.to): extend initial page load timeout to **120 seconds** and show "Connecting to server..." status message (server may be slow to respond)
- Scans DOM for images matching the photo filter (see below)
- If >10 qualifying images found → scroll-and-extract (fast path, skip Claude)
- If ≤10 qualifying images found → fall through to Tier 2
- **Scroll limits:** max 60 scroll iterations or 5 minutes, whichever comes first. Stop early if no new images found for 3 consecutive scroll attempts.
- Time: 10-60 seconds (page load + scroll + extract)

**Tier 2: AI-Powered Analysis (Claude Vision)**
- Activated when Tier 1 finds ≤10 qualifying images (likely a file listing, folder view, or download page)
- Screenshots the current page
- Sends to Claude Vision with prompt:
  ```
  You are helping download all photos from this page.
  Analyze the screenshot and return a JSON action plan:
  {
    "page_type": "gallery" | "file_list" | "folder_view" | "download_page" | "password_wall" | "unknown",
    "photos_visible": number,
    "actions": [
      {"type": "click", "target": "description of what to click and where"},
      {"type": "scroll", "direction": "down"},
      {"type": "wait", "seconds": 2},
      {"type": "enter_text", "target": "description of input field", "value": "PROMPT_USER"}
    ],
    "has_subfolders": boolean,
    "subfolder_names": ["Ceremony", "Reception", ...],
    "needs_password": boolean
  }
  ```
- Playwright executes the action plan
- If an action fails → re-screenshot → ask Claude again (max 3 retries per page)
- Time: 3-10 seconds per AI call + action execution
- **Parser always uses Claude Sonnet** (not the scoring model) — page understanding requires high intelligence

### Parsing Scenarios Handled

| Scenario | Tier | What Happens |
|---|---|---|
| Google Photos shared album | 1 | Images rendered on page → scroll and extract |
| Pic-Time gallery | 1 | JS-rendered gallery → scroll and extract |
| SmugMug gallery | 1 | Images on page → scroll and extract |
| Google Drive folder | 0 | API returns file list instantly. Falls back to Tier 2 if 403 |
| GoFile download page | 1→2 | Tier 1 tries DOM extraction; if file listing (no rendered images) → Tier 2 AI reads page and clicks download buttons |
| WeTransfer page | 2 | Claude sees "Download" button → clicks it → intercepts zip |
| Folder with subfolders | 2 | Claude detects subfolders → navigates into each → extracts photos from each |
| Password-protected gallery | 2 | Claude detects password field → worker pauses → frontend prompts artist → password relayed via Redis |
| Unknown site with photos | 1→2 | Tries DOM extraction first, falls back to AI if insufficient photos found |

### Subfolder Handling

```
Page loaded → Claude detects 3 subfolders: "Ceremony", "Reception", "Portraits"

Queue: [/Ceremony, /Reception, /Portraits]

Process /Ceremony:
  → Load subfolder page
  → Tier 1 check: 150 photos found → extract all
  → Back to parent

Process /Reception:
  → Load subfolder page
  → Tier 1 check: 180 photos found → extract all
  → Back to parent

Process /Portraits:
  → Load subfolder page
  → Tier 1 check: 70 photos found → extract all

Total: 400 photos extracted from 3 subfolders
Max depth: 3 levels (prevent infinite recursion)
Max total photos: 600 (stop extracting after this limit, show "processing first 600" message)
```

### Failure Handling

```
Action fails (click target not found):
  → Take new screenshot
  → Ask Claude: "I tried [action] but it failed. Here's the current page. What should I do?"
  → Max 3 retries per page

All retries exhausted:
  → Show artist: "We couldn't automatically extract photos from this site."
  → Offer alternatives:
    1. "Open the link and download photos yourself, then re-share via Google Drive"
    2. "Send us a screenshot of the page and we'll improve support"
  → Option 2 helps improve the parser prompt over time
```

### Parser Cost

| Step | Claude Vision calls | Cost |
|---|---|---|
| Tier 0 (Google Drive API) | 0 | $0.00 |
| Tier 1 (gallery — fast path) | 0 | $0.00 |
| Tier 2 — simple page (1 screenshot) | 1 | ~$0.01 |
| Tier 2 — with subfolders (3 folders) | 4+ | ~$0.04-0.08 |
| Tier 2 — complex with retries | 5-10 | ~$0.05-0.10 |

Negligible compared to photo scoring cost. Adds <5% to total batch cost.

## Image Handling Strategy

### Photo Filter (distinguishing real photos from UI elements)

Keep an image only if ALL conditions are true:
1. **Width ≥ 800px AND height ≥ 600px** — eliminates icons, buttons, avatars, logos
2. **File size ≥ 50KB** — eliminates tiny placeholders and spacer images
3. **Aspect ratio between 0.4 and 2.5** — eliminates banners, thin strips, navigation bars
4. **Content-type is raster image** — accept only `image/jpeg`, `image/png`, `image/webp`, `image/heic`, `image/heif`. Reject `image/svg+xml`, `image/gif` (usually animations/UI), and other non-photo types.

Dimensions are the primary filter. File size is secondary confirmation.

**Tier 0 (Drive API) filter:** Uses `imageMediaMetadata.width` and `imageMediaMetadata.height` from the API response (no download needed). Also filters by `mimeType`.

**Tier 1/2 (Playwright) filter:** Uses `naturalWidth` and `naturalHeight` from DOM elements. File size checked after download.

### Image Format

All photos are **converted to JPEG** during processing. Rationale:
- HEIC (from iPhones) is not universally supported by social media platforms
- WebP has limited support in some older Instagram/LINE versions
- JPEG is universally accepted, good quality-to-size ratio
- Conversion done server-side by `sharp` during the resize step (one operation: resize + format convert)

### Resolution Strategy

Photos are stored at **2048px** (longest edge), not original full-resolution. Rationale:

| Platform | Max useful resolution |
|---|---|
| Instagram | 1080 x 1350px |
| Facebook | 2048px wide |
| LINE | 2048px wide |
| TikTok photo mode | 1080px wide |

2048px is sufficient for every social media platform. The artist doesn't need 6000px originals.

| Stage | Resolution | Format | Purpose |
|-------|-----------|--------|---------|
| Download from source | Original (3000-6000px) | Various (HEIC, JPEG, WebP) | Temporary — resized/converted immediately |
| Stored for download | **2048px** (longest edge) | JPEG (quality 90) | Social-media-ready, kept for zip |
| AI scoring (batch collages) | 1024px per photo (2048px collage) | JPEG | Reduces scoring cost, makeup detail still visible |
| Grid thumbnails | 300px | JPEG (quality 80) | Fast loading on mobile |
| Zip download | **2048px** | JPEG | Artist downloads this |

**Impact on zip size:** 100 photos at 2048px JPEG ≈ **120-200MB** (vs 640MB-1.5GB at full resolution). Faster download, less storage, more than enough quality.

### Duplicate Handling

When the source provides the same image at multiple resolutions:
- Group by filename pattern (e.g., `IMG_001_6000.jpg`, `IMG_001_2048.jpg`, `IMG_001_300.jpg`)
- Keep the version **closest to 2048px** without going under
- If only the original (6000px) exists → resize to 2048px server-side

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
  model: 'gemini-2.5-flash',      // swappable per provider
  maxConcurrent: 10,               // parallel API requests
  collageSize: 4,                  // photos per collage (2x2). Set to 2 for 2x1 if detail needed.
};

// Parser always uses Claude Sonnet — page understanding needs high intelligence
export const PARSER_CONFIG = {
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
};
```

### Model Comparison (for scoring — 100 collages / 400 photos)

| Model | Cost/batch | Batch API | JSON enforcement | Aesthetic quality | Speed |
|---|---|---|---|---|---|
| **Gemini 2.5 Flash** (default) | **~$0.13** | No | Native schema | Good — best vision benchmarks | Fastest (~1-2s) |
| GPT-4.1-mini | ~$0.14 | Yes → ~$0.07 | Native structured outputs | Good — balanced | ~1.5-3s |
| Claude Haiku 4.5 | ~$0.28 | Yes → ~$0.14 | Prompt-based (~95-98%) | Good — may be more nuanced | ~1.5-3s |
| Gemini 2.5 Flash-Lite | ~$0.04 | No | Native schema | Fair — lighter model | Fast |
| GPT-4o-mini | ~$0.04 | Yes → ~$0.02 | Native structured outputs | Moderate | ~1.5-3s |
| Claude Sonnet 4.5 | ~$0.84 | Yes → ~$0.42 | Prompt-based | Excellent | ~2-4s |

*Note: Costs are estimates based on current published pricing and token count assumptions. Actual costs depend on exact image token counting per provider. Verify with real API calls during calibration testing.*

**Default: Gemini 2.5 Flash** — best vision benchmarks, native JSON schema enforcement, fastest response time. Switch based on calibration test results (see Testing section).

**Key tradeoffs between top 3 candidates:**
- **Gemini 2.5 Flash** (~$0.13): Best benchmarks, fastest, native JSON. May be more literal/descriptive than evaluative.
- **GPT-4.1-mini** (~$0.14): Solid middle ground, batch API available. Good structured output.
- **Claude Haiku 4.5** (~$0.28): May give more nuanced aesthetic opinions. No native JSON enforcement. 2x more expensive.

**Prompt caching note:** Anthropic and OpenAI offer prompt caching that can reduce repeated system prompt costs by 50-90%. Gemini offers "context caching" which is a different mechanism (you create a cache object). Caching behavior varies by provider — verify actual savings during calibration, don't assume a fixed percentage.

### Single-Pass Batch Collage Scoring

Filter and rank in a single pass using batch collages:

1. Resize all photos to 1024px JPEG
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

**Why single-pass instead of two AI services (Google Vision + Claude Vision):**
- One AI service, one API key, one billing account (simpler)
- Model can filter (no face, blurry) AND rank (aesthetic quality) simultaneously
- Cheaper ($0.04-0.28 vs $3.00-4.30 with Sonnet), fewer moving parts
- No need to maintain two scoring pipelines

### Estimated Cost Per Batch (400 photos)

| Component | Cost (Gemini 2.5 Flash) | Cost (GPT-4.1-mini) | Cost (Claude Haiku 4.5) |
|---|---|---|---|
| Parser (Tier 2, Claude Sonnet) | ~$0.01-0.10 | ~$0.01-0.10 | ~$0.01-0.10 |
| Scoring (100 collages) | ~$0.13 | ~$0.14 | ~$0.28 |
| Fly.io compute (5 min) | ~$0.004 | ~$0.004 | ~$0.004 |
| R2 storage + egress | $0.00 | $0.00 | $0.00 |
| **Total per batch** | **~$0.15-0.23** | **~$0.15-0.24** | **~$0.29-0.38** |
| **10 batches/month** | **~$2.00** | **~$2.10** | **~$3.50** |
| **100 users x 10 batches/mo** | **~$200** | **~$210** | **~$350** |

### Rate Limiting Strategy
- Scoring model: max 10 concurrent requests, queue the rest
- Retry with exponential backoff on transient failures
- Skip individual collage on 3 consecutive failures (log it, don't block the batch)

## Download Strategy

### Zip Download to Files App
- Server generates zip of selected photos (2048px JPEGs) on R2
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
- **$0 egress:** R2 does not charge for data transfer out. This is a key advantage over S3 for serving zip downloads.

### On-Demand Cleanup (in code)
- After artist downloads zip → API call deletes that session's folder on R2
- After artist taps "Cancel" on processing screen → worker stops, deletes session folder
- Frees space immediately instead of waiting for lifecycle rule

### Redis TTL
- All Redis keys have a **24hr TTL** matching the R2 lifecycle rule
- Job state, progress data, scores, cancel flags — all auto-expire
- Prevents stale data accumulation in Redis free tier

### Storage Estimates
- Per session: 400 photos at 2048px JPEG ≈ 400MB (+ 1024px scoring copies + 300px thumbnails ≈ 500MB total)
- Cleanup within 24hrs guaranteed
- R2 free tier: 10GB storage, 10M Class B reads/mo, 1M Class A writes/mo — sufficient for single-user MVP

## Security Considerations (MVP)

| Concern | Status | Mitigation |
|---|---|---|
| Session URL = bearer token (anyone with URL sees photos) | Accepted for MVP | Cryptographically random UUIDs (128-bit). No sensitive data beyond the photos themselves. |
| Fly.io worker authentication | Via Redis | Vercel and Fly.io share a Redis instance. No direct HTTP between them. Worker only processes jobs from Redis. |
| R2 bucket access | Private + presigned URLs | No public bucket. All access via time-limited presigned URLs (1hr for zip, 24hr for thumbnails). |
| Playwright browsing arbitrary URLs | Accepted risk | Fly.io VMs provide process isolation. Playwright timeout (120s max per page). Max 600 photos per session limits resource consumption. |
| HTTP test URL (gofile.me) | Noted | Test URL uses HTTP, not HTTPS. Data in transit is unencrypted. Acceptable for non-sensitive wedding photos in MVP. |

## Testing & Calibration Plan

### Test Data Sources (real wedding photo galleries)

These are real links from the artist's actual workflow. Use them for all integration testing and model calibration:

| Source | URL | Type | Expected parser tier |
|---|---|---|---|
| GoFile | `http://gofile.me/6Xgav/5GTVYyAZk` | File hosting / download page | Tier 1→2 (try DOM, likely needs AI to navigate file listing and click downloads) |
| Google Drive | `https://drive.google.com/drive/folders/13704Qw74OC2Qo1r-mwEDU8B3zkToZ-A0?usp=sharing` | Public shared folder | Tier 0 (Drive API) |
| Pic-Time | `https://malone_photogaphy_5.pic-time.com/WnQVIhnaSRs0s` | JS-rendered gallery | Tier 1 (DOM extraction) or Tier 2 (if login/gallery wall) |

*Note: The Pic-Time URL contains a typo in the photographer's name ("photogaphy" not "photography") — this is the actual account name, not a document error.*

### Phase 1: Parser Integration Tests (build phase)

Test each link during development to validate the three-tier parser:

**Test 1A — GoFile (gofile.me)**
- Determine whether gofile.me renders photos in the DOM or shows a file listing
- If file listing: verify Tier 2 activates and Claude can navigate the page
- If download buttons: verify Playwright can click and intercept downloads
- Test page load timeout (gofile.me may be slow)
- Confirm photo filter correctly distinguishes photos from file icons
- **Expected challenges:** GoFile may require guest token, download links may be temporary, page structure may change

**Test 1B — Google Drive**
- Verify Tier 0 activates (Drive API direct)
- Test file listing with API key (no OAuth)
- Verify `imageMediaMetadata` is available for dimension filtering
- Verify download URLs work for image files
- Test with files >100MB (virus scan interstitial handling)
- Test fallback to Tier 2 if API returns 403
- **Expected challenges:** Download quota limits on popular folders, large file handling

**Test 1C — Pic-Time**
- Verify Tier 1 activates (JS-rendered gallery with images in DOM)
- Test scroll-and-extract on Pic-Time's infinite scroll / lazy loading
- If Pic-Time requires login/password → verify password flow via Redis relay
- Check if images are watermarked or reduced resolution
- Measure actual image dimensions available (may only serve thumbnails without purchase)
- **Expected challenges:** JS-heavy SPA, possible anti-scraping, lazy loading, watermarks

### Phase 2: Model Calibration Test (before choosing default model)

**Purpose:** Find which scoring model best matches the artist's own taste for "good makeup portfolio photos."

**Method:**
1. Extract 50 photos from the test galleries above (mix of ceremony, portrait, group shots)
2. Ask the artist to manually rank her top 20 favorites (ground truth)
3. Score all 50 with each candidate model using identical prompt:
   - Gemini 2.5 Flash
   - GPT-4.1-mini
   - Claude Haiku 4.5
   - (Optional: Claude Sonnet 4.5 as quality ceiling baseline)
4. Compare each model's top 20 against the artist's top 20
5. Measure: overlap count (how many of artist's picks are in model's top 20)
6. Pick the model with highest overlap as default
7. **Record actual API costs** per model during this test — verify the cost estimates in this document

**Also test during calibration:**
- 2x2 collage (4 photos, each shown at 1024px in a 2048px collage) vs 2x1 collage (2 photos, each at 1024px in a 2048x1024 collage) — does collage size affect scoring consistency for makeup detail?
- Prompt variations — test 2-3 prompt phrasings to find which produces the most differentiated scores (avoid all-80s clustering)
- Score distribution — check if scores use the full 0-100 range or cluster in a narrow band

### Phase 3: End-to-End Smoke Test (pre-launch)

Full pipeline test with each test link:
1. Paste link → parser extracts photos → verify count matches source
2. Scoring pipeline runs → verify all photos get scores → check score distribution
3. Grid displays correctly on iPhone (Safari + PWA mode)
4. Adjustable cut line works — can include/exclude photos
5. Download zip → verify zip contains correct photos at 2048px JPEG
6. Zip opens in Files app → photos are accessible → can be shared to Instagram
7. Test cancel flow mid-processing
8. Test resume flow (close browser, reopen session URL)
9. Test on slow network (3G simulation) — does polling still work?

## MVP Scope

### In scope
- AI-powered universal link parser (Playwright + Claude Vision)
- Handles: galleries, file listings, subfolders, download pages, password-protected galleries
- Model-agnostic batch collage scoring (single-pass filter + rank)
- Mobile-optimized grid with adjustable cut line
- Long-press preview
- Zip download via Safari to Files app (presigned R2 URLs)
- Cancel button on processing screen (via Redis flag)
- Password relay for protected galleries (via Redis)
- Polling progress updates (GET /api/status every 2s)
- Session URL for resume (24hr validity, UUID)
- PWA installable on home screen
- Error states including password prompt, gallery too large/small
- R2 auto-cleanup (lifecycle rule + on-demand) with presigned URL access
- Vercel (frontend) + Fly.io Machines (worker, scale-to-zero) split architecture
- Upstash Redis for job queue, progress, cancel flags, password relay (24hr TTL on all keys)
- Photo limit: max 600 photos per session
- All images converted to JPEG during processing

### Out of scope (future)
- User accounts and authentication
- Direct social media posting
- Billing / subscription
- Photo editing
- Custom scoring preferences / weights
- Batch processing (multiple galleries at once)
- Parser prompt improvement from user-submitted screenshots
- Near-duplicate detection (perceptual hashing)

## Key Technical Risks

1. **GoFile page structure** — GoFile may change its page layout, require authentication tokens, or block headless Chrome. Mitigation: Tier 2 AI parser adapts to any layout. If GoFile blocks automation entirely → show error with guidance to re-share via Google Drive.
2. **Anti-bot / CAPTCHA on gallery sites** — some sites may block headless Chrome. Mitigation: use `playwright-extra` with stealth plugin. If CAPTCHA detected → show error with guidance to re-share via Google Drive.
3. **Processing time** — universal parser + AI scoring = 5-9 min for 400 photos (plus 6-13s cold start). Mitigation: polling progress updates, server-side processing survives phone lock, session URL for resume, cancel button.
4. **Claude Vision action plan accuracy** — AI may misidentify page elements. Mitigation: retry loop (re-screenshot + re-ask up to 3 times), graceful failure with user guidance.
5. **Cost at scale** — ~$0.20/batch is fine for one user, but 100 users x 10 batches/month = ~$200/mo. Mitigation: add usage limits or pricing before scaling.
6. **R2 storage spikes** — 500MB per session, multiple concurrent sessions could spike. Mitigation: 24hr lifecycle rule, on-demand cleanup after download, max 600 photos per session, monitor usage.
7. **Fly.io cold start** — VM start (1-3s) + Chromium init (5-10s) = 6-13s before processing begins. Mitigation: show "Starting up..." in progress UI. Acceptable for a tool used a few times per month.
8. **Vercel ↔ Fly.io communication** — indirect via Redis (no direct HTTP). Mitigation: Upstash Redis (free tier, <1ms reads). If Redis is down, both services fail gracefully.
9. **Scoring model quality unknown** — no benchmarks for aesthetic photo judgment. Mitigation: calibration test with real photos and artist's manual ranking before choosing default model. Model swappable via config.
10. **Collage resolution tradeoff** — 2x2 collages show each photo at 1024px within a 2048px collage. If makeup detail is still insufficient, switch to 2x1 (doubles API calls, still cheap). Test in calibration phase.
11. **Pic-Time watermarks** — Pic-Time may serve watermarked/low-res images to non-purchasers. If so, the tool can only score what's available. Mitigation: detect and warn if all extracted images are below a resolution threshold.
12. **Google Drive download quotas** — popular shared folders may get throttled (403 "Download quota exceeded"). Mitigation: retry with exponential backoff, warn user if persistent.

## Decisions Log

| Decision | Rationale |
|----------|-----------|
| PWA with zip download to Files app, no Capacitor | Artist posts to social media from Files app — camera roll not needed. Zip downloads via Safari. No app store needed. Capacitor adds complexity without benefit. |
| Vercel + Fly.io split (not Vercel-only) | Vercel serverless functions timeout at 10-60s. Photo processing takes 5-9 min and needs 2GB+ memory. Fly.io Machines: Firecracker micro-VMs, true scale-to-zero ($0 when idle), no timeout limits, native Chromium support (no `--no-sandbox` hack). |
| Fly.io over Railway/Render/Cloud Run | Native Playwright support (no sandbox issues), true scale-to-zero, free $5/mo credit covers MVP. Railway has $5/mo floor. Render is $25/mo. Cloud Run works but has more GCP setup complexity. |
| Polling (not SSE) for progress | Vercel serverless functions timeout at 10-60s — cannot hold a multi-minute SSE connection. Polling every 2s via GET /api/status is simple, reliable, and each request is a fast Redis read (~1ms). |
| Redis as communication bus (not direct HTTP) | Vercel and Fly.io never talk directly. Redis is the shared bus for job queue, progress, cancel flags, and password relay. Avoids auth complexity between services. |
| AI-powered universal parser (not per-source parsers) | Per-source parsers break when site structures change and require ongoing maintenance. Claude Vision can read any page and decide what to do. Cost is negligible (~$0.01-0.10 per session). |
| Three-tier parsing (API → DOM → AI) | Google Drive has a free API — use it directly for instant results. Most gallery sites render images in DOM — no AI needed. AI only activates for file listings, folder views, and download pages. |
| Tier 0 fallback → Tier 2 (not Tier 1) | Google Drive's web UI shows a file listing (not a photo gallery). If the API returns 403, Playwright would see file names and download buttons — this needs AI (Tier 2) to navigate, not DOM image extraction (Tier 1). |
| Model-agnostic scoring (default: Gemini 2.5 Flash) | No benchmarks exist for aesthetic photo judgment. Build pipeline to swap models via config. Default to Gemini 2.5 Flash (best vision benchmarks + native JSON + fastest). Run calibration test with real photos before final choice. |
| Separate models for parser vs scoring | Parser (page understanding) needs high intelligence → Claude Sonnet. Scoring (structured photo ranking) is simpler → cheaper mid-tier model sufficient. Different tasks, different cost profiles. |
| Single-pass collage scoring (not two-service pipeline) | One AI call handles both filtering (no face, blur) AND ranking (aesthetics). Simpler than Google Vision + Claude Vision. Cheaper ($0.04-0.28 vs $3.00-4.30). Fewer moving parts. |
| All images converted to JPEG | HEIC (iPhones) and WebP (web) have inconsistent social media support. JPEG is universally accepted. Conversion is a single `sharp` operation during resize. |
| 2048px resolution (not full original) | Social media max is 2048px. Reduces zip from ~1GB to ~150MB. Faster download, less storage, same posting quality. |
| Dimension-based photo filter (primary) | Dimensions are more reliable than file size for distinguishing real photos from icons. Explicit raster image content-type check (excludes SVGs, GIFs). |
| Presigned R2 URLs (not public bucket) | All R2 objects are private. Thumbnails and zip served via time-limited presigned URLs. Prevents unauthorized access to photos. |
| Zip-only download (no camera roll save) | Artist posts to social media from Files app, not camera roll. One download method keeps the code simple. PWA opens Safari for large zip downloads. |
| `<a target="_blank">` for Safari download | More reliable than `window.open()` across iOS versions for PWA-to-Safari handoff. |
| Max 600 photos per session | Prevents excessive processing time (>15 min) and R2 storage spikes (>3GB). Covers the artist's typical 300-600 range. |
| Adjustable cut line instead of fixed 80-100 | Different weddings produce different numbers of good photos. AI ranks all, artist decides where to cut. |
| CSS Grid instead of react-photo-album | Need fixed 3-column layout with custom overlays and gestures. A library adds complexity without benefit here. |
| R2 lifecycle rule + on-demand cleanup | Lifecycle rule is zero-code safety net. On-demand cleanup frees space immediately after download or cancel. |
| Redis 24hr TTL on all keys | Matches R2 lifecycle. Prevents stale data in Redis free tier. Job state, progress, scores — all auto-expire. |
| 10 concurrent scoring requests | Balances speed (~15-30s of API time for 400 photos) vs rate limits. Configurable per provider. |
| Upstash Redis for all shared state | Lightweight, free tier sufficient, <1ms reads. Single shared bus between Vercel and Fly.io: job queue, progress, cancel, password relay. |
| Max 1 concurrent worker job | Fly.io VM has 2GB RAM. Concurrent image processing sessions would exhaust memory. Queue additional jobs. Scale horizontally (spin up more VMs) in future. |
| Tier 1 threshold: >10 images (not >20) | A gallery with 15 legitimate photos shouldn't fall through to expensive Tier 2. Lower threshold reduces unnecessary AI parser calls. |
