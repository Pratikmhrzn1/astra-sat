# SAT backend

Express 4, TypeScript, Drizzle 0.30, Postgres, Zod 3. Start with `npm run dev` (port 4200). Migrations in `drizzle/` run on start; after changing the schema in `src/core/db/schema`, run `npm run db:generate`.

- `src/modules/auth` launch from Astra, refresh, logout, wallet status.
- `src/modules/billing` balance gate, test charges, AI usage log, reporter to Astra.
- `src/modules/practice`, `attempts`, `mistakes`, `analytics`, `taxonomy` the exam experience.
- `src/modules/ai` OpenRouter client (every call recorded) and the feedback prompts.
- `src/modules/import` the loader for `astra-sat` files (`POST /api/import/content`, `PUT /api/import/media`, key in `X-Import-Key`).

Settings are in `.env` (see `.env.example`) and checked at start. Tests (`npm test`) run against a real Postgres whose name ends in `_test`; the dev compose file starts one on port 5445.
