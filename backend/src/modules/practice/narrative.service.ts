import { and, eq, isNotNull, lt, or, sql } from 'drizzle-orm';
import { database } from '../../core/db';
import { competencyAccuracy } from '../analytics';
import { assessmentAnswersTable, assessmentsTable, mockSummariesTable, questionSetsTable, questionsTable } from '../../core/db/schema';
import { requestStructuredOutput, isModelReady } from '../ai';
import { isHalted } from '../billing';

/**
 * Post-test diagnostic narratives.
 *
 * These take several seconds to generate, so they never sit on the request
 * path. Submit inserts a `pending` row and responds; this module fills the row
 * in afterwards and the client polls for it. The row is created *before* the
 * response so the UI always has something to poll — a narrative that is missing
 * entirely is indistinguishable from one that failed.
 */

export interface NarrativeAssessment {
  /** Needed to scope the skill breakdown; every caller passes a full exam row. */
  studentId: string;
  type: string;
  score: number | null;
  totalQuestions: number;
  timeSpentSeconds: number | null;
  /** Null for an exam assembled across sets, such as topic practice. */
  setId: string | null;
}

/** Narratives are optional: with no model configured, none are ever created. */
export function narrativesAvailable(): boolean {
  return isModelReady('narrative');
}

/** A blank exam has nothing to analyse, so it never costs an AI call. */
async function hasAnswers(examId: string): Promise<boolean> {
  const [row] = await database
    .select({ id: assessmentAnswersTable.id })
    .from(assessmentAnswersTable)
    .where(and(eq(assessmentAnswersTable.examId, examId), isNotNull(assessmentAnswersTable.answeredAt)))
    .limit(1);
  return !!row;
}

export async function addPendingNarrative(examId: string): Promise<string | null> {
  if (!narrativesAvailable() || !(await hasAnswers(examId))) return null;
  const [row] = await database.insert(mockSummariesTable).values({ examId }).returning({ id: mockSummariesTable.id });
  return row.id;
}

/**
 * For retry: puts a `failed` summary back to `pending`, or creates a missing one. Every run is a paid AI call, so a
 * finished summary, or one still being written, is left alone (null). `pending` for over two minutes means the run was
 * lost, so that can be retried too. The single conditional update lets only one of two clicks through.
 */
export async function clearNarrative(examId: string): Promise<string | null> {
  if (!(await hasAnswers(examId))) return null;

  const [created] = await database
    .insert(mockSummariesTable)
    .values({ examId })
    .onConflictDoNothing()
    .returning({ id: mockSummariesTable.id });
  if (created) return created.id;

  const [reset] = await database
    .update(mockSummariesTable)
    .set({ status: 'pending', content: {}, modelUsed: '', latencyMs: null, costUsd: null, createdAt: sql`now()` })
    .where(
      and(
        eq(mockSummariesTable.examId, examId),
        or(
          eq(mockSummariesTable.status, 'failed'),
          and(eq(mockSummariesTable.status, 'pending'), lt(mockSummariesTable.createdAt, sql`now() - interval '2 minutes'`)),
        ),
      ),
    )
    .returning({ id: mockSummariesTable.id });
  return reset?.id ?? null;
}

export async function loadNarrative(examId: string) {
  const [row] = await database.select().from(mockSummariesTable).where(eq(mockSummariesTable.examId, examId)).limit(1);
  return row ?? null;
}

/**
 * Per-skill right/wrong counts for one exam — the substance the model reasons over.
 *
 * Delegates to `modules/analytics` rather than running its own query, so the
 * narrative and the progress view can never disagree about how well a student
 * did in a domain. It also inherits the analytics rules for free: tagged
 * questions only, and released exams only.
 */
async function loadSubSkillBreakdown(examId: string, studentId: string) {
  const rows = await competencyAccuracy([studentId], { examId });

  return rows.map((row) => ({
    // The key stays `subSkill`: it is the name the prompt below and the model's
    // JSON response contract both use. The value is a skill label.
    subSkill: row.skillLabel ?? row.domainLabel,
    total: row.attempted,
    wrong: row.attempted - row.correct,
    // Three misses in one skill is the point where it reads as a pattern
    // rather than noise.
    flag: row.attempted - row.correct >= 3,
  }));
}

