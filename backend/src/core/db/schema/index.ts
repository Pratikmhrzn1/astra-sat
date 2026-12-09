/**
 * Every table and enum, split by the domain that owns it and re-exported here, so drizzle sees the whole schema.
 * Migrations are generated from these files with `npm run db:generate` and applied at boot (core/db/migrate.ts).
 */
export * from './enums';
export * from './identity';
export * from './billing';
export * from './taxonomy';
export * from './content';
export * from './exams';
export * from './practice';
export * from './analytics';
export * from './mistakes';
