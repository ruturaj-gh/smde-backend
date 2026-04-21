import fs from 'fs';
import path from 'path';

const BASE_URL = 'http://localhost:3000/api';

// Create a dummy image for testing
const dummyImagePath1 = path.join(__dirname, 'dummy1.jpg');
const dummyImagePath2 = path.join(__dirname, 'dummy2.jpg');

// 1x1 pixel white JPEG
const dummyJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runFlow() {
  console.log('--- API Validation Flow ---\n');

  // Create dummy images
  fs.writeFileSync(dummyImagePath1, dummyJpeg);
  fs.writeFileSync(dummyImagePath2, Buffer.concat([dummyJpeg, Buffer.from('diff')])); // Slightly different to avoid dedup hash match

  try {
    // 1. Health Check
    console.log('1. Checking Health (/api/health)...');
    const healthRes = await fetch(`${BASE_URL}/health`);
    const healthData = await healthRes.json();
    console.log('Health Response:', healthData, '\n');

    if (healthData.status !== 'UP') {
      throw new Error('Server is down!');
    }

    // 2. Extract Document 1 (Async)
    console.log('2. Uploading Document 1 (async)...');
    const form1 = new FormData();
    const blob1 = new Blob([fs.readFileSync(dummyImagePath1)], { type: 'image/jpeg' });
    form1.append('document', blob1, 'dummy1.jpg');

    const extractRes1 = await fetch(`${BASE_URL}/extract?mode=async`, {
      method: 'POST',
      body: form1,
    });
    const extractData1 = await extractRes1.json();
    console.log('Extract 1 Response:', extractData1);
    const { jobId } = extractData1;

    // 3. Poll Job Status
    console.log(`\n3. Polling Job ${jobId}...`);
    let jobStatus = 'PROCESSING';
    let sessionId = null;
    while (jobStatus === 'PROCESSING' || jobStatus === 'QUEUED') {
      await delay(2000);
      const jobRes = await fetch(`${BASE_URL}/jobs/${jobId}`);
      const jobData = await jobRes.json();
      jobStatus = jobData.status;
      console.log(`Job Status: ${jobStatus}`);
      if (jobStatus === 'COMPLETE') {
        console.log('Job Result:', jobData.result);
        sessionId = jobData.result.sessionId; // Note: We need to get sessionId. The job result might not have sessionId.
        // Wait, the API returns the JSON. Let's see if we can get sessionId from the job. 
      } else if (jobStatus === 'FAILED') {
        console.log('Job Error:', jobData.error);
        break; // Stop if failed
      }
    }

    // Actually, our API does not return sessionId in /jobs/:jobId by default if it's not in the result JSON.
    // So we should probably pass a generated sessionId to the first request.
    const customSessionId = `test-session-${Date.now()}`;
    console.log(`\nLet's do it again with a specific sessionId: ${customSessionId}`);

    console.log('4. Uploading Document 1 with Session ID (sync)...');
    const formSync1 = new FormData();
    formSync1.append('document', blob1, 'dummy1.jpg');
    formSync1.append('sessionId', customSessionId);
    
    const extractResSync1 = await fetch(`${BASE_URL}/extract?mode=sync`, {
      method: 'POST',
      body: formSync1,
    });
    const extractDataSync1 = await extractResSync1.json();
    console.log(`Sync Response 1 (Deduplicated if same file):`, extractDataSync1);

    console.log('\n5. Uploading Document 2 with Session ID (sync)...');
    const formSync2 = new FormData();
    const blob2 = new Blob([fs.readFileSync(dummyImagePath2)], { type: 'image/jpeg' });
    formSync2.append('document', blob2, 'dummy2.jpg');
    formSync2.append('sessionId', customSessionId);
    
    const extractResSync2 = await fetch(`${BASE_URL}/extract?mode=sync`, {
      method: 'POST',
      body: formSync2,
    });
    const extractDataSync2 = await extractResSync2.json();
    console.log(`Sync Response 2:`, extractDataSync2);

    // 6. Get Session Summary
    console.log(`\n6. Getting Session Summary (/api/sessions/${customSessionId})...`);
    const sessionRes = await fetch(`${BASE_URL}/sessions/${customSessionId}`);
    const sessionData = await sessionRes.json();
    console.log('Session Summary:', JSON.stringify(sessionData, null, 2));

    // 7. Validate Session
    console.log(`\n7. Validating Session (/api/sessions/${customSessionId}/validate)...`);
    const validateRes = await fetch(`${BASE_URL}/sessions/${customSessionId}/validate`, {
      method: 'POST',
    });
    const validateData = await validateRes.json();
    console.log('Validation Result:', JSON.stringify(validateData, null, 2));

    // 8. Get Report
    console.log(`\n8. Getting Report (/api/sessions/${customSessionId}/report)...`);
    const reportRes = await fetch(`${BASE_URL}/sessions/${customSessionId}/report`);
    const reportData = await reportRes.json();
    console.log('Report Data:', JSON.stringify(reportData, null, 2));

  } catch (error) {
    console.error('Validation Script Error:', error);
  } finally {
    // Cleanup
    if (fs.existsSync(dummyImagePath1)) fs.unlinkSync(dummyImagePath1);
    if (fs.existsSync(dummyImagePath2)) fs.unlinkSync(dummyImagePath2);
    console.log('\n--- Validation Complete ---');
  }
}

runFlow();
