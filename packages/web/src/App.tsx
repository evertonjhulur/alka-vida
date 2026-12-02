import { useEffect, useState, type ReactNode } from 'react';
import {
  HashRouter, Link, Routes, Route, NavLink, Navigate, useNavigate, useLocation,
} from 'react-router-dom';
import { api, drives, seesMoney, getSession, setSession as keepSession, takeReturnPath, type Session, type Role } from './lib/api';

import Login from './pages/Login';
import PublicSite, { SITE_PATHS } from './site/Site';
import Dashboard from './pages/Dashboard';
import Customers from './pages/Customers';
import PortalInvites from './pages/PortalInvites';
import CustomerImport from './pages/CustomerImport';
import NewOrder from './pages/NewOrder';
import Orders from './pages/Orders';
import Recurring from './pages/Recurring';
import DeliverySheets from './pages/DeliverySheets';
import RouteDetail from './pages/RouteDetail';
import Settlement from './pages/Settlement';
import SheetEntry from './pages/SheetEntry';
import StartFresh from './pages/StartFresh';
import ProductImport from './pages/ProductImport';
import Invoices from './pages/Invoices';
import InvoiceDetail from './pages/InvoiceDetail';
import Reports from './pages/Reports';
import DriverRoute from './pages/DriverRoute';
import DriverStop from './pages/DriverStop';
import Portal, { PortalInvoice } from './pages/Portal';
import { PortalOrderDetail, PortalStandingDetail } from './pages/PortalOrders';
import { ensureWorker } from './lib/push';
import RawMaterials from './pages/RawMaterials';
import Suppliers from './pages/Suppliers';
import Pricing from './pages/Pricing';
import Bom from './pages/Bom';
import Payments from './pages/Payments';
import ErrorBoundary from './components/ErrorBoundary';
import StaleServerNotice from './components/StaleServerNotice';
import IdleSignOut from './components/IdleSignOut';
import TopBar from './components/TopBar';
import SectionTabs, { BackToSettings, type Tab } from './components/SectionTabs';
import SettingsHub from './pages/SettingsHub';
import { DialogHost } from './components/Dialog';
import PurchaseOrders from './pages/PurchaseOrders';
import Production from './pages/Production';
import Stock from './pages/Stock';
import StockCount from './pages/StockCount';
import BottlePool from './pages/BottlePool';
import OpeningBottlesUpload from './pages/OpeningBottlesUpload';
import Users from './pages/Users';
import MyAccount from './pages/MyAccount';
import Register from './pages/Register';
import ConfirmEmail from './pages/ConfirmEmail';
import LinkAccount from './pages/LinkAccount';
import SetPassword from './pages/SetPassword';
import Decisions from './pages/Decisions';
import Zones from './pages/Zones';
import Employees from './pages/Employees';
import EmployeeRecord from './pages/EmployeeRecord';
import CustomerRecord from './pages/CustomerRecord';
import Quotes from './pages/Quotes';
import QuoteAccept from './pages/QuoteAccept';
import CreditNotes from './pages/CreditNotes';
import AutoEmails from './pages/AutoEmails';
import AuditLog from './pages/AuditLog';
import NotificationSettings from './pages/NotificationSettings';
import Messages from './pages/Messages';
import Reminders from './pages/Reminders';
import ReminderHistory from './pages/ReminderHistory';
import SendEmail from './pages/SendEmail';
import MoneySettings from './pages/MoneySettings';
import DriverCollection from './pages/DriverCollection';

interface NavItem {
  to: string;
  label: string;
  roles: Role[];
  /** Hidden from a portal login with Orders-only access (2 Dec 2026). */
  money?: boolean;
  /** The menu section it sits under: Sales, Deliveries, Money... */
  section?: string;
  /**
   * Where it sits in the office menu, if not in the list. 'action' is the
   * button under the brand (New order: the thing the office does most);
   * 'account' sits with Sign out (My password belongs to the person, not
   * to any part of the business). Drivers' and customers' short tab strips
   * show every item as a tab regardless.
   */
  placement?: 'action' | 'account' | 'decide';
  /** Other addresses that belong to this item (its tabs), which keep it lit. */
  also?: string[];
  /** Which pending count, if any, puts a badge on this item. */
  badge?: 'decisions' | 'quotes' | 'rounds';
  /** Also shown to office/admin logins ticked "Can also drive" (18 Nov 2026). */
  drivers?: boolean;
}

