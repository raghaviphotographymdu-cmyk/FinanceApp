import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

export type Role = "user" | "admin" | "staff";

export type SessionUser = {
  id: string;
  name: string;
  role: Role;
  permissions: string[];
  businessId: string | null;
  businessName: string | null;
};

export type Session = {
  token: string;
  user: SessionUser;
};

type MeResponse = {
  me: {
    id: string;
    name: string;
    role: Role;
    permissions?: string[] | null;
  } | null;
  business?: { id: string; name: string } | null;
};

const AuthCtx = createContext<{
  session: Session | null;
  ready: boolean;
  setSession: (s: Session | null) => void;
  refresh: () => Promise<void>;
} | null>(null);

const STORAGE_KEY = "financeapp_session";

function readStored(): Session | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

export async function fetchMe(token: string): Promise<MeResponse> {
  const res = await fetch(`${API_BASE}/me`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error("invalid_session");
  return (await res.json()) as MeResponse;
}

function toSession(token: string, me: MeResponse, fallback?: SessionUser): Session {
  return {
    token,
    user: {
      id: me.me?.id ?? fallback?.id ?? "",
      name: me.me?.name ?? fallback?.name ?? "",
      role: me.me?.role ?? fallback?.role ?? "user",
      permissions: me.me?.permissions ?? fallback?.permissions ?? [],
      businessId: me.business?.id ?? null,
      businessName: me.business?.name ?? null
    }
  };
}

export function AuthProvider(props: { children: React.ReactNode }) {
  const [session, setSessionState] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  const setSession = useCallback((next: Session | null) => {
    if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else localStorage.removeItem(STORAGE_KEY);
    setSessionState(next);
  }, []);

  const refresh = useCallback(async () => {
    const current = readStored();
    if (!current?.token) {
      setSession(null);
      return;
    }
    const me = await fetchMe(current.token);
    setSession(toSession(current.token, me, current.user));
  }, [setSession]);

  useEffect(() => {
    const stored = readStored();
    if (!stored?.token) {
      setReady(true);
      return;
    }
    fetchMe(stored.token)
      .then((me) => setSession(toSession(stored.token, me, stored.user)))
      .catch(() => setSession(null))
      .finally(() => setReady(true));
  }, []);

  const value = useMemo(() => ({ session, ready, setSession, refresh }), [session, ready, setSession, refresh]);
  return <AuthCtx.Provider value={value}>{props.children}</AuthCtx.Provider>;
}

export function useAuth() {
  const v = useContext(AuthCtx);
  if (!v) throw new Error("useAuth must be used within AuthProvider");
  return v;
}

export function useCan() {
  const { session } = useAuth();
  return (permission: string) => {
    if (!session) return false;
    if (session.user.role !== "staff") return true;
    return session.user.permissions.includes(permission);
  };
}
