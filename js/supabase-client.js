// ============================================================================
// NARIUS By Abhinash - Supabase client
//
// Only the publishable (anon) key belongs in the browser. Row Level Security
// decides what a signed-in admin may read or write.
// ============================================================================

(function () {
  'use strict';

  const SUPABASE_URL = 'https://zytmizxkqrwgkaaqauop.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_S2ah9q9hFNBae2VBT7heEQ_EmkeDZef';

  const lib = window.supabase;
  if (!lib || typeof lib.createClient !== 'function') {
    // The CDN script failed to load (offline / blocked). Surface a clear error.
    console.error('Supabase library failed to load.');
    window.supabaseClient = null;
    return;
  }

  const client = lib.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'narius-auth'
    }
  });

  window.supabaseClient = client;
  // Legacy alias used across the app.
  window.supabase = client;
})();
