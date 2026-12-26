# COOL SMITH FOOTWEAR — Full-stack store

A Node.js + Express + EJS ecommerce application with Neon PostgreSQL, customer accounts, admin product/order management, persistent sessions, Cloudinary image uploads, and manual bank/OPay transfer with payment-proof submission and owner verification.

## 1. What is included

- Public storefront and category/search filtering
- Customer registration, login, logout and order history
- Shopping cart stored in the server session
- Checkout that creates an order in Neon and sends a WhatsApp order link
- Admin dashboard to create, edit and delete products
- Admin order list and status updates
- Password hashing with bcrypt
- PostgreSQL-backed sessions
- Optional Cloudinary product image storage
- Render deployment blueprint

## 2. Run locally

Requires Node.js 20+ and a Neon PostgreSQL database.

```bash
npm install
cp .env.example .env
```

Fill in `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `WHATSAPP_NUMBER` in `.env`. Use a randomly generated `SESSION_SECRET` with at least 32 characters (for example, generate one with a password manager). Never commit `.env` or share these values. Production startup will stop if `SESSION_SECRET` is missing or too short. Then:

```bash
npm run dev
```

Open `http://localhost:3000`.

The database tables are created automatically when the server starts. The first administrator is created from the `ADMIN_*` environment variables if that email does not already exist.

## 3. Neon database

1. Create a project at Neon.
2. Copy the pooled connection string from the Neon dashboard.
3. Add it as `DATABASE_URL` in your local `.env` and Render environment variables.
4. Keep `sslmode=require` in the connection string.

## 4. Cloudinary product images

Render's local filesystem is temporary, so use Cloudinary for product photos. Create a Cloudinary account and add `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` to Render. Without these values, the admin form still supports an image URL.

## 5. GitHub

Create a new empty GitHub repository, then from this project folder:

```bash
git init
git add .
git commit -m "Build COOL SMITH FOOTWEAR store"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/cool-smith-footwear.git
git push -u origin main
```

Never commit `.env`. It is excluded by `.gitignore`.

## 6. Render deployment

1. Push this folder to GitHub.
2. In Render, choose **New + → Blueprint** and select the repository (or create a Web Service with `npm install` / `npm start`).
3. Set `DATABASE_URL` to the Neon connection string.
4. Set `ADMIN_NAME`, `ADMIN_EMAIL`, and a strong `ADMIN_PASSWORD`.
5. Set `BASE_URL` to the Render URL, for example `https://your-store.onrender.com`.
6. Add Cloudinary credentials for reliable product uploads.
7. Deploy. Render will run the app using `npm start`.

## 7. Manual bank / OPay transfer

The owner enters the receiving account name, bank or wallet name (for example OPay), account number, instructions and an optional account-details picture in the admin dashboard. Customers see these details after checkout and submit their transfer details and proof image. The owner must independently confirm that the money arrived before marking the payment verified. The app does not automatically verify bank transfers.

## Important production checklist

- Set a unique, randomly generated `SESSION_SECRET` of at least 32 characters in Render before deploying; the server now refuses production startup without it.
- Change the initial admin password and keep all credentials in Render environment variables, never in GitHub.
- Use HTTPS (Render provides it).
- Configure a real business email and privacy/returns/delivery policies before launch.
- Test registration, checkout, bank/OPay transfer proof submission, image uploads and admin access.
- Consider adding email verification, password reset and an order notification email before a high-volume launch.
- This source package is ready for configuration and deployment, but it is not itself already published. You must connect your own GitHub, Neon and Render accounts and enter their credentials in the relevant dashboards.
