# Handoff

State of the Alka Vida rebuild. Read `README.md` first for what the system
does and the rules behind it; this file covers where things stand, what is
left, and what will bite you.

Last updated after Everton's round of 10 Oct 2026 (7 points: rounds filter, driver payments,
collection stops, truck loading and returns, invoice footer, card payments off, email wording)
and Justin's testing findings the same day (reminders, tablet layout, sign-up address, logo,
security), then the UX review build of 11 Oct 2026 (shorter pinned menu with tabs, Statement…
dialog, tidy-ups, customer Details in four parts), then the New sale screen of 11 Oct 2026
(one screen, product then size, payment at the end, credit used first) and the lists round (status
drop-downs, sort by heading, batch actions), then messages to customers chosen by name and the customer page redesign with payment numbers
(12 Oct 2026), then Everton's round of 15 Oct 2026 (order statuses, oldest-first driver money,
dated stock counts applied on save, portal Order History, audit log, multi-select status
filters, counter-sale receipts), then bottled brands and the customer upload from QuickBooks (16 Oct 2026). See the last entries at the end.

---

## Where it stands

Working and verified end to end, in the browser as well as in tests:

| Area | State |
|---|---|
| Order → delivery → invoice → settlement | Complete. All 8 Section 12 scenarios pass. |
| Corrections (reversal, reassignment, invoice edit, credit notes) | Complete. |
| Stop corrections raised by the office | Complete — routed to an admin for approval (migration 005). |
| Customer ledger & statement | Complete. CSV export, and a real PDF for both the invoice and the statement. The statement carries an age analysis the screen does not. |
| Company logo on documents | Optional file beside the launcher (`Alka Vida logo.png`), deliberately NOT in git. Absent, documents fall back to the wordmark in type. |
| Invoice PDF + emailing | Complete (`documents.ts`, pdfkit). Mail account set in the settings file. |
| Approval queue (discounts / credit notes) | Complete. |
| Customers | Create, edit, merge. |
| Orders | Create, list, edit (pending only), cancel. |
| Counter sales | Own fulfilment type, distinct from pickup (migration 006). |
| Products & pricing | Products, price lists, full rate-card grid. |
| Bills of material | Screen at `/products/:productId/bom`. |
| Suppliers & raw materials | Create/edit, supplier links, volume price breaks. Full material edit, and delete-or-withdraw (migration 010). |
| Material categories & sizes | Managed by an admin on the raw materials screen — add, rename, retire. No longer a list in the code. |
| Purchase orders | Raise (auto-priced), receive into FIFO batches. |
| Production | BOM explosion, feasibility check, FIFO consumption. |
| Stock | Finished goods, movement ledger, physical counts + reconcile. |
| 5-gallon bottle pool | Full cycle incl. washing, holdings, movement history. |
| Standing orders | Complete. Schedule per series; occurrences raised automatically on open and hourly. |
| Route composition & assignment | `routing.ts` — who owns a round, which orders, in what order. |
| Payments screen | Record, reverse, reassign from one place. |
| Auth & roles | 4 roles, enforced at route AND service layer. Per-install signing key. |
| User administration | Logins screen (admin): search, add, edit, set role (a `user` can be promoted to `admin` in the Edit row), reset password, withdraw access. My password for everyone. `active` checked on EVERY request, so withdrawing bites at once (migration 012). |
| Invitations | An invited account has an unusable password until a one-time link sets one. Only the token HASH is stored. The link is always returned on screen, because mail is usually not configured (migration 013). |
| Customer registration | Public request form, Corporate or Individual. Creates an APPLICATION, never an account. The office approves and sets tier, zone and terms (migration 013). |
| Dashboard | Rebuilt around "what needs me today?" — four figures, round progress, money owed sorted by how LATE rather than how large, and a needs-a-decision list. One `/api/dashboard` call. |
| Customer portal | Four modules: place an order, my orders, standing orders, statements & invoices. Ordering, repeat orders, and cancelling what has not gone out. |
| Delivery zones | Managed list, not free text. Rename carries customers and open sheets across (migration 014). |
| Addresses | Line 1, line 2, town, parish. Composed into `delivery_address`, which stays what the stop and the invoice PDF read (migration 014). |
| Employees & labour cost | Who works here, paid by the hour or by the trip, and the hours/trips recorded against them. Payroll totals for any date range. **Add from logins** creates a record per existing login — title from the role (`admin`→Manager, `user`→Employee, `driver`→Driver), rate left blank — and is safe to press twice. **Deliberately not wired into costing** (migration 015). A person is managed on their own record at `/employees/:id` — details, rate, and their own work history. |

**Tests: 585 passing** (16 Oct 2026) — 68 pure domain (`packages/shared`), 508 API, 9 web (`packages/web/test`)
(`packages/api`, against real PostgreSQL via PGlite).

```bash
npm test
```

---

## Layout

```
packages/
  shared/   pure domain logic - money, GCT, FIFO, allocation. No I/O.
  api/      schema, services, HTTP API, tests
  web/      React app for all three audiences
```

**API services** (`packages/api/src/services/`): approvals, audits, bottles,
catalog, core, collections, counter, customers, delivery, documents, inventory, invoices,
invitations, ledger, orders, payments, pricing, quotations, recurring,
registration, reports, routing, settlement, trucks, users, zones.

`packages/api/src/lib/`: `auth.ts`, `settings.ts`.

**Migrations** — read the header comment of each; they explain the bug or
decision behind them:

| | |
|---|---|
| 001 | initial schema |
| 002 | per-install settings + per-install token signing key |
| 003 | route assignment (`started_at` rather than a third status) |
| 004 | business date — "today" means today in Jamaica, not UTC |
| 005 | office-raised stop corrections, admin-approved |
| 006 | counter sale as its own fulfilment type |
| 007 | customer name on the invoice ledger; stop calling invoices overdue a day early |
| 008 | `business_date(ts)` applied where 004 missed |
| 009 | standing orders — pause/end, and the unique index that stops an occurrence being raised twice |
| 010 | material categories and sizes become data the office manages; withdrawing a material from use |
| 011 | `counted_at` on a stock count, so confirming can tell whether stock moved underneath it |
| 012 | user administration — `last_login_at`; `active` now honoured per request |
| 013 | invitations (token hash, one use, expiry) and customer applications |
| 014 | addresses in parts; delivery zones as a managed list |
| 015 | employees and labour |
| 016 | Everton's revision list (30 Sep) |
| 017 | the Florida team's round (1 Oct) |
| 019 | order reminders: who was reminded to order for which delivery day, and the message wording |
| 022 | 10 Oct follow-up: last-minute additions to a confirmed load, reconfirmed by the driver (`round_load_additions`, `round_load_lines.added_bottles`) |
| 021 | 10 Oct follow-up: the driver confirms the load the office logged (`round_loads.driver_confirmed_*`) |
| 020 | Everton's round of 10 Oct: payment after delivery (`after_stop_id`), truck loading and returns (`round_loads`, `round_load_lines`), collection stops (`round_collections`), stock-ledger types TruckLoad / TruckReturn / CustomerReturn, settings `document_footer` and `take_card_payments` |
| 026 | notification settings: `users.notify_orders/notify_decisions/notify_load/quiet_from/quiet_to`, `staff_notifications.knocked_at` |
| 025 | 15 Oct follow-up: `customer_orders.ready_at/ready_by_name/seen_at/review_reason`, request type SpecialDayOrder, `push_subscriptions`, `staff_notifications`, `staff_alerts_sent`, `users.decision_emails`, setting `alerts_since` |
| 028 | (withdrawn, empty) standing discount |
| 027 | bottled brands and the customer upload (16 Oct): `customer_brands`, `customers.buys_own_brand/imported_at`, `brands.active` + unique name, `invoices.is_opening_balance/opening_reference` |
| 018 | Everton's round of 7 Oct: email ticks + unsubscribe token, walk-in flag, news pictures, "Payment Only" stops and partial deliveries, empties expected, the 5-gallon bottle product flag and bottles sold, PO "Partially Received - Closed" |

---

## Not built yet

- **Quotations have full service + tests but no screen.** Low priority; the
  spec calls them optional and low-frequency.
- **The app is only reachable on this machine.** No customer can use the
  portal from off-site: `PORTAL_URL` defaults to `http://localhost:3001`, so
  an invitation link sent to a phone points at that phone. Evert intends to
  host it on a web server. On that day: set `PORTAL_URL` to the public
  address and serve over HTTPS, because customers set passwords through that
  link. The server already binds `0.0.0.0`.
- **Automatic zone assignment.** Zones and structured addresses now exist to
  support it (preset areas, or geo-tagging from the address); nothing assigns
  automatically yet.
- **Labour is not in the cost of a case.** The employees module records what
  work costs (migration 015) but NOTHING reads it: a case of water still
  costs what its materials cost, so every margin in the system reads better
  than it is. Connecting it is a deliberate future decision, not a tidy-up —
  it moves every margin at once. `labourByMonth()` is the figure that work
  will read. A test in `labour.test.ts` asserts nothing reads the table yet,
  so whoever connects it has to delete a test that says why it was not.
- **Payroll is a total, not a payment.** The screen says what is owed for a
  period; nothing pays it, deducts anything statutory, or files anything.
- **Excel export is CSV.** It opens in Excel and carries the columns an
  accountant needs, but is not a real `.xlsx`. The invoice PDF *is* real now.
- Route sequencing is the zone-template model by design — no geocoding.

---

## Gotchas that will bite you

**TypeScript runs unbuilt, via Node type-stripping.** *Erasable syntax only*:
no `enum`, no constructor parameter properties, no namespaces. Use `const`
arrays + union types (`packages/shared/src/types.ts`). Imports must carry the
real `.ts` extension.

**After changing anything in `packages/web`, rebuild:**

```bash
npm run build -w @alka/web
```

The server serves `packages/web/dist`, not the source. Forgetting this is the
easiest way to think a change "did nothing".

**Never declare a React component inside another component.** It becomes a new
component type each render, so inputs unmount and remount — fields lose focus
mid-typing and blur handlers never fire. This bit the pricing grid; the fix was
plain functions returning JSX, called as `{grid(...)}` not `<Grid/>`.

**Dates: use `business_date(ts)`, not raw timestamp arithmetic.** A `date`
column arrives as a JS `Date`; over JSON it serialises to ISO and slices
correctly, but `String(dateObj).slice(0,10)` on the server gives the *previous*
day in local time. Migrations 004 and 008 exist because this was got wrong
twice — once for columns, once for derived expressions.

**PGlite is a single connection.** Nested `db.tx()` joins the outer transaction
rather than opening a second one.

**Signing in is an httpOnly cookie (`av_session`), not a token in
localStorage** (10 Oct 2026). Every request from the web app sends
`x-alka-request: 1`; a change (POST/PUT/PATCH/DELETE) made with the cookie is
refused (403) without it or from another site. A `fetch` written outside
`lib/api.ts` must send that header too. Tests and scripts can still use
`Authorization: Bearer <token>` (read the token from the login response's
cookie). The cookie is `Secure` only over https, so http://localhost still
works.

**Check for a concurrent session before editing.** Run `git log --oneline -3`
first. Two agents editing this tree at once will conflict — it has already
happened here.

**Do NOT restart the app while Evert is testing.** Two "bugs" he reported were
in-flight requests dying on a restart done underneath him — a saved allocation
that "failed to fetch", and a screen that would not load. Ask first, or wait.

**React Router drives the HashRouter through the History API, so `hashchange`
never fires.** Anything that needs the current path must read `useLocation()`.
A flag maintained by a `hashchange` listener sticks on whatever it was at page
load: it did, and signing in after setting a password left the login form on
screen while the session sat happily in storage.

**The phone layout is one breakpoint, `max-width: 760px`.** Below it the
sidebar is replaced by `.topbar` — a strip of pills for a role with five or
fewer destinations, a Menu drawer for the office. A table marked
`phone-cards` becomes one card per row, each cell printing its column name
from `data-label`. Desktop is untouched by all of it. A table that is a
running ledger (the statement) stays a table inside `.table-scroll` instead,
because the balance column only means anything read down the page.

---

**Where a person is managed.** Evert's division, and it decides where new
screens go: a **customer** is managed in Customers, an **employee** in
Employees, and **Logins** is about access only — who may sign in and as what.
A name on a list opens the thing that manages it; do not scatter one person's
management across two screens. Employee job titles follow the login role:
`user` is an employee, `admin` a manager, `driver` a driver.

---

## Invariants that must not be broken

Load-bearing. Each corresponds to a real bug and is pinned by a named test.

1. **`invoices` has no `amount_paid` column.** Derived by the `invoice_ledger`
   view from Confirmed payments. Do not add it back.
2. **`planPayments` is the only way delivery activity becomes Payments.** Never
   add a second "detect an overpayment and split it" rule — that duplication is
   what produced phantom credit before. Since 15 Oct 2026 money the driver did
   not split goes to the oldest open invoice first: `settlement.oldestFirst`
   turns it into more allocation INPUTS before the plan, so it is still one
   plan, one loop.
3. **Marking a stop Delivered must always succeed.** No payment validation may
   be reachable from `markStop`.
4. **Amounts shown to a driver are tax-inclusive**, always.
5. **Cash variance is driver accountability only** — never touches a customer
   account, never creates a Payment.
6. **There is no "on-account credit" concept.** A payment with a blank
   `invoice_id` is just a payment.
7. **Money is integer cents everywhere.** No float money columns or arithmetic.
8. **Repricing never rewrites history.** Order lines lock their price at
   creation.
9. **A material's `quantity_on_hand` always equals the sum of its open FIFO
   layers.** A stock count works to a target, not a delta, so it repairs drift.
10. **A printed invoice and an on-screen one read from the same ledger
    figures**, so they cannot disagree.
11. **Withdrawing a material changes nothing about work already done.** Its
    stock, its FIFO cost history and every recipe it is on stay exactly as
    they were; it only stops being *offered* for new POs, recipes and usage.
    A screen that hides withdrawn materials must hide them from the picker
    only — never from the list it also uses to look a line's material up.
    Filtering the whole list is what made a withdrawn component read as
    costing zero and, on the next save, relabelled it `Water`.
12. **A portal order goes through `createPortalOrder`, never `createOrder`.**
    Order entry accepts a price per LINE, and that outranks the customer's
    tier rate by design — it is how the office overrides a rate for one order.
    The portal takes quantities, delivery-or-collection, a date and a note,
    and sets everything else itself.
13. **A customer cancels only what has not been delivered.** A delivered order
    has an invoice against it; reversing that is a credit note the office
    raises.
14. **A user is never deleted, only deactivated**, because every write ends in
    an `audit_log` row that references `users(id)`. And the system can never
    be locked out of itself: deactivating yourself, changing your own role, and
    removing the last active administrator are all refused.
15. **A password is never trimmed; an email address always is.** A space is a
    legitimate character in a password and stripping it locks people out. A
    trailing space on an address is a keyboard artefact and refusing it is
    indistinguishable, to the person, from the password being wrong.
16. **A stock count never overwrites stock that moved after it.** (15 Oct
    2026; it used to be refused.) Applying works to a target: the counted
    usable figure PLUS the net movement since `counted_at`. That is what lets
    a count be dated to an earlier day. `evenThoughStockMoved` still forces
    the old outright overwrite, and says so on the count.
17. **Work cannot be recorded against an employee whose rate is zero.** A zero
    is a blank nobody has filled in — everyone brought across by "Add from
    logins" starts that way — and costing their week at nothing would look
    exactly like it had worked. Typing a rate on the entry is the way past it.
18. **A labour entry keeps the rate it was costed at.** `rate_cents` is copied
    from the employee when the work is recorded and never updated, so a pay
    rise applies to work done after it and never restates an earlier week.
    Same rule as invariant 8, same reason. Never "look up the current rate".
19. **Stock leaves the warehouse once.** On a loaded round the goods left
    when the truck was loaded; a delivery comes off the truck and must not
    call `takeFinishedGoods` too (`trucks.deliversFromTruck`). Loading and
    returns work to a target, so saving them again moves only the
    difference. Pinned in `trucks.test.ts`, point 4.

---

## Running it

Non-technical path: double-click **Alka Vida** on the Desktop (or
`Start Alka Vida.bat`). One process, one port, browser opens by itself.
`Reset Alka Vida data.bat` wipes back to sample data.

Developer path: `npm run dev:api` and `npm run dev:web` in two terminals.

**Settings** live in `Alka Vida settings.txt` beside the launcher — copy
`Alka Vida settings.example.txt` and edit in Notepad. The real file is
gitignored, so the mail password stays on the machine. Everything is optional;
with nothing set the app runs normally minus emailing.

Data lives in `packages/api/.data` (PGlite, gitignored). Set `DATABASE_URL` to
a real PostgreSQL server and the adapter switches with no code change.

Seeded logins are in `README.md`. **The seeded passwords are printed on the
sign-in page and have not been changed** — the first real job on any install
is to create proper logins and withdraw the shared ones.

---

## Where testing has reached

Evert walks the system in business order and reports what breaks; diagnose and
discuss before building.

**Walked and working:** customers, orders, delivery sheets, driver routes, raw
materials, suppliers and PO pricing, production, stock counts, the bottle pool,
products and pricing, and — as of this week — registration, approval,
invitation, first sign-in, portal ordering, repeat orders and cancellation.

**The money path has been walked** — order → delivery → invoice → payment —
as of 2026-09-05.

**The statement has been walked** — on screen and as a PDF, with the
letterhead, the running ledger, the age analysis and the 5-gallon bottle
account. Three bugs came out of it: the payment column showed the wrong
invoice number, the total sat over the previous column, and dates printed a
day early. All fixed.

**Still to test: corrections** — reversal, reassignment, invoice edit and
credit notes all pass in tests but have not been walked in the browser.

**Untested because it has no data yet: employees.** The module is built and
the tests pass; Evert is entering real people and their rates.

---

## Session history worth knowing

Bugs found *after* the code looked finished, mostly by driving the real browser
rather than only calling service functions:

- Auth hook guarded the login page itself — nobody could sign in.
- `@fastify/static`'s `setHeaders` hook crashed the whole server on the first
  file served.
- Missing assets were served as `index.html`, so a stale browser got HTML where
  it expected JavaScript.
- The launcher's browser-opener died on a stray `^`: server started, nothing
  opened.
- Order entry previewed list prices while the server saved tier prices.
- Statement date filtering broke on timezone (twice — see 004 and 008).
- Production couldn't finish a partial case.
- "Pickup" silently ran the counter-sale path.
- A React component declared inside another lost focus on every keystroke.
- The portal route spread the request body into `createOrder`, and a line
  price outranks the customer's tier rate by design — so a customer could have
  named their own price and given themselves 100% off. `createPortalOrder` is
  an allowlist now.
- A trailing space in an email address was refused at sign-in. Capitals were
  forgiven, whitespace was not, and a trailing space is what a phone keyboard,
  an autofill and a copy-paste all add.
- The driver's split list had two sources: the screen bolted a "Today's
  delivery" row on the front while the server supplied the rest, so one
  part-paid invoice could show two different balances.
- A stock count confirmed after stock had moved silently put the moved stock
  back. Counts now record when they were taken and refuse, with an override.

The pattern that kept repeating: **the business logic was right and the
delivery layer was wrong.** Test in the browser, not just through the services.

### UX review fixes, 28 Sep 2026

Found by walking every screen with a week of trading in it. Tests: 412 passing.

- Sidebar lit both New order and Orders on the New order screen (`exactMatch` in `App.tsx`).
- Dashboard showed every open round under "Today's rounds", whatever its date.
  Now three groups: on the road today, back and waiting to settle, coming up.
- Driver stop card: the outcome chip stretched into a tall blob (flex stretch).
- Driver badge showed the zone sort key (0, 10, 20) instead of the visit number.
- Driver screen listed yesterday's finished round in full above today's; finished
  rounds now fold away underneath.
- "Started 03:16" was the UTC time sliced off the timestamp; `time()` in
  `format.ts` gives Jamaica time. Same fix on the office round page.
- Round page: "Settle route" was the filled button before the round had started.
  The filled button now follows the round: Start, then Settle once every stop is worked.
- Bottle pool: the headline count out with customers disagreed with the holdings
  table (opening balance belongs to no customer). The gap is now its own line.
  Its movement history also printed every date as a dash - `poolHistory` never
  returned `txn_day`.
- Customer record header labelled ("Business account · Kingston zone ·
  Corporate price list · Terms: Net 30"); bare, two parts both read "Corporate".
- Phone tab strip hid the portal's fourth module off-screen; it is a two-column grid now.

### Logo colours, 28 Sep 2026

Evert chose the logo's colours over the old teal (#0b7285, not in the logo).
`styles.css` `:root` now carries them: ALKA blue `--brand` #0e76bc, VIDA cyan
`--cyan` for the current menu item, indigo `--nav` #2d3590 for the menu, top bar
and sign-in, pH yellow `--badge` for waiting counts and the menu focus ring.
Input and secondary-button borders use `--line-control`; ok/warn status text
darkened to pass 4.5:1. The full palette and its rules live in the Alka Vida
Design System artifact.

### Menu regrouped, 28 Sep 2026

The office menu is seven sections by job - Sales, Deliveries, Money,
Production & stock, Reports, Settings, under Today - instead of Sales /
Operations / Administration. New order is a button under the brand
(`placement: 'action'`), My password sits with Sign out (`placement:
'account'`). Delivery sheets are called Delivery rounds on screen; the routes
and the API keep `/delivery` and "sheet". Agreed with Evert from the UX review.

### Red for destructive buttons, 29 Sep 2026

Every button that deletes, removes, cancels, reverses, retires, ends,
declines, merges away or withdraws access is `className="danger-soft"`:
white, red text and red edge, pale red on hover, same size as the rest.
Where one button toggles (Withdraw access / Give access back, Retire /
Restore, Mark as left / Bring back) only the destructive state is red.
Buttons that merely close a form ("Cancel") stay plain. Evert's request.
Its green partner, `className="approve-soft"`, marks Approve (Approvals),
Approve… and Approve and invite (Account requests): green text and edge, pale
green on hover.

### Top bar and the customer page as a hub, 29 Sep 2026

Built from the mockups Evert approved.

- `components/TopBar.tsx`, desktop only (hidden under 760px, where the phone
  top bar and drawer carry on): search across customers, orders and invoices
  (reads `/api/customers`, `/api/orders`, `/api/invoices` once per page and
  filters in the browser; Enter opens the first hit), a "+ New" menu (order,
  counter sale `?mode=Counter`, payment received, customer `?new=1`), "Needs
  a decision" with the approvals + account-request count, and the account
  menu (My password, Sign out). The sidebar is now brand + menu only.
- `/orders/new` reads `?mode=` and `?customer=`; `/customers` reads `?new=1`.
  Both routes are wrapped in `Keyed` so a new query string starts the form
  again.
- `CustomerRecord.tsx` is the customer's hub with tabs in the address
  (`?tab=orders|standing|invoices|payments|bottles|details`): Overview (open
  invoices, money on account not yet applied, recent orders, standing order,
  delivery and contact), Orders, Standing orders (pause / resume / end),
  Invoices & statement (reuses `StatementView`), Payments, Bottles, and
  Details, which edits the record in place with zones from the managed list.
  Header: Statement PDF, New order, Take a payment, More (send statement,
  edit details, merge link for admins).
- Mock-only and not built yet: "Needs a decision" as its own screen replacing
  Approvals + Account requests in the menu; merged menu items (Stock and
  counts, Purchasing, People and logins); the round page steps; driver stop
  and portal redesigns.


### Overnight build from the second set of mockups, 29 Sep 2026

Built unattended from the mockups Evert approved ("I like it").

**Needs a decision** (`pages/Decisions.tsx`, `/decisions`). One list of
everything waiting on an administrator: money changes (discount, credit
note, stop correction; green Approve, red Reject) and requests to open an
account (Approve… opens price list, zone, terms inline; the zone is chosen
from the parish when a zone's "covers" names it; Decline… asks for a reason
inline, no browser prompt). Filter pills, also reachable as `?show=money` /
`?show=accounts`. Approvals and Account requests are gone from the sidebar;
`/approvals` and `/applications` redirect here, and `Approvals.tsx` /
`Applications.tsx` were removed. The top bar's "Needs a decision" is now a
link here with the count; on a phone it heads the menu drawer (`placement:
'decide'` in `NAV`).

**Orders** (`pages/Orders.tsx`). Status in words from `standing()`: Collect
today, To collect, Not collected yet, On a round, On the road, Late, Missed
<day>, Needs a round, Part delivered, Delivered/Collected/Sold, Cancelled.
Rows show what is on the order and the round it is on; the customer links to
their page. Filters: find (number or customer), Waiting/Delivered/Cancelled/
All pills (Waiting sorted soonest first), How, For (today, this week, late).
"Collected" sits on a collection's row; ⋯ holds Change the order, Make it a
standing order, Take it off the round (`DELETE /api/stops/:id`, only while
the round has not started) and a red Cancel order. All former
`window.prompt`/`confirm` calls are now panels under the row.
API: `listOrders` also returns `lines_summary`, the latest stop and its
round (`stop_id`, `stop_outcome`, `sheet_zone`, `sheet_date`, `sheet_status`,
`sheet_started`), `customer_zone` and `today`; `GET /api/orders?limit=` up
to 500. Test added in `maintenance.test.ts`. `format.ts` gained `day()`
("Tue 29 Sep") and `relDay()` ("yesterday").

**New order** (`pages/NewOrder.tsx`). Customer picker you type into (name or
phone, Enter takes the first match) with their price list, terms, zone and
what they owe (from `/api/customers/:id/history`) underneath. "We deliver /
They collect / Counter sale, paid now" buttons; for a delivery the date
shows which round it lands on (`/api/delivery-sheets?date=`), or that it
starts one, or that the customer has no zone. Products are added with one
tap and counted with − / +; unit follows `bottles_per_case`. Right column:
"Repeat this order" switch (every week / 2 weeks / month, next date shown)
which, after the order is saved, calls `POST /api/orders/:id/recurring`;
totals with discount and GCT; counter sales take method and amount there.
`/api/customers/:id/prices` now also returns `is_returnable`. `#mode` is kept
as a hidden input so older checks still read it.

**Invoice page** (`pages/InvoiceDetail.tsx`). The invoice laid out as the
customer receives it (logo from the new public `GET /api/logo`, which serves
the same "Alka Vida logo.png" beside the launcher that the PDFs use, and
falls back to the name in type; `components/Logo.tsx`). Beside it: a green
"$X is on their account … Apply $Y here" when the customer has unattached
money, a "What has happened" timeline (raised / emailed / discount waiting /
credit notes / payments / still owed, due or late) with an inline Reverse…
for admins, and "Something wrong with it?" (Change quantities for admins,
Give a discount, red Credit note). Every former prompt is a panel.
API: new `payments.applyToInvoice` (oldest unattached payment first; a
larger payment is split, the rest stays unattached; office or admin) behind
`POST /api/invoices/:id/apply-on-account` and `POST /api/payments/:id/apply`,
tests in `test/apply.test.ts`. `getInvoiceDetail` also returns `delivery`,
`creditNotes`, `history` (the invoice's audit rows), `onAccountCents`,
address fields, and `reverses_payment_id` on payments.

**Payments** (`pages/Payments.tsx`). One form: From (the new shared
`components/CustomerPicker.tsx`, also used by New order), Amount, How, Bank
ref. Their open invoices appear as tick-boxes, ticked oldest first as the
amount is typed (untick/tick to choose), with a sentence saying what it
does ("Clears 2 invoices exactly. Nothing left over.") and "Record $X".
Below, "On account, not yet against an invoice": each row pre-selects an
exact-match invoice (or the oldest) and Apply uses `POST
/api/payments/:id/apply` (office can do it now; it used to be the admin-only
reassign), and "Apply every exact match" does the lot. Unapplied payments
now say which round they came in on (`round_zone`).

**Reports** (`pages/Reports.tsx`), tabs in the address (`?tab=`): Sales,
Margin, Money owed, Bottles, Discounts, Material cost, over one period
(this month, last month, this year, all time, chosen dates). "Export for
accountant" downloads the open tab as a CSV; Print hides the menus. New API:
`GET /api/reports/sales` (before GCT, after approved discounts; by product,
by the round it went out on or "Collected or counter", top customers,
returnable bottles out/back; credit notes shown separately, not deducted)
and `GET /api/reports/margin` (sales less bill-of-materials cost at the
quantity-weighted average price paid for each material across every batch
received; the returnable 5 gallon bottle itself is left out of each fill;
labelled "labour, delivery and overheads not included"). Tests in
`test/reports-sales.test.ts`. Money owed and Bottles reuse the existing
receivables and bottle-pool reports.

**Sign in and Open an account.** Sign in is the logo on white (headline in
Anton from Google Fonts, falling back to Arial Narrow/Impact offline) with
the form on the indigo; the seeded passwords are no longer printed on the
page (they still show in the start-up window). Fixed: a wrong password used
to say "Your session has expired" (`lib/api.ts` treated every 401 as an
expired session); it now says the email and password do not match. Open an
account: header with logo, "A business / My home" buttons, a details card
and a "Where we deliver" card, big "Send my request". `.login-page` (also
used by Choose a password) finally has styles.

**Delivery round page** (`pages/RouteDetail.tsx`). Title "Kingston · Mon
28 Sep 2026" with a status chip (Not started / On the road / Back, ready to
settle / Settled), then four steps: Assigned (driver chooser), Started
(Start round button until it is), Delivering (x of y worked), Settle (a
"Settle now" button once every stop has an outcome). Stops table with
numbered badges, "Next stop", invoice links and "on account"; the add-order
chooser sits under the stops; a side card totals what is on the truck, cash
collected, full bottles out and empties back, with Settle round (early).
API: `delivery.getSheet` stops also carry `order_total_cents`,
`delivery_mode` and `invoice_number`.

**Driver stop** (`pages/DriverStop.tsx`), phone first: "‹ My route · Stop 3
of 5 · Kingston" bar, the customer with Call and Notes (their standing notes
plus the driver's own), "What you dropped" with big − / + per line (full
bottles out follows them until typed over), empties and lost, "To collect"
with the terms ("on Net 30 terms, so paying now is optional" / "cash on
delivery") and Not paid / Cash / Cheque / Card / Transfer buttons (amount
prefilled with what is owed), then a big green Delivered with Not home,
Refused, Another day under it, each recording the stop at once. The cash
split is folded away and only offered when money was taken. A stop already
Delivered no longer shows the buttons (recording it again would move the
bottles twice); Not home can still be changed to Delivered. API:
`getStopForDriver` also returns `stop_position`, `stop_count`, `sheet_zone`,
`payment_terms`, `customer_notes`.

**Portal: Order water.** Every product listed with its price for this
customer and − / + (no more "add a line, choose a product"), Deliver to me /
I'll collect, optional date and note, then the total with GCT and a big
Place order. Same `POST /api/orders` payload as before.

### Leftovers from the mockups, 30 Sep 2026

**Rounds and cash** tab on Reports (`GET /api/reports/rounds`,
`reports.roundsReport`): every round in the period with driver, stops
delivered of total, invoiced, cash recorded by the driver, cash handed in at
settlement (short/over in red/grey), bottles out and back; totals across the
top; CSV export. Test in `test/reports-sales.test.ts`.

**Readable dates everywhere.** New `when()` in `lib/format.ts`: "Tue 29 Sep"
this year, "29 Sep 2025" otherwise. Every screen's displayed dates use it
(22 files); `date()` is kept for comparisons, date boxes and exports.
Delivery rounds list: "Open route" now "Open round".

