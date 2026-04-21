# Code Review: feat: add document extraction endpoint

Hi there! Great initiative getting the initial extraction pipeline up and running so quickly. This is a massive leap forward for the prototype. I've reviewed the PR and, while the core extraction concept works, there are a few critical security and architectural issues we need to address before this can be merged into the main branch. 

Here are my thoughts:

### 1. Hardcoded API Credentials (Critical / Blocker)
I noticed the Claude API key is hardcoded directly into the client initialization. 
* **Why it's an issue**: Hardcoded credentials will be committed to version control, making them accessible to anyone with repository access (and potentially public if leaked). This is a severe security vulnerability.
* **Fix**: Move the API key to an environment variable (e.g., `process.env.LLM_API_KEY`) and use a `.env` file for local development. Make sure `.env` is in your `.gitignore`!

### 2. Saving PII to Disk (Critical / Blocker)
The description mentions you are saving the uploaded files (passports, medical docs) to the server's local disk so we don't lose them.
* **Why it's an issue**: Maritime documents contain highly sensitive Personally Identifiable Information (PII). Storing them permanently on a local disk without encryption or lifecycle management violates data privacy compliance (like GDPR) and creates a massive liability if the server is compromised.
* **Fix**: If we need async processing, temporarily hold the file in a database `Bytes` column or memory and clear it immediately after extraction. For long-term storage, we need to upload to a secure S3 bucket with strict IAM policies. For now, please remove the local disk saving logic entirely.

### 3. Using Claude 3 Opus (Cost / Performance)
You mentioned using Claude 3 Opus because it gave better results on your test file.
* **Why it's an issue**: Opus is incredibly expensive and slow compared to Haiku. For a high-volume document extraction task, the cost will scale unsustainably.
* **Fix**: Let's switch to `claude-3-haiku` (or `gemini-2.0-flash`). We should fix extraction accuracy by improving the prompt itself, rather than brute-forcing it with the most expensive model.

### 4. Lack of LLM Timeout
It doesn't look like there is an explicit timeout set for the LLM API call.
* **Why it's an issue**: LLM APIs occasionally hang. If there is no timeout, the Node.js thread or the database connection will hang indefinitely, eventually causing the entire server to crash when traffic spikes.
* **Fix**: Use an `AbortController` (or `Promise.race`) to enforce a strict 30-second timeout on the extraction call.

### 5. Global State for Job Tracking
Based on the implementation, it appears you are storing the job/session state in a global in-memory object/array instead of a database.
* **Why it's an issue**: Node.js servers restart frequently (deployments, crashes). If the server restarts, all in-memory jobs are instantly lost, leading to silent failures for the users. 
* **Fix**: Please persist the extraction jobs to our database so they can survive a restart and be polled safely.

### 6. Broad/Unstructured Prompting
* **Teaching Moment**: You asked the LLM to extract the data, but didn't constrain its output strictly. LLMs are notoriously chatty. Sometimes they will wrap the JSON in markdown (e.g., \`\`\`json ... \`\`\`), or include conversational text ("Here is the data you requested:"). If your code blindly runs `JSON.parse()` on the response, it will throw an error and fail the extraction when the LLM decides to be chatty. 
* **Fix**: We need to explicitly instruct the LLM to return *only* valid JSON, and we should use a regex (like `/{.*}/s`) to find the outermost JSON brackets just in case it disobeys. Furthermore, we must use the standardized SMDE `EXTRACTION_PROMPT` provided by the product team to ensure consistent schema output across the board.

Please make these updates and ping me for a re-review! I'm happy to pair program on the `AbortController` timeout if you haven't used one before. Great start overall!
