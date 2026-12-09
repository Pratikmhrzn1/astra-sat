import { pgTable, uuid, text, varchar, boolean, integer, timestamp, index } from 'drizzle-orm/pg-core';
import { answerChoices, itemDifficultyChoices, questionTypeChoices, subjectChoices } from './enums';
import { competenciesTable } from './taxonomy';

// The questions. One table set shared by every institution; the team loads them with `npm run import`
// (the editor's "astra-sat" file), see modules/import.

export const questionSetsTable = pgTable('question_sets', {
  // The editor's own id, so loading the same file again updates instead of duplicating
  id: uuid('id').primaryKey().defaultRandom(),
  title: varchar('title', { length: 255 }).notNull(),
  subject: subjectChoices('subject').notNull(),
  description: text('description').notNull().default(''),
  difficulty: text('difficulty'),
  // Draft sets are stored but never shown to students
  isDraft: boolean('is_draft').notNull().default(false),
  // Archived sets are hidden from students; exams already taken from them stay readable
  archivedAt: timestamp('archived_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// Passages belong to a question set; multiple questions can share one passage
export const passagesTable = pgTable('passages', {
  id: uuid('id').primaryKey().defaultRandom(),
  setId: uuid('set_id').notNull().references(() => questionSetsTable.id, { onDelete: 'cascade' }),
  title: varchar('title', { length: 255 }).notNull().default(''),
  passageText: text('passage_text').notNull(),
  orderIndex: integer('order_index').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const questionsTable = pgTable(
  'questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    setId: uuid('set_id').notNull().references(() => questionSetsTable.id, { onDelete: 'cascade' }),
    passageId: uuid('passage_id').references(() => passagesTable.id, { onDelete: 'set null' }),
    questionType: questionTypeChoices('question_type').notNull().default('multiple_choice'),
    questionText: text('question_text').notNull(),
    // nullable: SPR questions have no options
    optionA: text('option_a'),
    optionB: text('option_b'),
    optionC: text('option_c'),
    optionD: text('option_d'),
    correctAnswer: answerChoices('correct_answer'),
    // For SPR: accepted answer text (decimal, fraction, or integer)
    correctAnswerText: text('correct_answer_text'),
    explanation: text('explanation'),
    // The SAT domain or skill this question tests, e.g. 'algebra' or 'transitions' (see the `skills` table)
    skillCode: text('skill_code').references((): any => competenciesTable.code, { onDelete: 'set null' }),
    // Per-question difficulty; `question_sets.difficulty` drives adaptive module selection
    difficulty: itemDifficultyChoices('difficulty'),
    imageUrl: text('image_url'),
    orderIndex: integer('order_index').notNull().default(0),
    // A question taken out of its set by a later import. Exam answer sheets keep pointing at it,
    // so a past attempt's results page keeps meaning what it meant. New exams skip retired rows.
    retiredAt: timestamp('retired_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    skillIdx: index('questions_skill_code_idx').on(t.skillCode),
    setIdx: index('questions_set_idx').on(t.setId),
  }),
);

export type QuestionSetRow = typeof questionSetsTable.$inferSelect;

export type PassageRow = typeof passagesTable.$inferSelect;

export type QuestionRow = typeof questionsTable.$inferSelect;