/** A section that prints a rule instead of a heading. */
const RULE = '—';
/** The pages the Settings hub leads to; Settings stays lit on all of them. */
const SETTINGS_PAGES = ['/settings/', '/pricing', '/products/', '/zones', '/auto-emails', '/employees', '/users'];

interface PendingCounts {
  applications: number; approvals: number; acceptedQuotes?: number; newOrders?: number;
  /** Delivery orders with no round, and sign-ups with no zone (25 Nov 2026). */
  noRound?: number;
}

/**
 * Navigation mirrors the Section 10 permission table exactly.
 *
 * Grouped by the job being done (UX review, 28 Sep 2026), not by table:
 * seven sections instead of one list of twenty-four. Order within a section
 * is how often the office reaches for it.
 */
const NAV: NavItem[] = [
  { to: '/orders/new', label: 'New order', roles: ['admin', 'user'], placement: 'action' },
  // Approvals and account requests in one list. On a desktop the top bar's
  // "Needs a decision" button leads here; on a phone it heads the menu.
  { to: '/decisions', label: 'Needs a decision', roles: ['admin', 'user'], placement: 'decide', badge: 'decisions' },

  { to: '/', label: 'Today', roles: ['admin', 'user'] },

  /*
   * The shorter menu (UX review, 10-11 Oct 2026): 13 links instead of 23.
   * Screens that belong together are tabs on one page (option A in the
   * mockups); each tab keeps its own address, so old links still land, and
   * `also` keeps the menu item lit on every one of them.
   */
  { to: '/orders', label: 'Orders', roles: ['admin', 'user'], section: 'Sales', also: ['/recurring', '/quotes'], badge: 'quotes' },
  { to: '/customers', label: 'Customers', roles: ['admin', 'user'], section: 'Sales', also: ['/messages', '/portal-invites'] },

  { to: '/delivery', label: 'Delivery rounds', roles: ['admin', 'user'], section: 'Deliveries', badge: 'rounds' },
  { to: '/reminders', label: "Tomorrow's reminders", roles: ['admin', 'user'], section: 'Deliveries' },
  // Drivers, and office/admin logins ticked "Can also drive" (18 Nov 2026).
  { to: '/route', label: 'My route', roles: ['driver'], drivers: true, section: 'Deliveries' },

  { to: '/invoices', label: 'Invoices', roles: ['admin', 'user'], section: 'Money', also: ['/credit-notes'] },
  { to: '/payments', label: 'Payments', roles: ['admin', 'user'], section: 'Money' },

  { to: '/production', label: 'Production', roles: ['admin', 'user'], section: 'Stock' },
  { to: '/stock', label: 'Stock', roles: ['admin', 'user'], section: 'Stock', also: ['/stock-count', '/bottle-pool'] },
  { to: '/purchase-orders', label: 'Purchasing', roles: ['admin', 'user'], section: 'Stock', also: ['/suppliers', '/materials'] },

  // Below a rule rather than under a heading: one link each.
  { to: '/reports', label: 'Reports', roles: ['admin', 'user'], section: RULE },
  // Set up once, changed rarely: one page of cards (pages/SettingsHub.tsx).
  { to: '/settings', label: 'Settings', roles: ['admin', 'user'], section: RULE, also: SETTINGS_PAGES },

  // The portal, as separate modules rather than tabs inside one screen.
  { to: '/portal/home', label: 'Home', roles: ['customer'] },
  { to: '/portal/order', label: 'Place an order', roles: ['customer'] },
  // Order History: orders and standing orders in one place (15 Oct 2026).
  { to: '/portal/orders', label: 'Order History', roles: ['customer'], also: ['/portal/standing', '/portal/repeats'] },
  { to: '/portal/account', label: 'Statements & invoices', roles: ['customer'], also: ['/portal/invoices'], money: true },
  { to: '/portal/quotes', label: 'Quotes', roles: ['customer'], money: true },
  { to: '/portal/profile', label: 'My profile', roles: ['customer'] },

  // Everybody's own password; with Sign out, not in any section.
  { to: '/my-account', label: 'My account & notifications', roles: ['admin', 'user', 'driver'], placement: 'account' },
];

