# Implementation Plan: Slice 1 — Upload Zip and See Photos in Grid

## Overview

Stand up the entire pipeline from zero: artist uploads a zip on desktop Chrome → zip goes to R2 → Fly.io extracts and resizes photos → thumbnails go to R2 → frontend displays a 3-column grid. No scoring, no download, no cut line yet.

## Dependency Graph

```
Task 1: Project scaffolding (Next.js + worker)
    │
    ├── Task 2: R2 bucket + presigned URL helpers
    │       │
    │       ├── Task 3: Upload API + frontend upload UI
    │       │
    │       └── Task 4: Worker zip processing pipeline
    │               │
    │               └── Task 5: Process API + status polling
    │                       │
    │                       └── Task 6: Photo grid display
    │
    └── Task 7: Fly.io deployment + end-to-end test
```

## Task List

### Phase 1: Foundation

---

#### Task 1: Project scaffolding

**Description:** Initialize the Next.js frontend and the Fly.io worker as two separate packages in one repo. Set up TypeScript, Tailwind, linting, and the worker Dockerfile.

**Acceptance criteria:**
- [ ] `npm run dev` starts Next.js on localhost:3000 with a blank page
- [ ] `npm run build` succeeds with zero errors
- [ ] `cd worker && npm run dev` starts Hono server on localhost:8080 with a health endpoint
- [ ] `cd worker && docker build .` succeeds
- [ ] TypeScript strict mode enabled in both packages

**Verification:**
- [ ] `npm run build` exits 0
- [ ] `curl localhost:8080/health` returns `{ "status": "ok" }`
- [ ] Open localhost:3000 in Chrome — blank page renders

**Dependencies:** None

**Files created:**
- `package.json`, `tsconfig.json`, `next.config.js`, `tailwind.config.ts`
- `src/app/layout.tsx`, `src/app/page.tsx`
- `worker/package.json`, `worker/tsconfig.json`, `worker/Dockerfile`, `worker/fly.toml`
- `worker/src/server.ts` (Hono with `/health` endpoint)
- `.gitignore`, `CLAUDE.md`

**Estimated scope:** M (8 files, but all boilerplate)

---

#### Task 2: R2 presigned URL helpers

**Description:** Create shared R2 helper modules for both Vercel (presigned URL generation) and the worker (download/upload). Use `@aws-sdk/client-s3` with R2 endpoint.

**Acceptance criteria:**
- [ ] `generateUploadUrl(sessionId)` returns a presigned PUT URL for `sessions/{id}/upload.zip`
- [ ] `generateDownloadUrl(key)` returns a presigned GET URL for any R2 key
- [ ] `uploadToR2(key, buffer)` uploads a buffer to R2
- [ ] `listSessionKeys(sessionId, prefix)` lists keys under a session prefix
- [ ] All functions use environment variables for R2 credentials (no hardcoded keys)

**Verification:**
- [ ] Unit test: mock S3Client, verify correct commands are constructed
- [ ] Manual: set R2 env vars locally, call `generateUploadUrl()`, verify URL format

**Dependencies:** Task 1 (for directory structure; code is independent)

**Files created:**
- `src/lib/r2.ts` (Vercel-side: presigned URLs)
- `worker/src/r2.ts` (worker-side: download/upload/list)
- `src/lib/config.ts` (shared config: R2 bucket name, region, etc.)
- `worker/src/config.ts` (worker config)

**Estimated scope:** S (4 files)

---

### Checkpoint: Foundation
- [ ] Next.js dev server runs
- [ ] Worker health endpoint responds
- [ ] R2 helpers exist with unit tests
- [ ] Review before proceeding

---

### Phase 2: Upload Pipeline

---

#### Task 3: Upload API route + frontend upload UI

**Description:** Build the upload screen: file picker that accepts `.zip` files, "Curate" button, and upload progress bar. The API route generates a presigned R2 URL, and the browser uploads directly to R2 via XHR with progress events.

