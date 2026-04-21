# Architecture Decision Record (ADR)

## Question 1 — Sync vs Async

**Decision**: In production, the default should be `?mode=async`.
**Reasoning**: LLM API calls are inherently slow and prone to jitter. With a 30-second timeout, low-confidence retries, and repair prompts, a single request can easily take up to 60-90 seconds. Blocking an HTTP request for this long leads to poor user experience, connection timeouts, and ties up server resources. Sync mode is only safe for small, fast operations or testing. 
**Threshold**: I would force `async` regardless of the mode parameter for any file size larger than **5MB**, or if the current active concurrent processing queue exceeds 10 jobs (to prevent rate-limiting the LLM API and overloading the server).

## Question 2 — Queue Choice

**Decision**: I used a **naive DB polling queue** (a `Job` table in PostgreSQL polled via `setInterval`).
**Reasoning**: This perfectly fulfills the requirement that "queue does not drop jobs on restart" without introducing the operational complexity of Redis or a complex message broker. For this specific scale and given time constraints, the mechanism guarantees persistence and retryability directly through the same transactional database handling our core entities.
**Migration for Scale**: If this service needed to handle 500 concurrent extractions per minute, I would migrate to **AWS SQS + Lambda workers** or **BullMQ backed by Redis**. The current naive approach fails at scale due to database CPU thrashing (from constant polling), race conditions when multiple worker nodes poll simultaneously without `SELECT FOR UPDATE SKIP LOCKED`, and unbounded database bloat from storing raw file buffers in the job rows.

## Question 3 — LLM Provider Abstraction

**Decision**: I built a provider abstraction interface (`src/llm.ts`).
**Reasoning**: The requirements strictly mandated that the provider, model, and API key must be configurable via environment variables *without* code changes. The interface exports a single `generateContent` function that accepts a unified payload format and handles translating it to the specific provider (Google Gemini or OpenAI/Groq compatible endpoints). This ensures the core application logic (`queue.ts` and `index.ts`) remains entirely agnostic to whether it is speaking to Gemini or Claude.

## Question 4 — Schema Design

**Decision**: I used a `String` column in PostgreSQL to store stringified JSON instead of strict normalized tables.
**Risks at Scale**: Storing dynamic fields in JSON/String columns creates a "dumping ground" where schema evolution is impossible to enforce at the database layer. It prevents efficient indexing for analytics and significantly bloats table sizes. 
**Changes for Querying**: If the system needed to support querying "all sessions where any document has an expired COC", I would normalize the JSON fields into a `DocumentFlag` or `DocumentProperty` relational table, or explicitly use PostgreSQL `JSONB` columns combined with a GIN index (`CREATE INDEX idx_flags ON Document USING GIN ((extractedData->'flags'))`). For full-text search, I would use PostgreSQL's native `tsvector` columns populated automatically by database triggers.

## Question 5 — What You Skipped

1. **Proper File Storage (S3 / Blob Storage)**: I temporarily stored file payloads as `Bytes` in the database to pass them to the async worker. In production, saving large files directly in the DB causes severe performance degradation and bloat. This should use presigned S3 URLs instead. I skipped this to minimize external infrastructure requirements for this assignment.
2. **Authentication / Authorization**: The endpoints currently allow anyone to upload, view, and validate sessions. In a production system dealing with PII (passports, medical docs), strict JWT/OAuth validation and row-level tenant isolation is mandatory. Skipped as it wasn't requested and complicates reviewer testing.
3. **Webhook Support / Real-time Updates**: The async architecture currently requires the client to aggressively poll `/api/jobs/:jobId`. A production system needs Webhooks or WebSockets to push completion events to the client. Deprioritized because it was listed as an optional bonus and would require setting up external webhook ingress (e.g. ngrok) to test properly.
