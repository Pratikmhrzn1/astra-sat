import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { launch, useSessionVault } from '@/features/auth';
import { fetchApiError } from '@/shared/api/http';
import { applyBranding, brandFromLaunchToken } from '@/shared/lib/branding';
import { AuthCard, ReturnToAstra } from './AuthCard';

/**
 * Astra sends the student here as /launch#token=... The token is in the part after the # so it never reaches a
 * server log. It is read once, removed from the address bar, and exchanged for a session.
 */
export default function LaunchPage() {
  const { user, accessToken, login } = useSessionVault();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (started.current) return; // React runs effects twice in development; a token works only once
    started.current = true;
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
    window.history.replaceState(null, '', '/launch');
    if (!token) {
      setError('This link is incomplete. Open SAT again from Astra.');
      return;
    }
    applyBranding(brandFromLaunchToken(token));
    launch(token)
      .then((reply) => login(reply.user, reply.accessToken))
      .catch((err: unknown) => setError(fetchApiError(err)));
  }, [login]);

  if (user && accessToken) return <Navigate to="/student/dashboard" replace />;
  if (error) {
    return (
      <AuthCard title="Could not open SAT">
        <p className="m-0 text-subtle">{error}</p>
        <ReturnToAstra />
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Opening SAT…">
      <p className="m-0 text-subtle">One moment.</p>
    </AuthCard>
  );
}
