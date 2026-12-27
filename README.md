# Caterza — Server

Caterza is a full-stack catering marketplace that connects customers with catering managers and platform admins. This repository contains the **Express 5 + MongoDB REST API** for Caterza: authentication and JWT/JWKS authorization, public catalog, customer/manager/admin workflows, AI-supporting catalog data, ImgBB image uploads, analytics aggregation pipelines, and Stripe Checkout with webhook processing.

The Next.js frontend lives in the separate [caterza-client](https://github.com/irfanhossaintanjid/caterza-client) repository.

## Live Links

| Resource | URL |
| --- | --- |
| Live API | https://caterza-server.vercel.app |
| Health check | https://caterza-server.vercel.app/api/health |
| Live client | https://caterza-client.vercel.app |
| Server GitHub repository | https://github.com/irfanhossaintanjid/caterza-server |
| Client GitHub repository | https://github.com/irfanhossaintanjid/caterza-client |

## Key Features

### Authentication & Authorization
- **Better Auth** with email/password and Google OAuth (`/api/auth/*`).
- Role-safe accounts: every new email or Google account is created as `customer`; `role` is not client-editable (`input: false`). Managers are promoted/created by admins.
- Session cookies configured for cross-origin production use (`SameSite=None; Secure`).
- Better Auth JWT plugin with a JWKS endpoint; protected API routes verify Bearer tokens with `jose`, resolve the live user from MongoDB, and enforce roles through `verifyCustomer`, `verifyManager`, and `verifyAdmin`.

### Public Marketplace
- `GET /api/packages` — active packages with search, category, price range, availability, sort, and pagination.
- `GET /api/packages/:id` — enriched public package details including category, manager summary, menu items, and verified review summary.
- `GET /api/categories` — active categories with package counts.
- `GET /api/reviews/featured` — featured reviews computed dynamically from verified paid completed bookings.

### Customer APIs (`/api/customer`, customer JWT required)
- Dashboard summary, booking list/details/cancel, booking creation with idempotency key and immutable `packageSnapshot`.
- Stripe payment initialization/verification (full payment after a booking is completed and marked delivered).
- Payment history, profile view/update, review list/create (only for completed + paid bookings), and in-app notifications with mark-as-read.

### Manager APIs (`/api/manager`, manager JWT required)
- Dashboard metrics, booking requests, booking status transitions (accept/reject/preparation/in-progress/completed/cancelled), events, payments/revenue, and business profile.
- Package management: create, update, visibility toggle, delete guards, and package image upload.

### Admin APIs (`/api/admin`, admin JWT required)
- Dashboard overview, category management, package management (including update/delete safeguards for packages referenced by bookings), manager and customer management, booking oversight/report review, and transaction history.
- Uses MongoDB aggregation pipelines for dashboard summaries, revenue/booking analytics, and transaction reporting.

### Integrations & Platform
- **Stripe Checkout:** server-created Checkout Sessions, amount/booking validation, signature-verified webhook endpoint (`POST /api/webhooks/stripe`) for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `checkout.session.async_payment_failed`, and `charge.refunded`, plus in-app payment notifications.
- **ImgBB uploads:** profile, package, and manager business images with Multer memory storage and file size/type checks.
- **MongoDB indexes:** startup index initialization for unique/safety constraints, including one successful payment per booking and unique reviews per booking.
- **Vercel-ready:** `server.js` exports the Express app and skips `app.listen()` on Vercel; `vercel.json` routes all requests to `server.js`.

## API Overview

| Area | Base path | Auth |
| --- | --- | --- |
| Health | `/api/health` | Public |
| Authentication | `/api/auth/*` | Public / session cookie |
| Catalog & categories | `/api/packages`, `/api/packages/:id`, `/api/categories` | Public |
| Featured reviews | `/api/reviews/featured` | Public |
| Uploads | `/api/uploads/profile-image`, `/api/uploads/package-image`, `/api/uploads/manager-profile-image` | Scoped by route rules |
| Customer | `/api/customer/*` | Customer Bearer JWT |
| Manager | `/api/manager/*` | Manager Bearer JWT |
| Admin | `/api/admin/*` | Admin Bearer JWT |
| Stripe webhook | `/api/webhooks/stripe` | Stripe signature (`STRIPE_WEBHOOK_SECRET`) |

## Tech Stack & npm Packages Used

Core stack: Node.js (ES modules), Express 5, MongoDB, Better Auth, Stripe REST API, ImgBB REST API, Vercel serverless functions.

### Dependencies

| Package | Purpose |
| --- | --- |
| `express` | HTTP server and routing |
| `cors` | Cross-origin requests from the client origin with credentials |
| `dotenv` | Loads environment variables from `.env` locally |
| `mongodb` | Official MongoDB driver, indexes, and aggregation pipelines |
| `better-auth` | Authentication (email/password, Google OAuth, JWT/JWKS plugin) |
| `@better-auth/mongo-adapter` | Better Auth MongoDB adapter |
| `jose` | Verification of Better Auth JWTs against remote JWKS |
| `multer` | Multipart image upload handling in memory |

Stripe and ImgBB are integrated with native `fetch` (no extra SDK dependency).

### Dev Dependencies

| Package | Purpose |
| --- | --- |
| `nodemon` | Auto-restart development server |
| `eslint`, `@eslint/js`, `globals` | Linting |

## Project Structure

```text
server.js                 Local HTTP server bootstrap + Vercel default export
vercel.json               Vercel build/routing configuration for server.js
src/
  app.js                  Express app: CORS, health, database middleware, routes, error handler
  config/
    env.js                Validated environment configuration
    db.js                 MongoDB connection lifecycle
    collections.js        Collection name mapping
    auth.js               Better Auth configuration (email/password, Google, JWT/JWKS)
    indexes.js            MongoDB index definitions and initialization
  middleware/
    databaseMiddleware.js Ensures DB/Auth/Indexes are initialized per cold start
    auth.js               JWT/JWKS verification + role middleware (verifyAdmin/Manager/Customer)
  lib/
    stripe.js             Stripe Checkout, verification, finalization, webhook signatures
    notifications.js      Notification creation and dedupe helpers
    package-input.js      Package validation/shared helpers
    package-delete.js     Package deletion safeguards
    public-reviews.js     Dynamic featured/public review computation
    analytics-pipelines.js MongoDB aggregation pipelines for dashboards/transactions
  routes/
    catalog.js, public-reviews.js, admin-*.js, customer-*.js, manager-dashboard.js,
    stripe-webhook.js, uploads.js, admin-auth.js
```

## Getting Started

### Prerequisites

- Node.js 20 or newer
- npm
- A MongoDB database (MongoDB Atlas or local MongoDB)
- Optional: Google OAuth credentials (Google Cloud Console)
- Optional: Stripe account (test or live keys) and Stripe webhook secret
- Optional: ImgBB API key for image uploads

### 1. Install dependencies

```bash
git clone https://github.com/irfanhossaintanjid/caterza-server.git
cd caterza-server
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env` and fill in the values:

```bash
cp .env.example .env
```

| Variable | Required | Description | Local example | Production example |
| --- | --- | --- | --- | --- |
| `PORT` | No | Local server port (Vercel ignores it) | `8000` | `8000` |
| `NODE_ENV` | No | Runtime mode; use `production` on Vercel | `development` | `production` |
| `MONGODB_URI` | Yes | MongoDB connection string | `mongodb+srv://...` | same |
| `DB_NAME` | Yes | Database name | `caterza` | `caterza` |
| `CLIENT_URL` | Yes | Frontend origin allowed by CORS, Better Auth, and Stripe redirects (no trailing slash) | `http://localhost:3000` | `https://caterza-client.vercel.app` |
| `BETTER_AUTH_URL` | Yes | Public origin of this API server used for Better Auth callbacks/JWT issuer/audience | `http://localhost:8000` | `https://caterza-server.vercel.app` |
| `BETTER_AUTH_JWKS_URL` | No | Optional explicit JWKS URL; defaults to `${BETTER_AUTH_URL}/api/auth/jwks` | not set | not set |
| `BETTER_AUTH_SECRET` | Yes | Strong random secret shared by Better Auth/JWT signing | generated secret | generated secret |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth client ID | from Google Cloud | same |
| `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth client secret | from Google Cloud | same |
| `IMGBB_API_KEY` | Optional | ImgBB API key for image uploads | from ImgBB | same |
| `STRIPE_SECRET_KEY` | Optional | Stripe secret API key (test or live) | `sk_test_...` | `sk_test_...` or `sk_live_...` |
| `STRIPE_WEBHOOK_SECRET` | Required for webhooks | Signing secret of the Stripe webhook endpoint (`whsec_...`) | from Stripe CLI/webhook | from Stripe Dashboard webhook |
| `STRIPE_CURRENCY` | No | ISO currency code for Checkout; defaults to `bdt` | `bdt` | `bdt` |

> **Never commit `.env` or any real secret.** `.env` files are gitignored and excluded from Vercel CLI uploads via `.vercelignore`.

### 3. Google OAuth setup (Google Cloud Console)

In Google Cloud Console → **APIs & Services → Credentials → OAuth 2.0 Client ID (Web application)**, add these **Authorized redirect URIs**:

```text
http://localhost:8000/api/auth/callback/google
https://caterza-server.vercel.app/api/auth/callback/google
```

If you use a different local port or a preview deployment, add the matching `.../api/auth/callback/google` URI as well.

- The redirect URI is derived from `BETTER_AUTH_URL`. For local OAuth testing, set `BETTER_AUTH_URL=http://localhost:8000` in your local `.env`; for production it must be `https://caterza-server.vercel.app`.
- The client origin (`CLIENT_URL`) must be allowed by the backend CORS/trusted-origins configuration.

### 4. Stripe setup

1. Create a webhook endpoint in the Stripe Dashboard (or via the Stripe API) pointing to:

   ```text
   https://caterza-server.vercel.app/api/webhooks/stripe
   ```

   For local webhook forwarding, use the Stripe CLI, for example:

   ```bash
   stripe listen --forward-to localhost:8000/api/webhooks/stripe
   ```

2. Subscribe the endpoint to these events:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.expired`
   - `checkout.session.async_payment_failed`
   - `charge.refunded`

3. Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET` locally and in Vercel.
4. Keep `STRIPE_SECRET_KEY` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` in the same Stripe mode (test or live). The client uses Stripe-hosted Checkout, so only the server secret is required for payments.

### 5. Run locally

```bash
# development with auto-restart
npm run dev

# or production-style start
npm start
```

The API listens on `http://localhost:8000` by default. Check `GET http://localhost:8000/api/health` → `{"status":"ok"}`.

The first database request initializes MongoDB indexes and Better Auth automatically.

### 6. Bootstrapping the first admin

All public sign-ups are forced to the `customer` role. To create the initial admin:

1. Sign up normally (email or Google) or `POST /api/auth/sign-up/email` with `{ "name", "email", "password" }`.
2. In MongoDB, update the user's role once:

   ```js
   db.user.updateOne({ email: "admin@example.com" }, { $set: { role: "admin" } })
   ```

3. Sign in again through the client. Admin-created managers receive the `manager` role through the admin API only.

### 7. Available scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start with nodemon |
| `npm start` | Start with Node |
| `npm run lint` | Run ESLint |

## Production Deployment (Vercel)

The API is deployed as the Vercel project **caterza-server** using `vercel.json` (`@vercel/node` building `server.js`).

Set the following **Production** environment variables in Vercel:

| Variable | Production value |
| --- | --- |
| `NODE_ENV` | `production` (Vercel also sets this automatically; do not override with `development`) |
| `MONGODB_URI` | MongoDB Atlas connection string |
| `DB_NAME` | `caterza` |
| `CLIENT_URL` | `https://caterza-client.vercel.app` |
| `BETTER_AUTH_URL` | `https://caterza-server.vercel.app` |
| `BETTER_AUTH_SECRET` | strong random secret |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth credentials |
| `IMGBB_API_KEY` | ImgBB API key |
| `STRIPE_SECRET_KEY` | Stripe secret key (test or live) |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (`whsec_...`) |
| `STRIPE_CURRENCY` | `bdt` (optional, default is `bdt`) |
| `PORT` | `8000` (optional; serverless ignores it) |

> **Important:** `BETTER_AUTH_URL` must be the **server** URL (`https://caterza-server.vercel.app`), not the client URL. It controls the Better Auth base URL, OAuth callback URL, and JWT issuer/audience.

Deploy with the Vercel dashboard or CLI:

```bash
vercel --prod
```

After deployment, verify:
- `GET https://caterza-server.vercel.app/api/health` returns `200`.
- `GET /api/packages` returns active packages (DB connection + indexes initialized).
- CORS preflight from `https://caterza-client.vercel.app` returns `Access-Control-Allow-Origin` and credentials headers.
- Sign-up/sign-in/session and Bearer-protected role endpoints work against production.
- `POST /api/auth/sign-in/social` returns a Google authorization URL whose `redirect_uri` is `https://caterza-server.vercel.app/api/auth/callback/google`.
- Stripe Checkout initialization returns a Stripe Checkout URL and webhook events are accepted with a valid signature.

## Security Notes

- Role is never accepted from client sign-up payloads; the server assigns `customer` by default.
- Protected routes never trust client-supplied roles or user IDs; the live user is resolved from MongoDB after JWT verification.
- JWT Bearer tokens are short-lived (15 minutes) and domain/role checks are enforced server-side.
- Stripe webhooks are verified against `STRIPE_WEBHOOK_SECRET` using raw request bodies and timestamp tolerance.
- Packages referenced by bookings are protected from hard deletion; historical booking snapshots remain intact.
- Secrets are stored only in local `.env` files and Vercel environment variables, never in Git.
