// The shared library on Supabase. Login, the sound list and approvals run here; sound files
// are downloaded and uploaded by the Rust side with the user's token (see src-tauri/src/library.rs).
import { createClient, type Session } from "@supabase/supabase-js";

export const SUPABASE_URL = "https://coiypemjteveidhwjssl.supabase.co";
// Publishable key: safe in the client, every table is behind RLS.
const SUPABASE_KEY = "sb_publishable_oNAo12cp_8u6-MVeq3WfEA_YGAL6JBa";
export const REDIRECT_URL = "soundboard://auth";

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { flowType: "pkce", detectSessionInUrl: false },
});

export type Profile = {
  id: string;
  discord_name: string;
  avatar_url: string | null;
  role: "admin" | "member";
  approved: boolean;
};

export type LibraryRow = {
  id: string;
  name: string;
  storage_path: string;
  uploader: string;
};

/** What the Rust side needs to reach Supabase as this user. */
export function remote(session: Session) {
  return { url: SUPABASE_URL, key: SUPABASE_KEY, token: session.access_token };
}
