# Session Handover

**Last updated**: 2026-04-12 22:48
**Branch**: master
**Session focus**: Design, spec, and implementation planning for Photo Curate MVP

## What Was Done

- Evolved design doc from v7 → v8: removed link parser (zip upload instead), removed Redis, removed Playwright/Chromium
- Changed default scoring model from Gemini 2.5 Flash to Flash-Lite (~$0.04-0.08/batch)
- Changed image resolution from 2048px to 1024px (single size for everything)
- Simplified architecture: Vercel → Fly.io direct HTTP (no Redis), Fly.io autostart/autostop
- Ran 2 rounds of adversarial review on the design doc, fixed all issues (HEIC support, yauzl-promise, RAM sizing, CORS, cost derivation, etc.)
- Created architecture diagrams explaining the system for junior developers
- Sliced the MVP into 6 vertical implementation slices with Given/When/Then acceptance criteria
- Created implementation spec (`docs/specs/photo-curate-spec.md`)
- Created Slice 1 implementation plan with 7 tasks (`docs/plans/slice-1-implementation-plan.md`)
- Ran 1 round of adversarial review on Slice 1 plan, fixed all 7 issues (Fly.io autostop, Vercel timeout, yauzl-promise, CORS, manifest.json ordering, etc.)
- Resolved all open technical decisions: Hono, @aws-sdk/client-s3, no queue, R2 checkpointing for crash recovery

## In Progress

- **Slice 1 implementation** — plan is reviewed and ready to execute. No code written yet.

## Key Decisions

| Decision | Rationale |
|----------|-----------|
| Zip upload (no link parser) | Cuts complexity in half. Parser moved to future scope. |
| No Redis | Direct HTTP between Vercel and Fly.io. Job state in-memory + R2 checkpoints. |
| Gemini 2.5 Flash-Lite | Cheapest ($0.04-0.08/batch) + fastest. Upgrade to Flash if quality insufficient. |
| 1024px resolution | Single size for download + scoring + collages. Instagram max is 1080px. |
| Hono on Node.js | Lightweight HTTP framework for 3 worker endpoints. Not tied to Cloudflare. |
| @aws-sdk/client-s3 for R2 | R2 is S3-compatible. Same SDK works from Fly.io. |
| yauzl-promise (not yauzl) | Maintained fork with async/await API. Original yauzl is unmaintained. |
| heic-convert + sharp | sharp can't decode HEIC natively. heic-convert as preprocessing step. |
| auto_stop_machines = "off" | Worker self-terminates after idle. Fly Proxy autostop would kill VM during background processing. |
| Vercel /process returns 202 | Worker processes in background. Avoids Vercel 10s function timeout. |
| R2 checkpointing | Photos + scores.json saved to R2 incrementally. Resume from checkpoint on crash. |
| manifest.json for ordering | R2 ListObjectsV2 returns lexicographic order. Manifest preserves extraction order. |

## Lessons Learned & Gotchas

- sharp's prebuilt npm binary does NOT include HEIC decoding (HEVC patent licensing). Need heic-convert.
- yauzl requires random file access (reads Central Directory from end). Must download zip to disk first.
- R2 does NOT support wildcard (`*`) for CORS AllowedHeaders like S3 does. Must list headers explicitly.
- Fly.io autostop is based on active HTTP connections. If /process returns 202 immediately, Fly Proxy sees zero connections and kills the VM. Must use `auto_stop_machines = "off"` and self-terminate.
- Vercel Hobby plan has 10s default function timeout (60s max with maxDuration config).
- Gemini image token counting: 2048x2048 image may produce 9-16 tiles depending on model version. Use countTokens API during calibration.
- HEIC conversion must be strictly sequential (one at a time) — each photo decompresses to ~72MB raw pixel data.
- Railway does NOT scale to zero ($5/mo minimum). Fly.io does.

## Next Steps

1. **Execute Slice 1 Task 1**: Project scaffolding (Next.js + Hono worker + Dockerfile)
2. **Execute Slice 1 Task 2**: R2 presigned URL helpers
3. **Execute Slice 1 Tasks 3-7**: Upload UI → worker pipeline → status polling → grid → deploy
4. After Slice 1: implement Slices 2-6 (scoring, cut line, download, cancel/resume, PWA polish)
5. Model calibration test with real photos before launch

**Start a new session for implementation.** Point it at these files:
- `docs/plans/slice-1-implementation-plan.md` — the task list with acceptance criteria
- `docs/specs/photo-curate-spec.md` — the spec (tech stack, code style, boundaries)
- `docs/plans/2026-04-06-photo-curate-design.md` — full design doc (reference for details)

## Important Files Map

| File | Role | Notes |
|------|------|-------|
| `docs/plans/2026-04-06-photo-curate-design.md` | Design document (v8) | Full architecture, scoring, storage, security, decisions log, review log |
| `docs/specs/photo-curate-spec.md` | Implementation spec | Tech stack, project structure, code style, testing strategy, boundaries |
| `docs/plans/slice-1-implementation-plan.md` | Slice 1 task list | 7 tasks with acceptance criteria, verification steps, reviewed |
| `HANDOVER.md` | This file | Session state for next session pickup |

## Implementation Slices (6 total)

| Slice | Description | Status |
|-------|-------------|--------|
| 1. Upload + grid | Upload zip → process → display thumbnails | Plan reviewed, ready to execute |
| 2. AI scoring | Collage generation + Gemini API + ranked grid | Not started |
| 3. Cut line + selection | Adjustable cut line, deselect/reselect | Not started (frontend only) |
| 4. Download zip | Server-side zip of selected photos | Not started |
| 5. Cancel/resume/errors | Cancel button, session URL, error states | Not started |
| 6. PWA polish | Installability, responsive grid, gestures | Not started (can parallel) |
