import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { formatINRFromPaise, todayISO } from "../../lib/format";

type Entry = {
  id: string;
  entry_type: string;
  amount_paise: number | string;
  occurred_on: string;
  note: string | null;
  payment_attempt_id?: string | null;
};

export function LoanLedgerPage() {
  const { loanId } = useParams();
  const { request, download } = useApi();
  const [data, setData] = useState<{ entries: Entry[]; summary?: { outstanding?: number } } | null>(null);
  const [statement, setStatement] = useState<any>(null);
  const [audit, setAudit] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState({
    entry_type: "repayment" as "disbursement" | "repayment" | "adjustment",
    amount_rupees: 100,
    direction: "decrease" as "increase" | "decrease",
    occurred_on: todayISO(),
    note: ""
  });
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ amount_rupees: 0, occurred_on: todayISO(), note: "", direction: "increase" as "increase" | "decrease" });
  const [msg, setMsg] = useState<string | null>(null);
  const [busyInstallment, setBusyInstallment] = useState(false);

  async function refresh() {
    const [l, s, a] = await Promise.all([
      request<{ entries: Entry[]; summary: { outstanding: number } }>(`/loans/${loanId}/ledger`),
      request<any>(`/loans/${loanId}/statement`),
      request<{ audit: any[] }>(`/loans/${loanId}/audit`)
    ]);
    setData(l);
    setStatement(s);
    setAudit(a.audit);
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId]);

  const outstanding = Number(statement?.totals?.outstanding ?? 0);
  const closed = statement?.loan?.status === "closed";
  const installmentPaise = Number(statement?.loan?.fixed_installment_paise ?? 0);
  const installmentPayRupees =
    installmentPaise > 0 ? Math.min(installmentPaise, Math.max(outstanding, 0)) / 100 : 0;

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Loan statement</h2>
          <div className="muted">
            <Link to="/loans">Back to loans</Link>
          </div>
        </div>
        <div className="page-actions">
          {statement?.autopay?.mandate?.status ? (
            <Badge tone={statement.autopay.mandate.status === "active" ? "success" : "warning"}>
              Autopay: {statement.autopay.mandate.status}
            </Badge>
          ) : (
            <Badge tone="warning">Autopay: not set</Badge>
          )}
          <button
            className="secondary"
            onClick={() => {
              download(`/loans/${loanId}/statement.pdf`, `statement-${loanId}.pdf`).catch((e: unknown) =>
                setErr(e instanceof Error ? e.message : "failed")
              );
            }}
          >
            Download PDF
          </button>
          {!closed && outstanding <= 0 ? (
            <button
              onClick={async () => {
                setErr(null);
                try {
                  await request(`/loans/${loanId}/close`, { method: "POST" });
                  await refresh();
                } catch (e: unknown) {
                  setErr(e instanceof Error ? e.message : "failed");
                }
              }}
            >
              Close loan
            </button>
          ) : null}
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}
      {msg ? <div className="card muted">{msg}</div> : null}
      {closed ? <div className="card">This loan is closed. Further debits are stopped.</div> : null}
      {!closed && outstanding > 0 ? (
        <p className="muted">Repay the balance before closing the loan. Outstanding {formatINRFromPaise(outstanding)}.</p>
      ) : null}

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Outstanding</div>
          <div className="stat-value">{formatINRFromPaise(outstanding)}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Disbursed</div>
          <div className="stat-value">{formatINRFromPaise(Number(statement?.totals?.disbursed ?? 0))}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Interest</div>
          <div className="stat-value">{formatINRFromPaise(Number(statement?.totals?.interest ?? 0))}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Next due</div>
          <div className="stat-value">{closed ? "-" : (statement?.schedule?.next_due_on ?? "-")}</div>
        </div>
      </div>

      {closed ? null : (
        <div className="card">
          <div className="card-title">Record installment payment</div>
          <p className="muted" style={{ marginTop: 0 }}>
            Use this when the borrower pays cash/UPI outside Autopay. Recording this payment skips or reduces Autopay
            for the current installment.
          </p>
          <button
            disabled={busyInstallment || installmentPayRupees <= 0}
            onClick={async () => {
              if (!loanId || installmentPayRupees <= 0) return;
              setErr(null);
              setMsg(null);
              setBusyInstallment(true);
              try {
                const r = await request<{
                  autopay_adjustment?: { adjusted?: number; remaining?: number } | null;
                }>(`/loans/${loanId}/entries`, {
                  method: "POST",
                  body: JSON.stringify({
                    entry_type: "repayment",
                    amount_rupees: installmentPayRupees,
                    occurred_on: todayISO(),
                    note: "Manual installment"
                  })
                });
                const rem = r.autopay_adjustment?.remaining;
                setMsg(
                  rem != null && rem <= 0
                    ? "Installment recorded. Autopay for this period will be skipped."
                    : rem != null
                      ? `Installment recorded. Autopay will only collect the remaining ${formatINRFromPaise(rem)}.`
                      : "Installment recorded."
                );
                await refresh();
              } catch (e: unknown) {
                setErr(e instanceof Error ? e.message : "failed");
              } finally {
                setBusyInstallment(false);
              }
            }}
          >
            {busyInstallment
              ? "Saving…"
              : `Record ${formatINRFromPaise(Math.round(installmentPayRupees * 100))} installment`}
          </button>
        </div>
      )}

      {closed ? null : (
        <div className="card">
          <div className="card-title">Add entry</div>
          <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>
            Recording a repayment here also skips or reduces Autopay for that installment period.
          </div>
          <div className="form-grid">
            <label>
              Type
              <select
                value={form.entry_type}
                onChange={(e) => setForm({ ...form, entry_type: e.target.value as typeof form.entry_type })}
              >
                <option value="disbursement">You gave</option>
                <option value="repayment">You got</option>
                <option value="adjustment">Adjustment</option>
              </select>
            </label>
            <label>
              Amount (₹)
              <input
                type="number"
                value={form.amount_rupees}
                onChange={(e) => setForm({ ...form, amount_rupees: Number(e.target.value) })}
              />
            </label>
            {form.entry_type === "adjustment" ? (
              <label>
                Direction
                <select
                  value={form.direction}
                  onChange={(e) => setForm({ ...form, direction: e.target.value as "increase" | "decrease" })}
                >
                  <option value="increase">Increase balance</option>
                  <option value="decrease">Decrease balance</option>
                </select>
              </label>
            ) : null}
            <label>
              Date
              <input type="date" value={form.occurred_on} onChange={(e) => setForm({ ...form, occurred_on: e.target.value })} />
            </label>
            <label>
              Note
              <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            </label>
          </div>
          <button
            onClick={async () => {
              setErr(null);
              setMsg(null);
              try {
                const r = await request<{
                  autopay_adjustment?: { adjusted?: number; remaining?: number } | null;
                }>(`/loans/${loanId}/entries`, {
                  method: "POST",
                  body: JSON.stringify({
                    entry_type: form.entry_type,
                    amount_rupees: form.amount_rupees,
                    direction: form.entry_type === "adjustment" ? form.direction : undefined,
                    occurred_on: form.occurred_on,
                    note: form.note || undefined
                  })
                });
                if (form.entry_type === "repayment" && r.autopay_adjustment) {
                  const rem = r.autopay_adjustment.remaining;
                  setMsg(
                    rem != null && rem <= 0
                      ? "Repayment saved. Autopay for this period will be skipped."
                      : rem != null
                        ? `Repayment saved. Autopay will only collect the remaining ${formatINRFromPaise(rem)}.`
                        : "Repayment saved."
                  );
                }
                await refresh();
              } catch (e: unknown) {
                setErr(e instanceof Error ? e.message : "failed");
              }
            }}
          >
            Save entry
          </button>
        </div>
      )}

      <div className="card">
        <div className="card-title">Ledger entries</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "0.8fr 0.8fr 0.9fr 1.2fr 1fr" }}>
            <div>Date</div>
            <div>Type</div>
            <div>Amount</div>
            <div>Note</div>
            <div />
          </div>
          {(data?.entries ?? []).map((e) => {
            const amt = Number(e.amount_paise);
            const tone =
              e.entry_type === "repayment"
                ? "success"
                : e.entry_type === "interest" || e.entry_type === "late_fee"
                  ? "warning"
                  : "neutral";
            return (
              <div className="row" key={e.id} style={{ gridTemplateColumns: "0.8fr 0.8fr 0.9fr 1.2fr 1fr" }}>
                {editId === e.id ? (
                  <>
                    <input type="date" value={edit.occurred_on} onChange={(ev) => setEdit({ ...edit, occurred_on: ev.target.value })} />
                    <Badge tone={tone as "success" | "warning" | "neutral"}>{e.entry_type}</Badge>
                    <input
                      type="number"
                      value={edit.amount_rupees}
                      onChange={(ev) => setEdit({ ...edit, amount_rupees: Number(ev.target.value) })}
                    />
                    <input value={edit.note} onChange={(ev) => setEdit({ ...edit, note: ev.target.value })} />
                    <button
                      onClick={async () => {
                        await request(`/ledger/${e.id}`, {
                          method: "PUT",
                          body: JSON.stringify({
                            amount_rupees: edit.amount_rupees,
                            occurred_on: edit.occurred_on,
                            note: edit.note,
                            direction: amt < 0 ? "decrease" : "increase"
                          })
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
                    <div className="mono">{String(e.occurred_on).slice(0, 10)}</div>
                    <div>
                      <Badge tone={tone as "success" | "warning" | "neutral"}>{e.entry_type}</Badge>
                    </div>
                    <div className="mono" style={{ color: "var(--text-h)", fontWeight: 700 }}>
                      {formatINRFromPaise(Math.abs(amt))} {amt < 0 ? "(paid)" : ""}
                    </div>
                    <div>{e.note ?? ""}</div>
                    <div className="page-actions">
                      {closed || e.entry_type === "interest" || e.entry_type === "late_fee" || e.payment_attempt_id ? null : (
                        <button
                          className="secondary"
                          onClick={() => {
                            setEditId(e.id);
                            setEdit({
                              amount_rupees: Math.abs(amt) / 100,
                              occurred_on: String(e.occurred_on).slice(0, 10),
                              note: e.note ?? "",
                              direction: amt < 0 ? "decrease" : "increase"
                            });
                          }}
                        >
                          Edit
                        </button>
                      )}
                      {closed || e.payment_attempt_id ? null : (
                        <button
                          className="danger"
                          onClick={async () => {
                            await request(`/ledger/${e.id}`, { method: "DELETE" });
                            await refresh();
                          }}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div className="card-title">Audit trail</div>
        <div className="table">
          {audit.length === 0 ? <div className="muted">No edits yet</div> : null}
          {audit.map((a) => (
            <div key={a.id} className="row" style={{ gridTemplateColumns: "0.8fr 0.6fr 1.4fr" }}>
              <div className="mono">{String(a.created_at).slice(0, 19).replace("T", " ")}</div>
              <div>
                <Badge tone="neutral">{a.action}</Badge>
              </div>
              <div>
                {a.actor_name ?? "system"} {a.after_json?.note ? `· ${a.after_json.note}` : ""}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
