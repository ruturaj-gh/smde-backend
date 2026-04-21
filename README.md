# Smart Maritime Document Extractor (SMDE) Backend

## Quick Start (Under 5 Minutes)

Ensure you have Node.js (v20+), Yarn, and Docker installed.

1. **Start the Database**
   \`\`\`bash
   docker-compose up -d
   \`\`\`

2. **Install & Initialize Database**
   \`\`\`bash
   yarn install
   yarn prisma db push
   yarn prisma generate
   \`\`\`

3. **Run the Server**
   \`\`\`bash
   # Copy the example environment variables (add your API key!)
   cp .env.example .env
   
   yarn dev
   \`\`\`

The server will start on `http://localhost:3000`.

## Features
* **Sync & Async Extraction**: Pass `?mode=sync` or `?mode=async` to `/api/extract`.
* **LLM Abstraction**: Supports swapping models (Gemini, OpenAI, Groq) purely via `.env` variables (`LLM_PROVIDER`, `LLM_MODEL`).
* **Robust Job Queue**: Persists jobs to PostgreSQL. Jobs are not dropped on restart.
* **LLM Reliability**: Implements 30s timeout, JSON parsing regex, repair prompts, and low-confidence retries.
* **Deduplication**: Files are SHA-256 hashed and cached per session.

## Testing Endpoints
* **Extract Document (Async)**:
  `POST /api/extract?mode=async` (Multipart form-data: `document` field)
* **Check Job Status**:
  `GET /api/jobs/:jobId`
* **Check Session Status**:
  `GET /api/sessions/:sessionId`
* **Validate Cross-Document Compliance**:
  `POST /api/sessions/:sessionId/validate`
* **Generate Human Readable Report**:
  `GET /api/sessions/:sessionId/report`

## Deliverables Included
* `src/`: Express backend and LLM worker pipeline.
* `ADR.md`: Architecture Decision Record.
* `CODE_REVIEW.md`: My PR review for the junior engineer.
