# bm-library

Catalog of the yeshiva library: search a book and see the exact shelf in a 3D model of the library. Staff record which codes stand on each shelf on the mapping page (`mapping.html`).

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm run check      # format, lint (oxlint), types (tsc-rs), tests (vitest)
npm run build      # static site in dist/
```

## Data

- **Books**: edit `data/tblbooks2026.xlsx` and push. The *Catalog* workflow publishes it as `books.json` in the public Supabase Storage bucket `catalog`. It needs the `SUPABASE_SECRET_KEY` repository secret.
- **Shelf ranges**: saved from the mapping page into the Supabase table `shelf_submissions`. The newest row for each shelf wins.
- **Shelf counts per column**: `public/data/shelf_config.json`. **Floor plan**: `public/data/library_map.svg`. **Section names**: `src/lib/sections.ts`.

The site loads books and shelves once, caches them in IndexedDB and only downloads again when the data changes. Search runs in a Web Worker.

## Deploy

The *Deploy* workflow builds and publishes to GitHub Pages on every push to `main`. One-time setup: Settings → Pages → Source: **GitHub Actions**.
