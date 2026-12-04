import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Category, Order, Product, Review } from '../types';
import { PRODUCTS } from '../data';

const TRACKING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function getLocalDbPath(): string {
  return process.env.LOCAL_DB_PATH || path.join(process.cwd(), 'data', 'local_db.json');
}

const DEFAULT_CATEGORIES: Category[] = [
  { id: 'cat-serum', name: 'Serum', slug: 'serum' },
  { id: 'cat-lotion', name: 'Lotion', slug: 'lotion' },
  { id: 'cat-soap', name: 'Soap', slug: 'soap' },
  { id: 'cat-facewash', name: 'Facewash', slug: 'facewash' },
  { id: 'cat-hair-oil', name: 'Hair Oil', slug: 'hair-oil' },
  { id: 'cat-body-butter', name: 'Body butter', slug: 'body-butter' },
  { id: 'cat-scrub', name: 'Scrub', slug: 'scrub' }
];

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeProduct(raw: any): Product {
  const obj = typeof raw?.toObject === 'function' ? raw.toObject() : { ...raw };
  delete obj._id;
  delete obj.__v;
  return {
    ...obj,
    status: obj.status === 'draft' ? 'draft' : 'active',
    isFeatured: Boolean(obj.isFeatured),
    details: Array.isArray(obj.details) ? obj.details : [],
    rating: Number.isFinite(Number(obj.rating)) ? Number(obj.rating) : 5,
    reviewsCount: Number.isFinite(Number(obj.reviewsCount)) ? Number(obj.reviewsCount) : 0,
    stock: Number.isFinite(Number(obj.stock)) ? Number(obj.stock) : 0
  };
}

function createTrackingCode(): string {
  const random = crypto.randomBytes(16);
  let code = 'GO-';
  for (const byte of random) code += TRACKING_CODE_ALPHABET[byte & 31];
  return code;
}

// Types for JSON storage
interface LocalUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: 'admin' | 'customer';
  phone?: string;
  address?: string;
  city?: string;
  createdAt: string;
}

interface LocalDB {
  users: LocalUser[];
  products: Product[];
  orders: Order[];
  categories?: Category[];
  reviews?: Review[];
  newsletterSubscribers?: { id: string; email: string; subscribedAt: string }[];
  contactMessages?: { id: string; name: string; email: string; phone: string; message: string; createdAt: string }[];
}

// ---------------------------------------------------------
// 1. MONGODB / MONGOOSE SCHEMAS & MODELS
// ---------------------------------------------------------

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['admin', 'customer'], default: 'customer' },
  phone: { type: String, default: '' },
  address: { type: String, default: '' },
  city: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});

let UserModel: any;
try {
  UserModel = mongoose.model('User', UserSchema);
} catch (e) {
  UserModel = mongoose.models.User;
}

const ProductSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  tagline: { type: String },
  description: { type: String, required: true },
  category: { type: String, required: true, trim: true },
  status: { type: String, enum: ['active', 'draft'], default: 'active' },
  price: { type: Number, required: true },
  originalPrice: { type: Number },
  image: { type: String, required: true },
  rating: { type: Number, default: 5 },
  reviewsCount: { type: Number, default: 0 },
  isFeatured: { type: Boolean, default: false },
  skinType: { type: String },
  concern: { type: String },
  details: [{ type: String }],
  usage: { type: String },
  ingredients: { type: String },
  stock: { type: Number, default: 0 },
  badge: { type: String }
});

let ProductModel: any;
try {
  ProductModel = mongoose.model('Product', ProductSchema);
} catch (e) {
  ProductModel = mongoose.models.Product;
}

const CategorySchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  name: { type: String, required: true, unique: true },
  slug: { type: String, required: true, unique: true }
});

let CategoryModel: any;
try {
  CategoryModel = mongoose.model('Category', CategorySchema);
} catch (e) {
  CategoryModel = mongoose.models.Category;
}

const ReviewSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  productId: { type: String, required: true, index: true },
  productName: { type: String, required: true },
  userId: { type: String, default: '' },
  name: { type: String, required: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  text: { type: String, required: true },
  date: { type: String, required: true },
  verified: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

let ReviewModel: any;
try {
  ReviewModel = mongoose.model('Review', ReviewSchema);
} catch (e) {
  ReviewModel = mongoose.models.Review;
}

const OrderSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  idempotencyKey: { type: String, unique: true, sparse: true },
  userId: { type: String },
  name: { type: String, required: true },
  email: { type: String, required: true },
  phone: { type: String, required: true },
  address: { type: String, required: true },
  city: { type: String, required: true },
  items: { type: Array, required: true },
  total: { type: Number, required: true },
  date: { type: String, required: true },
  paymentMethod: { type: String, default: 'cod' },
  status: { type: String, enum: ['pending', 'processing', 'shipped', 'delivered'], default: 'pending' },
  trackingCode: { type: String, unique: true, sparse: true },
  lastUpdatedAt: { type: Date },
  discountCode: { type: String },
  createdAt: { type: Date, default: Date.now }
});

let OrderModel: any;
try {
  OrderModel = mongoose.model('Order', OrderSchema);
} catch (e) {
  OrderModel = mongoose.models.Order;
}

const NewsletterSubscriberSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  subscribedAt: { type: Date, default: Date.now }
});

let NewsletterSubscriberModel: any;
try {
  NewsletterSubscriberModel = mongoose.model('NewsletterSubscriber', NewsletterSubscriberSchema);
} catch (e) {
  NewsletterSubscriberModel = mongoose.models.NewsletterSubscriber;
}

const ContactMessageSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  phone: { type: String, required: true, trim: true },
  message: { type: String, required: true, trim: true },
  createdAt: { type: Date, default: Date.now }
});

let ContactMessageModel: any;
try {
  ContactMessageModel = mongoose.model('ContactMessage', ContactMessageSchema);
} catch (e) {
  ContactMessageModel = mongoose.models.ContactMessage;
}

// ---------------------------------------------------------
// 2. DATABASE CONTROLLER: AUTO-ROUTING TO MONGO / LOCAL DB
// ---------------------------------------------------------

export class DBService {
  private static isConnectedToMongo = false;

  // Initialize Connection
  static async init(): Promise<void> {
    const isProduction = process.env.NODE_ENV === 'production';
    let email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    let password = process.env.ADMIN_PASSWORD;

    if (!isProduction && (!email || !password)) {
      email = email || 'admin-dev@goharsorganics.local';
      password = password || 'DevAdmin!Password2026';
      console.warn('[DBService] Using development-only admin credentials because ADMIN_EMAIL/ADMIN_PASSWORD are not configured.');
      console.warn('[DBService] Development admin email: ' + email);
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('ADMIN_EMAIL is not set or is invalid.');
    }
    if (
      !password ||
      password.length < 12 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/[0-9]/.test(password) ||
      !/[^A-Za-z0-9\s]/.test(password)
    ) {
      throw new Error('ADMIN_PASSWORD is not set / too weak. Use 12+ characters with uppercase, lowercase, a number, and a symbol.');
    }

    // Read at call time: dotenv may not have run when this module was first evaluated.
    const mongoUri = process.env.MONGODB_URI;

    if (mongoUri) {
      try {
        console.log('[DBService] Connecting to MongoDB...');
        await mongoose.connect(mongoUri);
        this.isConnectedToMongo = true;
        console.log('[DBService] MongoDB Connected successfully.');

        const count = await ProductModel.countDocuments();
        if (count === 0) {
          console.log('[DBService] MongoDB products list is empty. Seeding defaults...');
          await ProductModel.insertMany(PRODUCTS.map((p) => ({ ...p, status: p.status || 'active' })));
          console.log('[DBService] MongoDB default products seeded successfully.');
        }
      } catch (err) {
        this.isConnectedToMongo = false;
        if (process.env.NODE_ENV === 'production') {
          console.error('[DBService] MongoDB connection failed in production. Refusing to fallback to local JSON.');
          throw new Error('MongoDB connection failed in production. Refusing to fallback to local JSON.');
        }
        console.warn('[DBService] WARNING: MongoDB connection failed. Using local JSON fallback. Data is not shared / durable.');
        this.initLocalDB();
      }
    } else {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('MONGODB_URI is not set in production. Refusing to use local JSON.');
      }
      this.isConnectedToMongo = false;
      console.warn('[DBService] WARNING: Using local JSON fallback. Data is not shared / durable.');
      this.initLocalDB();
    }

