import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { formatINRFromPaise } from "../../lib/format";

type Party = {
  id: string;
  name: string;
  phone: string | null;
  loan_count: number;
  outstanding_paise: string | number;
};

export function PartiesPage() {
  const { request } = useApi();
  const [parties, setParties] = useState<Party[]>([]);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", phone: "" });
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: "", phone: "" });

  async function refresh(query = q) {
    const r = await request<{ parties: Party[] }>(`/parties?q=${encodeURIComponent(query)}`);
    setParties(r.parties);
  }

  useEffect(() => {
    refresh("").catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Parties</h2>
        <div className="page-actions">
          <input
            value={q}
            placeholder="Search name or phone"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") refresh().catch((err: unknown) => setErr(err instanceof Error ? err.message : "failed"));
            }}
          />
          <button className="secondary" onClick={() => refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"))}>
            Search
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="card">
        <div className="card-title">Add party</div>
        <div className="form-grid">
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            Phone
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </label>
        </div>
        <button
          onClick={async () => {
            setErr(null);
            try {
              await request("/parties", {
                method: "POST",
                body: JSON.stringify({ name: form.name, phone: form.phone || undefined })
              });
              setForm({ name: "", phone: "" });
              await refresh();
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            }
          }}
        >
          Save party
        </button>
      </div>

      <div className="card">
        <div className="card-title">Customers</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "1.2fr 1fr 0.6fr 1fr 0.8fr" }}>
            <div>Name</div>
            <div>Phone</div>
            <div>Loans</div>
            <div>Outstanding</div>
            <div />
          </div>
          {parties.map((p) => (
            <div key={p.id} className="row" style={{ gridTemplateColumns: "1.2fr 1fr 0.6fr 1fr 0.8fr" }}>
              {editId === p.id ? (
                <>
                  <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                  <input value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
                  <div>{p.loan_count}</div>
                  <div className="mono">{formatINRFromPaise(Number(p.outstanding_paise))}</div>
                  <button
                    onClick={async () => {
                      await request(`/parties/${p.id}`, {
                        method: "PUT",
                        body: JSON.stringify({ name: edit.name, phone: edit.phone || null })
                      });
                      setEditId(null);
                      await refresh();
                    }}
                  >
                    Save
                  </button>
                </>
              ) : (
                <>
                  <div style={{ fontWeight: 700, color: "var(--text-h)" }}>{p.name}</div>
                  <div>{p.phone ?? "-"}</div>
                  <div>{p.loan_count}</div>
                  <div className="mono">{formatINRFromPaise(Number(p.outstanding_paise))}</div>
                  <button
                    className="secondary"
                    onClick={() => {
                      setEditId(p.id);
                      setEdit({ name: p.name, phone: p.phone ?? "" });
                    }}
                  >
                    Edit
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