**Acceptance criteria:**
- [ ] Upload screen shows file picker + "Curate" button
- [ ] Only `.zip` files are accepted (file input `accept` attribute)
- [ ] After file selection, file name + size are displayed
- [ ] `POST /api/upload` returns `{ uploadUrl, sessionId }`
- [ ] Browser uploads zip directly to R2 via XHR PUT to the presigned URL
- [ ] Upload progress (%) is shown during upload
- [ ] After upload completes, browser redirects to `/session/{sessionId}`

**Verification:**
- [ ] Open localhost:3000 in Chrome, select a small test zip (~5MB)
- [ ] See progress bar fill to 100%
- [ ] Verify zip exists in R2 (check via `aws s3 ls` or Cloudflare dashboard)
- [ ] Browser navigates to `/session/{sessionId}`

**Dependencies:** Task 1, Task 2

**Files created/modified:**
- `src/app/page.tsx` (upload screen)
- `src/components/UploadZone.tsx` (file picker + progress)
- `src/app/api/upload/route.ts` (presigned URL generation)
- `src/app/session/[id]/page.tsx` (placeholder for processing/grid screen)

**Estimated scope:** M (4 files)

---

#### Task 4: Worker zip processing pipeline

**Description:** Build the core worker pipeline: download zip from R2, extract with yauzl-promise (async/await API, maintained fork of yauzl), convert HEIC via heic-convert, resize with sharp to 1024px + 300px thumbnails, upload results to R2. Sequential processing (one photo at a time). Checkpoint to R2 for resume. Write `manifest.json` to preserve extraction order.

**Acceptance criteria:**
- [ ] `POST /process` accepts `{ sessionId, r2ZipPath }`, returns **202 Accepted within 1 second**, then processes in background
- [ ] Downloads zip to `/tmp/sessions/{sessionId}/upload.zip`
- [ ] Extracts photos one at a time using `yauzl-promise` (stream-and-convert)
- [ ] Filters: only `.jpg/.jpeg/.png/.webp/.heic/.heif`, skips `__MACOSX/` and `._*`, skips <50KB
- [ ] HEIC files converted via heic-convert before sharp
- [ ] Each photo resized to 1024px JPEG (quality 90) + 300px thumbnail (quality 80)
- [ ] Results uploaded to R2: `sessions/{id}/photos/{name}.jpg` and `sessions/{id}/thumbs/{name}.jpg`
- [ ] **Duplicate filenames** from nested folders are disambiguated (e.g., `ceremony/photo.jpg` → `ceremony_photo.jpg`)
- [ ] **Manifest file** written to R2: `sessions/{id}/manifest.json` — array of photo names in extraction order
- [ ] Max 600 photos enforced
- [ ] `GET /status/{sessionId}` returns `{ status, photosExtracted, totalEntries }`
- [ ] On resume: checks R2 for existing photos, skips already-processed
- [ ] **Self-shutdown:** After job completes and 5 minutes of no new requests, worker calls `process.exit(0)` to stop the VM

**Verification:**
- [ ] Unit test: mock yauzl-promise + sharp, verify filtering logic (macOS forks, extension filter, size filter, duplicate names)
- [ ] Integration test: process a real test zip with 5 JPEGs + 2 HEICs + 1 PDF + `__MACOSX/` + nested folder with duplicate name → verify only 7 photos in R2, correct dimensions, no name collisions
- [ ] `curl -X POST localhost:8080/process -d '{"sessionId":"test","r2ZipPath":"..."}' ` → returns 202 immediately → check R2 for results after processing

**Dependencies:** Task 2

**Files created:**
- `worker/src/processor.ts` (zip extract + image processing pipeline)
- `worker/src/server.ts` (add `/process` and `/status` endpoints)
- `worker/src/__tests__/processor.test.ts`

**Estimated scope:** L (3 files but complex logic — this is the hardest task)

---