**Menu items merged** (as in the mockups): "Stock and counts" (tabs Stock,
Stock count), "Purchasing" (Purchase orders, Suppliers), and for
administrators "People and logins" (Employees, Logins); office staff still
see "Employees". Each tab keeps its own address. `components/SectionTabs.tsx`;
`NavItem.also` keeps the menu item lit on its other tab.

**No more browser pop-ups.** `components/Dialog.tsx` gives `ask()` (yes/no,
red confirm button for anything destructive) and `askText()` (a short note),
drawn by `<DialogHost />` in the shell. All 14 remaining `window.confirm` /
`window.prompt` calls (logins, price lists, raw materials, suppliers, stock
count, employees, portal orders and repeats, standing orders, zones) use it,
each with a button that says what it does ("Cancel the order" / "Keep it").

### Everton's revision list, 30 Sep 2026

Eighteen points from his testing, all built. Migration **016_sales_revisions**.
Tests: 443 passing (68 shared + 375 API; `test/revisions.test.ts` is new).
His decisions: weekly/monthly customers get ONE real invoice per period,
**due on receipt**; quotes accepted both ways (office/portal and an email
link); special prices AND price lists; extra addresses of both kinds.

- **Customers** (`components/CustomerForm.tsx`, shared by Add customer and
  the Details tab): business or person first; address in parts; zone is a
  drop-down showing the days the round runs; several delivery days
  (`customers.delivery_days`, first one still fills `default_delivery_day`);
  invoice cycle (Every delivery / Weekly / Monthly); GCT exempt + certificate
  no.; opt-outs for automatic statements and reminders. `updateCustomer` now
  only touches the fields sent, and a field sent as null is cleared.
- **Zones** carry `run_days`. New order defaults the date to the customer's
  next delivery day and warns when a date is not a day the round runs.
- **Other addresses** (`customer_addresses`, `components/CustomerExtras.tsx`):
  one Billing address (invoices, statements, receipts and quotes are addressed
  to it) and any number of Delivery addresses with their own zone. An order
  carries `address_id`; `orders.deliveryTarget` decides the round and the
  address on the stop. Standing orders keep the address.
- **Special prices** (`customer_prices`): precedence is line override >
  special price > price list > list price, in `resolveLines` and in
  `customers.customerPrices` (what `/api/customers/:id/prices` returns).
- **Discounts** may be an amount: `discount_fixed_cents` on orders, invoices,
  quotes and discount approval requests. `computeTotals(lines, pct, applyGct,
  fixedCents)` - a fixed amount wins and never goes below zero.
- **GCT removable**: `gct_exempt` on orders, invoices and quotes (defaults to
  the customer's). An admin can switch it on the invoice's "Change quantities,
  discount or GCT".
- **Unit prices** show and can be typed per line on New order and Change the
  order (sent as the line override, which was always allowed for the office).
- **Weekly/monthly invoicing** (`services/cycles.ts`): for those customers a
  delivery or collection raises no invoice; stops keep `invoice_id` null and
  collections have no `invoice_orders` row. `raiseCycleInvoices` groups by
  Mon-Sun week or calendar month and raises one invoice per closed period,
  lines tagged `delivered_on`/`order_id`/`reference`, each order's discount
  carried as one fixed amount, `due_date = invoice_date`. Unattached money
  (driver cash) is applied straight after. Runs hourly with the standing
  orders; "Invoice now" on the customer page bills everything waiting.
  `customer_orders.fulfilled_on` records the day goods left.
- **Quotes** (`pages/Quotes.tsx`, `/quotes`): list, editor, view, PDF,
  email with an accept link (`/#/quote/<token>`, public, token hash only),
  mark sent/accepted/declined, convert to order at the quoted prices. Portal
  has a Quotes tab. **Quotes now SHOW GCT** (previously none; the old test
  asserting no GCT was rewritten on purpose). The accept link points at
  PORTAL_URL, so it only works off this PC once the app is hosted.
- **Credit notes** (`pages/CreditNotes.tsx`): by product (lines, GCT worked
  out) or by amount (GCT split out of the total), against an invoice or just
  the account; PDF and email. Office ones still go to Needs a decision; the
  split is kept in the approval payload.
- **Several invoices, one email** (customer Invoices tab tick boxes):
  `documents.renderInvoicesPdf` (cover page + each invoice), `emailInvoices`.
- **Receipts**: "Email a receipt" tick box on every payment form
  (`sendReceipt`); receipt PDF from the customer's Payments tab. A receipt
  that cannot be sent never undoes the payment. `payments.receipt_number`.
- **Automatic emails** (`/auto-emails`, `paperwork.runAutomation`, hourly):
  monthly statements, overdue reminders (first after N days, then every M),
  optional auto-send of cycle invoices; `auto_emails` log stops repeats.
  Switched OFF until an administrator turns them on; needs the mail account.
- **Purchasing**: supplier products tagged GCT exempt / Env exempt
  (`supplier_materials`); each PO line carries its own GCT and Environmental
  Levy (0.375%, `system_settings.env_tax_rate_percent`). POs can be changed
  or deleted until goods are received, closed after, downloaded as a PDF and
  emailed to the supplier.
- Fixed on the way: invoice PDF dates printed a day early (`String(Date)`);
  ledger rows now give ISO dates.
- All mail goes through `documents.sendMail`; tests catch it with
  `setMailSinkForTests`.

### Florida team's testing round, 1 Oct 2026

Their 23-point list, tested on the Railway copy. Migration 017, routes in
`routes/feedback.ts`, services `messaging.ts`, `portal.ts`, `stockmoves.ts`,
tests in `test/feedback.test.ts` (25). Totals: 400 API + 68 shared passing.

Everton's rulings: a same-day order after the cut-off is **taken but waits for
approval** (Needs a decision: "Deliver today" / "Next delivery day" — never
cancelled); customers can cancel **until the driver starts the round**;
changing a posted payment **needs approval** (an admin's own change applies at
once); News & offers **and** messages to customers, with **lists by zone or
any rule**, and **WhatsApp** (click-to-chat links per customer and an "Order on
WhatsApp" button — bulk WhatsApp needs Meta's paid API, not built).

- Portal: Home (balance, overdue, next due, next delivery, News & offers,
  WhatsApp), My profile (contact, main address, delivery notes, extra addresses,
  email choices), order form shows Subtotal / GCT / Total stacked, delivery
  address, customer PO; "Delivery date" column; invoices open, print and
  download; order number + PO printed under the invoice number.
- Every invoice now gets a due date from the terms (`termsDays`); 017
  backfills. Overdue = balance on invoices past due (`accountPosition`).
- Forgotten password: `requestPasswordReset` reuses `user_invitations`
  (purpose 'reset'). Same answer whether or not the address exists.
- Links in emails use `siteUrl()`: PORTAL_URL, else Railway's automatic
  RAILWAY_PUBLIC_DOMAIN, else localhost.
- Order placed / delivered emails (`sendOrderPlacedEmail`,
  `sendDeliveredEmail`, fire-and-forget from the routes, logged in auto_emails,
  never twice; delivered attaches the invoice). Settings › Emails & ordering.
- Editing an order's date or address moves its pending stop to the right round
  (unless that round has started — warning instead).
- "Another day" on a stop takes a date and a reason (`rescheduleStop`).
- Delivery notes (customer / address `delivery_instructions`, order notes)
  show under the order on rounds and the driver's stop.
- Standing orders: raised straight away when a schedule starts; Delivery rounds
  lists ones expected on a chosen day beyond the 7-day lead, with "Put them on
  their rounds now" (`expectedOn`, `raiseThrough`).
- **Finished goods now go down when sold** (delivery, collection, counter;
  reference_type 'Sale'). They never did before. Counter/collection 5-gallon
  bottles move the pool and are recorded per customer
  (`customer_bottle_moves`); holdings union stops + moves. Driver's empties are
  suggested as an exchange up to what the customer holds.
- Payment dates typed as a day are stored at noon Jamaica (`paymentInstant`):
  a bare date cast to timestamptz is midnight UTC = 7pm the day before.
- Stock counts: finished goods in cases + loose; a difference needs a reason
  (service-enforced); count sheet + `/api/audits/batch`; variance report CSV.
- Reports: credit notes come off sales (net/GCT after credits for QuickBooks);
  Sales transactions tab lists every invoice/credit note with its order.
- Exports (CSV, opens in Excel): invoices, raw materials, stock, movements.
- Dates: PO "Arrived on", production date, payment "Date paid".
- Logins filter by role. Orders filter by a date range (server-side).


### Everton's round, 7 Oct 2026

Fourteen points, his rulings final. Migration **018_october_round**, routes in
`routes/october.ts`, email layout in `services/emailkit.ts`, tests in
`test/october.test.ts` (20). **Tests: 420 API + 68 shared, all passing.**
Backup of the folder as it was before this round: `alka-vida-backup-7-Oct-before-round`
(sent alongside, not in git).

**Portal**

1. **Approving a new customer emails them** "Your account is approved" with a
   Set my password button (`registration.emailAccountApproved`, called from
   `approveApplication`; logged in `auto_emails` as `AccountApproved`). The
   link is still shown on Needs a decision, which now says whether the email
   went.
2. **Home redone** (`Portal.tsx`): the "Order water, and see what you owe."
   line is gone. News & offers is first and large, as picture cards (a post
   with a picture leads, full width); then Place an order / WhatsApp /
   Invoices; then Your next delivery and Your account.
3. **News & offers pictures.** Uploaded on Messages & news › News & offers
   (and on Send a message). The browser shrinks each photo to 1600px JPEG
   (`web/src/lib/pictures.ts`), `POST /api/news/images` stores it in the
   database (`news_images`, bytea - Railway's disk is wiped on deploy), and a
   post is saved with `imageIds`. Served publicly at
   `/api/public/news-images/:id` so the portal and email clients can show
   them. Pictures uploaded but never saved with a post are removed after a
   day. A post can be emailed from its row ("Email it"), pictures and all.
4. **My Profile › Emails from us** gains "Order cancelled" and "Service
   announcements" (`customers.cancel_emails`, `service_emails`); the office
   sees the same ticks on the customer's Details tab. Every category checks
   its own tick (`emailkit.customerWants`):
   orders (placed, delivered, part delivered, rescheduled) `order_emails`;
   cancelled `cancel_emails`; monthly statement `auto_statements`; reminders
   `auto_reminders`; offers `NOT marketing_opt_out`; service `service_emails`
   (Service messages used to go to everyone). New: an "Order cancelled" email
   (`sendOrderCancelledEmail`, from both cancel routes).
5. **Unsubscribe without logging in.** Every non-essential email carries a
   link `/unsubscribe?t=<customers.email_token>&c=<category>` plus a
   `List-Unsubscribe` header. Opening the link only ASKS (mail scanners open
   links); the button POSTs. There is an "every non-essential email" option
   and an undo. Essential mail (invoice, receipt, quote or statement the
   office sends, password links, the approval) has no link and no tick.

**Emails and look**

6. **One layout for every email** (`emailkit.renderEmail` / `customerEmail`):
   logo (or the ALKA VIDA wordmark when no logo file is present - which is
   the case on Railway, since the logo is not in git), a blue #0E76BC band,
   indigo #2D3590 headings, a footer band with the current offer (newest
   live Promotion, with its first picture), "Contact orders@alkavidaja.com
   for any orders or queries", and the unsubscribe link. Every email is HTML
   with a plain-text twin. The order confirmation has the tick, "Thank you
   for your order", order number, items, Subtotal / GCT / Total, delivery
   address and date. Invoices, statements, reminders, receipts, quotes, the
   invitation, password reset, PO (to suppliers: no offer, no unsubscribe),
   messages and the delivered email all use it. PDFs: titles in indigo,
   table rules in blue, and the contact line in the footer. The contact
   address is a setting (Settings › Emails & ordering; `contact_email`).
7. **Domain.** Nothing in the code said alkavidja.com; 018 corrects it in
   settings and news text if it was typed anywhere there. **Railway's
   MAIL_FROM and MAIL_REPLY_TO could not be read from here (values are
   hidden) - check them in Railway › @alka/web › Variables, and that the
   sending domain verified in Resend is alkavidaja.com.**

**Office**

8. **Rescheduled stop** ("Another day"): the customer is emailed the new date
   and the reason (`sendRescheduledEmail`, from the stop route). Orders,
   the customer's Orders tab and the portal's My orders show "Rescheduled
   from Mon 5 Oct to Wed 7 Oct (reason)" (`orders.ORDER_EVENTS`, returned as
   `events` by listOrders / getOrder / customerHistory).
9. **Partially delivered.** Driver's stop: "Partially delivered: the rest
   another day" - set what was handed over, pick the day, Record part
   delivery (`markStop` with `remainderTo`). What was handed over is invoiced
   now (the invoice is built from THIS stop's lines, `delivery_stop_lines`,
   never the order's running total); the rest goes on that day's round at
   once, its stop and the driver's screen show only what is left, and it is
   invoiced when delivered. A fixed-amount discount comes off the first
   invoice only. The order's delivered figures are recounted from its stops
   (`orders.recomputeDelivered`), also after a stop correction. Customers
   see "Part delivered ...; the rest on ..." and "Still to come".
10. **Payment at a stop with no delivery.** My route › "+ Took a payment,
    nothing to deliver" (pick the customer, method, amount) adds a
    "Payment Only" stop (`addPaymentStop`, `POST /api/delivery-sheets/:id/payment-stop`).
    On an order's stop, "Payment only" records the money and leaves the order
    undelivered. Either way it is only a record until the office settles the
    round - `settleStop` / `planPayments` remain the only way it becomes a
    Payment (invariant 2 untouched).
11. **Statements filter** Open / Paid / Partially paid / Overdue
    (`ledger.getStatement` `status`, on screen, PDF, CSV and email). The
    statement then lists those invoices and the payments against them, and
    opening, running and closing balances are worked out over just those.
12. **Counter sale.** A walk-in pays in full; part payment only with a
    customer account. Customer left blank = the shared Cash Walk-In record
    (`counter.walkInCustomer`). `customers.is_walk_in` marks walk-ins (set on
    Cash Walk-In and on anyone added with "Add them quickly"; untick it on
    their Details tab to give them an account). Paid left blank = in full.
13. **5-gallon empties.** A product "5-gallon bottle" (`products.is_bottle_charge`,
    $1,200 to start, created at start-up, priced on Products like any other).
    Orders ask how many empties they will hand over (`customer_orders.empties_expected`;
    portal, New order, counter); the shortfall is added as bottles
    (`orders.withBottleShortfall`). Bought bottles are the customer's: they
    come off what the customer holds of ours (`customer_bottle_moves.sold`,
    `five_gal_bottle_pool.sold`) and count as their empties next time; no
    refund. The driver's stop shows "Expect N back" and, when fewer come
    back, an "Add the bottle charge" box (`markStop` `bottlesCharged`).
    Standing orders do not copy the bottle line. The portal hides the bottle
    from its product list (it is only ever added for a shortfall).
    **Test changed on purpose:** feedback.test "5-gallon bottles sold at the
    counter" now expects the 2 short to be bought (holding unchanged), per
    this ruling.

**Purchasing**

14. **Why closing a PO showed Cancelled:** "Close it (nothing more coming)"
    called `cancelPurchaseOrder`, which set every PO to Cancelled, goods
    received or not. Now: Received / Partially received / **Partially
    received - closed** (closed with goods received) / Cancelled (deleted or
    closed with nothing received - the PO is kept, not removed). 018 put
    right any PO already wrongly marked Cancelled. A closed PO cannot receive
    more. **Test changed on purpose:** revisions.test expected a deleted PO
    to vanish; it is now kept as Cancelled.

Not done / to know:

- Google Fonts and the logo do not load in Claude's sandbox; nothing to fix.
- The bottle charge at the door uses the bottle's Products price shown to the
  driver; the invoice uses the customer's own price for it (special or price
  list) if one was set - normally the same.
- "Delivered" with less than ordered and no date for the rest still means
  "they took less, nothing more to come" (the button says so).


### Tomorrow's reminders (WhatsApp, one tap each), 7 Oct 2026

Asked for after the round above: prompt customers to order the evening before
their round. Menu: Deliveries › **Tomorrow's reminders** (`pages/Reminders.tsx`,
`/reminders`). Migration **019_order_reminders**, service `services/reminders.ts`,
routes in `routes/october.ts`, test at the end of `test/october.test.ts`.

- **Who is listed** for a delivery day (default tomorrow): active, non-walk-in
  customers whose own delivery days include that weekday - or, when they have
  none, whose zone's `run_days` do - and who have NO order (other than a
  counter sale or a cancelled one) for that date. A standing order's
  occurrence is raised a week ahead, so those customers drop off on their own.
- **The message** is one template (`system_settings.reminder_template`, edited
  on the screen) filled per customer: {name} (contact person, else business),
  {business}, {zone}, {when} ("tomorrow, Thu 8 Oct"), {ask} ("Would you like
  your usual 3 cases of 500ml?" from their last non-counter order, bottles
  bought left out; "Would you like us to bring you some water?" when they have
  none), {link} (portal order page).
- **Send on WhatsApp** is a wa.me link to the customer's WhatsApp number (else
  their phone) with the message filled in; the office presses send in
  WhatsApp. Pressing it ticks the customer off (`order_reminders`, channel
  WhatsApp; "undo" removes the tick) and the next one is highlighted, with a
  "Next: ..." button at the top. WhatsApp cannot be sent without a person
  pressing send unless the business pays for Meta's template messages, which
  Everton ruled out on 1 Oct.
- **Email** to ticked customers (only those with an address who have not
  turned off Service announcements): branded email, Order now button,
  unsubscribe link (category `service`). Logged per customer, sent or failed.


### Everton's round, 10 Oct 2026

Seven points, his rulings final. Migration **020_trucks_and_collections**, routes in
`routes/trucks.ts`, services `trucks.ts` (loading/returns/report) and
`collections.ts` (collection stops), shared screen parts in
`web/src/components/Truck.tsx`, tests in `test/trucks.test.ts` (15).
**Tests: 436 API + 68 shared, all passing.** Walked in a real browser
(driver on a phone-size screen, office on desktop): loading, start, deliver,
add a payment after delivery, add a collection stop, office-planned returned
goods, count back, settle with a credit note and restock, loadings report,
invoice PDF footer.

1. **Delivery rounds status filter.** Pills All · Not started · Out on the
   road · Settled, each with a count, over whatever day is chosen; the Status
   column says the same three words (`DeliverySheets.tsx`, `phaseOf`: Open +
   no `started_at` / Open + `started_at` / Completed). The round page's own
   chip says "Out on the road" too (it keeps "Back, ready to settle" once
   every stop is worked).
2. **Driver: payment on a stop already delivered.** The delivered stop's
   screen shows "Payments on this stop" and an **Add a payment** box: method
   + amount only (`delivery.addPaymentToDeliveredStop`,
   `POST /api/stops/:id/add-payment`). No payment on the stop yet: it goes on
   the stop. One already there: a **Payment only** stop of its own, linked by
   `delivery_stops.after_stop_id`, so each amount keeps its own method at
   settlement ("Payment after delivery of SO-…" on the round and the
   settlement page). Only a record until the office settles: `settleStop` /
   `planPayments` untouched (invariant 2). Refused once the round is settled.
3. **Collection stops.** "+ Add a stop" on My route and on the round page,
   four kinds:
   - *Collect payment* = the existing Payment only stop. New: the office can
     **plan** one with no amount (`addPaymentStop` `planned: true` → a
     Pending stop "Collect payment"); the driver records what was taken
     (Record the payment / Not home / Did not pay) through `markStop`.
   - *Collect empties* (customer + count), *Collect returned goods*
     (customer + products/qty + reason), *Pick up from supplier* (supplier,
     optional PO with its lines, and/or what was collected in words) live in
     **`round_collections`**, not `delivery_stops`: they have no order (a
     supplier has no customer either), and every `delivery_stops` query joins
     customers and carries money logic. Shown in the same visit-ordered list;
     screen `/route/collection/:id` (`DriverCollection.tsx`).
   - A **driver's** is recorded as done (Collected). The **office's** is
     planned (Pending) for the driver to record, or "Not collected".
     Anything still Pending at settlement closes as Not collected.
   - On settling (`collections.settleCollections`, inside `settleRoute`):
     empties go into the pool (filled → returned dirty) and off what the
     customer holds (`customer_bottle_moves.returned`), and count towards the
     bottle check; **returned goods block closing until the office decides**
     on the settlement page — "Raise a credit note" (created at the
     customer's own prices via `createCreditNote`; an office user's waits for
     approval as usual) or "No credit note", plus "Put the goods back in
     stock" (moved in at settlement, ledger type CustomerReturn). Once a
     credit note is raised the decision is final (cancel it on Credit notes).
   - Supplier pick-ups move no stock. Opening the PO (also from the
     settlement page link, `/purchase-orders?po=`) prefills **Receiving now**
     and **Arrived on** from the pick-up; receiving marks the pick-up used
     (`markPickupsReceived`, in `receivePurchaseOrder`).
4. **Truck loading and returns (moves stock).** **Dual accountability**
   (his follow-up the same day, migration **021_driver_confirms_load**):
   - The **office logs the loading** on the round page (step 2 "Log the
     loading"): per product, what the round's orders still need
     (undelivered stops, less earlier part deliveries; the 5-gallon *bottle*
     product is never loaded), an **Extra** stepper per product, "add a
     product not on the orders", and **Who loaded the truck?** (active
     employees). "Confirm loaded: log it" (`trucks.loadRound`, office only)
     records it in that office user's name (`loaded_by_name`, date/time
     automatic) and moves the stock. The office can change it until the
     driver confirms.
   - The **driver only confirms**: My route shows "Confirm the load" - the
     totals per product and in all, who logged it, who loaded it - and **"I
     confirm this load: start route"** (`trucks.confirmLoad`,
     `POST /api/delivery-sheets/:id/confirm-load`; records
     `driver_confirmed_at/_by/_name`, then starts). No quantities to change;
     a wrong count is the office's to correct first. Before the office has
     logged it the driver sees "The office has not logged the loading for
     this round yet" and cannot start. A driver's plain `/start` call goes
     through `confirmLoad` too. Once confirmed, the loading is **locked**.
   - The office can still "start without a loading" (no stock moves;
     deliveries come off the warehouse as before) - only offered while no
     loading is logged.
   - **Last-minute additions** (migration **022_load_additions**): after
     the driver has confirmed, the office can still **add** to the load
     (round page › The truck › "+ Add to the load": products and
     quantities, who loaded it, an optional reason; add only).
     `trucks.addToLoad` moves that stock warehouse → truck at once, kept in
     `round_load_lines.added_bottles` and `round_load_additions`. The driver
     sees "The office added to your load" at the top of My route and presses
     **"I confirm this was added"** (`confirmAddition`). The office can
     **cancel** an addition the driver has not confirmed (stock goes back,
     `cancelAddition`); a confirmed one stands. **Settling is refused while
     an addition waits for the driver.** The truck table shows "incl. N
     added later"; the loadings report credits each addition to its own
     loaders and lists it as "(added later)" in the export.
   - Loading moves finished goods warehouse → truck (ledger TruckLoad).
     Deliveries on a loaded round then **do not** come off the warehouse
     again (`markStop` asks `trucks.deliversFromTruck`). A round with no
     loading behaves exactly as before.
   - The office can save the loading again (only the difference moves)
     until the driver confirms it; after that it is refused. A loading is
     also refused on a round already under way without one (its deliveries
     came off the warehouse).
   - **Back at the yard**: when every stop is done the driver sees loaded /
     delivered / on truck per product and **What came back on the truck**
     (full cases per product, prefilled with what should be there, plus the
     5-gallon empties count and a note). `trucks.confirmReturns` puts full
     goods back on the warehouse (TruckReturn); it works to a target, so a
     correction moves only the difference. Empties are a count: each stop
     already moved its empties into the pool, collected empties move at
     settlement; the count prefills the settlement's "Empty bottles
     returned".
   - The round page and the settlement page show **Loaded – Delivered –
     Back – Difference**; a difference is red ("1 cs missing" / "over").
     The office counts it back on the round page once the driver is done
     (or "Count what came back now"), or on the settlement page.
     **Settling a loaded round is refused until the returns are in.**
   - Report: Reports › **Truck loadings** — by day and loader (each loader
     credited with the whole load), and every loading with who logged it,
     who confirmed it, loaded / delivered / back / difference; CSV export
     (one row per loader per product).
5. **Invoice and statement footer.** Settings › **Invoices & payments**
   (`MoneySettings.tsx`, `/api/settings/money`, admin edits). Printed line
   for line at the foot of every **invoice** PDF and every **statement** PDF
   (`documents.drawPaymentFooter`), "Electronic Transfers:" and "Note to
   customer" in bold. Not on quotes and **not on credit notes** (nothing to
   pay). Default text is exactly Everton's (`core.DEFAULT_DOCUMENT_FOOTER`),
   with a "put back the original wording" link.
6. **Card payments off.** Setting "We take card payments", default **off**
   (`take_card_payments`). Off: Card is left out of every list
   (`web/src/lib/payments.ts` `payMethods`/`useTakeCard`: driver's stop, My
   route / add a stop, counter sale, New order, Orders collect, Payments,
   invoice, customer record, payment change). A list showing an existing
   card payment keeps Card. The server also refuses a NEW card payment while
   off (`core.assertMethodAllowed`: recordPayment, receivePayment,
   counterSale, collectOrder, payment stops, add-payment, payment change) -
   **never** in `markStop` (invariant 3) or settlement/reversal.
   **Test changed on purpose:** sales.test "paying at collection" paid by
   Card; now Cash.
7. **Order email wording.** "You told us you will hand over N empty 5-gallon
   bottles." → **"Empties to be returned: N"** (`messaging.sendOrderPlacedEmail`).
   The sentence was nowhere else; the portal's "order is in" confirmation
   now ends with the same line when 5-gallons were ordered.

Not now (his ruling): customer delivery days from zones (to be worked out
operationally first); Cash Walk-In's old balance (test data, will be wiped).

Not done / to know:

- Two of the driver's rounds not started both show their confirm-load
  panel; each has its own button.
- Returned goods sit outside the truck count (they are not stock until the
  office decides to restock them at settlement).
- The round page's "Stop N of M" on the stop screen counts payment-only
  stops but not collection stops.


### Tester's findings, 10 Oct 2026 (Justin, on the Railway site)

Added to the 10 Oct round. Everton's rulings: logo into the app, address
required on sign-up, both security items now. No migration. Tests in
`test/security.test.ts` (12) and additions to `october.test.ts` (reminders)
and `registration.test.ts`. **Tests: 451 API + 68 shared, all passing.**
Walked in a browser as admin (desktop, tablet, phone widths), driver and portal
customer (phone), and the public sign-up and invitation pages.

**A. Tomorrow's reminders**

