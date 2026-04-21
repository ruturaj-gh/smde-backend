import express from 'express';
import multer from 'multer';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import crypto from 'crypto';
import { prisma } from './prisma';
import { startWorker, enqueueJob } from './queue';
import { generateContent } from './llm';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());


// Rate Limiter: 10 requests per minute per IP
const extractLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { error: 'Too many requests' },
  handler: (req, res, next, options) => {
    res.status(429).json({
      error: 'RATE_LIMITED',
      retryAfterMs: options.windowMs,
    });
  },
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
  },
});

// GET /api/health
app.get('/api/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'UP', db: 'UP' });
  } catch (error) {
    res.status(500).json({ status: 'DOWN', db: 'DOWN' });
  }
});

// POST /api/extract
app.post(
  '/api/extract',
  extractLimiter,
  upload.single('document'),
  async (req, res) => {
    try {
      const mode = (req.query.mode as string) || 'async';
      const file = req.file;

      if (!file) {
        return res.status(400).json({
          error: 'UNSUPPORTED_FORMAT',
          message: 'No file uploaded or format not accepted',
        });
      }

      const validMimeTypes = ['image/jpeg', 'image/png', 'application/pdf'];
      if (!validMimeTypes.includes(file.mimetype)) {
        return res.status(400).json({
          error: 'UNSUPPORTED_FORMAT',
          message: 'Only JPEG, PNG, and PDF are supported.',
        });
      }

      // Calculate SHA-256 hash of the file buffer
      const hash = crypto.createHash('sha256').update(file.buffer).digest('hex');

      let sessionId = req.body.sessionId;
      if (!sessionId) {
        const session = await prisma.session.create({ data: {} });
        sessionId = session.id;
      } else {
        const session = await prisma.session.findUnique({ where: { id: sessionId } });
        if (!session) {
          return res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session ID does not exist.' });
        }
      }

      // Deduplication check
      const existingDoc = await prisma.document.findUnique({
        where: { sessionId_fileHash: { sessionId, fileHash: hash } },
      });

      if (existingDoc) {
        res.setHeader('X-Deduplicated', 'true');
        return res.status(200).json(JSON.parse(existingDoc.extractedData));
      }

      // Enqueue job
      const job = await enqueueJob({
        sessionId,
        fileHash: hash,
        fileName: file.originalname,
        mimeType: file.mimetype,
        fileData: file.buffer,
      });

      if (mode === 'sync') {
        // We will just poll the DB for the job to complete in sync mode (max 30s)
        const start = Date.now();
        while (Date.now() - start < 35000) {
          const currentJob = await prisma.job.findUnique({ where: { id: job.id } });
          if (currentJob?.status === 'COMPLETE') {
            return res.status(200).json(JSON.parse(currentJob.result!));
          } else if (currentJob?.status === 'FAILED') {
            return res.status(500).json({ error: 'EXTRACTION_FAILED', message: currentJob.error });
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        return res.status(500).json({ error: 'TIMEOUT', message: 'Sync request timed out.' });
      } else {
        return res.status(202).json({ jobId: job.id });
      }
    } catch (error: any) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'FILE_TOO_LARGE', message: 'File exceeds 10MB limit.' });
      }
      console.error(error);
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected server error.' });
    }
  }
);

// GET /api/jobs/:jobId
app.get('/api/jobs/:jobId', async (req, res) => {
  const { jobId } = req.params;
  const job = await prisma.job.findUnique({ where: { id: jobId } });
  if (!job) {
    return res.status(404).json({ error: 'JOB_NOT_FOUND', message: 'Job ID does not exist.' });
  }

  if (job.status === 'QUEUED' || job.status === 'PROCESSING') {
    return res.status(200).json({ jobId: job.id, status: job.status });
  } else if (job.status === 'COMPLETE') {
    return res.status(200).json({ jobId: job.id, status: job.status, result: JSON.parse(job.result!) });
  } else {
    return res.status(200).json({ jobId: job.id, status: job.status, error: job.error, retryable: job.retryable });
  }
});

// GET /api/sessions/:sessionId
app.get('/api/sessions/:sessionId', async (req, res) => {
  const { sessionId } = req.params;
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { documents: true },
  });

  if (!session) {
    return res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session ID does not exist.' });
  }

  const documents = session.documents.map((doc) => {
    const data = JSON.parse(doc.extractedData);
    return {
      documentId: doc.id,
      fileName: doc.fileName,
      documentType: data.documentType || 'UNKNOWN',
      extractedFields: Object.keys(data).length,
      flags: data.flags || []
    };
  });

  return res.status(200).json({ sessionId, documents });
});

app.post('/api/sessions/:sessionId/validate', async (req, res) => {
  const { sessionId } = req.params;
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { documents: true },
  });

  if (!session) {
    return res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session ID does not exist.' });
  }

  if (session.documents.length < 2) {
    return res.status(400).json({ error: 'INSUFFICIENT_DOCUMENTS', message: 'Validate called with fewer than 2 documents' });
  }

  try {
    const allDocsData = session.documents.map(d => ({
      fileName: d.fileName,
      data: JSON.parse(d.extractedData)
    }));

    const prompt = `You are a strict maritime compliance officer. Review the following extracted data from multiple documents belonging to a single session.
Assess cross-document compliance. For example, if a medical certificate is required but missing, or if an ID does not match the names on the certificates.
Return ONLY a valid JSON object with the following schema:
{
  "isValid": boolean,
  "missingDocuments": string[],
  "conflicts": string[]
}

Documents Data:
${JSON.stringify(allDocsData, null, 2)}`;

    const resultText = await generateContent(prompt, undefined, undefined, true);
    await prisma.validation.create({
      data: {
        sessionId,
        result: resultText
      }
    });

    return res.status(200).json(JSON.parse(resultText));
  } catch (error) {
    console.error("Validation error:", error);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to validate documents.' });
  }
});

app.get('/api/sessions/:sessionId/report', async (req, res) => {
  const { sessionId } = req.params;
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { documents: true, validations: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });

  if (!session) {
    return res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session ID does not exist.' });
  }

  const latestValidation = session.validations[0] ? JSON.parse(session.validations[0].result) : null;
  const docs = session.documents.map(d => JSON.parse(d.extractedData));
  
  const report = {
    sessionId,
    generatedAt: new Date().toISOString(),
    summary: {
      totalDocuments: session.documents.length,
      crossDocumentCompliance: latestValidation ? (latestValidation.isValid ? 'PASS' : 'FAIL') : 'UNTESTED'
    },
    complianceIssues: latestValidation?.conflicts || [],
    missingRequirements: latestValidation?.missingDocuments || [],
    documents: docs.map((d: any) => ({
      type: d.documentType,
      officerType: d.officerType,
      flags: d.flags,
      expiry: d.expiryDate
    }))
  };

  res.status(200).json(report);
});

// Error handling middleware
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'FILE_TOO_LARGE', message: 'File exceeds 10MB' });
  }
  res.status(500).json({ error: 'INTERNAL_ERROR', message: err.message });
});

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
  startWorker();
});
