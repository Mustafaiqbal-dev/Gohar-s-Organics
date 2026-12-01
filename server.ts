import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createServer as createViteServer } from 'vite';
import { DBService } from './src/db/dbService';
import { EmailService } from './src/utils/emailService';
import { computePriceBreakdown } from './src/utils/coupons';
import { Product, Order, CartItem } from './src/types';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_ORIGIN = 'http://localhost:3000';

// ---------------------------------------------------------
// JWT SECRET RESOLUTION
// ---------------------------------------------------------
function resolveJwtSecret(): string {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv && fromEnv.trim().length >= 16) {
    return fromEnv.trim();
  }

  if (fromEnv) {
    console.warn('[Auth] JWT_SECRET is too short (<16 chars). Generating a stronger persisted secret instead.');
  } else {
    console.warn('[Auth] JWT_SECRET is not set. Generating a persisted secret in data/.jwt_secret.');
  }

  const secretPath = path.join(process.cwd(), 'data', '.jwt_secret');
  try {
    if (fs.existsSync(secretPath)) {
      return fs.readFileSync(secretPath, 'utf-8').trim();
    }
    const generated = crypto.randomBytes(48).toString('hex');
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, generated, { encoding: 'utf-8', mode: 0o600 });
    return generated;
  } catch (err) {
    console.error('[Auth] Could not persist generated JWT secret; using an in-memory secret for this process only.', err);
    return crypto.randomBytes(48).toString('hex');
  }
}

const JWT_SECRET = resolveJwtSecret();

// ---------------------------------------------------------
// BASIC MIDDLEWARE
// ---------------------------------------------------------
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cors());

// Minimal security headers (no framing rules: the app is previewed inside an iframe in dev)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Simple in-memory rate limiter (single-process; good enough without extra deps)
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(windowMs: number, max: number) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const now = Date.now();
    const key = `${req.ip}`;
    const bucket = rateLimitBuckets.get(key);

    if (!bucket || bucket.resetAt < now) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
      return;
    }
    next();
  };
}
const authLimiter = rateLimit(10 * 60 * 1000, 20);
const signupLimiter = rateLimit(60 * 60 * 1000, 10);

// ---------------------------------------------------------
// AUTHENTICATION MIDDLEWARES
// ---------------------------------------------------------

export interface AuthenticatedRequest extends express.Request {
  user?: {
    userId: string;
    role: 'admin' | 'customer';
    email: string;
  };
}

const authenticateToken = (req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    res.status(401).json({ error: 'Access token is required.' });
    return;
  }

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) {
      res.status(401).json({ error: 'Invalid or expired access token.' });
      return;
    }
    req.user = user;
    next();
  });
};

const requireAdmin = (req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) => {
  authenticateToken(req, res, () => {
    if (req.user && req.user.role === 'admin') {
      next();
    } else {
      res.status(403).json({ error: 'Access denied. Administrator privileges required.' });
    }
  });
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------
// OAUTH HELPERS
// ---------------------------------------------------------
const oauthStates = new Map<string, { origin: string; expiresAt: number }>();
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function pruneOAuthStates() {
  const now = Date.now();
  for (const [key, value] of oauthStates) {
    if (value.expiresAt < now) oauthStates.delete(key);
  }
}

function isAllowedOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (isLocal) return true;

    const appUrl = process.env.APP_URL;
    if (!appUrl) return false;

    try {
      return url.origin === new URL(appUrl).origin;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char] as string));
}

function sendOAuthPage(res: express.Response, origin: string, payload: Record<string, unknown>, message: string) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html>
  <body>
    <script>
      const payload = ${JSON.stringify(payload)};
      const targetOrigin = ${JSON.stringify(origin)};
      if (window.opener) {
        try { window.opener.postMessage(payload, targetOrigin); } catch (e) {}
        window.close();
      } else {
        window.location.href = targetOrigin;
      }
    </script>
    <p>${escapeHtml(message)}</p>
  </body>