1. Dates: `reminders.reminderDay` refuses an impossible or unreadable date
   with a 400 and a plain message ("…is not a date we can use. Pick the day
   from the calendar."), and a past day ("that day has gone"); blank means
   tomorrow. Used by the list, ticking off and emailing (undo may name a past
   day). The date box has `min` = today.
2. The heading follows the day: "Tomorrow's round" / "Today's round" /
   "Round on Tue 13 Oct" (server `heading`; `when` still fills messages).
3. "Last order" is the last **delivered** order (`fulfilled_on`, never in the
   future); the "usual" comes from it too. No delivered order: "no deliveries
   yet". **Test changed on purpose:** october.test's reminders test used a
   future pending order as the usual; it now delivers it first.
4. Counter: "N left to remind · N done", counted against what is on the
   screen, "(hidden)" when Hide the ones done is ticked.
5. A customer who cannot be emailed says why under their name and on the
   tick's tooltip: "No email address" / "Turned off service emails"
   (`emailBlocked`).
6. Changing the day with customers ticked asks first (in-app dialog: "Change
   the day" / "Stay on this day").
7. Phone: ticks and buttons on the rows at least 44 × 44px.
8. Template: 500 characters at most (`MAX_TEMPLATE`, checked on the server),
   with a "n / 500 characters" counter.
9. "Send on WhatsApp" is locked while its tick saves (a double tap opens one
   chat and ticks once; the server also ignores the same tick within 30
   seconds). Each load is numbered and only the newest answer is used, so a
   new day cancels an earlier request. Every action clears the last notice.

**B. App-wide**

10. Tablet: below 900px the navigation is the phone's (top strip / Menu
    drawer) and the page gets the full width; the top bar keeps just the
    search box, so office search works on a phone too. Up to 1100px a panel
    holding a wide table scrolls sideways inside itself (panels with row menus
    are left alone, as a scrolling box would clip the menu); filter rows wrap.
    Checked at 375, 790, 905, 1000 and 1100px on 30 office screens: no page
    scrolls sideways. Phone touch sizes and card tables still start at 760px.
11. Unknown addresses inside the app show "Page not found" with a way back
    (`NotFound` in App.tsx). Signing in from `#/login` goes to the start.
12. When the session runs out, the page they were on is remembered
    (sessionStorage) and signing in again goes back to it
    (`takeReturnPath`). The app now also switches to the sign-in page at once
    (`alkavida:signed-out` event) instead of staying on a dead screen.
13. A non-JSON error (Railway's 502 page while restarting) reads "Alka Vida is
    not answering just now (error 502). It may be restarting: wait a minute
    and try again." A dropped connection says so too.
14. `<DialogHost />` is mounted at the root, signed in or not; a question
    asked before it mounts waits for it. No `window.confirm/prompt` anywhere
    (Applications' decline reason now uses `askText`).

**C. Sign-up**

15. Delivery address required: street, town and parish, on the form and on
    the server (`registration.submitApplication`; parish must be one of the
    14). Every field has `autocomplete` and a maximum length, the same
    maximums the server checks (`registration.MAX`).

**D. Logo**

16. The logo is in the app: `packages/api/assets/alka-vida-logo.png` (from
    Everton's folder). `documents.logoPath()` still prefers the owner's file
    beside the launcher, then this one, so /api/logo, emails and PDFs always
    have it and the /api/logo 404 is gone. Favicon (`web/public/favicon.png`,
    64px) and an Apple touch icon made from it; `/favicon.ico` answers too.
    `.gitignore` now ignores only the logo at the folder root.

**E. Security**

17. Every response: `X-Frame-Options: DENY`, `X-Content-Type-Options:
    nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`;
    `Strict-Transport-Security` when reached over https
    (`x-forwarded-proto`). Pages and API answers carry a
    Content-Security-Policy: self only, Google Fonts, `data:`/`blob:`
    images, `frame-ancestors 'none'`, no inline script (`style-src` allows
    inline styles, which React's style attributes and the unsubscribe page
    use). PDFs and pictures carry no policy, so the browser's PDF viewer is
    never blocked; "Print" now opens the PDF's own address in a new tab.
18. Sign-in: `POST /api/auth/login` sets `av_session` (httpOnly,
    SameSite=Strict, Path=/, 12 hours, Secure over https) and returns only
    the session (who it is) - the token never reaches page scripts; an old
    token left in localStorage is removed. Changes made with the cookie need
    the `x-alka-request` header and, when the browser says where the request
    came from, this site. `POST /api/auth/logout` clears it (Sign out calls
    it). An expired or forged cookie is cleared and answered 401. CORS is off
    by default (`CORS_ORIGIN` can name an origin). Checked: admin, office,
    driver and portal customer all work on the cookie alone; invitation and
    password links unchanged.
19. `GET /api/health` without signing in; unknown `/api` addresses are 404
    for everyone (previously 401 before signing in); an unknown invitation
    token is 404 (one answer for unknown, used or expired); `robots.txt`
    disallows everything; unknown files (anything with an extension) are
    404 rather than the app shell.

Not done / to know:

- After this goes live everyone is signed out once (the old token is no
  longer accepted from the browser) and simply signs in again.
- The "Alka Vida has been updated since it was started" banner appears if the
  web app is rebuilt while the server keeps running; restarting fixes it.

### UX review build, 11 Oct 2026

From the UX review of 10 Oct (project doc `claude/ux-review-oct-2026.md`) and
the shorter-menu mockups. Everton chose **option A: tabs on the page** (not a
menu that expands in place), then said build the menu, the tidy-ups and the
customer Details split. No migration. **Tests: 452 API + 68 shared, all
passing** (new: "UX review, 11 Oct 2026: the Stock page" in `trucks.test.ts`).
Walked in a browser as admin (laptop and phone), office user, driver and
portal customer.

**Menu (App.tsx).** 13 links instead of 23: + New order, Today; Sales: Orders,
Customers; Deliveries: Delivery rounds, Tomorrow's reminders; Money: Invoices,
Payments; Stock: Production, Stock, Purchasing; a rule; Reports, Settings.
A section named `RULE` prints a line instead of a heading. The sidebar is
`position: sticky`, full height with its own scroll, so it never scrolls
away (it fits a 768px laptop screen exactly). The rest became tabs
(`components/SectionTabs.tsx`, each tab still its own address, `also` keeps
the menu item lit):

- Orders: Orders · Standing orders · Quotes (the accepted-quotes count moved
  to the Quotes tab, and the Orders menu item).
- Customers: Customers · Messages & news.
- Invoices: Invoices · Credit notes.
- Stock: Stock levels · Count · Bottle pool.
- Purchasing: Purchase orders · Suppliers · Raw materials.
- Settings: one page of cards, `/settings` (`pages/SettingsHub.tsx`):
  Products & pricing, Delivery zones, Emails & ordering, Invoices & payments,
  People & logins (admin) / Employees (office). Each of those pages has a
  "← Settings" link (`BackToSettings`).
- Statements is no longer a menu item or page: `/statement` redirects to
  Invoices. The dashboard's links that went there now go to Invoices, or to
  the customer's Invoices & statement tab.

**Statement… (`components/StatementDialog.tsx`).** Everton: the customer
screen did not ask for dates. The customer page's top "Statement PDF" (an
all-time statement, no questions) and "Send statement by email" under More
are replaced by one **Statement…** button: quick choices (This month, Last
month, Last 3 months, This year, Everything, Choose dates), From/To boxes,
"More choices" (show, invoice state), a line saying what the period comes to
("N entries … Balance due $X"), then **Download PDF** or **Email it…** (send
to, blank = the record's address). Same dialog on the Invoices page, where it
first asks which customer. The Invoices & statement tab's on-screen statement
is unchanged; its button now reads "Download PDF".

**Tidy-ups.**

- Today: the low-stock panel is **Running low**. "Needs a decision" on the
  dashboard now shows only what the top bar counts (applications and
  approvals), and only when there is something, so the two never disagree.
- Stock levels: the 5-gallon bottle charge product is no longer listed as
  stock (`audits.stockSnapshot` leaves out `is_bottle_charge`; also the stock
  count). New **On trucks** column from `trucks.goodsOnTrucks`: for each
  open round with a loading whose returns are not in, loaded (with
  additions) less delivered. The bottle-pool table moved to its own tab.
  Movements show the latest 10 with "See all movements (n)". Page height
  3,450px → about 2,600px (the raw materials table is the rest).
- Raw materials: each row has Edit and a **More ▾** menu (Batches, Record
  usage, Add a supplier, Delete) instead of five buttons; 78 buttons → 33.
- New order and Production no longer offer the 5-gallon bottle charge as a
  product; on an order it still comes from the empties box.
- Export buttons all read "Export to Excel".
- Page language is `en-JM`. Note: Chrome and Edge draw date boxes in the
  browser's own language, not the page's, so a browser set to English
  (United States) still shows mm/dd/yyyy. Setting the browser's language to
  English (United Kingdom) or (Jamaica) shows dd/mm/yyyy.

**Customer Details in four parts (CustomerForm `part`, CustomerRecord
`PARTS`).** Contact & delivery (customer type, the business/person, where we
deliver, driver notes, notes) · Billing (price list, terms, invoice cycle,
GCT, walk-in) · Emails (the automatic emails) · Addresses & prices (other
addresses, special prices). Each part has its own "Save …" button and saves
the whole record with the other parts as last saved, so an unsaved change on
one part is never saved by another. The part is in the address
(`?tab=details&part=billing`). Add customer still shows everything on one
page.

Not done / to know:

- Not built from the review: the Stock page's "on waiting orders / free to
  sell" figures shown in the mockup, and per-row tidy-ups beyond Raw
  materials.
- Tabs sit above the page title (the existing pattern), not under it as in
  the mockup.

### Statement: order and bottle note, 11 Oct 2026

- Same day: invoices (then credit notes) come before payments
  (`ledger.getStatement` orders by date, then type, then time). A payment
  keyed with just a date read as midnight and sat above its invoice, so the
  running balance dipped below zero for a line.
- The statement PDF's four-figure bottle box (held at start, delivered,
  collected, held now) is replaced, at Everton's wording, by
  **OUR 5-GALLON BOTTLES WITH YOU** and the count at the end of the period,
  with a very small grey note: "These are to be returned or purchased at
  $X each." X is this customer's price for the bottle charge product (price
  list or special price, else standard), GCT included as every statement
  amount is (GCT-exempt customers see it without). Printed only when they
  hold some of ours; bottles they bought are not mentioned. The on-screen
  statement is unchanged. Test: "Statement wording, 11 Oct 2026" in
  `trucks.test.ts`. Bottle ownership decisions: project doc
  `claude/bottle-charge-decisions.md`.

### Invoice and statement layout, 11 Oct 2026

Everton sent his QuickBooks invoice and statement as the model, asking for
the logo on both, bank details on statements that carry a balance, and
attention to type sizes, spacing, flow and readability. Mock-ups approved
the same day. All in `documents.ts`; no data changes.

- Shared header (`docHeader`): title in blue top left (INVOICE, CREDIT NOTE,
  STATEMENT, INVOICES ENCLOSED), the company block under it (Alka Vida,
  White Marl, Unit 7, St Catherine, GCT Registration No. 003-948-412 -
  `COMPANY`, taken from the QuickBooks invoice), email / phone / website in
  a second column, the logo top right.
- A light blue band (`band`) for who it is for. Invoice: Bill to and Ship
  to, a dashed line, then Invoice details in two columns (number, date, due
  date; terms, order no., customer PO, period, GCT exemption).
- Invoice lines: #, Date, Product or service (bold), Description, Qty,
  Rate, Amount, Tax (GCT / Exempt). Totals on the right: Subtotal, "GCT @
  15% on $X", Total and Balance due in large bold, "Paid in Full" in green
  when settled. Bank details and the note to the customer on the left
  (`paymentColumn`, from the same setting as before; "Electronic Transfers"
  bold, "Note to customer" a size larger). Credit notes show plain amounts
  under their own title, no bank details.
- Statement: band with To on the left and statement date, period, terms
  and **Total due (JMD)** on the right; the ledger under a blue heading
  strip with "Balance forward" first and short descriptions ("Invoice
  INV-001001", "Payment, INV-001000"); Balance due; our bottles with them;
  the age strip Current / 1-30 / 31-60 / 61-90 / 90+ days past due / Amount
  due (the query now splits 61-90 from over 90); bank details only when
  something is owed.
- Dates on documents are dd/mm/yyyy (`dmy`); emails keep "5 Oct 2026".
- One small line pinned at the foot of each page (`smallPrint`).
- The several-invoices PDF has a matching cover page.
- Test changed on purpose: trucks.test Point 5 expects "Electronic
  Transfers" without its colon (set as a heading).


### New sale, one screen, 11 Oct 2026

Everton's redesign of New order, worked through as mockups first (Design
canvas "Alka Vida order screens", round 3 is what was built). His rulings:
products from a **drop-down, product first then size** (several products
will share a size); **one screen** for walk-ins and account customers, with
a type-in customer search and a **Walk-in** button beside it; account
customers' **payment at the end**, where collecting now or later is decided;
money taken before delivery **sits as credit** and goes against the order's
invoice when it is raised; customers can prepay or overpay; when a customer
is chosen **their address shows**, with the other addresses to choose from;
the finish button is **green like QuickBooks** (`--go: #108000`, 5.1:1).

Screen (`pages/NewOrder.tsx`, styles under `.ns` at the end of styles.css):
- Strip across the top: Customer (CustomerPicker + Walk-in, or the chosen
  customer with price list / terms / balance chips and Change), How it goes
  out (Taking it now = Counter, Collecting later = Pickup, We deliver =
  Delivery), date, their PO. Under it: Deliver to (main + extra delivery
  addresses, round note follows the address's zone) and Bill to (the billing
  address, else the main one). Walk-in: name / phone / email inline; name +
  phone puts them on file as a walk-in (found again by name + phone).
- Products: a row per line, Product drop-down then Size drop-down. Product
  and size come from the product NAME (`splitName`: the size at the end of
  the name, e.g. "Alka Vida Purified 500ml" -> "Alka Vida Purified" /
  "500ml"); a product with one size fills the size in. Qty selects on focus,
  Enter goes to the next product. Rate stays editable per line. Empties box,
  note (to the driver), Repeat as before.
- Right: totals, then Payment. Account: Now / On delivery (only when we
  deliver) / On account, defaulted from their terms. Now: method, amount for
  this order (default = total less spare credit), reference, tick older open
  invoices. Walk-in pays in full; cash received shows change. Receipt PDF
  downloads after a counter sale; emailed if there is an address.

Server:
- Migration **023**: `payments.order_id` (the order money came in with, a
  reference only) and `customer_orders.pay_when` ('Now' | 'On delivery' |
  'On account').
- `payments.applyAccountCredit(t, actor, invoiceId)`: a new invoice uses
  money on the account - first what was paid with an order it bills, then
  other money only as far as it is more than their other open invoices owe
  (real credit). Money paid with ANOTHER order still to be delivered is kept
  for it. Walk-in records are never touched. Called after `markStop` commits
  (wrapped, never blocks a delivery - invariant 3) and inside
  `invoiceAndTakePayment` (counter sale, collection). Cycle invoices keep
  using `applyToInvoice`, which now also takes order-linked money first.
- `delivery.owedAtStop`: what the driver collects = invoice total less money
  on it from outside this round (or, before delivery, the order total less
  what was paid with it / spare credit). The driver's stop shows "less $X
  already paid or in credit" and what the office agreed (`pay_when`).
- `POST /api/orders` takes `payment` {amountCents, method, reference,
  allocations to older invoices, sendReceipt}: method checked before the
  order is made; the rest kept for this order. `POST /api/counter-sale`
  takes `olderPayment`, `reference`, `sendReceipt`, and returns `paymentIds`.
- `customerHistory` returns `keptForOrdersCents`; `customerPrices` returns
  `size`; the customer list returns `is_walk_in`; a walk-in may be put on
  file without an email address.

Tests: 529 passing (68 shared + 461 API). New `test/orderpayments.test.ts`
(8). october.test "statements filtered by invoice state" now uses its own
customer, because earlier tests leave money on the shared ones and that money
is now (correctly) used by the next invoice.

Not done: a separate "note on the invoice" (orders have one note, which the
driver sees); a product line / size field on Products & pricing (the split
comes from the name - name new products "<product> <size>").

### Lists: status drop-down, sort by heading, batch actions, 11 Oct 2026

Everton: filter by status **with a drop-down, like the statement's** (not
buttons with counts), **sort by every heading**, and **batch actions like
QuickBooks' invoice list** on the customer page and Invoices, Payments,
Purchase orders, Credit notes, etc.

Shared pieces: `web/src/components/ListTools.tsx` (`StatusSelect`, `useSort` +
`SortTh` - click a heading A-Z / lowest first, again to reverse, blanks
last, rows keep their own order until a heading is clicked; `useTicks` +
`TickAllTh`/`TickTd`; `BatchBar` - "Batch actions ▾" menu, greyed actions
say why; `sendSummary`). `web/src/lib/invoiceState.ts`: one set of invoice
words for screen and filter, the statement's (Open, Overdue, Partially paid,
Paid) plus Sent, Credit note, Cancelled; Overdue wins over part paid. Styles
at the end of styles.css (`.th-sort`, `.batch-tools`, `.batch-pop`).

Where (the old filter pills were replaced by drop-downs):
- Invoices: status, sort, ticks. Batch: Print (one PDF, any customers),
  Send by email (each customer gets theirs together), Receive payment (one
  customer: opens their Payments tab with those invoices filled in,
  `?tab=payments&pay=id,id`), Mark as sent, Export to Excel. Lists every
  invoice now (status filtered in the browser).
- Customer page: Orders tab (status, sort), Invoices tab (status, sort,
  batch: email together, print, receive payment, mark sent, export - now
  every invoice, from `/api/invoices?customerId`), Payments tab (show:
  against an invoice / on account / reversed; sort; batch: print receipts,
  one receipt email, export - every payment, from `/api/payments`).
- Payments: new "Payments received" list (find, show, how, dates - this
  month to start; sort; batch: print receipts, email receipts one per
  customer, export). The on-account list says when money was paid with an
  order still to be delivered.
- Orders: Status drop-down (Waiting and its kinds: on a round, needs a
  round, to collect, late/missed, part delivered, needs approval; Delivered;
  Cancelled; Any), sort, batch: Export, Cancel orders (red; only those not
  delivered; asks why once; each customer told as for one).
- Delivery rounds, Standing orders: status drop-down and sort.
- Customer statement (Invoices & statement tab, and Statements): headings sort too
  (date, type, description, reference, amount); each line's Balance stays the
  balance after that entry in date order.
- Purchase orders: find, status (incl. "Still to come"), sort, batch: Print,
  Email each to its supplier, Export.
- Credit notes: status (Counted / Waiting / Rejected / Counted not sent /
  Sent), sort, batch: Print, Email (counted only), Export.
- Quotes: status drop-down (Out with the customer first), sort, batch:
  Print, Email with accept link, Mark as sent, Export.

Server (`routes/batches.ts`): `POST /api/batch/{invoices|receipts|purchase-orders|quotes}/print.pdf`
and `.../send` with `{ ids }`; send answers `[{label, sentTo?, error?}]`, one
that cannot go never stops the rest. `GET /api/payments` (confirmed payments
with invoice, order, reversal; customerId/from/to). Paperwork drawing split
from the PDF so several go in one document: `drawQuote`, `drawPo`,
`drawReceipt` (paperwork.ts), `printInvoices` and `emailInvoicesByCustomer`
(documents.ts). `unappliedPayments` returns `order_number`, `order_open`.

Tests: 534 passing (68 shared + 466 API); new `test/batches.test.ts` (5).

### Messages to customers chosen by name, 12 Oct 2026

Everton: he could only message a saved list, so one customer meant making a
list first. Now **Send to** on Messages & news › Send a message has
"Customers I choose by name…" (saved lists sit under a "Saved lists" group).
Type a name or phone number (the same `CustomerPicker` as New order), add as
many as wanted, × takes one off. Walk-ins and closed accounts cannot be
chosen, as on lists; opening the screen for one says so.

- No portal post: the "Also show it under News & offers" tick is hidden and
  never sent for chosen customers (a post is seen by everyone).
- One customer: the button reads "Email <name>", the confirm names them.
- Who it goes to shows a WhatsApp button per chosen customer with the subject
  and message typed in, so someone without an email can still be reached.
  Those are not logged under Sent (only emails are).
- Customer page › More › **Send a message** opens `/messages?customer=<id>`
  with them chosen (active customers only).
- Server unchanged: `createBroadcast` already took `customerIds`; the preview
  uses `resolveList({ zones: ['__none__'] }, picked)` so only the chosen come
  back. Sent shows it as "1 chosen customer".

Tests: 535 passing (68 shared + 467 API); new test in feedback.test.ts.

### Customer page redesign and payment numbers, 12 Oct 2026

