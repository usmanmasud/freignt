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

## Go live on Render

1. Push this repository to GitHub.
2. In Render, choose New > Blueprint and pick the repository. It reads `render.yaml`: one paid web service with a 1 GB disk for the database.
3. Open the service's Shell and create your admin: `node scripts/create-admin.js <phone> <password> <name>`. Don't add demo data.
4. To turn payments on, add `PAYSTACK_SECRET_KEY` under Environment. In the Paystack dashboard, set the webhook to `https://<your-address>/api/payments/webhook`.
5. With your own domain, set `BASE_URL` to it, for example `https://example.com`.

The database is one SQLite file on the disk, so run a single instance and keep backups. Any other host with a permanent disk also works; see `.env.example` for the settings.