/** Tabs on the pages that bring several screens under one menu item. */
const ORDERS: Tab[] = [['/orders', 'Orders'], ['/recurring', 'Standing orders'], ['/quotes', 'Quotes']];
const CUSTOMERS: Tab[] = [['/customers', 'Customers'], ['/messages', 'Messages & news']];
/** Administrators also see Online invitations (30 Nov 2026). */
const CUSTOMERS_ADMIN: Tab[] = [...CUSTOMERS, ['/portal-invites', 'Online invitations']];
const INVOICES: Tab[] = [['/invoices', 'Invoices'], ['/credit-notes', 'Credit notes']];
const STOCK: Tab[] = [['/stock', 'Stock levels'], ['/stock-count', 'Count'], ['/bottle-pool', 'Bottle pool']];
const PURCHASING: Tab[] = [['/purchase-orders', 'Purchase orders'], ['/suppliers', 'Suppliers'], ['/materials', 'Raw materials']];
/** Who to remind now, and who was reminded when, by whom (30 Nov 2026). */
const REMINDERS: Tab[] = [['/reminders', 'To send'], ['/reminders/history', 'History']];
const PEOPLE: Tab[] = [['/employees', 'Employees'], ['/users', 'Logins']];

/**
 * Whether a menu link lights up only on its own address.
 *
 * By default a link is also active on every address beneath it, which is what
 * keeps Customers lit on a customer's record. But /orders/new sits beneath
 * /orders AND is its own menu item, so on New order both were lit. A link is
 * exact when another menu item lives beneath it.
 */
function exactMatch(to: string): boolean {
  return to === '/' || NAV.some((o) => o.to !== to && o.to.startsWith(`${to}/`));
}

