import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

// Provide safe default test env vars for Supabase client initialization during unit/integration tests
globalThis.__TEST_ENV__ = {
  VITE_DB_URL: process.env.VITE_DB_URL || 'https://test-project.supabase.co',
  VITE_DB_ANON_KEY: process.env.VITE_DB_ANON_KEY || 'test-anon-key',
  VITE_TTS_PROXY_URL: process.env.VITE_TTS_PROXY_URL || '',
  VITE_VAPID_PUBLIC_KEY: process.env.VITE_VAPID_PUBLIC_KEY || '',
};

register('./alias-loader.mjs', pathToFileURL(import.meta.filename));
