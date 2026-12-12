import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';
import type { ZodType } from 'zod';
import { getServerConfig } from '../config/env.ts';

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

export function getGeminiClient(): GoogleGenAI | null {
  const { geminiApiKey } = getServerConfig();
  if (!geminiApiKey || geminiApiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedClient || cachedKey !== geminiApiKey) {
    cachedKey = geminiApiKey;
    cachedClient = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export async function generateStructuredJson<T>(params: {
  systemInstruction: string;
  prompt: string;
  responseSchema: Schema;
  validator: ZodType<T>;
  thinkingLevel?: ThinkingLevel;
  maxRetries?: number;
}): Promise<T> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }

  const maxRetries = params.maxRetries ?? 2;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: params.prompt,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema,
          thinkingConfig: {
            thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Empty JSON response returned by Gemini.');
      }

      const parsedJson = JSON.parse(rawText);
      return params.validator.parse(parsedJson);
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      const isNonRetryable =
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('GEMINI_API_KEY_MISSING');
      if (isNonRetryable || attempt === maxRetries) {
        break;
      }
      const delayMs = 350 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
