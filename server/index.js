import { createApp } from './app.js';
import { openDb } from './db.js';

const env = process.env;
const port = Number(env.PORT) || 3000;
const production = env.NODE_ENV === 'production';
const db = openDb(env.DB_PATH || 'data/app.db');
const { app, bookings } = createApp(db, {
  production, baseUrl: env.BASE_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`, paystackKey: env.PAYSTACK_SECRET_KEY, trustProxy: Number(env.TRUST_PROXY) || 0,
});

const sweep = () => {
  try { bookings.sweep(); } catch (e) { console.error('Sweep failed:', e); }
};
sweep();
setInterval(sweep, 5 * 60e3).unref();

const server = app.listen(port, (err) => {
  if (err) { console.error(err.message); process.exit(1); }
  console.log(`Running on http://localhost:${port}`);
  if (!env.PAYSTACK_SECRET_KEY) console.log(production ? 'PAYSTACK_SECRET_KEY is missing: payments are off.' : 'Payments are simulated. No money moves.');
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.close(() => { db.close(); process.exit(0); }));
