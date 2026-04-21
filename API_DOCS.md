# API Documentation & Runbook

This document contains instructions to run the project and all `cURL` commands to test the endpoints.

## 1. Setup & Running the Project

Ensure you have **Node.js (v20+)**, **Yarn**, and **Docker** installed.

### Start the Database
The project requires a PostgreSQL database. Start it via Docker:
```bash
docker-compose up -d
```

### Install Dependencies and Initialize Database
```bash
yarn install
yarn prisma db push
yarn prisma generate
```

### Environment Variables
Copy the example `.env` file and fill in your LLM API credentials (e.g., `GEMINI_API_KEY` for Google Gemini or the specific API key for the chosen LLM Provider):
```bash
cp .env.example .env
```

Make sure the following variables are set appropriately in your `.env` file:
```env
PORT=3000
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/smde?schema=public"

# Select your provider (google, anthropic, openai, groq, ollama)
LLM_PROVIDER=google
LLM_MODEL=gemini-2.5-flash
LLM_API_KEY=your_api_key_here
```

### Start the Server
Run the project in development mode:
```bash
yarn dev
```
The server will now be running at `http://localhost:3000`.

---

## 2. Testing Endpoints via cURL

### 2.1 Health Check
Check the status of the server and its dependencies (Database, Queue, LLM Provider).
```bash
curl -X GET http://localhost:3000/api/health
```

### 2.2 Extract Document (Async Mode)
Upload a document and receive a `jobId` for polling. 
*Note: Replace `@/path/to/your/document.jpg` with an actual file path on your system.*

```bash
curl -X POST http://localhost:3000/api/extract?mode=async \
  -H "Content-Type: multipart/form-data" \
  -F "document=@./scripts/dummy1.jpg;type=image/jpeg"
```

**Expected Response (202 Accepted):**
```json
{
  "jobId": "uuid",
  "sessionId": "uuid",
  "status": "QUEUED",
  "pollUrl": "/api/jobs/uuid",
  "estimatedWaitMs": 6000
}
```

### 2.3 Poll Job Status
Use the `jobId` from the async extraction to poll for the result.

```bash
# Replace <YOUR_JOB_ID> with the actual job ID
curl -X GET http://localhost:3000/api/jobs/<YOUR_JOB_ID>
```

**Expected Response (200 OK):**
```json
{
  "jobId": "uuid",
  "status": "COMPLETE",
  "extractionId": "uuid",
  "result": { ... },
  "completedAt": "2026-03-17T08:42:11Z"
}
```

### 2.4 Extract Document (Sync Mode) with Specific Session ID
Process immediately and block until done. If you already have a `sessionId`, pass it to associate this document with the same session.

```bash
curl -X POST http://localhost:3000/api/extract?mode=sync \
  -H "Content-Type: multipart/form-data" \
  -F "document=@./scripts/dummy2.jpg;type=image/jpeg" \
  -F "sessionId=<YOUR_SESSION_ID>"
```

**Expected Response (200 OK):**
```json
{
  "id": "uuid",
  "sessionId": "uuid",
  "fileName": "test2.jpg",
  "documentType": "PEME",
  "applicableRole": "ENGINE",
  ...
}
```

### 2.5 Get Session Summary
Returns a summary of all documents in the given session and its overall health.

```bash
# Replace <YOUR_SESSION_ID> with your session ID
curl -X GET http://localhost:3000/api/sessions/<YOUR_SESSION_ID>
```

### 2.6 Validate Session Compliance
Sends all extraction records from the session to the LLM to cross-reference and check for compliance anomalies.
*(Note: Ensure you have uploaded at least 2 documents to this session before validating.)*

```bash
curl -X POST http://localhost:3000/api/sessions/<YOUR_SESSION_ID>/validate
```

### 2.7 Get Session Report
Returns a structured, human-readable compliance report for the session based on the previous validation result.

```bash
curl -X GET http://localhost:3000/api/sessions/<YOUR_SESSION_ID>/report
```
