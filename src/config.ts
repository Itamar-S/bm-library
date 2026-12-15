// Public settings. The key is Supabase's publishable (anon) key: it is meant to ship to browsers,
// and row-level security decides what it may do. VITE_SUPABASE_URL / VITE_SUPABASE_KEY override
// both, e.g. for a fork with its own project.
const LIVE_URL = "https://mucdqrhtmyzhwxrtushp.supabase.co";
export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? LIVE_URL;
export const SUPABASE_KEY: string =
  import.meta.env.VITE_SUPABASE_KEY ?? "sb_publishable_DTSGPDVx8L3oDMipvca-9Q_Ac227DmM";

export const IS_TEST = SUPABASE_URL !== LIVE_URL;
/** The test site may share an address with the live one, so whatever a browser stores is kept apart. */
export const STORE = IS_TEST ? `bm-library-${new URL(SUPABASE_URL).hostname.split(".")[0]}` : "bm-library";
/** books.json; the test site reads the live catalog unless it has its own. */
export const BOOKS_URL = `${import.meta.env.VITE_BOOKS_FROM ?? SUPABASE_URL}/storage/v1/object/public/catalog/books.json`;
