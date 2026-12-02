import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../functions/api/enquiry.js", import.meta.url), "utf8");
const { onRequest } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const request = (body, headers = {}) => new Request("https://dev.example/api/enquiry", {
  method: "POST", headers: { "content-type": "application/json", origin: "https://dev.example", ...headers },
  body: JSON.stringify(body)
});
const context = (request, env = {}) => ({ request, env });

test("requires consent and valid contact data", async () => {
  for (const body of [
    { formType: "personal", name: "A", email: "a@example.com" },
    { formType: "personal", name: "A", email: "bad", consent: true }
  ]) {
    const response = await onRequest(context(request(body), {}));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).accepted, false);
  }
});

test("rejects cross-origin requests", async () => {
  const response = await onRequest(context(request(
    { formType: "personal", name: "A", email: "a@example.com", consent: true },
    { origin: "https://attacker.example" }
  ), {}));
  assert.equal(response.status, 403);
});

test("does not claim delivery when sender configuration is absent", async () => {
  const response = await onRequest(context(request({
    formType: "personal", name: "A", email: "a@example.com", phone: "123",
    consent: true, answers: { q1: "sensitive" }
  }), {}));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).accepted, false);
});

test("sends allowlisted contact fields only and accepts only provider message IDs", async () => {
  const originalFetch = globalThis.fetch;
  let payload;
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body);
    return Response.json({ id: "email-id-123" }, { status: 200 });
  };
  try {
    const response = await onRequest(context(request({
      formType: "enterprise", name: "A", email: "a@example.com", organization: "Org",
      consent: true, answers: { q1: "sensitive" }, diagnostic: { score: 99 }
    }), { RESEND_API_KEY: "test-key", RESEND_FROM: "dev@example.com" }));
    assert.equal(response.status, 202);
    assert.equal((await response.json()).accepted, true);
    assert.deepEqual(payload.to, ["kbaker@kevinbakerinc.com"]);
    assert.match(payload.text, /Org/);
    assert.doesNotMatch(payload.text, /sensitive|99/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reports provider rejection without success", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: "rejected" }, { status: 403 });
  try {
    const response = await onRequest(context(request({
      formType: "personal", name: "A", email: "a@example.com", consent: true
    }), { RESEND_API_KEY: "test-key", RESEND_FROM: "dev@example.com" }));
    assert.equal(response.status, 502);
    assert.equal((await response.json()).accepted, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("both browser forms use consented contact-only endpoint submissions", async () => {
  const personal = await readFile(new URL("../personal-assessment.html", import.meta.url), "utf8");
  const enterprise = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const personalSubmit = /async function submitForm\(e\)\{([\s\S]*?)\n\}/.exec(personal)?.[1];
  const enterpriseSubmit = /async function submitForm\(e\)\{([\s\S]*?)\n\}/.exec(enterprise)?.[1];
  assert.ok(personalSubmit);
  assert.ok(enterpriseSubmit);
  assert.doesNotMatch(personal, /wpforms_ajax_submit/);
  assert.match(personalSubmit, /formType:'personal'.*consent:true/);
  assert.match(enterpriseSubmit, /formType:'enterprise'.*consent:true/);
  assert.doesNotMatch(enterpriseSubmit, /setTimeout/);
  assert.doesNotMatch(personalSubmit + enterpriseSubmit, /answers\s*:/);
  assert.match(personal, /id="contact-consent" required/);
  assert.match(enterprise, /id="enterprise-contact-consent" required/);
});