### Checkpoint: Upload Pipeline
- [ ] Can upload a zip from Chrome → appears in R2
- [ ] Worker can process a zip → photos + thumbnails in R2
- [ ] Tests pass for filtering logic + HEIC conversion
- [ ] Review before connecting frontend to worker

---

### Phase 3: Connect and Display

---

#### Task 5: Process API + status polling

**Description:** Connect the frontend to the worker. After zip upload completes, the session page calls `POST /api/process` which forwards to Fly.io. The frontend then polls `GET /api/status` every 2 seconds and displays processing progress.

**Acceptance criteria:**
- [ ] `POST /api/process/{sessionId}` forwards to Fly.io worker, which returns 202 Accepted immediately. Vercel route uses `export const maxDuration = 30` to handle cold start latency.
- [ ] `GET /api/status/{sessionId}` proxies to Fly.io, returns progress JSON. Uses `export const maxDuration = 10`.
- [ ] If Fly.io is unreachable (cold starting), status returns `{ status: "starting" }` (not an error)
- [ ] Session page shows three-phase progress: "Uploading..." → "Extracting and processing..." → complete
- [ ] Real-time count updates ("Processing 42 of 100 photos...")
- [ ] Polling only starts after `/api/process` returns success

**Verification:**
- [ ] Upload a zip in Chrome → see progress through all phases
- [ ] Processing count updates every 2 seconds
- [ ] Kill worker mid-processing → frontend shows "starting" status, not a crash

**Dependencies:** Task 3, Task 4

**Files created/modified:**
- `src/app/api/process/[sessionId]/route.ts`
- `src/app/api/status/[sessionId]/route.ts`
- `src/app/session/[id]/page.tsx` (add polling + progress display)
- `src/components/ProcessingStatus.tsx`
- `src/lib/flyio.ts` (Fly.io HTTP client helper)

**Estimated scope:** M (5 files)

---

#### Task 6: Photo grid display

**Description:** After processing completes, display all photos in a 3-column grid using 300px thumbnails from R2. No scoring, no cut line — just the raw grid in upload order.

**Acceptance criteria:**
- [ ] When status is "complete", session page switches from progress to grid view
- [ ] Grid shows 3-column CSS grid of 300px thumbnails
- [ ] Thumbnails load via presigned R2 URLs
- [ ] Grid is scrollable for 100+ photos
- [ ] Photos display in extraction order (read from `sessions/{id}/manifest.json`, not R2 key listing which is lexicographic)

**Verification:**
- [ ] Upload a zip with 20+ photos in Chrome → see all photos in grid after processing
- [ ] Thumbnails are sharp and load without errors (check Chrome DevTools network tab)
- [ ] Grid scrolls smoothly

**Dependencies:** Task 5

**Files created/modified:**
- `src/app/api/results/[sessionId]/route.ts` (returns thumbnail URLs)
- `src/components/PhotoGrid.tsx`
- `src/app/session/[id]/page.tsx` (switch to grid when complete)

**Estimated scope:** S (3 files)

---

### Checkpoint: Slice 1 Complete (local)
- [ ] Full flow works on localhost: upload zip → processing progress → photo grid
- [ ] HEIC, JPEG, PNG, WebP photos all display correctly
- [ ] macOS resource forks and non-image files are skipped
- [ ] All tests pass
- [ ] Review before deploying

---

### Phase 4: Deploy

---

#### Task 7: Fly.io deployment + end-to-end test

