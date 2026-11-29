// SignBridge cloud settings. See docs/SETUP_SUPABASE.md.
//
// Both values are PUBLIC by design (they ship to every browser); what protects
// the data is the row-level security in platform/supabase/migrations/.
// NEVER put the service_role / secret key here.
//
// Leave SUPABASE_URL empty to run download-only (no upload, no review page).

export const SUPABASE_URL = "";        // e.g. "https://abcdefghijklmnop.supabase.co"
export const SUPABASE_ANON_KEY = "";   // the "anon" / "publishable" key

// Shown to contributors in the consent text. Fill in before public launch.
export const DATA_REGION = "";         // e.g. "Europe (London)", the region chosen when creating the project
export const CONTACT = "";             // e.g. "signbridge@example.com"
