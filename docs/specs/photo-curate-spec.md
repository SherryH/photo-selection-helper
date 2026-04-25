# Spec: Photo Curate MVP

## Objective

A mobile-first PWA where a makeup artist uploads a zip of wedding photos, AI ranks them by makeup portfolio quality, and she downloads the curated set as a zip — ready to post to social media from her Files app.

**Primary user:** A single makeup artist who processes 300-600 wedding photos per batch, a few times per month.

**Success criteria:**
- Upload a 50MB zip of 100 photos → see ranked grid with scores within 5 minutes
- Adjust selection via cut line → download curated zip to Files app in one tap
- Works on iPhone Safari + PWA standalone mode
- Total infrastructure cost under $1/month for single-user MVP
- HEIC photos from iPhones are handled correctly

## Tech Stack

| Layer | Choice | Version |
|-------|--------|---------|
| Frontend framework | Next.js + PWA | Latest stable |
| UI | Tailwind CSS + Radix UI | Latest stable |
| Frontend hosting | Vercel | Free tier |
| Worker backend | Fly.io Machines | Pay-as-you-go |
| AI scoring | Gemini 2.5 Flash-Lite | Via Google AI SDK |
| Image processing | sharp + heic-convert | Latest stable |
| Zip handling | yauzl-promise (unzip) + archiver (zip) | Latest stable |
| Temp storage | Cloudflare R2 | Free tier |
| Language | TypeScript | 5.x |

## Commands

```bash
# Frontend (Vercel/Next.js)
Build:    npm run build
Dev:      npm run dev
Lint:     npm run lint
Test:     npm test

# Worker (Fly.io)
Build:    docker build -t photo-curate-worker ./worker
Deploy:   fly deploy --config worker/fly.toml
Logs:     fly logs --app photo-curate-worker
Secrets:  fly secrets set GEMINI_API_KEY=xxx --app photo-curate-worker
```

## Project Structure

```
photo-selection-helper/
├── docs/
│   ├── plans/                      # Design docs
│   └── specs/                      # This spec + slice specs
├── src/                            # Next.js frontend (Vercel)
│   ├── app/
│   │   ├── page.tsx                # Screen 1: Upload
│   │   ├── session/[id]/page.tsx   # Screen 2-3: Processing → Grid
│   │   └── api/
│   │       ├── upload/route.ts     # POST: generate presigned R2 URL
│   │       ├── process/[sessionId]/route.ts  # POST: trigger Fly.io
│   │       ├── status/[sessionId]/route.ts   # GET: proxy to Fly.io
│   │       ├── results/[sessionId]/route.ts  # GET: scores + thumbnails
│   │       ├── download/[sessionId]/route.ts # GET: presigned zip URL
│   │       └── cancel/[sessionId]/route.ts   # POST: forward to Fly.io
│   ├── components/
│   │   ├── UploadZone.tsx          # File picker + upload progress
│   │   ├── ProcessingStatus.tsx    # Three-phase progress display
│   │   ├── PhotoGrid.tsx           # 3-column ranked grid
│   │   ├── CutLine.tsx             # Adjustable selection divider
│   │   ├── PhotoPreview.tsx        # Long-press overlay preview
│   │   └── BottomBar.tsx           # Selected count + Download button
│   ├── lib/
│   │   ├── r2.ts                   # R2 presigned URL generation
│   │   ├── flyio.ts                # Fly.io HTTP client
│   │   └── config.ts               # Shared config (scoring model, sizes)
│   └── public/
│       └── manifest.json           # PWA manifest
├── worker/                         # Fly.io worker (Docker)
│   ├── Dockerfile
│   ├── fly.toml
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── server.ts               # Hono HTTP server
│       ├── processor.ts            # Zip extract + image processing pipeline
│       ├── scoring.ts              # Collage generation + Gemini API calls
│       ├── config.ts               # Scoring config (model, concurrency, sizes)
│       └── r2.ts                   # R2 download/upload helpers
├── package.json
├── tsconfig.json
├── next.config.js
├── tailwind.config.ts
└── CLAUDE.md
```

## Code Style

TypeScript strict mode. Functional components with hooks. Named exports. No default exports except Next.js pages.

```typescript
// Example: worker/src/processor.ts
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import yauzl-promise from 'yauzl-promise';
import sharp from 'sharp';
import heicConvert from 'heic-convert';
import { SCORING_CONFIG } from './config.js';

interface ProcessedPhoto {
  id: string;
  filename: string;
  thumbnailKey: string;   // R2 key for 300px thumbnail
  photoKey: string;       // R2 key for 1024px JPEG
}

export async function processZip(
  zipPath: string,
  sessionId: string,
  onProgress: (extracted: number) => void,
): Promise<ProcessedPhoto[]> {
  const photos: ProcessedPhoto[] = [];
  // ... sequential extract-and-convert pipeline
  return photos;
}
```

