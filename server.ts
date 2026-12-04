import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { DBService } from './src/db/dbService';
import { EmailService } from './src/utils/emailService';
import { computePriceBreakdown } from './src/utils/coupons';
import { Product, Order, CartItem } from './src/types';

export const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_ORIGIN = 'http://localhost:3000';

function getUploadsDir(): string {
  return process.env.UPLOADS_DIR || path.join(process.cwd(), 'public', 'uploads');
}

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

// Serve uploaded product images in both development and production
const uploadsDir = getUploadsDir();
fs.mkdirSync(uploadsDir, { recursive: true });
app.use('/uploads', express.static(uploadsDir));

// Minimal security headers (no framing rules: the app is previewed inside an iframe in dev)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Simple in-memory rate limiter (single-process; prunes stale buckets periodically)
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(windowMs: number, max: number, scope: string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const now = Date.now();
    if (rateLimitBuckets.size > 1000) {
      for (const [k, v] of rateLimitBuckets) {
        if (v.resetAt < now) rateLimitBuckets.delete(k);
      }
    }
    const key = `${scope}:${req.ip}`;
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
const authLimiter = rateLimit(10 * 60 * 1000, 20, 'auth');
const signupLimiter = rateLimit(60 * 60 * 1000, 10, 'signup');
const trackingLimiter = rateLimit(10 * 60 * 1000, 10, 'tracking');
const orderLimiter = rateLimit(15 * 60 * 1000, 30, 'orders');
const reviewLimiter = rateLimit(15 * 60 * 1000, 20, 'reviews');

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

const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

function normalizeSingleEmail(value: unknown): string | null {
  const email = String(value ?? '').trim();
  if (email.length > 254 || email.split('@').length !== 2) return null;
  if (!EMAIL_PATTERN.test(email)) return null;
  return email.toLowerCase();
}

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

function serializeForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sendOAuthPage(res: express.Response, origin: string, payload: Record<string, unknown>, message: string) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`);
  res.send(`<!doctype html>
<html>
  <body>
    <script nonce="${nonce}">
      const payload = ${serializeForInlineScript(payload)};
      const targetOrigin = ${serializeForInlineScript(origin)};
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

    if (!normalizeSingleEmail(email)) {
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
      email: normalizeSingleEmail(email)!,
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

// ---------------------------------------------------------
// IMAGE UPLOAD (MULTER) & VALIDATION HELPERS
// ---------------------------------------------------------
const ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const dir = getUploadsDir();
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const ext = ALLOWED_IMAGE_MIME[file.mimetype] || '.jpg';
      const rand = crypto.randomBytes(6).toString('hex');
      cb(null, `${Date.now()}-${rand}${ext}`);
    }
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_IMAGE_MIME[file.mimetype]) {
      cb(new Error('Only JPG, PNG, and WebP images are allowed.'));
      return;
    }
    cb(null, true);
  }
});

function isSafeImagePath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getOptionalUserFromReq(req: express.Request): { userId?: string; email?: string; role?: string } | null {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return null;
  try {
    const decoded: any = jwt.verify(token, JWT_SECRET);
    return {
      userId: typeof decoded?.userId === 'string' ? decoded.userId : undefined,
      email: typeof decoded?.email === 'string' ? decoded.email : undefined,
      role: typeof decoded?.role === 'string' ? decoded.role : undefined
    };
  } catch {
    return null;
  }
}

