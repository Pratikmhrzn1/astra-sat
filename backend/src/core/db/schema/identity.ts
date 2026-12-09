import { pgTable, uuid, text, varchar, timestamp, index } from 'drizzle-orm/pg-core';

/**
 * A student, as SAT knows them. There is no sign-up and no password here: a student arrives from astra-meta with a
 * signed link, and this row is made or refreshed from it. Every other table still points at `users.id`.
 */
export const accountsTable = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** The student's id in astra-meta. */
  metaStudentId: uuid('meta_student_id').notNull().unique(),
  organizationId: uuid('organization_id').notNull(),
  organizationSlug: varchar('organization_slug', { length: 100 }).notNull(),
  organizationName: text('organization_name').notNull(),
  organizationLogoUrl: text('organization_logo_url'),
  email: varchar('email', { length: 255 }).notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  /** The day this student's access ends (set by the institution in meta). */
  accessEndsAt: timestamp('access_ends_at', { withTimezone: true }),
  /** When meta last said this student may use SAT. Used to carry on if meta cannot be reached for a while. */
  metaCheckedAt: timestamp('meta_checked_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/** One row per login; every renewal replaces it. Only the sha256 of the token is stored. */
export const refreshTokensTable = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => accountsTable.id, { onDelete: 'cascade' }),
    /** Every rotation of one login shares a family, so a stolen copy can end the whole login. */
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedById: uuid('replaced_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ userIdx: index('refresh_tokens_user_idx').on(t.userId), familyIdx: index('refresh_tokens_family_idx').on(t.familyId) }),
);

/** A launch link from meta works once; its id is kept until it would have expired anyway. */
export const usedLaunchTokensTable = pgTable('used_launch_tokens', {
  jti: text('jti').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export type AccountRow = typeof accountsTable.$inferSelect;
