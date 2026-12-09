import { Navigate } from 'react-router-dom';
import { useSessionVault } from '@/features/auth';
import { AuthCard, ReturnToAstra } from './AuthCard';

/** Where anyone without a session lands. There is no login form: students open SAT from Astra. */
export default function SignedOutPage() {
  const { user, accessToken } = useSessionVault();
  if (user && accessToken) return <Navigate to="/student/dashboard" replace />;
  return (
    <AuthCard title="Open SAT from Astra">
      <p className="m-0 text-subtle">Sign in on Astra, then choose SAT from your services.</p>
      <ReturnToAstra />
    </AuthCard>
  );
}
