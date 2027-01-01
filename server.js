require("dotenv").config();
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const { v2: cloudinary } = require("cloudinary");
const { CloudinaryStorage } = require("multer-storage-cloudinary");
const path = require("path");

const app = express();
const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET;
if (isProduction && (!sessionSecret || sessionSecret.length < 32)) {
  throw new Error("SESSION_SECRET must be set to a random value of at least 32 characters in production.");
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : { rejectUnauthorized: false }
});

const money = (n) => "₦" + Number(n || 0).toLocaleString("en-NG");
const waNumber = (process.env.WHATSAPP_NUMBER || "2349079741387").replace(/\D/g, "");
const storeName = process.env.STORE_NAME || "COOL SMITH FOOTWEAR";

app.set("trust proxy", 1);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use(session({
  store: new PgSession({ pool, tableName: "user_sessions", createTableIfMissing: true }),
  secret: sessionSecret || "development-only-change-this-secret",
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 1000 * 60 * 60 * 24 * 7 }
}));

app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.storeName = storeName;
  res.locals.money = money;
  res.locals.cartCount = (req.session.cart || []).reduce((s, x) => s + x.qty, 0);
  res.locals.notice = req.session.notice || null;
  delete req.session.notice;
  next();
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const requireLogin = (req, res, next) => req.session.user ? next() : res.redirect("/login");
const requireAdmin = (req, res, next) => req.session.user?.role === "admin" ? next() : res.status(403).render("error", { title: "Access denied", message: "You do not have permission to view this page." });

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
      phone TEXT, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '',
      category TEXT NOT NULL, product_type TEXT NOT NULL DEFAULT 'Shoes',
      price NUMERIC(12,2) NOT NULL CHECK(price >= 0), sizes TEXT[] DEFAULT '{}',
      stock INTEGER NOT NULL DEFAULT 0, image_url TEXT DEFAULT '',
      image_urls TEXT[] NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE products ADD COLUMN IF NOT EXISTS image_urls TEXT[] NOT NULL DEFAULT '{}';
    UPDATE products SET image_urls=ARRAY[image_url] WHERE image_url <> '' AND cardinality(image_urls)=0;
    CREATE TABLE IF NOT EXISTS custom_design_requests (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      contact_phone TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Shoes',
      shoe_size TEXT NOT NULL DEFAULT '',
      budget NUMERIC(12,2),
      description TEXT NOT NULL,
      reference_images TEXT[] NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'New',
      admin_notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
      customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, phone TEXT NOT NULL,
      address TEXT NOT NULL, items JSONB NOT NULL, total NUMERIC(12,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      payment_status TEXT NOT NULL DEFAULT 'Awaiting proof',
      payment_status_detail TEXT NOT NULL DEFAULT 'Awaiting proof',
      payer_name TEXT, payer_account_name TEXT, payer_bank TEXT,
      transfer_amount NUMERIC(12,2), transfer_time TEXT, payment_proof_url TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS store_payment_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      account_name TEXT DEFAULT '', bank_name TEXT DEFAULT '',
      account_number TEXT DEFAULT '', payment_instructions TEXT DEFAULT '',
      account_image_url TEXT DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO store_payment_settings(id) VALUES(1) ON CONFLICT (id) DO NOTHING;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status_detail TEXT NOT NULL DEFAULT 'Awaiting proof';
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payer_name TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payer_account_name TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payer_bank TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS transfer_amount NUMERIC(12,2);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS transfer_time TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof_url TEXT;
  `);
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "";
  if (email && password) {
    const existing = await pool.query("SELECT id FROM users WHERE email=$1", [email]);
    if (!existing.rowCount) {
      const hash = await bcrypt.hash(password, 12);
      await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'admin')",
        [process.env.ADMIN_NAME || "Store Admin", email, hash]);
      console.log("Initial administrator account created.");
    }
  }
}

async function getProducts(where = "", params = []) {
  const result = await pool.query(`SELECT * FROM products ${where} ORDER BY created_at DESC`, params);
  return result.rows;
}

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});
let upload;
if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
  const storage = new CloudinaryStorage({
    cloudinary,
    params: { folder: "cool-smith-footwear", allowed_formats: ["jpg", "jpeg", "png", "webp"], transformation: [{ width: 1400, height: 1400, crop: "limit" }] }
  });
  upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });
} else {
  upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
}
function uploadedImage(req) {
  if (!req.file) return "";
  if (req.file.path) return req.file.path;
  if (req.file.buffer) return `data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}`;
  return "";
}
function uploadedImages(req) {
  return (req.files || []).map(file => {
    if (file.path) return file.path;
    if (file.buffer) return `data:${file.mimetype};base64,${file.buffer.toString("base64")}`;
    return "";
  }).filter(Boolean);
}

app.get("/health", (req, res) => res.json({ ok: true }));

app.get("/", async (req, res, next) => {
  try {
    const category = (req.query.category || "").trim();
    const q = (req.query.q || "").trim();
    const clauses = [];
    const params = [];
    if (category && ["Men", "Women", "Unisex", "Boys", "Girls"].includes(category)) {
      params.push(category); clauses.push(`category=$${params.length}`);
    }
    if (q) {
      params.push(`%${q}%`); clauses.push(`(name ILIKE $${params.length} OR description ILIKE $${params.length} OR product_type ILIKE $${params.length})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const products = await getProducts(where, params);
    res.render("home", { title: "Shop", products, categories: ["Men", "Women", "Unisex", "Boys", "Girls"], query: q });
  } catch (e) { next(e); }
});

