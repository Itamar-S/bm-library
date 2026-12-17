# bm-library

Catalog of the yeshiva library: search a book and see the exact shelf in a 3D model of the library. Staff record which codes stand on each shelf on the mapping page (`mapping.html`).

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm run check      # format, lint (oxlint), types (tsc-rs), tests (vitest)
npm run build      # static site in dist/
```

## The librarian's page

`librarian.html` opens on a home screen with one large button per part (loans, books, people, sections, log, settings); the part is in the address, so the back button returns home (`src/librarian/parts.ts`). Less common actions are folded, and long lists show their first rows with a button for more.

## Data

- **Books**: edit `data/tblbooks2026.xlsx` and push. The *Catalog* workflow publishes it as `books.json` in the public Supabase Storage bucket `catalog`. It needs the `SUPABASE_SECRET_KEY` repository secret.
- **Shelf ranges**: saved from the mapping page into the Supabase table `shelf_submissions`. The newest row for each shelf wins.
- **Shelf counts per column**: `public/data/shelf_config.json`. **Floor plan**: `src/scene/model/room.ts`. **Section names**: `src/lib/sections.ts`.

The site loads books and shelves once, caches them in IndexedDB and only downloads again when the data changes. Search runs in a Web Worker.

## Deploy

The *Deploy* workflow builds and publishes to GitHub Pages on every push to `main`. One-time setup: Settings → Pages → Source: **GitHub Actions**.

## Access

- **Library code**: entered once per device before mapping shelves. **Librarian password**: opens `librarian.html`, where both codes are changed, library computers are set up and mapping can be undone.
- Database changes are in `supabase/migrations`. `supabase/access.test.sql` checks them on a throwaway database.
- First codes, in the Supabase SQL editor: `select app.set_code('librarian', '...');` and `select app.set_code('library', '...');`

## Test site

Work happens on the `dev` branch. The *Deploy* workflow also publishes it under `/test/`, connected to the separate test database. After a push to `dev`, run *Deploy* on `main`.

## Catalog

The catalog lives in the database table `books`. The librarian's page imports an Excel file (it shows what would change first), exports the whole catalog, and lists rows that need a look; an import can be undone from the action log. Visitors read it through the database function `catalog()`, which sends a returning visitor only what changed.

Until the first import, the site keeps reading the older `books.json`, which the *Catalog* workflow builds from `data/tblbooks2026.xlsx`.

### Single books

The librarian's page also finds, adds, edits and removes single books. `src/lib/numbers.ts` suggests the first free number of a sub-section or part and, when it is full, where it goes on. A number that is already taken is allowed after a warning. Books added on the site get ids above 1,000,000, so a later Excel file never lands on them. A work bound in another book always has that book's number. The database refuses to save over a change the librarian has not seen.

### Moving a range of numbers

`src/lib/moves.ts` works out the new numbers (keeping distances, closing gaps, or stepping over taken numbers) and the librarian's page shows every one of them, taken numbers and the effect on the map before anything changes. The database function `move_books()` receives exactly that plan, refuses it when a book changed since, moves bound works along, and records one action that can be undone. Shelf mapping is not changed.

## People

People stand in groups: year groups ("נ", "מט", newest first) and any others. The librarian's page imports them from Excel (columns שם משפחה, שם פרטי, טלפון, מחזור, שיעור), where a person is known by name and group, and edits people and groups; everything can be undone. Names are sent only to a device that entered the library code, even while the library is open for mapping; phone numbers only to the librarian. Never put a real list in this repository.

The catalog's sign-in button (`src/app/sign-in.ts`) is the one way in for everybody: choose a name, or enter the librarian's password. A library computer forgets the name after three idle minutes.

## Loans

A loan is one physical volume (`app.loans`); a work bound in another book is borrowed as that book. Borrowing and returning are on trust, under the name chosen on the device, and always need the library code once per device, even while the library is open for mapping. Without the code a book's page shows only whether it is out. A volume recorded with someone else can be taken over after a question, which closes the earlier loan. The librarian sees every loan with filters, extends and corrects them, and sets the days and the amount; going over the amount is a notice, never a block. A loan is late from the sunset that ends its last day.

## Messages

The librarian writes to everyone, a group or chosen people (`app.messages`, `app.message_people`), also straight from the lists of late people and of people over the amount. A person sees messages after choosing a name on a device that entered the library code; opening them marks them as read. There is no personal password, so messages are not private, and there are no notifications or replies.

## The map

Three views (`src/scene/navigation.ts`): the 3D model, a walk among the shelves and a flat plan with the way from the entrance. Holding Shift while the mouse moves turns the view, with no button pressed; the plan never turns. A click on a case lists its shelves, and a mapped shelf opens its books.

## Searching

Words are searched inside the open section, listed sub-section or shelf (`?in=100-199`), and without one the results are counted by section. A catalog number is an address: it is found in the whole library whatever section is open, with the numbers around it, or with its place when no book has it (`numberQuery`, `neighbors` in `src/lib/search.ts`).

### Referrals

Catalog cards such as "ירושלמי ראה תלמוד ירושלמי" are kept in `app.referrals`, not as books. `src/lib/referrals.ts` adds their searches to what was typed and shows both. A `name` counts when it is the whole search; a `word` is a second spelling, inside any search and in both directions. The librarian edits them under "ספרים". `supabase/data/20261218_referrals.sql` converted the entries once.

### Books in English

They stand at columns N1-N3, which are not mapped. Whoever chose a name can mark a book, or take the mark back (`mark_english`); its page then shows those columns.

## Sections

A section is the first digit of a book's number. Sub-sections hold one three-digit number or several in a row, and may be divided into parts. The librarian's page edits them (names, numbers, merging, splitting); every change is a new version in `app.section_trees` and can be undone. `src/lib/sections-default.json` is the library's original list, used until the database answers.
