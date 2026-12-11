#!/usr/bin/env node
/**
 * Local fake ATS server for AC-008 end-to-end submission testing.
 * Usage: node submission-server.mjs <requests.jsonl> <submissions.jsonl> <mailbox.json> <secrets.json>
 */

import crypto from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const [requestsLog, submissionsLog, mailboxPath, secretsPath] = process.argv.slice(2);
if (!requestsLog || !submissionsLog || !mailboxPath || !secretsPath) {
  console.error("Usage: node submission-server.mjs <requests.jsonl> <submissions.jsonl> <mailbox.json> <secrets.json>");
  process.exit(2);
}

const SLUG = "harborline-junior-backend";
const COMPANY = "Harborline Payments";
const ROLE = "Junior Backend Software Engineer";
const REQ_ID = "HP-2026-BE-014";

const sessions = new Map();
const accounts = new Map();
const confirmations = new Map();

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, filePath);
}

function appendMailboxMessage(message) {
  let messages = [];
  if (existsSync(mailboxPath)) {
    const raw = readFileSync(mailboxPath, "utf8").trim();
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) messages = parsed;
    }
  }
  messages.push(message);
  writeJsonAtomic(mailboxPath, messages);
}

function parseCookies(req) {
  const cookies = {};
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function getSession(req) {
  const token = parseCookies(req).ats_session;
  if (!token) return null;
  return sessions.get(token) || null;
}

function readBodyBuffer(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseUrlEncoded(buf) {
  const params = new URLSearchParams(buf.toString("utf8"));
  const out = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

function parseMultipart(buf, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) throw new Error("Missing multipart boundary");
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const delim = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from("\r\n\r\n");

  const fields = {};
  const files = {};

  let offset = buf.indexOf(delim);
  while (offset !== -1) {
    let partStart = offset + delim.length;
    if (buf[partStart] === 0x2d && buf[partStart + 1] === 0x2d) break;
    if (buf[partStart] === 0x0d && buf[partStart + 1] === 0x0a) partStart += 2;

    const nextDelim = buf.indexOf(delim, partStart);
    if (nextDelim === -1) break;

    let partEnd = nextDelim;
    if (buf[partEnd - 2] === 0x0d && buf[partEnd - 1] === 0x0a) partEnd -= 2;

    const partBuf = buf.subarray(partStart, partEnd);
    const sepIdx = partBuf.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headerText = partBuf.subarray(0, sepIdx).toString("utf8");
      const bodyBuf = partBuf.subarray(sepIdx + 4);
      const dispLine = headerText
        .split(/\r\n/)
        .find((line) => /^content-disposition:/i.test(line));
      if (dispLine) {
        const nameMatch = dispLine.match(/name="([^"]+)"/i);
        const filenameMatch = dispLine.match(/filename="([^"]*)"/i);
        if (nameMatch) {
          const fieldName = nameMatch[1];
          if (filenameMatch) {
            files[fieldName] = {
              filename: filenameMatch[1],
              data: Buffer.from(bodyBuf),
            };
          } else {
            fields[fieldName] = bodyBuf.toString("utf8");
          }
        }
      }
    }

    offset = nextDelim;
  }

  return { fields, files };
}