app.get("/product/:id", async (req, res, next) => {
  try {
    const r = await pool.query("SELECT * FROM products WHERE id=$1", [req.params.id]);
    if (!r.rowCount) return res.status(404).render("error", { title: "Not found", message: "This product is no longer available." });
    res.render("product", { title: r.rows[0].name, product: r.rows[0] });
  } catch (e) { next(e); }
});

app.get("/register", (req, res) => res.render("auth", { title: "Create account", mode: "register", error: null }));
app.post("/register", authLimiter, async (req, res, next) => {
  try {
    const name = (req.body.name || "").trim();
    const email = (req.body.email || "").trim().toLowerCase();
    const phone = (req.body.phone || "").trim();
    const password = req.body.password || "";
    if (!name || !email || password.length < 8) return res.status(400).render("auth", { title: "Create account", mode: "register", error: "Enter your name, a valid email and a password of at least 8 characters." });
    const hash = await bcrypt.hash(password, 12);
    const r = await pool.query("INSERT INTO users(name,email,phone,password_hash) VALUES($1,$2,$3,$4) RETURNING id,name,email,role",
      [name, email, phone, hash]);
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = r.rows[0];
      req.session.notice = "Your account has been created.";
      res.redirect("/");
    });
  } catch (e) {
    if (e.code === "23505") return res.status(400).render("auth", { title: "Create account", mode: "register", error: "An account with that email already exists. Please log in." });
    next(e);
  }
});

app.get("/login", (req, res) => res.render("auth", { title: "Login", mode: "login", error: null }));
app.post("/login", authLimiter, async (req, res, next) => {
  try {
    const email = (req.body.email || "").trim().toLowerCase();
    const r = await pool.query("SELECT * FROM users WHERE email=$1", [email]);
    if (!r.rowCount || !(await bcrypt.compare(req.body.password || "", r.rows[0].password_hash))) {
      return res.status(400).render("auth", { title: "Login", mode: "login", error: "Email or password is incorrect." });
    }
    const u = r.rows[0];
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = { id: u.id, name: u.name, email: u.email, role: u.role };
      req.session.notice = "Welcome back.";
      res.redirect(u.role === "admin" ? "/admin" : "/");
    });
  } catch (e) { next(e); }
});
app.post("/logout", requireLogin, (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie("connect.sid", { path: "/" });
    res.redirect("/");
  });
});

app.get("/account", requireLogin, async (req, res, next) => {
  try {
    const [orders, designRequests] = await Promise.all([
      pool.query("SELECT * FROM orders WHERE user_id=$1 ORDER BY created_at DESC", [req.session.user.id]),
      pool.query("SELECT * FROM custom_design_requests WHERE user_id=$1 ORDER BY created_at DESC", [req.session.user.id])
    ]);
    res.render("account", { title: "My account", orders: orders.rows, designRequests: designRequests.rows });
  } catch (e) { next(e); }
});