async function resolveSectionLabel(exam: NarrativeAssessment): Promise<string> {
  if (exam.type === 'mock_english') return 'English (Reading & Writing)';
  if (exam.type === 'mock_math') return 'Math';

  // An exam drawn from across sets has no single subject to look up; the
  // generic label is correct for it.
  if (!exam.setId) return 'Practice';

  const [set] = await database
    .select({ subject: questionSetsTable.subject })
    .from(questionSetsTable)
    .where(eq(questionSetsTable.id, exam.setId))
    .limit(1);
  return set?.subject === 'math' ? 'Math' : 'English (Reading & Writing)';
}

/**
 * Generates the narrative and writes it to its row. Never throws: it runs
 * detached from any request, so a failure is recorded as `failed` status —
 * which is what the retry endpoint looks for — and logged.
 */
export async function produceNarrative(
  examId: string,
  narrativeId: string,
  exam: NarrativeAssessment,
): Promise<void> {
  try {
    // The wallet decides: with no balance left the narrative waits and the student can ask for it again later
    if (await isHalted(exam.studentId)) throw new Error('institution balance is empty');
    const breakdown = await loadSubSkillBreakdown(examId, exam.studentId);
    const section = await resolveSectionLabel(exam);

    const correct = exam.score ?? 0;
    const wrong = exam.totalQuestions - correct;
    const minutes = exam.timeSpentSeconds ? Math.round(exam.timeSpentSeconds / 60) : null;

    const systemPrompt = `You are a candid SAT diagnostic coach. A student just completed a ${section} section mock test. Analyze their performance data and return a JSON diagnostic.

Return ONLY valid JSON, no markdown:
{
  "scoreRange": "<estimated range e.g. '620–660', or null if you cannot reliably estimate>",
  "primaryGap": "<the single subSkill with the most missed questions>",
  "narrative": "<3–4 sentences. Lead with the honest pattern — no opening compliment. Cite actual numbers from the test (e.g. 'you missed 5 of 8 inference questions'). End with one specific, actionable next step.>",
  "subSkillBreakdown": [{ "subSkill": "...", "wrong": <n>, "total": <n>, "flag": <boolean> }]
}

scoreRange: base on actual wrong-per-subSkill ratios. Set to null if your estimate would be unreliable — a wrong number is worse than no number.
narrative: plain language, no encouragement filler, reference exact numbers, one concrete next step at the end.
subSkillBreakdown: include every subSkill that appeared; flag = true when wrong >= 3.`;

    const userPrompt = `Section: ${section}
Score: ${correct} correct, ${wrong} wrong of ${exam.totalQuestions} total${minutes !== null ? `\nTime: ${minutes} minutes` : ''}

SubSkill breakdown:
${breakdown.map((b) => `- ${b.subSkill}: ${b.wrong} wrong of ${b.total}${b.flag ? ' [PATTERN]' : ''}`).join('\n')}`;

    const result = await requestStructuredOutput(systemPrompt, userPrompt, 'narrative', {
      userId: exam.studentId,
      feature: 'narrative',
    });

    await database
      .update(mockSummariesTable)
      .set({
        content: result.parsed as Record<string, unknown>,
        modelUsed: result.modelUsed,
        latencyMs: result.latencyMs,
        costUsd: String(result.costUsd),
        status: 'complete',
      })
      .where(eq(mockSummariesTable.id, narrativeId));
  } catch (err) {
    console.error(`[narrative] Generation failed for exam ${examId}:`, err);
    await database
      .update(mockSummariesTable)
      .set({ status: 'failed' })
      .where(eq(mockSummariesTable.id, narrativeId))
      .catch((updateErr) => console.error('[narrative] Could not mark failed:', updateErr));
  }
}

/** Fire-and-forget wrapper — the caller has already responded to the student. */
export function produceNarrativeInBackground(examId: string, narrativeId: string, exam: NarrativeAssessment): void {
  void produceNarrative(examId, narrativeId, exam).catch((err) =>
    console.error('[narrative] Unhandled background error:', err),
  );
}

/** Re-reads the exam a narrative belongs to, for the retry path. */
export async function loadAssessmentForNarrative(examId: string): Promise<NarrativeAssessment | null> {
  const [exam] = await database
    .select({
      studentId: assessmentsTable.studentId,
      type: assessmentsTable.type,
      score: assessmentsTable.score,
      totalQuestions: assessmentsTable.totalQuestions,
      timeSpentSeconds: assessmentsTable.timeSpentSeconds,
      setId: assessmentsTable.setId,
    })
    .from(assessmentsTable)
    .where(eq(assessmentsTable.id, examId))
    .limit(1);
  return exam ?? null;
}
