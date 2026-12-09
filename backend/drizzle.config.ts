import type { Config } from 'drizzle-kit';

// `npm run db:generate` writes the SQL migrations in ./drizzle from the schema files. They are applied when the API starts.
export default {
  schema: './src/core/db/schema/*.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost/unused' },
} satisfies Config;
