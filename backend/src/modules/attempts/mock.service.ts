import { desc, eq, and, inArray, isNull, or, sql } from 'drizzle-orm';
import { database } from '../../core/db';
import { assessmentsTable, mockRunsTable, questionSetsTable } from '../../core/db/schema';
import { invalidRequest, missing } from '../../core/errors';
import {
  MOCK_MODULE_CAP_SECONDS,
  buildAssessmentWithSheet,
  examRepository as repo,
  trackForModuleDifficulty,
  toSectionResult,
  toCompositeResult,
} from '../exams';
import { recordTestEvent } from '../billing';

/**
 * Adaptive mock tests.
 *
 * A mock is four exams chained through one `mock_tests` row: English M1, Math
 * M1, then a Module 2 for each whose difficulty depends on how the student did
 * in Module 1. That mirrors the Digital SAT, where the second module of each
 * section adapts to the first.
 */

/** At or above this share of Module 1 correct, Module 2 steps up to hard. */
const HARD_MODULE_THRESHOLD = 0.6;

type Subject = 'english' | 'math';

/**
 * Picks a random eligible set, trying each filter in turn.
 *
 * Selection is random rather than sequential so two students starting a mock
 * together do not sit the same paper. Drafts and archived sets are never
 * eligible. The fallbacks matter operationally: a deployment that has not
 * authored a `hard` English set should still be able to run a mock, one tier
 * off, rather than failing at the module boundary.
 */
async function pickRandomSetId(options: {
  subject: Subject;
  difficulty?: string;
  excludeSetId?: string;
}): Promise<string | null> {
  const conditions = [
    sql`subject = ${options.subject}`,
    sql`is_draft = false`,
    sql`archived_at IS NULL`,
  ];
  if (options.difficulty) conditions.push(sql`difficulty = ${options.difficulty}`);
  if (options.excludeSetId) conditions.push(sql`id != ${options.excludeSetId}`);

  const result = await database.execute(
    sql`SELECT id FROM question_sets WHERE ${sql.join(conditions, sql` AND `)} ORDER BY RANDOM() LIMIT 1`,
  );
  const row = result.rows[0] as { id: string } | undefined;
  return row?.id ?? null;
}

async function pickModule1Set(subject: Subject): Promise<string> {
  // Everyone starts at the same difficulty; that is what makes Module 1 a fair
  // measurement to adapt from.
  const setId =
    (await pickRandomSetId({ subject, difficulty: 'medium' })) ?? (await pickRandomSetId({ subject }));

  if (!setId) {
    const label = subject === 'english' ? 'English' : 'Math';
    throw invalidRequest(`No ${label} question sets available`);
  }
  return setId;
}

async function createSectionExam(studentId: string, setId: string, subject: Subject) {
  const questionRows = await repo.loadQuestionsForSet(setId);
  if (questionRows.length === 0) {
    const label = subject === 'english' ? 'English Module 1' : 'Math Module 1';
    throw invalidRequest(`${label} set has no questions`);
  }

  const exam = await buildAssessmentWithSheet({
    studentId,
    setId,
    type: subject === 'english' ? 'mock_english' : 'mock_math',
    questionIds: questionRows.map((q) => q.id),
    timeLimitSeconds: MOCK_MODULE_CAP_SECONDS[subject],
  });

  return { exam, questions: repo.withPublicImageLinks(questionRows) };
}

export async function openMockTest(studentId: string) {
  const [englishSetId, mathSetId] = await Promise.all([
    pickModule1Set('english'),
    pickModule1Set('math'),
  ]);

  const english = await createSectionExam(studentId, englishSetId, 'english');
  const math = await createSectionExam(studentId, mathSetId, 'math');

  const [mockTest] = await database
    .insert(mockRunsTable)
    .values({ studentId, englishExamId: english.exam.id, mathExamId: math.exam.id })
    .returning();

  return {
    mockTest,
    englishExam: english.exam,
    mathExam: math.exam,
    englishQuestions: english.questions,
    mathQuestions: math.questions,
  };
}