app.post("/cart/add/:id", async (req, res, next) => {
  try {
    const r = await pool.query("SELECT id,name,price,image_url,stock,sizes FROM products WHERE id=$1", [req.params.id]);
    if (!r.rowCount) return res.redirect("/");
    const p = r.rows[0];
    const size = (req.body.size || (p.sizes || [])[0] || "").trim();
    const cart = req.session.cart || [];
    const existing = cart.find(x => x.id === p.id && x.size === size);
    if (existing) existing.qty += 1;
    else cart.push({ id: p.id, name: p.name, price: Number(p.price), image_url: p.image_url, size, qty: 1 });
    req.session.cart = cart;
    req.session.notice = "Added to your bag.";
    res.redirect(req.get("referer") || "/");
  } catch (e) { next(e); }
});
app.get("/cart", (req, res) => res.render("cart", { title: "Shopping bag", cart: req.session.cart || [] }));
app.post("/cart/update", (req, res) => {
  const cart = req.session.cart || [];
  for (const item of cart) {
    const qty = parseInt(req.body["qty_" + item.id + "_" + encodeURIComponent(item.size)] || item.qty, 10);
    item.qty = Math.max(1, Math.min(20, Number.isFinite(qty) ? qty : 1));
  }
  req.session.cart = cart;
  res.redirect("/cart");
});
app.post("/cart/remove/:index", (req, res) => {
  const cart = req.session.cart || [];
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index < 0 || index >= cart.length) return res.redirect("/cart");
  cart.splice(index, 1);
  req.session.cart = cart;
  res.redirect("/cart");
});

app.get("/checkout", requireLogin, (req, res) => {
  const cart = req.session.cart || [];
  if (!cart.length) return res.redirect("/cart");
  res.render("checkout", { title: "Checkout", cart, error: null });
});

app.post("/checkout", requireLogin, async (req, res, next) => {
  try {
    const cart = req.session.cart || [];
    if (!cart.length) return res.redirect("/cart");
    const ids = cart.map(x => x.id);
    const current = await pool.query("SELECT id,name,price,stock FROM products WHERE id=ANY($1::int[])", [ids]);
    const map = new Map(current.rows.map(x => [x.id, x]));
    let total = 0;
    const items = [];
    for (const item of cart) {
      const p = map.get(item.id);
      if (!p) continue;
      total += Number(p.price) * item.qty;
      items.push({ product_id: p.id, name: p.name, price: Number(p.price), size: item.size, quantity: item.qty });
    }
    if (!items.length) return res.redirect("/cart");
    const userResult = await pool.query("SELECT name,email,phone FROM users WHERE id=$1", [req.session.user.id]);
    const customer = userResult.rows[0];
    if (!customer) return res.status(401).redirect("/login");
    const phone = (req.body.phone || customer.phone || "").trim();
    const address = (req.body.address || "").trim();
    if (!phone || !address) return res.status(400).render("checkout", { title: "Checkout", cart, error: "Please enter your phone number and delivery address." });
    const order = await pool.query(
      "INSERT INTO orders(user_id,customer_name,customer_email,phone,address,items,total) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [req.session.user.id, customer.name, customer.email, phone, address, JSON.stringify(items), total]
    );
    req.session.cart = [];
    res.redirect(`/orders/${order.rows[0].id}/payment`);
  } catch (e) { next(e); }
});

app.get("/orders/:id/payment", requireLogin, async (req, res, next) => {
  try {
    const [orderResult, settingsResult] = await Promise.all([
      pool.query("SELECT * FROM orders WHERE id=$1 AND user_id=$2", [req.params.id, req.session.user.id]),
      pool.query("SELECT * FROM store_payment_settings WHERE id=1")
    ]);
    if (!orderResult.rowCount) return res.status(404).render("error", { title: "Order not found", message: "We could not find that order." });
    res.render("order-payment", { title: "Pay by bank transfer", order: orderResult.rows[0], settings: settingsResult.rows[0] || {}, error: null });
  } catch (e) { next(e); }
});

