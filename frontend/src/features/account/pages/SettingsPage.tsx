import { useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { signOut as endSession, useSessionVault } from '@/features/auth';
import { fetchProfile as getStudentProfile, editLearnerDossier as updateStudentProfile } from '@/features/progress';
import { fetchApiError } from '@/shared/api/http';
import { ScreenMasthead, Switch, screenStyle } from '@/shared/ui';
import { COMPOSITE_CEILING, COMPOSITE_FLOOR, daysRemaining } from '@/entities/score';
import { classes } from '@/shared/lib/utils';
import {
  PreferencesCluster, PreferencesRow, settingsFieldClass, settingsCaptionClass,
} from '@/features/account/components/SettingsCard';

// ── Main component ─────────────────────────────────────────────────────────────

export default function LearnerSettings() {
  const { user, logout } = useSessionVault();
  const navigate = useNavigate();

  // Test preferences (localStorage)
  const [timerOn, setTimerOn] = useState(() => localStorage.getItem('sat-timer-pref') === 'true');
  const [largeFontOn, setLargeFontOn] = useState(() => localStorage.getItem('sat-font-pref') === 'true');

  // Goal — the first student preference kept on the server rather than in
  // localStorage, because the dashboard and the teacher's view both read it.
  const queryClient = useQueryClient();
  const { data: goal } = useQuery({ queryKey: ['student', 'profile'], queryFn: getStudentProfile });
  const [targetInput, setTargetInput] = useState('');
  const [testDateInput, setTestDateInput] = useState('');
  const [goalError, setGoalError] = useState('');
  const [goalSaved, setGoalSaved] = useState(false);

  // Seeded from the server once it arrives, then left alone so a save in
  // progress cannot clobber what the student is typing.
  useEffect(() => {
    if (!goal) return;
    setTargetInput(goal.targetScore === null ? '' : String(goal.targetScore));
    setTestDateInput(goal.testDate ?? '');
  }, [goal?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const goalMutation = useMutation({
    mutationFn: (payload: { targetScore: number | null; testDate: string | null }) =>
      updateStudentProfile(payload),
    onSuccess: (saved) => {
      setGoalError('');
      setGoalSaved(true);
      queryClient.setQueryData(['student', 'profile'], saved);
      setTimeout(() => setGoalSaved(false), 2000);
    },
    onError: (err) => { setGoalSaved(false); setGoalError(fetchApiError(err)); },
  });

  const handleSaveGoal = () => {
    const trimmed = targetInput.trim();
    if (trimmed === '') {
      goalMutation.mutate({ targetScore: null, testDate: testDateInput || null });
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < COMPOSITE_FLOOR || parsed > COMPOSITE_CEILING) {
      setGoalError(`Target must be between ${COMPOSITE_FLOOR} and ${COMPOSITE_CEILING}.`);
      return;
    }

    // Rounded here rather than rejected: SAT scores are reported in tens, and a
    // student typing 1447 means "about 1450", not "invalid input".
    const rounded = Math.round(parsed / 10) * 10;
    setTargetInput(String(rounded));
    goalMutation.mutate({ targetScore: rounded, testDate: testDateInput || null });
  };

  const goalDays = daysRemaining(testDateInput || null);

  const toggleTimer = () => {
    const next = !timerOn;
    setTimerOn(next);
    localStorage.setItem('sat-timer-pref', String(next));
  };

  const toggleLargeFont = () => {
    const next = !largeFontOn;
    setLargeFontOn(next);
    localStorage.setItem('sat-font-pref', String(next));
  };

  const handleSignOut = () => { void endSession().catch(() => {}); logout(); navigate('/signed-out', { replace: true }); };

  const initials = user?.name.split(' ').map((w) => w[0]).slice(0, 2).join('') ?? '?';

  const pillBtn = 'h-[38px] rounded-full text-[13px] font-semibold cursor-pointer w-full sm:w-auto';

  return (
    <div className={classes(screenStyle, 'max-w-[820px] mx-auto')}>
      <ScreenMasthead title="Settings" subtitle="Your goal and how the test player behaves for you." className="mb-7" />

      <PreferencesCluster title="Profile">
        {/* Avatar + name display */}
        <div className="flex items-center gap-3.5 px-5 py-[18px] border-b border-sunken">
          <div className="w-[42px] h-[42px] sm:w-[52px] sm:h-[52px] rounded-full bg-ink text-white flex items-center justify-center text-base sm:text-xl font-semibold shrink-0">
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[15px] sm:text-base font-semibold truncate">{user?.name}</div>
            <div className="text-[13px] text-subtle truncate">{user?.email}</div>
          </div>
        </div>

        {/* Email — read only */}
        <div className="px-5 py-[15px]">
          <label className={settingsCaptionClass}>Email address</label>
          <div className="h-[42px] px-3.5 border border-border rounded-[10px] text-sm bg-[#F8F6F2] text-subtle flex items-center">
            {user?.email}
          </div>
          <p className="mt-[5px] mb-0 text-xs text-muted">Your name and email come from your institution.</p>
        </div>
      </PreferencesCluster>

      <PreferencesCluster title="Your goal">
        <PreferencesRow
          title="Target score"
          desc={`The total you're aiming for, ${COMPOSITE_FLOOR}–${COMPOSITE_CEILING}. Your dashboard measures progress against this instead of a default.`}
          control={
            <input
              type="number"
              inputMode="numeric"
              min={COMPOSITE_FLOOR}
              max={COMPOSITE_CEILING}
              step={10}
              value={targetInput}
              onChange={(e) => { setTargetInput(e.target.value); setGoalError(''); }}
              placeholder="Not set"
              className={classes(settingsFieldClass, 'w-full sm:w-[120px]')}
            />
          }
          stack
        />
        <PreferencesRow
          title="Test date"
          desc={
            goalDays === null
              ? 'The SAT sitting you are preparing for.'
              : goalDays >= 0
                ? `${goalDays} ${goalDays === 1 ? 'day' : 'days'} away.`
                : 'This date has passed.'
          }
          control={
            <input
              type="date"
              value={testDateInput}
              onChange={(e) => { setTestDateInput(e.target.value); setGoalError(''); }}
              className={classes(settingsFieldClass, 'w-full sm:w-[170px]')}
            />
          }
          stack
        />
        <PreferencesRow
          title="Save goal"
          desc={goalError || (goalSaved ? 'Saved.' : 'Leave the target empty to clear it.')}
          control={
            <button
              onClick={handleSaveGoal}
              disabled={goalMutation.isPending}
              className={classes(pillBtn, 'px-4 bg-accent-text text-white disabled:cursor-default disabled:opacity-60')}
            >
              {goalMutation.isPending ? 'Saving…' : 'Save'}
            </button>
          }
          stack
        />
      </PreferencesCluster>

      <PreferencesCluster title="Test experience">
        <PreferencesRow
          title="Practice timer on by default"
          desc="Start individual practice sets with the 20-minute countdown running."
          control={<Switch on={timerOn} onClick={toggleTimer} label="Practice timer on by default" />}
        />
        <PreferencesRow
          title="Larger question text"
          desc="Increases font size in the test player for easier reading."
          control={<Switch on={largeFontOn} onClick={toggleLargeFont} label="Larger question text" />}
        />
      </PreferencesCluster>

      <PreferencesCluster title="Account" className="mb-0">
        <PreferencesRow
          title="Sign out"
          desc="Sign out of your account on this device."
          control={
            <button onClick={handleSignOut} className={classes(pillBtn, 'px-[18px] bg-ink text-white')}>
              Sign out
            </button>
          }
          stack
        />
      </PreferencesCluster>

    </div>
  );
}
