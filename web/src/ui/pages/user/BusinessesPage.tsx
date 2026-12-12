import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { useAuth } from "../../state/auth";

type Business = { id: string; name: string; gstin: string | null; address: string | null };

export function BusinessesPage() {
  const { request } = useApi();
  const { session, refresh } = useAuth();
  const [rows, setRows] = useState<Business[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", gstin: "", address: "" });

  async function load() {
    const r = await request<{ businesses: Business[]; active_business_id: string }>("/businesses");
    setRows(r.businesses);
    setActive(r.active_business_id);
  }

  useEffect(() => {
    load().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Businesses</h2>
        <div className="muted">Active: {session?.user.businessName ?? "-"}</div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}
      <div className="card">
        <div className="card-title">Add business</div>
        <div className="form-grid">
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            GSTIN
            <input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value })} />
          </label>
          <label>
            Address
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </label>
        </div>
        <button
          onClick={async () => {
            setErr(null);
            try {
              await request("/businesses", {
                method: "POST",
                body: JSON.stringify({
                  name: form.name,
                  gstin: form.gstin || null,
                  address: form.address || null
                })
              });
              setForm({ name: "", gstin: "", address: "" });
              await load();
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            }
          }}
        >
          Create
        </button>
      </div>
      <div className="card">
        <div className="table">
          {rows.map((b) => (
            <div key={b.id} className="row" style={{ gridTemplateColumns: "1.2fr 1fr 1.4fr 0.7fr" }}>
              <div style={{ fontWeight: 700, color: "var(--text-h)" }}>{b.name}</div>
              <div>{b.gstin ?? "-"}</div>
              <div>{b.address ?? "-"}</div>
              <div>
                {b.id === active ? (
                  <span className="muted">Current</span>
                ) : (
                  <button
                    className="secondary"
                    onClick={async () => {
                      await request(`/businesses/${b.id}/activate`, { method: "POST" });
                      await refresh();
                      await load();
                    }}
                  >
                    Switch
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
