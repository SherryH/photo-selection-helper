# Photo Curate

AI-powered photo curation for makeup artists. Upload a zip of wedding photos, AI ranks them, download the curated set.

## Commands

```bash
# Frontend (Next.js on Vercel)
npm run dev          # Start dev server on localhost:3000
npm run build        # Production build
npm run lint         # ESLint
npm test             # Vitest

# Worker (Hono on Fly.io)
cd worker
npm run dev          # Start dev server on localhost:8080
npm run build        # TypeScript compile
npm test             # Vitest
```

## Architecture

- **Frontend**: Next.js App Router, deployed to Vercel
- **Worker**: Hono on Node.js, deployed to Fly.io (Docker)
- **Storage**: Cloudflare R2 (S3-compatible)
- **AI**: Gemini 2.5 Flash-Lite for scoring

## Code Style

- TypeScript strict mode everywhere
- Named exports (no default exports except Next.js pages)
- Files: `kebab-case.ts` for utilities, `PascalCase.tsx` for components
- Functions: `camelCase`, Types: `PascalCase`, Config constants: `SCREAMING_SNAKE_CASE`

## Boundaries

- Process photos sequentially (one at a time) — 2GB RAM limit
- Download zip to disk before yauzl-promise extraction
- Convert HEIC via heic-convert before sharp
- Never commit API keys or secrets
- Max 600 photos per session, max 2GB zip
