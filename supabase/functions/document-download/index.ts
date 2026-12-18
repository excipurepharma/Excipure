// Excipure supplier platform: document download
//
// POST { "document_id": "<uuid>" } and get back { "url": "..." }, a link to the
// file that expires after a few minutes.
//
// Whether the caller may see the document is decided by the product_documents
// row level security policies: the row is read as the caller, so this function
// never repeats those rules. Every download by a signed-in user is logged in
// document_downloads so a leaked document can be traced.
//
// Deploy with JWT verification off: anonymous visitors may fetch public
// documents (TDS), and the function checks the caller's token itself.

import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const LINK_SECONDS = 300;

const ALLOWED_ORIGINS = [
  "https://excipurepharma.com",
  "https://www.excipurepharma.com",
  "http://localhost:3000",
];

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin":
      origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

// The role claimed inside a JWT, unverified. Only used to tell user tokens
// from API keys; auth.getUser below verifies a user token for real.
function tokenRole(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "="))).role ?? null;
  } catch {
    return null;
  }
}

const UUID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("Origin"));
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Use POST" });

  let documentId: unknown;
  try {
    ({ document_id: documentId } = await req.json());
  } catch {
    return reply(400, { error: "Send JSON: { \"document_id\": \"...\" }" });
  }
  if (typeof documentId !== "string" || !UUID.test(documentId)) {
    return reply(400, { error: "document_id must be a document's id" });
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // A signed-in caller sends "Bearer <user access token>". Anyone else sends
  // nothing, the legacy anon key, or a publishable key (sb_publishable_...).
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const signedIn = tokenRole(token) === "authenticated";

  const asCaller = createClient(url, anonKey, {
    global: signedIn ? { headers: { Authorization: `Bearer ${token}` } } : {},
    auth: { persistSession: false },
  });

  let userId: string | null = null;
  if (signedIn) {
    const { data, error } = await asCaller.auth.getUser(token);
    if (error || !data.user) return reply(401, { error: "Please sign in again" });
    userId = data.user.id;
  }

  // Row level security decides: no row means not allowed, or no such document.
  const { data: doc, error: docError } = await asCaller
    .from("product_documents")
    .select("id, doc_type, file_path, batch_number, revision")
    .eq("id", documentId)
    .maybeSingle();
  if (docError) return reply(500, { error: "Could not check access" });
  if (!doc) {
    return reply(signedIn ? 403 : 401, {
      error: signedIn
        ? "This document is not available to your account"
        : "Please sign in as a verified buyer to download this document",
    });
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

  if (userId) {
    const { data: buyerId } = await asCaller.rpc("my_buyer_id");
    const { error: logError } = await admin
      .from("document_downloads")
      .insert({ document_id: doc.id, user_id: userId, buyer_id: buyerId ?? null });
    // No log, no download: the audit trail must be complete.
    if (logError) return reply(500, { error: "Could not record the download" });
  }

  const extension = doc.file_path.split(".").pop()?.toLowerCase() ?? "pdf";
  const label = doc.batch_number ?? doc.revision ?? doc.id.slice(0, 8);
  const fileName = `${doc.doc_type}-${label}.${extension}`.replace(/[^\w.-]+/g, "_");

  const { data: signed, error: signError } = await admin.storage
    .from("documents")
    .createSignedUrl(doc.file_path, LINK_SECONDS, { download: fileName });
  if (signError || !signed) return reply(500, { error: "Could not prepare the file" });

  return reply(200, { url: signed.signedUrl, expires_in: LINK_SECONDS });
});
