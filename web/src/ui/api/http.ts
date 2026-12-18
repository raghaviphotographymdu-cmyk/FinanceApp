import { useCallback } from "react";
import { useAuth } from "../state/auth";

export const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

export function useApi() {
  const { session, setSession } = useAuth();

  const request = useCallback(
    async function request<T>(path: string, init?: RequestInit): Promise<T> {
      if (!session?.token) throw new Error("missing_session");
      const headers = new Headers(init?.headers ?? {});
      headers.set("authorization", `Bearer ${session.token}`);
      if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json");

      const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
      if (res.status === 401) setSession(null);
      const text = await res.text();
      let json: unknown = null;
      if (text) {
        try {
          json = JSON.parse(text) as unknown;
        } catch {
          throw new Error(res.ok ? "invalid_json" : `http_${res.status}: ${text.slice(0, 200)}`);
        }
      }
      if (!res.ok) {
        const errObj = json && typeof json === "object" && json !== null ? (json as { error?: unknown; detail?: unknown }) : null;
        const err = errObj?.error
          ? errObj.detail
            ? `${String(errObj.error)}: ${String(errObj.detail)}`
            : String(errObj.error)
          : `http_${res.status}`;
        throw new Error(err);
      }
      return json as T;
    },
    [session?.token, setSession]
  );

  const download = useCallback(
    async (path: string, filename: string) => {
      if (!session?.token) throw new Error("missing_session");
      const res = await fetch(`${API_BASE}${path}`, { headers: { authorization: `Bearer ${session.token}` } });
      if (res.status === 401) setSession(null);
      if (!res.ok) {
        const text = await res.text();
        let message = `http_${res.status}`;
        try {
          const json = JSON.parse(text) as { error?: unknown };
          if (json?.error) message = String(json.error);
        } catch {
          if (text) message = `http_${res.status}`;
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    },
    [session?.token, setSession]
  );

  return { request, download };
}
