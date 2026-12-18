import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { formatINRFromPaise, debitDayLabel, shortId } from "../../lib/format";

type AutopayChoice = "" | "weekly" | "monthly";

function autopayChoice(frequency: string | null | undefined): AutopayChoice {
  return frequency === "weekly" || frequency === "monthly" ? frequency : "";
}

export function AdminUsersPage() {
  const { request } = useApi();
  const [users, setUsers] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);

  const [edit, setEdit] = useState({
    userId: "",
    weekly_rate_percent: 1,
    monthly_rate_percent: 4,
    grace_days: 0,
    late_fee_percent_per_day: 1,
    rounding_mode: "rupee" as "rupee" | "paise",
    frequency: "" as AutopayChoice,
    day_of_week: 0,
    day_of_month: 1
  });

  async function refresh() {
    const r = await request<{ users: any[] }>("/admin/users");
    setUsers(r.users);
  }

  useEffect(() => {
    refresh().catch((e: any) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return users;
    return users.filter((u) => {
      const hay = `${u.name ?? ""} ${u.phone ?? ""} ${u.email ?? ""} ${u.id ?? ""}`.toLowerCase();
      return hay.includes(s);
    });
  }, [users, q]);

  const kpis = useMemo(() => {
    const total = users.length;
    const admins = users.filter((u) => u.role === "admin").length;
    const disabled = users.filter((u) => u.status === "disabled").length;
    const configured = users.filter((u) => u.weekly_rate_percent != null || u.monthly_rate_percent != null).length;
    return { total, admins, disabled, configured };
  }, [users]);

  const [drawerEdit, setDrawerEdit] = useState({
    weekly_rate_percent: 0,
    monthly_rate_percent: 0,
    grace_days: 0,
    late_fee_percent_per_day: 1,
    rounding_mode: "rupee" as "rupee" | "paise",
    frequency: "" as AutopayChoice,
    day_of_week: 0,
    day_of_month: 1
  });
  const [saving, setSaving] = useState(false);
  const [runMsg, setRunMsg] = useState<string | null>(null);
  const [linkCap, setLinkCap] = useState(100);
  const [linkMethod, setLinkMethod] = useState<"card" | "upi">("upi");
  const [registrationUrl, setRegistrationUrl] = useState<string | null>(null);
  const [phoneDraft, setPhoneDraft] = useState("");
  const [loanForm, setLoanForm] = useState({
    principal_rupees: 500,
    installment_rupees: 100,
    start_date: new Date().toISOString().slice(0, 10)
  });

  async function openDetail(userId: string) {
    setSelectedUserId(userId);
    setDetail(null);
    setDetailErr(null);
    setRunMsg(null);
    setRegistrationUrl(null);
    try {
      const r = await request<{ user: any; mandates?: any[] }>(`/admin/users/${userId}/detail`);
      setDetail(r);
      const u = r.user;
      setDrawerEdit({
        weekly_rate_percent: Number(u.weekly_rate_percent ?? 0),
        monthly_rate_percent: Number(u.monthly_rate_percent ?? 0),
        grace_days: Number(u.grace_days ?? 0),
        late_fee_percent_per_day: Number(u.late_fee_percent_per_day ?? 1),
        rounding_mode: (u.rounding_mode ?? "rupee") as "rupee" | "paise",
        frequency: autopayChoice(u.autopay_frequency),
        day_of_week: Number(u.autopay_day_of_week ?? 0),
        day_of_month: Number(u.autopay_day_of_month ?? 1)
      });
      const latestLink = (r.mandates ?? []).find((m: any) => m.registration_url)?.registration_url ?? null;
      setRegistrationUrl(latestLink);
      setPhoneDraft(String(u.phone ?? ""));
      const mandateCap = Number((r.mandates ?? [])[0]?.max_amount_paise ?? 0) / 100;
      const loanCaps = ((r as any).loans ?? [])
        .filter((l: any) => l.status === "active")
        .map((l: any) => Math.ceil(Number(l.fixed_installment_paise ?? 0) / 100) * 5);
      const suggestedCap = Math.max(mandateCap || 0, ...(loanCaps.length ? loanCaps : [500]));
      if (suggestedCap > 0) setLinkCap(suggestedCap);
    } catch (e: any) {
      setDetailErr(e.message ?? "failed");
    }
  }

  async function reloadDetail(userId: string) {
    const r = await request(`/admin/users/${userId}/detail`);
    setDetail(r);
  }

  return (
    <div>
      <div className="page-head">
        <h2>Users</h2>
        <div className="page-actions">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name / phone / email / id" />
          <button className="secondary" onClick={() => refresh()}>
            Refresh
          </button>
        </div>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="stats" style={{ marginBottom: 12 }}>
        <div className="stat">
          <div className="stat-label">Total users</div>
          <div className="stat-value">{kpis.total}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Admins</div>
          <div className="stat-value">{kpis.admins}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Disabled</div>
          <div className="stat-value">{kpis.disabled}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Interest configured</div>
          <div className="stat-value">{kpis.configured}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Interest and autopay (per user)</div>
        <div className="form-grid">
          <label>
            User
            <select
              value={edit.userId}
              onChange={(e) => {
                const u = users.find((x) => x.id === e.target.value);
                if (!u) {
                  setEdit({ ...edit, userId: "" });
                  return;
                }
                setEdit({
                  userId: u.id,
                  weekly_rate_percent: Number(u.weekly_rate_percent ?? 0),
                  monthly_rate_percent: Number(u.monthly_rate_percent ?? 0),
                  grace_days: Number(u.grace_days ?? 0),
                  late_fee_percent_per_day: Number(u.late_fee_percent_per_day ?? 1),
                  rounding_mode: (u.rounding_mode ?? "rupee") as "rupee" | "paise",
                  frequency: autopayChoice(u.autopay_frequency),
                  day_of_week: Number(u.autopay_day_of_week ?? 0),
                  day_of_month: Number(u.autopay_day_of_month ?? 1)
                });
              }}
            >
              <option value="">Select a user</option>
              {users
                .filter((u) => u.role === "admin" || u.role === "user")
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} {u.phone ? `(${u.phone})` : u.email ? `(${u.email})` : ""}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Weekly rate %
            <input
              type="number"
              value={edit.weekly_rate_percent}
              onChange={(e) => setEdit({ ...edit, weekly_rate_percent: Number(e.target.value) })}
            />
          </label>
          <label>
            Monthly rate %
            <input
              type="number"
              value={edit.monthly_rate_percent}
              onChange={(e) => setEdit({ ...edit, monthly_rate_percent: Number(e.target.value) })}
            />
          </label>
          <label>
            Grace days
            <input type="number" value={edit.grace_days} onChange={(e) => setEdit({ ...edit, grace_days: Number(e.target.value) })} />
          </label>
          <label>
            Late fee % / day
            <input
              type="number"
              min={0}
              step={0.1}
              value={edit.late_fee_percent_per_day}
              onChange={(e) => setEdit({ ...edit, late_fee_percent_per_day: Number(e.target.value) })}
            />
          </label>
          <label>
            Rounding
            <select value={edit.rounding_mode} onChange={(e) => setEdit({ ...edit, rounding_mode: e.target.value as any })}>
              <option value="rupee">rupee</option>
              <option value="paise">paise</option>
            </select>
          </label>
          <label>
            Autopay frequency
            <select
              value={edit.frequency}
              onChange={(e) => setEdit({ ...edit, frequency: e.target.value as AutopayChoice })}
            >
              {edit.frequency === "" ? <option value="">Not set</option> : null}
              <option value="weekly">weekly</option>
              <option value="monthly">monthly</option>
            </select>
          </label>
          {edit.frequency === "weekly" ? (
            <label>
              Debit day
              <select value={edit.day_of_week} onChange={(e) => setEdit({ ...edit, day_of_week: Number(e.target.value) })}>
                <option value={0}>Sunday</option>
                <option value={1}>Monday</option>
                <option value={2}>Tuesday</option>
                <option value={3}>Wednesday</option>
                <option value={4}>Thursday</option>
                <option value={5}>Friday</option>
                <option value={6}>Saturday</option>
              </select>
            </label>
          ) : edit.frequency === "monthly" ? (
            <label>
              Debit day of month
              <input
                type="number"
                min={1}
                max={28}
                value={edit.day_of_month}
                onChange={(e) => setEdit({ ...edit, day_of_month: Number(e.target.value) })}
              />
            </label>
          ) : null}
        </div>

        <button
          onClick={async () => {
            setErr(null);
            if (!edit.userId) {
              setErr("Select a user");
              return;
            }
            try {
              await request(`/admin/users/${edit.userId}/interest-config`, {
                method: "PUT",
                body: JSON.stringify({
                  weekly_rate_percent: edit.weekly_rate_percent,
                  monthly_rate_percent: edit.monthly_rate_percent,
                  grace_days: edit.grace_days,
                  late_fee_percent_per_day: edit.late_fee_percent_per_day,
                  rounding_mode: edit.rounding_mode
                })
              });
              if (edit.frequency === "weekly" || edit.frequency === "monthly") {
                await request(`/admin/users/${edit.userId}/autopay-schedule`, {
                  method: "PUT",
                  body: JSON.stringify({
                    frequency: edit.frequency,
                    day_of_week: edit.day_of_week,
                    day_of_month: edit.day_of_month
                  })
                });
              }
              await refresh();
              alert("Saved");
            } catch (e: any) {
              setErr(e.message ?? "failed");
            }
          }}
        >
          Save
        </button>
      </div>

      <div className="card">
        <div className="card-title">Users</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "1.3fr 0.9fr 0.6fr 0.6fr 0.6fr 0.5fr 1.2fr" }}>
            <div>User</div>
            <div>ID</div>
            <div>Role</div>
            <div>Weekly%</div>
            <div>Monthly%</div>
            <div>Grace</div>
            <div>Autopay</div>
          </div>
          {filtered.map((u) => (
            <div
              className="row"
              key={u.id}
              style={{ gridTemplateColumns: "1.3fr 0.9fr 0.6fr 0.6fr 0.6fr 0.5fr 1.2fr" }}
              onClick={() => {
                setEdit({
                  userId: u.id,
                  weekly_rate_percent: Number(u.weekly_rate_percent ?? 0),
                  monthly_rate_percent: Number(u.monthly_rate_percent ?? 0),
                  grace_days: Number(u.grace_days ?? 0),
                  late_fee_percent_per_day: Number(u.late_fee_percent_per_day ?? 1),
                  rounding_mode: (u.rounding_mode ?? "rupee") as any,
                  frequency: autopayChoice(u.autopay_frequency),
                  day_of_week: Number(u.autopay_day_of_week ?? 0),
                  day_of_month: Number(u.autopay_day_of_month ?? 1)
                });
                void openDetail(u.id);
              }}
            >
              <div>
                <div style={{ fontWeight: 800, color: "var(--text-h)" }}>{u.name}</div>
                <div className="muted mono" style={{ margin: 0 }}>
                  {u.phone ?? u.email ?? "-"}
                </div>
              </div>
              <div className="mono">{shortId(u.id)}</div>
              <div>
                <Badge tone={u.role === "admin" ? "warning" : "neutral"}>{u.role}</Badge>
              </div>
              <div className="mono">{u.weekly_rate_percent ?? "-"}</div>
              <div className="mono">{u.monthly_rate_percent ?? "-"}</div>
              <div className="mono">{u.grace_days ?? "-"}</div>
              <div>{debitDayLabel(u.autopay_frequency, u.autopay_day_of_week, u.autopay_day_of_month)}</div>
            </div>
          ))}
        </div>
        <div className="muted">Click a row to prefill the editor.</div>
      </div>

      {selectedUserId ? (
        <>
          <div className="drawer-backdrop" onClick={() => setSelectedUserId(null)} />
          <div className="drawer" role="dialog" aria-modal="true">
            <div className="drawer-head">
              <div>
                <div style={{ fontWeight: 900, color: "var(--text-h)" }}>User details</div>
                <div className="muted mono" style={{ margin: 0 }}>
                  {shortId(selectedUserId)}
                </div>
              </div>
              <button className="secondary" onClick={() => setSelectedUserId(null)}>
                Close
              </button>
            </div>
            <div className="drawer-body">
              {detailErr ? <div className="card error">Error: {detailErr}</div> : null}
              {err ? <div className="card error">{err}</div> : null}
              {detail?.user ? (
                <div className="card compact">
                  <div className="card-title">Profile</div>
                  <div className="dl-grid">
                    <div className="dl-row">
                      <span className="dl-k">Name</span>
                      <span className="dl-v">{detail.user.name}</span>
                    </div>
                    <div className="dl-row">
                      <span className="dl-k">Phone</span>
                      <span className="dl-v">
                        <input
                          value={phoneDraft}
                          placeholder="10-digit mobile"
                          onChange={(e) => setPhoneDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className="secondary"
                          style={{ marginTop: 6 }}
                          onClick={async () => {
                            if (!selectedUserId) return;
                            setErr(null);
                            try {
                              await request(`/admin/users/${selectedUserId}/phone`, {
                                method: "PUT",
                                body: JSON.stringify({ phone: phoneDraft })
                              });
                              setRunMsg("Mobile number saved.");
                              await reloadDetail(selectedUserId);
                            } catch (e: any) {
                              setErr(e.message ?? "failed");
                            }
                          }}
                        >
                          Save mobile number
                        </button>
                      </span>
                    </div>
                    <div className="dl-row">
                      <span className="dl-k">Email</span>
                      <span className="dl-v mono">{detail.user.email ?? "—"}</span>
                    </div>
                    <div className="dl-row">
                      <span className="dl-k">Role / status</span>
                      <span className="dl-v">
                        <Badge tone={detail.user.role === "admin" ? "warning" : "neutral"}>{detail.user.role}</Badge>{" "}
                        <Badge tone="neutral">{detail.user.status}</Badge>
                      </span>
                    </div>
                    <div className="dl-row">
                      <span className="dl-k">User ID</span>
                      <span className="dl-v mono" style={{ fontSize: 12 }}>
                        {detail.user.id}
                      </span>
                    </div>
                    <div className="dl-row">
                      <span className="dl-k">Joined</span>
                      <span className="dl-v mono">
                        {String(detail.user.created_at ?? "")
                          .slice(0, 19)
                          .replace("T", " ")}
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}

              {selectedUserId && detail?.user ? (
                <div className="card compact">
                  <div className="card-title">Actions</div>
                  <div className="page-actions" style={{ flexWrap: "wrap", justifyContent: "flex-start" }}>
                    <Link
                      className="link-button secondary"
                      to={`/admin/attempts?user_id=${encodeURIComponent(selectedUserId)}`}
                    >
                      All attempts (this user)
                    </Link>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!selectedUserId) return;
                        setRunMsg(null);
                        try {
                          const r = await request(`/admin/users/${selectedUserId}/collections/run-once`, { method: "POST" });
                          setRunMsg(
                            `Queued: ${(r as any).queued}, processed: +${(r as any).processed?.succeeded ?? 0} / -${(r as any).processed?.failed ?? 0}`
                          );
                          await reloadDetail(selectedUserId);
                        } catch (e: any) {
                          setRunMsg(e.message ?? "failed");
                        }
                      }}
                    >
                      Run collections (this user)
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={async () => {
                        if (!selectedUserId) return;
                        setRunMsg(null);
                        try {
                          const r = await request(`/admin/users/${selectedUserId}/collections/run-once?force=1`, {
                            method: "POST",
                            body: JSON.stringify({ force: true })
                          });
                          setRunMsg(
                            `Test debit now — queued: ${(r as any).queued}, succeeded: ${(r as any).processed?.succeeded ?? 0}, failed: ${(r as any).processed?.failed ?? 0}`
                          );
                          await reloadDetail(selectedUserId);
                        } catch (e: any) {
                          setRunMsg(e.message ?? "failed");
                        }
                      }}
                    >
                      Test debit now
                    </button>
                  </div>
                  <div className="form-grid" style={{ marginTop: 10, marginBottom: 0 }}>
                    <label>
                      Max debit cap (₹)
                      <input type="number" value={linkCap} onChange={(e) => setLinkCap(Number(e.target.value))} />
                    </label>
                    <label>
                      Payment method
                      <select
                        value={linkMethod}
                        onChange={(e) => setLinkMethod(e.target.value as "card" | "upi")}
                      >
                        <option value="card">Card (recurring)</option>
                        <option value="upi">UPI Autopay</option>
                      </select>
                    </label>
                  </div>
                  <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>
                    Do not create a Razorpay Plan. Each borrower gets a mandate with this max cap; this app debits their
                    own installment / outstanding (and late fees) up to that cap. Use Card for now; switch to UPI after
                    UPI Autopay is activated.
                  </div>
                  <div className="page-actions" style={{ flexWrap: "wrap", justifyContent: "flex-start", marginTop: 8 }}>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!selectedUserId) return;
                        if (drawerEdit.frequency !== "weekly" && drawerEdit.frequency !== "monthly") {
                          setErr("Set autopay frequency first");
                          return;
                        }
                        setRunMsg(null);
                        setErr(null);
                        try {
                          const r = await request<{ registration_url: string; method?: string }>(
                            `/admin/users/${selectedUserId}/autopay/registration-link`,
                            {
                              method: "POST",
                              body: JSON.stringify({
                                max_amount_rupees: linkCap,
                                frequency: drawerEdit.frequency,
                                day_of_week: drawerEdit.day_of_week,
                                day_of_month: drawerEdit.day_of_month,
                                method: linkMethod
                              })
                            }
                          );
                          setRegistrationUrl(r.registration_url);
                          setRunMsg(
                            `${linkMethod === "card" ? "Card" : "UPI"} registration link created. Copy and send it to the borrower.`
                          );
                          await reloadDetail(selectedUserId);
                        } catch (e: any) {
                          setErr(e.message ?? "failed");
                        }
                      }}
                    >
                      Create Autopay link to send
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={async () => {
                        if (!selectedUserId) return;
                        setRunMsg(null);
                        try {
                          const r = await request<{ mandate: any }>(`/admin/users/${selectedUserId}/autopay/sync`, {
                            method: "POST"
                          });
                          setRunMsg(
                            r.mandate?.status === "active"
                              ? "Mandate is active."
                              : `Still waiting for borrower approval (${r.mandate?.sync ?? r.mandate?.status}).`
                          );
                          await reloadDetail(selectedUserId);
                        } catch (e: any) {
                          setErr(e.message ?? "failed");
                        }
                      }}
                    >
                      Check if borrower approved
                    </button>
                    {registrationUrl ? (
                      <button
                        type="button"
                        className="secondary"
                        onClick={async () => {
                          await navigator.clipboard.writeText(registrationUrl);
                          setRunMsg("Link copied.");
                        }}
                      >
                        Copy link
                      </button>
                    ) : null}
                  </div>
                  {registrationUrl ? (
                    <div className="muted mono" style={{ marginTop: 8, wordBreak: "break-all" }}>
                      {registrationUrl}
                    </div>
                  ) : null}
                  {runMsg ? <div className="muted" style={{ marginTop: 8, marginBottom: 0 }}>{runMsg}</div> : null}
                </div>
              ) : null}

              {selectedUserId && detail?.user ? (
                <div className="card compact">
                  <div className="card-title">Interest and autopay (this user)</div>
                  <div className="form-grid" style={{ marginBottom: 0 }}>
                    <label>
                      Weekly %
                      <input
                        type="number"
                        value={drawerEdit.weekly_rate_percent}
                        onChange={(e) => setDrawerEdit({ ...drawerEdit, weekly_rate_percent: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      Monthly %
                      <input
                        type="number"
                        value={drawerEdit.monthly_rate_percent}
                        onChange={(e) => setDrawerEdit({ ...drawerEdit, monthly_rate_percent: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      Grace days
                      <input
                        type="number"
                        value={drawerEdit.grace_days}
                        onChange={(e) => setDrawerEdit({ ...drawerEdit, grace_days: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      Late fee % / day
                      <input
                        type="number"
                        min={0}
                        step={0.1}
                        value={drawerEdit.late_fee_percent_per_day}
                        onChange={(e) =>
                          setDrawerEdit({ ...drawerEdit, late_fee_percent_per_day: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      Rounding
                      <select
                        value={drawerEdit.rounding_mode}
                        onChange={(e) => setDrawerEdit({ ...drawerEdit, rounding_mode: e.target.value as "rupee" | "paise" })}
                      >
                        <option value="rupee">rupee</option>
                        <option value="paise">paise</option>
                      </select>
                    </label>
                    <label>
                      Autopay frequency
                      <select
                        value={drawerEdit.frequency}
                        onChange={(e) => setDrawerEdit({ ...drawerEdit, frequency: e.target.value as AutopayChoice })}
                      >
                        {drawerEdit.frequency === "" ? <option value="">Not set</option> : null}
                        <option value="weekly">weekly</option>
                        <option value="monthly">monthly</option>
                      </select>
                    </label>
                    {drawerEdit.frequency === "weekly" ? (
                      <label>
                        Debit day
                        <select
                          value={drawerEdit.day_of_week}
                          onChange={(e) => setDrawerEdit({ ...drawerEdit, day_of_week: Number(e.target.value) })}
                        >
                          <option value={0}>Sunday</option>
                          <option value={1}>Monday</option>
                          <option value={2}>Tuesday</option>
                          <option value={3}>Wednesday</option>
                          <option value={4}>Thursday</option>
                          <option value={5}>Friday</option>
                          <option value={6}>Saturday</option>
                        </select>
                      </label>
                    ) : drawerEdit.frequency === "monthly" ? (
                      <label>
                        Debit day of month
                        <input
                          type="number"
                          min={1}
                          max={28}
                          value={drawerEdit.day_of_month}
                          onChange={(e) => setDrawerEdit({ ...drawerEdit, day_of_month: Number(e.target.value) })}
                        />
                      </label>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      if (!selectedUserId) return;
                      setSaving(true);
                      setErr(null);
                      try {
                        await request(`/admin/users/${selectedUserId}/interest-config`, {
                          method: "PUT",
                          body: JSON.stringify({
                            weekly_rate_percent: drawerEdit.weekly_rate_percent,
                            monthly_rate_percent: drawerEdit.monthly_rate_percent,
                            grace_days: drawerEdit.grace_days,
                            late_fee_percent_per_day: drawerEdit.late_fee_percent_per_day,
                            rounding_mode: drawerEdit.rounding_mode
                          })
                        });
                        if (drawerEdit.frequency === "weekly" || drawerEdit.frequency === "monthly") {
                          await request(`/admin/users/${selectedUserId}/autopay-schedule`, {
                            method: "PUT",
                            body: JSON.stringify({
                              frequency: drawerEdit.frequency,
                              day_of_week: drawerEdit.day_of_week,
                              day_of_month: drawerEdit.day_of_month
                            })
                          });
                        }
                        await refresh();
                        await reloadDetail(selectedUserId);
                      } catch (e: any) {
                        setErr(e.message ?? "save failed");
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    {saving ? "Saving…" : "Save interest and autopay"}
                  </button>
                </div>
              ) : null}

              <div className="card compact">
                <div className="card-title">Mandates</div>
                {!(detail?.mandates ?? []).length ? (
                  <div className="muted">No mandates</div>
                ) : (
                  <div className="table">
                    <div
                      className="row head"
                      style={{ gridTemplateColumns: "1.1fr 0.7fr 1.1fr 0.7fr" }}
                    >
                      <div>ID</div>
                      <div>Status</div>
                      <div>Max cap</div>
                      <div>Updated</div>
                    </div>
                    {(detail?.mandates ?? []).map((m: any) => (
                      <div className="row" key={m.id} style={{ gridTemplateColumns: "1.1fr 0.7fr 1.1fr 0.7fr" }}>
                        <div className="mono">{shortId(m.id)}</div>
                        <div>
                          <Badge tone={m.status === "active" ? "success" : "warning"}>{m.status}</Badge>
                        </div>
                        <div className="mono" style={{ fontWeight: 800, color: "var(--text-h)" }}>
                          {m.max_amount_paise != null ? formatINRFromPaise(Number(m.max_amount_paise)) : "—"}
                        </div>
                        <div className="mono" style={{ fontSize: 12 }}>
                          {String(m.updated_at ?? "")
                            .slice(0, 19)
                            .replace("T", " ")}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card compact">
                <div className="card-title">Loans</div>
                <div className="form-grid" style={{ marginBottom: 10 }}>
                  <label>
                    Mobile number
                    <input
                      value={phoneDraft}
                      placeholder="10-digit mobile"
                      onChange={(e) => setPhoneDraft(e.target.value)}
                    />
                  </label>
                  <label>
                    Principal (₹)
                    <input
                      type="number"
                      value={loanForm.principal_rupees}
                      onChange={(e) => setLoanForm({ ...loanForm, principal_rupees: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Installment (₹)
                    <input
                      type="number"
                      value={loanForm.installment_rupees}
                      onChange={(e) => setLoanForm({ ...loanForm, installment_rupees: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Start date
                    <input
                      type="date"
                      value={loanForm.start_date}
                      onChange={(e) => setLoanForm({ ...loanForm, start_date: e.target.value })}
                    />
                  </label>
                </div>
                <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>
                  The Autopay link uses this mobile number. The cap is 5× the installment (₹
                  {Math.max(loanForm.installment_rupees * 5, loanForm.installment_rupees) || 0}) so a late fee still
                  fits. Debit day comes from Interest and autopay above.
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    if (!selectedUserId) return;
                    setErr(null);
                    setRunMsg(null);
                    if (drawerEdit.frequency !== "weekly" && drawerEdit.frequency !== "monthly") {
                      setErr("Choose weekly or monthly under Interest and autopay, then create the loan.");
                      return;
                    }
                    const digits = phoneDraft.replace(/\D/g, "");
                    if (digits.length < 10 || /^0+$/.test(digits.slice(-10))) {
                      setErr("Enter this borrower's 10-digit mobile number. The Autopay link uses that number.");
                      return;
                    }
                    try {
                      const created = await request<{
                        registration_url?: string | null;
                        registration_url_upi?: string | null;
                        registration_url_card?: string | null;
                        registration_error?: string | null;
                        max_amount_rupees?: number;
                      }>(`/admin/users/${selectedUserId}/loans`, {
                        method: "POST",
                        body: JSON.stringify({
                          principal_paise: Math.round(loanForm.principal_rupees * 100),
                          fixed_installment_paise: Math.round(loanForm.installment_rupees * 100),
                          start_date: loanForm.start_date,
                          phone: phoneDraft,
                          frequency: drawerEdit.frequency,
                          day_of_week: drawerEdit.day_of_week,
                          day_of_month: drawerEdit.day_of_month,
                          max_amount_rupees: Math.max(loanForm.installment_rupees * 5, loanForm.installment_rupees)
                        })
                      });
                      const upi = created.registration_url_upi ?? null;
                      const card = created.registration_url_card ?? null;
                      setRegistrationUrl(upi ?? card ?? created.registration_url ?? null);
                      if (upi || card) {
                        setRunMsg(
                          `Loan created. UPI and Card Autopay links are in the loan list below.${
                            created.registration_error ? ` Note: ${created.registration_error}` : ""
                          }`
                        );
                      } else {
                        setRunMsg(created.registration_error ?? "Loan created, but the Autopay links were not created.");
                      }
                      await reloadDetail(selectedUserId);
                    } catch (e: any) {
                      setErr(e.message ?? "failed");
                    }
                  }}
                >
                  Create loan and Autopay links
                </button>
                {runMsg ? <div className="muted" style={{ marginTop: 8 }}>{runMsg}</div> : null}
                {!(detail?.loans ?? []).length ? (
                  <div className="muted">No loans</div>
                ) : (
                  <div className="table">
                    <div
                      className="row head"
                      style={{ gridTemplateColumns: "0.9fr 0.45fr 0.7fr 1.2fr 1.2fr" }}
                    >
                      <div>Party</div>
                      <div>Freq</div>
                      <div>Outstanding</div>
                      <div>UPI Autopay</div>
                      <div>Card Autopay</div>
                    </div>
                    {(detail?.loans ?? []).map((l: any) => (
                      <div
                        className="row"
                        key={l.id}
                        style={{ gridTemplateColumns: "0.9fr 0.45fr 0.7fr 1.2fr 1.2fr" }}
                      >
                        <div style={{ fontWeight: 700, color: "var(--text-h)" }}>{l.party_name}</div>
                        <div>
                          <Badge tone="neutral">{l.frequency}</Badge>
                        </div>
                        <div className="mono" style={{ fontWeight: 800, color: "var(--text-h)" }}>
                          {formatINRFromPaise(Number(l.outstanding_paise ?? 0))}
                        </div>
                        <div className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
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
                                  setRunMsg("UPI link copied.");
                                }}
                              >
                                Copy
                              </button>
                            </>
                          ) : (
                            "—"
                          )}
                        </div>
                        <div className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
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
                                  setRunMsg("Card link copied.");
                                }}
                              >
                                Copy
                              </button>
                            </>
                          ) : (
                            "—"
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card compact">
                <div className="card-title">Payment attempts (latest 20)</div>
                {!(detail?.attempts ?? []).length ? (
                  <div className="muted">No attempts</div>
                ) : (
                  <div className="table">
                    <div
                      className="row head"
                      style={{ gridTemplateColumns: "0.45fr 0.9fr 0.85fr 0.9fr 0.75fr 1.1fr" }}
                    >
                      <div>#</div>
                      <div>Loan</div>
                      <div>Due</div>
                      <div>Amount</div>
                      <div>Status</div>
                      <div>Failure</div>
                    </div>
                    {(detail?.attempts ?? []).slice(0, 20).map((a: any) => (
                      <div
                        className="row"
                        key={a.id}
                        style={{ gridTemplateColumns: "0.45fr 0.9fr 0.85fr 0.9fr 0.75fr 1.1fr" }}
                      >
                        <div className="mono" style={{ fontSize: 13 }}>
                          {a.attempt_no}
                        </div>
                        <div className="mono" style={{ fontSize: 12 }}>
                          {shortId(String(a.loan_id ?? ""))}
                        </div>
                        <div className="mono" style={{ fontSize: 13 }}>
                          {a.due_on}
                        </div>
                        <div className="mono" style={{ fontWeight: 800, color: "var(--text-h)", fontSize: 13 }}>
                          {formatINRFromPaise(Number(a.amount_paise))}
                        </div>
                        <div>
                          <Badge
                            tone={
                              a.status === "succeeded"
                                ? "success"
                                : a.status === "failed"
                                  ? "danger"
                                  : a.status === "skipped"
                                    ? "neutral"
                                    : "warning"
                            }
                          >
                            {a.status}
                            {a.status === "skipped" && a.failure_reason === "manual_payment" ? " (manual)" : ""}
                          </Badge>
                        </div>
                        <div className="mono" style={{ fontSize: 12 }} title={a.failure_reason ?? ""}>
                          {a.failure_reason ?? "—"}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
                  <Link to={`/admin/attempts?user_id=${encodeURIComponent(selectedUserId!)}`}>View full list →</Link>
                </div>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

