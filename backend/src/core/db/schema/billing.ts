import { pgTable, uuid, text, integer, numeric, timestamp, unique, index } from 'drizzle-orm/pg-core';
import { accountsTable } from './identity';

/**
 * Every AI call, worked or not. The ones that worked are charged to the institution (astra-meta does the charging);
 * a failed one is kept so cost problems can be seen, but never charged.
 */
export const aiUsageEventsTable = pgTable(
  'ai_usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => accountsTable.id, { onDelete: 'cascade' }),
    /** What the call was for: feedback, narrative, chat. */
    feature: text('feature').notNull(),
    status: text('status', { enum: ['ok', 'failed'] }).notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    /** What the provider charged (OpenRouter's usage.cost); null when it did not say. */
    providerCostUsd: numeric('provider_cost_usd', { precision: 12, scale: 6 }),
    error: text('error'),
    reportedToMetaAt: timestamp('reported_to_meta_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userIdx: index('ai_usage_events_user_idx').on(t.userId, t.createdAt),
    reportedIdx: index('ai_usage_events_reported_idx').on(t.reportedToMetaAt),
  }),
);

/**
 * Something the student used that is paid for from the flat price list: a finished practice set or a finished mock.
 * One row per (kind, refId), so finishing twice never charges twice.
 */
export const testEventsTable = pgTable(
  'test_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => accountsTable.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['practice_section', 'mock_exam'] }).notNull(),
    refId: uuid('ref_id').notNull(),
    reportedToMetaAt: timestamp('reported_to_meta_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    onceUnique: unique('test_events_kind_ref_unique').on(t.kind, t.refId),
    reportedIdx: index('test_events_reported_idx').on(t.reportedToMetaAt),
  }),
);
