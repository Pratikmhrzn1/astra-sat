import React from 'react';
import { Navigate } from 'react-router-dom';
import { useSessionVault } from '@/features/auth';

/** Every page here is for a student who opened SAT from Astra; anyone else is sent to the signed-out page. */
export function GuardedRoute({ children }: { children: React.ReactNode }) {
  const { user, accessToken } = useSessionVault();
  if (!user || !accessToken) return <Navigate to="/signed-out" replace />;
  return <>{children}</>;
}
