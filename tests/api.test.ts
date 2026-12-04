import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gohars-organics-test-'));
const tempDbPath = path.join(tempRoot, 'test_db.json');
const tempUploadsDir = path.join(tempRoot, 'uploads');

process.env.NODE_ENV = 'test';
process.env.LOCAL_DB_PATH = tempDbPath;
process.env.UPLOADS_DIR = tempUploadsDir;
process.env.JWT_SECRET = 'test-jwt-secret-key-at-least-16-chars';
process.env.ADMIN_EMAIL = 'admin-test@goharsorganics.com';
process.env.ADMIN_PASSWORD = 'TestAdmin!Password2026';
delete process.env.MONGODB_URI;

let app: any;
let DBService: any;
let adminToken = '';
let customerToken = '';
let customerId = '';

beforeAll(async () => {
  const dbMod = await import('../src/db/dbService');
  DBService = dbMod.DBService;
  await DBService.init();

  const serverMod = await import('../server');
  app = serverMod.app;

  // Sign in as provisioned admin
  const adminLogin = await request(app)
    .post('/api/auth/login')
    .send({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
      expectedRole: 'admin'
    });
  expect(adminLogin.status).toBe(200);
  adminToken = adminLogin.body.token;

  // Register a customer account
  const signup = await request(app)
    .post('/api/auth/signup')
    .send({
      name: 'Test Customer',
      email: 'customer-test@example.com',
      password: 'CustomerPass123'
    });
  expect(signup.status).toBe(201);
  customerToken = signup.body.token;
  customerId = signup.body.user.id;
}, 30000);