    await this.seedAdmin(email, password);
    await this.seedCategoriesIfEmpty();
    await this.backfillTrackingCodes();
  }

  // Create or synchronize the store owner account; public signup only creates customers.
  private static async seedAdmin(email: string, password: string): Promise<void> {
    const existing = await this.findUserByEmail(email);
    if (existing) {
      if (existing.role !== 'admin') {
        throw new Error('ADMIN_EMAIL belongs to a non-admin account.');
      }
      const matches = await bcrypt.compare(password, existing.passwordHash);
      if (!matches) {
        await this.updateUserPassword(email, await bcrypt.hash(password, 10));
        console.log('[DBService] Synchronized admin credentials from environment.');
      }
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await this.createUser({
      name: 'Store Admin',
      email,
      passwordHash,
      role: 'admin',
      phone: '',
      address: '',
      city: 'Karachi'
    });

    console.log('[DBService] Seeded the configured admin account.');
  }

  // Get current DB mode
  static getMode(): 'mongodb' | 'local' {
    return this.isConnectedToMongo ? 'mongodb' : 'local';
  }

  // Local JSON Database Operations
  private static initLocalDB(): void {
    const dbPath = getLocalDbPath();
    if (!fs.existsSync(dbPath)) {
      const initialData: LocalDB = {
        users: [],
        products: PRODUCTS.map((p) => ({ ...p, status: p.status || 'active' })),
        orders: [],
        categories: [...DEFAULT_CATEGORIES],
        reviews: [],
        newsletterSubscribers: [],
        contactMessages: []
      };
      this.writeLocalDB(initialData);
      console.log('[DBService] Initialized local JSON database at:', dbPath);
    }
  }

  private static readLocalDB(): LocalDB {
    this.initLocalDB();
    const dbPath = getLocalDbPath();
    try {
      const raw = fs.readFileSync(dbPath, 'utf-8');
      const db: LocalDB = JSON.parse(raw);
      if (!db || !Array.isArray(db.users) || !Array.isArray(db.products) || !Array.isArray(db.orders)) {
        throw new Error('Invalid local database structure.');
      }
      if (!Array.isArray(db.categories)) db.categories = [];
      if (!Array.isArray(db.reviews)) db.reviews = [];
      if (!Array.isArray(db.newsletterSubscribers)) db.newsletterSubscribers = [];
      if (!Array.isArray(db.contactMessages)) db.contactMessages = [];
      return db;
    } catch (e) {
      console.error('[DBService] Local JSON database is unreadable or corrupt; refusing to reset data.');
      throw new Error('Local JSON database is unreadable or corrupt; refusing to continue.');
    }
  }

  private static writeLocalDB(data: LocalDB): void {
    const dbPath = getLocalDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    // Write to a unique temp file then rename so a crash or concurrent write cannot truncate JSON.
    const tmpPath = `${dbPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, dbPath);
  }

  // ---------------------------------------------------------
  // 3. USERS ACTIONS
  // ---------------------------------------------------------

  static async findUserByEmail(email: string): Promise<any> {
    const cleanEmail = email.toLowerCase().trim();
    if (this.isConnectedToMongo) {
      return await UserModel.findOne({ email: cleanEmail });
    }

    const db = this.readLocalDB();
    const user = db.users.find(u => u.email.toLowerCase() === cleanEmail);
    if (!user) return null;

    return {
      _id: user.id,
      id: user.id,
      name: user.name,
      email: user.email,
      passwordHash: user.passwordHash,
      role: user.role,
      phone: user.phone || '',
      address: user.address || '',
      city: user.city || '',
      createdAt: user.createdAt
    };
  }

  static async findUserById(id: string): Promise<any> {
    if (this.isConnectedToMongo) {
      if (!mongoose.Types.ObjectId.isValid(id)) return null;
      return await UserModel.findById(id);
    }

    const db = this.readLocalDB();
    const user = db.users.find(u => u.id === id);
    if (!user) return null;

    return {
      _id: user.id,
      id: user.id,
      name: user.name,
      email: user.email,
      passwordHash: user.passwordHash,
      role: user.role,
      phone: user.phone || '',
      address: user.address || '',
      city: user.city || '',
      createdAt: user.createdAt
    };
  }

  static async createUser(userData: { name: string, email: string, passwordHash: string, role: 'admin' | 'customer', phone?: string, address?: string, city?: string }): Promise<any> {
    const cleanEmail = userData.email.toLowerCase().trim();
    if (this.isConnectedToMongo) {
      const newUser = new UserModel({
        name: userData.name,
        email: cleanEmail,
        passwordHash: userData.passwordHash,
        role: userData.role,
        phone: userData.phone || '',
        address: userData.address || '',
        city: userData.city || ''
      });
      return await newUser.save();
    }

    const db = this.readLocalDB();
    const id = 'usr_' + Math.random().toString(36).substr(2, 9);
    const newUser: LocalUser = {
      id,
      name: userData.name,
      email: cleanEmail,
      passwordHash: userData.passwordHash,
      role: userData.role,
      phone: userData.phone || '',
      address: userData.address || '',
      city: userData.city || '',
      createdAt: new Date().toISOString()
    };
    db.users.push(newUser);
    this.writeLocalDB(db);
    return {
      _id: id,
      ...newUser
    };
  }

  static async updateUserPassword(email: string, passwordHash: string): Promise<void> {
    const cleanEmail = email.toLowerCase().trim();
    if (this.isConnectedToMongo) {
      await UserModel.updateOne({ email: cleanEmail }, { passwordHash });
      return;
    }

    const db = this.readLocalDB();
    const user = db.users.find(u => u.email.toLowerCase() === cleanEmail);
    if (!user) return;
    user.passwordHash = passwordHash;
    this.writeLocalDB(db);
  }

  // ---------------------------------------------------------
  // 4. PRODUCTS ACTIONS
  // ---------------------------------------------------------

  static async getProducts(includeDrafts = false): Promise<Product[]> {
    if (this.isConnectedToMongo) {
      const query = includeDrafts ? {} : { status: { $ne: 'draft' } };
      const rows = await ProductModel.find(query).lean();
      return rows.map(normalizeProduct);
    }
    const all = this.readLocalDB().products.map(normalizeProduct);
    return includeDrafts ? all : all.filter((p) => p.status !== 'draft');
  }

  static async getProductById(id: string): Promise<Product | null> {
    if (this.isConnectedToMongo) {
      const found = await ProductModel.findOne({ id }).lean();
      return found ? normalizeProduct(found) : null;
    }
    const db = this.readLocalDB();
    const found = db.products.find(p => p.id === id);
    return found ? normalizeProduct(found) : null;
  }

  static async generateUniqueProductId(name: string): Promise<string> {
    const base = slugify(name).slice(0, 40).replace(/-+$/, '') || 'product';
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let attempt = 0; attempt < 25; attempt++) {
      const bytes = crypto.randomBytes(4);
      let suffix = '';
      for (const b of bytes) suffix += alphabet[b % alphabet.length];
      const candidate = `${base}-${suffix}`;
      if (!(await this.getProductById(candidate))) {
        return candidate;
      }
    }
    throw new Error('Could not allocate a unique product ID.');
  }

  static async createProduct(productData: Product): Promise<Product> {
    const normalized = normalizeProduct(productData);
    if (this.isConnectedToMongo) {
      const newProd = new ProductModel(normalized);
      const saved = await newProd.save();
      return normalizeProduct(saved);
    }

    const db = this.readLocalDB();
    db.products.push(normalized);
    this.writeLocalDB(db);
    return normalized;
  }

  static async updateProduct(id: string, updateData: Partial<Product>): Promise<Product | null> {
    if (this.isConnectedToMongo) {
      const updated = await ProductModel.findOneAndUpdate({ id }, { $set: updateData }, { new: true }).lean();
      return updated ? normalizeProduct(updated) : null;
    }

    const db = this.readLocalDB();
    const idx = db.products.findIndex(p => p.id === id);
    if (idx > -1) {
      db.products[idx] = normalizeProduct({ ...db.products[idx], ...updateData, id });
      this.writeLocalDB(db);
      return db.products[idx];
    }
    return null;
  }

  static async deleteProduct(id: string): Promise<boolean> {
    if (this.isConnectedToMongo) {
      const res = await ProductModel.deleteOne({ id });
      return res.deletedCount > 0;
    }

    const db = this.readLocalDB();
    const filtered = db.products.filter(p => p.id !== id);
    if (filtered.length < db.products.length) {
      db.products = filtered;
      this.writeLocalDB(db);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------
  // 4B. CATEGORIES ACTIONS
  // ---------------------------------------------------------

  private static async seedCategoriesIfEmpty(): Promise<void> {
    if (this.isConnectedToMongo) {
      await ProductModel.updateOne({ id: 'root-revival' }, { $set: { category: 'hair-oil' } });
      await ProductModel.updateOne({ id: 'mini-heart-soaps' }, { $set: { category: 'soap' } });
      const existing = await CategoryModel.find({
        $or: [
          { slug: { $in: DEFAULT_CATEGORIES.map((category) => category.slug) } },
          { id: { $in: DEFAULT_CATEGORIES.map((category) => category.id) } }
        ]
      }).lean();
      const existingKeys = new Set(
        existing.flatMap((category: any) => [String(category.id), String(category.slug)])
      );
      const missing = DEFAULT_CATEGORIES.filter(
        (category) => !existingKeys.has(category.id) && !existingKeys.has(category.slug)
      );
      if (missing.length > 0) await CategoryModel.insertMany(missing);
      await CategoryModel.deleteMany({ id: { $in: ['cat-hair', 'cat-gifts'] } });
      return;
    }
    const db = this.readLocalDB();
    const rootRevival = db.products.find((product) => product.id === 'root-revival');
    if (rootRevival) rootRevival.category = 'hair-oil';
    const miniHeartSoaps = db.products.find((product) => product.id === 'mini-heart-soaps');
    if (miniHeartSoaps) miniHeartSoaps.category = 'soap';
    const categories = db.categories || [];
    const existingKeys = new Set(categories.flatMap((category) => [category.id, category.slug]));
    const missing = DEFAULT_CATEGORIES.filter(
      (category) => !existingKeys.has(category.id) && !existingKeys.has(category.slug)
    );
    if (missing.length > 0) {
      db.categories = [...categories, ...missing];
    }
    db.categories = (db.categories || []).filter(
      (category) => category.id !== 'cat-hair' && category.id !== 'cat-gifts'
    );
    this.writeLocalDB(db);
  }

  static async getCategories(): Promise<Category[]> {
    if (this.isConnectedToMongo) {
      const rows = await CategoryModel.find({}).lean();
      return rows.map((c: any) => ({ id: c.id, name: c.name, slug: c.slug }));
    }
    const db = this.readLocalDB();
    return (db.categories || []).map((c) => ({ id: c.id, name: c.name, slug: c.slug }));
  }

  static async findCategoryBySlugOrName(value: string): Promise<Category | null> {
    const clean = value.trim().toLowerCase();
    const categories = await this.getCategories();
    return categories.find((c) => c.slug.toLowerCase() === clean || c.name.toLowerCase() === clean) || null;
  }

  static async createCategory(name: string): Promise<{ category?: Category; error?: string }> {
    const cleanName = name.trim();
    const baseSlug = slugify(cleanName);
    if (!cleanName || !baseSlug) {
      return { error: 'Category name must contain letters or numbers.' };
    }

    const existing = await this.getCategories();
    if (existing.some((c) => c.name.toLowerCase() === cleanName.toLowerCase())) {
      return { error: 'A category with this name already exists.' };
    }
    if (existing.some((c) => c.slug.toLowerCase() === baseSlug)) {
      return { error: 'A category with a matching slug already exists.' };
    }

    const category: Category = {
      id: `cat-${baseSlug}`,
      name: cleanName,
      slug: baseSlug
    };

    if (this.isConnectedToMongo) {
      await new CategoryModel(category).save();
      return { category };
    }

    const db = this.readLocalDB();
    db.categories = [...(db.categories || []), category];
    this.writeLocalDB(db);
    return { category };
  }

  static async deleteCategory(id: string): Promise<{ deleted: boolean; reason?: 'not_found' | 'in_use' }> {
    const categories = await this.getCategories();
    const target = categories.find((c) => c.id === id || c.slug === id);
    if (!target) {
      return { deleted: false, reason: 'not_found' };
    }

    const products = await this.getProducts(true);
    const inUse = products.some(
      (p) =>
        p.category.toLowerCase() === target.slug.toLowerCase() ||
        p.category.toLowerCase() === target.name.toLowerCase()
    );
    if (inUse) {
      return { deleted: false, reason: 'in_use' };
    }

    if (this.isConnectedToMongo) {
      const res = await CategoryModel.deleteOne({ id: target.id });
      return { deleted: res.deletedCount > 0, reason: res.deletedCount > 0 ? undefined : 'not_found' };
    }

    const db = this.readLocalDB();
    db.categories = (db.categories || []).filter((c) => c.id !== target.id);
    this.writeLocalDB(db);
    return { deleted: true };
  }

  // ---------------------------------------------------------
  // 4C. REVIEWS ACTIONS
  // ---------------------------------------------------------

  static async getReviews(productId?: string): Promise<Review[]> {
    if (this.isConnectedToMongo) {
      const query = productId ? { productId } : {};
      const rows = await ReviewModel.find(query).sort({ createdAt: -1 }).lean();
      return rows.map((r: any) => ({
        id: r.id,
        productId: r.productId,
        productName: r.productName,
        userId: r.userId || undefined,
        name: r.name,
        rating: r.rating,
        text: r.text,
        date: r.date,
        verified: Boolean(r.verified)
      }));
    }

    const db = this.readLocalDB();
    const list = [...(db.reviews || [])].reverse();
    return productId ? list.filter((r) => r.productId === productId) : list;
  }

  static async hasDeliveredOrderForProduct(productId: string, userId?: string, email?: string): Promise<boolean> {
    if (!userId && !email) return false;
    const cleanEmail = email ? email.toLowerCase().trim() : '';

    if (this.isConnectedToMongo) {
      const userOrConditions: any[] = [];
      if (userId) userOrConditions.push({ userId });
      if (cleanEmail) userOrConditions.push({ email: cleanEmail });
      const matchingOrder = await OrderModel.findOne({
        status: 'delivered',
        $or: userOrConditions,
        'items.product.id': productId
      }).lean();
      return !!matchingOrder;
    }

    const db = this.readLocalDB();
    return db.orders.some((order) => {
      if (order.status !== 'delivered') return false;
      const matchesUser =
        (!!userId && order.userId === userId) ||
        (!!cleanEmail && String(order.email || '').toLowerCase().trim() === cleanEmail);
      if (!matchesUser) return false;
      return Array.isArray(order.items) && order.items.some((item) => item?.product?.id === productId);
    });
  }

  static async createReview(input: {
    productId: string;
    productName: string;
    userId?: string;
    name: string;
    rating: number;
    text: string;
    verified: boolean;
  }): Promise<Review> {
    const review: Review = {
      id: `rev-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      productId: input.productId,
      productName: input.productName,
      userId: input.userId || undefined,
      name: input.name,
      rating: input.rating,
      text: input.text,
      date: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
      verified: input.verified
    };

    if (this.isConnectedToMongo) {
      await new ReviewModel({ ...review, userId: input.userId || '' }).save();
    } else {
      const db = this.readLocalDB();
      db.reviews = [...(db.reviews || []), review];
      this.writeLocalDB(db);
    }

    // Recompute aggregate product rating and count from persisted reviews.
    const productReviews = await this.getReviews(input.productId);
    if (productReviews.length > 0) {
      const sum = productReviews.reduce((acc, r) => acc + Number(r.rating || 0), 0);
      const avg = Math.round((sum / productReviews.length) * 10) / 10;
      await this.updateProduct(input.productId, {
        rating: avg,
        reviewsCount: productReviews.length
      });
    }

    return review;
  }

  // Atomically move stock. Negative delta reserves units; returns false if not enough remain.
  static async adjustStock(id: string, delta: number): Promise<boolean> {
    if (this.isConnectedToMongo) {
      if (delta < 0) {
        const updated = await ProductModel.findOneAndUpdate(
          { id, stock: { $gte: -delta } },
          { $inc: { stock: delta } },
          { new: true }
        );
        return !!updated;
      }
      const updated = await ProductModel.findOneAndUpdate(
        { id },
        { $inc: { stock: delta } },
        { new: true }
      );
      return !!updated;
    }

    const db = this.readLocalDB();
    const product = db.products.find(p => p.id === id);
    if (!product) return false;
    if (delta < 0 && product.stock < -delta) return false;

    product.stock = Math.max(0, product.stock + delta);
    this.writeLocalDB(db);
    return true;
  }

  // ---------------------------------------------------------
  // 5. ORDERS ACTIONS
  // ---------------------------------------------------------

  static async getOrders(): Promise<Order[]> {
    if (this.isConnectedToMongo) {
      return await OrderModel.find({}).sort({ createdAt: -1 });
    }
    const db = this.readLocalDB();
    return [...db.orders].reverse();
  }

  static async getOrderById(id: string): Promise<Order | null> {
    if (this.isConnectedToMongo) {
      return await OrderModel.findOne({ id });
    }
    const db = this.readLocalDB();
    return db.orders.find(o => o.id.toUpperCase() === id.toUpperCase()) || null;
  }

  static async getOrderByTrackingCode(code: string): Promise<Order | null> {
    const cleanCode = code.trim().toUpperCase();
    if (this.isConnectedToMongo) {
      return await OrderModel.findOne({ trackingCode: cleanCode });
    }
    const db = this.readLocalDB();
    return db.orders.find(order => order.trackingCode?.toUpperCase() === cleanCode) || null;
  }

  static async generateTrackingCode(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = createTrackingCode();
      if (!(await this.getOrderByTrackingCode(code))) return code;
    }
    throw new Error('Could not allocate a unique tracking code.');
  }

  static async backfillTrackingCodes(): Promise<void> {
    if (this.isConnectedToMongo) {
      const missing = await OrderModel.find({
        $or: [{ trackingCode: { $exists: false } }, { trackingCode: null }, { trackingCode: '' }]
      });
      for (const order of missing) {
        const trackingCode = await this.generateTrackingCode();
        await OrderModel.updateOne(
          { _id: order._id, $or: [{ trackingCode: { $exists: false } }, { trackingCode: null }, { trackingCode: '' }] },
          { $set: { trackingCode, lastUpdatedAt: order.lastUpdatedAt || order.createdAt || new Date() } }
        );
      }
      return;
    }

    const db = this.readLocalDB();
    const usedCodes = new Set(db.orders.map(order => order.trackingCode?.toUpperCase()).filter(Boolean));
    let changed = false;
    for (const order of db.orders) {
      if (order.trackingCode) continue;
      let trackingCode = createTrackingCode();
      while (usedCodes.has(trackingCode)) trackingCode = createTrackingCode();
      order.trackingCode = trackingCode;
      order.lastUpdatedAt = order.lastUpdatedAt || new Date().toISOString();
      usedCodes.add(trackingCode);
      changed = true;
    }
    if (changed) this.writeLocalDB(db);
  }

  static async generateOrderId(): Promise<string> {
    for (let attempt = 0; attempt < 25; attempt++) {
      const id = `GOH-${crypto.randomInt(100000, 1000000)}`;
      if (!(await this.getOrderById(id))) return id;
    }
    throw new Error('Could not allocate a unique order reference ID.');
  }

  static async getOrdersByEmailOrUser(email: string, userId?: string): Promise<Order[]> {
    const cleanEmail = email.toLowerCase().trim();
    if (this.isConnectedToMongo) {
      const query: any = { $or: [{ email: cleanEmail }] };
      if (userId) query.$or.push({ userId });
      return await OrderModel.find(query).sort({ createdAt: -1 });
    }

    const db = this.readLocalDB();
    return db.orders
      .filter(o => o.email.toLowerCase() === cleanEmail || (!!userId && o.userId === userId))
      .reverse();
  }

  static async createOrder(orderData: Order, userId?: string, idempotencyKey?: string): Promise<Order> {
    if (this.isConnectedToMongo) {
      const newOrder = new OrderModel({
        id: orderData.id,
        idempotencyKey: idempotencyKey || undefined,
        userId: userId || '',
        name: orderData.name,
        email: orderData.email,
        phone: orderData.phone,
        address: orderData.address,
        city: orderData.city,
        items: orderData.items,
        total: orderData.total,
        date: orderData.date,
        paymentMethod: 'cod',
        status: orderData.status || 'pending',
        trackingCode: orderData.trackingCode,
        lastUpdatedAt: orderData.lastUpdatedAt || new Date(),
        discountCode: orderData.discountCode || ''
      });
      await newOrder.save();
      return orderData;
    }

    const db = this.readLocalDB();
    const localOrder: Order = {
      ...orderData,
      userId: userId || '',
      paymentMethod: 'cod',
      status: orderData.status || 'pending'
    };
    if (idempotencyKey) (localOrder as Order & { idempotencyKey?: string }).idempotencyKey = idempotencyKey;
    db.orders.push(localOrder);
    this.writeLocalDB(db);
    return localOrder;
  }

  static async findOrderByIdempotencyKey(idempotencyKey: string): Promise<Order | null> {
    if (this.isConnectedToMongo) {
      return await OrderModel.findOne({ idempotencyKey }).lean();
    }
    const db = this.readLocalDB();
    return db.orders.find((order) => (order as Order & { idempotencyKey?: string }).idempotencyKey === idempotencyKey) || null;
  }

  static async subscribeNewsletter(email: string): Promise<{ created: boolean }> {
    const cleanEmail = email.toLowerCase().trim();
    if (this.isConnectedToMongo) {
      try {
        await NewsletterSubscriberModel.updateOne(
          { email: cleanEmail },
          { $setOnInsert: { email: cleanEmail, subscribedAt: new Date() } },
          { upsert: true }
        );
        return { created: true };
      } catch (err: any) {
        if (err?.code === 11000) return { created: false };
        throw err;
      }
    }

    const db = this.readLocalDB();
    const subscribers = db.newsletterSubscribers || [];
    if (subscribers.some((subscriber) => subscriber.email.toLowerCase() === cleanEmail)) {
      return { created: false };
    }
    subscribers.push({
      id: `sub-${crypto.randomBytes(6).toString('hex')}`,
      email: cleanEmail,
      subscribedAt: new Date().toISOString()
    });
    db.newsletterSubscribers = subscribers;
    this.writeLocalDB(db);
    return { created: true };
  }

  static async createContactMessage(input: { name: string; email: string; phone: string; message: string }): Promise<{ id: string }> {
    if (this.isConnectedToMongo) {
      const saved = await new ContactMessageModel(input).save();
      return { id: String(saved._id) };
    }
    const db = this.readLocalDB();
    const id = `contact-${crypto.randomBytes(6).toString('hex')}`;
    db.contactMessages = [
      ...(db.contactMessages || []),
      { id, ...input, createdAt: new Date().toISOString() }
    ];
    this.writeLocalDB(db);
    return { id };
  }

  static async updateOrderStatus(id: string, status: 'pending' | 'processing' | 'shipped' | 'delivered'): Promise<Order | null> {
    if (this.isConnectedToMongo) {
      return await OrderModel.findOneAndUpdate(
        { id },
        { $set: { status, lastUpdatedAt: new Date() } },
        { new: true }
      );
    }

    const db = this.readLocalDB();
    const idx = db.orders.findIndex(o => o.id === id);
    if (idx > -1) {
      db.orders[idx].status = status;
      db.orders[idx].lastUpdatedAt = new Date().toISOString();
      this.writeLocalDB(db);
      return db.orders[idx];
    }
    return null;
  }
}