</html>`);
}

// ---------------------------------------------------------
// API ENDPOINTS
// ---------------------------------------------------------

// 1. AUTHENTICATION ENDPOINTS
// Sign up (customers only — admin accounts are provisioned by the store owner)
app.post('/api/auth/signup', signupLimiter, async (req, res) => {
  try {
    const { name, email, password, phone, address, city } = req.body || {};

    if (!name || !email || !password) {
      res.status(400).json({ error: 'Name, email and password are required fields.' });
      return;
    }

    if (!EMAIL_PATTERN.test(String(email).trim())) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    if (String(password).length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      return;
    }

    const existingUser = await DBService.findUserByEmail(email);
    if (existingUser) {
      res.status(400).json({ error: 'A user with this email already exists.' });
      return;
    }

    const passwordHash = await bcrypt.hash(String(password), 10);

    const user = await DBService.createUser({
      name: String(name).trim(),
      email,
      passwordHash,
      role: 'customer',
      phone: phone || '',
      address: address || '',
      city: city || ''
    });

    const token = jwt.sign(
      { userId: user._id || user.id, role: user.role, email: user.email },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.status(201).json({
      token,
      user: {
        id: user._id || user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        address: user.address,
        city: user.city
      }
    });
  } catch (err: any) {
    console.error('Signup error:', err);
    res.status(500).json({ error: 'An error occurred during registration. Please try again.' });
  }
});

// Login
app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const { email, password, expectedRole } = req.body || {};

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = await DBService.findUserByEmail(email);
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const isMatch = await bcrypt.compare(String(password), user.passwordHash);
    if (!isMatch) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (expectedRole === 'admin' && user.role !== 'admin') {
      res.status(403).json({ error: 'This is not an administrator account. Please use the Customer login.' });
      return;
    }

    if (expectedRole === 'customer' && user.role !== 'customer') {
      res.status(403).json({ error: 'This is an administrator account. Please use the Admin / Seller login.' });
      return;
    }

    const token = jwt.sign(
      { userId: user._id || user.id, role: user.role, email: user.email },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      token,
      user: {
        id: user._id || user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        address: user.address,
        city: user.city
      }
    });
  } catch (err: any) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'An error occurred during login. Please try again.' });
  }
});

// Google OAuth Authorization URL Builder (customers only)
app.get('/api/auth/google/url', authLimiter, (req, res) => {
  try {
    const requestedOrigin = String(req.query.origin || process.env.APP_URL || DEFAULT_ORIGIN);
    if (!isAllowedOrigin(requestedOrigin)) {
      res.status(400).json({ error: 'This origin is not allowed to start Google sign-in.' });
      return;
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      res.status(400).json({ error: 'Google Client ID is not configured on the server. Please check environment variables.' });
      return;
    }

    pruneOAuthStates();
    const state = crypto.randomBytes(24).toString('hex');
    oauthStates.set(state, { origin: requestedOrigin, expiresAt: Date.now() + OAUTH_STATE_TTL_MS });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${requestedOrigin}/auth/callback/google`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account'
    });

    res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to construct Google authorization URL.' });
  }
});

// Google OAuth Callback Handler
app.get(['/auth/callback/google', '/auth/callback/google/'], async (req, res) => {
  const fallbackOrigin = isAllowedOrigin(process.env.APP_URL || '') ? (process.env.APP_URL as string) : DEFAULT_ORIGIN;
  const rawState = req.query.state;
  const record = typeof rawState === 'string' ? oauthStates.get(rawState) : undefined;

  if (!record || record.expiresAt < Date.now()) {
    sendOAuthPage(
      res,
      fallbackOrigin,
      { type: 'OAUTH_AUTH_FAILURE', error: 'Invalid or expired sign-in state. Please try again.' },
      'Authentication failed: the sign-in session expired. This window should close automatically.'
    );
    return;
  }

  oauthStates.delete(rawState as string);
  const origin = record.origin;
  const { code } = req.query;
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (!code) {
    sendOAuthPage(
      res,
      origin,
      { type: 'OAUTH_AUTH_FAILURE', error: 'No authorization code received from Google.' },
      'Authentication failed: no authorization code received. This window should close automatically.'
    );
    return;
  }

  if (!clientId || !clientSecret) {
    sendOAuthPage(
      res,
      origin,
      { type: 'OAUTH_AUTH_FAILURE', error: 'Google OAuth credentials are not fully configured on the server.' },
      'Authentication failed: Google OAuth credentials are missing. This window should close automatically.'
    );
    return;
  }

  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: code as string,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: `${origin}/auth/callback/google`,
        grant_type: 'authorization_code'
      })
    });

    if (!tokenResponse.ok) {
      const errorData: any = await tokenResponse.json();
      throw new Error(errorData.error_description || errorData.error || 'Failed to exchange authorization code.');
    }

    const tokenData: any = await tokenResponse.json();
    const { access_token } = tokenData;

    const userResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { 'Authorization': `Bearer ${access_token}` }
    });

    if (!userResponse.ok) {
      throw new Error('Failed to retrieve user profile info from Google.');
    }

    const googleUser: any = await userResponse.json();
    const email = googleUser.email ? String(googleUser.email).toLowerCase().trim() : '';
    const name = googleUser.name || 'Google User';

    if (!email) {
      throw new Error('Google did not return an email address.');
    }

    let user = await DBService.findUserByEmail(email);
    if (!user) {
      const placeholderPasswordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
      user = await DBService.createUser({
        name,
        email,
        passwordHash: placeholderPasswordHash,
        role: 'customer',
        phone: '',
        address: '',
        city: ''
      });
    } else if (user.role !== 'customer') {
      throw new Error('This account is registered as an Administrator. Please log in using the Admin / Seller login.');
    }

    const token = jwt.sign(
      { userId: user._id || user.id, role: user.role, email: user.email },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    const userObj = {
      id: user._id || user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone || '',
      address: user.address || '',
      city: user.city || ''
    };

    sendOAuthPage(res, origin, { type: 'OAUTH_AUTH_SUCCESS', token, user: userObj }, 'Authentication successful! This window should close automatically.');
  } catch (err: any) {
    console.error('Google OAuth Error:', err);
    sendOAuthPage(
      res,
      origin,
      { type: 'OAUTH_AUTH_FAILURE', error: err.message || 'An error occurred during Google authentication.' },
      `Authentication failed: ${err.message || 'An error occurred.'} This window should close automatically.`
    );
  }
});