app.post("/orders/:id/payment-proof", requireLogin, upload.single("proof"), async (req, res, next) => {
  try {
    const orderResult = await pool.query("SELECT * FROM orders WHERE id=$1 AND user_id=$2", [req.params.id, req.session.user.id]);
    if (!orderResult.rowCount) return res.status(404).render("error", { title: "Order not found", message: "We could not find that order." });
    const { payer_name, payer_account_name, payer_bank, transfer_amount, transfer_time } = req.body;
    const proof = uploadedImage(req);
    if (!payer_name?.trim() || !payer_account_name?.trim() || !payer_bank?.trim() ||
        !transfer_amount || Number(transfer_amount) <= 0 || !transfer_time || !proof) {
      const settingsResult = await pool.query("SELECT * FROM store_payment_settings WHERE id=1");
      return res.status(400).render("order-payment", { title: "Pay by bank transfer", order: orderResult.rows[0], settings: settingsResult.rows[0] || {}, error: "Please complete all transfer details and upload your payment receipt image." });
    }
    await pool.query(
      `UPDATE orders SET payer_name=$1,payer_account_name=$2,payer_bank=$3,transfer_amount=$4,
       transfer_time=$5,payment_proof_url=$6,payment_status='Proof submitted',
       payment_status_detail='Awaiting owner verification' WHERE id=$7`,
      [payer_name.trim(), payer_account_name.trim(), payer_bank.trim(), Number(transfer_amount),
       transfer_time, proof, req.params.id]
    );
    req.session.notice = "Payment proof submitted. The store will verify your transfer.";
    res.redirect("/account");
  } catch (e) { next(e); }
});

app.get("/design-request", requireLogin, (req, res) => {
  res.render("design-request", { title: "Request a custom design", error: null });
});
app.post("/design-request", requireLogin, upload.array("reference_images", 8), async (req, res, next) => {
  try {
    const description = (req.body.description || "").trim();
    const phone = (req.body.phone || "").trim();
    const category = (req.body.category || "Shoes").trim();
    const size = (req.body.shoe_size || "").trim();
    const budget = req.body.budget ? Number(req.body.budget) : null;
    const images = uploadedImages(req);
    if (description.length < 15 || !phone || (budget !== null && (!Number.isFinite(budget) || budget < 0))) {
      return res.status(400).render("design-request", { title: "Request a custom design", error: "Please add a phone number and describe your design in at least 15 characters. Enter a valid budget if supplied." });
    }
    const userResult = await pool.query("SELECT name,email FROM users WHERE id=$1", [req.session.user.id]);
    if (!userResult.rowCount) return res.redirect("/login");
    const customer = userResult.rows[0];
    await pool.query(
      "INSERT INTO custom_design_requests(user_id,customer_name,customer_email,contact_phone,category,shoe_size,budget,description,reference_images) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [req.session.user.id, customer.name, customer.email, phone, category, size, budget, description, images]
    );
    req.session.notice = "Your custom design request has been sent. Our team will contact you.";
    res.redirect("/account");
  } catch (e) { next(e); }
});

