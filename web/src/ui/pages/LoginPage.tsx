import { useState } from "react";
import { fetchMe, useAuth, type Role } from "../state/auth";

const API_BASE = import.meta.env.VITE_API_BASE || "http://localhost:4000";

export function LoginPage() {
  const { setSession } = useAuth();
  const [identifier, setIdentifier] = useState("admin@local.test");
  const [password, setPassword] = useState("admin123");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <h2>Sign in</h2>
        <p className="muted">Staff and admin only. Borrowers do not sign in — they approve Autopay from the Razorpay link.</p>
        {err ? <div className="card error">Error: {err}</div> : null}
        <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
          <label>
            Phone or email
            <input value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        </div>
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              const res = await fetch(`${API_BASE}/auth/login`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ identifier, password })
              });
              const json = (await res.json()) as {
                error?: string;
                token?: string;
                user?: { id: string; name: string; role: Role; permissions?: string[] };
              };
              if (!res.ok || !json.token || !json.user) throw new Error(json.error ?? "invalid_login");
              const me = await fetchMe(json.token);
              setSession({
                token: json.token,
                user: {
                  id: me.me?.id ?? json.user.id,
                  name: me.me?.name ?? json.user.name,
                  role: me.me?.role ?? json.user.role,
                  permissions: me.me?.permissions ?? json.user.permissions ?? [],
                  businessId: me.business?.id ?? null,
                  businessName: me.business?.name ?? null
                }
              });
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            } finally {
              setBusy(false);
            }
          }}
        >
          Sign in
        </button>
        <div className="muted" style={{ marginTop: 12 }}>
          Admin admin@local.test / admin123
          <br />
          Staff staff@local.test / staff123
        </div>
      </div>
    </div>
  );
}
