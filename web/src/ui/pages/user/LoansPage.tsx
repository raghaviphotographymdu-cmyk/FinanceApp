import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { debitDayLabel, formatINRFromPaise, shortId, todayISO } from "../../lib/format";

type Party = { id: string; name: string; phone?: string | null };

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
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  const selectedParty = parties.find((p) => p.id === form.party_id) ?? null;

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
      {msg ? <div className="card muted">{msg}</div> : null}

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
            <select
              value={form.party_id}
              onChange={(e) => {
                const id = e.target.value;
                const party = parties.find((p) => p.id === id);
                setForm({
                  ...form,
                  party_id: id,
                  party_phone: party?.phone ? String(party.phone) : form.party_phone
                });
              }}
            >
              <option value="">New party</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.phone ? "" : " (no mobile)"}
                </option>
              ))}
            </select>
          </label>
          {form.party_id ? (
            <label>
              Party mobile (for Autopay)
              <input
                value={form.party_phone || String(selectedParty?.phone ?? "")}
                placeholder="10-digit mobile"
                onChange={(e) => setForm({ ...form, party_phone: e.target.value })}
              />
            </label>
          ) : (
            <>
              <label>
                Party name
                <input value={form.party_name} onChange={(e) => setForm({ ...form, party_name: e.target.value })} />
              </label>
              <label>
                Phone
                <input
                  value={form.party_phone}
                  placeholder="10-digit mobile"
                  onChange={(e) => setForm({ ...form, party_phone: e.target.value })}
                />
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
        <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>
          Creating the loan also creates UPI and Card Autopay links using the party mobile number. Cap is 5× installment.
        </div>

        <button
          disabled={busy}
          onClick={async () => {
            setErr(null);
            setMsg(null);
            setBusy(true);
            try {
              let partyId = form.party_id;
              const phone = (form.party_phone || selectedParty?.phone || "").trim();
              const digits = phone.replace(/\D/g, "");
              if (digits.length < 10 || /^0+$/.test(digits.slice(-10))) {
                setErr("Enter the party's 10-digit mobile number. Autopay links use that number.");
                return;
              }
              if (!partyId) {
                const party = await request<{ party: { id: string } }>("/parties", {
                  method: "POST",
                  body: JSON.stringify({ name: form.party_name, phone })
                });
                partyId = party.party.id;
              } else if (phone && selectedParty) {
                try {
                  await request(`/parties/${partyId}`, {
                    method: "PUT",
                    body: JSON.stringify({ name: selectedParty.name, phone })
                  });
                } catch {
                  // Party update is best-effort; create still uses DB phone if present.
                }
              }
              const frequency =
                userSchedule?.frequency === "monthly"
                  ? "monthly"
                  : userSchedule?.frequency === "weekly"
                    ? "weekly"
                    : form.frequency;
              const body: Record<string, unknown> = {
                party_id: partyId,
                principal_paise: Math.round(form.principal_rupees * 100),
                start_date: form.start_date,
                frequency,
                fixed_installment_paise: Math.round(form.installment_rupees * 100)
              };
              if (frequency === "weekly") body.day_of_week = userSchedule?.day_of_week ?? form.day_of_week;
              else body.day_of_month = userSchedule?.day_of_month ?? form.day_of_month;
              const created = await request<{
                registration_url_upi?: string | null;
                registration_url_card?: string | null;
                registration_error?: string | null;
              }>("/loans", { method: "POST", body: JSON.stringify(body) });
              if (created.registration_url_upi || created.registration_url_card) {
                setMsg(
                  `Loan created. UPI and Card links are in the list below.${
                    created.registration_error ? ` Note: ${created.registration_error}` : ""
                  }`
                );
              } else {
                setMsg(created.registration_error ?? "Loan created, but Autopay links were not created.");
              }
              await refresh();
            } catch (e: unknown) {
              setErr(e instanceof Error ? e.message : "failed");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Creating…" : "Create loan and Autopay links"}
        </button>
      </div>

      <div className="card">
        <div className="card-title">Your loans</div>
        <div className="table">
          <div
            className="row head"
            style={{ gridTemplateColumns: "0.7fr 0.9fr 0.5fr 0.7fr 0.7fr 0.9fr 0.9fr 0.5fr" }}
          >
            <div>ID</div>
            <div>Party</div>
            <div>Status</div>
            <div>Outstanding</div>
            <div>Next due</div>
            <div>UPI Autopay</div>
            <div>Card Autopay</div>
            <div />
          </div>
          {loans.map((l) => (
            <div
              className="row"
              key={l.id}
              style={{ gridTemplateColumns: "0.7fr 0.9fr 0.5fr 0.7fr 0.7fr 0.9fr 0.9fr 0.5fr" }}
            >
              <div className="mono">{shortId(l.id)}</div>
              <div>{l.party_name}</div>
              <div>
                <Badge tone={l.status === "active" ? "success" : "neutral"}>{l.status}</Badge>
              </div>
              <div className="mono" style={{ fontWeight: 800, color: "var(--text-h)" }}>
                {formatINRFromPaise(Number(l.outstanding_paise))}
              </div>
              <div className="mono">{l.status === "closed" ? "-" : (l.next_due_on ?? "-")}</div>
              <div className="mono" style={{ fontSize: 12 }}>
                {l.autopay_upi_url ? (
                  <>
                    <a href={l.autopay_upi_url} target="_blank" rel="noreferrer">
                      Open
                    </a>{" "}
                    <button
                      type="button"
                      className="secondary"
                      style={{ padding: "2px 8px", fontSize: 12 }}
                      onClick={async () => {
                        await navigator.clipboard.writeText(String(l.autopay_upi_url));
                        setMsg("UPI link copied.");
                      }}
                    >
                      Copy
                    </button>
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="mono" style={{ fontSize: 12 }}>
                {l.autopay_card_url ? (
                  <>
                    <a href={l.autopay_card_url} target="_blank" rel="noreferrer">
                      Open
                    </a>{" "}
                    <button
                      type="button"
                      className="secondary"
                      style={{ padding: "2px 8px", fontSize: 12 }}
                      onClick={async () => {
                        await navigator.clipboard.writeText(String(l.autopay_card_url));
                        setMsg("Card link copied.");
                      }}
                    >
                      Copy
                    </button>
                  </>
                ) : (
                  "—"
                )}
              </div>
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