function Shell({ session }: { session: Session }) {
  const navigate = useNavigate();
  const items = NAV.filter((n) => n.roles.includes(session.role) || (n.drivers && drives(session)))
    .filter((n) => !n.money || seesMoney(session))
    // A driver login's menu stays as it was: no section heading over My route.
    .map((n) => (session.role === 'driver' && n.section ? { ...n, section: undefined } : n));
  const listed = items.filter((n) => !n.placement);
  const actions = items.filter((n) => n.placement === 'action');
  const account = items.filter((n) => n.placement === 'account');
  const decide = items.filter((n) => n.placement === 'decide');
  const { pathname } = useLocation();

  /**
   * What is waiting for somebody, shown as a count beside the module.
   *
   * Re-read on every navigation, so approving the last request clears the
   * badge without a refresh. Only the office sees these; a driver or a
   * customer has no module to badge.
   */
  const [pending, setPending] = useState<PendingCounts>({ applications: 0, approvals: 0 });
  const office = session.role === 'admin' || session.role === 'user';

  /** The phone menu. Closes on navigation, so a tap never leaves it covering. */
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [pathname]);

  // The push worker, so a device that turned notifications on keeps getting them.
  useEffect(() => { if (session.role !== 'customer') void ensureWorker(); }, [session.role]);

  useEffect(() => {
    if (!office) return;
    const read = () => api.get<PendingCounts>('/api/pending-counts').then(setPending).catch(() => {});
    void read();
    // Every minute too, so a new online order shows without moving screen (15 Oct 2026).
    const t = setInterval(() => { if (document.visibilityState === 'visible') void read(); }, 60_000);
    return () => clearInterval(t);
  }, [office, pathname]);

  const signOut = () => { api.logout().finally(() => { navigate('/login'); location.reload(); }); };

  const waiting = pending.applications + pending.approvals;
  /** Accepted quotes waiting to become orders, on the Quotes tab. */
  const tabBadges: Record<string, number> = { '/quotes': pending.acceptedQuotes ?? 0 };
  const badgeFor = (n: NavItem) => {
    if (n.badge === 'decisions' && waiting > 0) {
      return <span className="nav-badge" title={`${waiting} waiting for you`}>{waiting}</span>;
    }
    // Delivery orders with no round (25 Nov 2026): a quiet count, gone once they are placed.
    const nr = pending.noRound ?? 0;
    if (n.badge === 'rounds' && nr > 0) {
      return <span className="nav-badge quiet" title={`${nr} delivery order${nr === 1 ? '' : 's'} or new customer${nr === 1 ? '' : 's'} with no round or zone: see Today`}>{nr}</span>;
    }
    // New online orders nobody has looked at (15 Oct 2026), before accepted quotes.
    const fresh = pending.newOrders ?? 0;
    if (n.badge === 'quotes' && fresh > 0) {
      return <span className="nav-badge" title={`${fresh} new online order${fresh === 1 ? '' : 's'}`}>{fresh}</span>;
    }
    const q = pending.acceptedQuotes ?? 0;
    if (n.badge === 'quotes' && q > 0) {
      return <span className="nav-badge" title={`${q} accepted, waiting to become orders`}>{q}</span>;
    }
    return null;
  };

  /*
   * A driver or a customer has a handful of destinations, so on a phone they
   * get them all as a strip they can tap straight away. The office has
   * twenty-odd, which only fits behind a menu button.
   *
   * The old layout stacked the whole sidebar above the content on a narrow
   * screen: brand, name, role, every link and a Sign out button. On a
   * driver's phone that was half the screen given to navigation they did not
   * need, with the actual stop pushed below the fold.
   */
  const compactNav = items.length <= 5 || session.role === 'customer';

  /** The grouped list, shared by the desktop sidebar and the phone drawer. */
  const groupedLinks = (withActions: boolean, withNewOrder = withActions) => (
    <>
      {withNewOrder && actions.map((n) => (
        <NavLink key={n.to} to={n.to} end={exactMatch(n.to)} className="nav-action">
          + {n.label}
        </NavLink>
      ))}
      {withActions && decide.map((n) => (
        <NavLink key={n.to} to={n.to} end className="nav-decide">
          {n.label}{badgeFor(n)}
        </NavLink>
      ))}
      {listed.map((n, i) => (
        <div key={n.to}>
          {/* Print a heading the first time a section appears. */}
          {n.section && n.section !== listed[i - 1]?.section && (
            n.section === RULE
              ? <div className="nav-rule" role="separator" />
              : <div className="nav-section">{n.section}</div>
          )}
          <NavLink to={n.to} end={exactMatch(n.to)}
                   className={({ isActive }) => (isActive || n.also?.some((a) => pathname.startsWith(a)) ? 'active' : '')}>
            {n.label}{badgeFor(n)}
          </NavLink>
        </div>
      ))}
    </>
  );

  const accountLinks = () => account.map((n) => (
    <NavLink key={n.to} to={n.to} end={exactMatch(n.to)} className="nav-account">
      {n.label}
    </NavLink>
  ));

  return (
    <div className="app">
      {/* Phone only. The desktop sidebar below is untouched. */}
      <header className="topbar">
        <div className="topbar-main">
          <span className="topbar-brand">Alka Vida</span>
          {!compactNav && (
            <button className="topbar-menu" aria-expanded={menuOpen}
                    onClick={() => setMenuOpen(!menuOpen)}>
              {menuOpen ? 'Close' : 'Menu'}
              {!menuOpen && waiting > 0 && (
                <span className="nav-badge">{waiting}</span>
              )}
            </button>
          )}
          {compactNav && (
            <button className="topbar-signout" onClick={signOut}>Sign out</button>
          )}
        </div>

        {compactNav && (
          <nav className={`topbar-tabs${items.length > 5 ? ' many' : ''}`}>
            {items.map((n) => (
              <NavLink key={n.to} to={n.to} end={exactMatch(n.to)}
                       className={({ isActive }) => (isActive || n.also?.some((a) => pathname.startsWith(a)) ? 'active' : '')}>
                {n.label}{badgeFor(n)}
              </NavLink>
            ))}
          </nav>
        )}

        {!compactNav && menuOpen && (
          <nav className="topbar-drawer" onClick={() => setMenuOpen(false)}>
            {groupedLinks(true)}
            <div className="signout">
              {accountLinks()}
              <button className="secondary" onClick={signOut}>Sign out</button>
            </div>
          </nav>
        )}
      </header>

      {/* Desktop. New order, search, what is waiting and the person's own
          account live in the top bar beside it, so the sidebar is only the
          way round the business. */}
      <aside className="sidebar">
        <div className="brand">Alka Vida</div>
        {/* New order is the office's most frequent job, so it heads the menu
            as well as sitting under "+ New" in the top bar. */}
        <nav aria-label="Main menu">{groupedLinks(false, true)}</nav>
      </aside>

      <div className="content-col">
      <TopBar session={session} pending={pending} onSignOut={signOut} />
      <main className="main">
        <StaleServerNotice />
        <IdleSignOut session={session} />
        <ErrorBoundary>
        <Routes>
          <Route path="/" element={<HomeFor session={session} />} />
          <Route path="/orders/new" element={<Keyed><NewOrder /></Keyed>} />
          <Route path="/orders" element={<><SectionTabs tabs={ORDERS} badges={tabBadges} /><Orders /></>} />
          <Route path="/recurring" element={<><SectionTabs tabs={ORDERS} badges={tabBadges} /><Recurring /></>} />
          <Route path="/customers" element={<><SectionTabs tabs={session.role === 'admin' ? CUSTOMERS_ADMIN : CUSTOMERS} /><Keyed><Customers session={session} /></Keyed></>} />
          <Route path="/customers/import" element={<CustomerImport />} />
          <Route path="/customers/:customerId" element={<CustomerRecord session={session} />} />
          <Route path="/pricing" element={<><BackToSettings /><Pricing session={session} /></>} />
          <Route path="/products/:productId/bom" element={<Bom />} />
          <Route path="/delivery" element={<DeliverySheets />} />
          <Route path="/delivery/:sheetId" element={<RouteDetail session={session} />} />
          <Route path="/delivery/:sheetId/settlement" element={<Settlement session={session} />} />
          <Route path="/delivery/:sheetId/enter" element={<SheetEntry />} />
          <Route path="/invoices" element={<><SectionTabs tabs={INVOICES} /><Invoices /></>} />
          <Route path="/quotes" element={<><SectionTabs tabs={ORDERS} badges={tabBadges} /><Quotes /></>} />
          <Route path="/quotes/:quoteId" element={<Quotes />} />
          <Route path="/quotes/:quoteId/:mode" element={<Quotes />} />
          <Route path="/credit-notes" element={<><SectionTabs tabs={INVOICES} /><Keyed><CreditNotes session={session} /></Keyed></>} />
          <Route path="/auto-emails" element={<><BackToSettings /><AutoEmails session={session} /></>} />
          <Route path="/settings" element={<SettingsHub session={session} pending={pending} />} />
          <Route path="/settings/money" element={<><BackToSettings /><MoneySettings session={session} /></>} />
          <Route path="/settings/audit-log" element={<><BackToSettings /><AuditLog session={session} /></>} />
          <Route path="/settings/start-fresh" element={<StartFresh session={session} />} />
          <Route path="/products/import" element={<ProductImport />} />
          <Route path="/settings/notifications" element={<><BackToSettings /><NotificationSettings session={session} /></>} />
          <Route path="/messages" element={<><SectionTabs tabs={session.role === 'admin' ? CUSTOMERS_ADMIN : CUSTOMERS} /><Messages session={session} /></>} />
          <Route path="/portal-invites" element={<><SectionTabs tabs={CUSTOMERS_ADMIN} /><PortalInvites session={session} /></>} />
          <Route path="/reminders" element={<><SectionTabs tabs={REMINDERS} /><Reminders /></>} />
          <Route path="/reminders/history" element={<><SectionTabs tabs={REMINDERS} /><ReminderHistory /></>} />
          <Route path="/send" element={<SendEmail />} />
          <Route path="/payments" element={<Payments />} />
          <Route path="/invoices/:invoiceId" element={<InvoiceDetail session={session} />} />
          {/* Statements are on the customer page, and Statement… on Invoices
              (UX review, 11 Oct 2026); an old link lands on Invoices. */}
          <Route path="/statement" element={<Navigate to="/invoices" replace />} />
          <Route path="/decisions" element={<Decisions session={session} />} />
          {/* The two screens it replaced; old links and bookmarks still land. */}
          <Route path="/approvals" element={<Navigate to="/decisions" replace />} />
          <Route path="/applications" element={<Navigate to="/decisions?show=accounts" replace />} />
          <Route path="/materials" element={<><SectionTabs tabs={PURCHASING} /><RawMaterials session={session} /></>} />
          <Route path="/suppliers" element={<><SectionTabs tabs={PURCHASING} /><Suppliers /></>} />
          <Route path="/purchase-orders" element={<><SectionTabs tabs={PURCHASING} /><PurchaseOrders /></>} />
          <Route path="/production" element={<Production />} />
          <Route path="/stock" element={<><SectionTabs tabs={STOCK} /><Stock /></>} />
          <Route path="/stock-count" element={<><SectionTabs tabs={STOCK} /><StockCount session={session} /></>} />
          <Route path="/bottle-pool" element={<><SectionTabs tabs={STOCK} /><BottlePool session={session} /></>} />
          <Route path="/bottle-pool/opening" element={<><SectionTabs tabs={STOCK} /><OpeningBottlesUpload /></>} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/route" element={<DriverRoute session={session} />} />
          <Route path="/route/stop/:stopId" element={<DriverStop />} />
          <Route path="/route/collection/:collectionId" element={<DriverCollection />} />
          {/* Four modules, one screen behind them. */}
          <Route path="/portal" element={<Navigate to="/portal/home" replace />} />
          <Route path="/portal/invoices/:invoiceId" element={<PortalInvoice />} />
          <Route path="/portal/orders/:orderId" element={<PortalOrderDetail />} />
          <Route path="/portal/standing/:scheduleId" element={<PortalStandingDetail />} />
          <Route path="/portal/:tab" element={<Portal session={session} />} />
          <Route path="/users" element={<><BackToSettings />{session.role === 'admin' && <SectionTabs tabs={PEOPLE} />}<Users session={session} /></>} />
          <Route path="/zones" element={<><BackToSettings /><Zones session={session} /></>} />
          <Route path="/employees" element={<><BackToSettings />{session.role === 'admin' && <SectionTabs tabs={PEOPLE} />}<Employees session={session} /></>} />
          <Route path="/employees/:employeeId" element={<EmployeeRecord session={session} />} />
          <Route path="/my-account" element={<MyAccount session={session} />} />
          {/* Signing in from #/login lands on the start, not on "not found". */}
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/sign-in" element={<Navigate to="/" replace />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        </ErrorBoundary>
      </main>
      </div>
    </div>
  );
}