/**
 * Hands out the Module 2 that follows a submitted Module 1.
 *
 * Idempotent by design: the client calls this during a section transition, and
 * a reload or double submit there must not create a second Module 2 or move the
 * student to a different paper. If one already exists it is returned as-is.
 */
export async function openNextModule(studentId: string, mockTestId: string, submittedExamId: string) {
  const [mockTest] = await database
    .select()
    .from(mockRunsTable)
    .where(and(eq(mockRunsTable.id, mockTestId), eq(mockRunsTable.studentId, studentId)))
    .limit(1);
  if (!mockTest) throw missing('Mock test not found');

  const isEnglish = mockTest.englishExamId === submittedExamId;
  const isMath = mockTest.mathExamId === submittedExamId;
  if (!isEnglish && !isMath) throw invalidRequest('Exam does not belong to this mock test');

  const existingM2Id = isEnglish ? mockTest.englishM2ExamId : mockTest.mathM2ExamId;
  if (existingM2Id) {
    const [existing] = await database.select().from(assessmentsTable).where(eq(assessmentsTable.id, existingM2Id)).limit(1);
    if (existing) {
      const questionRows = await repo.loadQuestionsForAssessment(existing.id);
      return { m2ExamId: existingM2Id, m2Questions: repo.withPublicImageLinks(questionRows) };
    }
  }

  const module1 = await repo.loadOwnedAssessment(submittedExamId, studentId);
  if (!module1) throw missing('M1 exam not found');
  // The score is the whole input to the adaptive decision, so Module 1 has to
  // be graded before Module 2 can be chosen.
  if (module1.status !== 'completed') throw invalidRequest('M1 exam not yet submitted');

  const ratio = module1.totalQuestions > 0 ? (module1.score ?? 0) / module1.totalQuestions : 0;
  const difficulty = ratio >= HARD_MODULE_THRESHOLD ? 'hard' : 'low';
  const subject: Subject = isEnglish ? 'english' : 'math';

  const setId =
    // Prefer a set at the chosen difficulty that the student has not just sat.
    (await pickRandomSetId({ subject, difficulty, excludeSetId: module1.setId ?? undefined })) ??
    (await pickRandomSetId({ subject, difficulty })) ??
    (await pickRandomSetId({ subject, excludeSetId: module1.setId ?? undefined }));

  if (!setId) {
    throw invalidRequest(`No ${subject} Module 2 question set available`);
  }

  const questionRows = await repo.loadQuestionsForSet(setId);
  if (questionRows.length === 0) throw invalidRequest('Module 2 set has no questions');

  const module2 = await buildAssessmentWithSheet({
    studentId,
    setId,
    type: isEnglish ? 'mock_english' : 'mock_math',
    questionIds: questionRows.map((q) => q.id),
    timeLimitSeconds: MOCK_MODULE_CAP_SECONDS[subject],
  });

  // Issuing a module only records which exam it is. Completion belongs to the
  // submit path: marking the mock `completed` here meant it was complete the
  // instant Math Module 2 was *handed out*, so a student who abandoned it still
  // counted as having sat the mock — and there was no point in the lifecycle
  // left at which a composite score could be computed.
  //
  // Claim the slot only while it is still empty. Two concurrent calls (a double
  // submit, or a retried request during the section transition) both read the
  // slot as null above, so without this guard both would write and the last
  // writer would win — leaving the student answering a Module 2 the mock row no
  // longer points at, which then never finalises. Same guard as
  // `settleDeadline` in exams/exam-timing.ts.
  const claimedSlot = await database
    .update(mockRunsTable)
    .set(isEnglish ? { englishM2ExamId: module2.id } : { mathM2ExamId: module2.id })
    .where(
      and(
        eq(mockRunsTable.id, mockTestId),
        isNull(isEnglish ? mockRunsTable.englishM2ExamId : mockRunsTable.mathM2ExamId),
      ),
    )
    .returning({ id: mockRunsTable.id });

  if (claimedSlot.length === 0) {
    // Someone else claimed it first. Their module is the one of record, so hand
    // that back instead of the paper we just built. The module we created is
    // left unreferenced rather than deleted: nothing reads it, and a delete here
    // would race the winner. Difficulty is unchanged either way — both callers
    // derive it from the same graded Module 1.
    const [current] = await database.select().from(mockRunsTable).where(eq(mockRunsTable.id, mockTestId)).limit(1);
    const winningM2Id = current && (isEnglish ? current.englishM2ExamId : current.mathM2ExamId);
    if (winningM2Id) {
      const winningQuestions = await repo.loadQuestionsForAssessment(winningM2Id);
      return {
        m2ExamId: winningM2Id,
        m2Questions: repo.withPublicImageLinks(winningQuestions),
        m2Difficulty: difficulty,
        percentage: Math.round(ratio * 100),
      };
    }
  }

  return {
    m2ExamId: module2.id,
    m2Questions: repo.withPublicImageLinks(questionRows),
    m2Difficulty: difficulty,
    percentage: Math.round(ratio * 100),
  };
}

