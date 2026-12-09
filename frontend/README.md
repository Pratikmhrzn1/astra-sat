# SAT web app

React 18, Vite, Tailwind 3, TanStack Query, zustand. Student screens only: dashboard, practice sets, mock test, exam player, results and review, mistakes, progress, settings. Maths shows through KaTeX (`$…$` in question text). Pages are in `src/features`, shared pieces in `src/shared`.

`npm run dev` serves on 5176 and forwards `/api` and `/uploads` to the API on 4200. Students arrive at `/launch#token=…` from Astra; there is no login page. `npm run build` type-checks and builds.
