// Public settings. The key is Supabase's publishable (anon) key: it is meant to ship to browsers,
// and row-level security decides what it may do. VITE_SUPABASE_URL / VITE_SUPABASE_KEY override
// both, e.g. for a fork with its own project.
export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? "https://mucdqrhtmyzhwxrtushp.supabase.co";
export const SUPABASE_KEY: string =
  import.meta.env.VITE_SUPABASE_KEY ?? "sb_publishable_DTSGPDVx8L3oDMipvca-9Q_Ac227DmM";
