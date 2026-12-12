import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { formatINRFromPaise, shortId } from "../../lib/format";

function toneForStatus(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "active") return "success";
  if (status === "created" || status === "paused") return "warning";
  if (status === "failed" || status === "cancelled" || status === "expired") return "danger";
  return "neutral";
}

export function MandatesPage() {
  const { request } = useApi();
  const [mandates, setMandates] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);

  async function refresh() {
    const r = await request<{ mandates: any[] }>("/admin/mandates");
    setMandates(r.mandates);
  }

  useEffect(() => {
    refresh().catch((e: any) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Mandates</h2>
        <div className="page-actions">
          <button className="secondary" onClick={() => refresh()}>
            Refresh
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="card">
        <div className="card-title">Latest mandates</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "1.1fr 0.8fr 0.6fr 0.7fr 0.8fr 1fr" }}>
            <div>User</div>
            <div>Mandate</div>
            <div>Status</div>
            <div>Cap</div>
            <div>Frequency</div>
            <div>Last result</div>
          </div>
          {mandates.map((m) => (
            <div className="row" key={m.id} style={{ gridTemplateColumns: "1.1fr 0.8fr 0.6fr 0.7fr 0.8fr 1fr" }}>
              <div>
                <div style={{ fontWeight: 700, color: "var(--text-h)" }}>{m.user_name}</div>
                <div className="muted mono" style={{ margin: 0 }}>
                  {shortId(m.user_id)}
                </div>
              </div>
              <div className="mono">{shortId(m.id)}</div>
              <div>
                <Badge tone={toneForStatus(m.status)}>{m.status}</Badge>
              </div>
              <div className="mono">{m.max_amount_paise != null ? formatINRFromPaise(Number(m.max_amount_paise)) : "-"}</div>
              <div>{m.frequency ?? "-"}</div>
              <div>
                {m.last_attempt_status ?? "-"}
                {m.last_failure ? <div className="muted" style={{ margin: 0 }}>{m.last_failure}</div> : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