async function validateProductPayload(
  raw: Record<string, any>,
  isCreate: boolean
): Promise<{ data?: Partial<Product>; errors?: Record<string, string> }> {
  const errors: Record<string, string> = {};
  const data: Partial<Product> = {};

  if (isCreate || raw.name !== undefined) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name || name.length < 3) {
      errors.name = 'Product name is required and must be at least 3 characters.';
    } else if (name.length > 120) {
      errors.name = 'Product name must be 120 characters or fewer.';
    } else {
      data.name = name;
    }
  }

  if (isCreate || raw.price !== undefined) {
    const rawPrice = raw.price;
    const price = rawPrice === '' || rawPrice === null || typeof rawPrice === 'boolean' ? NaN : Number(rawPrice);
    if (!Number.isFinite(price) || price <= 0) {
      errors.price = 'Price must be a number greater than 0.';
    } else {
      data.price = price;
    }
  }

  if (isCreate || raw.stock !== undefined) {
    if (raw.stock === undefined && isCreate) {
      data.stock = 0;
    } else {
      const rawStock = raw.stock;
      const stockStr = rawStock === null || rawStock === undefined ? '' : String(rawStock).trim();
      const stock = stockStr === '' || typeof rawStock === 'boolean' ? NaN : Number(stockStr);
      if (!Number.isInteger(stock) || stock < 0) {
        errors.stock = 'Stock must be a whole integer of 0 or greater.';
      } else {
        data.stock = stock;
      }
    }
  }

  if (isCreate || raw.category !== undefined) {
    const catValue = typeof raw.category === 'string' ? raw.category.trim() : '';
    if (!catValue) {
      errors.category = 'Category is required.';
    } else {
      const matched = await DBService.findCategoryBySlugOrName(catValue);
      if (!matched) {
        errors.category = 'Category must be one of the allowed store categories.';
      } else {
        data.category = matched.slug;
      }
    }
  }

  if (isCreate || raw.image !== undefined) {
    const image = typeof raw.image === 'string' ? raw.image.trim() : '';
    if (!image || !isSafeImagePath(image)) {
      errors.image = 'A valid image path or http(s) URL is required.';
    } else {
      data.image = image;
    }
  }

  if (isCreate || raw.description !== undefined) {
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    if (!description) {
      errors.description = 'Description is required.';
    } else if (description.length > 2000) {
      errors.description = 'Description must be 2000 characters or fewer.';
    } else {
      data.description = description;
    }
  }

  if (isCreate || raw.status !== undefined) {
    if (raw.status === undefined && isCreate) {
      data.status = 'active';
    } else if (raw.status === 'active' || raw.status === 'draft') {
      data.status = raw.status;
    } else {
      errors.status = 'Status must be either "active" or "draft".';
    }
  }

  if (isCreate || raw.isFeatured !== undefined) {
    data.isFeatured = Boolean(raw.isFeatured);
  }

  if (raw.originalPrice !== undefined) {
    if (raw.originalPrice === null || raw.originalPrice === '' || Number(raw.originalPrice) === 0) {
      data.originalPrice = undefined;
    } else {
      const orig = Number(raw.originalPrice);
      if (!Number.isFinite(orig) || orig <= 0) {
        errors.originalPrice = 'Original price must be a positive number.';
      } else {
        data.originalPrice = orig;
      }
    }
  }

  if (raw.tagline !== undefined) data.tagline = typeof raw.tagline === 'string' ? raw.tagline.trim() || undefined : undefined;
  if (raw.skinType !== undefined) data.skinType = typeof raw.skinType === 'string' ? raw.skinType.trim() || undefined : undefined;
  if (raw.concern !== undefined) data.concern = typeof raw.concern === 'string' ? raw.concern.trim() || undefined : undefined;
  if (raw.usage !== undefined) data.usage = typeof raw.usage === 'string' ? raw.usage.trim() : '';
  if (raw.ingredients !== undefined) data.ingredients = typeof raw.ingredients === 'string' ? raw.ingredients.trim() : '';
  if (raw.badge !== undefined) data.badge = typeof raw.badge === 'string' ? raw.badge.trim() || undefined : undefined;

  if (raw.details !== undefined) {
    if (!Array.isArray(raw.details)) {
      errors.details = 'Details must be an array of strings.';
    } else {
      data.details = raw.details
        .map((item) => String(item ?? '').trim())
        .filter((item) => item.length > 0)
        .slice(0, 30);
    }
  } else if (isCreate) {
    data.details = [];
  }

  if (Object.keys(errors).length > 0) {
    return { errors };
  }
  return { data };
}

// 2. IMAGE UPLOAD & CATEGORIES ENDPOINTS
app.post('/api/upload-image', requireAdmin, (req, res) => {
  imageUpload.single('image')(req, res, (err: any) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ error: 'Image must be 2MB or smaller.' });
        return;
      }
      res.status(400).json({ error: err.message || 'Invalid image upload.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'Please select a JPG, PNG, or WebP image file.' });
      return;
    }
    res.status(201).json({ imageUrl: `/uploads/${req.file.filename}` });
  });
});

app.get('/api/categories', async (_req, res) => {
  try {
    const categories = await DBService.getCategories();
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving categories.' });
  }
});

app.post('/api/categories', requireAdmin, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length < 2 || name.length > 60) {
      res.status(400).json({ error: 'Category name must be between 2 and 60 characters.' });
      return;
    }
    const result = await DBService.createCategory(name);
    if (result.error || !result.category) {
      res.status(400).json({ error: result.error || 'Could not create category.' });
      return;
    }
    res.status(201).json(result.category);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred creating the category.' });
  }
});

app.delete('/api/categories/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await DBService.deleteCategory(id);
    if (!result.deleted) {
      if (result.reason === 'in_use') {
        res.status(409).json({ error: 'Cannot delete this category because products are using it.' });
        return;
      }
      res.status(404).json({ error: 'Category not found.' });
      return;
    }
    res.json({ message: 'Category deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'An error occurred deleting the category.' });
  }
});