**Naming conventions:**
- Files: `kebab-case.ts` for utilities, `PascalCase.tsx` for components
- Functions: `camelCase`
- Types/interfaces: `PascalCase`
- Constants: `SCREAMING_SNAKE_CASE` for config, `camelCase` for local

## Testing Strategy

| Level | Framework | Location | Coverage |
|-------|-----------|----------|----------|
| Unit (worker) | Vitest | `worker/src/__tests__/` | Processor, scoring logic |
| Unit (frontend) | Vitest + React Testing Library | `src/__tests__/` | Components, hooks |
| Integration | Vitest | `worker/src/__tests__/integration/` | Zip → process → score pipeline |
| E2E | Manual on iPhone | N/A | Upload → grid → download flow |

**What to test:**
- Zip extraction: HEIC, nested folders, macOS forks, >600 photos limit
- Image processing: resize dimensions, JPEG output, HEIC conversion
- Scoring: collage generation (correct 2x2 layout), prompt construction, JSON parsing
- Resume logic: skip already-processed photos, skip already-scored collages
- Frontend: upload progress, polling state machine, grid rendering, cut line logic

**What NOT to test:**
- Gemini API responses (mock in tests, verify in calibration)
- R2 presigned URL generation (tested by integration)
- Fly.io autostart behavior (tested by deployment)

**Calibration test (not automated):**
- 50 real photos scored by Flash-Lite vs Flash vs artist's manual ranking
- Run once before launch, results recorded in docs

## Boundaries

### Always
- Run `npm run lint` and `npm test` before commits
- Process photos sequentially (one at a time) to stay within 2GB RAM
- Download zip to disk before yauzl-promise extraction (no streaming)
- Convert HEIC via heic-convert before passing to sharp
- Use presigned URLs for all R2 access (no public bucket)
- Filter zip entries by extension (skip non-images, `__MACOSX/`, `._*`)

### Ask first
- Changing the scoring model (Flash-Lite → Flash or another provider)
- Changing image resolution (1024px) or quality settings
- Adding new API routes or worker endpoints
- Adding npm dependencies
- Modifying Fly.io VM size or config

### Never
- Commit API keys or secrets to git
- Store photos longer than 24 hours (R2 lifecycle rule enforces this)
- Process more than 600 photos per session
- Accept zips larger than 2GB
- Run multiple image conversions concurrently (OOM risk)

## Implementation Slices

Each slice ships independently and delivers user-testable value.

### Slice 1: Upload zip and see extracted photos in a grid
- Upload zip → R2 → Fly.io processes → thumbnails to R2 → grid displays
- Validates entire pipeline end-to-end
- No scoring, no download

### Slice 2: AI scores photos and grid shows ranked results
- Collage generation + Gemini API + score display
- Grid reorders by score
- Long-press preview with score/reason

### Slice 3: Adjustable cut line and photo selection
- Default cut line (gap detection or top 25%)
- Drag/tap to adjust, deselect/reselect individual photos
- Frontend only

### Slice 4: Download curated zip
- Server-side zip of selected 1024px JPEGs
- Presigned URL download to Files app
- Size estimate in UI

### Slice 5: Cancel, resume, and error handling
- Cancel button, session URL resume
- Error states: empty zip, too large, too many photos
- Processing survives phone lock

### Slice 6: PWA installability and mobile polish
- PWA manifest, home screen install
- Responsive grid, long-press gesture
- Can ship in parallel with any slice

## Resolved Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Queue system | None | Direct HTTP, max 1 job, 429 for extras. No message broker needed. |
| Worker framework | Hono on Node.js | Lightweight (~14KB), runs on Node.js in Docker. Not tied to Cloudflare despite origins. |
| R2 SDK | `@aws-sdk/client-s3` | R2 is S3-compatible — same SDK, same API, just point to R2 endpoint. Works from Fly.io. |
| Temp storage | Cloudflare R2 | Same as S3 but $0 egress. 10GB free tier. Auto-cleanup via 24hr lifecycle rule. |
| Crash recovery | Resume from R2 checkpoint | Photos + scores checkpointed to R2 as they complete. On retry, skip already-processed work. No re-upload needed. |

## Checkpoint & Resume Strategy

Each processing phase saves progress to R2 incrementally:

- **Photo processing:** After each photo is resized/converted, the 1024px JPEG and 300px thumbnail are uploaded to R2 (`sessions/{id}/photos/` and `sessions/{id}/thumbs/`).
- **Scoring:** After each collage batch (4 photos), scores are appended to `sessions/{id}/scores.json` on R2.

On job start (including retry after crash):
1. List R2 keys under `sessions/{id}/photos/` → skip already-processed photos
2. Read `sessions/{id}/scores.json` → skip already-scored photos
3. Continue from the checkpoint

No re-upload needed — the original zip stays in R2 for 24 hours.
