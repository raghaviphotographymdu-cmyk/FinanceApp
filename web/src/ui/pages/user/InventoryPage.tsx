import { useEffect, useState } from "react";
import { useApi } from "../../api/http";
import { formatINRFromPaise } from "../../lib/format";

type Item = {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  gst_rate_percent: string | number;
  price_paise: string | number;
  stock_qty: string | number;
};

const empty = { name: "", sku: "", unit: "pcs", gst_rate_percent: 18, price_rupees: 0, stock_qty: 0 };

export function InventoryPage() {
  const { request } = useApi();
  const [items, setItems] = useState<Item[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState(empty);
  const [editId, setEditId] = useState<string | null>(null);

  async function refresh() {
    const r = await request<{ items: Item[] }>("/items");
    setItems(r.items);
  }

  useEffect(() => {
    refresh().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save() {
    const body = {
      name: form.name,
      sku: form.sku || null,
      unit: form.unit || "pcs",
      gst_rate_percent: Number(form.gst_rate_percent),
      price_rupees: Number(form.price_rupees),
      stock_qty: Number(form.stock_qty)
    };
    if (editId) await request(`/items/${editId}`, { method: "PUT", body: JSON.stringify(body) });
    else await request("/items", { method: "POST", body: JSON.stringify(body) });
    setForm(empty);
    setEditId(null);
    await refresh();
  }

  return (
    <div>
      <div className="page-head">
        <h2>Inventory</h2>
      </div>
      {err ? <div className="card error">Error: {err}</div> : null}
      <div className="card">
        <div className="card-title">{editId ? "Edit item" : "Add item"}</div>
        <div className="form-grid">
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label>
            SKU
            <input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
          </label>
          <label>
            Unit
            <input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} />
          </label>
          <label>
            GST %
            <input
              type="number"
              value={form.gst_rate_percent}
              onChange={(e) => setForm({ ...form, gst_rate_percent: Number(e.target.value) })}
            />
          </label>
          <label>
            Price (₹)
            <input
              type="number"
              value={form.price_rupees}
              onChange={(e) => setForm({ ...form, price_rupees: Number(e.target.value) })}
            />
          </label>
          <label>
            Stock
            <input type="number" value={form.stock_qty} onChange={(e) => setForm({ ...form, stock_qty: Number(e.target.value) })} />
          </label>
        </div>
        <button
          onClick={() => {
            setErr(null);
            save().catch((e: unknown) => setErr(e instanceof Error ? e.message : "failed"));
          }}
        >
          {editId ? "Update" : "Add"}
        </button>
      </div>
      <div className="card">
        <div className="table">
          <div className="row head" style={{ gridTemplateColumns: "1.2fr 0.7fr 0.5fr 0.6fr 0.8fr 0.6fr 0.8fr" }}>
            <div>Name</div>
            <div>SKU</div>
            <div>Unit</div>
            <div>GST</div>
            <div>Price</div>
            <div>Stock</div>
            <div />
          </div>
          {items.map((item) => (
            <div key={item.id} className="row" style={{ gridTemplateColumns: "1.2fr 0.7fr 0.5fr 0.6fr 0.8fr 0.6fr 0.8fr" }}>
              <div>{item.name}</div>
              <div>{item.sku ?? "-"}</div>
              <div>{item.unit}</div>
              <div>{item.gst_rate_percent}%</div>
              <div className="mono">{formatINRFromPaise(Number(item.price_paise))}</div>
              <div>{item.stock_qty}</div>
              <div className="page-actions">
                <button
                  className="secondary"
                  onClick={() => {
                    setEditId(item.id);
                    setForm({
                      name: item.name,
                      sku: item.sku ?? "",
                      unit: item.unit,
                      gst_rate_percent: Number(item.gst_rate_percent),
                      price_rupees: Number(item.price_paise) / 100,
                      stock_qty: Number(item.stock_qty)
                    });
                  }}
                >
                  Edit
                </button>
                <button
                  className="danger"
                  onClick={async () => {
                    await request(`/items/${item.id}`, { method: "DELETE" });
                    await refresh();
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
