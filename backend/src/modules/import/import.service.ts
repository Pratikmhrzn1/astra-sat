import fs from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { v5 as uuidv5 } from 'uuid';
import { settings } from '../../core/config/env';
import { database, type DbTransaction } from '../../core/db';
import { competenciesTable, passagesTable, questionSetsTable, questionsTable } from '../../core/db/schema';
import { invalidRequest } from '../../core/errors';
import { fileSchema, type FileQuestion, type FileSet } from './import.schema';

// Questions are written in astra-editor and loaded here by `npm run import`, through key-protected endpoints.
// Nothing in this module is reachable by students.

export interface ImportReport {
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  /** Sets by what they were marked in the editor; only published ones are shown to students. */
  sets: { published: number; draft: number; archived: number };
  problems: string[];
}

// A fixed namespace, so a set or question the editor gave no id always gets the same id on every load
const NAMESPACE = '7d2f6c3e-5a41-4c0e-9d7b-3b1f0f3a9a11';
const SKILLS_ERROR = 'is not one of the SAT skills';
const isWebAddress = (ref: string) => /^https?:\/\//i.test(ref);

/** The folder (inside the uploads folder) the question pictures live in. */
export const IMAGE_FOLDER = 'questions';

// What the picture's address becomes once it has been uploaded
const storedImage = (ref: string | null) => (ref === null || isWebAddress(ref) ? ref : `/uploads/${IMAGE_FOLDER}/${ref}`);

/** The rules a single question must follow, in plain words. Empty when it is fine. */
function questionProblems(q: FileQuestion, passageCount: number, skills: Set<string>): string[] {
  const problems: string[] = [];
  if (q.questionType === 'multiple_choice') {
    if ([q.optionA, q.optionB, q.optionC, q.optionD].some((o) => o === null)) problems.push('all four options (A to D) must be filled in');
    if (q.correctAnswer === null) problems.push('the correct answer (A to D) is not chosen');
  } else if (q.correctAnswerText === null) {
    problems.push('the correct answer is missing');
  }
  if (q.passageIndex !== null && q.passageIndex >= passageCount) problems.push('it points at a passage that does not exist');
  if (q.skillCode !== null && !skills.has(q.skillCode)) problems.push(`the skill “${q.skillCode}” ${SKILLS_ERROR}`);
  return problems;
}

class Rollback extends Error {}