// Get Current User Profile
app.get('/api/auth/me', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized profile request.' });
      return;
    }
    const user = await DBService.findUserById(req.user.userId);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    res.json({
      id: user._id || user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      address: user.address,
      city: user.city
    });
  } catch (err) {
    res.status(500).json({ error: 'An error occurred fetching user profile.' });
  }
});

// 2. PRODUCTS ENDPOINTS
app.get('/api/products', async (req, res) => {
  try {
    const products = await DBService.getProducts();
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving products.' });
  }
});

// Add a product (Admin only)
app.post('/api/products', requireAdmin, async (req, res) => {
  try {
    const productData: Product = req.body || {};
    const price = Number(productData.price);
    const stock = Number(productData.stock ?? 0);

    if (!productData.id || !productData.name || !productData.description || !Number.isFinite(price) || price <= 0) {
      res.status(400).json({ error: 'Product ID, Name, a positive Price, and Description are required.' });
      return;
    }

    const existing = await DBService.getProductById(productData.id);
    if (existing) {
      res.status(400).json({ error: 'A product with this Reference ID already exists.' });
      return;
    }

    const savedProduct = await DBService.createProduct({
      ...productData,
      id: String(productData.id).trim().toLowerCase(),
      price,
      stock: Number.isFinite(stock) ? Math.max(0, Math.floor(stock)) : 0
    });
    res.status(201).json(savedProduct);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred saving the product.' });
  }
});

// Edit a product (Admin only)
app.put('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const updateData: Partial<Product> = req.body || {};

    if (updateData.price !== undefined) {
      const price = Number(updateData.price);
      if (!Number.isFinite(price) || price <= 0) {
        res.status(400).json({ error: 'Price must be a positive number.' });
        return;
      }
      updateData.price = price;
    }

    if (updateData.stock !== undefined) {
      const stock = Number(updateData.stock);
      if (!Number.isFinite(stock) || stock < 0) {
        res.status(400).json({ error: 'Stock must be zero or greater.' });
        return;
      }
      updateData.stock = Math.floor(stock);
    }

    const updated = await DBService.updateProduct(id, updateData);
    if (!updated) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred updating the product.' });
  }
});

// Delete a product (Admin only)
app.delete('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const success = await DBService.deleteProduct(id);
    if (!success) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    res.json({ message: 'Product deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'An error occurred deleting the product.' });
  }
});

