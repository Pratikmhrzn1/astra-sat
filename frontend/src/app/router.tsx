import { lazy, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { RouteFence } from '@/app/RouteBoundary';
import { useSessionVault } from '@/features/auth';
import { GuardedRoute } from '@/app/ProtectedRoute';

import LearnerLayout from '@/app/layouts/StudentLayout';


const Launch = lazy(() => import('@/features/auth/pages/LaunchPage'));
const SignedOut = lazy(() => import('@/features/auth/pages/SignedOutPage'));

const StudentDashboard = lazy(() => import('@/features/dashboard/pages/StudentDashboardPage'));
const ExamCatalogue = lazy(() => import('@/features/practice/pages/ExamCataloguePage'));
const TakeExam = lazy(() => import('@/features/exam-player/pages/TakeExamPage'));
const MockTest = lazy(() => import('@/features/practice/pages/MockTestPage'));
const Results = lazy(() => import('@/features/exam-review/pages/ResultsPage'));
const Mistakes = lazy(() => import('@/features/mistakes/pages/MistakesPage'));
const Progress = lazy(() => import('@/features/progress/pages/ProgressPage'));
const ExamDetail = lazy(() => import('@/features/exam-review/pages/ExamDetailPage'));
const StudentSettings = lazy(() => import('@/features/account/pages/SettingsPage'));







/**
 * Every routed page gets its own chunk (so a student never downloads the teacher
 * content editor or the admin database tools), plus a boundary that shows a
 * loading state and catches render crashes instead of blanking the app.
 */
function page(node: ReactNode) {
  return <RouteFence>{node}</RouteFence>;
}

/** Sends a signed-in student to their dashboard, and everyone else to the signed-out page. */
function RootRedirect() {
  const { user } = useSessionVault();
  return <Navigate to={user ? '/student/dashboard' : '/signed-out'} replace />;
}

/** The whole route table. The exam player sits outside the layout: it is full-screen with no navigation to leave by mid-test. */
export function RootRoutes() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/launch" element={page(<Launch />)} />
        <Route path="/signed-out" element={page(<SignedOut />)} />

        <Route
          path="/student"
          element={
            <GuardedRoute>
              <LearnerLayout />
            </GuardedRoute>
          }
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={page(<StudentDashboard />)} />
          <Route path="exams" element={page(<ExamCatalogue />)} />
          <Route path="mock-test" element={page(<MockTest />)} />
          <Route path="results" element={page(<Results />)} />
          <Route path="results/:examId" element={page(<ExamDetail />)} />
          <Route path="progress" element={page(<Progress />)} />
          <Route path="mistakes" element={page(<Mistakes />)} />
          <Route path="settings" element={page(<StudentSettings />)} />
        </Route>

        <Route
          path="/student/exams/:examId"
          element={
            <GuardedRoute>
              {page(<TakeExam />)}
            </GuardedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
