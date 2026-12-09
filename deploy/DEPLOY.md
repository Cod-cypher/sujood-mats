# Deploying Sujood (single server on Ubuntu)

Everything runs on your Ubuntu box (`167.233.120.70`) behind Nginx:

```
Browser ──HTTPS──> sujoodmats.com ──> Nginx (TLS via certbot) ──> Express :3001
                                                                     │
                                          serves the built frontend (dist/)
                                          AND the /api/* routes  ──> PostgreSQL
```

Frontend and API share one origin, so there's no CORS, no separate API URL, and
one deploy. The Express server serves the built frontend in production mode.

---

## 1. DNS (at your domain registrar)

| Type | Name  | Value            |
| ---- | ----- | ---------------- |
| A    | `@`   | `167.233.120.70` |
| A    | `www` | `167.233.120.70` |

Check propagation: `dig sujoodmats.com +short` should return `167.233.120.70`.
Do this first — certbot can't issue an HTTPS certificate until DNS points at the server.

---

## 2. Install Node.js 20

SSH into the server as a sudo user. (Nginx is already installed on your box.)

```bash
# Node.js 20 + git
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git

# certbot for Let's Encrypt (nginx plugin)
sudo apt-get install -y certbot python3-certbot-nginx
```

---

## 3. Get the code

```bash
sudo adduser --system --group sujood
sudo mkdir -p /opt/sujood-mats
sudo chown sujood:sujood /opt/sujood-mats

sudo -u sujood git clone https://github.com/Cod-cypher/sujood-mats.git /opt/sujood-mats
cd /opt/sujood-mats
```

---

## 4. Create the server `.env`

```bash
sudo -u sujood tee /opt/sujood-mats/.env >/dev/null <<'EOF'
DATABASE_URL="postgresql://myappuser:strongpassword@localhost:5432/myappdb?schema=public"
PORT=3001
EOF
```

- `PORT=3001` because port 3000 is already used by another app on this server.
  Nginx proxies to this same port (see `deploy/nginx-sujood.conf`) — keep them in sync.
- The DB is on the same box, so `localhost` works.
- `CORS_ORIGIN` is **not needed** here (same origin). Leave it out.
- Add `GEMINI_API_KEY="..."` if you want the AI advisor live; otherwise it runs in
  offline fallback mode.
- **Order emails:** add `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SALES_EMAIL` and
  `SALES_PASSWORD` (see `.env.example`). The customer gets a confirmation (or, for an
  invoice order, a note that an invoice will follow) and sales is notified (cc set by
  `ORDER_NOTIFY_CC`). Without these, orders are still saved but **nobody is emailed**, so
  check `pm2 logs sujood` for `[mailer]` lines after the first deploy: every send is logged.
