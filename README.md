# Komawa

A marketplace that fills trucks on their return trip across Nigeria. Drivers post when they leave and when they head back. People with goods book that space and pay for one direction.

## Run it

Needs Node 24 or newer.

```
npm install
npm run seed     # optional: demo accounts, trips and loads
npm start        # http://localhost:3000
npm test
```

Demo accounts all use the password `demo1234`:

| Account | Phone |
| --- | --- |
| Cargo owner | 0700 000 0002 |
| Driver | 0700 000 0010 |
| Admin | 0700 000 0001 |

To start again, stop the server, delete the `data` folder and seed.

## How a booking works

`requested → accepted → paid → in transit → delivered`

- Either side can start: a cargo owner requests a trip, or a driver sends an offer on a posted load. The other side answers.
- Space is held once accepted. If payment doesn't arrive in 24 hours, the booking expires and the space is released.
- Phone numbers and addresses are shared only after payment.
- The driver enters the receiver's six-digit code to confirm delivery. That makes the payout due.
- A reported problem holds the payout until an admin settles it.
- Payouts and refunds are sent by hand (bank transfer, Paystack dashboard), then marked as done in `/admin`.

## Where things are

| File | What it does |
| --- | --- |
| `server/pricing.js` | Fees, plans and the payment window |
| `server/match.js` | Which trucks fit a route, including ones passing through |
| `server/bookings.js` | Every booking step |
| `server/app.js` | The API and pages |
| `server/cities.js` | Cities and coordinates |
| `public/` | Landing page (`index.html`) and app (`app.js`) |

Fee percentages and the Business price also appear as text in `public/index.html`. Change both places.

## Go live

1. Copy `.env.example` to `.env`. Set `NODE_ENV=production`, `BASE_URL` and `PAYSTACK_SECRET_KEY`.
2. In the Paystack dashboard, set the webhook to `https://<your-domain>/api/payments/webhook`.
3. Host it somewhere with a persistent disk (a `Dockerfile` is included). The database is one SQLite file at `DB_PATH`; back it up. Run a single server process.
4. Serve it over HTTPS. Set `TRUST_PROXY=1` if it sits behind a proxy.
5. Create your admin: `npm run create-admin -- <phone> <password> <name>`. Don't seed demo data.
