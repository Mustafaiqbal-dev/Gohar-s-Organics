# Project Review: Gohar's Organics

**Review date:** 2026-12-04  
**Reviewer:** Copilot SDK in VS Code  
**Review type:** Source-code, security, architecture, tests, dependency, and operational review

## 1. Executive Summary

Gohar's Organics is a functional full-stack React/Express skincare storefront prototype. It already contains substantially more implementation than a typical mock storefront: accounts, Google OAuth, MongoDB/local JSON storage, product and category administration, inventory, orders, reviews, tracking codes, image uploads, newsletter, contact, and email integration.

The project is strongest as a feature-complete demonstration. It is not yet ready for production traffic because inventory writes, transactions, authentication lifecycle, email delivery, testing coverage, deployment operations, and operational security need to mature further.

### Current assessment

| Area | Assessment |
|---|---|
| Core storefront | Functional |
| TypeScript quality | Generally acceptable; many UI payloads remain `any` |
| API implementation | Useful but monolithic and not versioned |
| Database | MongoDB is available; local JSON is development-only |
| Inventory | Server-recomputed and partly protected, but not fully transactional |
| Authentication | JWT + admin/customer roles + Google OAuth |
| Testing | Good API baseline, weak frontend and end-to-end coverage |
| Production readiness | Not ready |
| Dependency status | Current npm audit reported zero known vulnerabilities during review |
| Documentation | Useful setup overview; missing `.env.example` verification and operational detail |

### Overall verdict

**Prototype/MVP quality: 7/10**  
**Production readiness: 4/10**

---

## 2. Project Inventory

### 2.1 Technology stack

- React 19
- React DOM 19
- TypeScript 5.8
- Vite 6
- Tailwind CSS 4
- Motion/animation package
- Lucide React icons
- Express 5
- Mongoose 9
- MongoDB
- Local JSON fallback database
- JWT authentication
- bcrypt password hashing
- Google OAuth authorization-code flow
- Multer image uploads
- Nodemailer
- Vitest
- Supertest
- esbuild
- dotenv
- CORS

### 2.2 Runtime scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Runs Express and Vite middleware with `tsx` |
| `npm run server` | Alias for the development server |
| `npm run build` | Builds the Vite frontend and bundles `server.ts` |
| `npm start` | Runs the bundled production server |
| `npm run clean` | Removes `dist` and `server.js` |
| `npm run lint` | Runs `tsc --noEmit` |
| `npm test` | Runs Vitest |

### 2.3 Frontend features

- Sticky desktop/mobile header
- Mobile navigation
- Store-wide search
- Home, shop, about/story, reviews, contact, order history, and admin views
- Featured and promotional products
- Category filters
- Skin-concern filters
- Favorites/wishlist stored in local storage
- Shopping cart stored in local storage
- Quantity controls and stock limits
- Cart coupon calculation
- Product quick-view modal
- Product reviews and rating summaries
- Review filtering
- Skincare routine quiz
- Customer and administrator login
- Customer signup
- Google sign-in popup
- Checkout modal
- Cash-on-delivery order placement
- Order success summary
- Public tracking-code lookup
- Newsletter subscription
- Contact submission form
- Instagram-style image feed
- FAQ section
- Footer and staff login

### 2.4 Backend features

- Customer signup and login
- Administrator provisioning and password synchronization
- Google OAuth URL and callback
- Current-user profile verification
- JWT role authorization
- Customer/admin middleware
- Admin product CRUD
- Public and admin product catalog modes
- Category CRUD
- Draft/active product visibility
- Product image uploads
- Review creation and listing
- Verified-purchase review detection
- Order creation and server-calculated pricing
- Server-calculated shipping and coupons
- Stock reservation and rollback
- Checkout idempotency keys
- Customer order history
- Admin order listing
- Order status updates
- Public tracking
- Newsletter subscription persistence
- Contact-message persistence
- Health endpoint
- SMTP or mock email behavior
- MongoDB and local JSON database routing

### 2.5 API inventory

- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/auth/google/url`
- `GET /auth/callback/google`
- `GET /api/auth/me`
- `POST /api/upload-image`
- `GET /api/categories`
- `POST /api/categories`
- `DELETE /api/categories/:id`
- `GET /api/products`
- `POST /api/products`
- `PUT /api/products/:id`
- `DELETE /api/products/:id`
- `GET /api/reviews`
- `GET /api/products/:id/reviews`
- `POST /api/products/:id/reviews`
- `POST /api/orders`
- `GET /api/orders/my-orders`
- `GET /api/orders`
- `PUT /api/orders/:id/status`
- `GET /api/orders/track/:trackingCode`
- `POST /api/newsletter`
- `POST /api/contact`
- `GET /api/health`

### 2.6 Persistent entities

- Users
- Products
- Categories
- Reviews
- Orders
- Newsletter subscribers
- Contact messages

### 2.7 Assets

The project includes duplicated public and source image assets. There are product images, Instagram-style post images, the hero banner, soaps, serums, hair oil, and an uploads directory.

---

## 3. Verification Results

The following commands were run during this review:

| Check | Result |
|---|---|
| `npm run lint` | Passed |
| `npm test` | Passed, 11/11 tests |
| `npm run build` | Passed |
| `npm audit --omit=dev` | Zero vulnerabilities |

### Test coverage present

- Invalid product payload validation
- Unique product ID generation
- Draft product visibility
- Customer/admin authorization
- Image upload MIME/size validation
- Server-side order totals
- Stock decrement
- Stock rollback
- Tracking privacy
- Category CRUD and category-in-use protection
- Verified purchaser review status
- Newsletter storage
- Contact-message storage

### Test coverage absent

- Frontend component tests
- Browser end-to-end tests
- Responsive visual testing
- Google OAuth browser flow
- SMTP integration
- MongoDB integration
- Local JSON concurrency
- Idempotent order replay
- Concurrent stock reservation
- Unauthorized direct API probing
- Accessibility testing
- Keyboard navigation
- Screen reader output
- Upload magic-byte validation
- Coupon edge cases
- Large-catalog pagination
- Failure/retry behavior
- Multi-process rate limiting

---

## 4. What Is Good

1. The server is no longer relying on client-provided prices or totals.
2. Product stock is rechecked and reserved on the server.
3. Public tracking returns no customer PII.
4. Draft products are hidden from the public catalog.
5. Admin-only endpoints have explicit role middleware.
6. Passwords are hashed with bcrypt.
7. JWT secrets can be persisted in development.
8. Production refuses to silently fall back to local JSON.
9. The API test suite includes security-adjacent behavior and authorization checks.
10. The code clearly separates frontend components, database logic, utilities, types, and server routes.
11. Newsletter and contact submissions now persist rather than being purely decorative.
12. Checkout has an idempotency-key mechanism.
13. Upload filenames are server-generated and file MIME/type and size limits exist.
14. OAuth callback state is protected with expiry and has a CSP nonce.
15. The build and type checks currently pass.

---

## 5. Findings and Remaining Risk

## 5.1 Critical or high

### H1. MongoDB inventory operations are not fully transactional

**Location:** `server.ts` order reservation loop; `src/db/dbService.ts` `adjustStock`  
**Risk:** A crash or partial database failure can leave stock reserved, released, or orders partially created.

**Fix:** Use MongoDB sessions/transactions or a durable reservation-and-confirmation state machine.

### H2. Local JSON storage is not safe for concurrent production use

**Location:** `src/db/dbService.ts` read/mutate/write methods  
**Risk:** Simultaneous writes can overwrite one another and lose orders, reviews, or account changes.

**Fix:** Restrict local storage to one-process development use or replace it with a real embedded database such as SQLite.

### H3. Authentication has no token revocation or refresh lifecycle

**Location:** `server.ts` JWT signing and middleware  
**Risk:** Logout and password changes do not invalidate existing seven-day JWTs.

**Fix:** Use short-lived access tokens, refresh-token rotation, and server-side session revocation.

### H4. CORS is open to every origin

**Location:** `server.ts` middleware setup  
**Risk:** Public API routes can be called from unauthorized browser origins.

**Fix:** Configure an explicit production allowlist and restrict methods and headers.

### H5. Upload verification trusts MIME metadata

**Location:** `server.ts` Multer configuration  
**Risk:** A non-image file with an allowed MIME type can be stored under an image extension.

**Fix:** Decode/verify the file, validate magic bytes and dimensions, and reject malformed files.

### H6. Stock and order consistency is not visible to the UI in all races

**Location:** Cart reconciliation and checkout  
**Risk:** Users can place stale carts and receive stock conflict responses without a polished retry flow.

**Fix:** Refresh catalog on checkout open, return structured stock conflicts, and offer cart reconciliation.

### H7. Idempotency is not fully race-safe in the local backend

**Location:** `POST /api/orders`, `findOrderByIdempotencyKey`, `createOrder`  
**Risk:** MongoDB has a unique constraint, but concurrent local requests can still race.

**Fix:** Add a transactional/atomic reservation record and unique constraints in both storage backends.

## 5.2 Medium

- Customer signup accepts passwords shorter than administrator passwords.
- Name, phone, address, and city validation is weaker than product validation.
- Admin password changes are synchronized from environment variables on startup.
- JWT role is not revalidated against the database on every privileged request.
- OAuth callback errors can expose implementation details.
- Newsletter and contact submissions have no admin viewing/export interface.
- Contact messages are persisted but no notification or email queue processes them.
- Email delivery is asynchronous and lacks retry/outbox semantics.
- Mock email mode writes order context rather than a durable preview.
- Review submissions are not limited to a single review per purchase.
- Review aggregation is recalculated instead of updated atomically.
- External product image URLs are not verified or proxied.
- No account deletion or profile editing endpoint exists.
- No pagination exists for products, reviews, or orders.
- No database migrations or index-management process exists.
- No search or sorting API is implemented.
- No cache headers or conditional requests are configured.
- No payment provider integration exists, only COD.
- Tracking status is local store status, not actual carrier tracking.
- The routine quiz may recommend an out-of-stock product.
- The FAQ implementation needs semantic accordion attributes.
- Legal footer buttons route to the About view rather than real legal pages.
- Instagram and external links use limited or inconsistent `rel` values.
- Native `alert()` and `confirm()` dialogs are used.
- Many modal interfaces do not trap focus.
- There is no Escape-key close handling across all modals.
- Several icon-only controls lack `aria-label`.
- Rating controls and star buttons lack strong radio semantics.
- No loading state exists for categories or reviews on initial load.
- No frontend route/history support is present.
- The main app state and components are concentrated in a large `App.tsx`.
- Most UI payloads use `any`, weakening contract safety.
- Local storage is not schema-validated on startup.
- Assets are duplicated between `public/images` and `src/assets/images`.
- The build emits a main JavaScript chunk over 500 KB.
- No source maps are configured for production monitoring.
- No application metrics or alerting exist.
- No request correlation IDs or structured logs exist.
- No CI workflow is visible in the repository snapshot.
- No `.env.example` file was found during this review despite README references.
- README deployment instructions should be validated against the hosting platform used.
- `public/uploads` requires a persistent volume in production.

## 5.3 Low or polish

- Some mock Instagram content is hard-coded.
- Home-page brand and treatment claims should be reviewed by legal/compliance owners.
- Social links should be verified and include social-platform usernames.
- Footer and app copy contain informal placeholder-style language.
- Some generated UI labels still describe "mock", "mockup", or "mock data."
- Repeated success timers can overlap.
- Mobile menu and dropdown behavior should be tested by keyboard.
- Product cards do not consistently expose stock status.
- Search is frontend-only and does not scale to large catalogs.
- The free-shipping and coupon rules are duplicated between frontend and server and need a shared contract.
- Newsletter UI announces a 10% code but does not send an email.
- Admin category creation can leave stale product form state.
- Admin order status updates have no confirmation or audit trail.
- Product deletion is hard delete with no archive/restore workflow.
- Category deletion requires a browser confirmation that is not reusable across UI frameworks.
- No bulk product/order tools exist.
- No export or CSV capability exists.
- No coupon management interface exists.
- No customer profile editing interface exists.
- No password reset or account recovery exists.
- No email verification workflow exists.
- No account lockout or MFA exists.
- No admin activity log exists.
- No cancellation/refund workflow exists.
- No order export, packing slip, or invoice exists.
- No warehouse or carrier API integration exists.
- No address validation exists.
- No analytics or conversion tracking is configured.

---

## 6. Security Review Summary

The project has clearly improved in several areas since earlier review:

- Dependencies were upgraded and the npm audit is clean.
- OAuth callback payloads are CSP/nonced and HTML-safe.
- OAuth popup messages validate origin and `event.source`.
- Email values are constrained to one mailbox.
- PII was removed from mock email logs.
- Express was upgraded to a patched major line.
- Checkout now requires an idempotency key.
- The production wildcard route was replaced with Express 5-compatible middleware.

Remaining security priorities:

1. Transactional inventory and idempotent order persistence.
2. Restricted CORS.
3. Shorter JWT lifetime plus revocation.
4. Upload magic-byte validation and image decoding.
5. Password-reset, email verification, MFA, and session controls.
6. Admin audit logs.
7. Central security headers and CSP.
8. Distributed rate limiting.
9. Secret and data retention review.

---

## 7. Architecture Review

### Strengths

- Clear separation of route, database, utility, and UI modules.
- The database service abstracts MongoDB and local JSON.
- Server-side catalog data is the source of truth for checkout.
- API authorization checks use middleware.
- The test suite uses isolated temporary database/upload paths.

### Weaknesses

- `server.ts` is a large monolithic route file.
- `src/App.tsx` owns too much UI and state.
- Database logic mixes schemas and file/I/O operations.
- API DTOs are not explicitly versioned or shared.
- No dependency-injection boundary exists for testing external services.
- No repository/service layer is consistent across all entities.
- Error handling is repeated instead of centralized.
- There is no queue, worker, event bus, or transaction coordinator.
- There is no route-based code splitting.

### Recommended structure

- `src/server/routes/*`
- `src/server/middleware/*`
- `src/server/services/*`
- `src/server/repositories/*`
- `src/shared/contracts/*`
- `src/features/products`
- `src/features/cart`
- `src/features/checkout`
- `src/features/account`
- `src/features/admin`

---

## 8. UX and Accessibility Review

### Present

- Semantic form labels exist in many forms.
- Most inputs use visible labels or placeholders.
- Responsive Tailwind layouts exist.
- Empty cart, empty orders, loading, and error states exist.
- Price and status information are visible.

### Missing or weak

- Dialog focus trapping
- Initial dialog focus
- Escape handling
- `aria-modal`
- `aria-describedby`
- `aria-label` on many icon-only buttons
- Accessible cart and dropdown state
- Skip-to-content link
- Radio semantics for rating
- Accordion semantics
- Visible status announcements for async actions
- Form error association with `aria-invalid`
- Keyboard-visible hover-only interactions
- Reduced-motion support
- Color contrast verification
- Automated accessibility tests

---

## 9. Performance Review

- The initial JS bundle is around 526 KB and produces a build warning.
- The app loads all feature components eagerly.
- Product and review lists have no pagination.
- No image lazy loading is consistent across the app.
- Public and source assets are duplicated.
- External images are not optimized.
- Local storage persists cart/favorites but is not schema-validated.
- The local JSON database reads and rewrites entire files.
- MongoDB queries are not explicitly indexed for several operational queries.
- No caching policy is defined.
- No CDN or object storage is configured for uploads.

---

## 10. Documentation Review

The README documents:

- Technology
- Local setup
- Environment variables
- Database fallback behavior
- Upload storage
- Admin login
- Deployment basics
- Health check

Missing documentation:

- Verified `.env.example`
- API reference
- Authentication and role model
- Data model diagram
- Deployment architecture
- MongoDB backup/restore procedure
- SMTP setup
- Google OAuth setup
- Upload storage persistence
- Rate-limit behavior
- Idempotency behavior
- Troubleshooting
- Security incident/credential rotation procedure
- Review moderation policy
- Test data and test isolation
- CI/CD and release process
- Scaling and multi-instance constraints
- Production monitoring

---

## 11. Recommended Priority Plan

### Immediate

1. Complete transactional inventory and order persistence.
2. Make CORS production-origin specific.
3. Add upload signature/decode verification.
4. Add short-lived auth and revocation.
5. Add password reset and email verification.
6. Replace native alerts/confirms.
7. Fix local JSON concurrency and document it as development-only.
8. Add real live-browser smoke tests.

### Next

1. Add pagination and MongoDB indexes.
2. Add durable email/contact outbox and retry.
3. Add review moderation and duplicate-purchase rules.
4. Add admin audit logs.
5. Add dialog focus trapping and Escape behavior.
6. Add route-based code splitting.
7. Add CI lint/test/build/audit.
8. Add monitoring and structured logs.

### Later

1. Real carrier integration
2. Payment gateway
3. Cancellation/refund workflows
4. Invoice and packing-slip generation
5. Address validation
6. PWA/offline support
7. Admin analytics
8. Coupon campaign administration
9. Customer profile editing

---

## 12. Release Checklist

Before accepting this project as production-ready:

- [ ] Production environment variables are documented and verified.
- [ ] MongoDB backups are configured and restore-tested.
- [ ] Transactions are proven under concurrent checkout load.
- [ ] Idempotency replay tests pass.
- [ ] CORS allowlist is configured.
- [ ] CSP and security headers are tested.
- [ ] Upload content verification is implemented.
- [ ] SMTP delivery and retry are tested.
- [ ] Contact and newsletter notifications are operational.
- [ ] Password reset and account recovery exist.
- [ ] Admin JWT revocation exists.
- [ ] Rate limiting works across multiple instances.
- [ ] Browser E2E tests pass.
- [ ] Accessibility baseline passes.
- [ ] Mobile layout is visually tested.
- [ ] Legal pages are real.
- [ ] Carrier status claims are accurate.
- [ ] Image storage is persistent and backed up.
- [ ] Monitoring and alerts are active.
- [ ] CI runs on every pull request.
- [ ] Dependency audit is enforced.
- [ ] Production logs contain no customer PII.
- [ ] A rollback and incident procedure exists.

---

## 13. Honest Bottom Line

This is a strong MVP/prototype with real database, auth, inventory, and API work. It has moved beyond "static demo" and includes enough backend behavior to support an initial launch, but it does not yet have the operational discipline, transaction safety, session lifecycle, browser automation, accessibility baseline, and reliability infrastructure required for a trustworthy production store.

The next useful milestone is not more visual features. It is making existing checkout, inventory, authentication, email, and administration behavior reliable under failure and concurrency.
