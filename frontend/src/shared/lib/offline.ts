import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

interface SatPrepDB extends DBSchema {
  'exam-progress': {
    key: string;
    value: {
      examId: string;
      answers: Record<string, string | null>;
      timeSpentSeconds: number;
      timerEnabled: boolean;
      examTitle?: string;
      lastSaved: string;
    };
  };
}

let dbPromise: Promise<IDBPDatabase<SatPrepDB>> | null = null;

function getDB() {
  if (!dbPromise) {
    dbPromise = openDB<SatPrepDB>('sat-prep-offline', 1, {
      upgrade(db) {
        db.createObjectStore('exam-progress', { keyPath: 'examId' });
      },
    });
  }
  return dbPromise;
}

export async function storeAssessmentProgress(
  examId: string,
  answers: Record<string, string | null>,
  timeSpentSeconds: number,
  timerEnabled: boolean = false,
  examTitle?: string,
): Promise<void> {
  try {
    const db = await getDB();
    await db.put('exam-progress', {
      examId,
      answers,
      timeSpentSeconds,
      timerEnabled,
      ...(examTitle ? { examTitle } : {}),
      lastSaved: new Date().toISOString(),
    });
  } catch {
    // Silently fail — offline storage is best-effort
  }
}

export async function loadAssessmentProgress(
  examId: string
): Promise<{ answers: Record<string, string | null>; timeSpentSeconds: number; timerEnabled: boolean } | null> {
  try {
    const db = await getDB();
    const record = await db.get('exam-progress', examId);
    if (!record) return null;
    return { answers: record.answers, timeSpentSeconds: record.timeSpentSeconds, timerEnabled: record.timerEnabled ?? false };
  } catch {
    return null;
  }
}

export async function fetchAllAssessmentProgress(): Promise<Array<{ examId: string; timerEnabled: boolean; examTitle?: string; lastSaved: string }>> {
  try {
    const db = await getDB();
    const records = await db.getAll('exam-progress');
    return records.map((r) => ({ examId: r.examId, timerEnabled: r.timerEnabled ?? false, examTitle: r.examTitle, lastSaved: r.lastSaved }));
  } catch {
    return [];
  }
}

export async function clearAssessmentProgress(examId: string): Promise<void> {
  try {
    const db = await getDB();
    await db.delete('exam-progress', examId);
  } catch {
    // Silently fail
  }
}
