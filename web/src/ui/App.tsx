import { Link, NavLink, Route, Routes } from "react-router-dom";
import { AdminDashboardPage } from "./pages/admin/AdminDashboardPage";
import { AdminUsersPage } from "./pages/admin/AdminUsersPage";
import { AttemptsPage } from "./pages/admin/AttemptsPage";
import { MandatesPage } from "./pages/admin/MandatesPage";
import { StaffPage } from "./pages/admin/StaffPage";
import { UserDashboardPage } from "./pages/user/UserDashboardPage";
import { AutopayPage } from "./pages/user/AutopayPage";
import { LoansPage } from "./pages/user/LoansPage";
import { LoanLedgerPage } from "./pages/user/LoanLedgerPage";
import { PartiesPage } from "./pages/user/PartiesPage";
import { RemindersPage } from "./pages/user/RemindersPage";
import { ReportsPage } from "./pages/user/ReportsPage";
import { BusinessesPage } from "./pages/user/BusinessesPage";
import { InventoryPage } from "./pages/user/InventoryPage";
import { InvoicesPage } from "./pages/user/InvoicesPage";
import { AuthBar } from "./components/AuthBar";
import { LoginPage } from "./pages/LoginPage";
import { useAuth, useCan } from "./state/auth";

function AdminOnly() {
  return <div className="card">This section is for admins.</div>;
}

export default function App() {
  const { session, ready } = useAuth();
  const can = useCan();

  if (!ready) return <div className="content">Loading…</div>;
  if (!session) return <LoginPage />;

  const admin = session.user.role === "admin";

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <Link to="/">FinanceApp</Link>
          <span className="badge">{session.user.businessName ?? "books"}</span>
        </div>
        <AuthBar />
      </header>

      <div className="app-body">
        <aside className="sidebar">
          <div className="nav-section">
            <div className="nav-title">Books</div>
            <NavLink to="/" end>
              Dashboard
            </NavLink>
            {can("parties") ? <NavLink to="/parties">Parties</NavLink> : null}
            {can("loans") ? <NavLink to="/loans">Loans</NavLink> : null}
            {can("autopay") ? <NavLink to="/autopay">Autopay</NavLink> : null}
            {can("reminders") ? <NavLink to="/reminders">Reminders</NavLink> : null}
            {can("reports") ? <NavLink to="/reports">Reports</NavLink> : null}
            {can("businesses") ? <NavLink to="/businesses">Businesses</NavLink> : null}
            {can("inventory") ? <NavLink to="/inventory">Inventory</NavLink> : null}
            {can("invoices") ? <NavLink to="/invoices">Invoices</NavLink> : null}
          </div>
          {admin ? (
            <div className="nav-section">
              <div className="nav-title">Admin</div>
              <NavLink to="/admin" end>
                Dashboard
              </NavLink>
              <NavLink to="/admin/users">Users</NavLink>
              <NavLink to="/admin/staff">Staff</NavLink>
              <NavLink to="/admin/mandates">Mandates</NavLink>
              <NavLink to="/admin/attempts">Payment attempts</NavLink>
            </div>
          ) : null}
        </aside>

        <main className="content" key={session.user.businessId ?? "books"}>
          <Routes>
            <Route path="/" element={<UserDashboardPage />} />
            <Route path="/parties" element={<PartiesPage />} />
            <Route path="/autopay" element={<AutopayPage />} />
            <Route path="/loans" element={<LoansPage />} />
            <Route path="/loans/:loanId/ledger" element={<LoanLedgerPage />} />
            <Route path="/reminders" element={<RemindersPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/businesses" element={<BusinessesPage />} />
            <Route path="/inventory" element={<InventoryPage />} />
            <Route path="/invoices" element={<InvoicesPage />} />
            <Route path="/admin" element={admin ? <AdminDashboardPage /> : <AdminOnly />} />
            <Route path="/admin/users" element={admin ? <AdminUsersPage /> : <AdminOnly />} />
            <Route path="/admin/staff" element={admin ? <StaffPage /> : <AdminOnly />} />
            <Route path="/admin/mandates" element={admin ? <MandatesPage /> : <AdminOnly />} />
            <Route path="/admin/attempts" element={admin ? <AttemptsPage /> : <AdminOnly />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
