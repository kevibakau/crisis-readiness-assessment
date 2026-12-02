const DESTINATION = "kbaker@kevinbakerinc.com";
const ALLOWED_TYPES = new Set(["personal", "enterprise"]);
const MAX_FIELD = 500;

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function clean(value, max = MAX_FIELD) {
  return typeof value === "string" ? value.replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, max) : "";
}

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return json({ accepted: false, message: "Method not allowed." }, 405);
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    return json({ accepted: false, message: "Request origin is not allowed." }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ accepted: false, message: "JSON request required." }, 415);
  }

  const length = Number(request.headers.get("content-length") || 0);
  if (length > 8192) return json({ accepted: false, message: "Request is too large." }, 413);
  let input;
  try { input = await request.json(); } catch { return json({ accepted: false, message: "Invalid request." }, 400); }
  if (!input || !ALLOWED_TYPES.has(input.formType) || input.consent !== true) {
    return json({ accepted: false, message: "A supported enquiry type and consent are required." }, 400);
  }

  const name = clean(input.name, 120);
  const email = clean(input.email, 254);
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (!name || !emailOk) return json({ accepted: false, message: "Please provide a name and valid email address." }, 400);

  // Deliberately construct a fresh allowlisted payload; assessment answers and arbitrary fields are discarded.
  const fields = input.formType === "personal"
    ? { phone: clean(input.phone, 50) }
    : { organization: clean(input.organization, 160) };
  const text = [
    "New KBC crisis assessment enquiry",
    `Assessment type: ${input.formType}`,
    `Name: ${name}`,
    `Email: ${email}`,
    ...Object.entries(fields).filter(([, value]) => value).map(([key, value]) => `${key}: ${value}`)
  ].join("\n");

  if (!env.RESEND_API_KEY || !env.RESEND_FROM) {
    return json({ accepted: false, message: "Enquiry delivery is not configured yet. Please try again later or use the contact email shown." }, 503);
  }

  try {
    const delivery = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "authorization": `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: [DESTINATION],
        reply_to: email,
        subject: `KBC ${input.formType} crisis assessment enquiry`,
        text
      }),
      signal: AbortSignal.timeout(10000)
    });
    const result = await delivery.json().catch(() => ({}));
    if (!delivery.ok || typeof result.id !== "string" || !result.id) {
      return json({ accepted: false, message: "The delivery service did not accept the enquiry. Please try again later." }, 502);
    }
    return json({ accepted: true }, 202);
  } catch {
    return json({ accepted: false, message: "The delivery service could not be reached. Please try again later." }, 502);
  }
}