// 3. PRODUCTS ENDPOINTS
app.get('/api/products', async (req, res) => {
  try {
    const wantsDrafts = req.query.includeDrafts === 'true';
    const user = wantsDrafts ? getOptionalUserFromReq(req) : null;
    const includeDrafts = Boolean(wantsDrafts && user?.role === 'admin');
    const products = await DBService.getProducts(includeDrafts);
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving products.' });
  }
});

// Add a product (Admin only)
app.post('/api/products', requireAdmin, async (req, res) => {
  try {
    const raw = (req.body && typeof req.body === 'object') ? req.body : {};
    const { data, errors } = await validateProductPayload(raw, true);
    if (errors || !data) {
      const firstError = errors ? Object.values(errors)[0] : 'Invalid product payload.';
      res.status(400).json({ error: firstError, errors });
      return;
    }

    const generatedId = await DBService.generateUniqueProductId(data.name!);
    const savedProduct = await DBService.createProduct({
      id: generatedId,
      name: data.name!,
      tagline: data.tagline,
      description: data.description!,
      category: data.category!,
      status: data.status || 'active',
      price: data.price!,
      originalPrice: data.originalPrice,
      image: data.image!,
      rating: 5,
      reviewsCount: 0,
      isFeatured: Boolean(data.isFeatured),
      skinType: data.skinType,
      concern: data.concern,
      details: data.details || [],
      usage: data.usage || '',
      ingredients: data.ingredients || '',
      stock: data.stock ?? 0,
      badge: data.badge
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
    const raw = (req.body && typeof req.body === 'object') ? req.body : {};

    if (raw.id !== undefined && String(raw.id).trim() !== '' && String(raw.id).trim() !== id) {
      res.status(400).json({
        error: 'Product ID cannot be changed.',
        errors: { id: 'Product ID is read-only and cannot be changed.' }
      });
      return;
    }

    const { data, errors } = await validateProductPayload(raw, false);
    if (errors || !data) {
      const firstError = errors ? Object.values(errors)[0] : 'Invalid product update payload.';
      res.status(400).json({ error: firstError, errors });
      return;
    }

    const updated = await DBService.updateProduct(id, data);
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

// 4. REVIEWS ENDPOINTS
app.get('/api/reviews', async (req, res) => {
  try {
    const productId = typeof req.query.productId === 'string' ? req.query.productId.trim() : undefined;
    const reviews = await DBService.getReviews(productId || undefined);
    res.json(reviews);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving reviews.' });
  }
});

app.get('/api/products/:id/reviews', async (req, res) => {
  try {
    const { id } = req.params;
    const product = await DBService.getProductById(id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const reviews = await DBService.getReviews(id);
    res.json(reviews);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred retrieving product reviews.' });
  }
});

app.post('/api/products/:id/reviews', reviewLimiter, async (req, res) => {
  try {
    const { id } = req.params;
    const product = await DBService.getProductById(id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const rating = Number(req.body?.rating);

    if (!name || name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Reviewer name must be between 2 and 80 characters.' });
      return;
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'Rating must be an integer between 1 and 5.' });
      return;
    }
    if (!text || text.length < 3 || text.length > 1500) {
      res.status(400).json({ error: 'Review text must be between 3 and 1500 characters.' });
      return;
    }

    const user = getOptionalUserFromReq(req);
    const verified = user
      ? await DBService.hasDeliveredOrderForProduct(product.id, user.userId, user.email)
      : false;

    const saved = await DBService.createReview({
      productId: product.id,
      productName: product.name,
      userId: user?.userId,
      name,
      rating,
      text,
      verified
    });

    res.status(201).json(saved);
  } catch (err) {
    res.status(500).json({ error: 'An error occurred saving the review.' });
  }
});

// 5. ORDERS ENDPOINTS
// Create a new order (guests + logged-in users). Prices, totals and stock are computed server-side.
app.post('/api/orders', orderLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    const { name, email, phone, address, city, items, discountCode, idempotencyKey } = req.body || {};

    if (!name || !phone || !address || !city || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Complete order information (Recipient, Phone, Address, City, Items) is required.' });
      return;
    }

    if (items.length > 50) {
      res.status(400).json({ error: 'Too many distinct items in one order.' });
      return;
    }

    if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) {
      res.status(400).json({ error: 'A valid checkout idempotency key is required.' });
      return;
    }

    const existingOrder = await DBService.findOrderByIdempotencyKey(idempotencyKey);
    if (existingOrder) {
      res.status(200).json(existingOrder);
      return;
    }

    if (email && !normalizeSingleEmail(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    // Merge duplicate product lines before checking stock and building order items.
    const mergedQuantities = new Map<string, number>();
    for (const rawItem of items) {
      const productId = rawItem?.product?.id ?? rawItem?.id;
      const quantity = Math.floor(Number(rawItem?.quantity));

      if (!productId || !Number.isFinite(quantity) || quantity < 1 || quantity > 100) {
        res.status(400).json({ error: 'Each order item needs a valid product and quantity.' });
        return;
      }

      const key = String(productId);
      const nextQty = (mergedQuantities.get(key) || 0) + quantity;
      if (nextQty > 100) {
        res.status(400).json({ error: 'Quantity per product cannot exceed 100.' });
        return;
      }
      mergedQuantities.set(key, nextQty);
    }

    // Rebuild the cart from trusted catalog data; never trust client prices or totals.
    const normalizedItems: CartItem[] = [];
    for (const [productId, quantity] of mergedQuantities.entries()) {
      const product = await DBService.getProductById(productId);
      if (!product || product.status === 'draft') {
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
      trackingCode: await DBService.generateTrackingCode(),
      lastUpdatedAt: new Date().toISOString(),
      name: String(name).trim(),
      email: email ? normalizeSingleEmail(email)! : '',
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
      createdOrder = await DBService.createOrder(orderData, loggedUserId, idempotencyKey);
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

// Public tracking uses an unguessable code and returns only non-sensitive shipment details.
app.get('/api/orders/track/:trackingCode', trackingLimiter, async (req, res) => {
  try {
    const trackingCode = req.params.trackingCode.trim().toUpperCase();
    const order = await DBService.getOrderByTrackingCode(trackingCode);
    if (!order) {
      res.status(404).json({ error: 'Tracking code not found.' });
      return;
    }

    const parsedUpdateDate = new Date(String(order.lastUpdatedAt || order.date));
    const lastUpdateDate = Number.isNaN(parsedUpdateDate.getTime())
      ? String(order.date || '')
      : parsedUpdateDate.toISOString().slice(0, 10);
    const cityRegion = String(order.city || '').split(/[,-]/, 1)[0].trim();
    const itemCount = order.items.reduce((total, item) => total + Math.max(0, Math.floor(Number(item.quantity) || 0)), 0);
    const estimatedDeliveryWindow = order.status === 'delivered'
      ? 'Delivered'
      : order.status === 'shipped'
        ? '1-3 business days'
        : '2-4 business days';

    res.json({
      trackingCode: order.trackingCode,
      orderStatus: order.status,
      estimatedDeliveryWindow,
      lastUpdateDate,
      city: cityRegion,
      itemCount
    });
  } catch (err) {
    res.status(500).json({ error: 'An error occurred tracking shipment.' });
  }
});

app.post('/api/newsletter', rateLimit(15 * 60 * 1000, 20, 'newsletter'), async (req, res) => {
  const email = normalizeSingleEmail(req.body?.email);
  if (!email) {
    res.status(400).json({ error: 'Please provide a valid email address.' });
    return;
  }
  try {
    const result = await DBService.subscribeNewsletter(email);
    res.status(result.created ? 201 : 200).json({
      message: result.created ? 'Subscription saved successfully.' : 'This email is already subscribed.'
    });
  } catch (err) {
    res.status(500).json({ error: 'Could not save the subscription. Please try again.' });
  }
});

app.post('/api/contact', rateLimit(15 * 60 * 1000, 20, 'contact'), async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = normalizeSingleEmail(req.body?.email);
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Name must be between 2 and 80 characters.' });
    return;
  }
  if (!email) {
    res.status(400).json({ error: 'Please provide a valid email address.' });
    return;
  }
  if (phone.length < 7 || phone.length > 30) {
    res.status(400).json({ error: 'Phone number must be between 7 and 30 characters.' });
    return;
  }
  if (message.length < 10 || message.length > 1500) {
    res.status(400).json({ error: 'Message must be between 10 and 1500 characters.' });
    return;
  }

  try {
    await DBService.createContactMessage({ name, email, phone, message });
    res.status(201).json({ message: 'Your message was received successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'Could not save your message. Please try again.' });
  }
});

// Lightweight health status; never expose connection strings or credentials.
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    db: DBService.getMode(),
    env: process.env.NODE_ENV === 'production' ? 'production' : 'development'
  });
});

// Unknown API routes must return JSON, not the SPA shell.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// ---------------------------------------------------------
// SERVER INITIALIZATION & VITE MIDDLEWARE SETUP
// ---------------------------------------------------------

export async function startServer() {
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
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api/')) {
        res.sendFile(path.join(distPath, 'index.html'));
        return;
      }
      next();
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

if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
  startServer().catch((err: any) => {
    console.error(`[Startup] ${err?.message || 'Server failed to start.'}`);
    process.exit(1);
  });
}
