# Gohar's Organics

Full-stack skincare e-commerce storefront with customer accounts, dynamic product & category catalog, cart, Cash on Delivery (COD) checkout, order history, public shipment tracking, persistent product reviews, and an administrator control panel.

## Tech Stack

- **Frontend:** React 19, Vite, Tailwind CSS, TypeScript
- **Backend:** Express.js (Node.js / TypeScript)
- **Database:** MongoDB (Mongoose) with local JSON development fallback

## Setup & Local Development

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env` and fill in your values (never commit `.env`).

   ```bash
   cp .env.example .env
   ```

   In development, `ADMIN_EMAIL` and `ADMIN_PASSWORD` may be omitted; the server creates a development-only administrator account using `admin-dev@goharsorganics.local` and `DevAdmin!Password2026`. Set real credentials for MongoDB-backed development and always set both values plus `JWT_SECRET` in production.

3. **Start the full-stack development server**

   Both commands start the Express API and Vite middleware on `PORT` (default `3000`):

   ```bash
   npm run dev
   # or
   npm run server
   ```

4. **Check types, build, and run tests**

   ```bash
   npm run lint
   npm run build
   npm test
   ```

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `MONGODB_URI` | Required in production | MongoDB connection string. Left blank in development to use local JSON storage. |
| `JWT_SECRET` | Recommended (min 16 chars) | Secret used to sign JWT auth tokens. If omitted/short in dev, a persisted secret is generated in `data/.jwt_secret`. |
| `ADMIN_EMAIL` | Required | Store owner administrator email address. |
| `ADMIN_PASSWORD` | Required | Store owner password (12+ chars with uppercase, lowercase, number, and symbol). |
| `NODE_ENV` | Optional (`development` / `production`) | Controls DB fallback behavior and Vite dev middleware vs static `dist/` serving. |
| `PORT` | Optional (default `3000`) | HTTP port for the Express server. |

Additional optional integrations in `.env.example`: `APP_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `BUSINESS_EMAIL`.

## Database Behavior (Production vs Development)

- **Production (`NODE_ENV=production`):** `MONGODB_URI` is mandatory and MongoDB must connect at startup. If MongoDB is missing or unreachable, the server exits immediately and refuses to fall back to local JSON.
- **Development:** If `MONGODB_URI` is unset or unreachable, the server logs a warning and uses `data/local_db.json` (gitignored). If `data/local_db.json` is unreadable or corrupted, the server errors instead of wiping data.

## Image Uploads

- Admins can upload product images (`JPG`, `PNG`, or `WebP`, max `2MB`) via `POST /api/upload-image` or paste an external image URL / relative path in the product form.
- Uploaded files are stored under `public/uploads/` with unique filenames and served at `/uploads/<filename>` in both development and production.
- **Deployment note:** `public/uploads/` is ignored in Git. If deploying to a host with ephemeral local storage, mount a persistent volume at `public/uploads` (or `UPLOADS_DIR`) or replace local disk storage with object storage (e.g., S3 / Cloudinary).

## Admin Login Flow

1. Configure `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` in `.env` (or deployment secrets) before starting the server.
2. On startup, the server provisions or synchronizes that administrator account. Public `/api/auth/signup` only creates `customer` accounts.
3. Click **Staff Login** in the footer (or open Sign In and switch to the **Admin / Seller** tab) and authenticate with your admin credentials to access the Management Dashboard.

## Deployment Notes

1. Run `npm run build` to compile the Vite frontend (`dist/`) and bundle the Express server (`dist/server.cjs`).
2. Set `NODE_ENV=production`, `MONGODB_URI`, a strong `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in your hosting environment.
3. Start the production server with `npm start`.
4. Verify health with `GET /api/health`.
5. If this project was ever deployed previously with default credentials, change `ADMIN_PASSWORD`, rotate `JWT_SECRET`, and verify `data/local_db.json` is not present in Git history.
