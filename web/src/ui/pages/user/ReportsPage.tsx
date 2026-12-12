import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { formatINRFromPaise, todayISO } from "../../lib/format";

type Row = {
  party_id: string;
  party_name: string;
  given_paise: number;
  received_paise: number;
  interest_paise: number;
  adjustment_paise: number;
  outstanding_paise: number;
};

export function ReportsPage() {
  const { request } = useApi();
  const [from, setFrom] = useState(`${todayISO().slice(0, 8)}01`);
  const [to, setTo] = useState(todayISO());
  const [rows, setRows] = useState<Row[]>([]);
  const [totals, setTotals] = useState<Omit<Row, "party_id" | "party_name"> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function refresh() {
    const r = await request<{ parties: Row[]; totals: Omit<Row, "party_id" | "party_name"> }>(
      `/reports/summary?from=${from}&to=${to}`
    );
    setRows(r.parties);
    setTotals(r.totals);
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Reports</h2>
        <div className="page-actions">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <button onClick={() => refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"))}>Run</button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}
      {totals ? (
        <div className="stats" style={{ marginBottom: 12 }}>
          <div className="stat">
            <div className="stat-label">Given</div>
            <div className="stat-value">{formatINRFromPaise(totals.given_paise)}</div>
          </div>
          <div className="stat">
            <div className="stat-label">Received</div>
            <div className="stat-value">{formatINRFromPaise(totals.received_paise)}</div>
          </div>
          <div className="stat">
            <div className="stat-label">Interest</div>
            <div className="stat-value">{formatINRFromPaise(totals.interest_paise)}</div>
          </div>
          <div className="stat">
            <div className="stat-label">Outstanding</div>
            <div className="stat-value">{formatINRFromPaise(totals.outstanding_paise)}</div>
          </div>
        </div>
      ) : null}
      <div className="card">
        <div className="card-title">By party</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "1.3fr 1fr 1fr 1fr 1fr" }}>
            <div>Party</div>
            <div>Given</div>
            <div>Received</div>
            <div>Interest</div>
            <div>Outstanding</div>
          </div>
          {rows.map((r) => (
            <div key={r.party_id} className="row" style={{ gridTemplateColumns: "1.3fr 1fr 1fr 1fr 1fr" }}>
              <div>{r.party_name}</div>
              <div className="mono">{formatINRFromPaise(Number(r.given_paise))}</div>
              <div className="mono">{formatINRFromPaise(Number(r.received_paise))}</div>
              <div className="mono">{formatINRFromPaise(Number(r.interest_paise))}</div>
              <div className="mono">{formatINRFromPaise(Number(r.outstanding_paise))}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
