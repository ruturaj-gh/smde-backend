import { GoogleGenAI } from '@google/genai';

// LLM_PROVIDER, LLM_MODEL, LLM_API_KEY
export async function generateContent(
  prompt: string,
  fileData?: Buffer,
  mimeType?: string,
  responseJson: boolean = true,
  signal?: AbortSignal
): Promise<string> {
  const provider = process.env.LLM_PROVIDER || 'gemini';
  const model = process.env.LLM_MODEL || 'gemini-2.0-flash';
  const apiKey = process.env.LLM_API_KEY;

  if (!apiKey) {
    throw new Error('LLM_API_KEY is not set');
  }

  if (provider.toLowerCase() === 'gemini' || provider.toLowerCase() === 'google') {
    const ai = new GoogleGenAI({ apiKey });
    
    let contents: any = prompt;
    if (fileData && mimeType) {
      contents = [
        prompt,
        {
          inlineData: {
            data: fileData.toString('base64'),
            mimeType: mimeType,
          },
        },
      ];
    }

    const response = await ai.models.generateContent({
      model: model,
      contents,
      config: responseJson ? { responseMimeType: "application/json" } : {}
    });

    return response.text || '';
  } 
  
  if (provider.toLowerCase() === 'openai' || provider.toLowerCase() === 'groq') {
    // Basic standard OpenAI-compatible abstraction (Groq uses the same API shape)
    const baseUrl = provider.toLowerCase() === 'groq' ? 'https://api.groq.com/openai/v1/chat/completions' : 'https://api.openai.com/v1/chat/completions';
    
    let messages: any[] = [];
    
    if (fileData && mimeType) {
      const base64Url = `data:${mimeType};base64,${fileData.toString('base64')}`;
      messages = [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            {
              type: "image_url",
              image_url: { url: base64Url }
            }
          ]
        }
      ];
    } else {
      messages = [{ role: "user", content: prompt }];
    }

    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model,
        messages: messages,
        response_format: responseJson ? { type: "json_object" } : undefined
      }),
      signal
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`LLM API Error (${res.status}): ${err}`);
    }

    const data: any = await res.json();
    return data.choices?.[0]?.message?.content || '';
  }

  throw new Error(`Unsupported LLM_PROVIDER: ${provider}`);
}
