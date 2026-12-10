/**
 * HTTP API.
 *
 * Roles map straight onto Section 10. Authorisation is enforced in the
 * service layer (requireRole) as well as here, so a route added later cannot
 * accidentally bypass a rule that protects money.
 */

import Fastify from 'fastify';
import cors from '@fastify/cors';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, type Db } from './db/index.ts';
import { migrate } from './db/migrate.ts';
import { loadSigningKey, login, signToken, userAccessDetail, verifyToken, SESSION_COOKIE, SESSION_TTL_SECONDS, type Session } from './lib/auth.ts';
import { loadSettings } from './lib/settings.ts';
import { ForbiddenError, RuleViolation, type PaymentMethod, type RecurrencePattern } from '@alka/shared';
import { BUSINESS_TIMEZONE, assertMethodAllowed, type Actor } from './services/core.ts';

import * as orders from './services/orders.ts';
import * as delivery from './services/delivery.ts';
import * as roundsheet from './services/roundsheet.ts';
import * as endofday from './services/endofday.ts';
import * as undoDelivery from './services/undodelivery.ts';
import * as makeComp from './services/makecomplimentary.ts';
import * as routing from './services/routing.ts';
import * as rounds from './services/rounds.ts';
import * as straycents from './services/straycents.ts';
import { replaceOpeningBalances } from './services/openingreplace.ts';
import * as settlement from './services/settlement.ts';
import * as opsreports from './services/opsreports.ts';
import * as invoices from './services/invoices.ts';
import { cycleMoveCheck, moveInvoiceToCycle } from './services/cycles.ts';
import * as documents from './services/documents.ts';
import * as payments from './services/payments.ts';
import * as creditapply from './services/creditapply.ts';
import * as splittransfer from './services/splittransfer.ts';
import * as ledger from './services/ledger.ts';
import * as customers from './services/customers.ts';
import * as subaccounts from './services/access.ts';
import * as approvals from './services/approvals.ts';
import * as inventory from './services/inventory.ts';
import * as reports from './services/reports.ts';
import * as complimentary from './services/complimentary.ts';
import { renderComplimentaryPdf } from './services/complimentarypdf.ts';
import { paymentsReport } from './services/paymentsreport.ts';
import { renderPaymentsPdf } from './services/paymentspdf.ts';
import { renderAgingPdf } from './services/agingpdf.ts';
import * as quotations from './services/quotations.ts';
import * as catalog from './services/catalog.ts';
import * as audits from './services/audits.ts';
import * as bottles from './services/bottles.ts';
import * as jugsales from './services/jugsales.ts';
import * as pricing from './services/pricing.ts';
import * as recurring from './services/recurring.ts';
import * as users from './services/users.ts';
import * as invitations from './services/invitations.ts';
import * as registration from './services/registration.ts';
import * as signup from './services/signup.ts';
import { googleClientId } from './lib/google.ts';
import * as zones from './services/zones.ts';
import * as labour from './services/labour.ts';
import { collectOrder, counterSale, recordPastDelivery } from './services/counter.ts';
import { registerRevisionRoutes } from './routes/revisions.ts';
import { registerBatchRoutes } from './routes/batches.ts';
import { registerFeedbackRoutes } from './routes/feedback.ts';
import { registerOctoberRoutes } from './routes/october.ts';
import * as trucks from './services/trucks.ts';
import { registerTruckRoutes } from './routes/trucks.ts';
import { registerBrandRoutes } from './routes/brands.ts';
import { registerWebsiteRoutes } from './routes/website.ts';
import { registerLocationRoutes } from './routes/locations.ts';
import { registerGoLiveRoutes } from './routes/golive.ts';
import { registerPaymentFixRoutes } from './routes/paymentfix.ts';
import { registerSendScreenRoutes } from './routes/sendscreen.ts';
import { registerPortalInviteRoutes } from './routes/portalinvites.ts';
import { sendDueInvites } from './services/portalinvites.ts';
import { productAvailableSql, ownProductSql } from './services/brands.ts';
import * as messaging from './services/messaging.ts';
import * as paperwork from './services/paperwork.ts';
import * as portal from './services/portal.ts';
import * as auditlog from './services/auditlog.ts';
import * as push from './services/push.ts';
import * as noround from './services/noround.ts';
import { kickAlerts, startAlerts } from './services/alerts.ts';

declare module 'fastify' {
  interface FastifyRequest {
    session?: Session;
  }
}