- **Taking payment:** see [Payments](#payments-stripe-and-paypal) below. Until payment keys
  are added, checkout takes orders by invoice only.
- **Viewing orders:** set `ADMIN_TOKEN` to a long random string (`openssl rand -hex 32`).
  `/api/orders` and `/api/analytics/*` return 404 without
  `Authorization: Bearer <ADMIN_TOKEN>`, because they contain customer data. Example:
  `curl -H "Authorization: Bearer $TOKEN" https://sujoodmats.com/api/orders`

---

## Payments (Stripe and PayPal)

Card payment (Stripe) and PayPal each switch on when their keys are in the server `.env`.
With neither set, checkout falls back to ordering by invoice.

**Use LIVE keys on the server, never test or sandbox keys.** With test keys the public site
would accept Stripe's published test card numbers and mark those orders as paid, without any
money moving.

```bash
# Stripe: https://dashboard.stripe.com/apikeys (with "Test mode" switched OFF)
STRIPE_SECRET_KEY="sk_live_..."
STRIPE_PUBLISHABLE_KEY="pk_live_..."
STRIPE_WEBHOOK_SECRET="whsec_..."      # see step 2 below

# PayPal: https://developer.paypal.com/dashboard/applications/live (a LIVE app)
PAYPAL_CLIENT_ID="..."
PAYPAL_SECRET_KEY="..."
PAYPAL_BASE_URL="https://api-m.paypal.com"
```

Then, once, in the Stripe dashboard:

1. **Payment method domains** (Settings -> Payment methods -> Payment method domains): add
   `sujoodmats.com` and `www.sujoodmats.com`. Apple Pay and Google Pay only appear in the
   card form on registered domains.
2. **Webhook** (Developers -> Webhooks -> Add endpoint): URL
   `https://sujoodmats.com/api/payments/stripe/webhook`, events `payment_intent.succeeded`
   and `payment_intent.processing`. Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.
   This marks an order paid even if the buyer's browser closes the moment the card goes
   through.

After changing `.env`, run `pm2 restart sujood`. To confirm what the site is using:

```bash
curl -s https://sujoodmats.com/api/payments/config
# expect "test":false for stripe and "sandbox":false for paypal
```

No database migration is needed for payments.

---

## 5. Install, migrate, build

```bash
cd /opt/sujood-mats
sudo -u sujood npm ci
sudo -u sujood npm run db:deploy   # applies Prisma migrations to Postgres
sudo -u sujood npm run build       # builds frontend + server into dist/
```

Quick local check that the app boots and serves both:

```bash
sudo -u sujood env PORT=3001 NODE_ENV=production node dist/server.cjs &
curl -s http://127.0.0.1:3001/api/health          # -> {"status":"healthy",...}
curl -s http://127.0.0.1:3001/ | grep '<title>'   # -> the page title
curl -sI http://127.0.0.1:3001/guides/ | head -1  # -> HTTP/1.1 200 (server-rendered SEO page)
curl -sI http://127.0.0.1:3001/nope/ | head -1    # -> HTTP/1.1 404
kill %1
```

The build writes `dist/client/` (browser assets), `dist/ssr/entry-server.cjs` (homepage
server render) and `dist/server.cjs`. Guide and product pages live in `src/seo/` and are
rendered by Express on request; `/sitemap.xml` is generated from the same list.

---

## 6. Run it with PM2 (keeps it alive, restarts on boot)

Install PM2 once, globally:

```bash
sudo npm install -g pm2
```

Start the app from the repo root (the `ecosystem.config.cjs` sets `NODE_ENV=production`
and `PORT=3001`):

```bash
cd /opt/sujood-mats
pm2 start ecosystem.config.cjs
pm2 status                 # the "sujood" app should show "online"
pm2 logs sujood            # live logs (Ctrl-C to stop watching)
```

Make it survive reboots:

```bash
pm2 save                   # remember the current process list
pm2 startup                # prints a `sudo env ... systemctl enable ...` line
# copy/paste and run that exact line, then:
pm2 save
```

Handy PM2 commands: `pm2 restart sujood`, `pm2 stop sujood`, `pm2 logs sujood`,
`pm2 monit`. Run PM2 as the same user each time (e.g. whoever you're logged in as).

---

## 7. Put Nginx in front (HTTPS)

Add the app's server block and enable it:

```bash
sudo cp deploy/nginx-sujood.conf /etc/nginx/sites-available/sujoodmats.conf
sudo ln -s /etc/nginx/sites-available/sujoodmats.conf /etc/nginx/sites-enabled/
sudo nginx -t                         # test config — must say "syntax is ok"
sudo systemctl reload nginx
```

Now the site is reachable on HTTP. Get a Let's Encrypt certificate — certbot edits the
nginx config to add HTTPS, sets up the HTTP→HTTPS redirect, and auto-renews:

```bash
sudo certbot --nginx -d sujoodmats.com -d www.sujoodmats.com
```

- When asked, choose to **redirect HTTP to HTTPS**.
- Renewal is automatic (a systemd timer runs `certbot renew`). Test it with
  `sudo certbot renew --dry-run`.

Then from your laptop:

```bash
curl https://sujoodmats.com/api/health
```

Open **https://sujoodmats.com** in a browser — the store loads and works, all on HTTPS.

---

## 8. Firewall (recommended)

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80
sudo ufw allow 443
sudo ufw enable
```

Port 3001 stays internal (only Nginx talks to it). Postgres (5432) connects over
localhost, so it doesn't need to be exposed publicly.

---

## Redeploying later

```bash
cd /opt/sujood-mats
git pull
npm ci
npm run db:deploy      # only does something if migrations changed
npm run build
pm2 restart sujood
```

---

## SEO page pipeline (optional)

Once a day the server checks whether a page should be written or improved, and opens a
pull request when one should. You read it and merge it; within 15 minutes the server
deploys it. Nothing reaches the site without your merge.

It is a daily check, not a daily page. Each run may do up to three things:

1. **A new page** ("New page: …", label `new-page`): when a topic from the backlog has
   enough demand and no existing page already answers it. At most 3 in any 7 days.
2. **A refresh of an existing page** ("Refresh: …", label `refresh`): the guide with the
   most search demand it is not meeting. At most 1 in any 7 days; not the same page
   again for 90 days.
3. **A performance review** (weekly; "Proposal: …", label `proposal`): reads each
   generated page's Search Console numbers and proposes a merge, a noindex or a new
   title where the numbers call for it.

The stages of a new page: topic selection, writing, structural checks, quality
evaluator, pull request.

### One-time setup

```bash
# 1. GitHub CLI, logged in with a fine-grained token for this repo only
#    (Contents: read and write, Pull requests: read and write, Issues: read and write).
sudo apt install -y gh
gh auth login            # paste the token when asked
gh auth setup-git        # lets git push with the same token

# 2. A second clone, used only by the pipeline.
git clone https://github.com/Cod-cypher/sujood-mats.git /opt/sujood-seo-bot
cd /opt/sujood-seo-bot && npm ci

# 3. The Claude API key. Only the pipeline reads it.
echo 'ANTHROPIC_API_KEY="sk-ant-..."' > /opt/sujood-seo-bot/.env
chmod 600 /opt/sujood-seo-bot/.env

# 4. The Google service account key for Search Console, as gsc-key.json (mode 600).
#    Add the account's email in Search Console under Settings > Users and permissions
#    with "Restricted" access.

# 5. Try it once by hand.
bash /opt/sujood-seo-bot/scripts/seo-daily/run.sh
```

Then add both jobs with `crontab -e`. Cron has a minimal `PATH`, so set it to wherever
`node`, `npm`, `pm2` and `gh` live:

```cron
PATH=/usr/local/bin:/usr/bin:/bin
0 6 * * *    bash /opt/sujood-seo-bot/scripts/seo-daily/run.sh >> /var/log/sujood-seo-daily.log 2>&1
*/15 * * * * bash /opt/sujood-mats/deploy/auto-deploy.sh >> /var/log/sujood-auto-deploy.log 2>&1
```

`deploy/auto-deploy.sh` deploys the live checkout whenever `main` on GitHub has moved.
**This applies to every push to `main`, not only merged pages.**

### Where things are

| What | Where |
|---|---|
| Every threshold | `scripts/seo-daily/config.json` |
| Banned phrases | `scripts/seo-daily/banned-claims.json` |
| Competitor sites | `scripts/seo-daily/competitors.json` |
| Optional topics of your own, one per line | `seo/manual-topics.txt` |
| Pages marked for a refresh by hand | `scripts/seo-daily/refresh-candidates.json` |
| A generated or refreshed page | `src/seo/generated/<slug>.json` |
| Addresses of merged pages | `src/seo/redirects.json` |
| Backlog, rejected topics, refresh log, review reports | the `seo-state` branch on GitHub |
| Run log on the server | `/var/log/sujood-seo-daily.log` |

### Day to day

- **Review a pull request:** read the report in its description, then merge or close.
  Closing is a rejection. A closed new-page topic is rejected for good and never written
  again. A closed refresh counts like a completed one: that page is not proposed again
  for 90 days from the day you closed it (`refresh.cooldownDays`), then it is due again.
  The record is `declined.json` on the `seo-state` branch; delete an entry there to
  allow a retry sooner.
- **Pause:** if the performance review opens an issue labelled `seo-paused`, nothing is
  written until you close it.
- **Remove a generated page:** delete its JSON file. For a refreshed page this brings
  the earlier hand-written version back.
- **Commands** (run in the pipeline's clone): `npm run seo:topics -- --dry-run` shows the
  backlog; `npm run seo:generate -- --dry-run` writes a page without saving it;
  `npm run seo:refresh -- --dry-run --page /path/` tries a refresh;
  `npm run seo:review -- --dry-run` shows the performance review;
  `npm run seo:score -- /path/` scores a live page; `npm run seo:calibrate` re-tests the
  quality gate; `npm test` runs the tests.

### The rules the pipeline follows

**Enforced by code.** A page that fails is rewritten once or not published.

*Topic*
- Comes from Search Console queries with no dedicated page (at least 5 impressions in 90
  days), then autocomplete suggestions (from at least 2 seed phrases), then competitor
  topics; an entry in `seo/manual-topics.txt` goes first.
- Excluded from every source: commercial queries; requests for a religious ruling;
  medical questions; mosque, institution and space-planning topics (prayer rooms and
  halls, rows, capacity, layout); topics that depend on figures the shop does not have
  (statistics, market data, history and dates, regulations); anything not about Muslim
  prayer mats.
- A topic whose pull request you closed, or that failed the quality gate twice, is
  never tried again.
- A query one of our URLs already ranks in the top 7 for is covered; a query whose
  dedicated page ranks lower becomes a refresh candidate, not a new page.
- Rejected when an existing page already answers the same question (intent similarity
  of 70 or more out of 100; judged three times when the first score is within 15 points).

*Structure*
- Title 30 to 60 characters; meta description 120 to 160; both unique across the site.
- 350 to 1,600 words in at least 2 sections; 0 to 5 FAQs in plain text.
- At least 2 internal links, all to real pages; 2 to 5 related pages.
- At most 2 link sentences added to older pages, one per page, each in a real section.
  Only guides receive them: never the homepage, a product page, a shop page or
  `/prayer-rugs/`.
- Headings must not nearly repeat those of the last 10 generated pages.

*Facts*
- Prices are placeholders filled from the catalogue at build time; an amount typed into
  the text must match the product named in the same paragraph.
- Every product link, price and photograph must belong to a listed catalogue ID.
- Banned phrases: reviews and ratings, certifications, discounts, delivery and shipping
  promises, unless the catalogue states them; medical claims and religious rulings always.
- Images: at most 3; a product photograph only in a section that discusses that product;
  diagrams only the two drawn by code from catalogue numbers.

*Quality gate* (a second model, with fresh context, scores the page three times; the
median decides)
- Total at least 80 of 100; Accuracy at least 16 of 20; Product accuracy at least 12 of
  15; Originality at least 8 of 15; Relevance at least 6 of 10; no invented fact.
- A refresh must also score at least as high as the page it replaces.

*Refresh*
- Every product gallery, boxed call-out and button of the hand-written page is carried
  over unchanged, each exactly once. They are copied from the hand-written file; the
  writer can place them but not alter them.
- The heading and the card text never change. The title and meta description stay as
  they are unless the writer gives a reason; the report then shows both versions and
  the reason.

*Re-checked on published pages* on every pull request and before every run: prices,
catalogue IDs, banned claims, internal links and related pages.

**Asked of the writer, and judged by the evaluator, but not measured by a check**
- Answer the question in the first lines; length follows the question.
- Plain sentences, no filler; FAQs only for real follow-up questions.
- Each link belongs to the sentence it sits in.
- No testimony about what customers or parents say; no unsupported statistics.
- No medical promises; no religious rulings (say that views differ and to ask a scholar).
- Mention our own mats only where they fit the topic.
- No image unless it helps.

**Done by the page template for every page**
- Canonical URL, robots tag, Open Graph and Twitter tags.
- Structured data: Organization, breadcrumbs, Article, and FAQPage only when there are FAQs.
- One `h1`; sections as `h2`; text escaped, so nothing the model writes reaches a page as HTML.
- Entry in `/sitemap.xml` and `/llms.txt` (not for a noindex page); a card on `/guides/`.
- Responsive, lazy-loaded product photographs with set dimensions and catalogue alt text.

**Not done**
- No search volume numbers: Keyword Planner is not connected. Search Console gives
  impressions for queries the site already appears for; autocomplete and competitor
  topics show that something is searched, not how much.
- No "People Also Ask" data.
- No fact-checking against outside sources: the evaluator lists unsupported claims and
  statements about religious practice or health for you to read.
- No images other than catalogue photographs and the two diagrams.
- No automatic change to a published page: every edit, merge, noindex or deletion is a
  pull request for you to merge.
- Hand-written pages are reviewed for performance only through the backlog's update
  candidates; the weekly review reads generated pages.

---

## Troubleshooting

- **Certificate not issued / site not HTTPS:** DNS for `sujoodmats.com` must resolve to
  `167.233.120.70` before certbot can issue a cert. Re-run `sudo certbot --nginx -d sujoodmats.com -d www.sujoodmats.com`
  and read its output. Also make sure ports 80/443 are open in the firewall.
- **502 Bad Gateway from Nginx:** the app isn't running on :3001, or the `proxy_pass` port
  in the nginx config doesn't match `PORT` in `.env`. Check `pm2 status` and `pm2 logs sujood`,
  and `sudo tail -f /var/log/nginx/error.log`.
- **App won't start / DB errors:** verify `DATABASE_URL` in `/opt/sujood-mats/.env` and that
  Postgres is running (`sudo systemctl status postgresql`). Re-run `npm run db:deploy`.
  See the crash reason with `pm2 logs sujood --err`.
- **Changed code but site looks the same:** you need to rebuild (`npm run build`) and
  `pm2 restart sujood`. The frontend is a static bundle baked at build time.

---

## Notes

- **Want a CDN / GitHub Pages later?** You can move the frontend off the server without
  touching the backend: build with `VITE_API_URL=https://api.sujoodmats.com`, set
  `CORS_ORIGIN` in the server `.env`, and serve the API from an `api.` subdomain. The code
  already supports that split; this single-origin setup is just the simpler default.
