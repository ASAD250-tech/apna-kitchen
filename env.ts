import fs from 'fs';
import path from 'path';

export interface AppConfig {
  port: number;
  geminiApiKey: string;
  adkServiceUrl: string;
  firebaseProjectId: string;
  appUrl: string;
}

function readFirebaseProjectId(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (raw && typeof raw.projectId === 'string' && raw.projectId !== 'remixed-project-id') {
        return raw.projectId;
      }
    }
  } catch {
    // Fallback to env if config is unavailable
  }
  return process.env.FIREBASE_PROJECT_ID || '';
}

export function getServerConfig(): AppConfig {
  return {
    port: Number(process.env.PORT || 3000),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    adkServiceUrl: process.env.ADK_SERVICE_URL || '',
    firebaseProjectId: readFirebaseProjectId(),
    appUrl: process.env.APP_URL || 'http://localhost:3000',
  };
}
