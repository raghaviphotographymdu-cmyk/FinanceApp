import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";

const ALL_PERMISSIONS = [
  "parties",
  "loans",
  "ledger",
  "reports",
  "reminders",
  "invoices",
  "inventory",
  "businesses",
  "autopay"
];

type Staff = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  status: string;
  permissions: string[];
  owner_user_id: string;
  owner_name: string | null;
};

type UserRow = { id: string; name: string; role: string };

export function StaffPage() {
  const { request } = useApi();
  const [staff, setStaff] = useState<Staff[]>([]);
  const [owners, setOwners] = useState<UserRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    phone: "",
    email: "",
    password: "",
    owner_user_id: "",
    permissions: ["parties", "loans", "ledger"] as string[]
  });
  const [borrower, setBorrower] = useState({ name: "", phone: "", email: "" });

  async function refresh() {
    const [s, u] = await Promise.all([
      request<{ staff: Staff[] }>("/admin/staff"),
      request<{ users: UserRow[] }>("/admin/users")
    ]);
    setStaff(s.staff);
    const ownerRows = u.users.filter((user) => user.role === "user" || user.role === "admin");
    setOwners(ownerRows);
    setForm((prev) => ({ ...prev, owner_user_id: prev.owner_user_id || ownerRows[0]?.id || "" }));
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Staff</h2>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="card">
        <div className="card-title">New borrower (no login)</div>
        <p className="muted">Borrowers never sign in. Use a real +91 phone so Razorpay can send the Autopay link.</p>
        <div className="form-grid">
          <label>
            Name
            <input value={borrower.name} onChange={(e) => setBorrower({ ...borrower, name: e.target.value })} />
          </label>
          <label>
            Phone
            <input value={borrower.phone} onChange={(e) => setBorrower({ ...borrower, phone: e.target.value })} placeholder="+91XXXXXXXXXX" />
          </label>
          <label>
            Email
            <input value={borrower.email} onChange={(e) => setBorrower({ ...borrower, email: e.target.value })} />
          </label>
        </div>
        <button
          onClick={async () => {
            setErr(null);
            try {
              await request("/admin/users", {
                method: "POST",
                body: JSON.stringify({
                  name: borrower.name,
                  phone: borrower.phone,
                  email: borrower.email || undefined
                })
              });
              setBorrower({ name: "", phone: "", email: "" });
              await refresh();
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            }
          }}
        >
          Create borrower
        </button>
      </div>

      <div className="card">
        <div className="card-title">New staff</div>
        <div className="form-grid">
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            Phone
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </label>
          <label>
            Email
            <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
          <label>
            Password
            <input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </label>
          <label>
            Books owner
            <select value={form.owner_user_id} onChange={(e) => setForm({ ...form, owner_user_id: e.target.value })}>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.role})
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="page-actions" style={{ flexWrap: "wrap", marginBottom: 10 }}>
          {ALL_PERMISSIONS.map((perm) => (
            <label key={perm} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={form.permissions.includes(perm)}
                onChange={(e) => {
                  setForm({
                    ...form,
                    permissions: e.target.checked ? [...form.permissions, perm] : form.permissions.filter((p) => p !== perm)
                  });
                }}
              />
              {perm}
            </label>
          ))}
        </div>
        <button
          onClick={async () => {
            setErr(null);
            try {
              await request("/admin/staff", {
                method: "POST",
                body: JSON.stringify({
                  name: form.name,
                  phone: form.phone || undefined,
                  email: form.email || undefined,
                  password: form.password,
                  owner_user_id: form.owner_user_id,
                  permissions: form.permissions
                })
              });
              setForm({ ...form, name: "", phone: "", email: "", password: "" });
              await refresh();
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            }
          }}
        >
          Create staff
        </button>
      </div>

      <div className="card">
        <div className="card-title">Staff accounts</div>
        <div className="table">
          {staff.map((s) => (
            <div key={s.id} className="row" style={{ gridTemplateColumns: "1.1fr 1fr 1.4fr 0.7fr" }}>
              <div>
                <div style={{ fontWeight: 700, color: "var(--text-h)" }}>{s.name}</div>
                <div className="muted" style={{ margin: 0 }}>
                  {s.email ?? s.phone ?? ""}
                </div>
              </div>
              <div>Owner: {s.owner_name ?? s.owner_user_id}</div>
              <div>{(s.permissions ?? []).join(", ")}</div>
              <div>
                <Badge tone={s.status === "active" ? "success" : "danger"}>{s.status}</Badge>
                <button
                  className="secondary"
                  style={{ marginLeft: 8 }}
                  onClick={async () => {
                    await request(`/admin/staff/${s.id}`, {
                      method: "PUT",
                      body: JSON.stringify({
                        name: s.name,
                        status: s.status === "active" ? "disabled" : "active",
                        permissions: s.permissions ?? []
                      })
                    });
                    await refresh();
                  }}
                >
                  {s.status === "active" ? "Disable" : "Enable"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
