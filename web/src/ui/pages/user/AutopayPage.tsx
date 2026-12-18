import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { useAuth } from "../../state/auth";
import { Badge } from "../../components/Badge";
import { debitDayLabel, formatINRFromPaise } from "../../lib/format";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-razorpay="checkout"]');
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("razorpay_script_failed")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.razorpay = "checkout";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("razorpay_script_failed"));
    document.body.appendChild(script);
  });
}

function hasValidMobile(phone: unknown): boolean {
  const digits = String(phone ?? "").replace(/\D/g, "");
  const last10 = digits.length >= 10 ? digits.slice(-10) : "";
  return Boolean(last10) && !/^0+$/.test(last10);
}

export function AutopayPage() {
  const { request } = useApi();
  const { session } = useAuth();
  const isAdmin = session?.user.role === "admin";
  const [borrowers, setBorrowers] = useState<Array<{ id: string; name: string; phone?: string | null }>>([]);
  const [borrowerId, setBorrowerId] = useState("");
  const [status, setStatus] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [maxRupees, setMaxRupees] = useState(5000);
  const [frequency, setFrequency] = useState<"weekly" | "monthly">("monthly");
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState(5);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [registrationUrl, setRegistrationUrl] = useState<string | null>(null);
  const [method, setMethod] = useState<"card" | "upi">("upi");

  function applySchedule(r: any) {
    const schedule = r?.schedule;
    const freq = schedule?.frequency ?? r?.mandate?.frequency;
    if (freq === "weekly" || freq === "monthly") setFrequency(freq);
    if (schedule?.day_of_week != null) setDayOfWeek(Number(schedule.day_of_week));
    else if (r?.mandate?.day_of_week != null) setDayOfWeek(Number(r.mandate.day_of_week));
    if (schedule?.day_of_month != null) setDayOfMonth(Number(schedule.day_of_month));
    else if (r?.mandate?.day_of_month != null) setDayOfMonth(Number(r.mandate.day_of_month));
  }

  async function refresh(forBorrowerId?: string) {
    const id = forBorrowerId ?? borrowerId;
    if (isAdmin && id) {
      const [mode, detail] = await Promise.all([
        request<{ payments_mode?: string }>("/autopay/status"),
        request<{
          user: {
            phone?: string | null;
            autopay_frequency?: string | null;
            autopay_day_of_week?: number | null;
            autopay_day_of_month?: number | null;
          };
          mandates: Array<{
            status?: string;
            max_amount_paise?: number;
            registration_url?: string | null;
            provider_order_id?: string | null;
            frequency?: string | null;
            day_of_week?: number | null;
            day_of_month?: number | null;
          }>;
          attempts: Array<{ status?: string; failure_reason?: string | null; due_on?: string }>;
        }>(`/admin/users/${id}/detail`)
      ]);
      const mandate = detail.mandates?.[0] ?? null;
      const schedule = detail.user?.autopay_frequency
        ? {
            frequency: detail.user.autopay_frequency,
            day_of_week: detail.user.autopay_day_of_week,
            day_of_month: detail.user.autopay_day_of_month
          }
        : null;
      setBorrowers((prev) =>
        prev.map((b) => (b.id === id ? { ...b, phone: detail.user?.phone ?? b.phone } : b))
      );
      setStatus({
        mandate,
        schedule,
        last_attempt: detail.attempts?.[0] ?? null,
        payments_mode: mode.payments_mode
      });
      if (mandate?.max_amount_paise) setMaxRupees(Number(mandate.max_amount_paise) / 100);
      applySchedule({ schedule, mandate });
      setRegistrationUrl(mandate?.registration_url ?? null);
      return;
    }
    const r = await request<any>("/autopay/status");
    setStatus(r);
    if (r?.mandate?.max_amount_paise) setMaxRupees(Number(r.mandate.max_amount_paise) / 100);
    applySchedule(r);
    setRegistrationUrl(r?.mandate?.registration_url ?? null);
  }

  useEffect(() => {
    if (!isAdmin) {
      refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
      return;
    }
    request<{ users: Array<{ id: string; name: string; phone?: string | null; role: string }> }>("/admin/users")
      .then((r) => {
        const list = r.users.filter((u) => u.role === "user");
        setBorrowers(list);
        setBorrowerId((current) => current || list[0]?.id || "");
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || !borrowerId) return;
    refresh(borrowerId).catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, borrowerId]);

  const mandateStatus = status?.mandate?.status as string | undefined;
  const paymentsMode = (status?.payments_mode as string | undefined) ?? "mock";
  const isRazorpay = paymentsMode === "razorpay";
  const schedulePayload = {
    frequency,
    day_of_week: dayOfWeek,
    day_of_month: dayOfMonth
  };
  const payload = { max_amount_rupees: maxRupees, method, ...schedulePayload };

  async function act(path: string, body?: unknown) {
    setErr(null);
    setSaved(null);
    try {
      await request(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
      await refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "failed");
    }
  }

  const selectedBorrower = borrowers.find((b) => b.id === borrowerId) ?? null;

  async function createRegistrationLink() {
    setErr(null);
    setSaved(null);
    if (isAdmin) {
      if (!selectedBorrower) {
        setErr("Create a borrower under Admin → Staff first.");
        return;
      }
      if (!hasValidMobile(selectedBorrower.phone)) {
        setErr("This borrower has no 10-digit mobile number. Save one under Admin → Users, then create the link.");
        return;
      }
    }
    setBusy(true);
    try {
      const path = isAdmin
        ? `/admin/users/${selectedBorrower!.id}/autopay/registration-link`
        : "/autopay/razorpay/registration-link";
      const created = await request<{ registration_url: string }>(path, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      setRegistrationUrl(created.registration_url);
      setSaved("Link created. Send it to the borrower on WhatsApp or SMS.");
      await refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "failed");
    } finally {
      setBusy(false);
    }
  }

  async function syncApproval() {
    setErr(null);
    setBusy(true);
    try {
      const path = isAdmin && selectedBorrower ? `/admin/users/${selectedBorrower.id}/autopay/sync` : "/autopay/razorpay/sync";
      const r = await request<{ mandate: any }>(path, { method: "POST" });
      setSaved(
        r.mandate?.status === "active"
          ? "Borrower approved. Mandate is active."
          : "Still waiting for the borrower to approve Autopay."
      );
      await refresh();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "failed");
    } finally {
      setBusy(false);
    }
  }

  async function startRazorpayRegister() {
    setErr(null);
    setSaved(null);
    setBusy(true);
    try {
      await loadRazorpayScript();
      const started = await request<{
        checkout: {
          key_id: string;
          order_id: string;
          customer_id: string;
          name: string;
          email: string;
          contact: string;
          description: string;
          amount: number;
          currency: string;
          recurring: string;
        };
        mandate: { id: string };
      }>("/autopay/razorpay/register", {
        method: "POST",
        body: JSON.stringify(payload)
      });

      if (!window.Razorpay) throw new Error("razorpay_script_missing");

      await new Promise<void>((resolve, reject) => {
        const rzp = new window.Razorpay!({
          key: started.checkout.key_id,
          amount: started.checkout.amount,
          currency: started.checkout.currency,
          name: "FinanceApp Autopay",
          description: started.checkout.description,
          order_id: started.checkout.order_id,
          customer_id: started.checkout.customer_id,
          prefill: {
            name: started.checkout.name,
            email: started.checkout.email,
            contact: started.checkout.contact
          },
          recurring: started.checkout.recurring,
          theme: { color: "#0f766e" },
          handler: async (response: {
            razorpay_order_id: string;
            razorpay_payment_id: string;
            razorpay_signature: string;
          }) => {
            try {
              await request("/autopay/razorpay/confirm", {
                method: "POST",
                body: JSON.stringify(response)
              });
              setSaved("UPI Autopay mandate registered.");
              await refresh();
              resolve();
            } catch (e: unknown) {
              reject(e instanceof Error ? e : new Error("confirm_failed"));
            }
          },
          modal: {
            ondismiss: () => reject(new Error("checkout_cancelled"))
          }
        });
        rzp.open();
      });
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "failed";
      if (message !== "checkout_cancelled") setErr(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="page-head">
        <h2>Autopay</h2>
        <div className="page-actions">
          {mandateStatus ? (
            <Badge tone={mandateStatus === "active" ? "success" : "warning"}>{mandateStatus}</Badge>
          ) : (
            <Badge tone="warning">not set</Badge>
          )}
          <Badge tone="neutral">{isRazorpay ? "Razorpay" : "Mock"}</Badge>
          <button className="secondary" onClick={() => refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"))}>
            Refresh
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}
      <p className="muted">
        {isAdmin
          ? "Choose the borrower. The link uses that person's mobile number, not the admin login."
          : "Debit day and frequency apply to every active loan for this user."}
        {isRazorpay
          ? " They approve UPI Autopay from the link. They do not log in here."
          : " Mock mode activates a local mandate without UPI approval."}
      </p>

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Mandate status</div>
          <div className="stat-value">{mandateStatus ?? "Not set"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Max debit</div>
          <div className="stat-value">
            {status?.mandate?.max_amount_paise ? formatINRFromPaise(Number(status.mandate.max_amount_paise)) : "-"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">Debit day</div>
          <div className="stat-value" style={{ fontSize: 14 }}>
            {debitDayLabel(status?.schedule?.frequency, status?.schedule?.day_of_week, status?.schedule?.day_of_month)}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">Next debit</div>
          <div className="stat-value" style={{ fontSize: 14 }}>
            {status?.next_debit
              ? `${status.next_debit.due_on} · ${formatINRFromPaise(Number(status.next_debit.amount_paise))}`
              : "-"}
          </div>
        </div>
      </div>

      <div className="grid">
        <div className="card">
          <div className="card-title">Schedule</div>
          <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <label>
              Frequency
              <select value={frequency} onChange={(e) => setFrequency(e.target.value as "weekly" | "monthly")}>
                <option value="weekly">weekly</option>
                <option value="monthly">monthly</option>
              </select>
            </label>
            {frequency === "weekly" ? (
              <label>
                Debit day
                <select value={dayOfWeek} onChange={(e) => setDayOfWeek(Number(e.target.value))}>
                  <option value={0}>Sunday</option>
                  <option value={1}>Monday</option>
                  <option value={2}>Tuesday</option>
                  <option value={3}>Wednesday</option>
                  <option value={4}>Thursday</option>
                  <option value={5}>Friday</option>
                  <option value={6}>Saturday</option>
                </select>
              </label>
            ) : (
              <label>
                Day of month (1–28)
                <input type="number" min={1} max={28} value={dayOfMonth} onChange={(e) => setDayOfMonth(Number(e.target.value))} />
              </label>
            )}
          </div>
          <button
            onClick={async () => {
              setErr(null);
              setSaved(null);
              try {
                const schedulePath =
                  isAdmin && selectedBorrower
                    ? `/admin/users/${selectedBorrower.id}/autopay-schedule`
                    : "/autopay/schedule";
                await request(schedulePath, { method: "PUT", body: JSON.stringify(schedulePayload) });
                setSaved(isAdmin ? "Schedule saved for this borrower." : "Schedule saved for this user.");
                await refresh();
              } catch (e: unknown) {
                setErr(e instanceof Error ? e.message : "failed");
              }
            }}
          >
            Save schedule
          </button>
          {saved ? <div className="muted">{saved}</div> : null}
        </div>
        <div className="card">
          <div className="card-title">Mandate</div>
          <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
            {isAdmin ? (
              <label>
                Borrower
                <select value={borrowerId} onChange={(e) => setBorrowerId(e.target.value)}>
                  {borrowers.length === 0 ? <option value="">No borrowers yet</option> : null}
                  {borrowers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                      {hasValidMobile(b.phone) ? "" : " (no mobile)"}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label>
              Max debit cap (₹)
              <input type="number" value={maxRupees} onChange={(e) => setMaxRupees(Number(e.target.value))} />
            </label>
            <label>
              Payment method
              <select value={method} onChange={(e) => setMethod(e.target.value as "card" | "upi")}>
                <option value="card">Card (recurring)</option>
                <option value="upi">UPI Autopay</option>
              </select>
            </label>
          </div>
          <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>
            No fixed Razorpay plan. The cap is the maximum per debit. UPI Autopay is the method to send.
            {isAdmin && selectedBorrower && !hasValidMobile(selectedBorrower.phone)
              ? " This borrower still needs a 10-digit mobile number under Admin → Users."
              : ""}
          </div>
          <div className="page-actions" style={{ flexWrap: "wrap" }}>
            {isRazorpay ? (
              <>
                <button disabled={busy} onClick={() => void createRegistrationLink()}>
                  {busy ? "Creating link…" : "Create Autopay link to send"}
                </button>
                <button className="secondary" disabled={busy || !status?.mandate} onClick={() => void syncApproval()}>
                  Check if borrower approved
                </button>
                {registrationUrl ? (
                  <button
                    className="secondary"
                    onClick={async () => {
                      await navigator.clipboard.writeText(registrationUrl);
                      setSaved("Link copied.");
                    }}
                  >
                    Copy link
                  </button>
                ) : null}
                {isAdmin ? null : (
                  <button className="secondary" disabled={busy} onClick={() => void startRazorpayRegister()}>
                    Open Checkout here
                  </button>
                )}
              </>
            ) : (
              <button onClick={() => act("/autopay/mock/activate", payload)}>Activate</button>
            )}
            {isAdmin ? null : (
              <>
                <button className="secondary" onClick={() => act("/autopay/pause")} disabled={mandateStatus !== "active"}>
                  Pause
                </button>
                <button className="secondary" onClick={() => act("/autopay/resume")} disabled={mandateStatus !== "paused"}>
                  Resume
                </button>
                <button className="danger" onClick={() => act("/autopay/cancel")}>
                  Cancel
                </button>
                {!isRazorpay ? (
                  <button className="secondary" onClick={() => act("/autopay/replace", payload)}>
                    Replace
                  </button>
                ) : null}
              </>
            )}
          </div>
          {registrationUrl ? (
            <div className="muted mono" style={{ marginTop: 8, wordBreak: "break-all" }}>
              Send this link: {registrationUrl}
            </div>
          ) : null}
          {status?.mandate?.provider_order_id ? (
            <div className="muted" style={{ marginTop: 8 }}>
              Razorpay order: {status.mandate.provider_order_id}
            </div>
          ) : null}
          {status?.next_debit ? (
            <div className="muted" style={{ marginTop: 8 }}>
              Next: {status.next_debit.party_name} on {status.next_debit.due_on}
            </div>
          ) : null}
          <div className="muted" style={{ marginTop: 8 }}>
            Last attempt: {status?.last_attempt?.status ?? "-"}
            {status?.last_attempt?.failure_reason ? ` · ${status.last_attempt.failure_reason}` : ""}
          </div>
        </div>
        <div className="card">
          <div className="card-title">Collection rules</div>
          <div>Debits run only when the mandate is active, on this user's debit day.</div>
          <div>An installment above the cap is rejected and is not retried.</div>
          <div>A confirmed debit is written to the loan ledger as a repayment.</div>
          <div className="muted">Payments mode: {paymentsMode}</div>
          {isRazorpay ? (
            <div className="muted" style={{ marginTop: 8 }}>
              Test mode can validate keys and order creation. Full UPI app approval often needs Live mode and Autopay enabled by Razorpay support.
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