export async function buildServer(db: Db) {
  // Settings the owner edits in Notepad, loaded before anything reads them.
  loadSettings();

  // Tokens are signed with a per-install key kept in this database, so a
  // token minted against a previous one stops verifying. Must happen before
  // any route can sign or check a token.
  await loadSigningKey(db);

  // The "5-gallon bottle" product (7 Oct 2026, point 13) exists from the
  // start, so it is on the Products screen for its price to be set.
  await orders.bottleChargeProduct(db);

  // business_today() resolves dates against this. Keeping it in the database
  // means SQL defaults and application code cannot disagree about what day
  // it is - which is exactly how invoices ended up dated a day ahead.
  await db.query(
    `INSERT INTO system_settings (key, value) VALUES ('business_timezone', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [BUSINESS_TIMEZONE],
  );

  // Quiet by default: the console window is user-facing, so only problems
  // should appear there. Set LOG_LEVEL=info to see every request.
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'warn' } });
  // An order or a request just made: look for things to announce now.
  app.addHook('onResponse', async (req, reply) => {
    if (req.method === 'POST' && reply.statusCode < 300
      && /^\/api\/(orders|counter-sale|approvals|credit-notes|invoices|payments|stops|registration|register|portal|public\/order|auth\/signup)/.test(req.url)) {
      kickAlerts();
    }
  });

  // The app and its API are served from one address, so no other site needs
  // to call it. CORS_ORIGIN can still name one (a separate dev frontend).
  await app.register(cors, { origin: process.env.CORS_ORIGIN ?? false });

  /*
   * Security (tester's findings, 10 Oct 2026, points 17-18), before real data.
   *
   * Signing in sets an httpOnly cookie the page's JavaScript cannot read, so a
   * script injected into a page cannot lift the session. SameSite=Strict and a
   * header only the app sends (x-alka-request) on every change keep another
   * website from acting in a signed-in person's name. Secure is added when the
   * site is reached over https (Railway), and left off for http://localhost
   * on Everton's PC, where a Secure cookie would never be sent back.
   * A Bearer token in the Authorization header still works (tests, scripts);
   * it is not sent by the browser on its own, so it needs no such check.
   */
  const isHttps = (req: { headers: Record<string, unknown>; protocol?: string }) =>
    String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https' || req.protocol === 'https';
  const readCookie = (req: { headers: Record<string, unknown> }, name: string): string | null => {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return null;
  };
  const sessionCookie = (req: Parameters<typeof isHttps>[0], value: string, maxAge: number) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

  // Security headers on every response (point 17).
  const CSP = [
    "default-src 'self'",
    // Google's sign-in button (31 Oct 2026) loads from accounts.google.com.
    "script-src 'self' https://accounts.google.com/gsi/client",
    // React sets style attributes, and the few server-made pages (unsubscribe)
    // carry a small <style>; no inline script is allowed anywhere.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
    "font-src 'self' https://fonts.gstatic.com data:",
    // Map tiles (OpenStreetMap, through Leaflet) for pins and rounds - without
    // this the map draws as an empty grey box (fixed 31 Oct 2026).
    "img-src 'self' data: blob: https://tile.openstreetmap.org",
    "connect-src 'self' https://accounts.google.com/gsi/",
    "frame-src https://accounts.google.com/gsi/",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  app.addHook('onSend', async (req, reply) => {
    // The policy governs pages. A PDF or picture carries none, so the
    // browser's own PDF viewer is never blocked by object-src.
    const type = String(reply.getHeader('content-type') ?? '');
    if (!type || type.includes('text/html') || type.includes('application/json')) {
      reply.header('content-security-policy', CSP);
    }
    reply.header('x-frame-options', 'DENY');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    if (isHttps(req as never)) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
  });

  /**
   * Accept an empty body on a JSON request.
   *
   * Plenty of endpoints here are pure actions - start a route, delete a tier,
   * mark an invoice sent - and carry nothing. Fastify's stock JSON parser
   * rejects those outright ("Body cannot be empty..."), which surfaces to the
   * person clicking the button as a 500 with a database-flavoured message for
   * what is really an empty POST. Treat no body as {}.
   */
  app.addContentTypeParser('application/json', { parseAs: 'string' },
    (_req, body: string, done) => {
      if (!body || body.trim() === '') return done(null, {});
      try {
        done(null, JSON.parse(body));
      } catch (err) {
        (err as { statusCode?: number }).statusCode = 400;
        done(err as Error, undefined);
      }
    });

  // Business rules surface as 400, permission failures as 403.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof RuleViolation || err.name === 'RuleViolation') {
      return reply.status(400).send({ error: err.message });
    }
    if (err instanceof ForbiddenError || err.name === 'ForbiddenError') {
      return reply.status(403).send({ error: err.message });
    }
    if (err.name === 'InsufficientStockError') {
      return reply.status(400).send({ error: err.message });
    }

    // Fastify's own client errors - malformed JSON, a bad route parameter -
    // already carry the right 4xx. Reporting those as an internal failure
    // sends the reader hunting a server bug for what is a bad request.
    const clientStatus = (err as { statusCode?: number }).statusCode;
    if (clientStatus && clientStatus >= 400 && clientStatus < 500) {
      return reply.status(clientStatus).send({ error: err.message });
    }

    // An unexpected failure. "internal error" alone leaves the person using
    // the app with nothing to report and nothing to act on, so surface the
    // actual message and a reference that ties it to the console output.
    const ref = Math.random().toString(36).slice(2, 8).toUpperCase();
    console.error(`\n  [${ref}] ${req.method} ${req.url}\n  ${err.stack ?? err.message}\n`);
    return reply.status(500).send({
      error: `Something went wrong: ${err.message}`,
      reference: ref,
    });
  });

  app.addHook('onRequest', async (req, reply) => {
    // Authentication guards the API only. The static frontend (the HTML shell,
    // its JS and CSS) must be publicly reachable - it contains no data, and
    // requiring a token to fetch the login page itself is a deadlock.
    if (!req.url.startsWith('/api/')) return;
    // An address that is not an API route is a 404 for everyone, signed in
    // or not (point 19): the not-found handler answers it.
    if ((req as { is404?: boolean }).is404 || !req.routeOptions?.url || req.routeOptions.url === '/*') return;
    // For Railway and any monitoring: up or not, nothing more.
    if (req.url === '/api/health' || req.url.startsWith('/api/health?')) return;
    if (req.url.startsWith('/api/auth/logout')) return;
    if (req.url.startsWith('/api/auth/login')) return;
    if (req.url.startsWith('/api/auth/forgot-password')) return;
    // Signing in with Google, opening an account and confirming its email
    // are done by people who are not signed in yet (31 Oct 2026).
    if (req.url.startsWith('/api/auth/google')) return;
    if (req.url.startsWith('/api/auth/signup')) return;
    if (req.url.startsWith('/api/auth/confirm-email')) return;
    // The link emailed to an existing customer who signed up again (2 Dec 2026).
    if (req.url.startsWith('/api/auth/link-account')) return;
    // Answering this is how the browser learns the server is out of date;
    // requiring a token would hide the very problem it exists to report.
    if (req.url.startsWith('/api/version')) return;
    // Asking for an account, and setting a password from an invitation, are
    // both done by people who by definition have no way in yet. Each is
    // written to give nothing away to somebody who is only probing.
    if (req.url.startsWith('/api/register')) return;
    if (req.url.startsWith('/api/invitations/')) return;
    // The company logo, shown on the sign-in page before anyone is signed in.
    if (req.url.startsWith('/api/logo')) return;
    // A quotation's accept link, opened from the customer's email. It answers
    // only to the unguessable token in the link.
    if (req.url.startsWith('/api/public/')) return;
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : null;
    const cookie = bearer ? null : readCookie(req as never, SESSION_COOKIE);
    const token = bearer ?? cookie;
    const session = token ? verifyToken(token) : null;
    if (!session) {
      // An expired cookie is cleared, so the browser stops sending it.
      if (cookie) reply.header('set-cookie', sessionCookie(req as never, '', 0));
      return reply.status(401).send({
        error: cookie ? 'Your session has expired. Please sign in again.' : 'authentication required',
      });
    }

    // Cross-site protection for the cookie (point 18): a change made with it
    // must carry the app's own header, and come from this site.
    if (cookie && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = String(req.headers.origin ?? '');
      let sameSite = true;
      if (origin) {
        try {
          const o = new URL(origin);
          const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
          sameSite = o.host === host || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(o.hostname);
        } catch { sameSite = false; }
      }
      if (req.headers['x-alka-request'] !== '1' || !sameSite) {
        return reply.status(403).send({ error: 'This request was refused because it did not come from the Alka Vida app. Reload the page and try again.' });
      }
    }

    // A good signature proves the token came from this system - not that the
    // person it names is still here. Wiping the data reseeds the users with
    // new ids, leaving a browser "signed in" as somebody who is gone. Left
    // unchecked that surfaces at the END of the first write, as a raw
    // audit_log foreign key error, with the order number already burned.
    const { access, canDrive } = await userAccessDetail(db, session.id);
    if (access === 'gone') {
      return reply.status(401).send({
        error: 'Your session has expired. Please sign in again.',
      });
    }
    // Checked per request, not only at login, so withdrawing access takes
    // effect on the very next thing they touch.
    if (access === 'disabled') {
      return reply.status(401).send({
        error: 'This login has been deactivated. Speak to an administrator.',
      });
    }
    // "Can also drive" (18 Nov 2026) comes from the database, not the token,
    // so ticking it takes effect on the next request.
    req.session = { ...session, canDrive };

    // Sub-accounts (2 Dec 2026): a portal login's account, and what it may do
    // there, come from the database on every request, so removing someone or
    // changing their access takes effect on the next thing they touch.
    if (session.role === 'customer') {
      const mine = await subaccounts.accountsFor(db, session.id);
      const here = mine.find((a) => a.customerId === session.customerId) ?? mine[0] ?? null;
      if (!here && !req.url.startsWith('/api/auth/')) {
        return reply.status(401).send({ error: 'You no longer have access to this account. Speak to the office.' });
      }
      req.session = {
        ...req.session, customerId: here?.customerId ?? null, accessLevel: here?.level ?? null,
        isMain: !!here?.isMain, accountCount: mine.length, accountType: here?.accountType ?? null,
      };
      // Orders only: no invoices, statements, payments or account details.
      if (here?.level === 'Orders' && ordersOnlyRefused(req.url, req.method)) {
        return reply.status(403).send({ error: 'Your access to this account is for ordering only. Ask the main contact if you need more.' });
      }
    }
  });

  /**
   * What an Orders-only login may not open (2 Dec 2026): money matters, and
   * changing the account's details. Reading the profile and addresses stays
   * open, since placing an order needs them.
   */
  const ORDERS_ONLY_BLOCKED: Array<{ re: RegExp; writesOnly?: boolean }> = [
    { re: /^\/api\/invoices/ }, { re: /^\/api\/portal\/invoices/ }, { re: /^\/api\/customers\/[^/]+\/statement/ },
    { re: /^\/api\/payments/ }, { re: /^\/api\/receipts/ }, { re: /^\/api\/credit-notes/ },
    { re: /^\/api\/quotations/ }, { re: /^\/api\/portal\/quotations/ },
    { re: /^\/api\/portal\/people/, writesOnly: true },
    { re: /^\/api\/portal\/profile/, writesOnly: true }, { re: /^\/api\/portal\/addresses/, writesOnly: true },
  ];
  const ordersOnlyRefused = (url: string, method: string) =>
    ORDERS_ONLY_BLOCKED.some((b) => b.re.test(url) && (!b.writesOnly || !['GET', 'HEAD'].includes(method)));

  const actorOf = (req: { session?: Session }): Actor => {
    const s = req.session!;
    return { id: s.id, name: s.name, role: s.role, canDrive: !!s.canDrive };
  };

  /** Guard a route to specific roles. */
  const allow = (...roles: Session['role'][]) =>
    async (req: { session?: Session }, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
      if (!req.session || !roles.includes(req.session.role)) {
        reply.status(403).send({ error: 'not permitted for your role' });
      }
    };

  /** A portal customer may only ever read their own records. */
  const assertOwnCustomer = (req: { session?: Session }, customerId: string) => {
    const s = req.session!;
    if (s.role === 'customer' && s.customerId !== customerId) {
      throw new ForbiddenError('you can only view your own records');
    }
  };

  app.get('/health', async () => ({ ok: true }));
  app.get('/api/health', async () => ({ ok: true }));

  // A plain address for the privacy policy (31 Oct 2026): Google's sign-in
  // set-up and printed material can use alkavidaja.com/privacy.
  app.get('/privacy', async (_req, reply) => reply.redirect('/#/privacy'));

  // Not for search engines, for now (point 19).
  app.get('/robots.txt', async (_req, reply) =>
    reply.header('content-type', 'text/plain; charset=utf-8').send('User-agent: *\nDisallow: /\n'));
  // The logo as the browser-tab icon (point 16).
  const faviconFile = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'public', 'favicon.png');
  app.get('/favicon.ico', async (_req, reply) => {
    if (!existsSync(faviconFile)) return reply.status(404).send({ error: 'not found' });
    return reply.header('content-type', 'image/png').header('cache-control', 'public, max-age=86400')
      .send(readFileSync(faviconFile));
  });

  /**
   * Serve the built frontend from this same server when it exists, so the
   * whole system runs as ONE process on ONE port. Falls back silently when
   * the app has not been built (during development the Vite dev server
   * handles it instead, proxying /api here).
   */
  const webDist = join(
    dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dist',
  );
  /**
   * The frontend build this server came up with.
   *
   * The server serves packages/web/dist from disk on every request, so
   * rebuilding the app changes what the BROWSER gets while this process keeps
   * running the old API. A new screen then calls endpoints that do not exist
   * and the page dies - which reads as "the screen goes blank", with nothing
   * to suggest that closing and reopening the window is the fix.
   *
   * Read once, at startup, on purpose: it has to reflect the process, not
   * whatever is on disk now.
   */
  let startedWithBuild: string | null = null;
  try {
    const shell = readFileSync(join(webDist, 'index.html'), 'utf8');
    startedWithBuild = shell.match(/assets\/([A-Za-z0-9._-]+\.js)/)?.[1] ?? null;
  } catch { /* no build yet: the dev server is serving the frontend */ }

  app.get('/api/version', async () => ({ build: startedWithBuild }));

  if (existsSync(join(webDist, 'index.html'))) {
    const fastifyStatic = (await import('@fastify/static')).default;
    await app.register(fastifyStatic, { root: webDist });

    /**
     * Cache policy, applied through Fastify's own reply API rather than
     * @fastify/static's setHeaders hook - that hook is handed an object
     * without setHeader here, and calling it crashes the whole server on the
     * first file served.
     *
     * Asset filenames carry a content hash, so they can be cached hard.
     * index.html must NOT be, or a browser keeps running the previous build
     * after an update and requests asset files that no longer exist.
     */
    app.addHook('onSend', async (req, reply) => {
      if (req.url.startsWith('/api/')) return;
      if (req.url.startsWith('/assets/')) {
        reply.header('cache-control', 'public, max-age=31536000, immutable');
      } else {
        reply.header('cache-control', 'no-cache, must-revalidate');
      }
    });

  }
  const hasShell = existsSync(join(webDist, 'index.html'));
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.status(404).send({ error: 'There is no such address in Alka Vida.' });
    }
    // A missing asset must fail as a missing asset. Serving index.html here
    // hands the browser HTML where it expected JavaScript, which surfaces as
    // a baffling syntax error instead of an obvious 404.
    if (req.url.startsWith('/assets/')) {
      return reply.status(404).send({ error: 'asset not found - reload the page' });
    }
    // Any other unknown FILE (it has an extension) is a 404 too (point 19).
    const path = req.url.split('?')[0];
    if (/\.[A-Za-z0-9]{1,8}$/.test(path) || !hasShell) {
      return reply.status(404).send({ error: 'not found' });
    }
    // Everything else is a client route: serve the shell.
    return reply.sendFile('index.html');
  });

  /* ---------------- auth ---------------- */

  // PUBLIC. The owner's logo file beside the launcher (the same one the PDFs
  // use), for the sign-in page and the invoice screen. 404 when there is
  // none, and the screens fall back to the name set in type.
  app.get('/api/logo', async (_req, reply) => {
    const file = documents.logoPath();
    if (!file) return reply.status(404).send({ error: 'no logo on file' });
    return reply
      .header('content-type', file.toLowerCase().endsWith('.jpg') ? 'image/jpeg' : 'image/png')
      .header('cache-control', 'no-cache')
      .send(readFileSync(file));
  });

  // Signing in sets the session cookie; the token never reaches the page's
  // JavaScript (point 18).
  app.post('/api/auth/login', async (req, reply) => {
    const { email, password, remember } = (req.body ?? {}) as { email: string; password: string; remember?: boolean };
    const result = await login(db, email, password);
    if (!result) return reply.status(401).send({ error: 'invalid email or password' });
    // "Keep me signed in" (31 Oct 2026): 30 days for a customer. Staff keep
    // the 12 hours and the idle sign-out.
    if (remember && result.session.role === 'customer') {
      const token = signToken(result.session, signup.REMEMBER_TTL_SECONDS);
      reply.header('set-cookie', sessionCookie(req as never, token, signup.REMEMBER_TTL_SECONDS));
    } else {
      reply.header('set-cookie', sessionCookie(req as never, result.token, SESSION_TTL_SECONDS));
    }
    return { session: result.session };
  });

  /* ---------------- Google sign-in and opening an account (31 Oct 2026) ---------------- */

  /** Sign-ups from one address: a few in ten minutes is plenty for a family. */
  const signupTimes = new Map<string, number[]>();
  const tooManySignups = (req: { headers: Record<string, unknown>; ip: string }) => {
    const ip = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip;
    const now = Date.now();
    const kept = (signupTimes.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
    if (kept.length >= 5) { signupTimes.set(ip, kept); return true; }
    kept.push(now); signupTimes.set(ip, kept);
    if (signupTimes.size > 5000) signupTimes.clear();
    return false;
  };

  // PUBLIC. Whether the Google button shows: the client id is public by design.
  app.get('/api/public/auth-config', async () => ({ googleClientId: googleClientId() }));

  // PUBLIC. "Continue with Google": signed in, or asked for delivery details.
  app.post('/api/auth/google', async (req, reply) => {
    const b = (req.body ?? {}) as { credential?: string; remember?: boolean };
    const r = await signup.googleSignIn(db, String(b.credential ?? ''), !!b.remember);
    if (r.kind === 'needsDetails') return { needsDetails: true, profile: r.profile };
    reply.header('set-cookie', sessionCookie(req as never, r.token, r.ttl));
    return { session: r.session };
  });

  // PUBLIC. Opening an account, all the way through: signed in at once.
  app.post('/api/auth/signup', async (req, reply) => {
    if (tooManySignups(req as never)) {
      return reply.status(429).send({ error: 'Several accounts have just been opened from here. Please wait a few minutes, or call us.' });
    }
    const r = await signup.signUp(db, req.body as signup.SignupInput);
    // Already a customer: a link went to the email on file, nobody is signed in.
    if ('linkSent' in r) return { linkSent: true, sentTo: r.sentTo };
    reply.header('set-cookie', sessionCookie(req as never, r.token, r.ttl));
    return { session: r.session, existing: r.existing, confirmSent: r.confirmSent };
  });

  // PUBLIC. That link: their new login goes on their account and they are signed in.
  app.post('/api/auth/link-account', async (req, reply) => {
    const b = (req.body ?? {}) as { token?: string };
    const r = await signup.acceptLinkRequest(db, String(b.token ?? ''), true);
    if (!r) return { linked: false };
    reply.header('set-cookie', sessionCookie(req as never, r.token, r.ttl));
    return { linked: true, session: r.session, customerName: r.customerName };
  });

  // PUBLIC. The link in the confirm-your-email message.
  app.post('/api/auth/confirm-email', async (req) => {
    const b = (req.body ?? {}) as { token?: string };
    return { confirmed: await signup.confirmEmail(db, String(b.token ?? '')) };
  });

  /* ---------------- sub-accounts (2 Dec 2026) ---------------- */

  const withAccount = (req: { session?: Session }) => ({ ...actorOf(req), customerId: req.session!.customerId });

  // The accounts this portal login can open, for the switcher.
  app.get('/api/portal/accounts', { preHandler: allow('customer') }, async (req) => ({
    current: req.session!.customerId, accounts: await subaccounts.accountsFor(db, req.session!.id),
  }));

  // Switch to another of their accounts: a new sign-in for the same person.
  app.post('/api/portal/switch', { preHandler: allow('customer') }, async (req, reply) => {
    const s = req.session!;
    const want = String(((req.body ?? {}) as { customerId?: string }).customerId ?? '');
    const a = await subaccounts.accessOn(db, s.id, want);
    if (!a) throw new ForbiddenError('you do not have access to that account');
    const { exp, ...rest } = s;
    const ttl = Math.max(60, exp - Math.floor(Date.now() / 1000));
    const session = { ...rest, customerId: a.customerId, accessLevel: a.level, isMain: a.isMain, accountType: a.accountType };
    reply.header('set-cookie', sessionCookie(req as never, signToken(session, ttl), ttl));
    return { session };
  });

  // The people on their own account: anyone there may see them; the main
  // contact of a company account adds, changes and removes.
  app.get('/api/portal/people', { preHandler: allow('customer') },
    async (req) => subaccounts.listPeople(db, withAccount(req), req.session!.customerId!));
  app.post('/api/portal/people', { preHandler: allow('customer') },
    async (req) => subaccounts.addPerson(db, withAccount(req), req.session!.customerId!, req.body as never));
  app.patch('/api/portal/people/:accessId', { preHandler: allow('customer') }, async (req) => {
    await subaccounts.changeLevel(db, withAccount(req), req.session!.customerId!,
      (req.params as { accessId: string }).accessId, String(((req.body ?? {}) as { level?: string }).level));
    return { ok: true };
  });
  app.delete('/api/portal/people/:accessId', { preHandler: allow('customer') }, async (req) => {
    await subaccounts.removePerson(db, withAccount(req), req.session!.customerId!, (req.params as { accessId: string }).accessId);
    return { ok: true };
  });

  // The office: the same, on any customer's page.
  app.get('/api/customers/:id/people', { preHandler: allow('admin', 'user') },
    async (req) => subaccounts.listPeople(db, actorOf(req), (req.params as { id: string }).id));
  app.post('/api/customers/:id/people', { preHandler: allow('admin', 'user') },
    async (req) => subaccounts.addPerson(db, actorOf(req), (req.params as { id: string }).id, req.body as never));
  app.patch('/api/customers/:id/people/:accessId', { preHandler: allow('admin', 'user') }, async (req) => {
    const p = req.params as { id: string; accessId: string };
    await subaccounts.changeLevel(db, actorOf(req), p.id, p.accessId, String(((req.body ?? {}) as { level?: string }).level));
    return { ok: true };
  });
  app.delete('/api/customers/:id/people/:accessId', { preHandler: allow('admin', 'user') }, async (req) => {
    const p = req.params as { id: string; accessId: string };
    await subaccounts.removePerson(db, actorOf(req), p.id, p.accessId);
    return { ok: true };
  });

  // The office: new customers who opened their own accounts, to look at.
  app.get('/api/signups', { preHandler: allow('admin', 'user') },
    async (req) => signup.listSignups(db, actorOf(req)));
  app.post('/api/signups/:id/reviewed', { preHandler: allow('admin', 'user') },
    async (req) => {
      await signup.markSignupReviewed(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  app.post('/api/auth/logout', async (req, reply) => {
    reply.header('set-cookie', sessionCookie(req as never, '', 0));
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => req.session);

  // Anybody may change their OWN password - the one thing in user
  // administration that is not restricted to an administrator.
  app.post('/api/auth/change-password', async (req) => {
    const body = req.body as { currentPassword: string; newPassword: string };
    await users.changeOwnPassword(db, actorOf(req), body.currentPassword, body.newPassword);
    return { ok: true };
  });

  /* ---------------- the portal's own actions ---------------- */

  /** The customer this portal session belongs to, or a refusal. */
  const portalCustomer = (req: { session?: Session }): string => {
    const s = req.session!;
    if (s.role !== 'customer' || !s.customerId) {
      throw new ForbiddenError('this is only for a customer portal login');
    }
    return s.customerId;
  };

  app.post('/api/portal/orders/:id/cancel', { preHandler: allow('customer') },
    async (req) => {
      const body = (req.body ?? {}) as { reason?: string };
      await orders.cancelOwnOrder(db, actorOf(req), portalCustomer(req),
        (req.params as { id: string }).id, body.reason);
      void messaging.sendOrderCancelledEmail(db, (req.params as { id: string }).id, body.reason ?? null).catch(() => {});
      return { ok: true };
    });

  // Email an order's confirmation by hand (27 Oct 2026).
  app.post('/api/orders/:id/email-confirmation', { preHandler: allow('admin', 'user') },
    async (req) => messaging.emailOrderConfirmation(db, actorOf(req), (req.params as { id: string }).id,
      (req.body ?? {}) as { to?: string }));

  app.get('/api/portal/recurring', { preHandler: allow('customer') },
    async (req) => recurring.listSchedulesForCustomer(db, portalCustomer(req)));

  // Turn one of their own pending orders into a repeat.
  app.post('/api/portal/orders/:id/repeat', { preHandler: allow('customer') },
    async (req) => {
      const body = req.body as { pattern: RecurrencePattern; endsOn?: string | null };
      const r = await recurring.startOwnSchedule(db, actorOf(req), portalCustomer(req),
        (req.params as { id: string }).id,
        { pattern: body.pattern, endsOn: body.endsOn ?? null });
      await recurring.generateDueOrders(db, actorOf(req)).catch(() => null);
      return r;
    });

  app.post('/api/portal/recurring/:id/pause', { preHandler: allow('customer') },
    async (req) => {
      const body = req.body as { paused: boolean };
      await recurring.setOwnSchedulePaused(db, actorOf(req), portalCustomer(req),
        (req.params as { id: string }).id, body.paused === true);
      return { ok: true };
    });

  // How often, and the next date (Order History, 15 Oct 2026).
  app.post('/api/portal/recurring/:id/update', { preHandler: allow('customer') },
    async (req) => {
      const body = (req.body ?? {}) as { pattern?: RecurrencePattern; nextDeliveryDate?: string | null };
      await recurring.updateOwnSchedule(db, actorOf(req), portalCustomer(req),
        (req.params as { id: string }).id, body);
      return { ok: true };
    });

  app.get('/api/portal/recurring/:id', { preHandler: allow('customer') },
    async (req) => portal.myScheduleDetail(db, portalCustomer(req), (req.params as { id: string }).id));

  app.get('/api/portal/orders/:id', { preHandler: allow('customer') },
    async (req) => portal.myOrderDetail(db, portalCustomer(req), (req.params as { id: string }).id));

  app.post('/api/portal/recurring/:id/cancel', { preHandler: allow('customer') },
    async (req) => {
      const body = (req.body ?? {}) as { reason?: string };
      await recurring.endOwnSchedule(db, actorOf(req), portalCustomer(req),
        (req.params as { id: string }).id, body.reason);
      return { ok: true };
    });

  /**
   * What is sitting waiting for somebody, for the badges in the sidebar.
   *
   * One small call rather than the screens each polling their own list: the
   * navigation is on every page, and a request per module per page load is a
   * cost paid constantly for something that is usually zero.
   */
  app.get('/api/pending-counts', { preHandler: allow('admin', 'user') },
    async () => {
      // Account requests and website orders both wait under "New accounts"
      // in Needs a decision, so one badge counts both (21 Oct 2026).
      const apps = await db.one<{ n: string }>(
        `SELECT ((SELECT COUNT(*) FROM customer_applications WHERE status = 'Pending')
               + (SELECT COUNT(*) FROM website_orders WHERE status = 'Pending')
               + (SELECT COUNT(*) FROM customers WHERE signed_up_at IS NOT NULL
                    AND signup_reviewed_at IS NULL AND active))::text AS n`);
      const approvals = await db.one<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM approval_requests WHERE status = 'Pending'`);
      // Quotes a customer has said yes to, waiting to be turned into orders.
      const quotes = await db.one<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM quotations WHERE status = 'Accepted'`);
      // Online orders nobody in the office has seen yet (15 Oct 2026).
      const fresh = await db.one<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM customer_orders
         WHERE source = 'Portal' AND seen_at IS NULL AND status <> 'Cancelled'`);
      return {
        applications: Number(apps.n), approvals: Number(approvals.n),
        acceptedQuotes: Number(quotes.n), newOrders: Number(fresh.n),
        // Delivery orders with no round, and sign-ups with no zone (25 Nov 2026).
        noRound: await noround.noRoundCount(db),
      };
    });

  /* ---------------- delivery zones ---------------- */

  app.get('/api/zones', { preHandler: allow('admin', 'user') },
    async () => zones.listZones(db));

  app.post('/api/zones', { preHandler: allow('admin', 'user') },
    async (req) => zones.createZone(db, actorOf(req), req.body as never));

  app.patch('/api/zones/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      await zones.updateZone(db, actorOf(req), (req.params as { id: string }).id,
        req.body as never);
      return { ok: true };
    });

  app.delete('/api/zones/:id', { preHandler: allow('admin') },
    async (req) => zones.deleteZone(db, actorOf(req), (req.params as { id: string }).id));

  app.post('/api/zones/:id/restore', { preHandler: allow('admin') },
    async (req) => {
      await zones.restoreZone(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  /* ---------------- employees and labour ---------------- */

  // Payroll and, later, true production cost. Nothing in the current costing
  // reads any of this yet - see the header of migration 015.

  app.get('/api/employees', { preHandler: allow('admin', 'user') },
    async (req) => labour.listEmployees(db, actorOf(req)));

  app.post('/api/employees', { preHandler: allow('admin') },
    async (req) => labour.createEmployee(db, actorOf(req), req.body as never));

  app.get('/api/employees/:id', { preHandler: allow('admin', 'user') },
    async (req) => labour.getEmployee(db, actorOf(req), (req.params as { id: string }).id));

  app.patch('/api/employees/:id', { preHandler: allow('admin') },
    async (req) => {
      await labour.updateEmployee(db, actorOf(req), (req.params as { id: string }).id,
        req.body as never);
      return { ok: true };
    });

  // Somebody leaving, or coming back. Never a delete: their past work is part
  // of what production cost.
  app.post('/api/employees/:id/active', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as { active: boolean; endedOn?: string | null };
      await labour.setEmployeeActive(db, actorOf(req), (req.params as { id: string }).id,
        body?.active !== false, body?.endedOn);
      return { ok: true };
    });

  // Save retyping the people the system already knows. Safe to press twice.
  app.post('/api/employees/import', { preHandler: allow('admin') },
    async (req) => labour.importEmployeesFromLogins(db, actorOf(req)));

  app.get('/api/labour', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { employeeId?: string; from?: string; to?: string };
      return labour.listLabourEntries(db, actorOf(req),
        { employeeId: q.employeeId, from: q.from, to: q.to });
    });

  app.post('/api/labour', { preHandler: allow('admin', 'user') },
    async (req) => labour.recordLabour(db, actorOf(req), req.body as never));

  app.delete('/api/labour/:id', { preHandler: allow('admin') },
    async (req) => {
      await labour.deleteLabourEntry(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  // What is owed for a period, per person. A date range rather than a fixed
  // pay cycle - weekly, fortnightly and monthly are all just a range.
  app.get('/api/labour/period', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return labour.labourForPeriod(db, actorOf(req), { from: q.from, to: q.to });
    });

  app.get('/api/labour/months', { preHandler: allow('admin', 'user') },
    async (req) => labour.labourByMonth(db, actorOf(req)));

  /* ---------------- registration and invitations ---------------- */

  // PUBLIC. A prospect asking for a trading account. It creates a request,
  // never an account: the price tier, delivery zone and terms are the
  // office's to set, and until they do there is nothing to sign in to.
  app.post('/api/register', async (req) =>
    registration.submitApplication(db, req.body as never));

  // PUBLIC. Who an invitation is for, so the page can greet them. Returns
  // null for anything that is not a live invitation - never why, because the
  // difference between "expired", "used" and "invented" only helps somebody
  // working through tokens.
  app.get('/api/invitations/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const invitee = await invitations.inviteeFor(db, token);
    // Unknown, used or expired: one 404, never which (point 19).
    if (!invitee) return reply.status(404).send({ error: 'This link is not valid any more.', invitee: null });
    return { invitee };
  });

  // PUBLIC. Setting a password from an invitation - the one way into an
  // account nobody has ever signed into.
  app.post('/api/invitations/:token/accept', async (req) => {
    const { token } = req.params as { token: string };
    const body = req.body as { password: string };
    return invitations.acceptInvitation(db, token, body?.password);
  });

  app.get('/api/applications', { preHandler: allow('admin', 'user') },
    async (req) => registration.listApplications(db, actorOf(req),
      (req.query as { status?: string }).status));

  app.post('/api/applications/:id/approve', { preHandler: allow('admin') },
    async (req) => registration.approveApplication(db, actorOf(req),
      (req.params as { id: string }).id, req.body as never));

  app.post('/api/applications/:id/decline', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as { reason?: string };
      await registration.declineApplication(db, actorOf(req),
        (req.params as { id: string }).id, body?.reason);
      return { ok: true };
    });

  // Issue (or re-issue) an invitation for an existing login. The link comes
  // back either way: with no mail account set up, the office reads it out or
  // sends it on, which is how this will be used on day one.
  app.post('/api/users/:id/invite', { preHandler: allow('admin') },
    async (req) => {
      const inv = await invitations.createInvitation(db, actorOf(req),
        (req.params as { id: string }).id);
      const mail = await invitations.emailInvitation(inv.email, inv.name, inv.link);
      return { link: inv.link, expiresAt: inv.expiresAt, to: inv.email, ...mail };
    });

  /* ---------------- user administration ---------------- */

  app.get('/api/users', { preHandler: allow('admin') },
    async (req) => users.listUsers(db, actorOf(req)));

  app.post('/api/users', { preHandler: allow('admin') },
    async (req) => users.createUser(db, actorOf(req), req.body as never));

  app.patch('/api/users/:id', { preHandler: allow('admin') },
    async (req) => {
      await users.updateUser(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      return { ok: true };
    });

  // Withdrawing access, rather than deleting: audit_log rows reference a
  // user, so a person is never removed.
  app.post('/api/users/:id/active', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as { active: boolean };
      await users.setUserActive(db, actorOf(req),
        (req.params as { id: string }).id, body.active === true);
      return { ok: true };
    });

  app.post('/api/users/:id/password', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as { password: string };
      await users.resetPassword(db, actorOf(req),
        (req.params as { id: string }).id, body.password);
      return { ok: true };
    });

  /* ---------------- customers ---------------- */

  /** Money handed over on the New order screen. */
  interface OrderPayment {
    amountCents: number;
    method: PaymentMethod;
    reference?: string | null;
    paymentDate?: string | null;
    allocations?: Array<{ invoiceId: string; amountCents: number }>;
    idempotencyKey?: string | null;
    sendReceipt?: boolean;
    receiptTo?: string;
  }

  app.get('/api/customers', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => customers.listSelectableCustomers(db, {
      inactive: (req.session?.role === 'admin' || req.session?.role === 'user')
        && ((req.query ?? {}) as { inactive?: string }).inactive === '1',
    }));

  app.post('/api/customers', { preHandler: allow('admin', 'user') },
    async (req) => customers.createCustomer(db, actorOf(req), req.body as never));

  app.patch('/api/customers/:id', { preHandler: allow('admin', 'user') },
    async (req) => customers.updateCustomer(db, actorOf(req),
      (req.params as { id: string }).id, req.body as never));

  app.get('/api/customers/:id', { preHandler: allow('admin', 'user') },
    async (req) => customers.getCustomer(db, (req.params as { id: string }).id));

  // Mark inactive / active again (2 Dec 2026): the office or an administrator.
  app.post('/api/customers/:id/active', { preHandler: allow('admin', 'user') },
    async (req) => customers.setCustomerActive(db, actorOf(req), (req.params as { id: string }).id, req.body as never));

  app.post('/api/customers/merge', { preHandler: allow('admin') },
    async (req) => customers.mergeCustomers(db, actorOf(req), req.body as never));

  /**
   * The prices THIS customer will actually be charged, per product: their tier
   * rate where one exists, otherwise the product list price. Order entry uses
   * this so the total on screen matches the total that gets saved.
   */
  app.get('/api/customers/:id/prices', { preHandler: allow('admin', 'user', 'customer') },
    async (req) => {
      const { id } = req.params as { id: string };
      assertOwnCustomer(req, id);
      // Special price > their price list > list price (customers.customerPrices).
      return customers.customerPrices(db, id);
    });

  app.get('/api/customers/:id/balance', async (req) => {
    const { id } = req.params as { id: string };
    assertOwnCustomer(req, id);
    return payments.getCustomerBalance(db, id);
  });

  app.get('/api/customers/:id/statement', async (req) => {
    const { id } = req.params as { id: string };
    assertOwnCustomer(req, id);
    const q = req.query as { from?: string; to?: string; filter?: ledger.StatementFilter; status?: string; place?: string };
    return ledger.getStatement(db, id, { from: q.from, to: q.to, filter: q.filter, status: q.status, place: q.place || null });
  });

  // The whole customer record on one screen: who they are, what they owe,
  // their orders, invoices and payments.
  app.get('/api/customers/:id/history', { preHandler: allow('admin', 'user') },
    async (req) => customers.customerHistory(db, (req.params as { id: string }).id));

  // The 5-gallon bottles a customer is holding, over the same window as the
  // statement. A returnable bottle is an asset out on loan.
  app.get('/api/customers/:id/bottles', async (req) => {
    const { id } = req.params as { id: string };
    assertOwnCustomer(req, id);
    const q = req.query as { from?: string; to?: string };
    return bottles.bottleAccount(db, id, { from: q.from, to: q.to });
  });

  app.post('/api/customers/:id/statement/email', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = (req.body ?? {}) as {
        from?: string; to?: string; filter?: ledger.StatementFilter; sendTo?: string; status?: string; place?: string;
      };
      return documents.emailStatement(db, actorOf(req), (req.params as { id: string }).id,
        { from: body.from, to: body.to, filter: body.filter, sendTo: body.sendTo,
          status: ledger.asStatementStatuses(body.status), place: body.place || null });
    });

  // The statement as a document. A customer may download their own, the same
  // rule the JSON above follows.
  app.get('/api/customers/:id/statement.pdf', async (req, reply) => {
    const { id } = req.params as { id: string };
    assertOwnCustomer(req, id);
    const q = req.query as { from?: string; to?: string; filter?: ledger.StatementFilter; status?: string; place?: string };
    const doc = await documents.renderStatementPdf(db, id,
      { from: q.from, to: q.to, filter: q.filter, status: q.status, place: q.place || null });
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `inline; filename="${doc.filename}"`)
      .send(doc.pdf);
  });

  /* ---------------- catalogue ---------------- */

  // With each product's brand. A customer sees only what they may buy;
  // ?for=walkin is what a counter sale with no customer may sell - our own
  // products, never one bottled for somebody (16 Oct 2026).
  app.get('/api/products', async (req) => {
    const s = req.session!;
    const q = (req.query ?? {}) as { for?: string };
    // Charges and services (25 Nov 2026) are the office's to add, never a
    // customer's to order.
    const where = s.role === 'customer'
      ? (s.customerId ? `AND NOT p.is_charge AND ${productAvailableSql('p', '$1')}` : 'AND false')
      : q.for === 'walkin' ? `AND ${ownProductSql('p')}` : '';
    const rows = await db.query<Record<string, unknown>>(
      `SELECT p.*, b.name AS brand_name, b.type AS brand_type
       FROM products p LEFT JOIN brands b ON b.id = p.brand_id
       WHERE p.active ${where} ORDER BY p.name`,
      s.role === 'customer' && s.customerId ? [s.customerId] : [],
    );
    // A walk-in is charged the Cash Walk-In record's prices (its special
    // prices, then its price list), so the New sale screen shows those - not
    // the list price (19 Nov 2026: it showed J$600 for a J$500 sale).
    if (q.for === 'walkin') {
      const walkIn = await db.maybeOne<{ id: string; price_tier_id: string | null }>(
        `SELECT id, price_tier_id FROM customers WHERE is_walk_in AND active
         ORDER BY (lower(name) = 'cash walk-in') DESC, created_at LIMIT 1`);
      if (walkIn) {
        const rates = await db.query<{ product_id: string; c: number; b: number }>(
          `SELECT product_id, price_per_case_cents AS c, price_per_bottle_cents AS b
           FROM price_lists WHERE price_tier_id = $1`, [walkIn.price_tier_id]);
        const special = await db.query<{ product_id: string; c: number; b: number }>(
          `SELECT product_id, price_per_case_cents AS c, price_per_bottle_cents AS b
           FROM customer_prices WHERE customer_id = $1`, [walkIn.id]);
        const byId = new Map(rates.map((r) => [r.product_id, r]));
        for (const sp of special) byId.set(sp.product_id, sp);
        for (const r of rows) {
          const own = byId.get(String(r.id));
          if (own) { r.price_per_case_cents = own.c; r.price_per_bottle_cents = own.b; }
        }
      }
    }
    return rows;
  });

  app.get('/api/price-tiers', { preHandler: allow('admin', 'user') }, async () =>
    db.query(`SELECT * FROM price_tiers ORDER BY name`));

  /* ---------------- products & pricing ---------------- */

  /** The full products x tiers rate card, for the pricing screen. */
  app.get('/api/pricing', { preHandler: allow('admin', 'user') },
    async () => pricing.priceMatrix(db));

  app.post('/api/products', { preHandler: allow('admin', 'user') },
    async (req) => pricing.createProduct(db, actorOf(req), req.body as never));

  app.patch('/api/products/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      await pricing.updateProduct(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      return { ok: true };
    });

  app.post('/api/price-tiers', { preHandler: allow('admin', 'user') },
    async (req) => {
      const b = req.body as { name: string; copyFrom?: string | null };
      return pricing.createPriceTier(db, actorOf(req), b.name, { copyFrom: b.copyFrom ?? null });
    });

  // Everyone on one price list to another, e.g. ending a held price (19 Nov 2026).
  app.post('/api/price-tiers/:id/move-customers', { preHandler: allow('admin') },
    async (req) => pricing.moveTierCustomers(db, actorOf(req),
      (req.params as { id: string }).id, (req.body as { toTierId: string }).toTierId));

  app.patch('/api/price-tiers/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      await pricing.renamePriceTier(db, actorOf(req),
        (req.params as { id: string }).id, (req.body as { name: string }).name);
      return { ok: true };
    });

  app.delete('/api/price-tiers/:id', { preHandler: allow('admin') },
    async (req) => {
      await pricing.deletePriceTier(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  /** Set or clear one tier's rate for one product. */
  app.put('/api/pricing/rate', { preHandler: allow('admin', 'user') },
    async (req) => {
      const b = req.body as {
        priceTierId: string; productId: string; priceCents: number | null;
      };
      if (b.priceCents === null) {
        await pricing.clearTierPrice(db, actorOf(req), b.priceTierId, b.productId);
      } else {
        await pricing.setTierPrice(db, actorOf(req), b as never);
      }
      return { ok: true };
    });

  /* ---------------- orders ---------------- */

  app.post('/api/orders', { preHandler: allow('admin', 'user', 'customer') },
    async (req) => {
      const s = req.session!;
      // A portal order goes through its own narrow entry point rather than
      // the office one. Spreading the request body into createOrder let a
      // customer set a line price - which outranks their tier rate - and a
      // discount. createPortalOrder takes quantities and nothing else.
      let created: orders.CreateOrderResult;
      if (s.role === 'customer') {
        if (!s.customerId) throw new ForbiddenError('this login is not linked to a customer');
        created = await orders.createPortalOrder(db, actorOf(req), s.customerId,
          req.body as orders.PortalOrderInput);
        // "Make this a standing order" on Place an order (15 Oct 2026): the
        // order is safe first; a repeat that cannot be set up is reported.
        const repeat = (req.body as { repeat?: string }).repeat;
        if (repeat && (['Weekly', 'Biweekly', 'Monthly'] as string[]).includes(repeat)) {
          try {
            const r = await recurring.startOwnSchedule(db, actorOf(req), s.customerId, created.id,
              { pattern: repeat as RecurrencePattern });
            await recurring.generateDueOrders(db, actorOf(req)).catch(() => null);
            void messaging.sendOrderPlacedEmail(db, created.id).catch(() => {});
            return { ...created, standing: { pattern: repeat, nextDeliveryDate: r.nextDeliveryDate } };
          } catch (err) {
            void messaging.sendOrderPlacedEmail(db, created.id).catch(() => {});
            return { ...created, standingError: (err as Error).message };
          }
        }
      } else {
        const body = req.body as orders.CreateOrderInput;
        // Office staff entering an order for today after the cut-off: it
        // waits for an administrator, the same as one from the portal.
        if (body.deliveryMode === 'Delivery' && body.requestedDeliveryDate && !body.parentRecurringId) {
          const check = await orders.sameDayCheck(db, actorOf(req), body.customerId, 'Delivery',
            body.requestedDeliveryDate, body.addressId ?? null);
          if (check.needsReview) body.needsReview = true;
        }
        // Money taken on the New order screen (11 Oct 2026): checked first,
        // so a refused method stops the order rather than half of it.
        const pay = (req.body as { payment?: OrderPayment }).payment;
        if (pay && pay.amountCents > 0) await assertMethodAllowed(db, pay.method);
        const { payment: _p, ...orderBody } = body as orders.CreateOrderInput & { payment?: unknown };
        void _p;
        created = await orders.createOrder(db, actorOf(req), orderBody);
        if (pay && pay.amountCents > 0) {
          const paid = await takeOrderPayment(req, body.customerId, created.id,
            created.orderNumber, pay);
          // "Thank you for your order" - best effort, after the order is safe.
          void messaging.sendOrderPlacedEmail(db, created.id).catch(() => {});
          return { ...created, ...paid };
        }
      }
      // "Thank you for your order" - best effort, after the order is safe.
      void messaging.sendOrderPlacedEmail(db, created.id).catch(() => {});
      return created;
    });

  /**
   * The payment half of the New order screen: one receipt, put against any
   * older invoices ticked, the rest left on the account for this order's own
   * invoice (payments.applyAccountCredit puts it there when it is raised).
   * The order is already saved when this runs, so a payment that cannot be
   * recorded is reported, never allowed to undo the order.
   */
  const takeOrderPayment = async (
    req: { session?: Session }, customerId: string, orderId: string | null, orderNumber: string,
    pay: OrderPayment,
  ): Promise<{ paymentIds?: string[]; paidCents?: number; paymentError?: string;
               receipt?: { sentTo: string; receiptNumber: string }; receiptError?: string }> => {
    try {
      const r = await payments.receivePayment(db, actorOf(req), {
        customerId,
        amountCents: Math.round(Number(pay.amountCents) || 0),
        method: pay.method,
        reference: pay.reference ?? null,
        paymentDate: pay.paymentDate ?? null,
        allocations: pay.allocations ?? [],
        orderId,
        notes: orderId ? `Paid with order ${orderNumber}` : `Paid at the counter (${orderNumber})`,
        idempotencyKey: pay.idempotencyKey ?? null,
      });
      return { paymentIds: r.paymentIds, paidCents: Math.round(Number(pay.amountCents) || 0),
               ...(await maybeReceipt(req, r.paymentIds, pay)) };
    } catch (err) {
      return { paymentError: (err as Error).message };
    }
  };

  app.get('/api/orders', { preHandler: allow('admin', 'user', 'customer') },
    async (req) => {
      const q = req.query as {
        status?: string; customerId?: string; limit?: string; from?: string; to?: string; dateBy?: string;
      };
      const s = req.session!;
      // A customer sees their own orders and no one else's, whatever they ask
      // for - the same rule the invoice list follows.
      const customerId = s.role === 'customer' ? s.customerId ?? undefined : q.customerId;
      // Up to 500 for the Orders screen, which filters and counts in the browser.
      const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
      return orders.listOrders(db, {
        status: q.status, customerId, limit, from: q.from || null, to: q.to || null,
        dateBy: q.dateBy === 'placed' ? 'placed' : 'delivery',
      });
    });

  app.patch('/api/orders/:id', { preHandler: allow('admin', 'user') },
    async (req) => orders.editOrder(db, actorOf(req),
      (req.params as { id: string }).id, req.body as never));

  // Undo a delivery recorded in error (26 Oct 2026): GET explains, POST does it.
  app.get('/api/orders/:id/undo-delivery', { preHandler: allow('admin') },
    async (req) => undoDelivery.undoDelivery(db, actorOf(req), (req.params as { id: string }).id, { dryRun: true }));
  app.post('/api/orders/:id/undo-delivery', { preHandler: allow('admin') },
    async (req) => undoDelivery.undoDelivery(db, actorOf(req), (req.params as { id: string }).id,
      { reason: (req.body as { reason?: string })?.reason }));

  // Make a fully discounted order complimentary (7 Dec 2026): GET explains, POST does it.
  app.get('/api/orders/:id/make-complimentary', { preHandler: allow('admin') },
    async (req) => makeComp.makeComplimentary(db, actorOf(req), (req.params as { id: string }).id, { dryRun: true }));
  app.post('/api/orders/:id/make-complimentary', { preHandler: allow('admin') },
    async (req) => makeComp.makeComplimentary(db, actorOf(req), (req.params as { id: string }).id,
      { reason: (req.body as { reason?: string })?.reason }));

  app.post('/api/orders/:id/cancel', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = (req.body ?? {}) as { reason?: string; notify?: boolean };
      await orders.cancelOrder(db, actorOf(req), (req.params as { id: string }).id, body.reason);
      // "Order cancelled" email (7 Oct 2026, point 4), if they want it - and
      // unless the office says not to, e.g. an order entered in error (27 Oct 2026).
      if (body.notify !== false) {
        void messaging.sendOrderCancelledEmail(db, (req.params as { id: string }).id, body.reason ?? null).catch(() => {});
      }
      return { ok: true };
    });

  app.get('/api/orders/:id', async (req) => {
    const { id } = req.params as { id: string };
    const order = await orders.getOrder(db, id);
    if (order) assertOwnCustomer(req, (order as { customer_id: string }).customer_id);
    return order;
  });

  // Ready by hand, or not (15 Oct 2026).
  app.post('/api/orders/:id/ready', { preHandler: allow('admin', 'user') },
    async (req) => {
      await orders.setOrderReady(db, actorOf(req), (req.params as { id: string }).id,
        (req.body as { ready?: boolean })?.ready !== false);
      return { ok: true };
    });

  // New online orders shown on the Orders screen stop counting as new.
  app.post('/api/orders/seen', { preHandler: allow('admin', 'user') },
    async (req) => orders.markOrdersSeen(db, actorOf(req), ((req.body ?? {}) as { ids?: string[] }).ids ?? []));

  // A pickup order being collected: billed now, from what is handed over.
  app.post('/api/orders/:id/collect', { preHandler: allow('admin', 'user') },
    async (req) => collectOrder(db, actorOf(req), {
      ...(req.body as Record<string, unknown>),
      orderId: (req.params as { id: string }).id,
    } as never));

  // A delivery or sale that went out on an earlier day and was never entered
  // (23 Oct 2026): dated the day it happened. Office staff: backdate_days back.
  app.post('/api/past-delivery', { preHandler: allow('admin', 'user') },
    async (req) => recordPastDelivery(db, actorOf(req), req.body as never));

  app.post('/api/counter-sale', { preHandler: allow('admin', 'user') },
    async (req) => {
      // Older invoices paid at the same time (New order screen, 11 Oct 2026):
      // a second payment, after the sale has gone through.
      const { olderPayment, ...sale } = req.body as Record<string, unknown> & { olderPayment?: OrderPayment };
      if (olderPayment && olderPayment.amountCents > 0) await assertMethodAllowed(db, olderPayment.method);
      const r = await counterSale(db, actorOf(req), sale as never);
      // The payments on the sale's invoice, for the receipt (print or email).
      // A weekly / monthly customer's sale has no invoice yet (2 Dec 2026):
      // what they paid sits on their account against the order.
      const paymentIds = (await db.query<{ id: string }>(
        r.onCycle
          ? `SELECT id FROM payments WHERE order_id = $1 AND status = 'Confirmed' AND NOT is_reversal
             ORDER BY created_at`
          : `SELECT id FROM payments WHERE invoice_id = $1 AND status = 'Confirmed' AND NOT is_reversal
             ORDER BY created_at`, [r.onCycle ? r.orderId : r.invoiceId],
      )).map((p) => p.id);
      const receiptOpts = sale as { sendReceipt?: boolean; receiptTo?: string };
      const receipt = r.replayed ? {} : await maybeReceipt(req, paymentIds, receiptOpts);
      if (!olderPayment || !(olderPayment.amountCents > 0) || r.replayed) return { ...r, paymentIds, ...receipt };
      const customerId = (sale as { customerId?: string }).customerId;
      if (!customerId) {
        return { ...r, paymentIds, ...receipt, paymentError: 'older invoices can only be paid on a customer account' };
      }
      const older = await takeOrderPayment(req, customerId, null, r.invoiceNumber ?? r.orderNumber ?? '', olderPayment);
      return { ...r, ...receipt, ...older, paymentIds: [...paymentIds, ...(older.paymentIds ?? [])] };
    });

  /* ---------------- quotations ---------------- */

  app.post('/api/quotations', { preHandler: allow('admin', 'user') },
    async (req) => quotations.createQuotation(db, actorOf(req), req.body as never));

  app.get('/api/quotations/:id', { preHandler: allow('admin', 'user') },
    async (req) => quotations.getQuotation(db, (req.params as { id: string }).id));

  app.post('/api/quotations/:id/status', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as {
        status: 'Draft' | 'Sent' | 'Accepted' | 'Expired' | 'Declined'; reason?: string;
      };
      await quotations.setQuotationStatus(db, actorOf(req),
        (req.params as { id: string }).id, body.status, body.reason);
      return { ok: true };
    });

  app.post('/api/quotations/:id/convert', { preHandler: allow('admin', 'user') },
    async (req) => quotations.convertQuotation(db, actorOf(req),
      (req.params as { id: string }).id, req.body as never));

  /* ---------------- delivery ---------------- */

  app.get('/api/delivery-sheets', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => {
      const q = req.query as { date?: string; status?: string };
      return routing.listSheets(db, actorOf(req), { date: q.date, status: q.status });
    });

  app.get('/api/drivers', { preHandler: allow('admin', 'user') },
    async () => routing.listDrivers(db));

  app.post('/api/delivery-sheets/:id/assign', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => routing.assignDriver(db, actorOf(req), (req.params as { id: string }).id,
      (req.body as { driverId?: string | null }).driverId ?? null));

  // A driver starts a round only by confirming the load the office logged
  // (dual accountability, 10 Oct 2026). The office can still start one.
  app.post('/api/delivery-sheets/:id/start', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => (actorOf(req).role === 'driver'
      ? trucks.confirmLoad(db, actorOf(req), (req.params as { id: string }).id)
      : routing.startRoute(db, actorOf(req), (req.params as { id: string }).id)));

  app.get('/api/delivery-sheets/:id/candidates', { preHandler: allow('admin', 'user') },
    async (req) => routing.deliveryCandidates(db, (req.params as { id: string }).id));

  // Delete a round that has not started and has nothing recorded (27 Oct 2026).
  app.delete('/api/delivery-sheets/:id', { preHandler: allow('admin', 'user') },
    async (req) => routing.deleteRound(db, actorOf(req), (req.params as { id: string }).id));

  // Stray cents on credit (27 Nov 2026): admins review and clear them.
  // Replace a customer's QuickBooks opening balances with a reconciled list
  // (30 Nov 2026). dryRun shows what it will do; administrators only.
  app.post('/api/customers/:id/opening-balances/replace', { preHandler: allow('admin') },
    async (req) => replaceOpeningBalances(db, actorOf(req), (req.params as { id: string }).id, (req.body ?? {}) as never));
  app.get('/api/stray-cents', { preHandler: allow('admin') }, async () => straycents.listStrayCents(db));
  app.post('/api/stray-cents/clear', { preHandler: allow('admin') },
    async (req) => straycents.clearStrayCents(db, actorOf(req), (req.body ?? {}) as { customerIds?: string[] }));

  // Delivered short, nothing more to come (27 Nov 2026).
  app.post('/api/orders/:id/close-short', { preHandler: allow('admin', 'user') },
    async (req) => orders.closeShort(db, actorOf(req), (req.params as { id: string }).id,
      ((req.body ?? {}) as { reason?: string | null }).reason ?? null));

  /* ---------------- several rounds a day (27 Nov 2026) ---------------- */

  app.post('/api/delivery-sheets', { preHandler: allow('admin', 'user') },
    async (req) => rounds.createRound(db, actorOf(req), (req.body ?? {}) as rounds.NewRoundInput));

  app.patch('/api/delivery-sheets/:id', { preHandler: allow('admin', 'user') },
    async (req) => rounds.updateRound(db, actorOf(req), (req.params as { id: string }).id,
      (req.body ?? {}) as { name?: string | null; vehicle?: string | null }));

  app.get('/api/delivery-sheets/:id/move-targets', { preHandler: allow('admin', 'user') },
    async (req) => rounds.moveTargets(db, (req.params as { id: string }).id));

  app.post('/api/stops/move', { preHandler: allow('admin', 'user') },
    async (req) => rounds.moveStops(db, actorOf(req), (req.body ?? {}) as rounds.MoveInput));

  app.post('/api/delivery-sheets/:id/merge', { preHandler: allow('admin', 'user') },
    async (req) => rounds.mergeRound(db, actorOf(req), (req.params as { id: string }).id,
      (req.body ?? {}) as { intoSheetId?: string; reason?: string | null }));

  // Stops moved onto a round that is out: the driver keeps the order as it is.
  app.post('/api/delivery-sheets/:id/keep-order', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => routing.keepStopOrder(db, actorOf(req), (req.params as { id: string }).id));

  app.delete('/api/stops/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      const r = await routing.removeStop(db, actorOf(req), (req.params as { id: string }).id);
      kickAlerts();
      return r;
    });

  /* ---------------- delivery orders with no round (25 Nov 2026) ---------------- */

  app.get('/api/no-round', { preHandler: allow('admin', 'user') },
    async () => noround.noRound(db));

  app.post('/api/orders/:id/put-on-round', { preHandler: allow('admin', 'user') },
    async (req) => {
      const b = (req.body ?? {}) as { date?: string | null; zone?: string | null };
      return noround.putOnRound(db, actorOf(req), (req.params as { id: string }).id, b);
    });

  app.post('/api/orders/put-on-rounds', { preHandler: allow('admin', 'user') },
    async (req) => {
      const b = (req.body ?? {}) as { orderIds?: string[]; date?: string | null };
      return noround.putOnRounds(db, actorOf(req), Array.isArray(b.orderIds) ? b.orderIds : [], { date: b.date ?? null });
    });

  app.post('/api/customers/:id/zone', { preHandler: allow('admin', 'user') },
    async (req) => noround.setCustomerZone(db, actorOf(req), (req.params as { id: string }).id,
      String(((req.body ?? {}) as { zone?: string }).zone ?? '')));

  app.get('/api/delivery-sheets/:id', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => delivery.getSheet(db, (req.params as { id: string }).id));

  // The round's printed delivery sheet (25 Oct 2026). Opens in the browser's
  // viewer, which saves or prints it.
  app.get('/api/delivery-sheets/:id/sheet.pdf', { preHandler: allow('admin', 'user', 'driver') },
    async (req, reply) => {
      const doc = await roundsheet.renderDeliverySheetPdf(db, (req.params as { id: string }).id);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${doc.filename}"`)
        .send(doc.pdf);
    });

  app.get('/api/stops/:id', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => delivery.getStopForDriver(db, (req.params as { id: string }).id));

  // Marking a stop must always succeed; nothing about payment gates it.
  app.post('/api/stops/:id/outcome', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => {
      const r = await delivery.markStop(db, actorOf(req), {
        ...(req.body as delivery.MarkStopInput),
        stopId: (req.params as { id: string }).id,
      });
      // The "your order was delivered" email (with the invoice) now goes when
      // the round is settled, not here (Everton, 19 Nov 2026): by then the
      // driver's cash is on the invoice, so "To pay" is right.
      // The new date and why (7 Oct 2026, point 8).
      if (r.outcome === 'Rescheduled' && r.rescheduledTo) {
        void messaging.sendRescheduledEmail(db, r.stopId).catch(() => {});
      }
      return r;
    });

  // Provisional only. Validated here, and never able to block the stop above.
  app.post('/api/stops/:id/allocation', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { allocations: Array<{ invoiceId: string; amountCents: number }> };
      await delivery.saveStopAllocation(db, actorOf(req), id, body.allocations);
      return { ok: true };
    });

  // What to warn about before adding it (19 Nov 2026): a later day, or the same goods twice.
  app.get('/api/delivery-sheets/:id/add-order-check', { preHandler: allow('admin', 'user') },
    async (req) => ({ warnings: await delivery.addOrderWarnings(db,
      (req.params as { id: string }).id, String((req.query as { orderId?: string }).orderId ?? '')) }));

  app.post('/api/delivery-sheets/:id/add-order', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { orderId: string; confirmed?: boolean };
      return delivery.addOrderToSheet(db, actorOf(req), (req.params as { id: string }).id, body.orderId,
        { confirmed: body.confirmed === true });
    });

  app.post('/api/delivery-sheets/:id/resequence', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { order: Array<{ stopId: string; sequenceNo: number }> };
      await delivery.resequenceStops(db, actorOf(req),
        (req.params as { id: string }).id, body.order);
      return { ok: true };
    });

  /* ---------------- settlement ---------------- */

  app.get('/api/delivery-sheets/:id/settlement', { preHandler: allow('admin', 'user') },
    async (req) => settlement.getSettlementReview(db, (req.params as { id: string }).id));

  // Adjusting the ALLOCATION is open to office staff.
  app.post('/api/stops/:id/adjust-allocation', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { allocations: Array<{ invoiceId: string; amountCents: number }> };
      await settlement.adjustAllocation(db, actorOf(req),
        (req.params as { id: string }).id, body.allocations);
      return { ok: true };
    });

  // Correcting the RECORDED DATA: an admin applies it; office staff apply it
  // while the round is being settled, except a change to the cash the driver
  // recorded; after settlement theirs waits for an admin (19 Nov 2026).
  app.post('/api/stops/:id/correct', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { changes: Record<string, unknown>; reason: string };
      return settlement.requestStopCorrection(db, actorOf(req),
        (req.params as { id: string }).id, body.changes as never, body.reason);
    });

  app.post('/api/delivery-sheets/:id/settle', { preHandler: allow('admin', 'user') },
    async (req) => {
      const sheetId = (req.params as { id: string }).id;
      const r = await settlement.settleRoute(db, actorOf(req), sheetId, req.body as never);
      // Each delivered stop's confirmation and invoice, now that the money is in (19 Nov 2026).
      void messaging.sendRoundDeliveredEmails(db, sheetId).catch(() => {});
      return r;
    });

  /* ---------------- invoices ---------------- */

  app.get('/api/invoices', async (req) => {
    const s = req.session!;
    const q = req.query as { customerId?: string; status?: string };
    const customerId = s.role === 'customer' ? s.customerId : (q.customerId ?? null);
    return db.query(
      `SELECT l.*, i.subtotal_cents, i.gct_cents, i.credit_status, i.notes,
              CASE WHEN i.discount_status = 'Approved' THEN i.discount_amount_cents ELSE 0 END
                AS discount_amount_cents,
              (SELECT string_agg(o.order_number, ', ' ORDER BY o.order_number)
                 FROM invoice_orders io JOIN customer_orders o ON o.id = io.order_id
                WHERE io.invoice_id = l.invoice_id) AS order_numbers
       FROM invoice_ledger l JOIN invoices i ON i.id = l.invoice_id
       WHERE ($1::uuid IS NULL OR l.customer_id = $1::uuid)
         AND ($2::text IS NULL OR l.status = $2)
         -- Customers never see a voided invoice (Everton, 3 Dec 2026).
         AND (NOT $3::boolean OR l.status <> 'Cancelled')
       ORDER BY l.invoice_date DESC, l.invoice_number DESC`,
      [customerId, q.status ?? null, s.role === 'customer'],
    );
  });

  app.get('/api/invoices/:id', async (req) => {
    const { id } = req.params as { id: string };
    const inv = await invoices.getInvoiceDetail(db, id);
    if (inv) assertOwnCustomer(req, (inv as { customerId: string }).customerId);
    // A customer sees their invoice, not the office's notes on it - and never
    // a voided one (Everton, 3 Dec 2026).
    if (inv && req.session?.role === 'customer') {
      if ((inv as { status?: string }).status === 'Cancelled') {
        throw new RuleViolation('that invoice could not be found on your account');
      }
      const { history: _h, onAccountCents: _o, ...rest } = inv as Record<string, unknown>;
      return rest;
    }
    // Can it go back onto the customer's weekly / monthly invoice? (2 Dec 2026)
    // The check only decides whether a button shows: it never stops the invoice opening.
    if (inv && req.session?.role === 'admin') {
      return { ...inv, cycleMove: await cycleMoveCheck(db, id).catch((e: Error) => ({ ok: false as const, why: e.message })) };
    }
    return inv;
  });

  // A counter sale (or collection) invoiced on its own for a weekly / monthly
  // customer, taken back onto their period invoice (Everton, 2 Dec 2026).
  app.post('/api/invoices/:id/move-to-cycle', { preHandler: allow('admin') },
    async (req) => moveInvoiceToCycle(db, actorOf(req),
      (req.params as { id: string }).id, (req.body ?? {}) as { reason?: string }));

  app.patch('/api/invoices/:id', { preHandler: allow('admin') },
    async (req) => invoices.editInvoice(db, actorOf(req),
      (req.params as { id: string }).id, req.body as never));
  // Void at any stage, with a reason (26 Oct 2026). Money paid on it goes back to credit.
  app.post('/api/invoices/:id/void', { preHandler: allow('admin') },
    async (req) => invoices.voidInvoice(db, actorOf(req),
      (req.params as { id: string }).id, (req.body ?? {}) as { reason?: string }));

  // The invoice as a document: the same figures the screen shows.
  app.get('/api/invoices/:id/pdf', { preHandler: allow('admin', 'user') },
    async (req, reply) => {
      const doc = await documents.renderInvoicePdf(db, (req.params as { id: string }).id);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${doc.filename}"`)
        .send(doc.pdf);
    });

  // Whether a Send button can work at all, so a screen can say so plainly
  // instead of offering something that will fail.
  app.get('/api/settings/mail', { preHandler: allow('admin', 'user') },
    async () => ({ configured: documents.mailConfigured() }));

  app.post('/api/invoices/:id/email', { preHandler: allow('admin', 'user') },
    async (req) => documents.emailInvoice(db, actorOf(req),
      (req.params as { id: string }).id,
      (req.body as { to?: string | null }).to ?? null));

  app.post('/api/invoices/:id/sent', { preHandler: allow('admin', 'user') },
    async (req) => {
      await invoices.markInvoiceSent(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  app.post('/api/invoices/:id/credit-note', { preHandler: allow('admin', 'user') },
    async (req) => invoices.createCreditNote(db, actorOf(req), {
      ...(req.body as { amountCents?: number; reason: string; lines?: never[] }),
      invoiceId: (req.params as { id: string }).id,
    }));

  app.post('/api/invoices/:id/discount', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { discountPercent?: number; discountFixedCents?: number; reason: string };
      return approvals.requestInvoiceDiscount(db, actorOf(req),
        (req.params as { id: string }).id, body.discountPercent ?? 0, body.reason,
        body.discountFixedCents ?? 0);
    });

  /* ---------------- payments ---------------- */

  // Money received now, applied across whichever invoices it covers. This is
  // the bank-transfer path: one receipt, several invoices, a remainder on
  // account if it does not land exactly.
  app.post('/api/payments/receive', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { sendReceipt?: boolean; receiptTo?: string };
      const r = await payments.receivePayment(db, actorOf(req), req.body as never);
      return { ...r, ...(await maybeReceipt(req, r.paymentIds, body)) };
    });

  // One bank transfer across several customers' invoices (4 Nov 2026): one
  // payment and receipt per customer, the rest as credit on one customer.
  app.post('/api/payments/split', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { sendReceipt?: boolean };
      const r = await splittransfer.splitTransfer(db, actorOf(req), req.body as never);
      const receipts: Array<{ customerName: string; sentTo?: string; receiptNumber?: string; error?: string }> = [];
      if (!r.replayed) {
        for (const part of r.parts) {
          const out = await maybeReceipt(req, part.paymentIds, { sendReceipt: body.sendReceipt });
          if (out.receipt) receipts.push({ customerName: part.customerName, ...out.receipt });
          else if (out.receiptError) receipts.push({ customerName: part.customerName, error: out.receiptError });
        }
      }
      return { ...r, receipts };
    });

  /**
   * "Send the customer a receipt" (Everton, 30 Sep 2026, point 18). The
   * payment is already recorded when this runs, so a receipt that cannot go
   * (no email set up, no address) is reported, never allowed to undo it.
   */
  const maybeReceipt = async (
    req: { session?: Session }, paymentIds: string[],
    body: { sendReceipt?: boolean; receiptTo?: string },
  ): Promise<{ receipt?: { sentTo: string; receiptNumber: string }; receiptError?: string }> => {
    if (!body?.sendReceipt || paymentIds.length === 0) return {};
    try {
      return { receipt: await paperwork.emailReceipt(db, actorOf(req), paymentIds, { to: body.receiptTo }) };
    } catch (err) {
      return { receiptError: (err as Error).message };
    }
  };

  // Money already on their account, put against one invoice (oldest first,
  // split if it is more than needed).
  app.post('/api/invoices/:id/apply-on-account', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = (req.body ?? {}) as { amountCents?: number };
      return payments.applyToInvoice(db, actorOf(req), {
        invoiceId: (req.params as { id: string }).id, amountCents: body.amountCents ?? null,
      });
    });

  // Unused credit-note credit put against one invoice (4 Nov 2026): one
  // credit note, or the oldest first. Not money - see services/creditapply.ts.
  app.post('/api/invoices/:id/apply-credit', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = (req.body ?? {}) as { creditNoteId?: string; amountCents?: number };
      return creditapply.applyCredit(db, actorOf(req), {
        invoiceId: (req.params as { id: string }).id,
        creditNoteId: body.creditNoteId ?? null, amountCents: body.amountCents ?? null,
      });
    });
  // Unused credit over several invoices of one customer, oldest first (9 Nov 2026).
  app.post('/api/customers/:id/apply-credit', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = (req.body ?? {}) as { creditNoteId?: string; invoiceIds?: string[] };
      return creditapply.applyCreditAcross(db, actorOf(req), {
        customerId: (req.params as { id: string }).id,
        creditNoteId: body.creditNoteId ?? null, invoiceIds: body.invoiceIds ?? null,
      });
    });
  // Take applied credit back off an invoice (admin).
  app.delete('/api/credit-applications/:id', { preHandler: allow('admin') },
    async (req) => {
      await creditapply.unapplyCredit(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  // One unattached payment put against one invoice of the same customer.
  app.post('/api/payments/:id/apply', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = (req.body ?? {}) as { invoiceId: string; amountCents?: number };
      return payments.applyToInvoice(db, actorOf(req), {
        invoiceId: body.invoiceId, paymentId: (req.params as { id: string }).id,
        amountCents: body.amountCents ?? null,
      });
    });

  app.get('/api/payments/unapplied', { preHandler: allow('admin', 'user') },
    async (req) => payments.unappliedPayments(db,
      (req.query as { customerId?: string }).customerId));

  app.post('/api/payments', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { sendReceipt?: boolean; receiptTo?: string };
      const r = await payments.recordPayment(db, actorOf(req), req.body as never);
      return { ...r, ...(await maybeReceipt(req, r.id && !r.replayed ? [r.id] : [], body)) };
    });

  app.post('/api/payments/:id/reverse', { preHandler: allow('admin') },
    async (req) => payments.reversePayment(db, actorOf(req),
      (req.params as { id: string }).id, (req.body as { reason?: string })?.reason));

  app.post('/api/payments/:id/reassign', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as {
        customerId?: string; invoiceId?: string | null; reason?: string;
      };
      return payments.reassignPayment(db, actorOf(req),
        (req.params as { id: string }).id, body, body.reason);
    });

  /* ---------------- approvals ---------------- */

  app.get('/api/approvals', { preHandler: allow('admin', 'user') },
    async () => approvals.listPendingApprovals(db));

  app.post('/api/approvals/:id/review', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as { decision: 'Approved' | 'Rejected'; notes?: string; deliveryDate?: string | null; cancel?: boolean };
      const r = await approvals.reviewApproval(db, actorOf(req),
        (req.params as { id: string }).id, body.decision, body.notes,
        { deliveryDate: body.deliveryDate ?? null, cancel: body.cancel === true });
      // The customer hears the outcome of a waiting order (15 Oct 2026).
      if (r.orderId && r.heldConfirmation) {
        // A discount or complimentary water decided (3 Dec 2026): the order
        // confirmation held for it goes now, with the decided figures. A
        // cancelled order the customer never heard about stays unheard of;
        // one they were already told about gets the cancellation email.
        const orderId = r.orderId;
        if (r.orderCancelled) {
          void (async () => {
            if (await messaging.confirmationWentOut(db, orderId)) {
              await messaging.sendOrderCancelledEmail(db, orderId, body.notes ?? null);
            }
          })().catch(() => {});
        } else {
          void messaging.sendOrderPlacedEmail(db, orderId).catch(() => {});
        }
      } else if (r.orderId && r.orderCancelled) {
        void messaging.sendOrderCancelledEmail(db, r.orderId, body.notes ?? null).catch(() => {});
      } else if (r.orderId) {
        const o = await db.maybeOne<{ source: string }>(`SELECT source FROM customer_orders WHERE id = $1 AND review_reason IS NOT NULL`, [r.orderId]);
        if (o) void messaging.sendDeliveryDayEmail(db, r.orderId).catch(() => {});
      }
      return r;
    });

  /* ---------------- suppliers ---------------- */

  app.get('/api/suppliers', { preHandler: allow('admin', 'user') },
    async () => catalog.listSuppliers(db));

  app.post('/api/suppliers', { preHandler: allow('admin', 'user') },
    async (req) => catalog.createSupplier(db, actorOf(req), req.body as never));

  app.patch('/api/suppliers/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      await catalog.updateSupplier(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      return { ok: true };
    });

  /** Attach a material to a supplier with a cost and optional price breaks. */
  app.post('/api/suppliers/:id/materials', { preHandler: allow('admin', 'user') },
    async (req) => {
      await catalog.setSupplierMaterial(db, actorOf(req), {
        supplierId: (req.params as { id: string }).id,
        ...(req.body as { rawMaterialId: string; unitCostCents: number }),
      });
      return { ok: true };
    });

  app.delete('/api/suppliers/:id/materials/:materialId', { preHandler: allow('admin', 'user') },
    async (req) => {
      const p = req.params as { id: string; materialId: string };
      await catalog.removeSupplierMaterial(db, actorOf(req), p.id, p.materialId);
      return { ok: true };
    });

  /** What a supplier would charge for a quantity - drives PO line pricing. */
  app.get('/api/suppliers/:id/price', { preHandler: allow('admin', 'user') },
    async (req) => {
      const { id } = req.params as { id: string };
      const q = req.query as { materialId: string; quantity: string };
      const unitCostCents = await inventory.lookupSupplierPrice(
        db, id, q.materialId, Number(q.quantity) || 0,
      );
      return { unitCostCents };
    });

  /* ---------------- material categories and sizes ---------------- */

  // Anyone who can see materials needs the list in order to read the screen;
  // only an admin changes what the list contains.
  app.get('/api/material-categories', { preHandler: allow('admin', 'user') },
    async () => catalog.listMaterialCategories(db));

  app.post('/api/material-categories', { preHandler: allow('admin') },
    async (req) => catalog.createMaterialCategory(db, actorOf(req), req.body as never));

  app.patch('/api/material-categories/:id', { preHandler: allow('admin') },
    async (req) => {
      await catalog.updateMaterialCategory(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      return { ok: true };
    });

  // Deletes outright when nothing is filed under it, retires it when
  // something is. The response says which happened.
  app.delete('/api/material-categories/:id', { preHandler: allow('admin') },
    async (req) => catalog.deleteMaterialCategory(db, actorOf(req),
      (req.params as { id: string }).id));

  app.post('/api/material-categories/:id/restore', { preHandler: allow('admin') },
    async (req) => {
      await catalog.restoreMaterialCategory(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  /* ---------------- raw materials ---------------- */

  app.get('/api/raw-materials', { preHandler: allow('admin', 'user') },
    async () => catalog.listRawMaterials(db));

  app.post('/api/raw-materials', { preHandler: allow('admin', 'user') },
    async (req) => catalog.createRawMaterial(db, actorOf(req), req.body as never));

  app.patch('/api/raw-materials/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      await catalog.updateRawMaterial(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      return { ok: true };
    });

  // Deletes a material nothing has ever used; retires one that carries
  // history, so past costing and stock value survive. Admin only - it is the
  // one action on this screen that cannot simply be typed back in.
  app.delete('/api/raw-materials/:id', { preHandler: allow('admin') },
    async (req) => catalog.deleteRawMaterial(db, actorOf(req),
      (req.params as { id: string }).id));

  app.post('/api/raw-materials/:id/restore', { preHandler: allow('admin') },
    async (req) => {
      await catalog.restoreRawMaterial(db, actorOf(req), (req.params as { id: string }).id);
      return { ok: true };
    });

  app.get('/api/raw-materials/:id/batches', { preHandler: allow('admin', 'user') },
    async (req) => catalog.materialBatches(db, (req.params as { id: string }).id));
  // Correct a batch's cost each (admins; 11 Nov 2026) - opening stock counted at J$0.
  app.post('/api/material-batches/:id/cost', { preHandler: allow('admin') },
    async (req) => inventory.setBatchCost(db, actorOf(req), (req.params as { id: string }).id,
      Number((req.body as { unitCostCents?: number } | null)?.unitCostCents)));

  // Material used outside a production run - 5gal labels applied to rotated
  // bottles being the case that requires it.
  app.post('/api/raw-materials/:id/issue', { preHandler: allow('admin', 'user') },
    async (req) => {
      const body = req.body as { quantity: number; reason?: string | null };
      return inventory.issueMaterial(db, actorOf(req), {
        rawMaterialId: (req.params as { id: string }).id,
        quantity: Number(body.quantity),
        reason: body.reason ?? null,
      });
    });

  /* ---------------- bills of material ---------------- */

  app.get('/api/products/:id/bom', { preHandler: allow('admin', 'user') },
    async (req) => catalog.getBom(db, (req.params as { id: string }).id));

  app.put('/api/products/:id/bom', { preHandler: allow('admin', 'user') },
    async (req) => {
      await catalog.setBom(db, actorOf(req), (req.params as { id: string }).id,
        (req.body as { lines: never[] }).lines);
      return { ok: true };
    });

  /* ---------------- purchase orders ---------------- */

  app.get('/api/purchase-orders', { preHandler: allow('admin', 'user') },
    async (req) => inventory.listPurchaseOrders(db, (req.query as { status?: string }).status));

  app.get('/api/purchase-orders/:id', { preHandler: allow('admin', 'user') },
    async (req) => inventory.getPurchaseOrder(db, (req.params as { id: string }).id));

  app.post('/api/purchase-orders', { preHandler: allow('admin', 'user') },
    async (req) => inventory.createPurchaseOrder(db, actorOf(req), req.body as never));

  app.post('/api/purchase-orders/:id/receive', { preHandler: allow('admin', 'user') },
    async (req) => inventory.receivePurchaseOrder(db, actorOf(req),
      (req.params as { id: string }).id,
      (req.body as { receipts: never[] }).receipts,
      (req.body as { receivedOn?: string | null }).receivedOn ?? null));

  /* ---------------- production ---------------- */

  app.get('/api/production', { preHandler: allow('admin', 'user') },
    async () => inventory.listProductionBatches(db));

  app.get('/api/production/feasibility', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { productId: string; bottles: string };
      return inventory.productionFeasibility(db, q.productId, Number(q.bottles) || 0);
    });

  app.post('/api/production', { preHandler: allow('admin', 'user') },
    async (req) => inventory.completeProduction(db, actorOf(req), req.body as never));

  // A whole batch in one entry: several sizes, one batch number (2 Dec 2026).
  app.post('/api/production/set', { preHandler: allow('admin', 'user') },
    async (req) => inventory.completeProductionSet(db, actorOf(req), req.body as never));
  app.post('/api/production/set-feasibility', { preHandler: allow('admin', 'user') },
    async (req) => inventory.productionSetFeasibility(db,
      (((req.body ?? {}) as { lines?: unknown[] }).lines ?? []) as never));

  // The batch number to suggest: the same brand's cased run that day (13 Nov 2026).
  app.get('/api/production/batch-suggestion', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { productId?: string; day?: string };
      if (!q.productId) return { suggested: null, brand: null, sameDay: [] };
      return inventory.batchCodeSuggestion(db, q.productId, q.day || null);
    });

  // Delete or edit a run entered wrongly (11 Nov 2026). Admin only.
  app.post('/api/production/:id/delete', { preHandler: allow('admin') },
    async (req) => {
      const body = (req.body ?? {}) as { reason?: string; evenIfShort?: boolean };
      return inventory.deleteProduction(db, actorOf(req), (req.params as { id: string }).id,
        String(body.reason ?? ''), { evenIfShort: body.evenIfShort === true });
    });
  app.post('/api/production/:id/edit', { preHandler: allow('admin') },
    async (req) => inventory.editProduction(db, actorOf(req), (req.params as { id: string }).id, req.body as never));

  /* ---------------- stock ---------------- */

  app.get('/api/finished-goods', { preHandler: allow('admin', 'user') },
    async () => inventory.finishedGoods(db));

  app.get('/api/inventory-transactions', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { itemType?: string; itemId?: string; limit?: string };
      return inventory.listInventoryTransactions(db, {
        itemType: q.itemType, itemId: q.itemId,
        limit: q.limit ? Number(q.limit) : undefined,
      });
    });

  /* ---------------- standing orders ---------------- */

  app.get('/api/recurring', { preHandler: allow('admin', 'user') },
    async () => recurring.listSchedules(db));

  /** Raise every occurrence now due. Safe to call repeatedly. */
  app.post('/api/recurring/generate', { preHandler: allow('admin', 'user') },
    async (req) => recurring.generateDueOrders(db, actorOf(req)));

  /** Turn an existing order into the start of a standing order. */
  app.post('/api/orders/:id/recurring', { preHandler: allow('admin', 'user') },
    async (req) => {
      const r = await recurring.startSchedule(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      // Raise whatever falls in the next week straight away, so it is on its
      // round now rather than after the next hourly check (point 16).
      await recurring.generateDueOrders(db, actorOf(req)).catch(() => null);
      return r;
    });

  app.patch('/api/recurring/:id', { preHandler: allow('admin', 'user') },
    async (req) => {
      await recurring.updateSchedule(db, actorOf(req),
        (req.params as { id: string }).id, req.body as never);
      return { ok: true };
    });

  app.post('/api/recurring/:id/pause', { preHandler: allow('admin', 'user') },
    async (req) => recurring.setSchedulePaused(db, actorOf(req),
      (req.params as { id: string }).id, (req.body as { paused: boolean }).paused));

  app.post('/api/recurring/:id/end', { preHandler: allow('admin', 'user') },
    async (req) => {
      await recurring.endSchedule(db, actorOf(req), (req.params as { id: string }).id,
        (req.body as { reason?: string })?.reason);
      return { ok: true };
    });

  /* ---------------- 5-gallon bottle pool ---------------- */

  app.get('/api/bottle-pool', { preHandler: allow('admin', 'user', 'driver') },
    async () => ({
      figures: await bottles.poolFigures(db),
      holdings: await bottles.customerHoldings(db),
      history: await bottles.poolHistory(db),
    }));

  /** New jugs bought without a purchase order: straight into the empties (jug cycle, 3 Nov 2026). */
  app.post('/api/bottle-pool/jugs-bought', { preHandler: allow('admin', 'user') },
    async (req) => bottles.recordJugsBought(db, actorOf(req), req.body as never));

  /** Jugs found unusable at the plant outside a production run. */
  app.post('/api/bottle-pool/scrap', { preHandler: allow('admin', 'user') },
    async (req) => bottles.scrapJugs(db, actorOf(req), req.body as never));

  /** Opening balances of our bottles with customers (28 Oct 2026): the upload, checked first. */
  app.post('/api/bottle-pool/opening-upload', { preHandler: allow('admin') },
    async (req) => bottles.uploadOpeningBottles(db, actorOf(req), req.body as never));

  /** One customer's opening balance of our bottles, from their Bottles tab. */
  /** Sell jugs outright from the customer's Bottles tab (3 Nov 2026). */
  app.post('/api/customers/:id/sell-jugs', { preHandler: allow('admin', 'user') },
    async (req) => jugsales.sellJugs(db, actorOf(req), (req.params as { id: string }).id, req.body as never));

  app.put('/api/customers/:id/opening-bottles', { preHandler: allow('admin') },
    async (req) => bottles.setOpeningBottles(db, actorOf(req), (req.params as { id: string }).id, req.body as never));

  /** Every line that moved a customer's bottle balance, with the running balance (20 Nov 2026). */
  app.get('/api/customers/:id/bottle-moves', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => bottles.bottleMoves(db, (req.params as { id: string }).id));

  /** Set what a customer actually holds of our bottles: the difference is recorded as an adjustment. */
  app.post('/api/customers/:id/bottle-adjustments', { preHandler: allow('admin') },
    async (req) => bottles.adjustBottleBalance(db, actorOf(req), (req.params as { id: string }).id, req.body as never));

  app.post('/api/customers/:id/bottle-adjustments/:moveId/remove', { preHandler: allow('admin') },
    async (req) => {
      const p = req.params as { id: string; moveId: string };
      return bottles.removeBottleAdjustment(db, actorOf(req), p.id, p.moveId, (req.body ?? {}) as never);
    });

  /* ---------------- stock counts / audit ---------------- */

  app.get('/api/audits', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { status?: 'Open' | 'Reconciled'; from?: string; to?: string };
      return audits.listAudits(db, q.status, { from: q.from, to: q.to });
    });

  app.post('/api/audits', { preHandler: allow('admin', 'user') },
    async (req) => audits.recordCount(db, actorOf(req), req.body as never));

  // What moved for this item since the count was taken - what confirming
  // would overwrite.
  app.get('/api/audits/:id/movements', { preHandler: allow('admin', 'user') },
    async (req) => audits.movementsSinceCount(db, (req.params as { id: string }).id));

  // Reconciling writes off real value, so it is admin-only. It is refused
  // when stock moved after the count was taken, unless the caller says
  // explicitly that it should be applied over those movements anyway.
  app.post('/api/audits/:id/reconcile', { preHandler: allow('admin') },
    async (req) => {
      const body = (req.body ?? {}) as { notes?: string; evenThoughStockMoved?: boolean };
      return audits.reconcileCount(db, actorOf(req), (req.params as { id: string }).id,
        body.notes, { evenThoughStockMoved: body.evenThoughStockMoved === true });
    });

  /* ---------------- push notifications (15 Oct 2026) ---------------- */

  // The public half of this install's key, for the browser to subscribe with.
  app.get('/api/push/key', { preHandler: allow('admin', 'user', 'driver') },
    async () => ({ publicKey: (await push.vapidKeys(db)).publicKey }));
  app.post('/api/push/subscribe', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.subscribe(db, actorOf(req), (req.body ?? {}) as never));
  app.post('/api/push/unsubscribe', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.unsubscribe(db, actorOf(req), String(((req.body ?? {}) as { endpoint?: string }).endpoint ?? '')));
  app.get('/api/push/devices', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.myDevices(db, actorOf(req)));
  // The service worker asks for the notes to show (a push itself carries none).
  app.get('/api/push/inbox', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.takeInbox(db, actorOf(req)));
  app.post('/api/push/test', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.notifyUsers(db, [actorOf(req).id], {
      title: 'Alka Vida notifications are on', body: 'This is how new orders and decisions will reach you.', url: '/#/', tag: 'test',
    }));
  // Who gets which notifications (15 Oct 2026): my own, and an admin's view of everyone's.
  app.get('/api/me/alerts', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.alertSettingsFor(db, actorOf(req).id));
  app.patch('/api/me/alerts', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.setAlertSettings(db, actorOf(req), actorOf(req).id, (req.body ?? {}) as never));
  app.delete('/api/push/devices/:id', { preHandler: allow('admin', 'user', 'driver') },
    async (req) => push.removeDevice(db, actorOf(req), (req.params as { id: string }).id));
  app.get('/api/alert-settings', { preHandler: allow('admin') },
    async (req) => push.allAlertSettings(db, actorOf(req)));
  app.patch('/api/alert-settings/:userId', { preHandler: allow('admin') },
    async (req) => push.setAlertSettings(db, actorOf(req), (req.params as { userId: string }).userId, (req.body ?? {}) as never));
  app.get('/api/alert-settings/:userId/devices', { preHandler: allow('admin') },
    async (req) => push.myDevices(db, actorOf(req), (req.params as { userId: string }).userId));

  /* ---------------- the audit log (15 Oct 2026) ---------------- */

  app.get('/api/audit-log', { preHandler: allow('admin') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const list = (v?: string) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    return auditlog.listAuditLog(db, actorOf(req), {
      from: q.from, to: q.to, userId: q.user, types: list(q.types), actions: list(q.actions),
      q: q.q, before: q.before, limit: Number(q.limit) || undefined,
    });
  });
  app.get('/api/audit-log/filters', { preHandler: allow('admin') }, async (req) => auditlog.auditLogFilters(db, actorOf(req)));

  /* ---------------- complimentary water (24 Nov 2026) ---------------- */

  app.get('/api/customers/:id/allowances', { preHandler: allow('admin', 'user') },
    async (req) => complimentary.listAllowances(db, (req.params as { id: string }).id,
      (req.query as { day?: string }).day ?? null));
  app.post('/api/customers/:id/allowances', { preHandler: allow('admin') },
    async (req) => complimentary.saveAllowance(db, actorOf(req), (req.params as { id: string }).id, req.body as never));
  app.put('/api/customers/:id/allowances/:allowanceId', { preHandler: allow('admin') },
    async (req) => {
      const p = req.params as { id: string; allowanceId: string };
      return complimentary.saveAllowance(db, actorOf(req), p.id, req.body as never, p.allowanceId);
    });
  app.delete('/api/customers/:id/allowances/:allowanceId', { preHandler: allow('admin') },
    async (req) => {
      const p = req.params as { id: string; allowanceId: string };
      await complimentary.removeAllowance(db, actorOf(req), p.id, p.allowanceId);
      return { ok: true };
    });
  app.get('/api/reports/complimentary', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string; customerId?: string };
      return complimentary.complimentaryReport(db, q.from || null, q.to || null, q.customerId || null);
    });
  app.get('/api/reports/complimentary.pdf', { preHandler: allow('admin', 'user') },
    async (req, reply) => {
      const q = req.query as { from?: string; to?: string; customerId?: string };
      const doc = await renderComplimentaryPdf(db, q.from || null, q.to || null, q.customerId || null);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${doc.filename}"`)
        .send(doc.pdf);
    });

  /* ---------------- reports ---------------- */

  // Payments received (8 Dec 2026): what money came in, when and how.
  app.get('/api/reports/payments', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return paymentsReport(db, q.from || null, q.to || null);
    });
  app.get('/api/reports/payments.pdf', { preHandler: allow('admin', 'user') },
    async (req, reply) => {
      const q = req.query as { from?: string; to?: string };
      const doc = await renderPaymentsPdf(db, q.from || null, q.to || null);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${doc.filename}"`)
        .send(doc.pdf);
    });

  app.get('/api/reports/discounts', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return {
        totals: await reports.totalDiscounts(db, q.from, q.to),
        byClient: await reports.discountsByClient(db, q.from, q.to),
      };
    });

  app.get('/api/reports/sales', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return reports.salesReport(db, q.from || null, q.to || null);
    });

  // End of day (27 Oct 2026): any day, on screen and as a PDF in a new tab.
  app.get('/api/reports/end-of-day', { preHandler: allow('admin', 'user') },
    async (req) => endofday.endOfDay(db, String((req.query as { day?: string }).day ?? '')));
  app.get('/api/reports/end-of-day.pdf', { preHandler: allow('admin', 'user') },
    async (req, reply) => {
      const doc = await endofday.renderEndOfDayPdf(db, String((req.query as { day?: string }).day ?? ''));
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${doc.filename}"`)
        .send(doc.pdf);
    });

  app.get('/api/reports/rounds', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return reports.roundsReport(db, q.from || null, q.to || null);
    });

  app.get('/api/reports/margin', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return reports.marginReport(db, q.from || null, q.to || null);
    });

  // Production and Purchasing reports (13 Nov 2026).
  app.get('/api/reports/production', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string; by?: string };
      const by = q.by === 'week' || q.by === 'month' ? q.by : 'day';
      return opsreports.productionReport(db, q.from || null, q.to || null, by);
    });

  app.get('/api/reports/purchasing', { preHandler: allow('admin', 'user') },
    async (req) => {
      const q = req.query as { from?: string; to?: string };
      return opsreports.purchasingReport(db, q.from || null, q.to || null);
    });

  app.get('/api/reports/material-costs', { preHandler: allow('admin', 'user') },
    async (req) => inventory.materialCostReport(db, (req.query as { id?: string }).id));

  // The opening screen, in one call rather than six.
  app.get('/api/dashboard', { preHandler: allow('admin', 'user') },
    async () => reports.dashboard(db));

  // The aged schedule behind the dashboard's Money owed figures (27 Oct 2026).
  // As at any day (10 Dec 2026): ?asAt=yyyy-mm-dd, today when left out.
  app.get('/api/reports/aging', { preHandler: allow('admin', 'user') },
    async (req) => reports.agingSchedule(db, (req.query as { asAt?: string }).asAt || null));
  app.get('/api/reports/aging.pdf', { preHandler: allow('admin', 'user') },
    async (req, reply) => {
      const q = req.query as { asAt?: string; age?: string };
      const age = (['current', 'd30', 'd60', 'd90', 'd91'] as const).find((a) => a === q.age) ?? 'all';
      const doc = await renderAgingPdf(db, q.asAt || null, age);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `inline; filename="${doc.filename}"`)
        .send(doc.pdf);
    });

  app.get('/api/reports/receivables', { preHandler: allow('admin', 'user') },
    async () => reports.receivablesSummary(db));

  app.get('/api/reports/reorder', { preHandler: allow('admin', 'user') },
    async () => reports.reorderReport(db));

  // Close a gap the report above found: record bottles that went out on a
  // delivery where nobody wrote them down. Works on a settled round, which
  // almost nothing else does - the lock there guards money, and a returnable
  // bottle is not money.
  app.post('/api/stops/:id/bottles-correction', { preHandler: allow('admin') },
    async (req) => {
      const body = req.body as { delivered: number; reason: string };
      return bottles.correctStopBottles(db, actorOf(req), (req.params as { id: string }).id,
        { delivered: Number(body.delivered), reason: body.reason });
    });

  // Deliveries that carried returnable bottles but recorded fewer going out
  // than the order held. Read-only: it reports the gap, it does not close it.
  app.get('/api/reports/bottles-not-recorded', { preHandler: allow('admin', 'user') },
    async () => reports.bottlesNotRecorded(db));

  app.get('/api/reports/bottle-pool', { preHandler: allow('admin', 'user') },
    async () => reports.bottlePoolReport(db));

  registerRevisionRoutes(app as never, db, { allow: allow as never, actorOf, assertOwnCustomer });
  registerBatchRoutes(app as never, db, { allow: allow as never, actorOf });
  registerFeedbackRoutes(app as never, db, { allow: allow as never, actorOf });
  registerOctoberRoutes(app as never, db, { allow: allow as never, actorOf });
  registerTruckRoutes(app as never, db, { allow: allow as never, actorOf });
  registerBrandRoutes(app as never, db, { allow: allow as never, actorOf });
  registerWebsiteRoutes(app as never, db, { allow: allow as never, actorOf });
  registerLocationRoutes(app as never, db, { allow: allow as never, actorOf });
  registerGoLiveRoutes(app as never, db, { allow: allow as never, actorOf });
  registerPaymentFixRoutes(app as never, db, { allow: allow as never, actorOf });
  registerSendScreenRoutes(app as never, db, { allow: allow as never, actorOf });
  registerPortalInviteRoutes(app as never, db, { allow: allow as never, actorOf });

  return app;
}