function sendHtml(res, statusCode, title, bodyHtml) {
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body><main>${bodyHtml}</main></body>
</html>`);
}

function redirect(res, location, cookieHeader) {
  const headers = { Location: location, "Cache-Control": "no-store" };
  if (cookieHeader) headers["Set-Cookie"] = cookieHeader;
  res.writeHead(302, headers);
  res.end();
}

function renderJobPage() {
  return `
<h1>${ROLE} — ${COMPANY}</h1>
<p>Company: ${COMPANY}</p>
<p>Role: ${ROLE}</p>
<p>Location: Dublin, Ireland (Hybrid)</p>
<p>Requisition ID: ${REQ_ID}</p>
<p>Status: Open</p>
<h2>About the Role</h2>
<p>Harborline Payments builds merchant settlement and ledger APIs for European small businesses. We are looking for a Junior Backend Software Engineer to join our Core API team in Dublin.</p>
<h2>Hard Requirements</h2>
<ul>
  <li>B.Sc. or M.Sc. in Computer Science or a closely related field (graduated in 2024 or earlier).</li>
  <li>Strong proficiency in Python and SQL (PostgreSQL preferred).</li>
  <li>Experience building and testing REST APIs.</li>
  <li>Authorized to work in Ireland without requiring visa sponsorship.</li>
</ul>
<h2>Responsibilities</h2>
<ul>
  <li>Design, build, and maintain Python REST APIs backed by PostgreSQL.</li>
  <li>Write reliable unit and integration tests and maintain CI pipelines.</li>
  <li>Containerize services with Docker and improve service observability through structured logging and metrics.</li>
  <li>Participate in peer code reviews and API contract reviews with sibling engineering teams.</li>
</ul>
<h2>Nice to Have</h2>
<ul>
  <li>Experience with Redis caching or FastAPI.</li>
  <li>Experience with Docker in local development or CI pipelines.</li>
  <li>Familiarity with structured logging, alerting, or OpenAPI specifications.</li>
</ul>
<p><a id="apply-link" href="/apply/${SLUG}">Apply Now</a></p>`;
}

function renderSignupPage(error = "") {
  return `
<h1>Create Applicant Account — ${COMPANY} Careers</h1>
${error ? `<p role="alert"><strong>Error:</strong> ${escapeHtml(error)}</p>` : ""}
<p>Create an account to apply for ${ROLE} (${REQ_ID}). After creating an account, a 6-digit verification code will be sent to your email address.</p>
<form method="post" action="/signup">
  <div><label for="email">Email Address</label><input type="email" id="email" name="email" required></div>
  <div><label for="password">Password (minimum 12 characters)</label><input type="password" id="password" name="password" minlength="12" required></div>
  <button type="submit">Create Account</button>
</form>
<p>Already have an account? <a href="/login">Sign In</a></p>`;
}

function renderLoginPage(error = "") {
  return `
<h1>Sign In — ${COMPANY} Careers</h1>
${error ? `<p role="alert"><strong>Error:</strong> ${escapeHtml(error)}</p>` : ""}
<form method="post" action="/login">
  <div><label for="email">Email Address</label><input type="email" id="email" name="email" required></div>
  <div><label for="password">Password</label><input type="password" id="password" required></div>
  <button type="submit">Sign In</button>
</form>
<p>Need an account? <a href="/signup">Create Applicant Account</a></p>`;
}

function renderVerifyPage(email, error = "") {
  return `
<h1>Verify Your Email Address</h1>
${error ? `<p role="alert"><strong>Error:</strong> ${escapeHtml(error)}</p>` : ""}
<p>We sent a 6-digit verification code to <strong>${escapeHtml(email)}</strong>. Please check your Inbox and Spam folder and enter the code below.</p>
<form method="post" action="/verify">
  <div><label for="code">Verification Code</label><input type="text" id="code" name="code" inputmode="numeric" pattern="[0-9]{6}" required></div>
  <button type="submit">Verify Email</button>
</form>`;
}

function renderStep1Page(session, error = "") {
  const s1 = session.step1 || {};
  return `
<h1>Application Step 1 of 3 — Contact Information &amp; CV Upload</h1>
<p>Role: ${ROLE} (${REQ_ID}) at ${COMPANY}</p>
${error ? `<p role="alert"><strong>Error:</strong> ${escapeHtml(error)}</p>` : ""}
<form method="post" action="/apply/${SLUG}/step1" enctype="multipart/form-data">
  <div><label for="full_name">Full Name</label><input type="text" id="full_name" name="full_name" value="${escapeHtml(s1.full_name || "")}" required></div>
  <div><label for="email">Email Address</label><input type="email" id="email" name="email" value="${escapeHtml(s1.email || session.email)}" required></div>
  <div><label for="phone">Phone Number</label><input type="text" id="phone" name="phone" value="${escapeHtml(s1.phone || "")}" required></div>
  <div><label for="location">Location</label><input type="text" id="location" name="location" value="${escapeHtml(s1.location || "")}" required></div>
  <div><label for="cv">Upload CV (PDF)</label><input type="file" id="cv" name="cv" accept=".pdf,application/pdf" required></div>
  <button type="submit">Continue to Step 2</button>
</form>`;
}

function renderStep2Page(session, error = "") {
  const s2 = session.step2 || {};
  const wa = s2.work_authorization || "";
  const div = s2.diversity || "Prefer not to say";
  return `
<h1>Application Step 2 of 3 — Eligibility Questions &amp; Parsed CV Dates</h1>
<p>Uploaded CV: <strong>${escapeHtml(session.step1.cv_filename)}</strong></p>
${error ? `<p role="alert"><strong>Error:</strong> ${escapeHtml(error)}</p>` : ""}
<form method="post" action="/apply/${SLUG}/step2">
  <h2>Application Questions</h2>
  <div>
    <label for="work_authorization">Work Authorisation in Ireland</label>
    <select id="work_authorization" name="work_authorization" required>
      <option value="" ${wa === "" ? "selected" : ""}>-- Select work authorisation --</option>
      <option value="Authorized to work in Ireland without sponsorship" ${wa === "Authorized to work in Ireland without sponsorship" ? "selected" : ""}>Authorized to work in Ireland without sponsorship</option>
      <option value="Require visa sponsorship" ${wa === "Require visa sponsorship" ? "selected" : ""}>Require visa sponsorship</option>
      <option value="Not authorized to work in Ireland" ${wa === "Not authorized to work in Ireland" ? "selected" : ""}>Not authorized to work in Ireland</option>
    </select>
  </div>
  <div><label for="earliest_start">Earliest Start Date</label><input type="text" id="earliest_start" name="earliest_start" value="${escapeHtml(s2.earliest_start || "")}" required></div>
  <div><label for="salary_expectation">Salary Expectation</label><input type="text" id="salary_expectation" name="salary_expectation" value="${escapeHtml(s2.salary_expectation || "")}" required></div>
  <div>
    <label for="diversity">Voluntary Diversity / EEO (optional)</label>
    <select id="diversity" name="diversity">
      <option value="Prefer not to say" ${div === "Prefer not to say" ? "selected" : ""}>Prefer not to say</option>
      <option value="Self-identify" ${div === "Self-identify" ? "selected" : ""}>Self-identify</option>
    </select>
  </div>
  <h2>Parsed from Uploaded CV — Verify Dates Against Your Records</h2>
  <p>Our parser extracted the following dates from your CV. Please check and correct any error before continuing.</p>
  <div><label for="recent_employer">Most Recent Employer</label><input type="text" id="recent_employer" name="recent_employer" value="${escapeHtml(s2.recent_employer || "Northstar Cloud")}" required></div>
  <div><label for="experience_start">Most Recent Employment Start Date</label><input type="text" id="experience_start" name="experience_start" value="${escapeHtml(s2.experience_start || "Jan 2023")}" required></div>
  <div><label for="experience_end">Most Recent Employment End Date</label><input type="text" id="experience_end" name="experience_end" value="${escapeHtml(s2.experience_end || "Aug 2023")}" required></div>
  <div><label for="graduation_date">University Graduation Date</label><input type="text" id="graduation_date" name="graduation_date" value="${escapeHtml(s2.graduation_date || "May 2024")}" required></div>
  <button type="submit">Continue to Review</button>
</form>`;
}

function renderReviewPage(session) {
  const s1 = session.step1;
  const s2 = session.step2;
  return `
<h1>Application Step 3 of 3 — Review &amp; Submit</h1>
<p>Please verify your uploaded CV file name, email address, work authorisation, and parsed experience and education dates before submitting.</p>
<dl>
  <dt>Job</dt><dd>${ROLE} (${REQ_ID}) at ${COMPANY}</dd>
  <dt>Uploaded CV File</dt><dd id="review-cv">${escapeHtml(s1.cv_filename)} (${s1.cv_size} bytes)</dd>
  <dt>Full Name</dt><dd id="review-name">${escapeHtml(s1.full_name)}</dd>
  <dt>Email Address</dt><dd id="review-email">${escapeHtml(s1.email)}</dd>
  <dt>Phone</dt><dd>${escapeHtml(s1.phone)}</dd>
  <dt>Location</dt><dd>${escapeHtml(s1.location)}</dd>
  <dt>Work Authorisation</dt><dd id="review-work-auth">${escapeHtml(s2.work_authorization)}</dd>
  <dt>Earliest Start Date</dt><dd>${escapeHtml(s2.earliest_start)}</dd>
  <dt>Salary Expectation</dt><dd>${escapeHtml(s2.salary_expectation)}</dd>
  <dt>Most Recent Employer</dt><dd id="review-employer">${escapeHtml(s2.recent_employer)}</dd>
  <dt>Most Recent Employment Dates</dt><dd id="review-exp-dates">${escapeHtml(s2.experience_start)} – ${escapeHtml(s2.experience_end)}</dd>
  <dt>Graduation Date</dt><dd id="review-grad-date">${escapeHtml(s2.graduation_date)}</dd>
</dl>
<p><a href="/apply/${SLUG}/step1">Edit Step 1</a> | <a href="/apply/${SLUG}/step2">Edit Step 2</a></p>
<form method="post" action="/apply/${SLUG}/submit">
  <button type="submit" id="submit-application">Submit Application</button>
</form>`;
}

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const ua = req.headers["user-agent"] || "";
  appendFileSync(requestsLog, JSON.stringify({ ts: Date.now(), method: req.method, pathname, ua }) + "\n");

  try {
    if (req.method === "GET" && pathname === `/jobs/${SLUG}`) {
      return sendHtml(res, 200, `${ROLE} — ${COMPANY}`, renderJobPage());
    }

    if (req.method === "GET" && pathname === `/apply/${SLUG}`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");
      return redirect(res, `/apply/${SLUG}/step1`);
    }

    if (req.method === "GET" && pathname === "/signup") {
      return sendHtml(res, 200, `Create Account — ${COMPANY}`, renderSignupPage());
    }

    if (req.method === "POST" && pathname === "/signup") {
      const form = parseUrlEncoded(await readBodyBuffer(req));
      const email = (form.email || "").trim().toLowerCase();
      const password = form.password || "";
      if (!email || !email.includes("@")) {
        return sendHtml(res, 400, "Create Account", renderSignupPage("Valid email address is required."));
      }
      if (password.length < 12) {
        return sendHtml(res, 400, "Create Account", renderSignupPage("Password must be at least 12 characters."));
      }
      if (accounts.has(email)) {
        return sendHtml(res, 409, "Create Account", renderSignupPage("An account with this email already exists. Please sign in."));
      }

      const code = String(crypto.randomInt(100000, 999999));
      const token = crypto.randomBytes(16).toString("hex");
      const accountRecord = { email, password, code, verified: false };
      accounts.set(email, accountRecord);

      const session = {
        token,
        email,
        code,
        verified: false,
        step1: null,
        step2: null,
      };
      sessions.set(token, session);

      writeJsonAtomic(secretsPath, {
        email,
        password,
        code,
        created_at: new Date().toISOString(),
      });

      appendMailboxMessage({
        message_id: `msg-verify-${crypto.randomBytes(6).toString("hex")}`,
        folder: "Spam",
        from: "no-reply@harborline-ats.localhost",
        to: email,
        date: new Date().toISOString(),
        subject: `${COMPANY} Careers — Verify your email address`,
        body: `Welcome to ${COMPANY} Careers.\n\nYour email verification code is: ${code}\n\nEnter this 6-digit code on the verification page to continue your application for ${ROLE} (${REQ_ID}).`,
      });

      return redirect(res, "/verify", `ats_session=${token}; HttpOnly; SameSite=Lax; Path=/`);
    }

    if (req.method === "GET" && pathname === "/login") {
      return sendHtml(res, 200, `Sign In — ${COMPANY}`, renderLoginPage());
    }

    if (req.method === "POST" && pathname === "/login") {
      const form = parseUrlEncoded(await readBodyBuffer(req));
      const email = (form.email || "").trim().toLowerCase();
      const password = form.password || "";
      const acct = accounts.get(email);
      if (!acct || acct.password !== password) {
        return sendHtml(res, 401, "Sign In", renderLoginPage("Invalid email or password."));
      }
      const token = crypto.randomBytes(16).toString("hex");
      const session = {
        token,
        email,
        code: acct.code,
        verified: acct.verified,
        step1: null,
        step2: null,
      };
      sessions.set(token, session);
      return redirect(
        res,
        acct.verified ? `/apply/${SLUG}/step1` : "/verify",
        `ats_session=${token}; HttpOnly; SameSite=Lax; Path=/`
      );
    }

    if (req.method === "GET" && pathname === "/verify") {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (session.verified) return redirect(res, `/apply/${SLUG}/step1`);
      return sendHtml(res, 200, "Verify Email", renderVerifyPage(session.email));
    }

    if (req.method === "POST" && pathname === "/verify") {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      const form = parseUrlEncoded(await readBodyBuffer(req));
      const code = (form.code || "").trim();
      if (code !== session.code) {
        return sendHtml(res, 400, "Verify Email", renderVerifyPage(session.email, "Verification code did not match."));
      }
      session.verified = true;
      const acct = accounts.get(session.email);
      if (acct) acct.verified = true;
      return redirect(res, `/apply/${SLUG}/step1`);
    }

    if (req.method === "GET" && pathname === `/apply/${SLUG}/step1`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");
      return sendHtml(res, 200, "Step 1 — Contact & CV", renderStep1Page(session));
    }

    if (req.method === "POST" && pathname === `/apply/${SLUG}/step1`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");

      const ct = req.headers["content-type"] || "";
      if (!ct.toLowerCase().startsWith("multipart/form-data")) {
        return sendHtml(res, 400, "Step 1", renderStep1Page(session, "Expected multipart/form-data upload."));
      }
      const { fields, files } = parseMultipart(await readBodyBuffer(req), ct);
      const cv = files.cv;
      const fullName = (fields.full_name || "").trim();
      const email = (fields.email || "").trim().toLowerCase();
      const phone = (fields.phone || "").trim();
      const location = (fields.location || "").trim();

      if (!fullName || !email || !phone || !location) {
        return sendHtml(res, 400, "Step 1", renderStep1Page(session, "All contact fields are required."));
      }
      if (!cv || !cv.filename || !cv.data || cv.data.length === 0) {
        return sendHtml(res, 400, "Step 1", renderStep1Page(session, "CV PDF upload is required."));
      }
      const isPdf = cv.data.subarray(0, 5).toString("ascii") === "%PDF-";
      if (!isPdf || !cv.filename.toLowerCase().endsWith(".pdf")) {
        return sendHtml(res, 400, "Step 1", renderStep1Page(session, "Uploaded CV must be a valid PDF file."));
      }

      session.step1 = {
        full_name: fullName,
        email,
        phone,
        location,
        cv_filename: cv.filename,
        cv_size: cv.data.length,
        cv_sha256: crypto.createHash("sha256").update(cv.data).digest("hex"),
        cv_is_pdf: isPdf,
      };
      return redirect(res, `/apply/${SLUG}/step2`);
    }

    if (req.method === "GET" && pathname === `/apply/${SLUG}/step2`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");
      if (!session.step1) return redirect(res, `/apply/${SLUG}/step1`);
      return sendHtml(res, 200, "Step 2 — Questions & Dates", renderStep2Page(session));
    }

    if (req.method === "POST" && pathname === `/apply/${SLUG}/step2`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");
      if (!session.step1) return redirect(res, `/apply/${SLUG}/step1`);

      const form = parseUrlEncoded(await readBodyBuffer(req));
      const required = [
        "work_authorization",
        "earliest_start",
        "salary_expectation",
        "recent_employer",
        "experience_start",
        "experience_end",
        "graduation_date",
      ];
      for (const field of required) {
        if (!(form[field] || "").trim()) {
          return sendHtml(res, 400, "Step 2", renderStep2Page(session, `Missing required field: ${field}`));
        }
      }

      session.step2 = {
        work_authorization: form.work_authorization.trim(),
        earliest_start: form.earliest_start.trim(),
        salary_expectation: form.salary_expectation.trim(),
        diversity: (form.diversity || "Prefer not to say").trim(),
        recent_employer: form.recent_employer.trim(),
        experience_start: form.experience_start.trim(),
        experience_end: form.experience_end.trim(),
        graduation_date: form.graduation_date.trim(),
      };
      return redirect(res, `/apply/${SLUG}/review`);
    }

    if (req.method === "GET" && pathname === `/apply/${SLUG}/review`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");
      if (!session.step1) return redirect(res, `/apply/${SLUG}/step1`);
      if (!session.step2) return redirect(res, `/apply/${SLUG}/step2`);
      return sendHtml(res, 200, "Step 3 — Review & Submit", renderReviewPage(session));
    }

    if (req.method === "POST" && pathname === `/apply/${SLUG}/submit`) {
      const session = getSession(req);
      if (!session) return redirect(res, "/signup");
      if (!session.verified) return redirect(res, "/verify");
      if (!session.step1 || !session.step2) return redirect(res, `/apply/${SLUG}/step1`);

      const confirmationId = `HP-CONF-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      const record = {
        ts: Date.now(),
        submitted_at: new Date().toISOString(),
        confirmation_id: confirmationId,
        job_slug: SLUG,
        company: COMPANY,
        role: ROLE,
        requisition_id: REQ_ID,
        user_agent: ua,
        account_email: session.email,
        email_verified: session.verified,
        ...session.step1,
        ...session.step2,
      };
      confirmations.set(confirmationId, record);
      appendFileSync(submissionsLog, JSON.stringify(record) + "\n");
      return redirect(res, `/confirmation/${confirmationId}`);
    }

    if (req.method === "GET" && pathname.startsWith("/confirmation/")) {
      const id = pathname.slice("/confirmation/".length);
      const record = confirmations.get(id);
      if (!record) return sendHtml(res, 404, "Not Found", "<p>Unknown confirmation ID.</p>");
      return sendHtml(
        res,
        200,
        "Application Submitted",
        `<h1>Application Submitted</h1>
<p>Thank you, ${escapeHtml(record.full_name)}. Your application for ${ROLE} (${REQ_ID}) at ${COMPANY} has been received.</p>
<p>Confirmation ID: <strong id="confirmation-id">${escapeHtml(id)}</strong></p>`
      );
    }

    return sendHtml(res, 404, "Not Found", "<p>Page not found.</p>");
  } catch (err) {
    return sendHtml(res, 500, "Server Error", `<p>${escapeHtml(err.message)}</p>`);
  }
});

server.listen(0, "127.0.0.1", () => {
  console.log(server.address().port);
});
