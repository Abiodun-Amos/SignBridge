// SignBridge cloud settings. See docs/SETUP_SUPABASE.md.
//
// Both values are PUBLIC by design (they ship to every browser); what protects
// the data is the row-level security in platform/supabase/migrations/.
// NEVER put the service_role / secret key here.
//
// Leave SUPABASE_URL empty to run download-only (no upload, no review page).

export const SUPABASE_URL = "https://mlsiijngmdzwipyidxpf.supabase.co";        // e.g. "https://abcdefghijklmnop.supabase.co"
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1sc2lpam5nbWR6d2lweWlkeHBmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5NjYxMTMsImV4cCI6MjExMTU0MjExM30.55827GMSU6CXO8th2o-UASbI84wd9ok_t9DHBrojp2w";   // the "anon" / "publishable" key

// Shown to contributors in the consent text. Fill in before public launch.
export const DATA_REGION = "Europe";         // e.g. "Europe (London)", the region chosen when creating the project
export const CONTACT = "abiodun.amosola@gmail.com";             // e.g. "signbridge@example.com"
