import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
if (!tursoUrl) {
  throw new Error('TURSO_DATABASE_URL must be set in environment variables.');
}

export default defineConfig({
  schema: ['./src/db/turso-schema.ts', './src/db/sqlite-schema.ts'],
  out: './drizzle',
  dialect: 'turso',
  dbCredentials: {
    url: tursoUrl,
    authToken: process.env.TURSO_AUTH_TOKEN?.trim(),
  },
  verbose: true,
});
