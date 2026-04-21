import { prisma } from './prisma';
import { generateContent } from './llm';
import dotenv from 'dotenv';

dotenv.config();

const EXTRACTION_PROMPT = `You are a marine certification extraction engine. Extract data from the provided document into a structured JSON format.

RULES:
1. Return ONLY valid JSON, no markdown, no explanations.
2. If the document is not a recognizable maritime or identity document, set documentType to "OTHER" and confidence to "LOW".
3. Extract all dates in ISO 8601 format (YYYY-MM-DD).
4. Identify if this belongs to a Deck or Engine officer. If unknown, set to "UNKNOWN".

REQUIRED SCHEMA:
{
  "documentType": "PASSPORT" | "SEAMAN_BOOK" | "MEDICAL" | "COC" | "OTHER",
  "officerType": "DECK" | "ENGINE" | "UNKNOWN",
  "confidence": "HIGH" | "MEDIUM" | "LOW",
  "extractedFields": {
    // any key-value pairs found
  },
  "flags": [
    // Array of strings, e.g. "EXPIRED", "ILLEGIBLE_SEAL"
  ]
}`;

export async function enqueueJob(data: any) {
  return await prisma.job.create({
    data: {
      sessionId: data.sessionId,
      fileHash: data.fileHash,
      fileName: data.fileName,
      mimeType: data.mimeType,
      fileData: data.fileData,
      status: 'QUEUED',
    },
  });
}

export function startWorker() {
  setInterval(processJobs, 5000);
}

async function processJobs() {
  // Find a queued job
  const job = await prisma.job.findFirst({
    where: { status: 'QUEUED' },
  });

  if (!job) return;

  // Mark as processing
  await prisma.job.update({
    where: { id: job.id },
    data: { status: 'PROCESSING' },
  });

  try {
    await runExtraction(job);
  } catch (error: any) {
    console.error(`Job ${job.id} failed:`, error);
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: 'FAILED',
        error: error.message || String(error),
        retryable: true,
      },
    });
  }
}

function extractJsonFromString(str: string): any {
  const match = str.match(/\{.*\}/s);
  if (match) {
    return JSON.parse(match[0]);
  }
  throw new Error("Could not locate JSON object in response");
}

async function callLLMWithTimeout(prompt: string, fileData: Buffer, mimeType: string) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000); // 30s timeout

  try {
    const responseText = await generateContent(prompt, fileData, mimeType, true, controller.signal);
    return responseText;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function runExtraction(job: any) {
  let rawResponse = '';
  let parsedJson: any = null;

  try {
    rawResponse = await callLLMWithTimeout(EXTRACTION_PROMPT, job.fileData, job.mimeType) || '';
    
    try {
      parsedJson = extractJsonFromString(rawResponse);
    } catch (parseError) {
      // Parse failure recovery -> repair prompt
      const repairPrompt = `The following text was supposed to be a JSON object but it failed to parse. 
Please repair it and return ONLY valid JSON matching the schema:
{
  "documentType": string, "officerType": string, "confidence": string, "extractedFields": object, "flags": string[]
}

Raw Text:
${rawResponse}`;
      
      const repairResponseText = await generateContent(repairPrompt, undefined, undefined, true);
      
      rawResponse = repairResponseText;
      parsedJson = extractJsonFromString(rawResponse);
    }

    // LOW confidence retry
    if (parsedJson && parsedJson.confidence === 'LOW') {
      const retryPrompt = `${EXTRACTION_PROMPT}\n\nHINT: The filename is "${job.fileName}" and the MIME type is "${job.mimeType}". Use these to guide your extraction if the image is ambiguous.`;
      const retryResponse = await callLLMWithTimeout(retryPrompt, job.fileData, job.mimeType) || '';
      const retryParsedJson = extractJsonFromString(retryResponse);
      
      if (retryParsedJson.confidence === 'HIGH' || retryParsedJson.confidence === 'MEDIUM') {
        rawResponse = retryResponse;
        parsedJson = retryParsedJson;
      }
    }

    // Save success
    await prisma.$transaction([
      prisma.document.create({
        data: {
          sessionId: job.sessionId,
          fileHash: job.fileHash,
          fileName: job.fileName,
          extractedData: JSON.stringify(parsedJson),
          rawResponse: rawResponse,
          promptVersion: 'v1.0'
        }
      }),
      prisma.job.update({
        where: { id: job.id },
        data: {
          status: 'COMPLETE',
          result: JSON.stringify(parsedJson),
          fileData: null // Clear file data to save space
        }
      })
    ]);

  } catch (error: any) {
    if (error.name === 'AbortError') {
      throw new Error('LLM API call timed out after 30 seconds');
    }
    
    // Total failure, save raw response to document table if possible, or just fail job
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: 'FAILED',
        error: error.message,
        result: rawResponse || null, // Store raw response even on failure
        fileData: null // Clear file data even on failure to prevent stuck big payloads? Or keep it for retry. 
        // The prompt says "mark the job FAILED with retryable: true" on timeout, so we should KEEP fileData if retryable.
      }
    });
    
    if (error.name !== 'AbortError') {
      // If it's not a timeout, maybe we still want to keep raw response stored persistently 
      // "Never discard - even on total failure, store a record with status: FAILED and the raw LLM response"
      // We stored it in the Job table above.
    }
  }
}
