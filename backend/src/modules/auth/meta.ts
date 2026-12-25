import { settings } from '../../core/config/env';

// What astra-meta says about a student when asked (its GET /api/internal/students/:id)
export interface MetaCheck {
  allowed: boolean;
  reason: 'ok' | 'disabled' | 'ended' | 'suspended' | 'no_service' | 'not_found';
  student?: { id: string; name: string; email: string };
  organization?: { id: string; slug: string; name: string; logoUrl: string | null };
  accessEndsAt?: string | null;
  /** Sessions started before this are over */
  passwordChangedAt?: string | null;
  /** The institution's wallet: ok, low (warn only) or halted (no AI and no new tests) */
  billing?: 'ok' | 'low' | 'halted';
}

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; result: MetaCheck }>();

/**
 * Asks meta whether this student may still use SAT. Answers for a minute are reused, so two tabs renewing together
 * ask once. Returns null if meta cannot be reached: the caller decides how long that is acceptable.
 */
export async function checkStudent(metaStudentId: string): Promise<MetaCheck | null> {
  const hit = cache.get(metaStudentId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  try {
    const res = await fetch(`${settings.meta.url}/api/internal/students/${metaStudentId}`, {
      headers: { Authorization: `Bearer ${settings.meta.serviceKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const result = (await res.json()) as MetaCheck;
    cache.set(metaStudentId, { at: Date.now(), result });
    return result;
  } catch {
    return null;
  }
}

/** For tests */
export const clearMetaCache = () => cache.clear();
