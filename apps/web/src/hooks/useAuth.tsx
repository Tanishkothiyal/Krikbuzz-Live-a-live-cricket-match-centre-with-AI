import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { PublicUser } from '@krikbuzz/shared';
import { api, type AuthResponse } from '../lib/api';
import { loadStoredAuth, saveStoredAuth, type StoredAuth } from '../lib/storage';

export interface AuthContextValue {
  user: PublicUser | null;
  token: string | null;
  loading: boolean;
  login(input: { email: string; password: string }): Promise<PublicUser>;
  signup(input: { email: string; username: string; password: string }): Promise<PublicUser>;
  logout(): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<StoredAuth | null>(() => loadStoredAuth());
  const [loading, setLoading] = useState<boolean>(() => loadStoredAuth() !== null);

  useEffect(() => {
    const stored = loadStoredAuth();
    if (!stored) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    api
      .me(stored.token)
      .then((result) => {
        if (cancelled) return;
        const next: StoredAuth = { token: stored.token, user: result.user };
        setAuth(next);
        saveStoredAuth(next);
      })
      .catch(() => {
        if (cancelled) return;
        setAuth(null);
        saveStoredAuth(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const applyAuth = useCallback((response: AuthResponse): PublicUser => {
    const next: StoredAuth = { token: response.token, user: response.user };
    setAuth(next);
    saveStoredAuth(next);
    return response.user;
  }, []);

  const login = useCallback(
    async (input: { email: string; password: string }) => applyAuth(await api.login(input)),
    [applyAuth],
  );

  const signup = useCallback(
    async (input: { email: string; username: string; password: string }) => applyAuth(await api.signup(input)),
    [applyAuth],
  );

  const logout = useCallback(() => {
    setAuth(null);
    saveStoredAuth(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: auth?.user ?? null,
      token: auth?.token ?? null,
      loading,
      login,
      signup,
      logout,
    }),
    [auth, loading, login, signup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside an AuthProvider');
  return context;
}