Everton, comparing with QuickBooks' customer page; mockups on the Design
canvas "Alka Vida customer page" (1, and 2A for weekly/monthly customers).
His rulings: open balance AND overdue shown together; Statement…, New order
and Take a payment grouped in one action; More keeps the rest; one list of
invoices and money received in place of the invoices list + statement;
running balance as an optional tick; payments get numbers ("helps to
identify if errors are made"); weekly/monthly customers keep the box of
deliveries waiting for their invoice above the list (2A, not rows in it);
the Payments tab goes.

Screen (`pages/CustomerRecord.tsx`, styles under "Customer page, 12 Oct
2026" at the end of styles.css):
- Header panel: name, chips (account, zone, price list, terms/cycle, days),
  green **New transaction ▾** (New order, Take a payment, Statement…, New
  quote, New credit note), **More ▾** (Send a message, Edit details, Merge).
  Contact grid: email, phone + WhatsApp link, contact, Bill to (the billing
  address, else the main one), Deliver to (+ other addresses), notes,
  portal. Strip: next delivery, standing orders, 5-gallon bottles.
- **Money summary** (right): Open balance (or In credit) with "N open
  invoices ($x), less $y credit"; Overdue in red when anything is late;
  "Paid, on account" and "Delivered, not invoiced yet (before GCT)" lines.
  Clicking Open balance / Overdue filters the list to those invoices.
- Tabs: Overview, **Transactions**, Orders, Standing orders, Bottles,
  Details. `?tab=invoices` and `?tab=payments` (old links, `&pay=`) open
  Transactions; links elsewhere now say `?tab=transactions`. The Overview's
  "Delivery and contact" card is gone (it is in the header).
- Transactions: the waiting-for-invoice box (cycle customers) on top; then
  Batch actions, Type / Status / Date (this month, last month, chosen dates)
  filters, Running balance tick, Export. Columns Date, Type, No.,
  Description, Amount (+ invoice, - payment/credit note, + reversal), Still
  open, [Balance], Status, actions (Receive payment / Receipt / Change /
  View). Newest first; every heading sorts. Phone: cards.
- `web/src/lib/transactions.ts` (pure, tested in `web/test`): builds the
  list. Counts what the statement counts (not cancelled; credit notes once
  approved; confirmed payments, reversals stored negated). A payment over
  several invoices is several rows sharing one number: ONE line here.
  Change… on such a payment asks which part (each row is changed on its own,
  as before).
- `/api/invoices` also returns `credit_status`, `notes`, `order_numbers`.

Payment numbers (migration **024**, `services/payments.ts`):
- `payments.receipt_number` is now the payment's number, given when it is
  recorded (`RCT-001000` on, sequence `receipt_number_seq`), no longer
  unique per row. `insertPayment` gives one number to every row recorded
  for the same customer in the same transaction (remembered per
  transaction in a WeakMap keyed by the transaction and now(); NOT read back
  from the table, or a split-off part of an older payment recorded in the
  same transaction would lend its number to new money). A part split off
  onto an invoice (`putAgainstInvoice`) keeps its payment's number
  (`receiptNumber` input). Reversals carry the reversed payment's number.
- Migration: drops the unique constraint, renames RC- to RCT-, numbers old
  rows one per (customer, created_at), oldest first, moves the sequence on,
  gives reversals their payment's number. Re-runnable (the test runs it again).
- Receipts are for whole payments: `drawReceipt` takes in every row with
  the chosen rows' numbers; `printReceipts` prints one receipt per number.

Bug fixed on the way: a reversed payment left on the account was still
counted as money on account (`unappliedPayments`, the customer's "on
account" figure, the driver's "already paid", the invoice page) and could be
put against a new invoice (`moneyOnAccount`). All now skip a payment that
has a reversal. Test in `paymentnumbers.test.ts`.

Not done: the Payments screen's "Payments received" list is still one line
per row (it shows the number now); the Statement PDF still references the
invoice a payment went against rather than its number.

Tests: 546 (68 shared + 474 API + 4 web). New: `api/test/paymentnumbers.test.ts`
(7), `web/test/transactions.test.ts` (4); `web` has a `test` script now.

### Everton's round, 15 Oct 2026

Screenshots he sent: portal news picture cropped, Place an order (where the
standing-order switch goes), My orders with the action buttons circled, and
Saks' Order History + order page as the model.

**Orders screen statuses.** The Status filter is now Ready, Out for Delivery,
Partially Delivered, Delivered, Cancelled (`web/src/lib/orderStatus.ts`,
`orderStage`). His ruling: Ready = taken but not on the road yet (needs a
round, on a round not started, or to collect); Out for Delivery = on a round
the driver has started. "Waiting (not delivered yet)" and its sub-filters
are gone; the default ticks Ready + Out + Partially Delivered (soonest first).
The row chip "On the road" now reads "Out for delivery". Customer page ›
Orders uses the same five (history query gained `sheet_started`).

**Multi-select status filters, everywhere** (`MultiStatusSelect` + `passes`
in `components/ListTools.tsx`): Orders, customer page (Orders; Transactions
type and status), Invoices, Payments received, Credit notes, Quotes (default
Draft + Sent), Purchase orders, Standing orders, Delivery rounds, Statement
and the Statement… dialog. Nothing ticked = any. Statements take several
states server-side: `status=Open,Overdue` (`ledger.asStatementStatuses`,
`invoicesInStatuses`; `Statement.status` is now the joined words and
`statuses` the list). `StatusSelect` (single) is still used for the
Transactions date choice.

**Purchasing.** "Still to come" removed from the PO status filter (tick
Draft + Sent + Partially received instead).

**Rounds: money the driver did not split** goes to the customer's OLDEST open
invoice first, then the next; if only this delivery's invoice is open it goes
there; anything left after every open invoice stays on the account
(`settlement.oldestFirst`, used by `settleStop` and shown in the settlement
review as `autoApplied`, "oldest first:" in the Applied to column). A split
the driver did make stands; only the rest goes oldest first. Driver screen
and settlement panel say so. Acceptance scenario 3 now expects the excess on
older invoices first (the no-phantom-duplicate check is unchanged).

**Stock count.** "Date of count" on the count sheet (today, or an earlier
day; not the future). Saving applies at once, for anyone in the office (his
ruling, changing his first answer): `/api/audits/batch` takes `countDate` and
`apply` (default true). A past day is measured at the end of that day in
Jamaica: `system_qty` = stock then (now less movements since), and applying
carries the movements since forward (invariant 16). The sheet shows "System
had on <day>" figures from `/api/stock/snapshot?asOf=`. `POST /api/audits`
on its own still records an Open count for an admin to apply.

**Portal.**
- News pictures: shown whole and centred (`object-fit: contain`, taller lead).
  Uploads sharper: up to 2400px, 92% JPEG, stepped downscaling; a picture
  already small enough (<= 2,200,000 bytes and 2400px) is kept untouched.
- Place an order: "Make this a standing order" switch top right (as on the
  office New order), with Weekly / Every 2 weeks / Monthly. Sent as `repeat`
  on POST /api/orders; the route sets it up after the order is safe
  (`startOwnSchedule`) and returns `standing` or `standingError`. A
  collection needs a date to count from.
- "My orders" is now **Order History** (`pages/PortalOrders.tsx`), Saks-style:
  All / Pending / Completed / Standing orders radios, a period drop-down, one
  row per order (date, number, items, total, status in bold, a bottle tile,
  › arrow). No buttons on the list. The "Standing orders" menu item is gone
  (`/portal/repeats` and `?show=standing` open that filter); the explainer
  text he quoted is removed.
- `/portal/orders/:id` — the order's page: date | number | status, Make it a
  standing order and Cancel order on the right (only before it goes out),
  Items with price and delivered state, Order details (address, date, PO,
  empties, note, invoice link) and Order summary. `GET /api/portal/orders/:id`
  (`portal.myOrderDetail`).
- `/portal/standing/:id` — a standing order's page: Edit (how often, next
  date: `POST /api/portal/recurring/:id/update`, `recurring.updateOwnSchedule`),
  Pause / Start again, Cancel standing order, what comes each time, the
  orders it raised. Quantities are not editable by the customer (the template
  order may already be delivered): the page says to call or WhatsApp.

**Audit log** — Settings › Audit log (admin only, `/settings/audit-log`,
`pages/AuditLog.tsx`, `services/auditlog.ts`, `GET /api/audit-log` and
`/api/audit-log/filters`). Reads `audit_log`: date range (last 7 days to
start), who, record type and action (multi), free-text find (label, details,
name), Show more (cursor `before`), Export. Internal ids are hidden from the
details; records with a page are linked.

**Counter sale / walk-in receipt** is a SALES RECEIPT (`paperwork.drawSalesReceipt`,
chosen in `drawReceipt` when a payment is on a Counter order's invoice):
items with qty, unit price, amount; subtotal, discount, GCT, total; "Paid by
<method>", anything else paid at the same time, "Still to pay" or "Paid in
full"; account balance only for account customers. Emailed receipts use the
same PDF. The walk-in record's placeholder phone is not printed.

Tests: 558 (68 shared + 486 API + 4 web). New `api/test/oct15.test.ts` (12);
`inventory.test.ts` movement tests rewritten for carry-forward.

Not done / to watch: the settlement review's oldest-first preview and the
real settlement agree because both read the ledger, but a payment taken in
the office between review and settlement changes where the money goes.

### How staff hear about orders, 15 Oct 2026 (evening)

His question: "how is the staff alerted when an order is placed by a customer?"
Answer was: they weren't. His rulings: every order (office or portal) comes in
**Pending**; it is **Ready** once the office logs the truck load for its round
(or someone marks it ready, e.g. a collection); push and email to admins for
everything in Needs a decision; a declined delivery-day request is either
moved to a date the admin picks or cancelled.

**Order stages** (`web/src/lib/orderStatus.ts`): Pending, Ready, Out for
Delivery, Partially Delivered, Delivered, Cancelled. Ready = `ready_at` set
(⋯ › Mark ready / Mark ready to collect; "Not ready yet" undoes it) OR the
order's open round has a `round_loads` row (`load_logged_at` in listOrders,
customer history and the portal detail). The Status column shows the stage
chip with the old words ("On a round", "Needs approval"…) underneath.

**Orders overview tiles** above the list: New orders (Pending; "N new
online"), Ready, Out for Delivery, Delivered (today). A click filters to it.
**Menu count** on Orders: online orders with `seen_at IS NULL`
(`/api/pending-counts` → `newOrders`, shown before accepted quotes; refreshed
every minute too). The Orders screen marks what it shows as seen
(`POST /api/orders/seen`) and puts a yellow "New" chip on them for that visit.
Office-entered orders are seen on creation.

**Portal delivery days.** `orders.deliveryDaysFor(customer, address)`:
another address in another zone → that zone's run days; else the customer's
own days; else their zone's run days; none = any day. Place an order shows
"Next delivery day" + the next dates on their days, and "Another day… needs
our OK" (`GET /api/portal/delivery-days`). `createPortalOrder` marks a
delivery on any other weekday `needsReview` with `reviewReason: 'SpecialDay'`
→ approval request **SpecialDayOrder**, not put on a round. Collections are
any day. Needs a decision shows Approve that day / Change the date / Cancel
order (same-day orders also get Change the date and Cancel):
`reviewApproval(..., { deliveryDate, cancel })`. The customer is emailed
`sendDeliveryDayEmail` (booked for <day>) or the cancellation email.

**Push notifications** (`services/push.ts`, `services/alerts.ts`,
`web/public/sw.js`, `web/src/lib/push.ts`, `components/NotificationsCard.tsx`):
- No library. VAPID key pair made on first use and kept in system_settings
  (`vapid_public_key`, `vapid_private_pem`) — nothing to set on Railway.
- The push is an EMPTY knock (no payload, so no encryption); the service
  worker fetches `GET /api/push/inbox` with the person's cookie and shows
  their unread notes; with none unread it re-shows the latest (same tag) so
  a phone always has something to show. 404/410 forgets the device.
- Turn on: My account & notifications › Notifications (and a "Turn on
  notifications" nudge on Today until on or dismissed). Admins also have
  "Email me about Needs a decision" (`users.decision_emails`).
- `runAlerts` every 15 s (and kicked after POSTs): new portal orders → push
  to admins + office; pending approval_requests and customer_applications →
  push + email to admins; load additions → push to the round's driver.
  `staff_alerts_sent` makes each once; only events after `alerts_since`.
  An order waiting for a decision is announced once, as the decision.
- Needs https or localhost; iPhone needs iOS 16.4+ and Add to Home Screen
  (`manifest.webmanifest`). Not testable in the sandbox's headless browser
  (permission always denied there): the server side is tested, including
  verifying the VAPID signature; try it for real on the Railway site.

Also fixed: the Today screen's Needs a decision card called every non-discount
request a "Credit note".

Tests: 564 (68 + 492 + 4). New `api/test/alerts.test.ts` (6).

### Managing notifications, 15 Oct 2026 (late)

Everton asked for all four: a switch per kind, quiet hours, a devices list
with Remove, and admins setting other people's.

- Kinds (`push.ALERT_KINDS`): `orders` (admin + office), `decisions` push and
  `decisionEmails` (admin), `load` (driver). `runAlerts` sends each only to
  those with it on. `setAlertSettings` changes only the kinds the person's
  role can have; your own, or anyone's for an admin.
- Quiet hours (`quiet_from`/`quiet_to`, Jamaica time, may run over midnight;
  `inQuietHours`): the note is still written but not knocked
  (`knocked_at` null); `knockHeld()` (each alert run) knocks once when the
  quiet hours are over, and the phone then shows what was held. Emails are
  not held.
- Devices: My account lists them ("this device" marked), Remove deletes the
  subscription (removing this device also unsubscribes the browser). An admin
  can see and remove anyone's from Settings › Notifications.
- My account › Notifications (`components/NotificationsCard.tsx`) and
  Settings › Notifications (`pages/NotificationSettings.tsx`, admin only).
  Routes: `GET/PATCH /api/me/alerts`, `DELETE /api/push/devices/:id`,
  `GET /api/alert-settings`, `PATCH /api/alert-settings/:userId`,
  `GET /api/alert-settings/:userId/devices`.

Tests: 567 (68 + 495 + 4); 3 more in `alerts.test.ts`.

### Bottled brands and the customer upload, 16 Oct 2026

Everton's rulings: Alka Lyfe and Sunra are the local distributors (each on
its own prices); Treasure Isle buys the brand overseas and is treated as a
distributor for its price. We bottle for Alka Lyfe (brands Alka Lyfe and Sky
Drops), Melkleen (Cool Cool) and Living Hope (Living Water; Living
Possibilities is the same customer, Living Hope going forward). **Third-party
products are never sold to anybody but the customer they are bottled for.**
Melkleen and Living Hope buy no Alka Vida products "so far".

**Who may buy what** (`services/brands.ts`, migration 027):
- A product of an Owned brand, or with no brand, is for every customer whose
  `buys_own_brand` is true (the default). A product of a Third-Party Co-Pack
  brand only for customers linked to it in `customer_brands` (any number per
  customer) while the brand is `active`. The bottle charge is never held back.
- `productAvailableSql(p, customer)` filters `customerPrices` (New order,
  quotes, credit notes, the portal, special prices all read it) and
  `GET /api/products` for a customer login. `?for=walkin` (New order with no
  customer) = own products only (`ownProductSql`).
- `assertAvailable` runs inside `resolveLines`, so orders, edits, quotes,
  counter sales and standing orders all refuse a product the customer may not
  buy. `editOrder` passes the lines already on the order (`alreadyOnIt`) so an
  order taken before a brand was unlinked can still be changed. A standing
  order that hits it is reported as a problem, like any other.
- The old single `customers.brand_id` is kept; a co-pack brand in it was
  copied into `customer_brands`.
- Screens: Products & pricing has a **Brands** panel (add, rename, retire;
  "Ours" / "Bottled for a customer", who it is linked to) and a brand
  drop-down under each product. A customer's Details has a new
  **Products & prices** part (Addresses is now its own part): "Can order Alka
  Vida products" and tick boxes for the bottled brands, above Special prices
  (whose product list is now only what they may buy).
- Routes (`routes/brands.ts`): `GET/POST /api/brands`, `PATCH /api/brands/:id`,
  `GET/PUT /api/customers/:id/brands`.

**Customer upload** (`services/imports.ts`, `pages/CustomerImport.tsx`,
Customers › Upload customers, `/customers/import`):
- Reads the merged file as edited: the .xlsx itself (`lib/sheetfile.ts`, a
  small zip/XML reader on the browser's DecompressionStream - no library) or a
  CSV. `lib/customerUpload.ts` finds columns by heading, in any order; uses
  the "Customer Upload" sheet, and "Open Items" for each customer's open
  QuickBooks invoices and unapplied payments.
- `POST /api/customers/import { rows, asOf, holdAutoEmails, dryRun }`. The
  screen checks first (dry run: row by row, nothing written), then "Bring them
  in" is ONE transaction - all or nothing; any row with a problem stops it.
- A name already on file (active) is skipped, never overwritten, so the file
  can be uploaded again. Customer Type: Individual/Corporate; Distributor =
  Corporate on the "Distributor" price list (warning if there is none);
  blank = Individual with a warning. Unknown zones and bottled brands are
  ADDED (listed in the preview so a misspelling shows). Days "Mon, Thu",
  "Monday and Thursday", "Mon/Fri". Phone and Mobile are kept together in
  `phone`; no phone or email is allowed for an import (a warning).
- Opening balances: when the customer's Open Items add up to the Opening
  Balance column, each open invoice becomes an invoice `OB-<QuickBooks no.>`
  with its date and due date, no lines, `is_opening_balance`, lifecycle Sent,
  no GCT (QuickBooks already charged it); each unapplied payment becomes an
  unattached payment (method Other, kind "Opening credit") = credit on
  account. Otherwise one line dated "as of". Items that net to zero bring in
  nothing. The invoice PDF and page show "Balance brought forward".
- "Hold automatic statements and reminders" (ticked by default) turns
  `auto_statements`/`auto_reminders` off for those customers so nobody is
  emailed the day they arrive.
- Tried end to end with the real file (265 customers, J$1,713,610.36, ties to
  the Collections Report). The real file is NOT in git (the repo is public);
  `web/test/fixtures/sample-upload.xlsx` is made-up customers.

Tests: 583 (68 + 507 + 8). New `api/test/brands.test.ts` (12), `web/test/upload.test.ts` (4).

**Upload file v2 (16 Oct 2026, later).** Everton added the 1506 Customer List
(delivery day, credit terms DOR/EOM/15 days/FOC, 5-gallon price, green =
"invoice urgently"), the Delivery Area list (zone blocks by day) and the A/R
Ageing Summary at 16 Oct (balances now J$3,115,278.10 - the collections
report had left out current invoices). The upload now also reads:
- Payment Terms (free text, the usual ones recognised) and Invoice Cycle
  (Every delivery / Weekly / Monthly; Weekly and Monthly force Due on
  receipt). EOM on his list = Monthly.
- Delivery Instructions (gate codes) and Notes (added above the
  "Brought across" line).
- Open Items "Description": printed on an opening invoice with no QuickBooks
  number (the "current balance" and ageing-bucket lines).
- "Check" and "Sources" columns are reference only and ignored.
Zones are Everton's to set up: the file carries a draft from his Delivery Area
list (Portmore/Downtown Mon, Red Hills/Uptown Tue+Thu, New Kingston/Cross
Roads Wed, Downtown Fri - "we go downtown twice"). His rule: the delivery
DAY supersedes the zone; the app already works that way (a customer's own
days come before their zone's run days in `orders.deliveryDaysFor`).
Tests: 1 more API, 1 more web.

**No pricing from the upload (16 Oct 2026).** Everton: "please do not change
any pricing mechanisms in the systems, the lists aren't perfect and needs
updating by me before." A standing-discount feature (migration 028) and the
upload setting 5-gallon special prices were built and then removed the same
day; 028 is now an empty migration kept for numbering. The upload sets no
prices and no discounts; the 5-gallon price and free-of-cost columns in the
file are reference only (FOC customers are charged and discounted 100% by
hand; Kool 97FM is billed and offset as marketing spend). It still puts a
"Distributor" customer on the Distributor price list.

**Upload file v3** uses the QuickBooks Open Invoices report (16 Oct, 4:41 pm,
J$3,054,018.29) for every opening invoice and unapplied payment; the 3:00 pm
A/R Ageing's extra pennies (J$0.25 in all) are folded into each customer's
latest invoice; larger differences are flagged (payments posted in between).

Tests: 585 (68 + 508 + 9).


---

## The public website at alkavidaja.com (21-22 Oct 2026)

Everton: "migrate the app and guide customers into our ecosystem" - one
access point at alkavidaja.com, with login and customer interaction. Rulings
(21 Oct): ONE SITE served by the app (GoDaddy Website Builder and the JotForm
retired; point the domain at Railway); guests can order without an account
("quick order, then account"); show listed prices; separate pages, not one
long home page; the About page keeps the ORIGINAL copy word for word; the
business number is 876-528-6112. Mockups: https://claude.ai/artifact/7EpDVWC4XjzpDdFZ5ZH6Ph
(project doc claude/landing-page-oct-2026.md). Then: "build for the team to
see and generate feedback".

Web (`packages/web/src/site/Site.tsx`, `site.css`, all scoped under `.site`):
- Pages: `/` home (signed out only; signed in, `/` is still the app), `/water`,
  `/delivery`, `/your-account`, `/business`, `/about`, `/contact`, `/order`.
  `SITE_PATHS` in Site.tsx; App.tsx `Routed` shows them signed in or not.
- `/sign-in` is the old sign-in page (`?forgot=1` opens "reset password");
  any other address signed out still shows sign-in (session-expiry return).
  The home page and Your account carry their own sign-in form.
- Live from the system, never typed twice: products and LISTED prices (each
  product's own price - what a walk-in or a customer with no tier pays; tier
  prices are never public), zones with run days (Delivery page "When do you
  come to my area?"), WhatsApp number (Settings, else 876-528-6112).
  Own-brand products only (`ownProductSql`), never co-pack, never the bottle
  charge. GCT 15% shown on the order estimate, prices "before GCT".
- Size photos: `packages/web/public/site/<size>.jpg` (5gal, 5l, 1.5l, 500ml,
  280ml - see README.txt there); a drawn bottle until then.
- Contact form opens the visitor's own email (mailto) - no mail from the page.

API:
- Migration 029 `website_orders` (+ `website_order_seq`, refs WEB-000001).
- `services/website.ts`: `siteInfo`, `submitWebsiteOrder` (validates, own
  products only, hidden "website" field for robots), `listWebsiteOrders`
  (with `possible_matches` by email or last 7 phone digits),
  `bookWebsiteOrder` (ADMIN: new customer from what they typed, or an
  existing one; creates the order with `createOrder` - Delivery/Pickup,
  pay on delivery, note "Website order WEB-…: will pay cash/by transfer",
  empties 0 when "first 5 gallon, no empty" so the bottle charge applies;
  if they ticked "Open an account" and gave an email: login + invitation +
  the approved email), `declineWebsiteOrder` (ADMIN).
- `routes/website.ts`: PUBLIC `GET /api/public/site`, `POST /api/public/order`
  (5 per 10 minutes per address); office `GET /api/website-orders`; admin
  `POST /api/website-orders/:id/book` and `/decline`.
- Needs a decision: website orders sit under "New accounts and website
  orders" (`components/WebsiteOrderRow.tsx`); badge counts and the dashboard
  include them; admins get push + email ("website-order" alert kind).

Tests: 595 (68 + 518 + 9). New `api/test/website.test.ts` (10). The alerts
"quiet hours" test can fail if run across midnight Jamaica time; rerun it.

Still to do / to decide: real case prices (Everton is updating pricing
himself); zones and days; the photos; real Privacy Policy and Terms text;
then point alkavidaja.com at Railway (GoDaddy DNS: CNAME www -> Railway, and
the root via forwarding or Railway's instructions) - keep the MX records so
orders@alkavidaja.com keeps working. Set PORTAL_URL=https://alkavidaja.com on
Railway once the domain is live, so emailed links use it.

---

## Map pins and sorting a round's stops (23 Oct 2026) - stage 1

Everton: "a process of sorting the stops on the route for the driver
optimally" (openmapquest had come up); it should sort at the start and work
offline. Mockups: https://claude.ai/artifact/R29KPiZ4k4JMKEfpt6SEUX; project
doc claude/route-sorting-oct-2026.md. His ruling: do both stages, stage 1
first (pins + sort). Stage 2 (the whole driver app working with no signal)
is still to do.

- Migration 030: `lat`, `lng`, `location_accuracy_m`, `location_source`
  (Driver / Office / Link), `location_set_at`, `location_set_by` on
  customers (main address) and customer_addresses (each extra address).
  The plant is settings `plant_lat` / `plant_lng`.
- `shared/src/routeorder.ts`: straight-line sort (nearest neighbour + 2-opt,
  from the plant and back), `tourKm`, `parseLatLng` (plain "lat, lng", @,
  q=, !3d!4d links), `inJamaica`. In shared so the phone can use it offline
  in stage 2.
- `services/locations.ts` + `routes/locations.ts`:
  - `GET /api/settings/routing` (plant + whether road sort is on),
    `PUT /api/settings/plant-location` (admin; lat/lng or pasted text).
  - `GET /api/customers/:id/pins`, `PUT /api/customers/:id/pin` (office;
    lat/lng, `text` = link/coordinates - short maps.app.goo.gl links are
    followed server side - or `clear`).
  - `POST /api/stops/:id/location` (driver at the door; their own round only;
    refused when the phone's fix is worse than 200 m). Lands on the address
    the order goes to.
  - `POST /api/delivery-sheets/:id/sort` {method Road|Straight} -> proposal;
    `.../sort/apply` {order, saveAsUsual}. Only before the round starts
    (started_at) - then locked. Drivers only on their own round, and never
    saveAsUsual. Stops with no pin go last.
  - Road sort = openrouteservice optimisation (VROOM) when ORS_API_KEY is set
    (Railway variable, or a line in "Alka Vida settings.txt"; documented in
    the example file). Max 50 stops. Any failure falls back to straight line
    with a note saying why.
- Web: `components/MapView.tsx` (Leaflet 1.9.4 + OpenStreetMap tiles; new
  dependency in packages/web), `SortStopsPanel` (round page before start, and
  the driver's route before start), `LocationPinsPanel` (customer › Details ›
  Addresses › Map pins), `StopLocation` ("Save this location" on the driver's
  stop; a pin taken with no signal waits in localStorage
  `alkavida.pendingPins` and is sent later), `PlantLocationPanel` (Settings ›
  Delivery zones). Rounds show a "no map pin" chip; the driver's stop has a
  Directions button (Google Maps) once pinned.

Tests: 608 (74 shared + 525 API + 9 web). New `shared/test/routeorder.test.ts`,
`api/test/locations.test.ts`.

To switch on road sorting: free account at openrouteservice.org, put the key
in "Alka Vida settings.txt" as ORS_API_KEY=... (and on Railway as a variable).

**Customers drop their own pin when they sign up (23 Oct 2026).** Everton:
"make the save pin a part of the account opening process for customers".
- Migration 031: location_source may also be 'Customer'; customer_applications
  and website_orders get lat, lng, location_accuracy_m.
- `components/PinPicker.tsx` ("Help our driver find you", optional): "I'm
  there now: use my location" (phone GPS) or pick/drag on a map. On Open an
  account (Register) and on the website's quick order when delivering.
- `registration.publicPin` validates it (in Jamaica, else a plain message);
  approving an account request / booking a website order as a NEW customer
  copies it to the customer as source 'Customer'.
- Needs a decision shows "They dropped a pin ... see it on the map".
- The driver's stop: a 'Customer' pin is used for sorting, but the driver is
  asked to "Save the exact spot" at the gate, which replaces it. The
  customer page says "Dropped by the customer when they signed up".
Tests: 610 (74 + 527 + 9).

---

## Recording a sale or delivery on an earlier day (23 Oct 2026)

Everton: "we need to be able to enter invoices for prior days ... set it as
3 for now and change to 1 down the line. Admins should have the right to
enter for any date."

- Migration 032: `customer_orders.recorded_late`; setting `backdate_days`
  (default 3), edited in Settings › Invoices & payments ("Recording an
  earlier day", admin only, 0-31).
- `counter.recordPastDelivery` (POST /api/past-delivery, admin/user): the
  order (order_date, requested date, fulfilled_on), the invoice (invoice_date,
  so the due date runs from it) and any payment taken are dated the day it
  went out. how = Delivered (delivery_mode Delivery, `noRound` - never on a
  round) or Collected (Pickup). Office staff refused beyond backdate_days;
  admins any day; never a future day. Walk-ins still pay in full.
  Weekly/monthly customers: no invoice now - marked delivered that day and
  picked up by `cycles.pendingDeliveries` (recorded_late orders count like
  collections) for that week's/month's invoice; money taken sits on account.
- `invoiceAndTakePayment` takes `on` (date) for the invoice, payments and
  fulfilled_on; `createOrder` takes `noRound`.
- New sale: "It already went out on an earlier day" tick (account customers
  and walk-ins) with "Went out on" (min = today - backdate_days for office
  staff, none for admins; max today); modes become "We delivered it / They
  took it"; payment "Paid at the time / On account"; no round, no repeat,
  no older-invoice payments. Button "Record it for <day>".
Tests: 615 (74 + 532 + 9). New `api/test/pastdelivery.test.ts`.

**Fix (23 Oct 2026, evening): website page clashed with Delivery rounds.**
The website's delivery page used `/delivery`, which is also the office's
Delivery rounds screen, so signed-in staff landed on the website. The
website page is now `/how-we-deliver`; `web/test/sitepaths.test.ts` fails if
any website address ever matches an app route again.

## Empties on the settlement, and who loaded the truck (23 Oct 2026, late)

Everton, after further testing:
1. "If the driver delivers to a customer and lists empty bottles collected,
   they don't come back on the settlement report."
2. "When logging the loading, the user making the note should not be
   selecting staff as the loader unless it is an admin user; it should
   automatically record the user confirming from their profile. For the
   admin, it should be a drop-down from office users if not themselves."

**1. Empties.** The stop always saved them (`bottles_empties_picked_up`);
the settlement screen simply never showed them, and its "Empty bottles
returned" box started blank (so a round settled without a bottle count).
- `settlement.getSettlementReview` now returns `bottles` (fullOut,
  emptiesFromStops, emptiesFromCollections, emptiesRecorded, lostDamaged,
  counted, variance) and, once Completed, `settledCash` (handed in,
  variance, notes).
- Settlement screen: a **Bottles** column per stop ("3 full out · 2 empties
  back · 1 lost"); "Empty bottles returned" defaults to what was counted off
  the truck, else to the empties recorded, until someone types; new lines
  Empties recorded across stops / Empties returned / Empties difference. A
  settled round now shows its cash and bottle reconciliation read-only (it
  used to show nothing).
- `reports.roundsReport` "Empties recorded" now includes empties from
  collection stops, as settlement always did.

**2. Loader.** Loaders are now office LOGINS, not employees.
- `trucks.resolveLoader`: office staff (`user`) are always the loader,
  whatever is sent; an admin sends `loaderId` (an active admin/user login),
  blank = themselves; anything else is refused ("choose who loaded it from
  the office logins"). Used by `loadRound` and `addToLoad`. Legacy
  `loaderIds[0]` is still read for an admin. Stored as a one-element
  `loader_ids`/`loader_names`, so the loadings report is unchanged.
- `loadingSummary.loaders` lists active admin/user logins (job_title
  Administrator/Office) for the admin's drop-down.
- `Truck.tsx`: the employee tick-boxes are gone. Office staff see "Loaded by
  <their name> · recorded from your login"; admins get a drop-down, "Me
  (<name>)" first. `loaderWords()` reads "Loaded by X" when the person who
  logged it loaded it, else "Logged by X; loaded by Y".
Tests: 617 (74 + 533 + 10). trucks.test.ts updated for loaders and a new
describe for empties on the settlement.

## Documents open in a new tab (23 Oct 2026, late)

Everton: viewing a receipt (Payments, customer transaction history) downloaded
it instead of showing it; "all viewing of statements, invoices and receipts
should be opened in a new tab instead of the same tab."

- Every PDF route now sends `content-disposition: inline` (was `attachment`),
  keeping the filename, so the browser's viewer shows it; its own buttons
  save or print it.
- `lib/api.ts` `openPdfPost(path, body, filename)`: for the POST-built PDFs
  (receipts, batch prints). Opens the tab FIRST, synchronously in the click
  (pop-up blockers allow that), then points it at a blob of the PDF; falls
  back to a download if the tab is blocked. Call it before any await in a
  click handler. GET documents use the existing `openPdf(path)`.
- Switched to a new tab: receipts (customer page, Payments - which also gets
  a **Receipt** link on every payment row - and New sale's "View receipt"),
  invoice and credit note PDFs, the Statement dialog and Statement page
  ("View PDF"), batch "Print (one PDF)" on Invoices, Credit notes, Quotes,
  Purchase orders, Payments and the customer page, quote and PO PDFs, and
  the portal's quote/invoice PDF buttons. The portal invoice's explicit
  "Download PDF" button still downloads; CSV/Excel exports still download.
- New sale no longer downloads the receipt by itself after a paid sale: a
  tab can only be opened from a click, so it is the "View receipt" link on
  the confirmation.
Tests unchanged at 617; checked in a browser that receipts and invoices open
in a new tab and show, with no download.

## Printed delivery sheet for a round (25 Oct 2026)

Everton: "even though the app should be available offline, I would like the
ability to download the delivery sheet for the round. Showing customer name,
address, phone number, order, slot for empties collected and slot for if
payment is collected."

- `services/roundsheet.ts` `renderDeliverySheetPdf(db, sheetId)`: landscape
  Letter, stops in visit order (payment-after-delivery stops left out). Per
  stop: customer, phone (stop's, else the address's, else the customer's) and
  contact person; address and delivery instructions; order number and lines;
  To collect = `owedAtStop` (tax-inclusive, less money already paid/credit),
  or "On account" for weekly/monthly customers and orders agreed on account;
  an Empties collected box ("expect N" when the order said); Payment collected
  tick boxes Cash/Cheque/Transfer/None and an Amount line. Then collection
  stops, the round total to collect, and lines for cash/cheques handed in,
  empties returned, driver and office signatures. "On the truck" line when
  the load is logged. Page numbers; repeats the column heads on each page.
- `GET /api/delivery-sheets/:id/sheet.pdf` (admin, user, driver), inline.
- Buttons: round page header "Delivery sheet (PDF)"; driver's My route next
  to each round's "x of y done". Both open in a new tab (his standing rule),
  where it prints or saves - the paper copy if the phone is offline.
- Tests: new `api/test/roundsheet.test.ts` (2).

## Entering the paper delivery sheet (25 Oct 2026)

Everton, on the printed sheet: "can this be entered quickly as a short cut to
settle the round manually?"

- `pages/SheetEntry.tsx`, route `/delivery/:sheetId/enter`, linked from the
  round page's step 3 ("Enter from the paper sheet", office, open rounds with
  stops still to work). Laid out like the sheet: per pending stop What
  happened (Delivered / Not home / Refused / Not delivered / Leave for now;
  payment-only stops: Payment taken / Not paid), Empties collected, Payment
  (None/Cash/Cheque/Transfer, Card when card payments are on) and Amount -
  choosing a payment fills in the amount owed. Empties collection stops:
  Collected / Not collected and a count. Running totals; one "Save the
  sheet"; then "Go to settlement".
- No new API: each row goes through `POST /api/stops/:id/outcome` exactly as
  the driver's phone does (Delivered = every line's remaining quantity, full
  bottles out = the returnable lines), collections through
  `POST /api/collections/:id/record`. Rows are saved one by one; a row that
  fails is listed and the rest still save. Recorded stops show read-only;
  part deliveries, another day and the bottle charge are done on the stop
  itself (Open), as before.

## Go-live: start fresh, customer upload v5, products & prices (25 Oct 2026)

Everton's rulings are in project doc claude/upload-review-25-oct-2026.md and
claude/go-live-cleanup-plan-oct-2026.md. In short: all transactions go; kept
customers keep their information only; red rows in his file are inactive;
tiers follow the customer type (3D Connect Distributor, Tropical Catering
Wholesale); Corporate pays Retail for cases; 5-gallon J$500 Retail, J$600 on
the other tiers; ALD/Sunra/Treasure Isle special prices; client brands seen
only by their client; bottle charge J$1,304.35 + GCT; invoice numbers carry on
from QuickBooks (INV-016393), the rest restart at 001000.

**Start fresh** (`services/cleanup.ts`, `routes/golive.ts`, page
`/settings/start-fresh`, Settings card, admin only).
- `GET /api/start-fresh`: counts of what goes, customers and logins to tick.
- `POST /api/start-fresh { keepCustomerIds, keepUserIds, nextInvoiceNumber,
  confirm: 'CLEAR' }`: ONE transaction. TRUNCATEs every transaction and list
  table (`EMPTIED`, which includes every table referencing them), deletes
  client (non-Owned) brands and their pools, zeroes the bottle pool, deletes
  customers not kept (walk-in always kept; kept ones lose their zone), deletes
  logins not kept (the admin doing it and kept customers' portal logins
  always stay - deletable because audit_log etc. are already empty), setval
  invoice_number_seq to the given number, others to 1000. Audit log restarts
  with one "Start fresh" entry. Keeps system_settings, price_tiers (names),
  Owned brands, material categories/sizes.

**Customer upload** (`services/imports.ts`, `lib/customerUpload.ts`,
`pages/CustomerImport.tsx`):
- New columns Price Tier (must name an existing tier) and Status
  (Active/Inactive; inactive come in `active = false`, auto emails off).
- A name already in the app (active, not walk-in) with NO invoices or
  payments is now 'update': contact details kept; zone, days, tier, terms,
  cycle, brands, status and the opening balance from the file. One with
  invoices/payments is still skipped, so re-running never doubles a balance.
- Opening lines with no QuickBooks number are numbered `OB-yyyymmdd-n`, never
  from invoice_number_seq (which now carries on from QuickBooks).
- `openingItems()` factored out.

**Products & prices upload** (`services/productimport.ts`,
`lib/productUpload.ts`, page `/products/import`, linked from Products &
pricing, admin only). Workbook sheets "Products" (Product Name, Brand,
Bottled For, Size, Bottles per Case, Returnable 5-gallon, Bottle Charge, List
Price, then one column per tier named after it) and "Special Prices"
(Customer Name, Product Name, Price). Dry run then one transaction. Brands
matched by name or created (Co-Pack when Bottled For names a customer, who
must exist - so customers first); the client is linked in customer_brands.
Products matched by name are updated (tier prices replaced). Bottle Charge
row updates the single is_bottle_charge product. Special prices upsert
customer_prices.

**Files** (made from his 25 Oct files; not in git - real customer data):
`Alka Vida_Customer Upload v5.xlsx` (252 customers, 204 active, 48 inactive,
459 open items = J$3,562,488.08, ties to the 25 Oct Open Invoices report;
Changes sheet lists every change from his review file) and
`Alka Vida_Products & Prices.xlsx` (18 products, 11 special prices).
Order on the site: Start fresh -> Upload customers -> Upload products &
prices -> set the five zones' run days. The Receivables report lists active
customers only, so it shows J$3,551,188.08 (the J$11,300 owed by four
inactive customers sits on their accounts).
Tests: 627 (74 + 543 + 10). New `api/test/golive.test.ts` (8).

## Undo a delivery recorded in error (26 Oct 2026)

Everton: two 7 Basiks orders were entered and marked delivered in error and
could not be deleted. Rulings: an administrator's button with a reason; the
order ends up Cancelled.

- `services/undodelivery.ts` `undoDelivery(db, actor, orderId, { reason, dryRun })`,
  admin only. `GET /api/orders/:id/undo-delivery` = dry run (what will
  happen), `POST` = do it (reason required). One transaction:
  - its invoice(s) -> lifecycle **Cancelled** (kept; the reason appended to
    notes; out of balances via the existing views);
  - payments taken WITH it (order_id = the order, delivery_stop_id = its stop,
    or created in the same transaction as its invoice - a counter sale or a
    sale for an earlier day; same `created_at`) are **reversed**; any other
    payment applied to its invoice is moved back to the account as credit
    (`invoice_id = NULL`), never lost;
  - finished goods back on the warehouse (ledger 'in', Adjustment) - for a
    sale with no round, or a stop on a round with no load; on a loaded round
    they stay on the truck and come back at the returns;
  - 5-gallon bottles: `bottles.reverseDeliveryMovement` (the exact inverse of
    applyDeliveryMovement, plus bottles sold) and the order's
    customer_bottle_moves rows deleted;
  - its stop(s), and any payment-after-delivery stops, deleted from the round;
  - order lines' delivered quantities zeroed, order Cancelled, audit entry.
- Refused (credit note instead): a stop on a SETTLED round; an invoice that
  also covers other orders (weekly/monthly); an invoice that already has a
  credit note; an order not delivered (cancel it instead).
- Screen: Orders list, a delivered row shows "Undo…" for administrators; the
  panel lists exactly what will happen, takes the reason, and does it.
- Tests: new `api/test/undodelivery.test.ts` (3).

## Admins change or void invoices at any stage (26 Oct 2026)

Everton: "Admin should also have access to edit invoices at any stage" -
invoice date and due date, prices on each line, add or remove products, and
delete/void at any stage with a reason.

- `invoices.editInvoice` now also takes `invoiceDate`, `dueDate`
  (yyyy-mm-dd; due not before the invoice date). Lines carry their own
  prices (already did) and may add or drop products; at least one line,
  whole quantities, no negative prices. Money is recalculated ONLY when
  lines/discount/GCT are sent, so moving a date never touches the total.
  Refused on a voided invoice. A QuickBooks opening balance with no lines
  (`is_opening_balance`) can only have its dates changed - recalculating
  from no lines would zero it. Still: credit note automatically if the new
  total is below what is paid; audit with before/after (dates included).
  It changes the BILL only - stock and bottles are not adjusted.
- `invoices.voidInvoice(db, actor, id, { reason })`, admin only, reason
  required; `POST /api/invoices/:id/void`. Works on invoices and credit
  notes, at any stage. Nothing deleted: lifecycle -> Cancelled (number kept,
  reason appended to notes), so it drops out of balances via the existing
  views. Payments on it -> `invoice_id = NULL` (credit on the account, never
  lost). Credit notes against it are voided with it; Pending discount/credit
  approvals for it are Rejected. The PDF title reads "INVOICE - VOID".
  For a delivery that never happened use Undo on the order (that also puts
  stock and bottles back).
- Screen (InvoiceDetail): "Change the invoice" panel - dates, per-line
  quantity and price, Remove, Add a product (customer's usual price from
  `/api/customers/:id/prices`), discount, GCT, running new total; only
  changed parts are sent. "Void…" (admin) with what will happen listed.
  A voided invoice shows "Void", the reason, and "nothing owed".
- Tests: new `api/test/invoiceedit.test.ts` (4). 550 API tests pass.

## Total sales, one-click periods, end of day (27 Oct 2026)

Everton: the Sales report "only shows orders paid for and not a total
sales"; wants an end-of-day report and one-click Today / Yesterday / This
week / This month / Last month / This year. Cause: customers invoiced weekly
or monthly (33 in the upload) raise no invoice per delivery, so their
deliveries were missing until the period's invoice - and that invoice was
dated the day it was raised (1 Nov for October).

Rulings: Sales keeps counting invoices by invoice date, PLUS a separate line
for deliveries not invoiced yet; weekly/monthly invoices are dated the LAST
day of their period; end of day = sales, money collected, rounds and bottles,
orders taken + booked for tomorrow; on screen + printable PDF (no email).

- `cycles.raiseCycleInvoices` (mode 'closed'): invoice_date = the period's
  last day (Sunday / month end); due_date = the day it is raised (due on
  receipt, never overdue at birth). "Invoice now" still dated today.
- `reports.notYetInvoiced(db, from, to)`: `pendingDeliveries` in the range,
  counted on the delivery day, after the order's discount, GCT as the
  invoice will charge it. `salesReport` returns `notInvoiced` and
  `totals.totalSalesNetCents / totalSalesGrossCents` (= invoiced after credit
  notes + not invoiced). The invoiced figure stays the one to post.
- Sales and Sales transactions now leave out QuickBooks opening balances
  (`is_opening_balance`) - they are carried-over balances, not sales.
- `services/endofday.ts`: `endOfDay(db, day)` and `renderEndOfDayPdf`;
  `GET /api/reports/end-of-day?day=` and `/api/reports/end-of-day.pdf?day=`
  (admin, office). Orders "taken" = created that day, not standing-order
  copies, not counter sales, not sales recorded for an earlier day.
- Reports screen: period pills (choice remembered per browser); new
  "End of day" tab with Today / Yesterday / date, Open PDF (new tab),
  Export to Excel. Sales tab shows Total sales, the not-invoiced line and a
  "Delivered, not invoiced yet" table.
- Tests: new `api/test/endofday.test.ts` (3); revisions test updated for the
  month-end invoice date. 553 API tests pass.

## Email an order's confirmation by hand (27 Oct 2026)

Everton: "I cannot manually email a customer the confirmation of their order."

- `messaging.sendOrderPlacedEmail(db, orderId, { to?, manual? })`: with
  `manual` it goes even when the automatic order emails are switched off or
  the customer opted out, again if it went before, and to `to` when given.
  Logged in auto_emails as 'OrderPlaced' like the automatic one.
- `messaging.emailOrderConfirmation(db, actor, orderId, { to })` (admin,
  office): refuses counter sales, cancelled and delivered orders (email the
  invoice instead), a typed address that is not an email, and a customer
  with no address on file when none is typed; says plainly why when sending
  fails. Audited on the order. `POST /api/orders/:id/email-confirmation`.
- `listOrders` now returns `customer_email` and `confirmation_email` (the
  last OrderPlaced email: when, to whom, sent or failed and why).
- Orders screen: ⋯ menu -> "Email the order confirmation": address filled
  from the customer's record (can be changed for this one send), Send it,
  and when it was last sent or why the last try failed.
- Tests: new `api/test/orderemail.test.ts`. 554 API tests pass.

## One round per order; delete a round (27 Oct 2026)

Everton: "I cannot delete a round when it is created" and SO-001018 (7 Basiks)
was on two rounds the same day. Audit of the live data: Collin entered it
after the same-day cut-off (so it waited under Needs a decision), added it
to the Portmore/Downtown round by hand, recorded it delivered and settled the
round; approving the same-day request afterwards placed it again, and as the
round was settled `placeOnDeliverySheet` opened a second Portmore/Downtown
round for the day with the order "to deliver".

- `orders.placeOnDeliverySheet`: never places an order already Delivered or
  Cancelled, and returns the existing stop when the order is already waiting
  on an open round. Covers every caller (new order, edit, approval,
  reschedule, remainder).
- `orders.settleDateRequest`: putting an order that waits for a same-day /
  special-day decision on a round by hand (`delivery.addOrderToSheet`) IS the
  decision: its pending request is marked Approved with a note, needs_review
  cleared, delivery date set to the round's day.
- `approvals.decideSameDayOrder`: an order already (part) delivered is not
  placed and its date is not changed; the decision is just recorded.
- `routing.deleteRound(db, actor, sheetId)` (admin, office),
  `DELETE /api/delivery-sheets/:id`: only an Open round not started, with no
  stop recorded, no money and no collection done. Its orders come off and
  wait again; a loading logged but not confirmed by the driver goes back on
  the warehouse (ledger 'TruckReturn'). Round page: "Made by mistake? Delete
  this round".
- Tests: new `api/test/rounds.test.ts` (4). 558 API tests pass.
- Live data left to tidy by hand: take SO-001018 off the second
  Portmore/Downtown round of 26 Oct, then delete that round.

## Money owed figures open their schedule (27 Oct 2026)

Everton: on the dashboard's Money owed, "make the balances clickable so the
schedule can be shown for each".

- `reports.agingSchedule(db)`, `GET /api/reports/aging` (admin, office):
  every open invoice (not voided, not a credit note) aged against its own
  due date - Not yet due / 1-30 / 31-60 / Over 60, the dashboard's buckets -
  and per customer the bucket totals, credit not yet applied (money on
  account, credit notes; = account balance - open invoices) and net owed
  (= customer_balances).
- Dashboard: each of the four figures links to Reports -> Money owed with
  that age (`/reports?tab=owed&age=current|d30|d60|d90`).
- Reports -> Money owed rebuilt as the aged schedule: tiles for each age, All
  owed and Net after credits; an age lists its invoices by customer (biggest
  first, with subtotals); All owed is the customer-by-age table. Export to
  Excel exports what is shown.
- Fix: voided invoices (lifecycle Cancelled, e.g. after Undo or Void) were
  still counted in the dashboard's ages, its "who to ring" list and the
  statement PDF's aging; they are now left out (credit notes too).
- Tests: new `api/test/aging.test.ts`. 559 API tests pass.

## Edit QuickBooks balances (27 Oct 2026)

Everton: after speaking to customers, some invoices imported from QuickBooks
(the opening balances, OB-...) need changes, and they could not be edited.

- `invoices.editInvoice` takes `openingAmountCents` and `openingReference`
  for a QuickBooks balance (is_opening_balance, no lines): the amount owed on
  it (subtotal = total, no GCT, no discount) and its QuickBooks invoice
  number (the "QuickBooks invoice N" wording in its description follows).
  Refused for an ordinary invoice; amount must be > 0 (void it if nothing is
  owed). Products/discount/GCT stay refused on a QuickBooks balance. The
  usual rules apply: admin only, reason, dates editable, a credit note when
  the new amount is below what was paid, audit with before/after. The reason
  lives in the history, not on the customer's copy.
- Invoice page: "Change the amount or dates" on a QuickBooks balance - dates,
  Amount owed on it (shows what it was), QuickBooks invoice no., Why.
- Test added to `api/test/invoiceedit.test.ts`. 559 API tests pass.

## Audit log in plain words; cash taken twice (27 Oct 2026)

Everton: audit the 26 Oct Portmore/Downtown settlement (payment adjustments,
Atpoint and Ann Marie Hall); audit log descriptions vague; times on the
system and in the audit log did not match.

Findings on live data (see project doc claude/settlement-audit-26-oct-2026.md):
the office recorded cash with each order when it was taken ("Now" was the
default payment timing for customers on Due on receipt terms), and the
driver then recorded collecting the same cash at the stop, which settlement
posted as a second payment. Those order-entry payments were dated 12:00 pm
(a date with no time) while the log showed the real time.

- `NewOrder`: a delivery now defaults to "On delivery" (account terms still
  "On account"); "Now" for a delivery is labelled "Paid now, in the office"
  with a warning that the driver must then not collect it.
- `payments.paymentInstant`: today's date means now (the real time); an
  earlier day stays noon. Payment changes keep the old rule.
- Settlement review: each stop shows money already recorded at the office for
  its order (`paidBeforeCents`, receipts); a banner lists stops where the
  driver ALSO recorded collecting - "counted twice?".
- `services/auditwords.ts` `describeAuditRows`: every audit row gets a
  plain-English `summary` and a readable `record` (customer, receipt, invoice
  and order numbers, round and day instead of ids), with ids looked up in one
  batch per kind; `listAuditLog` returns ts as ISO with Z. Audit log screen:
  "What happened" column, Details on demand, export includes the sentence.
- Tests: new `api/test/auditwords.test.ts`. 560 API tests pass.

## Moved orders in the audit log; delete-round wording (27 Oct 2026)

- `orders.editOrder` audit now carries `deliveryDateFrom/To` and `roundFrom/To`
  when an order's day (or address) moves it to another round; the audit
  sentence says "Delivery moved from Thu 29 Oct to Tue 27 Oct (now on the
  West St. Andrew round, 2026-10-27, off the ...)". Before, a date change left
  no trace in the log.
- Deleting a round: the confirmation says plainly that its orders are NOT
  cancelled (they wait for delivery again; Cancel order is on Orders). On
  27 Oct Collin deleted a 2 Nov round expecting it to remove SO-001032.
- Cancel order: a tick "Email <customer> that it is cancelled" (on by
  default); `POST /api/orders/:id/cancel` takes `notify: false` to skip the
  email - for an order entered in error (SO-001032, 27 Oct 2026).

## Settlement notes everywhere (27 Oct 2026)

Everton: opening a settled round he could not see its settlement notes; he
wants them on everything that shows a round.

- `delivery.getSheet` adds `reconciled_by_name`. Round page, once settled:
  "Settled <day, time> by <name>", cash handed in, short/over, empties
  counted, and a Settlement notes box (line by line), with a link to the
  settlement. Step 4 shows when and who.
- Settlement page: notes in a box, line by line.
- `reports.roundsReport` returns `notes` (settlement + bottle notes): shown
  under each round on Reports -> Rounds and cash and End of day, in the
  Rounds export, and in the end-of-day PDF.
- Settlement audit row now stores `notes` / `bottleNotes`; the audit
  sentence quotes them (for rounds settled before this, the round's current
  notes).
- Test added to `api/test/auditwords.test.ts`. 561 API tests pass.

## Payment doubles cleared; new-version check; idle sign-out (28 Oct 2026)

Everton: "Collin did not restart yesterday and the autopayment issue at the
time of order has continued to occur from Monday."

Live data, settlement first (done through the app's own reverse endpoint, as
admin, each with a reason in the audit log): the live site already had the
27 Oct "On delivery" default, so Collin's tab was simply opened before that
update and kept running the old New order screen. Monday's and most of
Tuesday's doubles had already been reversed on 27 Oct. Reversed on 28 Oct,
on Everton's say-so (all 11, $12,799.93): RCT-001049 Aston Clarke (West St.
Andrew 27 Oct, the driver also took $1,000 - RCT-001061, on OB-14400 by the
oldest-first rule) and the ten order-entry cash payments on the 28 Oct New
Kingston/Cross Roads round, RCT-001062 to RCT-001071. The driver's screen
then showed the real amount to collect; at settlement the cash handed in
decides, and a stop he delivered without recording money is corrected there.
Left as it was: RCT-001020 Ann Marie Hall (26 Oct; part of the 27 Oct audit,
not reversed then) and RCT-001073 Vivienne Plummer (recorded on 28 Oct,
dated 27 Oct, not tied to an order).

- `settlement.getSettlementReview`: `paidBeforeCents` / receipts leave out
  payments since reversed (reversal rows carry no order_id, so they still
  showed as "counted twice?"). Test added to `api/test/auditwords.test.ts`.
- New-version check (`components/StaleServerNotice.tsx`, `lib/version.ts`):
  checks every 2 minutes and whenever the window comes back into view, not
  only when the page first loads. `staleKind` tells the two cases apart by
  the bundle named in the index page now served: 'page' (a new version is
  live, this tab is old) shows "A new version of Alka Vida is ready" with
  Reload now, and the page reloads by itself on the next move to another
  screen (never mid-form); 'server' (office computer rebuilt without a
  restart) keeps the old close-and-reopen message.
- Idle sign-out (`components/IdleSignOut.tsx`, `lib/idle.ts`), Everton's
  rulings: 15 minutes for admin and office logins only (drivers and
  customers are never timed out), a "Still there?" warning with Stay signed
  in for the last minute. Last activity is shared across tabs through
  localStorage (`alkavida.lastActive`, written at most every 5 s and on
  sign-in), so a screen left overnight signs out the moment it is looked at.
  Signing back in returns to the same screen; the sign-in page says why.
- Tests: new `web/test/idleversion.test.ts`. 561 API tests, 16 web tests pass.
  Checked in a real browser: warning, sign-out, message, return to screen;
  the update bar and the reload on navigation.

## Email send screen, QuickBooks/Zoho style (28 Oct 2026)

Everton: emailing should work "like the download option where it opens into
another tab and the email is pre-written with attachment", with other
recipients copied. Agreed in discussion first (project doc
claude/email-send-screen-oct-2026.md; mockup canvas "Alka Vida batch email").
A browser cannot attach a file to Outlook/Gmail, so the app sends it.

His rulings: Cc addresses can be saved on the customer; no automatic office
copy, only a "Send me a copy" tick; staff can attach other files (10 MB per
email in all); batch emails get the same screen ONE AT A TIME ("Option B":
Email 1 of N, Send and go to the next / Skip this one / Stop here), not a
review-all-then-send-all screen; automatic emails go straight out.

- Migration 033: `customers.cc_emails` (comma list). Customer form Contact
  part: "Copy emails to (Cc)". `customers.customerColumns` checks each.
- `services/compose.ts`: the Compose the screen sends, checked into an
  Outgoing (To required, Cc/Bcc, "Send me a copy" = the login's own address
  as Bcc, 20 addresses max, programs/scripts refused, 10 MB including the
  document); `savedCopies`; `auditAddresses` (emailedTo, cc, bcc, otherFiles,
  subject). Imports nothing from the senders, so no import circle.
- `services/emailwording.ts`: subject + message per kind (invoice, several
  invoices, credit note, statement, quote, receipt, purchase order, order
  confirmation) with {blanks}; saved as JSON in system_settings
  'email_wording'; admin only to change; standard wording = what the emails
  said before, so nothing changed for customers until he edits it.
  `blankValues` reads the records itself.
- `documents.addressing()`: compose given -> exactly what was typed; else the
  address on file (or override), saved Cc, and the Settings wording. Used by
  emailInvoice, emailInvoices, emailStatement, emailQuote, emailPurchaseOrder,
  emailReceipt (each takes an optional `compose`). The typed message replaces
  greeting/intro/outro; figures, facts and button stay. Overdue reminders
  keep their own words. `sendMail` takes to as string or list, plus cc/bcc and
  attachment contentType (Resend and SMTP). A single recipient is still sent
  as a plain string (old tests compare it).
- messaging: `sendLogged` copies the customer's saved Cc on order emails;
  `emailOrderConfirmation(..., { compose })`.
- `services/sendscreen.ts` + `routes/sendscreen.ts`: GET /api/send/draft,
  GET /api/send/preview.pdf (the very PDF that will be attached), POST
  /api/send (bodyLimit 16 MB), POST /api/send/plan (batch: invoices and
  receipts one email per customer, quotes and POs one each; no-email ones
  listed in `cannot`), GET /api/email-wording, PUT /api/email-wording/:kind.
- Web: `lib/send.ts` (openSend, openBatchSend open `#/send?...` in a new tab
  from the click; BroadcastChannel 'alkavida-sent' so the page it came from
  reloads and shows it Sent); `pages/SendEmail.tsx` (route /send).
  Every Email button now opens it: invoice/credit note page, Statement…
  dialog, Orders "Email the order confirmation…", Credit notes, Invoices
  batch, customer Transactions batch (invoices together, receipt), Payments
  batch and a new Email… beside each Receipt, Quotes (detail + batch; "Mark
  as sent"/"Accept link" kept as its own button), Purchase orders (detail +
  batch). Settings › Emails & ordering: "Wording of the emails you send".
  The old send panels are gone; the old routes stay (tests, tick boxes).
- Still direct, no screen: the "Email a receipt" tick boxes on payment forms
  and New sale, reminders screen, News & offers, automatic emails. They now
  use the Settings wording and saved Cc.
- Audit log words mention copies and other files.
- Tests: new api/test/sendscreen.test.ts. 573 API, 74 shared, 16 web pass.
  Walked in a browser with a local test mail server: single send with Bcc,
  copy to me and an extra file; batch of 4 invoices / 3 customers (one with
  no email listed first) with send, skip and the results list; phone width;
  wording settings; customer Cc field.

## Opening balances of our 5-gallon bottles (28 Oct 2026)

Everton: "I now need to update bottles owned by us on the customer accounts."
Start fresh zeroed every customer's bottle history, so a holding only counted
deliveries made in the app. The bottles of OURS each customer already had come
from the bottle-ownership review of the 2026 delivery sheet, as at Fri 23 Oct
2026 (project doc `claude/bottle-ownership-assessment-oct-2026.md`): 47
accounts, 225 bottles. He chose both ways in: an upload, and a per-customer
entry for corrections.

- Migration `034_opening_bottles.sql`: `customer_bottle_moves.opening`
  (boolean) and `note`; a unique partial index allows ONE opening row per
  customer. (033 is the email send screen.)
- `services/bottles.ts`: `CUSTOMER_MOVES` returns an `opening` column (an
  opening row's bottles are not counted as `delivered`). `customerHoldings`
  returns `opening`, and `holding` = opening + delivered - returned - lost -
  sold. `bottleAccount` brings an opening dated in or before the window into
  `openingHolding` (never into `delivered`), and returns `openingEntered`
  {quantity, asOf}. `setOpeningBottles` (admin, reason, whole number, not in
  the future; 0 removes; replaces any earlier one) and `uploadOpeningBottles`
  (checked first; customers matched by name ignoring case/spacing; unknown,
  duplicated-in-app or repeated-in-file names and bad counts stop it; one
  transaction). **The pool's own totals are not moved**: an opening balance
  says who has bottles already out; the Bottle pool screen's "Not traced /
  Difference to check" line shows any gap with the pool count. Bottles the
  customer owns are never entered.
- Routes: `POST /api/bottle-pool/opening-upload` (admin; `dryRun`),
  `PUT /api/customers/:id/opening-bottles` (admin).
- Audit: entity Customer, details `openingBottlesWas/Now`, `asOf`, `from`;
  sentence "Opening 5-gallon balance for X: N of our bottles as at ...".
- Web: Stock > Bottle pool > "Upload opening balances of our bottles"
  (`/bottle-pool/opening`, `pages/OpeningBottlesUpload.tsx`,
  `lib/openingBottlesUpload.ts`: columns Customer Name + Our Bottles, optional
  As At; date defaults to 23 Oct 2026). Bottle pool table: Opening column,
  customer names link to their Bottles tab. Customer page > Bottles: an
  Opening balance tile, "Ours with them now", and (admin) "Set / Change the
  opening balance" with a reason.
- File for him: `Alka Vida_Opening Bottles as at 23 Oct 2026.xlsx` (sent in
  chat 28 Oct): 47 rows, 225 bottles, names as in Customer Upload v5.
- Merged onto his folder's email-send-screen work of 28 Oct (not yet on GitHub
  then). Tests: new `api/test/openingbottles.test.ts`. 581 API tests, 16 web
  tests pass. Checked in a browser: the upload (check, problem rows, bring in),
  the Bottle pool table and the customer Bottles tab.

## Website round 3: brand first, shop and cart on the home page (31 Oct 2026)

Built from the approved design (landing canvas, Round 3 row). All in
`packages/web/src/site/Site.tsx` and `site.css`; no API change.

- **Home** (`/`, and `/shop`, which opens it at the products):
  - a rotating product slider (all sizes, 01–05 plus arrows, a price badge and
    Add to cart; it pauses once someone picks one, or for reduced motion);
  - the benefit strip ("Made right here in Jamaica · Bottled from the aquifers
    in St. Catherine");
  - product cards with − / +, PH 9+ and ADD TO CART (500ml tagged MOST POPULAR);
  - How it works 1-2-3 ("Place an order");
  - Water & you, with no blood pressure or heartbeat claims;
  - testimonials posted as given, without names;
  - About with the truck photo;
  - delivery areas Kingston, Portmore, Spanish Town;
  - a sign-in band.
- **Header:** Shop, About us, Delivery, For business, Contact; sign in (person),
  search (filters the products), the cart with its count, ORDER NOW.
- **Cart:** a pop-up from Add to cart or the header. It is kept on the device
  (localStorage `alkavida.cart`), fills the quick order (`/order`), follows
  edits made there, and is cleared once the order is sent.
- **Prices:** the 5 gallon is shown WITH GCT, cases before GCT ("+ GCT"). The
  estimated total is unchanged (listed prices + 15%). Display only; pricing is
  untouched.
- **About:** the new opening text and truck photo, then the original story.
- **Delivery:** the three areas; Paying is just "Pay on delivery" and
  "Bank transfer".
- **Contact:** "We'd love to assist you", Instagram and Facebook.
- **Footer:** Instagram, Facebook and WhatsApp.
- **Photos:** `public/site/` (5gal, 5l, 1.5l, 500ml, 280ml, truck).
- `/shop` was added to SITE_PATHS; the sitepaths test still passes.

## Sign in redesign; customers open their own accounts, with Google (31 Oct 2026)

Everton's rulings: no approval step ("allow customers to create accounts all
the way through"); Google only (no Apple); Google links to an existing login
when the email matches; an email already on a customer never makes a second
customer; a phone already on file is flagged; Retail for a home, Corporate for
a business; pay on delivery / bank transfer until the office changes terms;
the zone chosen from a list with its days, or "Not sure"; confirm-your-email
for email sign-ups only once customer emails are switched back on.

- **Sign in** (`pages/Login.tsx`): centred card. Continue with Google (only when
  `GOOGLE_CLIENT_ID` is set), OR, email and password with icons, show/hide,
  Forgot password, "Keep me signed in" (30 days for customers only; staff keep
  12 hours and the idle sign-out), Create one.
- **Create your account** (`pages/Register.tsx`): Google or email, then the
  delivery details (home/business, names, phone, address, zone, optional pin).
  `POST /api/auth/signup` (`services/signup.ts`) makes the customer and the
  login at once and signs them in. Rate-limited per address.
- **Google** (`lib/google.ts`): the ID token from Google's own button is checked
  against Google's published keys, issuer, our client id, expiry and a
  confirmed email. `POST /api/auth/google` signs in a known person (staff
  included; links the customer on file with that email if it has no login),
  or answers `needsDetails`. CSP allows accounts.google.com/gsi.
- **Confirm email**: Settings › Emails & ordering, "When somebody opens an
  account with an email and password" (off). Link → `/#/confirm-email`.
- **Office**: Needs a decision › "New customers": prices, zone, duplicate
  phone, "Open to change" and "Looks right" (`/api/signups`). Admins get the
  push/email alert. Old account requests still show until dealt with.
- Migration 035 (customers.signed_up_at/signup_method/signup_reviewed_*/
  possible_duplicates; users.google_sub/email_confirmed_at/email_confirm_hash).
- Tests: `api/test/signup.test.ts`.

## Privacy policy page (31 Oct 2026)

Approved by Everton (drafted in the Claude Doc "Alka Vida Privacy Policy").
`Privacy` in `site/Site.tsx` at `/#/privacy`; `alkavidaja.com/privacy`
redirects there (server.ts). Linked from the website footer and the
Create your account page. Google's sign-in needs it to publish the app.
Data protection contact: Everton Jhulur. When card payments start, add the
card provider to "Who we share it with" and change the payment line; change
PRIVACY_UPDATED with the words.

## Maps show streets; address suggestions as you type (31 Oct 2026)
- **Grey map fixed.** The Content-Security-Policy (server.ts, img-src) only
  allowed our own images, so every OpenStreetMap tile was blocked. img-src now
  includes https://tile.openstreetmap.org. Another tile provider would need
  adding there too.
- **Address suggestions (Google, his ruling).** components/PlaceSearch.tsx, a
  type-ahead box (3+ letters, waits 350 ms, arrow keys/Enter/Escape,
  "Powered by Google"). It is on PinPicker (Open an account, website quick
  order - also fills EMPTY street/town/parish boxes), customer › Map pins and
  the plant. Shows nothing until GOOGLE_MAPS_API_KEY is set.
- Server: services/places.ts, routes in routes/locations.ts:
  GET /api/public/places/config | suggest?q=&session= | lookup?id=&session=.
  Public (sign-up and quick order need them). Places API (New): autocomplete
  limited to Jamaica, biased to Kingston; details with Essentials fields only
  (location, formattedAddress, addressComponents). Session tokens so a search
  ending in a pick bills as one session. Daily ceiling PLACES_DAILY_LIMIT
  (default 150 suggestion requests, 300 lookups; in memory, Jamaica date) and
  per-address limits (90 suggestions / 20 lookups per 10 min). Key never sent
  to the browser. Tests: api/test/places.test.ts (7).
- Road sorting: unchanged; switched on by ORS_API_KEY (openrouteservice).

## Approximate pins from the typed address (31 Oct 2026)
His ask: sorting relied on pins and most customers have none. Now, when
GOOGLE_MAPS_API_KEY is set (with "Geocoding API" enabled on it):
- services/approxpins.ts: an address with NO pin is looked up once with the
  Geocoding API (country:JM) and given a pin with location_source
  'Approximate' (accuracy by location_type: rooftop 30 m, range 150 m,
  centre 600 m, approximate 2,000 m). Parish- or country-wide answers are not
  used. Never touches a pin a person placed. geocoded_text records the words
  looked up (found or not), so nothing is asked twice; an edited address
  re-works an approximate pin. GEOCODE_DAILY_LIMIT (default 300/day).
- When: proposeSort does it for the round's stops first (never blocks the
  sort); admins can do everyone from Settings > Delivery zones > "Find
  approximate pins" (100 per click; GET/POST /api/settings/approximate-pins).
- Shown: paler markers and "approximate location" on Sort the stops, an
  "approx. location" chip on the round and driver's route, "Approximate"
  chip on customer Map pins, and the driver's stop asks for "Save this
  location" (which replaces it, source 'Driver').
- Migration 036_approximate_pins.sql. Tests: api/test/approxpins.test.ts (7).

## Weekly/monthly customers: payment terms and invoicing one order now (3 Nov 2026)
His report: could not raise Alka Lyfe Distribution ALD's invoice, and could
not set payment terms once a customer was weekly or monthly.
- Found: ALD is WEEKLY; SO-001090 (delivered 2 Nov) was correctly waiting for
  its weekly invoice, but the Orders list said "invoiced" for every delivered
  order, and the only "Invoice now" was on the customer page's Transactions
  tab. Raised for him in the live app: ALD terms set to Net 30, INV-016557
  (J$223,666.11) dated 3 Nov, due date edited to 3 Dec (audit-logged).
- Terms ruling (3 Nov 2026): weekly/monthly customers can have any payment
  terms; the period invoice is due by those terms counted FROM THE INVOICE
  DATE (October's invoice dated 31 Oct, Net 30 -> due 30 Nov), never before
  the day it is raised; blank / "Due on receipt" = due the day it is raised.
  Supersedes "weekly/monthly are always due on receipt".
- Customer form: Payment terms no longer locked for weekly/monthly (defaults
  to Due on receipt). Customer upload keeps the file's terms for weekly /
  monthly rows (blank -> Due on receipt). Invoice screen and PDF show the
  terms and due date for a cycle invoice with day terms.
- Orders list: a delivered order on no invoice yet (orders.awaiting_invoice,
  same test as cycles.pendingDeliveries) shows "on weekly invoice · Invoice
  now" instead of "invoiced". POST /api/orders/:id/invoice-now
  (cycles.invoiceOrderNow) bills just that order today, by the customer's
  terms; the rest keeps waiting. Customer page's waiting box gets an
  "Invoice this order" link per row.
- Tests: revisions.test.ts (terms due date, one-order invoice, due on
  receipt), brands.test.ts upload terms updated. The portal test "a portal
  order is forced onto the logged-in customer" was already failing before
  this change.
- Note: ALD has no delivery zone or delivery days set.

## The 5-gallon jug cycle, rebuilt; Environmental Levy 0.6375% (3 Nov 2026)
The 29 Oct jug-cycle build never reached his folder; this is a fresh build on
the current code (migrations 037 and 038).
- Rulings (3 Nov 2026): empties = returns + new jugs bought (on a PO or by
  hand); every 5-gallon run draws on them; lost or scrapped = business loss.
  A jug's cost is recorded ONCE, on its purchase - filling it adds no jug cost
  to the water. A run may draw more empties than are on record (the plant
  fills from empties brought back mid-round before the round is settled):
  allowed, the figure goes below zero and is flagged.
- One home per figure, so Bottle pool and Stock always agree
  (bottles.poolFigures):
  - empties at the plant = stock of the raw material ticked
    `is_returnable_jug` ("5 Gal (19L) Bottle", ticked by migration 037 by
    name; Raw materials edit has the tick, only one material can have it);
  - full, in stock = finished goods of the `is_returnable` products;
  - out with customers = the customer accounts (CUSTOMER_MOVES, opening
    balances of 23 Oct included);
  - lost or scrapped = account losses + `JugsScrapped` ledger lines.
  `five_gal_bottle_pool` is no longer read or written (kept for old history).
  Wash panel, washBottles and adjustPool are gone; corrections are a count on
  Stock > Count (adjustRawMaterial treats the jug as a count only).
- Empties IN: driver's stop, counter/collected sale, round collection
  (applyDeliveryMovement -> moveEmpties, dated the round's day), PO receipt
  (layer opened and closed at once: cost record only), "New jugs bought
  without a PO" (POST /api/bottle-pool/jugs-bought, recordJugsBought).
  OUT: completeProduction for an is_returnable product (one per jug filled,
  plus "Jugs scrapped on this run" -> production_batches.jugs_scrapped),
  POST /api/bottle-pool/scrap. Undo delivery takes its empties back off.
  The truck's "empties back" stays a check figure only (no double count).
- Migration 037 closes the jug material's open FIFO layers; its on-hand (the
  3 Nov count, 69) is untouched. Production skips any BOM line for the jug.
- Screens: Bottle pool rewritten (four figures, jugs bought / scrapped forms,
  empties history from the stock ledger); Production shows the empties a
  5-gallon run uses, warns when short, has the scrapped field; Stock > Count
  labels the jug line "5-gallon empties at the plant"; Reports > Bottles
  reads the new figures.
- Environmental Levy: the EPL Act took the levy from 0.5% to 0.85% from
  1 Oct 2026; local manufacturers charge it on 75% of price, so 0.6375%
  (was 0.375%) - Parkland's invoices already show 0.6375%. Migration 038
  moves the setting; Settings > Invoices & payments now has the rate (admin).
  POs already raised keep their levy; the PO PDF prints the rate the PO was
  priced at. Lines with no levy on the supplier's invoice: tick "Env exempt"
  on the Suppliers tab.
- After it goes live: enter the 3 Nov 5-gallon run (68 jugs) and the other
  products' production, then recount the empties and reset that one line on
  Stock > Count.
- Not done: stop corrections approved after settlement still don't move the
  empties (as before). SO-001090 (ALD) stock movement still to check in the
  live app (likely on a confirmed truck load, ledger under the round's name).
- Tests: bottles.test.ts rewritten for the cycle; api.test.ts adds the levy
  setting and bottle-pool route; fixture has a jug material (100 empties).
  The portal-order test's date moved to 2027 (it had gone into the past).

## Sell jugs from the customer's Bottles tab (3 Nov 2026)
His question: why wasn't the bottle charge added to Andrew Warwar's order
(2 Nov, no empties back)? Because the app never adds it by itself: it goes on
only when the order has "empties expected", when the driver ticks "Add the
bottle charge" (offered only when the order had empties expected), or on a
counter / earlier-day sale with empties handed in. Otherwise the jugs show as
ours on loan. "5-gallon bottle" is hidden from New sale's product list, so
there was no way to sell jugs on their own. He chose a dedicated action.
- Customer page > Bottles: **Sell jugs** (office and admin; not the walk-in
  record). How many (shows how many of ours they hold), day (blank = today;
  office staff `backdate_days` back, admins any day - New sale's rule), price
  from their "5-gallon bottle" price + GCT, paying now (method, amount,
  reference) or on account, note.
- POST /api/customers/:id/sell-jugs -> jugsales.sellJugs, built on
  counter.recordPastDelivery (how = Collected, line = the bottle product):
  invoice dated the day, or the weekly/monthly invoice; payment as usual;
  goodsLeave records the jugs as sold (theirs). A sale for today is not
  flagged recorded_late. customer_bottle_moves rows are dated the sale day.
- Jugs up to what they hold of ours change hands (off "out with customers").
  Any beyond come from the plant: off the empties (ledger type 'Sale', the
  order number as reference) and a `delivered` move on the customer, so what
  they hold of ours never goes below zero. Undo (undodelivery) puts those
  back into the empties (jugsales.returnJugsHandedOver).
- Tests: jugsales.test.ts (4).
- Not done (offered, not yet agreed): offer the bottle charge on the driver's
  screen / paper sheet whenever fewer empties come back than full jugs go out,
  even when "empties expected" was left blank.

## The payment ⋯ menu: edit, move, reverse, delete (4 Nov 2026)
His rulings: payments made in error can be reversed whether against an
invoice or left as credit, deleted (cleaner, for a true error nobody knows
happened), edited, and moved to another customer. Office staff can do all of
it with an administrator's approval; an admin's own action applies at once.
A moved payment goes to the invoices picked, else the oldest open invoices
first, the rest as credit, and keeps its RCT number. Edit, Move and Delete
leave no note on either account: the audit log is the only record.
- One ⋯ menu per payment on Payments > Payments received and on the customer
  page Transactions tab (replaces the old "Change" link and the Receipt link
  there): View receipt, Edit payment, Move to another customer, Reverse,
  Delete (red). components/PaymentMenu.tsx (menu + panel + usePaymentFix).
- It acts on the WHOLE payment: every confirmed, unreversed line of the same
  customer with the same receipt_number.
- API: GET /api/payments/:id/fix (lines, settled round, receipt emailed,
  waiting), POST /api/payments/:id/fix {fix: {action: edit|move|reverse|
  delete, ...}, reason}. routes/paymentfix.ts, services/paymentfix.ts.
- Edit: date/method/reference only = updated in place. Amount or invoices
  changed = the lines are rewritten (same ids reused, extra lines added with
  the same RCT number and original created_at, spare lines deleted). Picked
  invoices fill oldest first, so a smaller amount comes off the newest; the
  rest stays as credit. The screen refills the invoices when the amount
  changes. Move with nothing picked = oldest open invoices first.
- Delete: DELETE of the lines; the number is never reused. The panel warns
  (does not block) if the receipt was emailed (audit_log receiptEmailedTo) or
  the money is in a settled (Completed) round, with "Reverse it instead".
- Reason required for Reverse and Delete, optional for Edit and Move.
- Office requests: approval_requests type 'PaymentChange' with payload
  {fix, summary}; approvals.ts applies payload.fix via
  paymentfix.applyApprovedPaymentFix (older payloads still go through
  payments.applyPaymentChange). Decisions shows payload.summary.
- Audit: details.paymentFix + a ready-made `summary` sentence (a deleted
  payment cannot be looked up later); auditwords.ts uses it.
- Also fixed: the sign-in page (pages/Login.tsx startedSession, 31 Oct
  redesign) never saved the session to localStorage, so getSession() was
  empty after signing in and role checks that use it (admin-only items on
  Orders, New sale, Truck, Driver stop) saw nobody. It now calls setSession.
- Tests: test/paymentfix.test.ts (10). Shared 74, API 625, web 16 passing.
  Walked in a browser as admin (Payments: menu, move, delete) and as office
  (customer page: edit sent for approval, admin's Needs a decision).

## GCT per unit, credit notes applied, split bank transfers, "Other" (4 Nov 2026)
His points (from Luckie's testing): a 3 x 5-gallon customer pays J$1,500 but
the invoice said J$1,499.99; how to apply a credit note to an open invoice;
"Other" as a way to pay on the customer screen. (Deleting a payment was
already in the payment ⋯ menu above.)
- **GCT per unit** (his choice): `computeTotals` (shared/money.ts) works
  out each unit's price WITH GCT, rounded to the cent (J$434.78 -> J$500.00),
  times the quantity; a discount takes the same share off that total as off
  the subtotal; GCT = total - net. So the GCT line can be a cent or so off an
  exact 15% of the net (3 x 5-gal: 195.66, not 195.65). Used only when every
  line says what it is made of (`units`/`unitPrice`, or cases/looseBottles
  with their prices); a bare amount (opening balances) keeps the old sum.
  Every caller now passes the units (approvals' discount recompute, order
  edit/recompute, delivery's remaining-order total). The web screens use
  `web/src/lib/gct.ts` (same rule): Orders, New sale, Portal, Quotes, invoice
  edit, Sell jugs. New invoices only; an old invoice changes by a cent only
  if it is edited. Reports' "not yet invoiced" estimate still uses 15% of net.
- **Credit applied to invoices** (migration 039, services/creditapply.ts):
  `credit_applications` (credit note, invoice, amount). Not money: no
  payment, customer balance and statement unchanged. `invoice_ledger`
  amount_paid_cents is now "settled" = Confirmed payments + credit applied TO
  it; on a credit note it is minus what was applied FROM it, so a credit
  note's balance_cents is the credit still unused. Applications on a
  cancelled document are ignored by the view. Invariant 1 still holds (no
  stored paid amount); invariant 6 is unchanged (credit notes, not payments).
  - Automatic: a credit note raised AGAINST an invoice applies to it when it
    counts (an admin's at once in createCreditNote; office's when approved,
    approvals.ts). The migration applies existing approved linked credit
    notes the same way (oldest first, never past what the invoice owed).
  - By hand: invoice page "Apply $X credit here" (oldest unused first), and
    Transactions tab "Apply to an invoice" on a credit note row (pick the
    invoice). POST /api/invoices/:id/apply-credit {creditNoteId?, amountCents?}
    (office or admin). An admin can "Take it off…" from the invoice timeline:
    DELETE /api/credit-applications/:id.
  - Shown: invoice page and PDF split "Paid" and "Credit applied"; credit note
    page lists "Applied to"; Transactions shows a credit note as "Credit
    unused" (still-open column) or "Credit applied". Audit: Invoice rows with
    details.creditApplied / creditUnapplied and a `summary` sentence.
  - Start fresh empties credit_applications.
- "Other" added to the customer page's payment methods (Receive payment,
  change, Sell jugs) and the payment ⋯ menu.
- **Split a bank transfer across customers** (Luckie; QuickBooks' "Find
  other matches"). Payments > "Split a bank transfer across customers…"
  (components/SplitTransfer.tsx): amount, how (Bank transfer), date, bank
  ref; every open invoice of every customer with search, from/to dates, tick
  (fills what is owed, or what is left of the transfer) and a Payment box;
  "received · on N invoices (M customers) · left". His rulings: the rest
  stays as CREDIT on one customer picked (required when anything is left);
  one payment + RCT number per customer, all with the bank reference, note
  "Part of a J$X bank transfer paid for N customers (ref ...)"; receipts
  emailed per customer, ticked by default; separate rows on Payments received
  (no grouping); QuickBooks stays the bank reconciliation for now.
  POST /api/payments/split -> services/splittransfer.ts (one transaction:
  any refusal records nothing; insertPayment + planPayments per customer;
  idempotency key, and a repeat press returns replayed). Office or admin.
- Tests: shared money.test.ts (GCT per unit, 6), api creditapply.test.ts (5),
  splittransfer.test.ts (4);
  jugsales expectation now J$3,000.00 for two jugs; paymentfix "move" test
  no longer depends on row order. Shared 80, API 634, web 16 passing.
  Walked in a browser: 3 x 5-gal at J$434.78 = J$1,500.00; account-only
  credit note applied from the invoice page; Transactions shows it applied;
  a J$3,000 transfer split over two customers' invoices with J$861 left as
  credit on a third (three RCT numbers, same reference).

## Credit over several invoices at once (9 Nov 2026)
His report: on Treasure Isle the credit could only be applied one invoice at a
time. Now (customer page; office or admin):
- Money summary: "Apply $X credit to the open invoices, oldest first" when
  there is unused credit-note credit and something open.
- Transactions: a credit note's "Apply to invoices" choice starts on "All N
  open invoices, oldest first" (single invoices still listed); Batch actions
  "Apply credit to them" for the ticked invoices.
- POST /api/customers/:id/apply-credit {creditNoteId?, invoiceIds?} ->
  creditapply.applyCreditAcross: one transaction, oldest due first, stops
  when the credit runs out; each invoice's application is audit-logged as
  before. Tests: creditapply.test.ts (+2).
- Note: api.test.ts "A full delivery cycle over HTTP" failed on Mon 9 Nov on
  the deployed code too and passed on Wed 11 Nov - it depends on the day of
  the week; to look at separately.

## Credit applied when the credit note is raised; delete or edit a production run (11 Nov 2026)
- **Credit note form tick** (his "yes"): "Apply it to their open invoices
  now, oldest first" on Credit notes > New (shown when the customer has
  something open; ticked by default) and on the invoice page's Credit note
  panel ("apply any credit this invoice does not need to their other open
  invoices"). createCreditNote({applyToOpenInvoices}); an admin's applies at
  once, office staff's is kept in the approval payload and applied when
  approved (approvals.ts -> autoApplyLinked(..., {toOpenInvoices})). The
  invoice picked first, then applyCreditAcrossTx (oldest due first, quiet:
  never refuses - whatever is left stays unused). Tests: creditapply (+3).
- **Delete or edit a production run** (Fri 6 Nov: 5 Gallon 39, 500 ml 50
  cases, 280 ml 80 cases entered twice by Collin Smith; his wording: Delete,
  not Undo, and an Edit for wrong dates/numbers). Production > Recent runs >
  Edit… / Delete… (admins). Migration 040 (file 040_undo_production.sql:
  status 'Reversed' = deleted, reversed_at/by/reason).
  - Delete (reason required) -> inventory.deleteProduction, POST
    /api/production/:id/delete. takeRunBack puts back everything: bottles
    off finished stock (refused if fewer are in stock - a stock count is the
    fix then), each material into the FIFO layers it came from, newest
    first, never above what a layer received (invariant 9), a 5-gallon run's
    empties (scrapped too: JugsScrapped 'in'; the pool's scrapped figure nets
    those off). The run's own ledger rows are relabelled "Production <id>
    (deleted)" beside the put-backs; the run leaves the list.
  - Edit (date, operator, cases/bottles, jugs scrapped; reason optional;
    product cannot change) -> inventory.editProduction, POST
    /api/production/:id/edit. Day/operator only: in place (a 5-gallon run's
    empties rows move to the day). Quantity: takeRunBack (rows relabelled
    "(before edit)") then runMovements afresh under the same run, one
    transaction; the run's cost reads only live "Production <id>" rows.
  - completeProduction split into checkRunDay / runSize / runMovements so
    edit records a run exactly as entry does. Audit sentences.
  - Tests: inventory.test.ts (+5: delete, empties, refusal, edit day, edit
    quantity = as if entered right).
- Shared 80, API 644, web 16 passing. Walked in a browser: two identical
  500 ml runs; one edited to 3 cases and a day earlier, then deleted.

## Purchasing and stock costs: GCT on the levy, Pending, edit received POs, correct J$0 batches (11 Nov 2026)
His notes, and what the live app showed (read via the Browser pane, nothing changed):
- "55mm caps not captured in 5 gal production; material cost not showing":
  the 5 Gallon recipe has 1 x 55mm Cap and every run DOES draw them (524
  counted 3 Nov + 100 on PO-001011, 248 left). They cost J$0: the 3 Nov count
  valued overages at the blended average of earlier batches - there were
  none - so labels, 28/48/55mm caps, 5 L handles and 5 L bottles all came in
  at J$0; and PO-001011 was received at J$0 each.
- "Are Alka Lyfe's orders depleting stock as agreed?": yes - SO-001159,
  SO-001171, SO-001183 each match their Sale rows line for line. Alka Lyfe
  1.5 L stands at -120 bottles: 12 counted + 192 made (run dated 6 Nov) vs
  216 + 12 + 96 sold. A run of 10+ cases not entered, or the 3 Nov count low.
Built:
- **GCT on the Environmental Levy** (pricePoLines): GCT = 15% of (line +
  levy) on a line that carries both. The PO form estimate matches; the PDF
  shows the levy before GCT ("on the levy as well"). Existing POs keep their
  figures until edited.
- **Pending** on Purchase orders: list column (unreceived share of each line,
  taxes included; "N to come" when that is J$0; blank once Received, Closed
  or Cancelled; sorts; in the Excel export) and a Pending quantity column in
  the open PO's lines.
- **Edit a PO after goods are received** (admins; "Edit" in the open PO,
  was "Change it" and hidden once anything came in). updatePurchaseOrder now
  updates lines in place by id: quantity never below what came in, a line
  with receipts keeps its material and supplier and cannot be removed, lines
  can be added, cost each can be corrected - the batches that came in on it
  are re-costed with recostBatchTx. Status worked out again (Received when
  every line is in; Closed stays Closed). Office staff still edit only POs
  with nothing received.
- **Correct cost… on a batch** (Raw materials > Batches, admins, batches not
  from a PO): POST /api/material-batches/:id/cost -> setBatchCost ->
  recostBatchTx: the batch, its count/receipt row, every draw from that
  batch alone (production, issues), and those production runs' finished-goods
  cost row. A draw from that batch and others keeps its cost (the split was
  not recorded); the screen says how many.
- Tests: revisions.test.ts (levy GCT, edit after receipt, pending),
  inventory.test.ts (PO total, batch cost). Shared 80, API 645, web 16.
After it goes live: edit PO-001011 with the 55mm cap's real cost each; use
Correct cost… on each 3 Nov count batch at J$0 (labels, caps, handles,
5 L bottles); check Alka Lyfe 1.5 L production/count.

## Delete a production run that was never made, even when stock is short (12 Nov 2026)
His report: one Fri 6 Nov duplicate (Alka Vida 5 Gallon, 39) would not delete.
Alka Vida 5 Gallon stood at -4 in stock, so taking 39 more off was refused
("some have gone out already"). That guard is right for a run that happened,
but this one was entered twice and never made.
- Delete… now offers a second step when refused: "It was never made: delete
  anyway". deleteProduction(..., { evenIfShort: true }) (POST
  /api/production/:id/delete {evenIfShort}) goes ahead and stock goes below
  zero; the message says to count it on Stock > Count. Audit carries
  evenIfShort. Admins only, as before. Test: inventory.test.ts.
- After it: 5 Gallon finished stock will read about -43 and the empties +39.
  That -43 means real 5-gallon production has not all been entered (or the
  count was low): trucks loaded more than was recorded as made.

## Settled rounds show what happened; delivered stops can be corrected (12 Nov 2026)
His report: once a round was settled its final details did not show; opening
a stop did not show what it really recorded; an admin could not edit a stop
after it was marked delivered (Lightfire Partners handed back 12 bottles on
Monday and it was recorded wrong).
- Settlement page, settled stop: "Applied to" lists the payments settling it
  created (invoice, amount, RCT number, reversed). Open shows a summary
  (outcome, delivered, bottles, expected, collected) and those payments,
  instead of the "apply the cash" table of today's open invoices.
  getSettlementReview -> paidAtSettlement.
- Stop page (/route/stop/:id) on a delivered stop: the quantities are what
  the stop recorded (delivery_stop_lines), not the order again; full out,
  empties and lost are the recorded figures, read only; the note shows; the
  invoice and the settled payments are listed. getStopForDriver ->
  recordedLines, settledPayments, invoice_number.
- Correct this delivery (stop page) / Correct the bottles (settlement page):
  POST /api/stops/:id/correct now works after settlement for the bottles
  (full out, empties back, lost) and the note; admins apply at once, office
  staff send it for approval. The money (cash, how, lines) still only until
  the stop is settled - after that it is refused with "put the cash right on
  Payments received"; unchanged money sent along is not refused.
- A change to the empties now moves the empties in stock (the jug material)
  by the difference, dated the round's day ("BottleReturn" up, "Adjustment"
  down). Before, a correction changed the stop but not the stock. A settled
  round's empties difference is worked out again.
- Tests: stopcorrection.test.ts. Shared 80, API 650, web 16.

## Production and Purchasing reports (13 Nov 2026)
His ask: a production report over periods, and a purchasing report showing
what was ordered, received and not received, grouped by supplier. Two new
tabs on Reports, on the same period picker and Export to Excel.
- Production (GET /api/reports/production?from&to&by=day|week|month,
  services/opsreports.ts): runs, bottles and material cost; made by product
  with cost per bottle and per case; a day / week (Mon-Sun) / month table
  with a column per product; every run with its number, operator, who
  entered it (audit log 'create') and who last edited it. Deleted runs left
  out. Cost = the run's RawMaterial rows on the ledger, as on Production.
- Run numbers: migration 041 adds production_batches.run_number (existing
  runs numbered in entry order, deleted ones included; new runs from
  production_run_number_seq). Shown as PR-0001 on the report and on the
  Production list. Start fresh resets the sequence.
- Purchasing (GET /api/reports/purchasing?from&to): POs raised in the period
  plus any older PO with something still to come (Draft, Sent, Partially
  Received); cancelled ones left out. Drafts stay in, marked "Draft, not
  sent", because a PO only becomes Sent when emailed from the app. Grouped
  by supplier, then PO (expand for lines): ordered, received, still to come
  (values incl. GCT and levy, split by quantity); "closed short" lines show
  what is not coming; overdue = expected date passed with something to come.
  "Only what is still to come" filter.
- Tests: opsreports.test.ts. Shared 80, API 653, web 16.
- Batch numbers (same day, his addition): production_batches.batch_code
  (migration 041). All Alka Vida cased goods made in one session share a
  batch number; other brands have their own. The production form has a Batch
  number box: required for cased goods (checkBatchCode, refused blank),
  optional for 5-gallon. It fills itself from the same brand's cased run that
  day (GET /api/production/batch-suggestion?productId&day ->
  batchCodeSuggestion) until typed over, and notes when a different number is
  typed. Shown on the Production list, editable in Edit… (sent only when
  changed, so older runs without one still edit), in the audit summary, and on
  the Production report and its export. Earlier runs stay blank.
  Tests: opsreports.test.ts (batch numbers); cased test runs now pass a
  batchCode. API 654.

## List of addresses without a pin (13 Nov 2026)
His question, after running "Find approximate pins": how to see the addresses
that cannot be approximated. Settings › Delivery zones › Pins from the typed
address now has "Show the addresses without a pin": every active delivery
address (main or extra) with no pin, with why - "Google could not place it"
(looked up with these words, nothing usable, or only the parish), "No
address typed", or "Not looked up yet" - filter pills, a link to each
customer, and Export to Excel. GET /api/settings/approximate-pins/missing
(admin) -> approxpins.missingPins. These are the stops that still go last
when a round is sorted. Test: approxpins.test.ts. API 655.

## Office staff and administrators who also drive (18 Nov 2026)
His question: can office staff also be a driver? A login has one role, and an
email can only have one login, so before this they needed a second (driver)
login. His rulings: allow one person to both log the load and confirm it as
the driver (the 10 Oct dual-accountability check), but flag the round; offer
the tick on administrator logins as well as office staff.

- users.can_drive (migration 042). Settings › Users: "Can also drive" tick
  on office/admin logins (add and edit), an "also drives" chip in the list.
  users.createUser/updateUser take canDrive; refused on driver and customer
  logins; unticking is refused while they are the driver on an open round.
- The server reads can_drive on every request (lib/auth.userAccessDetail, in
  the same query as active), so the tick works without signing in again;
  Actor.canDrive; core.canDrive(actor) / requireDriver(actor). The web asks
  /api/auth/me once per sign-in to pick up a change (App.tsx) and
  lib/api.drives(session).
- What a ticked login gets: listed in the round's driver drop-down as
  "Name (office)" (routing.listDrivers returns `office`); assignDriver
  accepts them; My route in the office menu under Deliveries; confirm-load
  and load-additions/:id/confirm are open to admin/user at the route and
  checked in the service (requireDriver). confirmLoad claims the round with
  assignDriver(..., { asDriver: true }) so an office login confirming never
  takes over a round assigned to another driver. "Changes to my load" push
  alerts (push.ALERT_KINDS load, alerts.ts, NotificationsCard.kindFits).
  Their office rights are unchanged; the office "start without a loading"
  path is unchanged.
- The flag: trucks.sameAsLoader(confirmedBy, loggedBy, loaderIds) - the
  person who confirmed as driver also logged it (loaded_by / added_by) or was
  named as its loader. getLoad/truckPosition -> samePerson (name or null,
  load or any confirmed addition); each addition -> samePerson; loadingsReport
  and reports.roundsReport -> samePerson (SQL). Shown by
  components/Truck.SamePersonFlag on the round page (step 2 chip + The
  truck panel), the settlement's truck panel, the End of day and Rounds
  report tables (and their Excel exports), the loadings report, and a note
  in the End of day PDF. The audit entry carries samePerson: true and reads
  "... Flag: loaded and confirmed by the same person." Nothing is blocked.
- Tests: candrive.test.ts (12). API 667, shared 80, web 16.

## Warnings before adding an order to a round by hand (19 Nov 2026)

Everton: 360 Degrees ordered 4 x 5-gallon + 2 cs 280 ml for Tue 17 Nov
(SO-001269, made a weekly standing order). Tuesday's stop was recorded
Delivered in full though the 2 cases did not go; on Wed 18 Nov next
Tuesday's standing-order run SO-001270 (for 24 Nov) was put on Wednesday's
round by hand to carry them, and recorded delivered in full - invoiced twice
(INV-016705, voided by him 19 Nov), 4 fulls / 2 empties counted twice, and
24 Nov left with no order. Audit in project doc
claude/360-degrees-double-delivery-nov-2026.md. Sweep of all orders: no
other account customer with the same items delivered twice within 3 days.

- `delivery.addOrderWarnings(t, sheetId, orderId)` -> string[]:
  - the order is booked for a LATER day than the round: strong wording when
    it is a standing order's run (`parent_recurring_id`) - that week is left
    with no order; lighter wording otherwise (customer wants it early);
  - the same customer has the same items (same product + total bottles on
    every line) on a round within 2 days either side, Delivered or still to
    go. Walk-in customers are not compared.
- `delivery.addOrderToSheet(..., { confirmed })`: with warnings and no
  `confirmed: true` it refuses (RuleViolation). Returns `warnings`; the audit
  entry carries `warningsOverridden` and reads "... added to the ... round by
  hand, after a warning: ...".
- API: `GET /api/delivery-sheets/:id/add-order-check?orderId=` -> { warnings };
  `POST .../add-order` takes `confirmed`.
- Round page (RouteDetail): "Add to round" asks the check first; warnings
  show in a yellow box with "Add it anyway" (green outline) and "Don't add
  it". Walked in a browser on a local copy.
- Tests: new addwarnings.test.ts (4, incl. the 360 Degrees case);
  rounds.test.ts confirms past the new warning where its fixture reuses the
  same items. API 665, shared 80, web 16.
- Live data fixed 19 Nov (through the app's screens): SO-001270's Wed stop
  corrected to 0 fulls out / 0 empties back (their bottles now 4 out, 2 back,
  2 held; empties stock -2); SO-001328 entered for Tue 24 Nov (4 empties
  expected). Not changed: finished goods - 2 cs 280 ml were taken twice
  (Tue shelf + Wed truck); 5-gallon depends on what physically went on
  Wednesday's truck - next stock count puts both right. 360 Degrees has no
  delivery zone, so its orders never auto-route.

## Part delivered, put right in the office; who applies stop corrections (19 Nov 2026)

Everton: the office must be able to correct a driver's stop errors at
settlement - above all Delivered pressed for a whole order when part stayed
behind (360 Degrees, 17 Nov). Rulings: existing rules generally apply;
office staff correct the driver's stop errors at settlement themselves;
anything after settlement comes to an admin for approval.

- Who applies a stop correction now (`settlement.requestStopCorrection`):
  admin - at once, always; office - at once while the round is not settled,
  EXCEPT a change to the cash the driver recorded (amount or method), which
  still goes to Needs a decision (the collusion guard pinned by api.test.ts);
  office after settlement - to Needs a decision. Cash on a settled stop is
  still refused (Payments received). The "is part of settling it" reading of
  his ruling for cash is to confirm with him.
- New: correcting WHAT WAS HANDED OVER (`changes.deliveredLines` + new
  `changes.restOn`), allowed before and after settlement
  (`settlement.correctHandedOver`, inside applyStopCorrection):
  - only on a Delivered stop with an order; each line between 0 and what the
    order has left for this stop (ordered less other Delivered stops);
    nothing left at all is refused (Undo is for that);
  - stop lines rewritten; order delivered figures recounted
    (recomputeDelivered) and status refreshed;
  - invoice the stop raised rebuilt from the stop's lines at the order's
    prices via new `invoices.editInvoiceIn(t, ...)` (editInvoice is now a
    wrapper: admin check + tx); paid above the new total -> the automatic
    credit note, as with any edit. A weekly/monthly customer with a cycle
    invoice already raised for the order is refused (edit that invoice);
  - stock: no round_loads row -> the difference goes back on (or off) the
    shelf, ledger 'Adjustment' dated the round's day; loaded round -> left
    alone (counted back with the truck's returns);
  - full 5-gallons out move with the returnable lines unless the correction
    gives bottlesDeliveredFull;
  - left on the order -> `delivery.sendRemainder(..., { allowNoRound: true })`
    (now exported): "Rest of order" on that day's round; a customer with no
    zone has it waiting for that day. `restOn` is required when something is
    left.
  - Office requests after settlement carry `quantitiesSummary`
    ("handed over Alka Vida 280 ml: 2 cs → 0 cs") for Needs a decision /
    Approvals; deliveredLines are not shown raw.
  - Audit: 'adjust' DeliveryStop with `handedOver` {orderStatus, restOn,
    invoiceNumber, creditNoteId, stockBack, fullsChange}; reads "... corrected
    [after settlement] by X. What was handed over changed; invoice N rebuilt;
    the rest goes out D." (the old wording said "after settlement" always).
- Screens: new components/HandedOverFix.tsx ("What was handed over": per
  line Handed over / Of, "The rest goes out on", Why). On the stop page
  inside Correct this delivery (Delivered stops), above "Bottles, cash and
  the note"; on the settlement page as "Part delivered? Correct what was
  handed over" in each delivered stop's panel. Button wording follows who
  applies it (Save / Send for approval).
- Tests: new partcorrection.test.ts (6: the 360 Degrees case end to end incl.
  the rest delivered and billed once in all; after settlement -> approval ->
  credit note; admin after settlement; loaded round leaves stock; fulls
  follow 5-gallon; refusals). API 677, shared 80, web 16. Walked as office
  staff on the settlement page of a local copy.

## Delivered emails go at settlement (19 Nov 2026)

Everton: confirmations and invoices should go when the round is settled, not
when the driver marks the stop delivered. Seen on Broadbent Constant Spring,
19 Nov: the email went at 11:23 with the invoice saying "To pay $200" (a
$400 credit had just been applied) though the driver took $600 - a driver's
cash only reaches the invoice at settlement.

- server.ts POST /api/stops/:id/outcome no longer calls sendDeliveredEmail.
  The "moved to another day" email still goes at once.
- POST /api/delivery-sheets/:id/settle, after settleRoute succeeds, calls
  new `messaging.sendRoundDeliveredEmails(db, sheetId)` (fire and forget):
  every Delivered stop with an order on that round, one at a time, through
  sendDeliveredEmail - so the same switch (Settings › Automatic emails,
  order_delivered_emails), the customer's own "orders" tick, part-delivered
  wording and the once-per-stop key (`${order}@${stopId}`) all still apply.
  Stops emailed under the old timing are not emailed again.
- Order-placed emails unchanged (at order time).
- AutoEmails.tsx wording: "... sent once the round is settled, so the
  invoice shows the money collected".
- Test: deliveredemail.test.ts (server-level: recording sends nothing,
  settling sends one showing "Paid, thank you", a second run sends none).
  API 678, shared 80, web 16.

Broadbent clean-up (to confirm with him, nothing done yet): the
"Payment after delivery of SO-001222" $600 payment-only stop on the 19 Nov
West St. Andrew round duplicates the $600 the driver recorded at the stop -
take it off before settling. Optional tidy: RCT-001191 ($400, 13 Nov) was
reversed and RCT-001231 ($400 "cash", dated 22 Oct) entered to replace the
deleted QuickBooks opening credit; moving RCT-001191 to INV-016514 instead
would keep cash-by-day right.

## Held 5-gallon price for current Retail customers; price-list tools (19 Nov 2026)

Everton: 5-gallon is the only product where Individual and Corporate prices
differ. Hold today's Retail customers on their 5-gallon price (J$434.78 + GCT
= J$500), open-ended until announced to customers; every new customer
(portal or office) gets the standard Retail price, which is the same as the
Corporate rate today (J$521.74 + GCT = J$600, also the product's list price),
unless staff change it as now.

How it is done (his steps once live, Settings › Products & pricing):
1. Rename "Retail" to e.g. "Retail - held" (all ~160 stay on it).
2. Add price list "Retail", "Copy the rates of Retail - held".
3. Set the new Retail's 5-gallon rate to 521.74.
Ending the hold: "Move everyone…" on Retail - held → Retail.

Built:
- pricing.createPriceTier(db, actor, name, { copyFrom }) copies every
  price_lists row of the source; returns ratesCopied. POST /api/price-tiers
  takes copyFrom.
- pricing.renamePriceTier: refuses a name in use (case-insensitive),
  audits renamedFrom. NOTE: signup.ts puts homes on the tier NAMED "Retail"
  and businesses on "Corporate"; the screen says so after renaming either.
- pricing.moveTierCustomers(db, actor, from, to): admin only; moves every
  customer on the list, inactive too; audit movedCustomersTo/movedCount.
  POST /api/price-tiers/:id/move-customers { toTierId }.
- auditwords: PriceTier sentences (renamed, created as a copy, moved, deleted).
- Pricing.tsx: "Start empty / Copy the rates of X" beside Add price list;
  each list chip has Rename (office + admin) and, for admins on a list with
  customers, "Move everyone…" opening a small panel (drop-down + Move them
  + confirm).
- CustomerForm.tsx: on a NEW customer, choosing "A person" fills the price
  list with the list named "Retail", "A business" with "Corporate", unless
  the price list was already picked by hand.
- Tests: heldprices.test.ts (3: rename/copy/re-rate keeps the existing
  customer at 43478 and puts a new sign-up on the new Retail at 52174;
  move-everyone incl. inactive, admin only; rename clash). API 681, shared
  80, web 16. Walked on a local copy.

Live, done 19 Nov through the screens: Everton Jhulur (Individual, on
Distributor for cases) got a 5-gallon special price 434.78; INV-016732
re-priced J$1,200 → J$1,000 and INV-016675 J$1,800 → J$1,500 ("5-gallon at
Retail rate ... cases stay at Distributor"). INV-016534 (5 L case) left.
Other tier/type mismatches reported to him, not changed: ALAN WILES
(Individual/Wholesale), Alex Brown (Individual/Corporate), Brandon Thomas
(Individual/Distributor), Dr. Kevin Harvey, Lennox Turner, Luckie Matias
(Individual, no tier = list price), ICS (Corporate/Retail).

## Discounts need an administrator; walk-in prices (19 Nov 2026)

Everton: "the discounts need approval from admin". Before this only a
discount added to an invoice already raised was queued; a discount on the
ORDER (New sale, edit order, counter sale) went straight onto its invoice. On
19 Nov Collin rang up three walk-in sales at 16.7% off that way (SO-001332
to SO-001334): the New sale screen showed walk-ins the LIST price (J$600)
while the sale charged the Cash Walk-In record's Retail price (J$500), so the
"discount" took them to J$416.50. The cash taken was ~J$500 a jug; the extra
J$1,332.80 sits as credit on Cash Walk-In. Removing those three discounts is
offered to him, not done.

Walk-ins (his ruling): stay on the current Retail prices, held with the
batch until officially changed (Cash Walk-In is on Retail, so renaming
Retail -> "Retail - held" keeps it there).
- GET /api/products?for=walkin now returns the Cash Walk-In record's prices
  (its special prices, then its price list) in price_per_case/bottle_cents;
  New sale says "Walk-in prices." for a walk-in.
- customers.createCustomer: a walk-in put on file (isWalkIn) with no price
  list takes Cash Walk-In's (before: none = list price).

Discount approvals:
- Migration 043: customer_orders.discount_status Approved|Pending|Rejected,
  default Approved (everything on file, FOC arrangements included).
- createOrder: discount > 0 -> Approved if an admin set it; a standing
  order's run inherits its schedule's status (no request per run); otherwise
  Pending + approval_requests row ('Discount', entity_type 'CustomerOrder',
  amount, percent/fixed, reason = new input discountReason). Warning returned.
- editOrder: a changed discount by office -> Pending + new request (older
  pending request for the order closed as "replaced"); taken off, or an
  admin's change -> Approved, pending requests closed.
- Invoices from orders (delivery.invoiceFromDelivery, counter's invoice,
  cycles) pass discountStatus Pending while the order's is pending: billed
  in full, discount recorded, not counted (existing createInvoice behaviour).
  A weekly/monthly invoice waits if any order on it is pending.
- approvals.reviewApproval -> decideOrderDiscount: Approved -> order + its
  pending runs Approved; their pending invoices get the discount
  (single-order: applyDiscountToInvoice with the invoice's own pct/fixed;
  multi-order: per-order discount on its own lines, once none is pending).
  Rejected -> discount off the order(s), totals recomputed, invoices'
  discount_status Rejected (they were already full).
- Other ways to charge less, office staff refused (admins fine):
  resolveLines({ pricedBy }) - a typed line price below the customer's own
  (special > list > product) on orders, order edits and quotes (quote
  conversion and standing-order runs skip it: already authorised);
  customers.setSpecialPrice below their price list rate.
- Screens: New sale shows a yellow note + "Why the discount" box for office
  staff when a discount is entered; Orders edit panel note; Orders list chip
  "discount waiting"; Needs a decision explains an order discount.
- Note: a walk-in pays the discounted amount at the counter, so Cash Walk-In
  shows the difference owing until the admin approves.
- Tests: discountapproval.test.ts (9); quotations/revisions tests that had
  office staff pricing below the rate now act as an admin. API 690, shared
  80, web 16. Walked on a local copy (office New sale walk-in -> admin Needs
  a decision).

## Customers list: sort by heading + Export to Excel (20 Nov 2026)

Everton asked for the Customers screen to sort by column heading and for
the customer list to be downloadable.
- pages/Customers.tsx only (no API change). Uses ListTools useSort/SortTh
  like Invoices and Payments: Name, Contact (sorts by phone, else email),
  Zone, Route #, Tier, Balance. Unsorted until a heading is clicked.
- "Export to Excel (n)" button beside the search count: lib/csv downloadCsv
  of the list as found and sorted on screen, file customers-YYYY-MM-DD.csv.
  Columns: Name, Phone, Email, Delivery address, Zone, Delivery days (own,
  else the zone's run days), Route #, Customer type, Price tier (or "List
  price"), Billing, Payment terms, GCT exempt, Balance (dollars).
- Active customers only (listSelectableCustomers); web tsc + build clean.

## Bottle movement per customer + adjust bottle balance (20 Nov 2026)

Everton: "Can I see the bottle movement per client under their bottle
details? also ability to edit their bottle balance if needs be?"
- Customer page > Bottles tab: new "Bottle movement" table (components/
  BottleHistory.tsx), newest first, latest 25 then "Show all": date, what
  (opening balance / delivered on a round / counter or collected order /
  empties collected / bought outright / balance adjusted, with lost and
  bought noted), order, full out, empties back, change, ours with them after
  (running balance). Export to Excel of the whole history.
- "Adjust balance" (admins only): they actually have N, as at a date (not
  future), reason required. Records the difference as one row in
  customer_bottle_moves with `adjusted` (+/-) and created_by (migration
  044_bottle_adjustments.sql; numbered after his 043_order_discount_approval).
  Counts only towards what they hold of ours: not a delivery/return/loss/
  sale, does not move the empties at the plant. Audit log 'adjust'.
  Adjustment rows have a red Remove (admins, optional why; audit 'delete').
- bottles.ts: CUSTOMER_MOVES carries `adjusted`; every holding sum adds it
  (poolFigures, customerHoldings, bottleAccount, which also returns
  `adjusted` for the window). New bottleMoves, adjustBottleBalance,
  removeBottleAdjustment. Routes: GET /api/customers/:id/bottle-moves,
  POST /api/customers/:id/bottle-adjustments,
  POST /api/customers/:id/bottle-adjustments/:moveId/remove.
- Bottles tab summary and the on-screen statement show an "Adjusted" figure
  when there is one. The opening-balance form stays as it was.
- Office staff can see the history but not adjust (same as opening balances).
- Tests: bottleadjust.test.ts (4). API 694 pass on his local copy (which had
  the 19 Nov discount-approval work not yet on GitHub). Walked on a local copy.

## Charges and services as products; PO supplier filter (25 Nov 2026)

Everton: "In the creation of products, its all tied to bottles at the
moment. So if we only want to charge for packaging because arrangements
changed we are unable to do this." Example: BML makes its coolant; Alka
Vida gives the labour and the case packaging, invoiced as a packaging charge
per case, seen only by BML. Other charges (delivery fee et al.) the same.
He also asked for a filter by supplier on the Purchase orders screen.
He said "build it" without answering two open questions; defaults taken:
charges are office only, and they show on the driver's stop and invoice but
never count in truck loads or stock.

NOTE: built on the 20 Nov code (his folder). The 24 Nov complimentary-water
update (migration 045, zip sent in that chat) was NOT in his folder; this
migration is numbered 046 so the two can go in together.

- Migration 046_charges.sql: products.is_charge, products.charge_unit, and a
  CHECK that a charge has bottles_per_case 0, is not returnable and is not
  the bottle charge.
- pricing.ts: createProduct takes isCharge + chargeUnit (required, stored
  lower case); a charge is forced to 0 per case, not returnable, no size.
  updateProduct refuses switching water<->charge, cases or returnable on a
  charge; chargeUnit editable. priceMatrix: isCharge, chargeUnit, unit
  'charge'. Price lists and special prices work as for any product (unit
  price in price_per_bottle_cents).
- Visibility (brands.ts productAvailableSql): a charge on a client's brand
  only for that client (existing rule); one on our brand for anyone, even a
  client who buys only their own brands.
- Office only: GET /api/products for a customer login leaves charges out;
  createPortalOrder refuses them; website siteInfo leaves them out; Portal
  screen filters them.
- Never stock: excluded from stockmoves (deliveredBottles, stopBottles, and
  takeFinishedGoods skips them), trucks (orderedOnRound, loadableProducts,
  truckPosition), settlement stop corrections, stock list (finishedGoods),
  count list and recordCount (refused), completeProduction (refused),
  collections stop options, bottle pool, reminders ("same again" text),
  material-cost report. Production screen and HandedOverFix filter them.
  Standing orders DO carry charge lines.
- Wording: shared/src/charges.ts (copy in web/src/lib/charges.ts):
  unitCount "12 cases" / "1 delivery", perUnit "per case". qtyWords takes an
  optional chargeUnit (emails, round sheet, end of day PDF). Invoice PDF
  description "per case". Sales by product and End of day carry chargeUnit.
  Driver stop shows the unit and "a charge, nothing to hand over".
- Screens: Products & pricing has the kind choice on New product (Bottled
  water / Charge or service: name on the invoice, Charged per with
  suggestions, list price per unit, brand "only that client sees it"), a
  "Charges and services" grid with "Change unit" in place of Materials.
  New order: charges listed as "Name (charge, per case)", size "per case",
  quantity labelled in the unit. Orders edit, Invoice detail + admin edit,
  Quotes, Credit notes and Reports use the unit.
- Purchase orders list: "Supplier" drop-down (suppliers that have POs, A-Z)
  beside Find and Status; with one picked, a line shows how many POs, the
  amount ordered (cancelled left out) and still to come, plus "show all
  suppliers". Export to Excel names the file after the supplier.
- Tests: charges.test.ts (9). API 707, shared 80, web 16 pass. Walked in
  Chrome on a local copy (new charge form, charges grid, New order for BML
  with packaging + delivery fee, Production/Stock without charges, PO
  supplier filter).

## Delivery orders with no round; zones for "Not sure" sign-ups (25 Nov 2026, evening)

Everton asked how to see orders not on a round (delivered ones included),
then for an alert "the moment a delivery order has no round": not email, a
quiet count beside Delivery rounds and on Today that clears itself once the
orders are on a round. Also: who sets the zone for a sign-up "Not sure"?
His answers ("all agreed"): office staff may set zones too; keep a phone
notification as a backup; email the customer their delivery day (customer
emails are switched back on).

- services/noround.ts: worked out live, nothing stored as an alert.
  NEEDS_ROUND_SQL: Delivery, Pending or Partially Delivered, not
  needs_review, not recorded_late, no Pending stop on an Open round. Reasons:
  no zone / missed on the X round / taken off (or round deleted) / part
  delivered / not placed. Also counts active self sign-ups with no zone (not
  twice when their order already says "No delivery zone").
  putOnRound (zone set on the customer if none; a new day if its date has
  passed), putOnRounds (batch, reports skipped), setCustomerZone (places
  their waiting orders, emails "Your delivery day is..." once per zone to a
  self sign-up), afterZoneSet (also run by updateCustomer when a zone is
  set on Details).
- Migration 047: customer_orders.off_round_at/off_round_note (set by
  removeStop and deleteRound, cleared by placeOnDeliverySheet); auto_emails
  kind check adds ZoneSet, and DeliveryDay + ConfirmEmail, which were never
  in it (those emails went out but could not be logged and were treated as
  failed).
- Routes: GET /api/no-round, POST /api/orders/:id/put-on-round,
  POST /api/orders/put-on-rounds, POST /api/customers/:id/zone;
  /api/pending-counts has noRound.
- markSignupReviewed refuses until a zone is set ("set their delivery zone
  first"); Needs a decision card has a zone picker + "Set their zone", and
  "Looks right" is greyed until then.
- Alerts (alerts.ts): "No round: SO-..." push to admins and office with
  New-order alerts on, once per time an order loses its round, after a
  2-minute grace (md5 key in staff_alerts_sent). Not-sure sign-ups also push
  "Set a zone" to office logins.
- loadingSummary: notOnRound (this zone and day's orders not on the round),
  shown as a warning on Loading the truck.
- Screens: quiet amber badge on Delivery rounds (nav-badge quiet); Today
  panel "Deliveries with no round" (components/NoRoundPanel.tsx) with Put on
  its round (zone picker / new day when needed) and Set their zone; the same
  panel on Delivery rounds for the chosen day (all when none); Orders: Round
  filter (Any / On a round / Not on a round, ?round=none), reason under the
  status, ⋯ Put on its round, batch "Put on their rounds".
- Tests: noround.test.ts (11); signup test updated. API 718 (with
  charges), shared 80, web 16. Walked in Chrome on a local copy.

## Several rounds a day, 27 Nov 2026

His ask: "I need to create multiple rounds on the same day, for different
drivers etc., reassigning customers from rounds due to reasons." His
rulings: (1) new orders follow the first round of their zone and day that
has not started; (2) a round may mix zones once stops are put on it by
hand, and rounds can be merged; (3) stops can be moved after a round has
started, with the driver re-sorting; (4) the reason for a move is optional.

- Migration 050: drops the unique "one open round per zone per day" index
  (plain index instead); delivery_sheets.name, created_by_name,
  resort_needed_at, resort_note.
- orders.placeOnDeliverySheet: picks the first Open, NOT started round for
  the zone and day (by created_at). If rounds exist but all have started,
  the order is not placed: off_round_note "Every X round for <day> had
  already started", so it shows under Deliveries with no round (before,
  it joined the started round). With no round at all, one is made, as before.
- services/rounds.ts (+ roundzones.ts for STOP_ZONES_SQL / labelOf):
  createRound (today or later; zone must exist; a second round for the same
  zone/day is auto-named "<zone> 2"; optional driver via assignDriver,
  vehicle, name), updateRound (name, vehicle), moveTargets (other open
  rounds that day), moveStops (pending delivery stops with no money on
  them, same day only; joins a started round at the end, else at the
  customer's usual place), mergeRound (the merged round must not have
  started and have nothing recorded; stops + pending collections move; the
  round is deleted).
- Goods: a stop moved off a truck whose load the driver confirmed leaves
  its water on it (counted back at the end); moved onto one, a load
  addition is made (stock off the shelf) for the driver to reconfirm
  (trucks.recordAddition). A loading logged but unconfirmed only gets a
  warning to change it. Merge carries the merged round's loading across
  without moving stock: becomes the other round's loading, is added into
  its unconfirmed loading, or is an addition (no shelf move) to a confirmed
  one; if the other round is out with no loading, it goes back on the shelf.
- Mid-round re-sort: moving or merging onto a started round sets
  resort_needed_at. locations.loadSheetForSort then allows sorting the
  Pending stops only, from the last worked stop's pin; applySort numbers
  them after the worked stops, never saves "usual", clears the flag.
  routing.keepStopOrder clears it without sorting. alerts.ts pushes "Your
  stops changed" to the driver (claimKey 'resort').
- Routes: POST /api/delivery-sheets (new round), PATCH
  /api/delivery-sheets/:id, GET /api/delivery-sheets/:id/move-targets,
  POST /api/stops/move {stopIds, toSheetId, reason}, POST
  /api/delivery-sheets/:id/merge {intoSheetId, reason}, POST
  /api/delivery-sheets/:id/keep-order. listSheets/getSheet return
  stop_zones; round names shown on the delivery sheet PDF, rounds report,
  End of day, driver stop and stock-ledger labels.
- Screens: Delivery rounds "+ New round" panel; Round column shows the name
  with zone, other zones and vehicle. Round page: Name and vehicle, Merge
  into another round, tick boxes + "Move to another round", a Move button
  per pending stop, the "Stops changed while the round is out" notice with
  Keep the order. My route: "Your stops changed" panel with Sort / Keep.
- Tests: severalrounds.test.ts (10); feedback.test.ts's started-round test
  moved to a day of its own. API 733, shared 80, web 16. Walked in Chrome
  on a local copy.
- Not done: moving goods truck-to-truck in the app (a stop moved onto a
  confirmed load is always taken off the shelf); collection stops are not
  moved one by one (they go with a merge); rounds by hand for past days.

## Failed stops showing empties collected, 27 Nov 2026

His report: "stops in the delivery rounds failed but empties marked
collected. I think it's the pre-fill of the empties." Right: DriverStop
pre-fills the empties box (what they said they'd hand over, else fulls up to
what they hold) and record() sent it with every outcome. Customer bottle
accounts and the empties at the plant were never affected (they count
Delivered stops only), but the round's "Empties back", the settlement's
expected empties (so the bottle variance) and the reports summed every stop.

- DriverStop: a non-Delivered outcome sends only empties the driver typed;
  a hint says so under the box.
- markStop: a non-Delivered outcome stores 0 fulls / empties / lost, whatever
  is sent (empties without a delivery go on an Empties collection stop).
- Totals count Delivered stops only: settlement review (emptiesFromStops,
  fullOut), settleRoute's bottles_out, the correction's variance re-work,
  reports (bottles back; rounds report empties_recorded), RouteDetail and
  DriverRoute sums.
- applyStopCorrection: on a stop not delivered, empties can only be cleared
  (> 0 refused) and clearing moves no stock. Settlement shows old listings as
  "N empties listed, not counted (not delivered)".
- Already-settled rounds keep their stored bottle_variance (not re-worked).
- Tests: failedstopempties.test.ts (2). API 735.

## Delivered short, nothing more to come, 27 Nov 2026

His report: Imperial Optical's order was delivered short on today's round,
"but the order is requesting another round instead of just being closed and
going to invoice". The driver's button reads "Delivered (they took less,
nothing more to come)", but markStop left the order Partially Delivered,
so it showed under Deliveries with no round ("Part delivered: the rest still
needs a round").

- Migration 051: customer_orders.closed_short_at, closed_short_note.
- orders.refreshOrderStatus: delivered > 0 and closed short = Delivered.
- orders.closeShortIn / closeShort: Partially Delivered only; sets the mark,
  clears off_round, takes any untouched Pending stop for the rest off its
  open round, audit-logged. POST /api/orders/:id/close-short (admin, user).
- markStop: Delivered with less and no remainderTo now closes short.
- Settlement correction (HandedOverFix): a "They took less: nothing more to
  come" tick sends closeShort: true instead of a day for the rest.
- Orders ⋯ "Close it: nothing more to come" on Partially Delivered orders;
  Deliveries with no round: "Nothing more to come" beside Put on its round
  for part-delivered orders. Invoicing is unchanged: the stop already
  invoiced what went (weekly/monthly customers: it waits for the cycle).
- Tests: closedshort.test.ts (3). API 738.
- For Imperial Optical (and any other order stuck the same way) once live:
  Orders ⋯ Close it: nothing more to come.

## Stray cents on credit, 27 Nov 2026

His report: Doris Jackson's stop asked for J$999.99, not J$1,000. Her invoice
was J$1,000.00; she had J$0.01 credit. Pre-4-Nov invoices of J$999.99 paid
with J$1,000 left a cent on account, and it loops: the cent goes on the
next invoice and the whole-dollar cash leaves a new one. Live audit (27 Nov,
read-only): 14 customers with a J$0.01 credit row (11 at exactly -J$0.01,
3 inside a balance owed), 2 real credits with a tail (Danielle Andrade
Goffe 3,700.01, Jon-Paul Morrison 2,000.02). No invoice had cents left owing.

His ruling: clear any odd cents of J$0.04 or less on a customer's credit,
whatever the rest of the balance; admin-only, ticked from a list; a
"Rounding adjustment" on account and statement; receipts unchanged.

- services/straycents.ts: listStrayCents (credit rows = unattached,
  confirmed, not reversed, positive, not kept for an undelivered order;
  tail = sum % 100, 1-4 cents), clearStrayCents (admin; splits the cents off
  a larger row, same receipt number, then reverses them with kind
  'Rounding'). The reversed cent can never go on an invoice again
  (moneyOnAccount skips reversed rows).
- GET /api/stray-cents, POST /api/stray-cents/clear {customerIds} (admin).
- Statement (ledger.ts): kind 'Rounding' reads "Rounding adjustment".
  End of day money and Payments received leave Rounding rows out. Receipt
  PDFs already skip reversals, so receipts add up as before.
- Payments screen (admin): "Stray cents on credit (N)" panel, Review and
  clear…, every row ticked by default.
- Tests: straycents.test.ts (2). API 740.

---

## Delivery sheet "Delivered" box; no expected empties (27 Nov 2026, evening)

Asked by Everton after the 5-gallon sheet audit (project doc
claude/5-gallon-recon-sheets-vs-app-nov-2026.md):
- The printed sheet had nowhere to write what was actually delivered, so
  short deliveries could not be checked (Lightfire 2 Nov, Kadine Stewart,
  Betty Williams / Fr. Clifton Harris 3 Nov).
- "expect N" under the empties box was copied into the app instead of the
  driver's figure (Universal Shocks, Betty Williams, Rubis). Not needed.
- He chose to drop the "empties to hand over" question from orders and stop
  pre-filling empties anywhere.

What changed:
- services/roundsheet.ts: new **Delivered** column (one blank box per order
  line; on multi-item orders each box carries a tiny product label). No
  "expect N" under Empties, no "Empties expected" total. Footer adds
  **Full returned unused** (loaded = delivered + returned unused).
  Column widths re-balanced (still 732 pt, landscape Letter).
- web NewOrder.tsx: empties are asked only when bottles change hands now
  (counter sale, or recording a past delivery). Future delivery/collection
  orders send emptiesExpected: null and add no bottle charge for a shortfall.
- web Portal.tsx: the customer's "how many empties will you hand over?"
  question is gone; a note explains the driver adds the bottle charge at the
  door for any full bottle without an empty.
- web DriverStop.tsx: the empties box starts blank (placeholder "Count");
  a Delivered stop with 5-gallon on it needs a typed figure (0 allowed).
  The bottle-charge offer now appears when full out > empties typed (never
  added by itself). Only typed empties are sent, on any outcome.
- web SheetEntry.tsx: new **Delivered** field per order line, required for
  a Delivered stop, with "of N" as the hint; empties required for
  5-gallon stops, hint "Count". Less than ordered goes through the same
  call as the driver: the order closes short and is invoiced for what went
  out (closeShortIn, 27 Nov).
- Unchanged: website guest orders still send emptiesExpected 0 when the
  guest ticks "no empties" (first-time buyer gets the bottle charge).
  Old orders keep their empties_expected; it is simply no longer printed or
  pre-filled. PortalOrders still shows it for old orders.

Tests: roundsheet.test.ts (+1). API 741 pass, web 16 pass, tsc clean,
vite build OK.

## Payment method on Sales transactions (28 Nov 2026)

Everton: "for the sales report I would like to include a column for the
payment method".

- api reports.ts salesTransactions: each row now carries `paymentMethod`,
  worked out from the Confirmed payments attached to the invoice, summed
  per method (so a payment and its reversal cancel out), largest first,
  joined with " + " (e.g. "Bank Transfer + Cash"). "Credit note" is added
  when a credit note has been applied to the invoice. Nothing paid reads
  "Not paid yet"; a J$0 invoice (complimentary) reads "No charge"; credit
  note rows are blank. Account credit applied later keeps the method the
  money was taken in (the payment row moves/splits onto the invoice).
  Provisional (unsettled round) money is not counted.
- web Reports.tsx, Sales transactions tab: new **Payment method** column
  after Status (muted for Not paid yet / No charge); the CSV download gets
  a "Payment method" column after Status.

Tests: paymentmethod.test.ts (3). API 744 pass, web 16 pass, web tsc +
vite build OK.

## Order reminders: time and sender, and a history (30 Nov 2026)

Everton asked whether he could track when reminders are sent. The app already
logged every reminder in `order_reminders` (customer, delivery day, channel,
sent_by / sent_by_name, sent_at, ok, detail) but only showed a "Sent ·
WhatsApp" tag. He approved both additions.

- **To send tab** (pages/Reminders.tsx): the tag now reads
  "Sent · WhatsApp · 2:14 pm by Shanice" (the day too when not today).
  `remindersFor` returns `remindedByName` (first name of the latest sender);
  `remindedAt` is now an ISO string.
- **History tab** (pages/ReminderHistory.tsx, route /reminders/history; the
  Tomorrow's reminders menu item now has tabs To send / History):
  - A delivery day (default today) or a stretch (‹ Earlier / Later ›, Today,
    Tomorrow, Last 7 days; up to 92 days).
  - One row per customer per day: every reminder sent (channel, time, sender;
    failed emails in red with the reason), the order for that day if any
    (number, when placed, status), and a result: Ordered after the reminder /
    Had already ordered / Reminded, no order (… yet, for a day to come) /
    Ordered without a reminder / Not reminded (due, past day, no order) /
    Not reminded yet.
  - Filters: Show (Everyone, Reminded, Due not reminded, Ordered, Reminded no
    order), Sent by, customer name. Summary line with counts.
  - `?customer=<id>` shows one customer over the last 60 days.
- **Customer page › Overview**: "Order reminders" panel (last 30 days, latest
  4 with sends, count of due days with no reminder and no order, See all).
  Office side only; the portal is unchanged.
- API: `GET /api/reminders/history?from&to&customer` (office/admin) →
  `reminderHistory()` in services/reminders.ts. "Due" is worked out per day
  with generate_series from the customer's delivery days (or the zone's run
  days) and extra addresses' days AS SET NOW (no history of them is kept);
  customers created after the day are left out. The order is the earliest
  non-cancelled, non-counter order for that delivery day.
- WhatsApp time = when "Send on WhatsApp" was pressed (click-to-chat; the app
  cannot see the send inside WhatsApp). Undo still deletes the tick, so an
  undone reminder does not appear.
- No migration. Tests: test/reminderhistory.test.ts (4).

## Layout audit: nothing spills out of its box (30 Nov 2026)

The Florida team sent a screenshot of a round page where the stop buttons
(↑ ↓ Move Remove Open) ran past the Stops panel and over "Cash and bottles so
far". Everton asked for an audit of the whole app and fixes.

- **Audit:** a local copy with long customer names and addresses, rounds with
  stops in each state, invoices; every office, driver, portal and public
  screen, every in-page tab, and the Move/Merge panels, at 1536, 1366, 1280,
  1250, 1180, 1024, 768 and 390px wide. Each screen was checked for anything
  running past its panel, panels overlapping each other, the page running
  wider than the screen, and clipped button text.
- **Found:** only the round page overlapped, between about 1100 and 1370px.
  Cause: `.inv-grid`'s side column plus `.order-actions { white-space: nowrap }`;
  and the "too-wide tables scroll inside their own panel" rule
  (`.main .panel:not(:has(.row-menu)):not(:has(.deskbar-pop)) { overflow-x: auto }`)
  only applied below 1100px.
- **Fixed (styles.css, end of file; RouteDetail.tsx):**
  - That safety-net rule now applies at every width, so a too-wide table can
    never run over its neighbour again.
  - The stop buttons sit in `.act-wrap` (flex, wraps; ↑ ↓ kept together in
    `.act-pair`; min-width 165px, none on phones), so they wrap to a second
    line: "↑ ↓ Move" / "Remove Open".
  - The round page (`.round-grid`) goes to one column at 1250px and below,
    with the truck and cash boxes under the stops, as on a tablet.
- **Re-audit:** no overlaps or spills at any width. Left as they are: wide
  tables that scroll sideways inside their own panel on tablets and phones
  (customers, materials, settlement, paper-sheet entry), as designed.

## Replace QuickBooks balances from a reconciled list (30 Nov 2026, night)

Everton reconciled Rubis and MOH in QuickBooks and ruled: **the reconciled
QuickBooks open-invoice list replaces the QuickBooks lines brought across at
go-live; invoices raised in the app since 23 Oct and payments stay as the app
has them; disputes are sorted in QuickBooks.** The app could change or void a
QuickBooks line but not add one or renumber one, so this tool does it.

- **Where:** customer page › More › *Replace QuickBooks balances* (admins only,
  not walk-ins). Choose the QuickBooks export (.xls as QuickBooks saves it,
  .xlsx or .csv), set *As at* (defaults to the end of last month), **Check**,
  then **Replace**.
- **.xls:** `web/src/lib/xlsfile.ts` reads the old Excel format with no
  library (compound file + BIFF8 records: text, numbers, formula results).
  `readSheets()` now uses it instead of refusing .xls.
- **The list:** `web/src/lib/qbOpenInvoices.ts` finds the heading row (Date,
  No.), takes Invoice rows only; *Balance* is what is open, else *Amount*.
  A list for a different customer name shows a warning.
- **Server:** `api/src/services/openingreplace.ts`,
  `POST /api/customers/:id/opening-balances/replace` `{ items, asOf, note, dryRun }`.
  Each live opening line (QuickBooks line, no products) is kept, changed
  (date/amount) or voided; list invoices with no `OB-<number>` line are added.
  A line standing in for another number (e.g. OB-15346 carrying 15856) is
  voided and the invoice comes in under its own number. A number used before
  and voided comes in as `OB-<n>-2`. Payments and credit on lines that change
  or go are taken off, then everything on the account goes on open invoices
  oldest first (`applyOnAccountOldestFirst` in payments.ts; money taken with an
  undelivered order is kept for it), then unused credit notes. Every step is
  in the audit log; the customer gets one summary entry.
- **Tests:** `api/test/openingreplace.test.ts` (the Rubis case, part-paid
  15675, refusals), `web/test/qbopeninvoices.test.ts`. All 764 pass.

## Complimentary water; Kool FM advertising offset (24 Nov 2026)

Everton: FOC customers have weekly/monthly limits set on their accounts; office
staff may give complimentary water with admin approval; it must show in reports
like discounts, itemized per customer, Excel and PDF. Over the allowance is
charged automatically with an alert; unused allowance lapses (calendar week
Mon-Sun or month); allowance in units (mainly) or J$ value. Giveaways create a
customer. The tag is "Complimentary", not "Free". One-offs from office staff are
held before they go out. Kool FM (water for airtime): terms vague, no tracking -
invoiced normally, settled by a non-cash "Advertising offset" payment.
Design and rulings: project doc claude/complimentary-water-and-kool-fm-nov-2026.md.

Model (migration 045_complimentary.sql):
- complimentary_allowances (customer, basis Units|Value, product, quantity or
  value_cents, period Week|Month, reason, active). One per product + one J$ per
  customer. Admin only (saveAllowance / removeAllowance; remove = inactive).
- order_line_items: complimentary (free, priced 0), comp_pending (asked by office
  staff, priced in full until decided), comp_kind Allowance|OneOff,
  allowance_id, value_per_case/bottle_cents (their price = what it is worth).
  customer_orders.comp_reason. invoice_line_items carry complimentary,
  comp_kind, comp_reason, value_*.
- approval_requests type 'Complimentary' (payload.afterTheFact).
- payments.method adds 'Advertising offset' (shared PAYMENT_METHODS too).

services/complimentary.ts:
- applyComplimentary(t, actor, customerId, day, resolvedLines, {excludeOrderId,
  approvedOneOff}) splits each line: product allowance, then J$ allowance (whole
  units), then a line asked Complimentary (OrderLineInput.complimentary) is a
  one-off (admin: free; office: pending, except up to what an admin already
  approved on that order); rest charged + warning when an allowance ran out.
  Bottle charge never complimentary. Usage = complimentary lines with that
  allowance_id on non-cancelled orders dated COALESCE(requested_delivery_date,
  order_date) in the period.
- createOrder: one-off needs compReason ("say why..."); pending -> needs_review,
  NOT placed on a round, request raised. afterTheFact (counterSale,
  recordPastDelivery) -> office one-off is free at once, reviewed after.
- editOrder re-applies (excluding itself); newly pending takes the stop off an
  unstarted round; no longer pending -> back on its round.
- decideComplimentary (from reviewApproval): held -> Approved: lines free, put
  on round; Rejected: charged and goes out, or {cancel:true} cancels.
  afterTheFact -> Rejected: lines re-priced at value, invoices re-priced via
  editInvoiceIn (credit note if already paid).
- Held orders refused by addOrderToSheet and collectOrder; cycle invoices skip
  orders with comp_pending; decideSameDayOrder keeps it held if comp pending.
- Invoice lines get the flags via COMP_COLUMNS/COMP_JOINS/compFields in
  delivery.invoiceFromDelivery, counter.invoiceAndTakePayment,
  cycles.pendingDeliveries, settlement stop correction; editInvoiceIn keeps
  them; priceLines forces a complimentary line to 0.
- complimentaryReport(db, from, to, customerId?): by the day it went out
  (round stops + pickup/counter/recorded-late orders), value, material cost
  (recipe, as Margin), kind/reason, approved by; byCustomer, byReason, waiting.
  complimentarypdf.ts renders it. Sales report and End of day show a
  complimentary line (not a sale). End of day leaves Advertising offset out of
  money received (money.offsetCents shown on its own).
- Routes: GET/POST /api/customers/:id/allowances, PUT/DELETE .../:allowanceId,
  GET /api/reports/complimentary(.pdf)?from&to&customerId.
- customers.createCustomer: forGiveaway = no email needed.
- cleanup.ts empties complimentary_allowances; auditwords has sentences.

Screens:
- Customer page: new Complimentary tab (components/ComplimentaryPanel.tsx):
  allowances with "6 of 10 this week", add/change/remove (admin), and what they
  have had, Export to Excel + PDF.
- New sale: Giveaway button beside Walk-in (pick or "+ Add a new customer":
  name, phone, email optional, person/organisation); every line complimentary.
  Per-line "Complimentary" tick for an account customer; allowance notice; the
  totals preview applies allowances; reason drop-down (Samples & promotion,
  Event/sponsorship, Donation, Goodwill) + details. compReason = "Reason: details".
- Orders: edit panel has the tick + reason; list chips "complimentary waiting" /
  "complimentary".
- Needs a decision: Complimentary - "Approve: it goes out", "Charge it instead",
  "Cancel order" (after the fact: Approve / Charge it instead).
- Reports: Complimentary tab (stats, by reason, by customer with lines, Open PDF,
  Export to Excel); Sales and End of day lines.
- Payments / customer page / invoice / payment menu: "Advertising offset".
- Invoice screen and PDF: complimentary lines at J$0, "Complimentary (value...)".
- Copied into his folder 1 Dec 2026, merged onto the 1 Dec checkpoint (charges,
  several rounds, reminders, portal invites); migration stays 045 (the number
  was kept free for it). Tests after the merge: API 772, shared 80, web 19.
- Tests: complimentary.test.ts (15). Walked on a
  local copy with Chrome (allowance, office one-off held then approved,
  giveaway with a new customer at the counter, report, PDFs).
- Past FOC orders (100% discounts) are left as they were.

## Counter sales for weekly / monthly customers (2 Dec 2026)

Why: Alka Lyfe Distribution ALD is billed Weekly (Net 30), but the office took
its orders as counter sales ("Taking it now"), and a counter sale always raised
its own invoice, so ALD got an invoice a day (INV-016602, 016615, 016617,
016674, 016739, 016864, 016881). Everton's rulings: a counter sale for a weekly
or monthly customer goes on their weekly / monthly invoice; leave the invoices
ALD has already been sent; INV-016882 (27 Nov, raised with Invoice now) stays
and is sent; INV-016864 and INV-016881 (1 and 2 Dec) are regrouped into this
week's invoice, raised at the end of the week.

What changed:
- counter.ts counterSale: a non-walk-in customer billed on a cycle gets no
  invoice. The order is made as a Pickup (a collection, collected now:
  delivered quantities, fulfilled_on today, goods and bottles out, note
  "Counter sale"), so cycles.pendingDeliveries picks it up like any collection.
  Money paid is an unattached Confirmed payment with order_id. Idempotent on
  the same key. Returns onCycle + orderNumber, invoiceId/invoiceNumber null.
  Route /api/counter-sale: receipt payment ids by order_id when onCycle.
- cycles.ts cycleMoveCheck / moveInvoiceToCycle (admin): an invoice raised on
  its own for a weekly / monthly customer's counter sale or collection is voided
  (invoices.voidInvoiceIn, the void now usable inside a transaction), its
  invoice_orders rows removed, Counter orders become Pickup, audited. Refused:
  void, credit notes / credit applied, from a round, order on another invoice,
  totals changed since it was raised, per-delivery customer. The hourly run
  raises the period invoice (dated its last day) once the period is over.
- GET /api/invoices/:id adds cycleMove for admins; POST
  /api/invoices/:id/move-to-cycle.
- New sale: hint under "Taking it now" for a weekly / monthly customer; the
  result reads "It goes on their weekly invoice". Invoice page: More ›
  "Move to their weekly invoice…" with a panel saying what happens.
- Tests: countercycle.test.ts (8). API 774, shared 80, web 19 all pass.

## Existing customers who sign up again (2 Dec 2026)

Why: Sharon Beckford, Atai Tenn (on file as "Laurence A. Tenn") and Yanik
Redway were invited at their Yahoo address, pressed "Continue with Google"
with a Gmail the app did not know, and each got a second account. Same phone
in every case. Everton: catch it at sign-up, fix the three, and keep the
second email.

What changed:
- Sign-up (signup.ts signUp): when the phone (last 7 digits) is on exactly one
  existing customer with a real email (not blank, "No Email" or
  example@example.com), no account is made. A link (3 days, at most 3 a day
  per customer) goes to the email on file; the response is { linkSent,
  sentTo: masked }. The pending login (email + Google sub, or email + hashed
  password) waits in account_link_requests (migration 053). "This isn't me"
  resends with notExisting: true and opens a new, flagged account as before.
- POST /api/auth/link-account (public) - acceptLinkRequest: makes the login,
  switches off the account's old login (retireLogin: inactive, google_sub
  cleared, email renamed "... (replaced YYYY-MM-DD xxxxxxxx)"), puts the new
  one on the customer, keeps the second email as a copy address
  (keepSecondEmail -> customers.cc_emails, so invoices, statements and
  automatic emails reach both), audits, signs them in. Page #/link-account.
- mergeCustomers: the duplicate's customer login now moves to the survivor
  (survivor's own login retired), and the duplicate's email is kept as a copy
  address (moved.login, moved.cc_email). Needs a decision > New customer:
  "Same customer: link to <name>" for each same-phone match (admin), which is
  that merge with keepAddress.
- Register page: "You already have an account with us" step.
- Tests: accountlink.test.ts (8). API 788 + shared 80 + web 19 all pass.
- Same kind only (Everton, 2 Dec 2026, later): the email link is sent only when
  the one phone match is the same kind as the sign-up (home <-> Individual,
  business <-> Corporate). A home sign-up whose phone is on a company is most
  likely its contact person: their own account is made and flagged; Needs a
  decision says so ("(a business) ... probably that business's contact person").
  Register button now reads "This is a different account (e.g. my personal
  one): open it". listSignups duplicates carry account_type. API tests 789.

## Sub-accounts, phase 1 (2 Dec 2026) - built for him to test locally first

His rulings: the office and a company's main contact add colleagues and set
their access; locations stay open (some pay per location, some consolidate;
what matters is activity and statements by location - phase 2); removing
someone keeps their past orders on the account; phase 1 first. "Build and let
me test before trying to deploy."

What changed:
- Migration 054: account_access (customer_id, user_id, level Full|Orders,
  is_main, added/removed by/at). Backfilled from customers.user_id (Full,
  main). A trigger keeps it in step whenever customers.user_id changes, so
  invitations, Forgot password, Google sign-in, sign-up links and merges need
  no change.
- services/access.ts: accountsFor, accessOn, listPeople, addPerson (finds or
  makes the customer login; a new one gets a 7-day set-password link by
  email, an existing one a "you've been added" email), changeLevel,
  removePerson (soft), moveAccessOnMerge. The office may manage any account;
  a customer only as main contact of a Corporate account. Main contact can't
  be removed or downgraded.
- Sign-in (lib/auth login, signup sessionFor) opens on DEFAULT_ACCOUNT_SQL:
  main contact first, then oldest access.
- server.ts request hook, customer role: account and level read from
  account_access on every request (removal = 401 next request; level change
  immediate). Session gains accessLevel, isMain, accountCount, accountType.
  Orders-only is refused (403) invoices, statements, payments, receipts,
  credit notes, quotations, and changing profile/addresses/people; portal
  home and profile return position null.
- Routes: GET /api/portal/accounts, POST /api/portal/switch (new cookie, same
  expiry), /api/portal/people (GET; POST/PATCH/DELETE main contact),
  /api/customers/:id/people (office).
- Order confirmation also goes to the colleague who placed the order (from
  the audit log), unless already the account email or a Cc.
- Web: AccountSwitcher (portal, when more than one account), PeoplePanel
  (portal My profile; customer page > Details > People & logins); menu hides
  Statements & invoices and Quotes for Orders-only; home hides balances.
- Tests: subaccounts.test.ts (10). API 799, shared 80, web 19 all pass.

## Mark a customer inactive (2 Dec 2026)

His rulings: office staff and administrators both may; an inactive customer
who still owes keeps getting the monthly statement until it is cleared.
- customers.setCustomerActive, POST /api/customers/:id/active {active, reason}
  (admin, user). Refused while an order is Pending / Ready / Out for Delivery /
  Partially Delivered (lists them); ends standing orders (is_recurring false,
  paused, note); refuses the walk-in and merged records; audited with reason.
- Portal logins stop by themselves (accountsFor only lists active customers).
- paperwork.ts monthly statements: (active OR not merged) and balance > 0.
- Customer page: More > "Mark inactive" (red, asks for an optional reason) /
  "Make active again"; the chip reads "Inactive" (was "Closed account").
- Customers list: "Show inactive" tick (GET /api/customers?inactive=1, office
  only), with an Inactive chip on those rows.
- Tests: inactive.test.ts (3). API 802, shared 80, web 19 all pass.

## "On the website" per product; 5-gallon purified water (2 Dec 2026)

Everton: "we also sell to a small group of ppl 5 gallon purified water, could
this be added as a product but not a case sale? I also dont want it on the
website." His answers: any customer may order it at the office or on the
portal for now (Option A), and the tick puts it on the website later; same
jugs as the Alka Vida 5 Gallon (returnable); J$300.

- Migration 055: products.on_website (default true, so every existing
  product stays listed). siteInfo (/api/public/site) lists only on_website
  products; guest orders validate against that list, so it can't be ordered
  there either.
- pricing.ts: createProduct/updateProduct take onWebsite (a charge is always
  off); priceMatrix returns onWebsite.
- Products & pricing: New product has an "On the website" tick (ticked by
  default; hidden for charges and client brands); each Alka Vida water row
  has an "On the website" tick that saves at once.
- The product itself is set up by the office (not created by code):
  New product > Bottled water, size 5 gal, Bottles per case 0, list price
  300, Returnable ticked, On the website unticked. Returnable means it runs
  through the jug cycle, empties and bottle charge like the Alka Vida 5 Gallon.
- Tests: onwebsite.test.ts (2). API 804 (with the inactive-customer tests), shared 80, web 19.

## Printed stock count sheet (2 Dec 2026)

Everton: "Did we not have a physical stock count sheet?" Stock › Count had the
count sheet on screen only, so a full count meant blank paper first. He said
yes to a printable one before the physical count (after the sheets-vs-app audit).

- packages/api/src/services/countsheet.ts: renderCountSheetPdf(db). Portrait
  Letter, from stockSnapshot(db) so the lines and their order match the screen
  (finished goods by name, raw materials by category). Header: date of count,
  time started/finished, counted by, second counter; four lines on how to count
  (plant only, not trucks; cases then loose, damaged included then split out;
  5-gallon empties = unfilled jugs; blank = not counted, 0 = none; type it in
  at Stock › Count with the count date). Finished goods: Product, Bottles a case,
  Full cases, Loose bottles, Damaged, Notes (no cases box for uncased products
  such as 5 gallon). Raw materials: Material, Count in (unit), Counted, Damaged,
  Notes. Then "Found but not on this sheet" lines and sign-off (counted by,
  checked by, entered in the app by, date entered). Page numbers.
- A BLIND count: no system figures are printed, so the team writes what is
  there rather than aiming for a number. The difference and its reason come
  when it is typed in, as before.
- Route GET /api/stock/count-sheet.pdf (office: admin, user), inline.
- Stock › Count: "Print count sheet" button in the Count sheet panel head
  (openPdf, new tab); subtitle mentions it.
- Tests: countsheet.test.ts (2). API 774 pass, web 19 pass, web build clean.
  PDF rendered and looked at.

## Several sizes on one batch number (2 Dec 2026)

Everton: "in the production run, I can't input more than 1 size of a product
on the same batch code." The server never stopped it (batch_code is not
unique); the New production run form took one product per save. He said
build it as proposed.

- inventory.completeProductionSet(db, actor, { lines[{productId, cases,
  looseBottles, jugsScrapped}], batchCode, operator, notes, productionDate }):
  one transaction, all sizes or none. Each line is its own production_batches
  row (own PR number; Edit…/Delete…/reports unchanged) with the same batch
  code, day and operator. Refuses: no lines, the same product twice, two
  brands (other brands have their own batch numbers, 13 Nov 2026). Batch
  number required when any line is cased (checkBatchCode).
- completeProduction now goes through the shared recordRun(t, ...) helper
  (same behaviour; also refuses the bottle-charge product by id).
- inventory.productionSetFeasibility(db, lines[{productId, bottles,
  jugsScrapped}]): recipes added together per material, priced FIFO;
  noRecipe names sizes without a bill of material; empties = 5-gallon jugs
  filled + scrapped.
- Routes: POST /api/production/set, POST /api/production/set-feasibility
  (admin, user). POST /api/production stays for one run.
- Production.tsx: batch number, operator and date at the top; a table of
  sizes (product, cases, loose bottles, bottles, Remove) with "+ Add another
  size"; once a size is picked the other lines only offer that brand's
  products, not already on the entry; jugs scrapped under a 5-gallon line;
  combined Materials required; button "Record N sizes". Batch suggestion
  follows the first size. Recent runs: "Find batch or product" filter.
- Tests: productionset.test.ts (6). API 807 pass, web 19 pass, web build
  clean. Walked in Chromium on a local copy (3 sizes incl. 5 gallon on
  B-0212, filter by batch).

## Order confirmation held while a discount waits (3 Dec 2026)

Prompted by SO-001480 (Collin Smith, 1 Dec, Denise Saunders): office staff put
a 100% discount on an order instead of using Complimentary. The customer was
emailed a J$0.00 confirmation at once; Everton turned the discount down a
minute later and the order silently went back to J$500. His rulings (3 Dec):
hold the confirmation until the discount is decided; turning a discount down
offers "charge the normal price" or "cancel the order". (Steering 100%
discounts to Complimentary: he will circle back.)

- messaging.sendOrderPlacedEmail: not sent (automatic or by hand) while the
  order's discount_status is Pending or any line is comp_pending; automatic
  sends also skip Cancelled / Delivered / Partially Delivered orders.
  emailOrderConfirmation refuses with a plain message while waiting.
  New messaging.confirmationWentOut(db, orderId).
- approvals.reviewApproval: Discount on a CustomerOrder, Rejected with
  cancel:true → discount taken off, order cancelled (cancelWaitingOrder: must
  be Pending; standing orders refused with a message), comp_pending cleared,
  any other pending request on the order closed "order cancelled". Returns
  heldConfirmation (order discounts, and complimentary held before it went).
- POST /api/approvals/:id/review: for heldConfirmation requests, not
  cancelled → sendOrderPlacedEmail now (with the decided figures); cancelled →
  the cancellation email only if a confirmation had already gone out.
- listPendingApprovals: order { status, standing, confirmationSent } on
  requests about an order.
- Decisions.tsx: order discount rows get Approve / Charge normal price /
  Cancel order (Cancel only for a Pending, non-standing order); the text says
  when the customer has not had the confirmation yet.
- Tests: heldconfirmation.test.ts (6, through the routes). API 812 pass,
  web 19 pass, web build clean.

## A voided invoice owes nothing (3 Dec 2026)

Prompted by CSRA Jamaica: OB-15674 (J$5,000) and OB-14472 (J$500) were voided
by Luckie Matias on 1 Dec, yet the customer's Take a payment form still listed
them as owed, and money could have been put against them (none was: no
voided invoice in the live app has a payment on it).

Cause: the invoice_ledger view gave a Cancelled invoice balance_cents =
grand_total - paid, i.e. its full amount. Most screens and reports filter on
status <> 'Cancelled', but the customer page's payment form (CustomerRecord
`open`) did not, and receivePayment / recordPayment never checked.

- Migration 056_void_invoice_owes_nothing.sql: invoice_ledger.balance_cents
  is 0 for a Cancelled invoice (view otherwise as in 039).
- payments.receivePayment: an allocation to a void invoice or a credit note
  is refused; recordPayment refuses a payment on a void invoice.
- CustomerRecord.tsx: the payment form's invoice list leaves out Cancelled.
- Tests: voidinvoiceowesnothing.test.ts (2). API 820 pass, web 19, build clean.
- Later the same day, Everton: keep voided invoices hidden from the customer.
  /api/invoices leaves out Cancelled for the customer role; /api/invoices/:id
  and /api/portal/invoices/:id/pdf refuse a voided invoice to a customer
  ("could not be found on your account"); portal order detail leaves voided
  invoices out. The office still sees them (Cancelled, with the reason).
  Test added to voidinvoiceowesnothing.test.ts (3). API 821 pass.

## Orders: part-delivered close-out, order number opens the order, customer page shares the Orders list (3 Dec 2026)

Everton: "Why are passed partially delivered orders that are invoiced and
nothing more coming still on the orders screen? ... in the customers order
screen why is the additional step necessary to perform tasks on the order? I
think the link to the order should take us to the screen to 'change this
order' and the ... appears next to each order." Agreed and built.

- Cause of the stuck part deliveries: the Orders screen only drew ⋯ for
  Pending orders, so "Close it: nothing more to come" (27 Nov) could not be
  reached for a Partially Delivered order. Live on 3 Dec: SO-001387 Shawarma
  Shack, SO-001108 Margaret Brown, SO-001103 Universal Shocks, SO-001087
  Lightfire Partners (all before no_round_from 26 Nov, so not flagged by the
  no-round alert; newer ones are, kind 'rest').
- Orders.tsx: ⋯ on every order not cancelled. Done orders: Open the invoice,
  Invoice it now (awaiting period invoice), Put the rest on its round, Close
  it: nothing more to come, Make it a standing order, Undo: delivered in
  error… (admin; moved here from the inline "Undo…" link). Batch action
  "Close: nothing more to come" for ticked part-delivered orders.
- Order number is a link everywhere on the list: Pending → Change the order;
  otherwise its invoice (listOrders now returns invoice_id: latest linked
  invoice not voided); otherwise the ⋯ menu.
- Orders takes { customerId, onChanged }: the customer page's Orders tab is
  now this list for that customer (no tiles, no customer column, Find +
  Status filters only), same menu and panels. The overview tab's order
  numbers link to ?tab=orders&order=<id>, which opens the order at once.
- Tests: orderinvoicelink.test.ts (1). API 822 pass, web 19, build clean.
  Checked on screen against a local copy.

## Invoice would not open: "expected at most 1 row, got 5" (3 Dec 2026)

An admin opening a weekly/monthly period invoice raised from several round
stops got "Something went wrong: expected at most 1 row, got 5 SQL: SELECT 1
FROM delivery_stops WHERE invoice_id = $1". Cause: cycleMoveCheck (2 Dec,
"take back onto the period invoice") used maybeOne for an existence check.
- db/index.ts maybeOne: a query starting "SELECT 1" is an existence check;
  several rows is a yes (first row returned). Every other query is still
  strict. This also covers the other "SELECT 1" checks that could match
  several rows (comp_pending lines, auto_emails resends, etc.).
- cycles.ts: that check has LIMIT 1 too.
- server.ts GET /api/invoices/:id: a failing cycleMoveCheck no longer stops
  the invoice opening (it only decides whether the button shows).
- Test: maybeoneexists.test.ts. API 823 pass.

## A colleague who signs up as a new company (4 Dec 2026)

Why: Cindy Maresh (cmaresh@mirandrs.com, US phone) pressed Continue with
Google and signed up as "AtPoint", while "Atpoint" (Chad Mullings, owes
J$64,800.03) is a customer. Nothing matched but the name, so nothing caught
it. Done by hand on 4 Dec: Cindy added to Atpoint as Orders only (People &
logins), the empty "AtPoint" marked inactive. Everton: "go ahead" with both
improvements below.

- signup.ts: sameBusiness(a, b) (case, spaces, punctuation and Ltd/Limited/
  Inc/Company/Co set aside; equal, or a 5+ letter name starting the other).
  A Corporate sign-up whose name matches an active Corporate customer is
  flagged in possible_duplicates with the phone matches; never linked or
  emailed on a name. listSignups duplicates carry same_phone.
- mergeCustomers: newLogin 'auto' | 'main' | 'colleague', colleagueLevel.
  'colleague' (or 'auto' when the survivor's main login has been used: last
  login, Google id, or a password set): the duplicate's login is added to the
  survivor in account_access at that level (auto: Full; colleague: Orders
  unless chosen); the main contact stays; no Cc copy. Otherwise as before
  (the login replaces an unused one, the email kept as Cc).
- Needs a decision > new customer: same-phone matches keep "Same customer:
  link to X"; name matches show "A company called X is already a customer"
  with an access choice and "Same company: add <person> to X".
- Tests: accountlink.test.ts +4. API 827, shared 80, web 19 all pass.

## Updating a customer with no email (4 Dec 2026)

Everton found he couldn't save changes to a customer with no email: the form
required one, and "No Email" typed in the upload failed the browser's email
check. CustomerForm: Email is required only for a new customer; an existing
one shows "None on file"; a stored value with no "@" opens blank. The server
already allowed a blank email on update; new customers still need one.
Test: noemailupdate.test.ts (2).
- Later the same day: email optional for NEW customers too, "for now"
  (Everton). createCustomer no longer refuses; it adds a warning ("No email:
  ... send things by WhatsApp or print them") shown after Add customer. The
  form shows the same note under an empty Email box. Test updated.

## Deliver to on Orders, and the invoice's Ship to (7 Dec 2026)

Everton, using Broken Plate (main address Barbican Road, plus Alti and Eggs
And…): how do I know which order went to which address? The order already
records it (Deliver to, customer_orders.address_id), and the round page,
driver's stop and printed sheet showed it, but the Orders list had no address
and the invoice's Ship to (screen and PDF) always printed the main address,
so Alti's INV-016786 said Barbican Road.

- services/deliverto.ts (new): DELIVER_TO_SQL (deliver_label,
  deliver_address, deliver_main over o / c / ca) and invoiceShipTo(): the
  places an invoice's delivery orders went to (invoice_orders plus the orders
  its lines came from), main address first. Empty for collections, counter
  sales, opening balances and credit notes: those keep the old Ship to.
- listOrders: LEFT JOINs customer_addresses and returns the three fields.
- Orders screen and the customer's Orders tab: new sortable "Deliver to"
  column (name in bold for an extra address, "Main address" otherwise, the
  street underneath; dash for a collection). In the CSV too. Phones: a
  "To ..." line.
- getInvoiceDetail returns shipTo. Invoice screen: "Delivered to" beside
  Billed to. PDF: Ship to is the order's address. An invoice covering several
  places (weekly / monthly) lists each (up to 4, then "and N more") and every
  line says "To: <place>". The PDF's top band now allows for lines that wrap.
- NOT built: statements by location (sub-accounts phase 2). Still waiting on
  whether Broken Plate pays as one company or each location pays its own.
- Tests: deliverto.test.ts (4). API 827, shared 80, web 19 pass; typecheck
  and build clean. Checked on a local copy: Orders, Broken Plate's Orders
  tab, the invoice screen and both PDFs.
- Web build: dist/assets/index-CJI3R4ne.js and index-ZXosEUyd.css.

## Statements by location (7 Dec 2026), sub-accounts phase 2

Everton: Broken Plate pays as one company now but will pay by location later,
so statements by location plus a combined statement. Built on the "Deliver to"
work above.

- Migration 057: customers.statements_by_location (off for everyone),
  customer_addresses.statement_email.
- Office: customer form, invoicing section, tick "Statements by location".
  Other addresses: "Email for this location's statement (optional)".
- Which location each item belongs to (deliverto.ts accountPlaces):
  * an invoice: where its delivery orders went; none (collection, counter
    sale, QuickBooks opening balance) = the main address; two or more (an
    older weekly / monthly invoice) = "More than one location";
  * a credit note: with the invoice it is against (or first applied to),
    else "On the account";
  * a payment: with the invoice it was applied to; money left on account =
    "On the account". Every row is in exactly one location, so the locations
    add up to the account balance.
- getStatement(place?): kept by location and not narrowed, it returns
  sections (each location's opening, entries, closing) and places; with
  place = an address id / 'main', only that location. Unknown place refused.
- PDF: the combined (head-office) copy has "Balance by location" under the
  header band, then each location under its own heading with its own balance
  forward, running balance and balance; age analysis and bottles are the
  whole account. A location's copy is addressed to that location (name,
  Attn: its contact, its address and statement email), "Location" in the
  facts, its age analysis only, no bottles block.
- Statement… dialog: a Location choice (All locations, combined, or one
  location); the preview shows each location's balance. Email… carries the
  location; the send screen defaults To the location's statement email.
- Portal / statement screen: Location choice, the balance-by-location table
  (click a name to see only it), and each location's table.
- Monthly statements: the account's email gets the combined copy as before;
  each location with a statement email and something owed also gets its own
  (auto_emails period_key "YYYY-MM <place>").
- Weekly / monthly invoices: for an account kept by location, one invoice
  per location per period (cycles.ts group key adds the place).
- NOT built yet: "each location pays its own" (a payment recorded against a
  location clearing only its invoices). Today payments still go oldest
  first across the account, which matches how Broken Plate pays now.
- Tests: bylocation.test.ts (6). API 839, web 19 pass; typecheck and build
  clean. Checked on a local copy with Broken Plate's 30 Nov figures:
  dialog, portal statement, combined and Alti PDFs.
- Web build: dist/assets/index-CAmlqVUi.js and index-CohMtw_X.css.

## Ordered on this round, before loading (8 Dec 2026)

Everton: "how do I see the number of bottles on a route without it being
loaded yet?" Until now only the Log the loading panel showed it.
- trucks.ts: orderedOnRound's SQL is now the constant ORDERED_SQL, shared
  with the new orderedOnRoundSummary(t, sheetId) (product, name, bottles per
  case, bottles). Pending stops only, less any earlier part delivery; charges
  and the bottle charge left out, same as the loading.
- delivery.ts getSheet returns `ordered`; RouteDetail.tsx shows an
  "Ordered on this round" panel at the top of the side column while the round
  is open and no loading is logged (cases + bottles, 5-gallon in bottles).
  Once loaded, The truck panel takes over as before.
- roundsheet.ts: the delivery sheet PDF prints "Ordered on this round (not yet
  loaded): ..." under the heading until a loading is logged; after that the
  existing "On the truck:" line. Nothing is moved by viewing either.
- Tests: orderedonround.test.ts (1). API 845, web 19 pass; typecheck and build
  clean. Checked on a local copy (round page, phone width, PDF).
- Web build: dist/assets/index-CfKvKb1e.js and index-C_5Y9yLl.css.

## Reports › Payments (8 Dec 2026)

Everton: "a payment report, matching what monies came in and when and how".
His choices: every payment one line each, totals by day and method, totals by
method for the period, split by where it came in; driver cash counts on the
DAY OF THE DELIVERY; a clear record, not a bank reconciliation; on screen,
Excel and PDF.
- services/paymentsreport.ts paymentsReport(db, from, to): Confirmed
  payments. Day = the round's delivery_date when delivery_sheet_id is set
  (round payments are only written at settlement, dated now()), else
  business_date(payment_date); recordedDay is kept for "recorded ...".
  Rows sharing receipt number + day + customer + method + is_reversal are one
  line (a payment over several invoices). Left out: kind 'Rounding' and
  'Opening credit', and a reversed payment together with its reversal (an
  edit or move re-inserts a fresh payment on its own date, so pairs cancel).
  A reversal with no reverses_payment_id stays as a minus line.
  Source: Driver (delivery_sheet_id), Transfer (method Bank Transfer, no
  round), else Office. "Advertising offset" is listed but kept out of the
  money totals (NOT_MONEY). `unsettled`: payment_amount_cents on unsettled
  stops of Open rounds dated in the period ("Still with drivers").
- services/paymentspdf.ts renderPaymentsPdf: Summary, By where it came in,
  By day, Every payment. Same look as the Complimentary PDF.
- Routes GET /api/reports/payments and /api/reports/payments.pdf (office),
  in server.ts beside Complimentary.
- Web: components/PaymentsReport.tsx (tab body, filters Find/How/Where,
  paymentsCsv for Export to Excel); Reports.tsx tab 'payments' after Sales
  transactions, Open PDF button.
- Tests: paymentsreport.test.ts (4). API 849, web 19 pass; typecheck and
  build clean. Checked on a local copy (screen, phone width, PDF).
- Web build: dist/assets/index-CusT5s2b.js (css unchanged, index-C_5Y9yLl.css).

## Complimentary tick on the admin invoice edit (9 Dec 2026)

Everton (SO-001547): "include complimentary status in the edit invoice
feature. So if unchecked, it reverses the complimentary count on the customer
allocation and the complimentary report. It would also retroactively correct
the order details."
- InvoiceDetail.tsx edit panel: a complimentary line shows a ticked
  "Complimentary" box (with "(from their allowance)" for allowance lines) and
  "no charge · worth $X" instead of a price. Unticking puts the value in the
  price box (editable); re-ticking restores it (EditRow.origComp). A notice
  names the order(s) corrected. Only lines that were complimentary get the
  tick: making water complimentary stays with the order / Make it
  complimentary.
- services/invoicecomp.ts: invoiceLineSnapshot + chargeUntickedOnOrders,
  called from editInvoice (the admin wrapper only, not editInvoiceIn, so
  stop corrections and repriceInvoices are unchanged). Per order + product +
  comp_kind: complimentary units went down AND charged units went up ->
  the order lines are charged at the invoice's price (complimentary false,
  allowance_id/value/comp_kind cleared), order totals recomputed, pending
  Complimentary requests closed if nothing complimentary is left, audit on
  the order (complimentaryCharged). Removed (not charged): order untouched.
  Part of a line charged: refused. A line's order is l.order_id, else the
  invoice's only order via invoice_orders (single-order invoices leave
  order_id null). editInvoice now also returns chargedOnOrders (with
  alsoOn = other live invoices of the order still showing it complimentary).
- Report and allowance follow automatically: both read order_line_items.
- Fix, invoicegroups.ts: a one-order invoice with several products was laid
  out "by order" with one "-" order per product (lines with no order_id each
  stood alone). Now by-order only when some line names an order or reference.
  Affected screen and PDF since the 7 Dec build.
- Tests: invoicecomp.test.ts (4), invoicebyorder.test.ts (+1). API 854,
  web 19 pass; typecheck and build clean. Checked on a local copy.
- Web build: dist/assets/index-BSXY_JfE.js (css unchanged).

## Aged receivables as at any day; money collected on Sales (10 Dec 2026)

Everton: "Can we generate an aging report as at particular day now?" Until
now Reports > Money owed was today only. His choices: payments count by DATE
PAID; "do it like QuickBooks, Current shows as current"; screen, Excel and
PDF. Also: the Sales report should show money collected, broken out by
payment type.
- services/aging.ts agingSchedule(db, asAt?): replaces the old function in
  reports.ts (reports.ts re-exports it). QuickBooks columns current / d30
  (1-30) / d60 (31-60) / d90 (61-90) / d91 (91 and over), each invoice aged
  by days past its own due date as at the day. Rebuilt from dated records:
  invoices by invoice_date; an invoice voided AFTER the day still counts
  (void day = first audit_log Invoice entry with lifecycle Cancelled, else
  updated_at); voided opening balances (replaced by the reconciled QuickBooks
  list, 30 Nov) never count; Confirmed payments by day = round delivery_date
  when delivery_sheet_id is set, else business_date(payment_date) (same rule
  as the Payments report); reversals on their own day; credit applications by
  business_date(created_at). Payments sit against the invoice they are on
  NOW (as QuickBooks does), so net per customer is exact but a payment moved
  off a voided invoice shows as credit. asAt >= today = live, no date
  filters, net = customer_balances. Earliest day = first opening-balance
  invoice's created day (go-live); earlier is a RuleViolation pointing to
  QuickBooks. Returns asOf, live, earliest, invoices[].voidedSince.
- services/agingpdf.ts renderAgingPdf(db, asAt, age): landscape; 'all' =
  summary by customer + open invoices by customer; one column = its invoices.
- Routes: GET /api/reports/aging?asAt=, GET /api/reports/aging.pdf?asAt=&age=.
- Dashboard: Money owed now Current / 1-30 / 31-60 / 61-90 / 91 and over
  (dashboard SQL gained d91; old d90 "over 60" link now opens 61-90).
- Web Reports.tsx Money owed: URL param asat; Today / End of <last month> /
  End of <month before> pills and an "As at" date box (min = earliest);
  Open PDF follows the chosen day and column; Excel export has the summary
  then every open invoice; "voided since" tag.
- Sales: salesReport returns `collected` (paymentsReport for the same period:
  moneyCents, payments, byMethod with label/count/cents/money, withDrivers*).
  Sales tab shows "Money collected" beside "For QuickBooks" (.report-pair),
  money methods, total, Advertising offset apart, still-with-drivers note;
  in the Excel export too.
- Tests: aging.test.ts (+3), salescollected.test.ts (1). API 852, shared 80,
  web 19 pass; web typecheck and build clean. Checked on a local copy
  (desktop, phone, PDF).
- Web build: dist/assets/index-DxmlNmKb.js and index-DNaWTwT-.css.

## Address boxes filled from the map search (10 Dec 2026)

Everton: "can we have the address fields populated if a search is accepted?
right now is just the pin saved." (Customer › Details › Addresses › Map pins.)
- web lib/placeAddress.ts addressFromPlace(place, keep): street on line 1; a
  business/plaza/landmark name (the suggestion's main words, now passed as
  PickedPlace.name) on line 2, or on line 1 when Google has no street; town;
  parish. Line 2 is kept when the place has no name of its own.
  PlaceSearch.tsx re-exports it.
- Map pins (LocationPinsPanel): after a pick, an editable address box
  pre-filled from the search with "Also save this as the address" / "Also
  replace the address with this one" (ticked, shows "Now: ..."); the button
  reads "Save the pin and address". Saving calls onAddressChanged so the
  customer page re-reads the Details form (no stale address saved over it)
  and the Other addresses panel; pins panel takes a `version` prop.
- API locations.setCustomerPin: PinInput.address writes address_line1/2,
  city, parish on the same address as the pin (main: delivery_address
  composed too; audited with before/after); first line required.
  PinInput.keepPersonPin: a pin is only written where there is none or an
  Approximate one; returns kept. customerPins returns the address parts.
- Customer form (Add customer, Details) and Other addresses form: a "Search
  for the address (fills the boxes below)" box; the pick fills the boxes and
  the pin is saved after the record (PUT /pin with keepPersonPin), delivery
  addresses only for extra addresses. Shows nothing without
  GOOGLE_MAPS_API_KEY, like the other search boxes.
- Tests: pinaddress.test.ts (3, API), placeaddress.test.ts (3, web). API 861,
  shared 80, web 22 pass; web typecheck and build clean. Checked on a local
  copy with Google's answers simulated.
- Web build: dist/assets/index-FwsyUhS_.js (css unchanged, index-DNaWTwT-.css).
