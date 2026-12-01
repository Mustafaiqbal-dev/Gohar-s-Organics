import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Product, Order } from '../types';
import { PRODUCTS } from '../data';

const LOCAL_DB_PATH = path.join(process.cwd(), 'data', 'local_db.json');
const DEFAULT_ADMIN_EMAIL = 'admin@goharsorganics.com';
const DEFAULT_ADMIN_PASSWORD = 'Admin@12345';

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
}

// Ensure local data directory exists
if (!fs.existsSync(path.join(process.cwd(), 'data'))) {
  fs.mkdirSync(path.join(process.cwd(), 'data'), { recursive: true });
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
  category: { type: String, enum: ['serum', 'soap', 'hair', 'gifts'], required: true },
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

const OrderSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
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
  discountCode: { type: String },
  createdAt: { type: Date, default: Date.now }
});

let OrderModel: any;
try {
  OrderModel = mongoose.model('Order', OrderSchema);
} catch (e) {
  OrderModel = mongoose.models.Order;
}

// ---------------------------------------------------------
// 2. DATABASE CONTROLLER: AUTO-ROUTING TO MONGO / LOCAL DB
// ---------------------------------------------------------

export class DBService {
  private static isConnectedToMongo = false;

  // Initialize Connection
  static async init(): Promise<void> {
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
          await ProductModel.insertMany(PRODUCTS);
          console.log('[DBService] MongoDB default products seeded successfully.');
        }
      } catch (err) {
        console.error('[DBService] Failed to connect to MongoDB, falling back to local storage:', err);
        this.isConnectedToMongo = false;
        this.initLocalDB();
      }
    } else {
      console.log('[DBService] No MONGODB_URI found. Utilizing secure local workspace JSON-file database fallback.');
      this.initLocalDB();
    }

    await this.seedAdmin();
  }

  // Create the store owner account once, from env (never through public signup)
  private static async seedAdmin(): Promise<void> {
    const email = (process.env.ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).toLowerCase().trim();
    const password = process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;

    try {
      const existing = await this.findUserByEmail(email);
      if (existing) {
        if (existing.role !== 'admin') {
          console.warn(`[DBService] User ${email} exists but is not an admin; skipping admin seed.`);
          return;
        }
        // When ADMIN_PASSWORD is set, keep the seeded admin's credentials in sync with .env.
        if (process.env.ADMIN_PASSWORD) {
          const matches = await bcrypt.compare(process.env.ADMIN_PASSWORD, existing.passwordHash);
          if (!matches) {
            await this.updateUserPassword(email, await bcrypt.hash(process.env.ADMIN_PASSWORD, 10));
            console.log(`[DBService] Synced admin password for ${email} from ADMIN_PASSWORD.`);
          }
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

      console.log(`[DBService] Seeded admin account: ${email}`);
      if (!process.env.ADMIN_PASSWORD) {
        console.warn('[DBService] Admin is using the default password "Admin@12345". Set ADMIN_PASSWORD in .env before deploying.');
      }
    } catch (err) {
      console.error('[DBService] Failed to seed admin account:', err);
    }
  }

  // Get current DB mode
  static getMode(): 'mongodb' | 'local' {
    return this.isConnectedToMongo ? 'mongodb' : 'local';
  }

  // Local JSON Database Operations
  private static initLocalDB(): void {
    if (!fs.existsSync(LOCAL_DB_PATH)) {
      const initialData: LocalDB = {
        users: [],
        products: PRODUCTS,
        orders: []
      };
      this.writeLocalDB(initialData);
      console.log('[DBService] Initialized local JSON database at:', LOCAL_DB_PATH);
    }
  }

  private static readLocalDB(): LocalDB {
    this.initLocalDB();
    try {
      const raw = fs.readFileSync(LOCAL_DB_PATH, 'utf-8');
      const db: LocalDB = JSON.parse(raw);
      return db;
    } catch (e) {
      console.error('[DBService] Failed to read local database, recreating empty:', e);
      return { users: [], products: PRODUCTS, orders: [] };
    }
  }

  private static writeLocalDB(data: LocalDB): void {
    // Write to a temp file then rename so a crash cannot leave a truncated JSON file.
    const tmpPath = `${LOCAL_DB_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, LOCAL_DB_PATH);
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

  static async getProducts(): Promise<Product[]> {
    if (this.isConnectedToMongo) {
      return await ProductModel.find({});
    }
    return this.readLocalDB().products;
  }

  static async getProductById(id: string): Promise<Product | null> {
    if (this.isConnectedToMongo) {
      return await ProductModel.findOne({ id });
    }
    const db = this.readLocalDB();
    return db.products.find(p => p.id === id) || null;
  }

  static async createProduct(productData: Product): Promise<Product> {
    if (this.isConnectedToMongo) {
      const newProd = new ProductModel(productData);
      await newProd.save();
      return productData;
    }

    const db = this.readLocalDB();
    db.products.push(productData);
    this.writeLocalDB(db);
    return productData;
  }

  static async updateProduct(id: string, updateData: Partial<Product>): Promise<Product | null> {
    if (this.isConnectedToMongo) {
      return await ProductModel.findOneAndUpdate({ id }, { $set: updateData }, { new: true });
    }

    const db = this.readLocalDB();
    const idx = db.products.findIndex(p => p.id === id);
    if (idx > -1) {
      db.products[idx] = { ...db.products[idx], ...updateData };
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

  static async createOrder(orderData: Order, userId?: string): Promise<Order> {
    if (this.isConnectedToMongo) {
      const newOrder = new OrderModel({
        id: orderData.id,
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
    db.orders.push(localOrder);
    this.writeLocalDB(db);
    return localOrder;
  }

  static async updateOrderStatus(id: string, status: 'pending' | 'processing' | 'shipped' | 'delivered'): Promise<Order | null> {
    if (this.isConnectedToMongo) {
      return await OrderModel.findOneAndUpdate({ id }, { $set: { status } }, { new: true });
    }

    const db = this.readLocalDB();
    const idx = db.orders.findIndex(o => o.id === id);
    if (idx > -1) {
      db.orders[idx].status = status;
      this.writeLocalDB(db);
      return db.orders[idx];
    }
    return null;
  }
}