/**
 * Remounts a screen when only its query string changes. "+ New > Counter
 * sale" while already on New order changes ?mode= but not the path, and the
 * screen reads its starting state once; the key makes it start again.
 */
function Keyed({ children }: { children: ReactNode }) {
  const { search } = useLocation();
  return <div key={search} style={{ display: 'contents' }}>{children}</div>;
}

/** An address that is not a page (tester's findings, 10 Oct 2026, point 11). */
function NotFound() {
  const { pathname } = useLocation();
  return (
    <div className="panel not-found">
      <h1>Page not found</h1>
      <p>There is no page at <code>{pathname}</code>. The link may be old, or mistyped.</p>
      <Link to="/" className="button-link">Go to the start</Link>
    </div>
  );
}

/** Each role lands on the screen that matches their job. */
function HomeFor({ session }: { session: Session }) {
  if (session.role === 'driver') return <Navigate to="/route" replace />;
  if (session.role === 'customer') return <Navigate to="/portal" replace />;
  return <Dashboard session={session} />;
}

/**
 * The two screens that belong to nobody: asking for an account, and choosing
 * a password from an invitation.
 *
 * They must render whether or not somebody is signed in. An invitation link
 * lands in a browser that may well already hold a session - the office
 * checking a link before sending it, or a customer opening it on the machine
 * where somebody else is signed in - and routing them to a dashboard instead
 * would strand them with no obvious way to the page the link was for.
 */
