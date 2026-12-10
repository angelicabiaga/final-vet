// Login approval by EMAIL (see supabase/LOGIN_APPROVAL.sql).
//
// When someone logs in on a device that isn't trusted, the app calls
// "start": we email the account owner a link with Approve / Deny buttons.
// The new device waits ("status") until the owner taps Approve in the email.
//
// POST { action, ... }:
//   New device:
//     start   { userId, deviceName, location, siteUrl } -> emails the link.
//             Returns { available, requestId, secret, expiresAt, email }.
//     status  { requestId, secret } -> pending / approved / denied / expired.
//             "approved" is returned ONCE (then the request is marked used).
//     cancel  { requestId, secret }
//   Approve page (opened from the email link):
//     info    { requestId, token } -> device name, location, time, status.
//     answer  { requestId, token, approve }
//   My Profile -> Trusted Devices:
//     devices { userId }
//     revoke  { userId, deviceId }
//
// Uses the service role key: both tables have RLS with no policies, so the
// browser can never read or forge rows directly.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const APPROVAL_MINUTES = 10;
const DEVICE_COOKIE_NAME = "pawcruz_device_token";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function corsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Credentials": "true",
    "Vary": "Origin",
  };
}

function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const clip = (value: unknown, max = 120) => {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, max) : null;
};

const escapeHtml = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The approve link must only ever point at PawCruz itself (or localhost
// while developing) -- never at whatever site the caller claims, or a
// fake site could receive the approve token.
function approvalBaseUrl(requested: string): string {
  const fallback = (Deno.env.get("PUBLIC_SITE_URL") || "https://www.pawcruz.business").replace(/\/+$/, "");
  try {
    const url = new URL(requested);
    const host = url.hostname.toLowerCase();
    const allowed = host === "localhost" || host === "127.0.0.1"
      || host === new URL(fallback).hostname.toLowerCase()
      || host === "pawcruz.business" || host === "www.pawcruz.business";
    return allowed ? url.origin : fallback;
  } catch {
    return fallback;
  }
}

function maskEmail(email: string) {
  const [name, domain] = String(email || "").split("@");
  if (!domain) return email;
  const visible = name.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(1, name.length - 2))}@${domain}`;
}

function formatWhen(iso: string) {
  return new Date(iso).toLocaleString("en-PH", {
    timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

async function sendApprovalEmail(to: string, name: string, link: string, deviceName: string | null, location: string | null, when: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) throw new Error("RESEND_API_KEY is not configured.");
  const from = Deno.env.get("RESEND_FROM_EMAIL") || "PawCruz <onboarding@resend.dev>";

  // One detail per block (label above value) so it reads well on a phone.
  const detail = (label: string, value: string) => `
    <tr><td style="padding:12px 16px;border-bottom:1px solid #dcedf5">
      <div style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#7a8f99;margin-bottom:3px">${label}</div>
      <div style="font-size:15px;font-weight:700;color:#1d3a4a;line-height:1.4">${escapeHtml(value)}</div>
    </td></tr>`;

  const html = `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#eef7fb">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef7fb;padding:20px 10px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;border:1px solid #dceff6;font-family:Arial,Helvetica,sans-serif">
        <tr><td style="background:#2c7fb8;border-radius:16px 16px 0 0;padding:16px 22px;color:#ffffff;font-size:18px;font-weight:700">🐾 PawCruz</td></tr>
        <tr><td style="padding:24px 22px 8px">
          <h1 style="margin:0 0 10px;font-size:21px;line-height:1.3;color:#1d3a4a">Is this you trying to log in?</h1>
          <p style="margin:0;font-size:15px;line-height:1.55;color:#55707c">Hi ${escapeHtml(name || "there")}, someone entered the correct password for your PawCruz account on a new device.</p>
        </td></tr>
        <tr><td style="padding:16px 22px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f9fc;border:1px solid #dcedf5;border-radius:12px;border-collapse:separate">
            ${detail("Device", deviceName || "Unknown device")}
            ${detail("Location", location || "Unknown")}
            ${detail("Time", when)}
          </table>
        </td></tr>
        <tr><td style="padding:6px 22px 8px" align="center">
          <a href="${escapeHtml(link)}" style="display:block;background:#2c7fb8;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;padding:15px 20px;border-radius:12px;text-align:center">Review this login</a>
        </td></tr>
        <tr><td style="padding:12px 22px 0">
          <p style="margin:0;font-size:14px;line-height:1.55;color:#55707c">On the next page, tap <b>Yes, it's me</b> to let the device in, or <b>No, deny</b> to block it. The link expires in ${APPROVAL_MINUTES} minutes.</p>
        </td></tr>
        <tr><td style="padding:14px 22px 24px">
          <div style="background:#fdeeee;border-radius:10px;padding:12px 14px;font-size:14px;line-height:1.5;color:#a8342d"><b>Not you?</b> Deny it and change your password right away.</div>
        </td></tr>
      </table>
      <p style="margin:14px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#8aa0ab">PawCruz Veterinary Clinic · Ref ${escapeHtml(when)}</p>
    </td></tr>
  </table>