if (import.meta.filename === process.argv[1]) {
  const db = await createDb();
  await migrate(db, { quiet: true });

  // First run on a fresh machine: load the starting data so the app is
  // usable immediately. seed() is idempotent and skips once data exists.
  const { seed } = await import('./db/seed.ts');
  await seed(db, { quiet: true });

  /**
   * Raise standing orders that have come due.
   *
   * Runs at startup and then once an hour. This app is opened and closed like
   * a desktop program rather than left running on a server, so waiting for a
   * nightly moment would mean a machine that is off overnight never generates
   * anything. Opening it is the reliable trigger; the timer covers a machine
   * left on for days.
   *
   * The work is idempotent - a unique index makes a duplicate occurrence
   * impossible - so running it often costs nothing and missing a run only
   * delays, never loses.
   */
  // Work the system does on its own still has to be attributable, and the
  // audit log's user_id is a real foreign key. So it gets its own account
  // rather than borrowing a person's - nobody should appear in the log
  // raising orders at 3am. It cannot be signed into: the password hash is
  // deliberately not a valid one.
  const systemUser = await db.one<{ id: string }>(
    `INSERT INTO users (email, name, password_hash, role, active)
     VALUES ('system@alkavida.local', 'Alka Vida (automatic)', 'x-not-a-login', 'admin', false)
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const generator: Actor = {
    id: systemUser.id, name: 'Alka Vida (automatic)', role: 'admin',
  };
  const runStandingOrders = async (why: string) => {
    try {
      const { generateDueOrders } = await import('./services/recurring.ts');
      const r = await generateDueOrders(db, generator);
      if (r.created.length) {
        console.log(`  ${r.created.length} standing order(s) raised (${why}).`);
      }
      if (r.skipped.length) {
        console.log(
          `  ${r.skipped.length} standing order date(s) were too far past to raise. ` +
          `See Standing orders for which.`,
        );
      }
      for (const p of r.problems) {
        console.log(`  Standing order for ${p.customerName} needs attention: ${p.reason}`);
      }
    } catch (err) {
      // Never let this stop the app starting - the office can still work,
      // and the button on the Standing orders screen retries it.
      console.error(`  Could not raise standing orders: ${(err as Error).message}`);
    }
  };

  /**
   * Weekly/monthly invoices for periods that have closed, then (when switched
   * on under Settings > Automatic emails) statements and payment reminders.
   * Same pattern as standing orders: on startup, then hourly, idempotent.
   */
  const runAutomatic = async (why: string) => {
    try {
      const r = await paperwork.runAutomation(db, generator);
      // Messages to customers still waiting for today's allowance.
      const queued = await messaging.sendQueuedMessages(db).catch(() => ({ sentNow: 0 }));
      if (queued.sentNow) console.log(`  ${queued.sentNow} queued customer message(s) sent (${why}).`);
      const bits = [
        r.cycleInvoices ? `${r.cycleInvoices} weekly/monthly invoice(s) raised` : '',
        r.statements ? `${r.statements} statement(s) emailed` : '',
        r.reminders ? `${r.reminders} payment reminder(s) emailed` : '',
      ].filter(Boolean);
      if (bits.length) console.log(`  ${bits.join(', ')} (${why}).`);
      for (const p of r.problems) console.log(`  Automatic email problem: ${p}`);
    } catch (err) {
      console.error(`  Automatic invoicing/emails did not run: ${(err as Error).message}`);
    }
  };

  await runStandingOrders('on startup');
  // Push notifications and decision emails to staff (15 Oct 2026).
  startAlerts(db);
  await runAutomatic('on startup');
  const timer = setInterval(() => {
    void runStandingOrders('hourly check').then(() => runAutomatic('hourly check'));
  }, 60 * 60 * 1000);
  timer.unref();

  // Invitations to customers go out at the minute the office chose (30 Nov 2026).
  const inviteTimer = setInterval(() => {
    void sendDueInvites(db).then((r) => {
      if (r.sent || r.failed) console.log(`  Portal invitations: ${r.sent} sent, ${r.failed} could not be sent.`);
    }).catch((err) => console.error(`  Portal invitations did not run: ${(err as Error).message}`));
  }, 60 * 1000);
  inviteTimer.unref();

  const app = await buildServer(db);
  const port = Number(process.env.PORT ?? 3001);

  try {
    await app.listen({ port, host: '0.0.0.0' });
  } catch (err) {
    // Almost always means Alka Vida is already open in another window.
    // A Node stack trace is no help to the person reading this, so say
    // plainly what happened and what to do.
    if ((err as { code?: string }).code === 'EADDRINUSE') {
      console.log('');
      console.log('  Alka Vida is already running in another window.');
      console.log('');
      console.log(`  Open  http://localhost:${port}  to use it.`);
      console.log('');
      console.log('  If you want to restart it, close the other Alka Vida');
      console.log('  window first, then open Alka Vida again.');
      console.log('');
      process.exit(0);
    }
    throw err;
  }

  console.log('');
  console.log('  Alka Vida is running.');
  console.log(`  Open  http://localhost:${port}`);
  console.log('');
  console.log('  Sign in with:');
  console.log('    admin@alkavida.jm      / admin1234    (administrator)');
  console.log('    office@alkavida.jm     / office1234   (office staff)');
  console.log('    driver@alkavida.jm     / driver1234   (delivery driver)');
  console.log('    ap@bluemountain.jm     / portal1234   (customer portal)');
  console.log('');
  console.log('  Close this window to stop Alka Vida.');
  console.log('');
}
