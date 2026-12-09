import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** The student, as the API describes them after a launch from Astra. There are no other kinds of user here. */
export interface SessionAccount {
  id: string;
  name: string;
  email: string;
  role: 'student';
  institution: { name: string; slug: string; logoUrl: string | null };
  accessEndsAt: string | null;
}

interface AuthState {
  user: SessionAccount | null;
  accessToken: string | null;
  login: (user: SessionAccount, accessToken: string) => void;
  logout: () => void;
  setAccessToken: (token: string) => void;
}

export const useSessionVault = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      accessToken: null,
      login: (user, accessToken) => set({ user, accessToken }),
      logout: () => set({ user: null, accessToken: null }),
      setAccessToken: (accessToken) => set({ accessToken }),
    }),
    { name: 'astra-sat-auth' },
  ),
);