export async function importContent(raw: unknown, { dryRun }: { dryRun: boolean }): Promise<ImportReport> {
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 20).map((i) => `${i.path.join(' → ') || 'the file'}: ${i.message}`);
    throw invalidRequest(`The file is not a valid astra-sat file. ${issues.join('; ')}`, { details: issues });
  }

  const skills = new Set((await database.select({ code: competenciesTable.code }).from(competenciesTable)).map((r) => r.code));
  const report: ImportReport = { dryRun, created: 0, updated: 0, unchanged: 0, sets: { published: 0, draft: 0, archived: 0 }, problems: [] };

  // Say every problem at once, before anything is written
  parsed.data.sets.forEach((set, i) => {
    const name = `Set “${set.title}”`;
    set.questions.forEach((q, j) => {
      for (const p of questionProblems(q, set.passages.length, skills)) report.problems.push(`${name} → Question ${j + 1}: ${p}`);
    });
  });
  if (report.problems.length) return report;

  try {
    await database.transaction(async (tx) => {
      for (const set of parsed.data.sets) {
        report.sets[set.status] += 1;
        const result = await upsertSet(tx, set);
        report[result] += 1;
      }
      // Archived, so every list of things to start leaves them out; exams already taken stay readable, and sending
      // the set again as published brings it back
      if (parsed.data.unpublished.length) {
        const hidden = await tx
          .update(questionSetsTable)
          .set({ archivedAt: new Date(), updatedAt: new Date() })
          .where(and(inArray(questionSetsTable.id, parsed.data.unpublished), isNull(questionSetsTable.archivedAt)))
          .returning({ id: questionSetsTable.id });
        report.updated += hidden.length;
      }
      // A dry run does everything, counts what would change, and then undoes it
      if (dryRun) throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return report;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function upsertSet(tx: DbTransaction, set: FileSet): Promise<'created' | 'updated' | 'unchanged'> {
  const setId = set.id ?? uuidv5(`set|${set.subject}|${set.title}`, NAMESPACE);
  const [existing] = await tx.select().from(questionSetsTable).where(eq(questionSetsTable.id, setId));
  let changed = false;

  const values = {
    title: set.title,
    subject: set.subject,
    description: set.description,
    difficulty: set.difficulty,
    isDraft: set.status === 'draft',
  };
  if (!existing) {
    await tx.insert(questionSetsTable).values({ id: setId, ...values, archivedAt: set.status === 'archived' ? new Date() : null });
    changed = true;
  } else {
    const wasArchived = existing.archivedAt !== null;
    const diff = !same({ ...values, a: set.status === 'archived' }, { title: existing.title, subject: existing.subject, description: existing.description, difficulty: existing.difficulty, isDraft: existing.isDraft, a: wasArchived });
    if (diff) {
      await tx
        .update(questionSetsTable)
        .set({ ...values, archivedAt: set.status === 'archived' ? (existing.archivedAt ?? new Date()) : null, updatedAt: new Date() })
        .where(eq(questionSetsTable.id, setId));
      changed = true;
    }
  }

  // Passages: by id, in file order
  const passageIds = set.passages.map((p, i) => p.id ?? uuidv5(`passage|${setId}|${i}`, NAMESPACE));
  const oldPassages = new Map((await tx.select().from(passagesTable).where(eq(passagesTable.setId, setId))).map((p) => [p.id, p]));
  for (const [i, p] of set.passages.entries()) {
    const id = passageIds[i]!;
    const old = oldPassages.get(id);
    const v = { title: p.title, passageText: p.passageText, orderIndex: i };
    if (!old) {
      await tx.insert(passagesTable).values({ id, setId, ...v });
      changed = true;
    } else if (!same(v, { title: old.title, passageText: old.passageText, orderIndex: old.orderIndex })) {
      await tx.update(passagesTable).set(v).where(eq(passagesTable.id, id));
      changed = true;
    }
  }

  // Questions: by id, in file order. One the file no longer has is retired (kept for exams already taken).
  const questionIds = set.questions.map((q, i) => q.id ?? uuidv5(`question|${setId}|${i}`, NAMESPACE));
  const oldQuestions = new Map((await tx.select().from(questionsTable).where(eq(questionsTable.setId, setId))).map((q) => [q.id, q]));
  for (const [i, q] of set.questions.entries()) {
    const id = questionIds[i]!;
    const old = oldQuestions.get(id);
    const v = {
      passageId: q.passageIndex === null ? null : passageIds[q.passageIndex]!,
      questionType: q.questionType,
      questionText: q.questionText,
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      correctAnswer: q.correctAnswer,
      correctAnswerText: q.correctAnswerText,
      explanation: q.explanation,
      skillCode: q.skillCode,
      difficulty: q.difficulty,
      imageUrl: storedImage(q.imageUrl),
      orderIndex: i,
    };
    if (!old) {
      await tx.insert(questionsTable).values({ id, setId, ...v });
      changed = true;
    } else {
      const { passageId, questionType, questionText, optionA, optionB, optionC, optionD, correctAnswer, correctAnswerText, explanation, skillCode, difficulty, imageUrl, orderIndex, retiredAt } = old;
      const current = { passageId, questionType, questionText, optionA, optionB, optionC, optionD, correctAnswer, correctAnswerText, explanation, skillCode, difficulty, imageUrl, orderIndex };
      if (!same(v, current) || retiredAt !== null) {
        await tx.update(questionsTable).set({ ...v, retiredAt: null }).where(eq(questionsTable.id, id));
        changed = true;
      }
    }
  }
  const gone = questionIds.length
    ? await tx
        .update(questionsTable)
        .set({ retiredAt: new Date() })
        .where(and(eq(questionsTable.setId, setId), isNull(questionsTable.retiredAt), notInArray(questionsTable.id, questionIds)))
        .returning({ id: questionsTable.id })
    : [];
  if (gone.length) changed = true;

  // Passages the file no longer has (questions that used them were re-pointed or retired above)
  const stale = [...oldPassages.keys()].filter((id) => !passageIds.includes(id));
  if (stale.length) {
    await tx.delete(passagesTable).where(inArray(passagesTable.id, stale));
    changed = true;
  }

  return !existing ? 'created' : changed ? 'updated' : 'unchanged';
}

/** A picture's name as the editor gives it: folders and a file name, nothing that could leave the pictures folder. */
export function safeImageKey(key: string): string {
  const clean = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.length > 200 || !/^[A-Za-z0-9._\- /]+$/.test(clean) || clean.split('/').some((p) => p === '..' || p === '.' || p === '')) {
    throw invalidRequest('The picture name is not allowed (use letters, numbers, dots, dashes and folders)');
  }
  return clean;
}

export async function importMedia(key: string, bytes: Buffer): Promise<{ key: string; url: string; bytes: number }> {
  if (bytes.length === 0) throw invalidRequest('The picture is empty');
  const clean = safeImageKey(key);
  const dest = path.join(settings.uploads.dir, IMAGE_FOLDER, clean);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, bytes);
  return { key: clean, url: `/uploads/${IMAGE_FOLDER}/${clean}`, bytes: bytes.length };
}
