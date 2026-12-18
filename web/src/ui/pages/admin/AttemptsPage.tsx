import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { formatINRFromPaise, shortId } from "../../lib/format";

type Filter = "all" | "succeeded" | "failed" | "queued" | "processing" | "skipped";

function buildQuery(p: { userId: string; filter: Filter; from: string; to: string }) {
  const qs = new URLSearchParams();
  if (p.userId.trim()) qs.set("user_id", p.userId.trim());
  if (p.filter !== "all") qs.set("status", p.filter);
  if (p.from) qs.set("from", p.from);
  if (p.to) qs.set("to", p.to);
  return qs.toString();
}

export function AttemptsPage() {
  const { request } = useApi();
  const [searchParams] = useSearchParams();
  const [attempts, setAttempts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [userId, setUserId] = useState<string>("");

  const fetchWith = useCallback(
    async (p: { userId: string; filter: Filter; from: string; to: string }) => {
      const q = buildQuery(p);
      const r = await request<{ attempts: any[] }>(`/admin/payment-attempts${q ? `?${q}` : ""}`);
      setAttempts(r.attempts);
    },
    [request]
  );

  // When URL query changes, sync form + fetch (e.g. /admin/attempts?user_id=...)
  useEffect(() => {
    const uid = searchParams.get("user_id")?.trim() ?? "";
    const fr = searchParams.get("from") ?? "";
    const t = searchParams.get("to") ?? "";
    const st = searchParams.get("status");
    const f: Filter =
      st && ["succeeded", "failed", "queued", "processing", "skipped"].includes(st) ? (st as Filter) : "all";
    setUserId(uid);
    setFrom(fr);
    setTo(t);
    setFilter(f);
    setErr(null);
    fetchWith({ userId: uid, filter: f, from: fr, to: t }).catch((e: any) => setErr(e.message));
  }, [searchParams, fetchWith]);

  const applyFilters = useCallback(() => {
    setErr(null);
    fetchWith({ userId, filter, from, to }).catch((e: any) => setErr(e.message));
  }, [fetchWith, userId, filter, from, to]);

  // Status dropdown applies immediately
  const onFilterChange = (f: Filter) => {
    setFilter(f);
    setErr(null);
    fetchWith({ userId, filter: f, from, to }).catch((e: any) => setErr(e.message));
  };

  const filtered = useMemo(() => attempts, [attempts]);

  const kpis = useMemo(() => {
    const total = attempts.length;
    const ok = attempts.filter((a) => a.status === "succeeded").length;
    const failed = attempts.filter((a) => a.status === "failed").length;
    const queued = attempts.filter((a) => a.status === "queued" || a.status === "processing").length;
    return { total, ok, failed, queued };
  }, [attempts]);

  const toneForStatus = (s: string) => {
    if (s === "succeeded") return "success";
    if (s === "failed") return "danger";
    if (s === "skipped") return "neutral";
    if (s === "queued" || s === "processing") return "warning";
    return "neutral";
  };

  return (
    <div>
      <div className="page-head">
        <h2>Payment attempts</h2>
        <div className="page-actions">
          <input
            className="mono"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            placeholder="User UUID (optional)"
            size={22}
            title="Filter by user — click Apply"
          />
          <select value={filter} onChange={(e) => onFilterChange(e.target.value as Filter)}>
            <option value="all">All</option>
            <option value="succeeded">Succeeded</option>
            <option value="failed">Failed</option>
            <option value="skipped">Skipped</option>
            <option value="queued">Queued</option>
            <option value="processing">Processing</option>
          </select>
          <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="From (YYYY-MM-DD)" className="mono" />
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="To (YYYY-MM-DD)" className="mono" />
          <button className="secondary" type="button" onClick={() => applyFilters()}>
            Apply filters
          </button>
          <button
            onClick={async () => {
              await request("/admin/collections/run-once", { method: "POST" });
              await fetchWith({ userId, filter, from, to });
            }}
          >
            Run collections (once)
          </button>
          <button className="secondary" onClick={() => applyFilters()}>
            Refresh
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Total</div>
          <div className="stat-value">{kpis.total}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Succeeded</div>
          <div className="stat-value">{kpis.ok}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Failed</div>
          <div className="stat-value">{kpis.failed}</div>
        </div>
        <div className="stat">
          <div className="stat-label">In queue</div>
          <div className="stat-value">{kpis.queued}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Results</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "0.5fr 0.9fr 0.9fr 0.8fr 0.8fr 0.8fr 1.3fr" }}>
            <div>#</div>
            <div>User</div>
            <div>Loan</div>
            <div>Due</div>
            <div>Amount</div>
            <div>Status</div>
            <div>Failure</div>
          </div>
          {filtered.map((a) => (
            <div className="row" key={a.id} style={{ gridTemplateColumns: "0.5fr 0.9fr 0.9fr 0.8fr 0.8fr 0.8fr 1.3fr" }}>
              <div className="mono">{a.attempt_no}</div>
              <div className="mono">{shortId(String(a.user_id))}</div>
              <div className="mono">{shortId(String(a.loan_id ?? ""))}</div>
              <div className="mono">{a.due_on}</div>
              <div className="mono" style={{ color: "var(--text-h)", fontWeight: 800 }}>
                {formatINRFromPaise(Number(a.amount_paise))}
              </div>
              <div>
                <Badge tone={toneForStatus(String(a.status)) as any}>{a.status}</Badge>
              </div>
              <div className="mono">{a.failure_reason ?? "-"}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
