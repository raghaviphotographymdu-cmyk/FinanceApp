import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { Badge } from "../../components/Badge";
import { formatINRFromPaise, todayISO } from "../../lib/format";

type Party = { id: string; name: string };
type Item = { id: string; name: string; gst_rate_percent: string | number; price_paise: string | number };
type Line = { item_id: string; description: string; qty: number; rate_rupees: number; gst_rate_percent: number };
type Invoice = {
  id: string;
  invoice_no: string;
  party_name: string;
  invoice_date: string;
  status: string;
  taxable_paise: string | number;
};

const blankLine = (): Line => ({ item_id: "", description: "", qty: 1, rate_rupees: 0, gst_rate_percent: 18 });

export function InvoicesPage() {
  const { request, download } = useApi();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [partyId, setPartyId] = useState("");
  const [partyName, setPartyName] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [supply, setSupply] = useState<"intra" | "inter">("intra");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([blankLine()]);

  async function refresh() {
    const inv = await request<{ invoices: Invoice[] }>("/invoices");
    setInvoices(inv.invoices);
    try {
      const p = await request<{ parties: Party[] }>("/parties");
      setParties(p.parties);
    } catch {
      setParties([]);
    }
    try {
      const it = await request<{ items: Item[] }>("/items");
      setItems(it.items);
    } catch {
      setItems([]);
    }
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <div className="page-head">
        <h2>Invoices</h2>
      </div>
      <p className="muted">GST invoices for the active business. Issuing a draft reduces stock for linked items.</p>
      {err ? <div className="card error">Error: {err}</div> : null}

      <div className="card">
        <div className="card-title">New draft</div>
        <div className="form-grid">
          <label>
            Party
            <select
              value={partyId}
              onChange={(e) => {
                const id = e.target.value;
                setPartyId(id);
                const party = parties.find((p) => p.id === id);
                if (party) setPartyName(party.name);
              }}
            >
              <option value="">Type a name</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Bill to
            <input value={partyName} onChange={(e) => setPartyName(e.target.value)} />
          </label>
          <label>
            Date
            <input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
          </label>
          <label>
            Supply
            <select value={supply} onChange={(e) => setSupply(e.target.value as "intra" | "inter")}>
              <option value="intra">Intra-state CGST+SGST</option>
              <option value="inter">Inter-state IGST</option>
            </select>
          </label>
          <label>
            Notes
            <input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        {lines.map((line, idx) => (
          <div key={idx} className="form-grid">
            <label>
              Item
              <select
                value={line.item_id}
                onChange={(e) => {
                  const item = items.find((it) => it.id === e.target.value);
                  const next = [...lines];
                  next[idx] = {
                    ...line,
                    item_id: e.target.value,
                    description: item?.name ?? line.description,
                    rate_rupees: item ? Number(item.price_paise) / 100 : line.rate_rupees,
                    gst_rate_percent: item ? Number(item.gst_rate_percent) : line.gst_rate_percent
                  };
                  setLines(next);
                }}
              >
                <option value="">Custom line</option>
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Description
              <input
                value={line.description}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...line, description: e.target.value };
                  setLines(next);
                }}
              />
            </label>
            <label>
              Qty
              <input
                type="number"
                value={line.qty}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...line, qty: Number(e.target.value) };
                  setLines(next);
                }}
              />
            </label>
            <label>
              Rate ₹
              <input
                type="number"
                value={line.rate_rupees}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...line, rate_rupees: Number(e.target.value) };
                  setLines(next);
                }}
              />
            </label>
            <label>
              GST %
              <input
                type="number"
                value={line.gst_rate_percent}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...line, gst_rate_percent: Number(e.target.value) };
                  setLines(next);
                }}
              />
            </label>
          </div>
        ))}
        <div className="page-actions">
          <button className="secondary" onClick={() => setLines([...lines, blankLine()])}>
            Add line
          </button>
          <button
            onClick={async () => {
              setErr(null);
              try {
                await request("/invoices", {
                  method: "POST",
                  body: JSON.stringify({
                    party_id: partyId || null,
                    party_name: partyName,
                    invoice_date: invoiceDate,
                    supply,
                    notes: notes || null,
                    lines: lines.map((l) => ({ ...l, item_id: l.item_id || null }))
                  })
                });
                setLines([blankLine()]);
                setNotes("");
                await refresh();
              } catch (e: unknown) {
                setErr(e instanceof Error ? e.message : "failed");
              }
            }}
          >
            Save draft
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Invoices</div>
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "0.8fr 1.2fr 0.8fr 0.7fr 0.9fr 1.2fr" }}>
            <div>No</div>
            <div>Party</div>
            <div>Date</div>
            <div>Status</div>
            <div>Taxable</div>
            <div />
          </div>
          {invoices.map((inv) => (
            <div key={inv.id} className="row" style={{ gridTemplateColumns: "0.8fr 1.2fr 0.8fr 0.7fr 0.9fr 1.2fr" }}>
              <div className="mono">{inv.invoice_no}</div>
              <div>{inv.party_name}</div>
              <div className="mono">{String(inv.invoice_date).slice(0, 10)}</div>
              <div>
                <Badge tone={inv.status === "issued" ? "success" : inv.status === "cancelled" ? "danger" : "warning"}>
                  {inv.status}
                </Badge>
              </div>
              <div className="mono">{formatINRFromPaise(Number(inv.taxable_paise))}</div>
              <div className="page-actions">
                {inv.status === "draft" ? (
                  <button
                    onClick={async () => {
                      setErr(null);
                      try {
                        await request(`/invoices/${inv.id}/issue`, { method: "POST" });
                        await refresh();
                      } catch (e: unknown) {
                        setErr(e instanceof Error ? e.message : "failed");
                      }
                    }}
                  >
                    Issue
                  </button>
                ) : null}
                {inv.status !== "cancelled" ? (
                  <button
                    className="secondary"
                    onClick={async () => {
                      setErr(null);
                      try {
                        await request(`/invoices/${inv.id}/cancel`, { method: "POST" });
                        await refresh();
                      } catch (e: unknown) {
                        setErr(e instanceof Error ? e.message : "failed");
                      }
                    }}
                  >
                    Cancel
                  </button>
                ) : null}
                <button
                  className="secondary"
                  onClick={() => {
                    download(`/invoices/${inv.id}/pdf`, `${inv.invoice_no}.pdf`).catch((e: unknown) =>
                      setErr(e instanceof Error ? e.message : "failed")
                    );
                  }}
                >
                  PDF
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
