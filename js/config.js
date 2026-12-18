// Public settings for the page. Nothing here is secret: the publishable key only lets a visitor ask Supabase to sign
// in; every record and file is behind sign-in and the allowed list (takeoff.allowed_emails).
export const SUPABASE_URL = "https://bzhgzxctgeiyznjsxube.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_vgylcs9adJzbjWVZVSv8hA_aYEio-RW";
export const SCHEMA = "takeoff";
export const BUCKET = "takeoff";
export const PART_LIMIT_BYTES = 45 * 1024 * 1024; // Supabase free plan: 50 MB a file; keep a margin