afterAll(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('Products validation, safer IDs, and draft visibility', () => {
  it('rejects invalid product payloads with 400 and field errors', async () => {
    const res = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Ab',
        price: -50,
        stock: -2,
        category: 'non-existent-category',
        image: '',
        description: ''
      });

    expect(res.status).toBe(400);
    expect(res.body.errors).toBeDefined();
    expect(res.body.errors.name).toBeTruthy();
    expect(res.body.errors.price).toBeTruthy();
    expect(res.body.errors.stock).toBeTruthy();
    expect(res.body.errors.category).toBeTruthy();
    expect(res.body.errors.image).toBeTruthy();
    expect(res.body.errors.description).toBeTruthy();
  });

  it('generates unique slug-based IDs for duplicate names and rejects ID changes on PUT', async () => {
    const payload = {
      name: 'Brightening Lotion',
      price: 1200,
      stock: 10,
      category: 'serum',
      image: '/images/hydra_glow_serum_1782659375871.jpg',
      description: 'Organic brightening botanical lotion.',
      status: 'active',
      isFeatured: true
    };

    const first = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(payload);
    expect(first.status).toBe(201);
    expect(first.body.id).toMatch(/^brightening-lotion-[a-z0-9]{4}$/);

    const second = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(payload);
    expect(second.status).toBe(201);
    expect(second.body.id).toMatch(/^brightening-lotion-[a-z0-9]{4}$/);
    expect(second.body.id).not.toBe(first.body.id);

    const attemptChangeId = await request(app)
      .put(`/api/products/${first.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'hijacked-id', price: 1300 });
    expect(attemptChangeId.status).toBe(400);
  });

  it('hides draft products from public catalog but includes them for admin', async () => {
    const draftRes = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Secret Draft Balm',
        price: 900,
        stock: 5,
        category: 'soap',
        image: '/images/Acne-Soap-2.jpeg',
        description: 'Draft formula under test.',
        status: 'draft',
        isFeatured: true
      });
    expect(draftRes.status).toBe(201);

    const publicList = await request(app).get('/api/products');
    expect(publicList.status).toBe(200);
    expect(publicList.body.some((p: any) => p.id === draftRes.body.id)).toBe(false);

    const adminList = await request(app)
      .get('/api/products?includeDrafts=true')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.status).toBe(200);
    expect(adminList.body.some((p: any) => p.id === draftRes.body.id)).toBe(true);
  });
});

describe('Admin authorization checks', () => {
  it('rejects non-admin and unauthenticated calls to admin-only endpoints', async () => {
    const unauthProd = await request(app).post('/api/products').send({ name: 'Test' });
    expect(unauthProd.status).toBe(401);

    const custProd = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ name: 'Test' });
    expect(custProd.status).toBe(403);

    const custCat = await request(app)
      .post('/api/categories')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ name: 'Toners' });
    expect(custCat.status).toBe(403);

    const custOrders = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(custOrders.status).toBe(403);

    const custUpload = await request(app)
      .post('/api/upload-image')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(custUpload.status).toBe(403);
  });
});

describe('Image upload validation', () => {
  it('allows admin PNG/JPG/WebP uploads up to 2MB and rejects invalid types or >2MB files', async () => {
    const tinyPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
    ]);
    const okRes = await request(app)
      .post('/api/upload-image')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('image', tinyPng, { filename: 'sample.png', contentType: 'image/png' });
    expect(okRes.status).toBe(201);
    expect(okRes.body.imageUrl).toMatch(/^\/uploads\/\d+-[a-f0-9]+\.png$/);

    const badTypeRes = await request(app)
      .post('/api/upload-image')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('image', Buffer.from('not-an-image'), { filename: 'note.txt', contentType: 'text/plain' });
    expect(badTypeRes.status).toBe(400);

    const tooLarge = Buffer.alloc(2 * 1024 * 1024 + 100, 0);
    const bigRes = await request(app)
      .post('/api/upload-image')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('image', tooLarge, { filename: 'big.jpg', contentType: 'image/jpeg' });
    expect(bigRes.status).toBe(400);
  });
});

describe('Order total recalculation, stock decrement/rollback, and tracking privacy', () => {
  it('recomputes order totals server-side and decrements stock', async () => {
    const prodA = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Recalc Serum',
        price: 1500,
        stock: 5,
        category: 'serum',
        image: '/images/Hydra-glow-Serum.jpeg',
        description: 'Serum for order total test.',
        status: 'active'
      });
    expect(prodA.status).toBe(201);

    // Send tampered price/total; server must ignore them and calculate 1500*2 = 3000 (free shipping >= 3000) - 10% WELCOME10 = 2700
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        name: 'Sana Alvi',
        email: 'customer-test@example.com',
        phone: '+923001234567',
        address: 'House 12, Block 4',
        city: 'Karachi',
        discountCode: 'WELCOME10',
        idempotencyKey: 'recalc-order-key-001',
        total: 1,
        items: [{ product: { id: prodA.body.id, price: 1 }, quantity: 2 }]
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.total).toBe(2700);
    expect(orderRes.body.trackingCode).toMatch(/^GO-/);

    const updatedProdA = await DBService.getProductById(prodA.body.id);
    expect(updatedProdA.stock).toBe(3);

    // Tracking endpoint must not expose customer name or order total
    const trackRes = await request(app).get(`/api/orders/track/${orderRes.body.trackingCode}`);
    expect(trackRes.status).toBe(200);
    expect(trackRes.body.name).toBeUndefined();
    expect(trackRes.body.total).toBeUndefined();
    expect(trackRes.body.email).toBeUndefined();
    expect(trackRes.body.phone).toBeUndefined();
    expect(trackRes.body.address).toBeUndefined();
    expect(trackRes.body.orderStatus).toBe('pending');
    expect(trackRes.body.itemCount).toBe(2);
  });

  it('rolls back reserved stock when a multi-item order fails or persistence throws', async () => {
    const prod1 = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rollback Soap One',
        price: 500,
        stock: 6,
        category: 'soap',
        image: '/images/Acne-Soap-2.jpeg',
        description: 'First item in rollback test.',
        status: 'active'
      });
    const prod2 = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rollback Soap Two',
        price: 500,
        stock: 1,
        category: 'soap',
        image: '/images/Acne-Soap-2.jpeg',
        description: 'Second item with limited stock.',
        status: 'active'
      });

    // Insufficient stock on second item -> 409 and first item stock untouched
    const failOrder = await request(app)
      .post('/api/orders')
      .send({
        name: 'Test Buyer',
        phone: '+923009998887',
        address: 'Street 1',
        city: 'Lahore',
        idempotencyKey: 'rollback-insufficient-key',
        items: [
          { id: prod1.body.id, quantity: 2 },
          { id: prod2.body.id, quantity: 3 }
        ]
      });
    expect(failOrder.status).toBe(409);
    expect((await DBService.getProductById(prod1.body.id)).stock).toBe(6);

    // Simulate createOrder failure after adjustStock succeeds -> reservation must roll back
    const origCreateOrder = DBService.createOrder;
    DBService.createOrder = async () => {
      throw new Error('Simulated DB write error');
    };
    try {
      const crashOrder = await request(app)
        .post('/api/orders')
        .send({
          name: 'Test Buyer',
          phone: '+923009998887',
          address: 'Street 1',
          city: 'Lahore',
          idempotencyKey: 'rollback-persist-key',
          items: [{ id: prod1.body.id, quantity: 2 }]
        });
      expect(crashOrder.status).toBe(500);
      expect((await DBService.getProductById(prod1.body.id)).stock).toBe(6);
    } finally {
      DBService.createOrder = origCreateOrder;
    }
  });
});

describe('Categories and verified product reviews', () => {
  it('provides the complete default category list', async () => {
    const res = await request(app).get('/api/categories');
    expect(res.status).toBe(200);
    expect(res.body.map((category: any) => category.name)).toEqual([
      'Serum',
      'Lotion',
      'Soap',
      'Facewash',
      'Hair Oil',
      'Body butter',
      'Scrub'
    ]);
  });

  it('supports adding/deleting categories and blocks deleting categories in use', async () => {
    const createCat = await request(app)
      .post('/api/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Serums' });
    expect(createCat.status).toBe(201);
    expect(createCat.body.slug).toBe('serums');

    const prod = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Custom Serum Product',
        price: 1800,
        stock: 4,
        category: 'serums',
        image: '/images/Hydra-glow-Serum.jpeg',
        description: 'Uses newly added category.'
      });
    expect(prod.status).toBe(201);

    const blockedDelete = await request(app)
      .delete(`/api/categories/${createCat.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(blockedDelete.status).toBe(409);

    await request(app)
      .delete(`/api/products/${prod.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    const okDelete = await request(app)
      .delete(`/api/categories/${createCat.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(okDelete.status).toBe(200);
  });

  it('sets verified=true on review only when user has a delivered order containing that product', async () => {
    const prod = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Review Target Cream',
        price: 1100,
        stock: 10,
        category: 'serum',
        image: '/images/Hydra-glow-Serum.jpeg',
        description: 'Product for verified review test.'
      });
    expect(prod.status).toBe(201);

    // Unverified before any delivered order
    const unverifiedRes = await request(app)
      .post(`/api/products/${prod.body.id}/reviews`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ name: 'Test Customer', rating: 5, text: 'Nice texture so far!' });
    expect(unverifiedRes.status).toBe(201);
    expect(unverifiedRes.body.verified).toBe(false);

    // Place order -> still pending, so still unverified
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        name: 'Test Customer',
        email: 'customer-test@example.com',
        phone: '+923001112233',
        address: 'Block B',
        city: 'Karachi',
        idempotencyKey: 'verified-review-order-key',
        items: [{ id: prod.body.id, quantity: 1 }]
      });
    expect(orderRes.status).toBe(201);

    // Mark order delivered
    const deliverRes = await request(app)
      .put(`/api/orders/${orderRes.body.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'delivered' });
    expect(deliverRes.status).toBe(200);

    // Now review by that user is verified: true
    const verifiedRes = await request(app)
      .post(`/api/products/${prod.body.id}/reviews`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ name: 'Test Customer', rating: 4, text: 'Delivered and loving the results!' });
    expect(verifiedRes.status).toBe(201);
    expect(verifiedRes.body.verified).toBe(true);
    expect(customerId).toBeTruthy();

    const listRes = await request(app).get(`/api/products/${prod.body.id}/reviews`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.length).toBe(2);
  });
});

describe('Newsletter and contact persistence', () => {
  it('stores valid newsletter subscriptions and rejects invalid addresses', async () => {
    const valid = await request(app)
      .post('/api/newsletter')
      .send({ email: 'subscriber@example.com' });
    expect(valid.status).toBe(201);

    const duplicate = await request(app)
      .post('/api/newsletter')
      .send({ email: 'subscriber@example.com' });
    expect(duplicate.status).toBe(200);

    const invalid = await request(app)
      .post('/api/newsletter')
      .send({ email: 'one@example.com,other@example.com' });
    expect(invalid.status).toBe(400);
  });

  it('validates and persists contact submissions', async () => {
    const res = await request(app)
      .post('/api/contact')
      .send({
        name: 'Test Visitor',
        email: 'visitor@example.com',
        phone: '+923001112233',
        message: 'Please help me choose a skincare routine.'
      });
    expect(res.status).toBe(201);
    expect(res.body.message).toBeTruthy();

    const invalid = await request(app)
      .post('/api/contact')
      .send({ name: 'A', email: 'bad', phone: '', message: '' });
    expect(invalid.status).toBe(400);
  });
});
