import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { debitDayLabel, formatINRFromPaise, shortId, todayISO } from "../../lib/format";

type Party = { id: string; name: string };

export function LoansPage() {
  const { request } = useApi();
  const [loans, setLoans] = useState<any[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [autopayStatus, setAutopayStatus] = useState<string | null>(null);
  const [userSchedule, setUserSchedule] = useState<{
    frequency: string | null;
    day_of_week: number | null;
    day_of_month: number | null;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const today = useMemo(() => todayISO(), []);
  const dow = useMemo(() => new Date().getDay(), []);

  const [form, setForm] = useState({
    party_id: "",
    party_name: "",
    party_phone: "",
    principal_rupees: 500,
    frequency: "weekly" as "weekly" | "monthly",
    installment_rupees: 100,
    day_of_week: dow,
    day_of_month: 5,
    start_date: today
  });

  async function refresh() {
    const r = await request<{ loans: any[]; autopay_status: string | null }>("/loans/summary");
    setLoans(r.loans);
    setAutopayStatus(r.autopay_status);
    try {
      const p = await request<{ parties: Party[] }>("/parties");
      setParties(p.parties);
    } catch {
      setParties([]);
    }
    try {
      const me = await request<{
        me: { autopay_frequency?: string | null; autopay_day_of_week?: number | null; autopay_day_of_month?: number | null } | null;
      }>("/me");
      const schedule = me.me;
      setUserSchedule(
        schedule?.autopay_frequency === "weekly" || schedule?.autopay_frequency === "monthly"
          ? {
              frequency: schedule.autopay_frequency,
              day_of_week: schedule.autopay_day_of_week ?? null,
              day_of_month: schedule.autopay_day_of_month ?? null
            }
          : null
      );
    } catch {
      setUserSchedule(null);
    }
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Loans</h2>
        <div className="page-actions">
          {autopayStatus ? (
            <Badge tone={autopayStatus === "active" ? "success" : "warning"}>Autopay: {autopayStatus}</Badge>
          ) : (
            <Badge tone="warning">Autopay: not set</Badge>
          )}
          <button className="secondary" onClick={() => refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"))}>
            Refresh
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Loans</div>
          <div className="stat-value">{loans.length}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Total outstanding</div>
          <div className="stat-value">
            {formatINRFromPaise(loans.reduce((sum, l) => sum + Number(l.outstanding_paise ?? 0), 0))}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">Next due</div>
          <div className="stat-value">{loans.map((l) => l.next_due_on).filter(Boolean).sort()[0] ?? "-"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Mode</div>
          <div className="stat-value">Autopay</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Create loan</div>
        <div className="form-grid">
          <label>
            Existing party
            <select value={form.party_id} onChange={(e) => setForm({ ...form, party_id: e.target.value })}>
              <option value="">New party</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {form.party_id ? null : (
            <>
              <label>
                Party name
                <input value={form.party_name} onChange={(e) => setForm({ ...form, party_name: e.target.value })} />
              </label>
              <label>
                Phone
                <input value={form.party_phone} onChange={(e) => setForm({ ...form, party_phone: e.target.value })} />
              </label>
            </>
          )}
          <label>
            Principal (₹)
            <input
              type="number"
              value={form.principal_rupees}
              onChange={(e) => setForm({ ...form, principal_rupees: Number(e.target.value) })}
            />
          </label>
          <label>
            Installment (₹)
            <input
              type="number"
              value={form.installment_rupees}
              onChange={(e) => setForm({ ...form, installment_rupees: Number(e.target.value) })}
            />
          </label>
          {userSchedule ? (
            <div className="muted" style={{ alignSelf: "end" }}>
              Debits follow this user's autopay schedule:{" "}
              {debitDayLabel(userSchedule.frequency, userSchedule.day_of_week, userSchedule.day_of_month)} (
              {userSchedule.frequency}).
            </div>
          ) : (
            <>
              <label>
                Frequency
                <select value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as "weekly" | "monthly" })}>
                  <option value="weekly">weekly</option>
                  <option value="monthly">monthly</option>
                </select>
              </label>
              {form.frequency === "weekly" ? (
                <label>
                  Day of week (0=Sun..6=Sat)
                  <input
                    type="number"
                    min={0}
                    max={6}
                    value={form.day_of_week}
                    onChange={(e) => setForm({ ...form, day_of_week: Number(e.target.value) })}
                  />
                </label>
              ) : (
                <label>
                  Day of month (1..28)
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={form.day_of_month}
                    onChange={(e) => setForm({ ...form, day_of_month: Number(e.target.value) })}
                  />
                </label>
              )}
            </>
          )}
          <label>
            Start date
            <input type="date" value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} />
          </label>
        </div>

        <button
          onClick={async () => {
            setErr(null);
            try {
              let partyId = form.party_id;
              if (!partyId) {
                const party = await request<{ party: { id: string } }>("/parties", {
                  method: "POST",
                  body: JSON.stringify({ name: form.party_name, phone: form.party_phone || undefined })
                });
                partyId = party.party.id;
              }
              const frequency = userSchedule?.frequency === "monthly" ? "monthly" : userSchedule?.frequency === "weekly" ? "weekly" : form.frequency;
              const body: Record<string, unknown> = {
                party_id: partyId,
                principal_paise: Math.round(form.principal_rupees * 100),
                start_date: form.start_date,
                frequency,
                fixed_installment_paise: Math.round(form.installment_rupees * 100)
              };
              if (frequency === "weekly") body.day_of_week = userSchedule?.day_of_week ?? form.day_of_week;
              else body.day_of_month = userSchedule?.day_of_month ?? form.day_of_month;
              await request("/loans", { method: "POST", body: JSON.stringify(body) });
              await refresh();
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            }
          }}
        >
          Create
        </button>
      </div>

      <div className="card">
        <div className="card-title">Your loans</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "0.8fr 1.2fr 0.6fr 0.7fr 0.9fr 0.9fr 0.8fr 0.6fr" }}>
            <div>ID</div>
            <div>Party</div>
            <div>Freq</div>
            <div>Status</div>
            <div>Installment</div>
            <div>Outstanding</div>
            <div>Next due</div>
            <div />
          </div>
          {loans.map((l) => (
            <div className="row" key={l.id} style={{ gridTemplateColumns: "0.8fr 1.2fr 0.6fr 0.7fr 0.9fr 0.9fr 0.8fr 0.6fr" }}>
              <div className="mono">{shortId(l.id)}</div>
              <div>{l.party_name}</div>
              <div>{l.frequency}</div>
              <div>
                <Badge tone={l.status === "active" ? "success" : "neutral"}>{l.status}</Badge>
              </div>
              <div className="mono">{formatINRFromPaise(Number(l.fixed_installment_paise))}</div>
              <div className="mono" style={{ fontWeight: 800, color: "var(--text-h)" }}>
                {formatINRFromPaise(Number(l.outstanding_paise))}
              </div>
              <div className="mono">{l.status === "closed" ? "-" : (l.next_due_on ?? "-")}</div>
              <div>
                <Link to={`/loans/${l.id}/ledger`}>Ledger</Link>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
