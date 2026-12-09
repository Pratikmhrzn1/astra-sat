import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchConfig } from '@/features/auth/api';
import { PoweredBy } from '@/shared/ui/PoweredBy';

/** A small centred card for the pages that have no session (opening SAT, signed out). */
export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="min-h-screen bg-paper flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-ink/10 bg-white p-7 flex flex-col gap-4 shadow-sm">
        <h1 className="m-0 font-display text-2xl font-bold tracking-[-0.03em] text-ink">{title}</h1>
        {children}
      </div>
      <PoweredBy />
    </main>
  );
}

/** The way back: students sign in on Astra, never here. */
export function ReturnToAstra() {
  const { data } = useQuery({ queryKey: ['config'], queryFn: fetchConfig, meta: { handlesError: true } });
  if (!data) return null;
  return (
    <a href={data.metaUrl} className="inline-flex h-11 items-center justify-center rounded-full bg-ink px-5 text-sm font-semibold text-white no-underline">
      Go to Astra
    </a>
  );
}