// 3. ORDERS ENDPOINTS
// Create a new order (guests + logged-in users). Prices, totals and stock are computed server-side.
app.post('/api/orders', async (req: AuthenticatedRequest, res) => {
  try {
    const { name, email, phone, address, city, items, discountCode } = req.body || {};

    if (!name || !phone || !address || !city || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Complete order information (Recipient, Phone, Address, City, Items) is required.' });
      return;
    }

    if (items.length > 50) {
      res.status(400).json({ error: 'Too many distinct items in one order.' });
      return;
    }

    if (email && !EMAIL_PATTERN.test(String(email).trim())) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    // Rebuild the cart from trusted catalog data; never trust client prices or totals.
    const normalizedItems: CartItem[] = [];
    for (const rawItem of items) {
      const productId = rawItem?.product?.id ?? rawItem?.id;
      const quantity = Math.floor(Number(rawItem?.quantity));

      if (!productId || !Number.isFinite(quantity) || quantity < 1 || quantity > 100) {
        res.status(400).json({ error: 'Each order item needs a valid product and quantity.' });
        return;
      }

      const product = await DBService.getProductById(String(productId));
      if (!product) {
        res.status(400).json({ error: `Product "${productId}" is no longer available.` });
        return;
      }

      if (product.stock < quantity) {
        res.status(409).json({ error: `Only ${product.stock} unit(s) of ${product.name} are in stock.` });
        return;
      }

      normalizedItems.push({ product, quantity });
    }

    const breakdown = computePriceBreakdown(normalizedItems, typeof discountCode === 'string' ? discountCode : '');

    let loggedUserId: string | undefined;
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token) {
      try {
        const decoded: any = jwt.verify(token, JWT_SECRET);
        loggedUserId = decoded.userId;
      } catch (e) {
        // Invalid token: treat as guest order rather than failing checkout.
      }
    }

    // Reserve stock. Roll back any reservation if a later item cannot be fulfilled.
    const reserved: { id: string; quantity: number }[] = [];
    for (const item of normalizedItems) {
      const ok = await DBService.adjustStock(item.product.id, -item.quantity);
      if (!ok) {
        for (const reservation of reserved) {
          await DBService.adjustStock(reservation.id, reservation.quantity);
        }
        res.status(409).json({ error: `${item.product.name} just sold out. Please refresh your cart.` });
        return;
      }
      reserved.push({ id: item.product.id, quantity: item.quantity });
    }

    const orderData: Order = {
      id: await DBService.generateOrderId(),
      name: String(name).trim(),
      email: email ? String(email).trim() : '',
      phone: String(phone).trim(),
      address: String(address).trim(),
      city: String(city).trim(),
      items: normalizedItems,
      total: breakdown.total,
      date: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
      paymentMethod: 'cod',
      status: 'pending',
      discountCode: breakdown.discountCode || undefined
    };

    let createdOrder: Order;
    try {
      createdOrder = await DBService.createOrder(orderData, loggedUserId);
    } catch (err) {
      // Restore stock if the order could not be persisted.
      for (const reservation of reserved) {
        await DBService.adjustStock(reservation.id, reservation.quantity);
      }
      throw err;
    }

    const emailTasks: Promise<unknown>[] = [EmailService.sendOrderNotificationToBusiness(createdOrder)];
    if (createdOrder.email) {
      emailTasks.push(EmailService.sendOrderConfirmation(createdOrder));
    }
    Promise.all(emailTasks).catch(err => {
      console.error('[Background Email Dispatch] Failed:', err);
    });

    res.status(201).json(createdOrder);
  } catch (err) {
    console.error('Order creation error:', err);
    res.status(500).json({ error: 'An error occurred creating the order. Please try again.' });
  }
});

// Retrieve current logged-in user's order history
app.get('/api/orders/my-orders', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized request.' });
      return;
    }
    const orders = await DBService.getOrdersByEmailOrUser(req.user.email, req.user.userId);
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving order history.' });
  }
});

// Retrieve all orders (Admin only)
app.get('/api/orders', requireAdmin, async (req, res) => {
  try {
    const orders = await DBService.getOrders();
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving orders.' });
  }
});

// Update order status (Admin only)
app.put('/api/orders/:id/status', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};

    if (!status || !['pending', 'processing', 'shipped', 'delivered'].includes(status)) {
      res.status(400).json({ error: 'A valid order status is required.' });
      return;
    }

    const updated = await DBService.updateOrderStatus(id, status);
    if (!updated) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred updating the order status.' });
  }
});

// Track order by Reference ID (public)
app.get('/api/orders/track/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const order = await DBService.getOrderById(id);
    if (!order) {
      res.status(404).json({ error: 'Shipment with this Reference ID could not be found.' });
      return;
    }
    res.json({
      id: order.id,
      name: order.name,
      city: order.city,
      status: order.status,
      date: order.date,
      total: order.total
    });
  } catch (err) {
    res.status(500).json({ error: 'An error occurred tracking shipment.' });
  }
});

// Unknown API routes must return JSON, not the SPA shell.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// ---------------------------------------------------------
// SERVER INITIALIZATION & VITE MIDDLEWARE SETUP
// ---------------------------------------------------------

async function startServer() {
  await DBService.init();

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // JSON error handler (including malformed JSON bodies)
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON body.' });
      return;
    }
    console.error('[Server] Unhandled error:', err);
    res.status(500).json({ error: 'Unexpected server error.' });
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] Success! Gohar's Organics Full-Stack running on http://localhost:${PORT}`);
    console.log(`[Server] Active Mode: ${DBService.getMode().toUpperCase()}`);
  });
}

startServer();