app.get("/admin", requireAdmin, async (req, res, next) => {
  try {
    const [products, orders, settings, designRequests] = await Promise.all([
      pool.query("SELECT * FROM products ORDER BY created_at DESC"),
      pool.query("SELECT * FROM orders ORDER BY created_at DESC LIMIT 100"),
      pool.query("SELECT * FROM store_payment_settings WHERE id=1"),
      pool.query("SELECT * FROM custom_design_requests ORDER BY created_at DESC LIMIT 100")
    ]);
    res.render("admin", { title: "Admin dashboard", products: products.rows, orders: orders.rows, settings: settings.rows[0] || {}, designRequests: designRequests.rows });
  } catch (e) { next(e); }
});
app.post("/admin/products", requireAdmin, upload.array("images", 8), async (req, res, next) => {
  try {
    const { name, description, category, product_type, price, stock, sizes, image_url } = req.body;
    const images = [...uploadedImages(req), ...(image_url ? [image_url.trim()] : [])].slice(0, 8);
    const image = images[0] || "";
    await pool.query(
      "INSERT INTO products(name,description,category,product_type,price,stock,sizes,image_url,image_urls) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [name.trim(), description || "", category, product_type || "Shoes", Number(price), Math.max(0, Number(stock || 0)), (sizes || "").split(",").map(s => s.trim()).filter(Boolean), image, images]
    );
    req.session.notice = "Product added with " + images.length + " photo(s).";
    res.redirect("/admin");
  } catch (e) { next(e); }
});
app.post("/admin/products/:id/delete", requireAdmin, async (req, res, next) => {
  try {
    await pool.query("DELETE FROM products WHERE id=$1", [req.params.id]);
    req.session.notice = "Product deleted.";
    res.redirect("/admin");
  } catch (e) { next(e); }
});
app.post("/admin/products/:id", requireAdmin, upload.array("images", 8), async (req, res, next) => {
  try {
    const { name, description, category, product_type, price, stock, sizes, image_url } = req.body;
    const newImages = [...uploadedImages(req), ...(image_url ? [image_url.trim()] : [])].slice(0, 8);
    const image = newImages[0] || "";
    await pool.query(
      "UPDATE products SET name=$1,description=$2,category=$3,product_type=$4,price=$5,stock=$6,sizes=$7,image_url=CASE WHEN $8='' THEN image_url ELSE $8 END,image_urls=CASE WHEN cardinality($9::text[]) = 0 THEN image_urls ELSE $9::text[] END WHERE id=$10",
      [name.trim(), description || "", category, product_type || "Shoes", Number(price), Math.max(0, Number(stock || 0)), (sizes || "").split(",").map(s => s.trim()).filter(Boolean), image, newImages, req.params.id]
    );
    req.session.notice = "Product updated.";
    res.redirect("/admin");
  } catch (e) { next(e); }
});

app.post("/admin/design-requests/:id", requireAdmin, async (req, res, next) => {
  try {
    const allowed = ["New", "Reviewing", "Quoted", "Accepted", "Declined", "Completed"];
    const status = req.body.status;
    if (allowed.includes(status)) {
      await pool.query("UPDATE custom_design_requests SET status=$1,admin_notes=$2 WHERE id=$3", [status, (req.body.admin_notes || "").trim(), req.params.id]);
    }
    res.redirect("/admin#custom-designs");
  } catch (e) { next(e); }
});

app.post("/admin/payment-settings", requireAdmin, upload.single("account_image"), async (req, res, next) => {
  try {
    const { account_name, bank_name, account_number, payment_instructions, account_image_url } = req.body;
    const image = uploadedImage(req) || account_image_url || "";
    await pool.query(
      `UPDATE store_payment_settings SET account_name=$1,bank_name=$2,account_number=$3,
       payment_instructions=$4,account_image_url=CASE WHEN $5='' THEN account_image_url ELSE $5 END,
       updated_at=NOW() WHERE id=1`,
      [account_name || "", bank_name || "", account_number || "", payment_instructions || "", image]
    );
    req.session.notice = "Bank transfer details updated.";
    res.redirect("/admin");
  } catch (e) { next(e); }
});
app.post("/admin/orders/:id/payment-status", requireAdmin, async (req, res, next) => {
  try {
    const allowed = ["Proof submitted", "Verified", "Rejected"];
    if (allowed.includes(req.body.payment_status)) {
      await pool.query("UPDATE orders SET payment_status=$1,payment_status_detail=$1 WHERE id=$2", [req.body.payment_status, req.params.id]);
    }
    res.redirect("/admin");
  } catch (e) { next(e); }
});
app.post("/admin/orders/:id/status", requireAdmin, async (req, res, next) => {
  try {
    const allowed = ["Pending", "Processing", "Shipped", "Delivered", "Cancelled"];
    if (allowed.includes(req.body.status)) await pool.query("UPDATE orders SET status=$1 WHERE id=$2", [req.body.status, req.params.id]);
    res.redirect("/admin");
  } catch (e) { next(e); }
});

app.use((req, res) => res.status(404).render("error", { title: "Page not found", message: "We could not find that page." }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render("error", { title: "Something went wrong", message: "Please try again. If the problem continues, contact the store." });
});

const port = process.env.PORT || 3000;
initDb().then(() => app.listen(port, () => console.log(`${storeName} running on ${port}`)))
  .catch(err => { console.error("Startup/database error:", err); process.exit(1); });
