import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { formatINRFromPaise, shortId } from "../../lib/format";

export function AdminDashboardPage() {
  const { request } = useApi();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  async function refresh() {
    const r = await request("/admin/dashboard");
    setData(r);
  }

  useEffect(() => {
    refresh().catch((e: any) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const k = data?.kpis;

  return (
    <div>
      <div className="page-head">
        <h2>Admin dashboard</h2>
        <div className="page-actions">
          <Badge tone="neutral">Today: {data?.today ?? "-"}</Badge>
          <button className="secondary" onClick={() => refresh()}>
            Refresh
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Active mandates</div>
          <div className="stat-value">{k?.mandates_active ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Attempts today</div>
          <div className="stat-value">{k?.attempts_today ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Succeeded today</div>
          <div className="stat-value">{k?.succeeded_today ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Failed today</div>
          <div className="stat-value">{k?.failed_today ?? 0}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Recent failures</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "1fr 0.8fr 0.6fr 0.9fr 1.3fr" }}>
            <div>User / Loan</div>
            <div>Due</div>
            <div>#</div>
            <div>Amount</div>
            <div>Reason</div>
          </div>
          {(data?.recent_failures ?? []).map((f: any) => (
            <div className="row" key={f.id} style={{ gridTemplateColumns: "1fr 0.8fr 0.6fr 0.9fr 1.3fr" }}>
              <div className="mono">
                {shortId(String(f.user_id))} / {shortId(String(f.loan_id ?? ""))}
              </div>
              <div className="mono">{f.due_on}</div>
              <div className="mono">{f.attempt_no}</div>
              <div className="mono" style={{ fontWeight: 800, color: "var(--text-h)" }}>
                {formatINRFromPaise(Number(f.amount_paise))}
              </div>
              <div className="mono">{f.failure_reason ?? "-"}</div>
            </div>
          ))}
        </div>
        <div className="muted">When Razorpay is enabled, this helps admins quickly spot real failures.</div>
      </div>
    </div>
  );
}

