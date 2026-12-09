import path from 'path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { database } from './index';

/**
 * Applies the SQL migrations in backend/drizzle (made by `npm run db:generate` from the schema files).
 * Runs before the port opens, so no request can hit a half-migrated database.
 */
export async function applySchema() {
  await migrate(database, { migrationsFolder: path.join(__dirname, '../../../drizzle') });
  console.log('Migrations completed successfully');
}