export async function collectMockTests(studentId: string) {
  return database
    .select()
    .from(mockRunsTable)
    .where(eq(mockRunsTable.studentId, studentId))
    .orderBy(desc(mockRunsTable.startedAt));
}

export async function fetchMockTest(studentId: string, mockTestId: string) {
  const [mockTest] = await database
    .select()
    .from(mockRunsTable)
    .where(and(eq(mockRunsTable.id, mockTestId), eq(mockRunsTable.studentId, studentId)))
    .limit(1);
  if (!mockTest) throw missing('Mock test not found');

  const [englishExam, mathExam] = await Promise.all([
    findExamOrNull(mockTest.englishExamId),
    findExamOrNull(mockTest.mathExamId),
  ]);

  return { mockTest, englishExam, mathExam };
}

async function findExamOrNull(examId: string | null) {
  if (!examId) return null;
  const [exam] = await database.select().from(assessmentsTable).where(eq(assessmentsTable.id, examId)).limit(1);
  return exam ?? null;
}

// ── Mock membership and scoring ──────────────────────────────────────────────

/** One module of a mock, in the order it is sat. */
export interface MockSlot {
  examId: string;
  subject: Subject;
  /** 1 or 2. Module 2 is the adaptive one. */
  module: 1 | 2;
  status: 'in_progress' | 'completed' | 'abandoned';
  score: number | null;
  totalQuestions: number;
  /** The module's set difficulty, which is what Module 2 adapts. */
  setDifficulty: string | null;
}

export interface MockChain {
  mockTest: typeof mockRunsTable.$inferSelect;
  /** Present modules in sitting order: English M1, M2, then Math M1, M2. */
  modules: MockSlot[];
}

/**
 * The mock a given exam belongs to, or null if it belongs to none.
 *
 * Membership has to be looked up across all four columns. The previous helper
 * checked only `english_exam_id` and `math_exam_id` — the Module 1 rows — so
 * anything asked about a Module 2 exam came back empty, which is why a student
 * who finished a full adaptive mock was shown a single-module report.
 *
 * Note this is also the only correct test for "is this exam a mock module":
 * live exams are created with the same `mock_english` / `mock_math` types but
 * have no `mock_tests` row, so the type alone cannot tell them apart.
 */
export async function loadMockContextForAssessment(examId: string): Promise<MockChain | null> {
  const [mockTest] = await database
    .select()
    .from(mockRunsTable)
    .where(
      or(
        eq(mockRunsTable.englishExamId, examId),
        eq(mockRunsTable.englishM2ExamId, examId),
        eq(mockRunsTable.mathExamId, examId),
        eq(mockRunsTable.mathM2ExamId, examId),
      ),
    )
    .limit(1);
  if (!mockTest) return null;

  return { mockTest, modules: await loadModules(mockTest) };
}

const MODULE_SLOTS = [
  { column: 'englishExamId', subject: 'english', module: 1 },
  { column: 'englishM2ExamId', subject: 'english', module: 2 },
  { column: 'mathExamId', subject: 'math', module: 1 },
  { column: 'mathM2ExamId', subject: 'math', module: 2 },
] as const;