</body></html>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [to],
      // The time in the subject keeps each request its own email, so Gmail
      // doesn't fold it into older ones and hide it as "quoted text".
      subject: `PawCruz login request · ${when}`,
      html,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.message || data?.error || "The approval email could not be sent.");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed." }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) return json(req, { error: "Server is not configured." }, 500);
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const nowIso = new Date().toISOString();

    const requireUser = () => {
      const userId = String(body?.userId || "").trim();
      if (!UUID_RE.test(userId)) throw new Error("Invalid userId.");
      return userId;
    };

    // Request owned by the new device (proved by its secret).
    const loadBySecret = async () => {
      const requestId = String(body?.requestId || "").trim();
      const secret = String(body?.secret || "").trim();
      if (!UUID_RE.test(requestId) || !secret) return null;
      const { data } = await supabase.from("login_approval_requests").select("*").eq("id", requestId).maybeSingle();
      if (!data || data.secret_hash !== await sha256Hex(secret)) return null;
      return data;
    };

    // Request opened from the email link (proved by the email token).
    const loadByEmailToken = async () => {
      const requestId = String(body?.requestId || "").trim();
      const token = String(body?.token || "").trim();
      if (!UUID_RE.test(requestId) || !token) return null;
      const { data } = await supabase.from("login_approval_requests").select("*").eq("id", requestId).maybeSingle();
      if (!data || !data.approve_token_hash || data.approve_token_hash !== await sha256Hex(token)) return null;
      return data;
    };

    const expireIfLate = async (request: { id: string; status: string; expires_at: string }) => {
      if (request.status === "pending" && request.expires_at <= nowIso) {
        await supabase.from("login_approval_requests").update({ status: "expired" }).eq("id", request.id);
        return "expired";
      }
      return request.status;
    };

    if (action === "start") {
      const userId = requireUser();
      const { data: profile } = await supabase.from("profiles")
        .select("id,email,full_name,username,account_status").eq("id", userId).maybeSingle();
      if (!profile?.email) return json(req, { available: false });

      // One open request per account at a time.
      await supabase.from("login_approval_requests")
        .update({ status: "cancelled", responded_at: nowIso })
        .eq("user_id", userId).eq("status", "pending");

      const secret = randomSecret();
      const emailToken = randomSecret();
      const deviceName = clip(body?.deviceName, 80);
      const location = clip(body?.location, 120);
      const expiresAt = new Date(Date.now() + APPROVAL_MINUTES * 60 * 1000).toISOString();
      const { data: request, error: insertError } = await supabase.from("login_approval_requests").insert({
        user_id: userId,
        secret_hash: await sha256Hex(secret),
        approve_token_hash: await sha256Hex(emailToken),
        device_name: deviceName,
        location,
        user_agent: clip(req.headers.get("user-agent"), 400),
        expires_at: expiresAt,
      }).select("id").single();
      if (insertError) return json(req, { error: insertError.message }, 500);

      const base = approvalBaseUrl(req.headers.get("origin") || String(body?.siteUrl || ""));
      const link = `${base}/approve-login?r=${request.id}&t=${encodeURIComponent(emailToken)}`;
      try {
        await sendApprovalEmail(profile.email, profile.full_name || profile.username, link, deviceName, location, formatWhen(nowIso));
      } catch (emailError) {
        await supabase.from("login_approval_requests").update({ status: "cancelled" }).eq("id", request.id);
        throw emailError;
      }

      return json(req, { available: true, requestId: request.id, secret, expiresAt, email: maskEmail(profile.email) });
    }

    if (action === "status" || action === "cancel") {
      const request = await loadBySecret();
      if (!request) return json(req, { status: "invalid" });
      const current = await expireIfLate(request);
      if (current === "expired") return json(req, { status: "expired" });

      if (action === "cancel") {
        if (current === "pending") {
          await supabase.from("login_approval_requests")
            .update({ status: "cancelled", responded_at: nowIso }).eq("id", request.id);
        }
        return json(req, { status: "cancelled" });
      }

      if (current === "approved") {
        // Hand out "approved" only once, so the same request can't log in twice.
        const { data: used } = await supabase.from("login_approval_requests")
          .update({ status: "used" }).eq("id", request.id).eq("status", "approved").select("id");
        if (!used?.length) return json(req, { status: "used" });
        return json(req, { status: "approved", userId: request.user_id });
      }

      return json(req, { status: current });
    }

    if (action === "info" || action === "answer") {
      const request = await loadByEmailToken();
      if (!request) return json(req, { status: "invalid" });
      const current = await expireIfLate(request);

      if (action === "answer") {
        if (current !== "pending") return json(req, { status: current });
        const approve = body?.approve === true;
        const { data: updated } = await supabase.from("login_approval_requests")
          .update({ status: approve ? "approved" : "denied", responded_at: nowIso })
          .eq("id", request.id).eq("status", "pending").select("id");
        if (!updated?.length) return json(req, { status: "answered" });
        return json(req, { status: approve ? "approved" : "denied" });
      }

      return json(req, {
        status: current,
        deviceName: request.device_name,
        location: request.location,
        createdAt: request.created_at,
        expiresAt: request.expires_at,
      });
    }

    if (action === "devices") {
      const userId = requireUser();
      const rawToken = readCookie(req, DEVICE_COOKIE_NAME) || String(body?.deviceToken || "").trim();
      const callerHash = rawToken ? await sha256Hex(rawToken) : null;
      const { data, error } = await supabase.from("trusted_devices")
        .select("id,token_hash,device_name,user_agent,location,created_at,last_used_at,expires_at")
        .eq("user_id", userId).is("revoked_at", null).not("expires_at", "is", null).gt("expires_at", nowIso)
        .order("last_used_at", { ascending: false, nullsFirst: false });
      if (error) return json(req, { error: error.message }, 500);
      return json(req, {
        devices: (data || []).map((device) => ({
          id: device.id,
          name: device.device_name,
          userAgent: device.user_agent,
          location: device.location,
          createdAt: device.created_at,
          lastUsedAt: device.last_used_at,
          expiresAt: device.expires_at,
          current: Boolean(callerHash && device.token_hash === callerHash),
        })),
      });
    }

    if (action === "revoke") {
      const userId = requireUser();
      const deviceId = String(body?.deviceId || "").trim();
      if (!UUID_RE.test(deviceId)) return json(req, { error: "Invalid device." }, 400);
      const { error } = await supabase.from("trusted_devices")
        .update({ revoked_at: nowIso }).eq("id", deviceId).eq("user_id", userId);
      if (error) return json(req, { error: error.message }, 500);
      return json(req, { success: true });
    }

    return json(req, { error: "Unknown action." }, 400);
  } catch (error) {
    return json(req, { error: error instanceof Error ? error.message : "Unable to process the login approval." }, 500);
  }
});
