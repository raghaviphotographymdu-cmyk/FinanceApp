import { useEffect, useState } from "react";
import { useApi } from "../api/http";
import { useAuth } from "../state/auth";

export function AuthBar() {
  const { session, setSession, refresh } = useAuth();
  const { request } = useApi();
  const [businesses, setBusinesses] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    if (!session) return;
    if (session.user.role === "staff" && !session.user.permissions.includes("businesses")) return;
    request<{ businesses: Array<{ id: string; name: string }> }>("/businesses")
      .then((r) => setBusinesses(r.businesses))
      .catch(() => setBusinesses([]));
  }, [session, request]);

  if (!session) return null;

  return (
    <div className="authbar">
      <div className="authbar-row">
        <span>
          {session.user.name} <span className="muted">({session.user.role})</span>
        </span>
        {businesses.length > 0 ? (
          <select
            value={session.user.businessId ?? ""}
            onChange={async (e) => {
              await request(`/businesses/${e.target.value}/activate`, { method: "POST" });
              await refresh();
            }}
          >
            {businesses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="muted">{session.user.businessName ?? ""}</span>
        )}
        <button
          className="secondary"
          onClick={async () => {
            try {
              await request("/auth/logout", { method: "POST" });
            } catch {
              /* session may already be gone */
            }
            setSession(null);
          }}
        >
          Log out
        </button>
      </div>
    </div>
  );
}