**Description:** Deploy the worker to Fly.io. Set secrets. Configure R2 CORS with explicit headers (no wildcards — R2 doesn't support `*` for AllowedHeaders). Deploy frontend to Vercel. Test full flow against real infrastructure.

**Acceptance criteria:**
- [ ] Worker deployed to Fly.io with `fly deploy`
- [ ] Fly.io secrets set: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `AUTH_SECRET`
- [ ] `fly.toml` configured with `auto_stop_machines = "off"` (worker manages its own shutdown via `process.exit(0)` after idle timeout — Fly Proxy autostop would kill the VM during background processing since `/process` returns 202 immediately)
- [ ] `fly.toml` configured with `auto_start_machines = true` (VM auto-starts on incoming HTTP request)
- [ ] R2 bucket exists with **explicit** CORS policy (R2 does not support wildcard AllowedHeaders):
  ```json
  {
    "AllowedOrigins": ["https://your-app.vercel.app", "http://localhost:3000"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["content-type", "content-length"],
    "MaxAgeSeconds": 3600
  }
  ```
- [ ] R2 lifecycle rule: delete objects after 24 hours
- [ ] Vercel deployment succeeds with environment variables set
- [ ] Full flow works: upload zip on Vercel URL → Fly.io processes → grid displays

**Verification:**
- [ ] Open deployed Vercel URL in Chrome desktop
- [ ] Upload a test zip with ~20 photos (mixed JPEG + HEIC if available)
- [ ] See processing progress update in real time
- [ ] See photo grid with all processed photos
- [ ] Check Fly.io logs: VM started on request, processed, auto-stopped after idle

**Dependencies:** Tasks 1-6

**Files modified:**
- `worker/fly.toml` (autostart/autostop config, secrets references)
- Vercel project settings (env vars)
- R2 bucket config (CORS, lifecycle rule — via Cloudflare dashboard)

**Estimated scope:** S (config changes + deployment commands)

---

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Fly.io autostop kills VM during background processing | **Critical** | `auto_stop_machines = "off"` in fly.toml. Worker self-terminates via `process.exit(0)` after 5 min idle. |
| Vercel free tier 10s function timeout on process proxy | **Critical** | Worker `/process` returns 202 within 1s. Vercel route uses `maxDuration = 30` for cold start. |
| R2 CORS blocks browser upload (AllowedHeaders wildcard not supported) | High | Explicit CORS config with listed headers. Test with `localhost:3000` during dev. |
| HEIC conversion slow with heic-convert (pure JS) | Med | Test with real HEIC photos early (Task 4). If >5s per photo, consider custom libvips build. |
| 2GB RAM tight for large HEIC photos | Med | Sequential processing enforced in Task 4. Monitor memory via `fly logs` in Task 7. |
| Duplicate filenames from nested zip folders | Low | Disambiguate by prefixing folder name (e.g., `ceremony_photo.jpg`). |

## Test Data

Create a small test zip (~5MB) for local development:
- 5 JPEG photos (various sizes)
- 2 HEIC photos (from an iPhone if available)
- 1 PNG screenshot
- 1 PDF (should be skipped)
- 1 `__MACOSX/._photo.jpg` (should be skipped)
- Nested folder with 2 photos inside

This is sufficient for Tasks 1-6. Use real gallery data (from the test URLs in the spec) for Task 7 e2e testing.

---

## Review Log

### Round 1 (ISSUES_FOUND — 7 issues: 2 critical, 3 important, 2 minor)
- Fixed [CRITICAL]: Fly.io autostop would kill VM during background processing. Set `auto_stop_machines = "off"`, worker self-terminates via `process.exit(0)` after 5 min idle.
- Fixed [CRITICAL]: Vercel free tier 10s timeout. Worker `/process` now returns 202 within 1s. Added `maxDuration = 30` to Vercel route for cold start.
- Fixed [IMPORTANT]: Replaced `yauzl` with `yauzl-promise` (v4) — maintained fork with async/await API.
- Fixed [IMPORTANT]: R2 CORS `AllowedHeaders` wildcard doesn't work. Added explicit CORS config with listed headers to Task 7.
- Fixed [IMPORTANT]: Photo ordering — R2 `ListObjectsV2` returns lexicographic order, not insertion order. Added `manifest.json` written during extraction (Task 4), read by results API (Task 6).
- Fixed [MINOR]: Task 2 dependency notation was contradictory. Updated to "Task 1 (for directory structure; code is independent)."
- Fixed [MINOR]: Added nested folder duplicate filename handling — disambiguate by prefixing folder name.
