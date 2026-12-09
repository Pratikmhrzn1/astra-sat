# Astra SAT

The SAT part of Astra Cloud. Students open it from **astra-meta** (the Astra front door) and get a full exam experience: practice sets, topic exams, full adaptive mock tests with scoring, a mistakes notebook, an analytics dashboard, and AI help (answer feedback, a tutor chat, a written summary after each test). There is no login, sign-up or admin here: Astra owns accounts, and the institution's prepaid wallet pays for every AI call and finished test.

- `backend/` Express 4, Drizzle, Postgres, Zod 3. API on port 4200.
- `frontend/` React 18, Vite, Tailwind 3, KaTeX for maths. Dev on port 5176.

## How a student gets in

Astra signs a short-lived token and sends the student to `/launch#token=…`. The API checks it with Astra's public key, creates or updates the student, and starts a session (a 15-minute access token and a 30-day refresh cookie, never past the student's end date). Every renewal asks Astra whether the student is still allowed. See `backend/src/modules/auth`.

## Money

- Finished practice set, topic exam or mistake review: Rs 0.5. Full mock test: Rs 2, charged once when it is finished (or its timer ends) with at least one answer. Abandoned mocks are free. Prices are edited in Astra (Billing page).
- Every AI call is recorded in `ai_usage_events` (failures too) and charged at provider cost x exchange rate x markup. Failed calls are never charged.
- Charges are sent to Astra every 15 seconds and kept until Astra confirms them.
- When the wallet is at Rs 50 or less, only review stays open (results, mistakes, dashboard). New sets, mocks, chat and AI feedback answer 402 `BALANCE_INSUFFICIENT`.

## Loading questions

The team writes questions in **astra-editor** and exports an `astra-sat` file. Load it with:

```bash
cd backend
npm run import -- sat.json --url http://localhost:4200 --key $IMPORT_API_KEY [--media ./pictures] [--dry-run]
```

Run it again after a correction and questions update in place. Only published sets are shown to students. A small test file is in `backend/seed-assets/sat-sample.json`.

## Running it

```bash
cd backend
docker compose -f ../docker-compose.dev.yml up -d   # Postgres 5444 (dev) and 5445 (tests)
cp .env.example .env                                  # fill META_*, JWT_SECRET, IMPORT_API_KEY
npm install && npm run dev                            # API :4200, runs migrations on start
cd ../frontend && npm install && npm run dev          # http://localhost:5176
```

In astra-meta, set `SAT_URL=http://localhost:5176` and `SAT_SERVICE_KEY` (the same value as `META_SERVICE_KEY` here). Then open SAT from a student's services screen.

Checks: `npm run typecheck && npm test` in `backend` (needs the test Postgres up), `npm run build` in `frontend`.

Production: `cp .env.example .env`, fill `backend/.env`, then `docker compose up -d --build`. Put Caddy in front, sending the SAT address to the `web` service.
