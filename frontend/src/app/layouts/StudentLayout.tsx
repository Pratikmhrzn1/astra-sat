import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { fetchConfig } from '@/features/auth/api';
import RootFrame, { type FrameMenuItem } from './AppShell';

const NAV: FrameMenuItem[] = [
  { path: '/student/dashboard', label: 'Dashboard', tabLabel: 'Home', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.6"/>
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.6"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.6"/>
    </svg>
  )},
  { path: '/student/mock-test', label: 'Mock Test', tabLabel: 'Mock', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 3h6a2 2 0 0 1 2 2H7a2 2 0 0 1 2-2Z"/>
      <rect x="4" y="4" width="16" height="17" rx="2.5"/>
      <path d="M8.5 13l2 2 4-4.5"/>
    </svg>
  )},
  { path: '/student/exams', label: 'Practice Tests', tabLabel: 'Practice', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="3" width="16" height="18" rx="2.5"/>
      <path d="M8 8h8M8 12h8M8 16h4"/>
    </svg>
  )},
  { path: '/student/results', label: 'History', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 5.5A9 9 0 1 1 3 12"/>
      <path d="M3 4v4h4"/>
      <path d="M12 8v4.5l3 1.8"/>
    </svg>
  )},
  { path: '/student/progress', label: 'Progress', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 20h18"/>
      <path d="M6 20v-6M11 20V8M16 20v-9M21 20V4"/>
    </svg>
  )},
  { path: '/student/mistakes', label: 'Mistake Bank', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9"/>
      <circle cx="12" cy="12" r="4.5"/>
      <circle cx="12" cy="12" r="0.9" fill="currentColor"/>
    </svg>
  )},
  { path: '/student/settings', label: 'Settings', icon: (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <line x1="4" y1="7" x2="20" y2="7"/>
      <circle cx="9" cy="7" r="2.3" fill="currentColor"/>
      <line x1="4" y1="17" x2="20" y2="17"/>
      <circle cx="15" cy="17" r="2.3" fill="currentColor"/>
    </svg>
  )},
];

const SettingsIcon = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>
  </svg>
);

const ReportIcon = (
  <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M5 21V4M5 4h11l-2 4 2 4H5"/>
  </svg>
);

export default function LearnerLayout() {
  const navigate = useNavigate();
  // the report form lives on Astra
  const { data: config } = useQuery({ queryKey: ['config'], queryFn: fetchConfig, meta: { handlesError: true } });

  return (
    <RootFrame
      nav={NAV}
      tabPaths={['/student/dashboard', '/student/exams', '/student/mock-test', '/student/results']}
      profileSubtitle="Account"
      utilityAction={config && {
        label: 'Report a problem',
        icon: ReportIcon,
        onClick: () => window.open(new URL('/report?exam=sat', config.metaUrl), '_blank', 'noopener'),
      }}
      menuActions={[{ label: 'Account settings', icon: SettingsIcon, onClick: () => navigate('/student/settings') }]}
    />
  );
}