async function loadModules(mockTest: typeof mockRunsTable.$inferSelect): Promise<MockSlot[]> {
  const ids = MODULE_SLOTS.map((slot) => mockTest[slot.column]).filter(
    (id): id is string => id !== null,
  );
  if (ids.length === 0) return [];

  const rows = await database
    .select({
      id: assessmentsTable.id,
      status: assessmentsTable.status,
      score: assessmentsTable.score,
      totalQuestions: assessmentsTable.totalQuestions,
      setDifficulty: questionSetsTable.difficulty,
    })
    .from(assessmentsTable)
    .leftJoin(questionSetsTable, eq(assessmentsTable.setId, questionSetsTable.id))
    .where(inArray(assessmentsTable.id, ids));

  const byId = new Map(rows.map((row) => [row.id, row]));

  return MODULE_SLOTS.flatMap((slot) => {
    const examId = mockTest[slot.column];
    const row = examId ? byId.get(examId) : undefined;
    if (!examId || !row) return [];
    return [
      {
        examId,
        subject: slot.subject,
        module: slot.module,
        status: row.status,
        score: row.score,
        totalQuestions: row.totalQuestions,
        setDifficulty: row.setDifficulty,
      },
    ];
  });
}

/**
 * Scores and closes a mock, once every one of its four modules is submitted.
 *
 * Called from `commitAssessment` after grading. Completion lives here rather than in
 * `openNextModule` because a mock is finished when the student finishes it,
 * not when the last module is handed out.
 *
 * A section's raw score is Module 1 + Module 2 together — one module is not a
 * section, which is why individual mock modules never get a `scaled_score` of
 * their own. Which band that raw score can reach depends on the Module 2 the
 * student earned, so each section is scaled against its own adaptive path.
 *
 * Idempotent: the write is guarded on `status = 'in_progress'`, so a double
 * submit or a retry cannot rescore a mock that is already closed.
 */
export async function sealMockWhenComplete(examId: string): Promise<void> {
  const context = await loadMockContextForAssessment(examId);
  if (!context) return;

  const { mockTest, modules } = context;
  if (mockTest.status !== 'in_progress') return;
  if (modules.length !== MODULE_SLOTS.length) return;
  if (!modules.every((module) => module.status === 'completed')) return;

  const rwScore = scaleSection(modules.filter((m) => m.subject === 'english'));
  const mathScore = scaleSection(modules.filter((m) => m.subject === 'math'));

  const sealed = await database
    .update(mockRunsTable)
    .set({
      rwScore,
      mathScore,
      totalScore: toCompositeResult(rwScore, mathScore),
      status: 'completed',
      completedAt: new Date(),
    })
    .where(and(eq(mockRunsTable.id, mockTest.id), eq(mockRunsTable.status, 'in_progress')))
    .returning({ id: mockRunsTable.id });

  // A finished mock is paid for from the price list, once (one row per mock). A mock with no answer at all is free.
  if (sealed.length > 0) {
    const answered = await database.execute(sql`
      SELECT 1 FROM exam_answers WHERE answered_at IS NOT NULL AND exam_id IN (
        ${mockTest.englishExamId}, ${mockTest.englishM2ExamId}, ${mockTest.mathExamId}, ${mockTest.mathM2ExamId}
      ) LIMIT 1
    `);
    if (answered.rows.length > 0) await recordTestEvent(mockTest.studentId, 'mock_exam', mockTest.id);
  }
}

/** Raw totals across a section's two modules, scaled against its adaptive path. */
function scaleSection(sectionModules: MockSlot[]): number | null {
  const raw = sectionModules.reduce((sum, module) => sum + (module.score ?? 0), 0);
  const total = sectionModules.reduce((sum, module) => sum + module.totalQuestions, 0);
  const module2 = sectionModules.find((module) => module.module === 2);

  return toSectionResult(raw, total, trackForModuleDifficulty(module2?.setDifficulty));
}
