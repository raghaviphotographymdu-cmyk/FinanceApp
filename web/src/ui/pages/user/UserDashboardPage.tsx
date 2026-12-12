import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { debitDayLabel, formatINRFromPaise } from "../../lib/format";
import { useCan } from "../../state/auth";

type MePayload = {
  name?: string | null;
  weekly_rate_percent?: string | number | null;
  monthly_rate_percent?: string | number | null;
  late_fee_percent_per_day?: string | number | null;
  autopay_frequency?: string | null;
  autopay_day_of_week?: number | null;
  autopay_day_of_month?: number | null;
} | null;

type MeResponse = { me: MePayload };
type SummaryResponse = {
  totals?: { outstanding_paise?: number };
  next_due_on?: string | null;
  autopay?: { mandate?: { status?: string } | null };
  loans?: unknown[];
};

export function UserDashboardPage() {
  const { request } = useApi();
  const can = useCan();
  const [me, setMe] = useState<MePayload>(null);
  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        setErr(null);
        const [m, s] = await Promise.all([request<MeResponse>("/me"), request<SummaryResponse>("/me/summary")]);
        setMe(m.me);
        setSummary(s);
      } catch (e: any) {
        setErr(e.message ?? "failed");
      }
    })();
  }, [request]);

  const autopay = summary?.autopay?.mandate ?? null;

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Dashboard</h2>
          <div className="muted">{me?.name ? `Welcome, ${me.name}` : "Welcome"}</div>
        </div>
        <div className="page-actions">
          {autopay?.status ? (
            <Badge tone={autopay.status === "active" ? "success" : "warning"}>Autopay: {autopay.status}</Badge>
          ) : (
            <Badge tone="warning">Autopay: not set</Badge>
          )}
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Total outstanding</div>
          <div className="stat-value">{formatINRFromPaise(Number(summary?.totals?.outstanding_paise ?? 0))}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Loans</div>
          <div className="stat-value">{summary?.loans?.length ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Next due</div>
          <div className="stat-value">{summary?.next_due_on ?? "-"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Interest</div>
          <div className="stat-value" style={{ fontSize: 14, fontWeight: 700 }}>
            {Number(me?.weekly_rate_percent ?? 0)}% weekly / {Number(me?.monthly_rate_percent ?? 0)}% monthly
            {Number(me?.late_fee_percent_per_day ?? 1) > 0
              ? ` · late ${Number(me?.late_fee_percent_per_day ?? 1)}%/day if unpaid`
              : ""}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">Debit day</div>
          <div className="stat-value" style={{ fontSize: 14, fontWeight: 700 }}>
            {debitDayLabel(me?.autopay_frequency, me?.autopay_day_of_week, me?.autopay_day_of_month)}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Quick actions</div>
        <div className="page-actions" style={{ justifyContent: "flex-start" }}>
          {can("loans") ? (
            <Link className="link-button secondary" to="/loans">
              View loans
            </Link>
          ) : null}
          {can("parties") ? (
            <Link className="link-button secondary" to="/parties">
              Parties
            </Link>
          ) : null}
          {can("autopay") ? (
            <Link className="link-button secondary" to="/autopay">
              Manage autopay
            </Link>
          ) : null}
          {can("reminders") ? (
            <Link className="link-button secondary" to="/reminders">
              Reminders
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}

