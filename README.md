# AH Lab: Vercel backend + Hostiq WhatsApp gateway

## 1. Backend (folder `backend`)
1. Firebase console > Project settings > Service accounts > Generate new private key. Put the JSON (or its base64) in `FIREBASE_SERVICE_ACCOUNT`.
2. Copy `.env.example` to Vercel Environment Variables and fill every value (long random secrets).
3. `vercel deploy --prod` from the `backend` folder.
4. Run `npm test` in `backend` to check it locally (uses a fake database, nothing real is touched).

Routes: see the comment at the top of `api/index.js`.

## 2. WhatsApp gateway (folder `wa-gateway`)
1. In Hostiq make a new project, kind `gateway`, and upload this folder. Hostiq installs the packages.
2. Add a `.env` to the project: `WA_GATEWAY_SECRET` (same as Vercel) and `VERCEL_API` (your Vercel URL).
3. Start it, scan the QR in Hostiq. About 30 seconds after the free tunnel link appears, `gateway/main` in Firebase holds it. Every restart with a new link updates it again.
Test locally: `npm test` in `wa-gateway`.

## 3. Moving the apps over (do in this order)
1. Deploy the backend and check `/api/health`.
2. Change the frontends: replace `FIREBASE_URL` with `https://<backend>/api/db`, and send `Authorization: Bearer <token>` from `POST /api/staff/login` on every request. The URL shape (`/<path>.json?...`) is unchanged.
3. Portal (`Result.html`): use `/api/portal/login`, `/api/portal/reports`, `/api/portal/report?test=` instead of reading Firebase.
4. For the slip page, call `POST /api/staff/serial {mmdd}` instead of the read-then-write counter.
5. Only when every page works: publish `database.rules.json` (deny all). Doing it earlier breaks the apps that still talk to Firebase directly.

## 4. Auto "report ready" WhatsApp (no browser needed)
wa.js asks the backend every 30s for newly published reports and messages each patient once, even if the lab page is closed.
The very first check only records the reports already published, so old patients are never messaged. Needs PORTAL_URL on Vercel.
The lab HTML needs no change for this (do not use the earlier patched AH-lab.html).

## 5. Portal on Netlify (folder `portal`)
Upload the folder contents to Netlify (index.html at the root). Link previews use og-image.png (title, description, logo). Set PORTAL_URL on Vercel to https://ah-labatory.netlify.app.

## 6. Your sites
- https://ahlab.netlify.app : slip only (staff 1010)
- https://ali-ah-lab.netlify.app : main LIS, reports, slips, admin (staff 1010, admin 4148)
- https://ah-labatory.netlify.app : patient result view
All three are already in ALLOWED_ORIGINS. When a new slip is made on either site, wa.js sends the "thanks, tests submitted" message within 30s.
Until the Vercel link exists the HTML files keep talking to Firebase directly; they need only the base-URL swap later.

## 7. Firebase stays open (no locking)
- Backend: leave FIREBASE_SERVICE_ACCOUNT empty; FIREBASE_DB_URL alone is enough.
- Gateway without Vercel: in the Hostiq project .env set FIREBASE_URL and PORTAL_URL (leave VERCEL_API empty). It writes its link and sends the slip / report-ready messages straight from Firebase.
- ah-labatory.netlify.app keeps reading Firebase directly. Nothing to change there.

## 8. No env vars needed
Settings are written in `backend/lib/config.js` and `wa-gateway/config.js` (Firebase link, passwords, site links, secrets). Just deploy / upload.
The WA_GATEWAY_SECRET is the same in both files. Add `VERCEL_API: 'https://<your-vercel-link>'` to wa-gateway/config.js once the backend is live (optional).
