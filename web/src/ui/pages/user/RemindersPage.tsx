import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";

type Reminder = {
  id: string;
  kind: string;
  message: string;
  status: string;
  due_on: string | null;
  created_at: string;
};

export function RemindersPage() {
  const { request } = useApi();
  const [rows, setRows] = useState<Reminder[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<"open" | "read" | "all">("open");

  async function refresh(next = status) {
    const r = await request<{ reminders: Reminder[] }>(`/reminders?status=${next}`);
    setRows(r.reminders);
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  return (
    <div>
      <div className="page-head">
        <h2>Reminders</h2>
        <div className="page-actions">
          <select value={status} onChange={(e) => setStatus(e.target.value as "open" | "read" | "all")}>
            <option value="open">Open</option>
            <option value="read">Read</option>
            <option value="all">All</option>
          </select>
          <button className="secondary" onClick={() => refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"))}>
            Refresh
          </button>
        </div>
      </div>
      <p className="muted">Due dates and failed debits show up here. SMS and WhatsApp can be connected later.</p>
      {err ? <div className="card error">Error: {err}</div> : null}
      <div className="card">
        <div className="table">
          {rows.length === 0 ? <div className="muted">No reminders</div> : null}
          {rows.map((r) => (
            <div key={r.id} className="row" style={{ gridTemplateColumns: "0.7fr 2fr 0.8fr" }}>
              <div>
                <Badge tone={r.kind === "failed_debit" ? "danger" : "warning"}>{r.kind}</Badge>
              </div>
              <div>
                <div style={{ color: "var(--text-h)" }}>{r.message}</div>
                <div className="muted" style={{ margin: 0 }}>
                  Due {r.due_on ?? "-"}
                </div>
              </div>
              <div>
                {r.status === "open" ? (
                  <button
                    className="secondary"
                    onClick={async () => {
                      await request(`/reminders/${r.id}/read`, { method: "POST" });
                      await refresh();
                    }}
                  >
                    Mark read
                  </button>
                ) : (
                  <Badge tone="neutral">read</Badge>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