const PUBLIC_ROUTES = ['/register', '/set-password', '/confirm-email', '/link-account'];

/**
 * Chooses between the signed-in app and the pages that belong to nobody.
 *
 * The current path comes from useLocation, NOT from reading window.location
 * and listening for hashchange. React Router drives a HashRouter through the
 * History API, and pushState does not fire hashchange - so a flag maintained
 * that way sticks on whatever it was when the page first loaded. It did:
 * after setting a password from an invitation, signing in succeeded, the
 * session was stored, and the app carried on showing the login form until the
 * page was reloaded by hand. Which is precisely the moment a new customer
 * meets this screen for the first time.
 */
function Routed({
  session, onSignedIn,
}: { session: Session | null; onSignedIn: (s: Session) => void }) {
  const { pathname } = useLocation();

  // A quotation's accept link opens the same page whether or not anybody is
  // signed in on this browser.
  const isPublic = PUBLIC_ROUTES.includes(pathname) || pathname.startsWith('/quote/');
  // The website at alkavidaja.com (21 Oct 2026): its pages are for everybody,
  // signed in or not - except "/", which is the website's home page for a
  // visitor and the app's start for somebody signed in.
  const isSite = SITE_PATHS.includes(pathname) && !(session && pathname === '/');
  if (session && !isPublic && !isSite) return <Shell session={session} />;

  return (
    <Routes>
      {SITE_PATHS.map((p) => (
        <Route key={p} path={p} element={<PublicSite session={session} onSignedIn={onSignedIn} />} />
      ))}
      <Route path="/quote/:token" element={<QuoteAccept />} />
      <Route path="/register" element={<Register onSignedIn={onSignedIn} />} />
      <Route path="/confirm-email" element={<ConfirmEmail />} />
      <Route path="/link-account" element={<LinkAccount onSignedIn={onSignedIn} />} />
      <Route path="/set-password" element={<SetPassword />} />
      {/* Any other address: the sign-in page, which after a session ran out
          takes them back to where they were. */}
      <Route path="*" element={<Login onSignedIn={onSignedIn} />} />
    </Routes>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(getSession());

  // "Can also drive" can be ticked or unticked while someone is signed in
  // (18 Nov 2026): ask the server, so My route appears or goes without
  // signing in again. Keyed on the person, so it runs once per sign-in.
  const sessionId = session?.id;
  useEffect(() => {
    if (!sessionId) return;
    api.get<Session | null>('/api/auth/me').then((me) => {
      if (!me || me.id !== sessionId) return;
      setSession((s) => {
        if (!s) return s;
        // A portal login's account and access come from the server too
        // (sub-accounts, 2 Dec 2026), so a change shows without signing in again.
        const same = !!s.canDrive === !!me.canDrive && s.customerId === me.customerId
          && s.accessLevel === me.accessLevel && !!s.isMain === !!me.isMain
          && s.accountCount === me.accountCount && s.accountType === me.accountType;
        if (same) return s;
        const next = { ...s, canDrive: !!me.canDrive, customerId: me.customerId, accessLevel: me.accessLevel,
          isMain: me.isMain, accountCount: me.accountCount, accountType: me.accountType };
        keepSession(next);
        return next;
      });
    }).catch(() => {});
  }, [sessionId]);

  useEffect(() => {
    const onStorage = () => setSession(getSession());
    // The session ran out on the server (lib/api.ts): show the sign-in page.
    const onSignedOut = () => setSession(null);
    window.addEventListener('storage', onStorage);
    window.addEventListener('alkavida:signed-out', onSignedOut);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('alkavida:signed-out', onSignedOut);
    };
  }, []);

  /** Signed in again after the session ran out: back to the page they were on (point 12). */
  const onSignedIn = (s: Session) => {
    const back = takeReturnPath();
    setSession(s);
    if (back) window.location.hash = back;
  };

  return (
    <HashRouter>
      {/* Always mounted, signed in or not, so no question ever falls back to
          the browser's own confirm() or prompt() (point 14). */}
      <DialogHost />
      <Routed session={session} onSignedIn={onSignedIn} />
    </HashRouter>
  );
}
