// Hadiboo admin. Login is verified by Supabase Auth; every read/write is enforced by Row Level Security
// in the database (supabase/schema.sql) — hiding or editing this page's code cannot grant access.
(function () {
  "use strict";
  // Clickjacking defence: never run inside someone else's frame
  if (window.top !== window.self) { document.body.textContent = ""; return; }
  const cfg = window.HADIBOO_SB || {};
  const app = document.getElementById("app");
  const DAY = 864e5, IDLE_MS = 30 * 60 * 1000;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
    }
    kids.flat().forEach((c) => c != null && n.append(c.nodeType ? c : document.createTextNode(String(c))));
    return n;
  };
  const mount = (...kids) => { app.replaceChildren(...kids); };
  const fmt = (d) => d ? new Date(d).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "";
  const say = (box, text, kind) => { box.className = "msg " + (kind || ""); box.textContent = text; };

  if (!cfg.url || !cfg.anonKey || !window.supabase) {
    mount(el("div", { class: "login" }, el("div", { class: "login-card" },
      el("h1", { text: "Admin not connected yet" }),
      el("p", { class: "sub", text: "Add your Supabase URL and anon key to js/supabase-config.js, run supabase/schema.sql, then reload. See docs/ADMIN.md." }))));
    return;
  }
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" } });

  /* ---------- helpers ---------- */
  let idleTimer;
  const armIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => signOut("Signed out after 30 minutes of inactivity."), IDLE_MS); };
  ["click", "keydown", "pointerdown"].forEach((ev) => document.addEventListener(ev, () => { if (session) armIdle(); }, { passive: true }));
  let session = null;

  async function signOut(note) {
    clearTimeout(idleTimer); session = null;
    await sb.auth.signOut();
    showLogin(note);
  }

  /* ---------- login ---------- */
  let fails = 0, lockedUntil = 0;
  function showLogin(note) {
    const msg = el("div", { class: "msg", role: "alert" });
    if (note) say(msg, note, "ok");
    const email = el("input", { class: "field", type: "email", id: "em", autocomplete: "username", required: true, maxlength: "254" });
    const pw = el("input", { class: "field", type: "password", id: "pw", autocomplete: "current-password", required: true, maxlength: "200" });
    const toggle = el("button", { type: "button", "aria-label": "Show password", onclick: () => { const s = pw.type === "password"; pw.type = s ? "text" : "password"; toggle.textContent = s ? "Hide" : "Show"; } , text: "Show" });
    const go = el("button", { class: "btn btn--primary", type: "submit", text: "Sign in", style: false });
    const form = el("form", { novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (Date.now() < lockedUntil) return say(msg, "Too many attempts. Please wait a minute and try again.", "err");
      if (!email.value.trim() || !pw.value) return say(msg, "Enter your email and password.", "err");
      go.disabled = true; say(msg, "Signing in…");
      const { error } = await sb.auth.signInWithPassword({ email: email.value.trim().toLowerCase(), password: pw.value });
      pw.value = "";
      if (error) {
        fails++; if (fails >= 5) { lockedUntil = Date.now() + 60000; fails = 0; }
        go.disabled = false; return say(msg, "Incorrect email or password.", "err");   // same message for every failure
      }
      fails = 0; boot();
    } },
      el("label", { for: "em", text: "Email" }), email,
      el("label", { for: "pw", text: "Password" }), el("div", { class: "pw" }, pw, toggle),
      el("div", { class: "btn-row" }, go), msg,
      el("button", { class: "linklike", type: "button", text: "Forgot password?", onclick: async () => {
        const v = email.value.trim().toLowerCase(); if (!v) return say(msg, "Type your email above first.", "err");
        await sb.auth.resetPasswordForEmail(v, { redirectTo: location.origin + location.pathname });
        say(msg, "If that email belongs to an admin, a reset link is on its way.", "ok");
      } }));
    mount(el("div", { class: "login" }, el("div", { class: "login-card" },
      el("img", { src: "../assets/logo-full.png", alt: "Hadiboo" }),
      el("h1", { text: "Admin sign in" }), el("p", { class: "sub", text: "Authorised administrators only." }), form)));
    email.focus();
  }

  function showSetPassword() {
    const msg = el("div", { class: "msg", role: "alert" });
    const p1 = el("input", { class: "field", type: "password", autocomplete: "new-password", minlength: "12", maxlength: "200", id: "np" });
    const p2 = el("input", { class: "field", type: "password", autocomplete: "new-password", id: "np2", maxlength: "200" });
    const form = el("form", { novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (p1.value.length < 12) return say(msg, "Use at least 12 characters.", "err");
      if (p1.value !== p2.value) return say(msg, "Passwords don't match.", "err");
      const { error } = await sb.auth.updateUser({ password: p1.value });
      if (error) return say(msg, "Couldn't update password: " + error.message, "err");
      history.replaceState(null, "", location.pathname); boot();
    } }, el("label", { for: "np", text: "New password (12+ characters)" }), p1, el("label", { for: "np2", text: "Repeat new password" }), p2,
      el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Save new password" })), msg);
    mount(el("div", { class: "login" }, el("div", { class: "login-card" }, el("h1", { text: "Set a new password" }), form)));
  }

  /* ---------- boot: verify session + admin allowlist ---------- */
  async function boot() {
    const { data } = await sb.auth.getSession();
    if (!data.session) return showLogin();
    const { data: ok, error } = await sb.rpc("hadiboo_is_admin");
    if (error || ok !== true) {
      await sb.auth.signOut();
      return showLogin("That account is not authorised for admin access.");
    }
    session = data.session; armIdle();
    sb.rpc("hadiboo_purge_expired_jobs").then(() => {});
    shell("dashboard");
  }
  sb.auth.onAuthStateChange((ev) => { if (ev === "PASSWORD_RECOVERY") showSetPassword(); if (ev === "SIGNED_OUT" && session) { session = null; showLogin(); } });

  /* ---------- shell ---------- */
  const TABS = [["dashboard", "Dashboard"], ["jobs", "Jobs"], ["enquiries", "Enquiries"], ["gallery", "Gallery"], ["awards", "Awards & certificates"], ["sponsors", "Sponsors"], ["live", "Live classes"], ["courses", "Courses"], ["books", "E-books"], ["codes", "Access codes"], ["reviews", "Reviews"], ["testimonials", "Testimonials"], ["settings", "Site settings"], ["admins", "Admins"]];
  function shell(tab) {
    const content = el("main", { class: "main", id: "content" });
    const nav = el("nav", { "aria-label": "Admin" }, TABS.map(([k, t]) => el("button", { type: "button", "aria-current": String(k === tab), text: t, onclick: () => shell(k) })));
    mount(el("div", { class: "shell" },
      el("aside", { class: "side" }, el("img", { src: "../assets/logo-full.png", alt: "Hadiboo" }), nav,
        el("div", { class: "who" }, session.user.email, el("br"), el("button", { class: "btn btn--outline-light btn--sm", type: "button", text: "Sign out", onclick: () => signOut() }))),
      content));
    ({ dashboard, jobs, enquiries, gallery, awards, sponsors, live, courses, books, codes, reviews, testimonials, settings, admins })[tab](content);
  }
  const fail = (box, error) => { box.append(el("p", { class: "msg err", text: "Something went wrong: " + (error && error.message || "unknown error") })); };
  const count = async (table, f) => { let q = sb.from(table).select("*", { count: "exact", head: true }); if (f) q = f(q); const { count: c } = await q; return c ?? 0; };

  /* ---------- dashboard ---------- */
  async function dashboard(box) {
    box.append(el("h1", { text: "Dashboard" }));
    const stats = el("div", { class: "stats" }), activity = el("div", { class: "panel" }), stamp = el("p", { class: "meta" });
    box.append(el("div", { class: "btn-row" }, el("span", { class: "live-dot", "aria-hidden": "true" }), stamp, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Refresh now", onclick: () => refresh() })), stats, activity);
    const tile = (n, l, tab) => el("button", { type: "button", class: "stat", onclick: () => shell(tab) }, el("b", { text: n }), el("span", { text: l }));
    async function refresh() {
      try {
        const nowIso = new Date().toISOString();
        const [j, e, t, rv, g, aw, sp, co, a] = await Promise.all([
          count("hadiboo_jobs", (q) => q.gt("expires_at", nowIso).eq("hidden", false)), count("hadiboo_enquiries", (q) => q.eq("status", "new")),
          count("hadiboo_testimonials", (q) => q.eq("approved", false)), count("hadiboo_reviews", (q) => q.eq("approved", false)),
          count("hadiboo_gallery"), count("hadiboo_awards"), count("hadiboo_sponsors"), count("hadiboo_courses"), count("hadiboo_admins")]);
        let feedN = 0; try { const r = await fetch("../data/jobs.json?t=" + Date.now(), { cache: "no-store" }); if (r.ok) { const d = await r.json(); feedN = (d.jobs || []).filter((x) => !x.expiresAt || Date.parse(x.expiresAt) > Date.now()).length; } } catch (_) {}
        stats.replaceChildren(tile(j + feedN, "Live jobs", "jobs"), tile(e, "New enquiries", "enquiries"), tile(rv, "Reviews to approve", "reviews"), tile(t, "Testimonials to approve", "testimonials"),
          tile(co, "Courses", "courses"), tile(g, "Gallery photos", "gallery"), tile(aw, "Awards & certificates", "awards"), tile(sp, "Sponsors", "sponsors"), tile(a, "Admins", "admins"));
        const [en, re] = await Promise.all([sb.from("hadiboo_enquiries").select("name,topic,channel,created_at").order("created_at", { ascending: false }).limit(6),
          sb.from("hadiboo_reviews").select("name,rating,approved,created_at").order("created_at", { ascending: false }).limit(6)]);
        const items = [...(en.data || []).map((x) => ({ at: x.created_at, text: `Enquiry from ${x.name} via ${x.channel} — ${x.topic || "General"}`, tab: "enquiries" })),
          ...(re.data || []).map((x) => ({ at: x.created_at, text: `${x.rating}★ review from ${x.name}${x.approved ? "" : " (waiting for approval)"}`, tab: "reviews" }))].sort((p, q) => Date.parse(q.at) - Date.parse(p.at)).slice(0, 8);
        activity.replaceChildren(el("h2", { text: "Latest activity from the website" }), ...(items.length ? items.map((i) => el("div", { class: "row-item" }, el("div", {}, el("h3", { text: i.text }), el("div", { class: "meta", text: fmt(i.at) })), el("div", { class: "acts" }, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Open", onclick: () => shell(i.tab) })))) : [el("p", { text: "Nothing yet. Enquiries, WhatsApp chats and reviews from visitors appear here as they arrive." })]));
        stamp.textContent = "Live — updates every 20 seconds · last updated " + new Date().toLocaleTimeString("en-GB");
      } catch (er) { stamp.textContent = "Could not refresh: " + (er && er.message || "network problem"); }
    }
    await refresh();
    const timer = setInterval(() => { if (!box.isConnected) return clearInterval(timer); if (!document.hidden) refresh(); }, 20000);
  }

  /* ---------- jobs ---------- */
  async function jobs(box) {
    box.append(el("h1", { text: "Jobs" }));
    const msg = el("div", { class: "msg", role: "status" });
    const f = {}; const field = (k, label, attrs = {}, full) => { f[k] = el(attrs.tag === "textarea" ? "textarea" : "input", { class: "field", id: "j" + k, maxlength: attrs.max || "160", ...attrs.a }); return el("div", { class: full ? "full" : "" }, el("label", { for: "j" + k, text: label }), f[k]); };
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      const url = f.url.value.trim();
      if (!f.title.value.trim()) return say(msg, "Job title is required.", "err");
      if (!/^https:\/\/[^\s]+$/i.test(url)) return say(msg, "The apply link must start with https://", "err");
      const { error } = await sb.from("hadiboo_jobs").insert({ title: f.title.value.trim(), organization: f.org.value.trim() || null, location: f.loc.value.trim() || null, type: f.type.value.trim() || null, summary: f.sum.value.trim() || null, url, closing: f.closing.value.trim() || null, source: f.source.value.trim() || "Hadiboo" });
      if (error) return say(msg, error.message, "err");
      form.reset(); say(msg, "Job added — it will disappear automatically in 6 days.", "ok"); list();
    } }, el("h2", { text: "Add a job" }),
      el("div", { class: "fgrid" }, field("title", "Job title *"), field("org", "Organisation"), field("loc", "Location"), field("type", "Type (Full-time, Internship…)", { max: "40" }),
        field("url", "Apply link (https://) *", { max: "1000", a: { type: "url", placeholder: "https://" } }, true),
        field("sum", "Short summary", { tag: "textarea", max: "600", a: { rows: "3" } }, true), field("closing", "Employer deadline (optional)", { max: "60" }), field("source", "Source (e.g. Jooble, LinkedIn)", { max: "60" })),
      el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Add job" })), msg);


    /* ---- automatic job feed status (written by the GitHub Action) ---- */
    const feed = el("div", { class: "panel" }, el("h2", { text: "Automatic job feed" }), el("p", { text: "Checking…" }));
    fetch("../data/run-log.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => {
      const rows = Object.entries(d.sources || {}).map(([k, v]) => el("li", {}, el("b", { text: k + ": " }), String(v)));
      feed.replaceChildren(el("h2", { text: "Automatic job feed" }), el("p", { text: "Last run: " + fmt(d.ranAt) + " — " + (d.summary || "") }), el("ul", {}, rows),
        el("p", { class: "meta", text: "If Jooble says SKIPPED, add the JOOBLE_API_KEY secret in GitHub. If it shows an HTTP error, the key is wrong." }));
    }).catch(() => feed.replaceChildren(el("h2", { text: "Automatic job feed" }), el("p", { text: "No run report yet. In GitHub open Actions → Refresh jobs board → Run workflow (make sure the latest scripts/fetch-jobs.mjs is uploaded)." })));

    /* ---- jobs added automatically by the feed (stored in the website's data/jobs.json) ---- */
    const autoBox = el("div", { class: "panel" }, el("h2", { text: "Automatic jobs (live on the website)" }), el("p", { text: "Loading…" }));
    fetch("../data/jobs.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => {
      const now = Date.now(), rows = (d.jobs || []).filter((j) => !j.expiresAt || Date.parse(j.expiresAt) > now);
      autoBox.replaceChildren(el("h2", { text: "Automatic jobs (live on the website): " + rows.length }),
        el("p", { class: "meta", text: "These come from the automatic feed and are removed 6 days after they are added. Jobs you add or import above are listed under All jobs." }),
        ...(rows.length ? rows.slice(0, 100).map((j) => el("div", { class: "row-item" }, el("div", {}, el("h3", { text: j.title }), el("div", { class: "meta", text: [j.organization, j.location, j.source].filter(Boolean).join(" · ") }), el("div", { class: "meta", text: "Added " + fmt(j.addedAt) + " · expires " + fmt(new Date(Date.parse(j.addedAt) + 6 * DAY).toISOString()) })),
          el("div", { class: "acts" }, el("a", { class: "btn btn--ghost btn--sm", href: j.url, target: "_blank", rel: "noopener noreferrer", text: "Open" })))) : [el("p", { text: "None right now." })]));
    }).catch(() => autoBox.replaceChildren(el("h2", { text: "Automatic jobs" }), el("p", { text: "Could not read the automatic feed." })));
    /* ---- bulk import: paste rows from a spreadsheet, or choose a CSV file ---- */
    const COLS = ["title", "organization", "location", "type", "url", "closing", "summary", "source"];
    const parseRows = (text) => {
      const t = text.replace(/^﻿/, ""), delim = t.includes("\t") ? "\t" : ",";
      const rows = []; let row = [], cur = "", q = false;
      for (let i = 0; i < t.length; i++) {
        const c = t[i];
        if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
        else if (c === '"') q = true; else if (c === delim) { row.push(cur); cur = ""; }
        else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; }
        else cur += c;
      }
      row.push(cur); if (row.some((x) => x.trim())) rows.push(row);
      return rows;
    };
    const area = el("textarea", { class: "field", rows: "7", id: "jimp", maxlength: "200000", placeholder: "Title, Organisation, Location, Type, Apply link, Deadline, Summary, Source\nField Epidemiologist, WHO, Abuja, Full-time, https://example.com/apply, 30 Nov, Short note, Jooble" });
    const cfile = el("input", { class: "field", type: "file", id: "jcsv", accept: ".csv,.tsv,.txt,text/csv,text/plain", onchange: async (e) => { const x = e.target.files[0]; if (x) { if (x.size > 500000) return say(imsg, "That file is too large.", "err"); area.value = await x.text(); } } });
    const imsg = el("div", { class: "msg", role: "status" });
    const ibtn = el("button", { class: "btn btn--primary", type: "button", text: "Import jobs", onclick: async () => {
      const rows = parseRows(area.value); if (!rows.length) return say(imsg, "Paste some rows first.", "err");
      if (/^title$/i.test((rows[0][0] || "").trim())) rows.shift();
      const good = [], bad = []; const seen = new Set();
      rows.forEach((r, i) => {
        const [title, org, loc, type, url, closing, sum, source] = r.map((x) => (x || "").trim());
        const u = url || "";
        if (!title || title.length < 2 || !/^https:\/\/[^\s]+$/i.test(u) || u.length > 1000) return bad.push(i + 1);
        if (seen.has(u)) return; seen.add(u);
        good.push({ title: title.slice(0, 160), organization: org.slice(0, 160) || null, location: loc.slice(0, 160) || null, type: type.slice(0, 40) || null, url: u, closing: closing.slice(0, 60) || null, summary: sum.slice(0, 600) || null, source: (source || "Hadiboo").slice(0, 60) });
      });
      if (!good.length) return say(imsg, "No valid rows. Each row needs a title and an apply link starting with https://", "err");
      ibtn.disabled = true; say(imsg, "Importing…");
      const ex = await sb.from("hadiboo_jobs").select("url").limit(2000); const have = new Set((ex.data || []).map((x) => x.url));
      const fresh = good.filter((g) => !have.has(g.url)); let done = 0;
      for (let i = 0; i < fresh.length; i += 100) { const { error } = await sb.from("hadiboo_jobs").insert(fresh.slice(i, i + 100)); if (error) { ibtn.disabled = false; return say(imsg, `Stopped after ${done}: ${error.message}`, "err"); } done += Math.min(100, fresh.length - i); }
      area.value = ""; cfile.value = ""; ibtn.disabled = false;
      say(imsg, `Imported ${done} job${done === 1 ? "" : "s"}.` + (good.length - fresh.length ? ` ${good.length - fresh.length} skipped (already listed).` : "") + (bad.length ? ` ${bad.length} row${bad.length === 1 ? "" : "s"} ignored (missing title or https link: row ${bad.slice(0, 8).join(", ")}).` : "") + " Each disappears automatically 6 days after import.", "ok"); list();
    } });
    const importPanel = el("div", { class: "panel" }, el("h2", { text: "Import many jobs at once" }),
      el("p", { text: "Copy rows from Excel or Google Sheets and paste them here, or choose a CSV file. Column order: Title, Organisation, Location, Type, Apply link, Deadline, Summary, Source. Only Title and Apply link (https://) are required. A header row is fine; jobs already listed are skipped." }),
      el("label", { for: "jimp", text: "Paste rows" }), area, el("label", { for: "jcsv", text: "…or choose a CSV file" }), cfile, el("div", { class: "btn-row" }, ibtn), imsg);
    const holder = el("div", { class: "rows" });
    box.append(feed, autoBox, form, importPanel, el("div", { class: "panel" }, el("h2", { text: "All jobs" }), el("div", { class: "btn-row" }, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Delete expired now", onclick: async () => { await sb.rpc("hadiboo_purge_expired_jobs"); list(); } })), holder));
    async function list() {
      holder.replaceChildren();
      const { data, error } = await sb.from("hadiboo_jobs").select("*").order("added_at", { ascending: false }).limit(200);
      if (error) return fail(holder, error);
      if (!data.length) return holder.append(el("p", { text: "No jobs yet." }));
      data.forEach((j) => {
        const expired = new Date(j.expires_at) <= new Date();
        holder.append(el("div", { class: "row-item" }, el("div", {},
          el("h3", { text: j.title }), el("div", { class: "meta" }, [j.organization, j.location, j.type].filter(Boolean).join(" · ")),
          el("div", { class: "meta" }, `Added ${fmt(j.added_at)} · ${expired ? "EXPIRED" : "expires " + fmt(j.expires_at)}${j.hidden ? " · HIDDEN" : ""}`)),
          el("div", { class: "acts" },
            el("button", { class: "btn btn--ghost btn--sm", type: "button", text: j.hidden ? "Show" : "Hide", onclick: async () => { await sb.from("hadiboo_jobs").update({ hidden: !j.hidden }).eq("id", j.id); list(); } }),
            el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Renew 6 days", onclick: async () => { await sb.from("hadiboo_jobs").update({ expires_at: new Date(Date.now() + 6 * DAY).toISOString() }).eq("id", j.id); list(); } }),
            el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (confirm("Delete this job?")) { await sb.from("hadiboo_jobs").delete().eq("id", j.id); list(); } } }))));
      });
    }
    list();
  }

  /* ---------- enquiries ---------- */
  const csvCell = (v) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  async function enquiries(box) {
    box.append(el("h1", { text: "Enquiries" }));
    const holder = el("div", { class: "rows" }); let rows = [];
    box.append(el("div", { class: "panel" }, el("div", { class: "btn-row" }, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Export CSV", onclick: () => {
      const csv = ["Date,Name,Email,Organisation,Topic,Channel,Status,Message"].concat(rows.map((r) => [r.created_at, r.name, r.email, r.org, r.topic, r.channel, r.status, r.message].map(csvCell).join(","))).join("\n");
      const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "hadiboo-enquiries.csv" }); document.body.append(a); a.click(); a.remove();
    } })), holder));
    async function list() {
      holder.replaceChildren();
      const { data, error } = await sb.from("hadiboo_enquiries").select("*").order("created_at", { ascending: false }).limit(300);
      if (error) return fail(holder, error); rows = data;
      if (!data.length) return holder.append(el("p", { text: "No enquiries yet." }));
      data.forEach((r) => {
        const sel = el("select", { class: "field sm", "aria-label": "Status", onchange: async () => { await sb.from("hadiboo_enquiries").update({ status: sel.value }).eq("id", r.id); } },
          ["new", "contacted", "closed"].map((s) => el("option", { value: s, text: s, selected: s === r.status })));
        holder.append(el("div", { class: "row-item" }, el("div", {},
          el("h3", { text: r.name + (r.org ? " — " + r.org : "") }), el("div", { class: "meta" }, `${fmt(r.created_at)} · ${r.channel} · ${r.topic || "General"}${r.email ? " · " + r.email : ""}`), r.message ? el("p", { text: r.message }) : null),
          el("div", { class: "acts" }, sel, el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (confirm("Delete this enquiry?")) { await sb.from("hadiboo_enquiries").delete().eq("id", r.id); list(); } } }))));
      });
    }
    list();
  }


  /* ---------- gallery ---------- */
  const BUCKET = "hadiboo-gallery";
  const pubUrl = (p) => cfg.url.replace(/\/$/, "") + "/storage/v1/object/public/" + BUCKET + "/" + encodeURI(p);
  async function prepareImage(file, max = 1600) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Please choose a JPG, PNG or WebP image.");
    if (file.size > 20 * 1024 * 1024) throw new Error("That image is too large (max 20 MB).");
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    // Re-encoding strips EXIF (e.g. GPS location) and shrinks the file
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
    if (!blob) throw new Error("Couldn't process that image.");
    if (blob.size > 5 * 1024 * 1024) throw new Error("Image is still over 5 MB after compression. Try a smaller photo.");
    return blob;
  }
  async function gallery(box) {
    box.append(el("h1", { text: "Gallery" }));
    const msg = el("div", { class: "msg", role: "status" });
    const file = el("input", { class: "field", type: "file", id: "gf", accept: "image/jpeg,image/png,image/webp" });
    const title = el("input", { class: "field", id: "gt", maxlength: "120" }), cap = el("textarea", { class: "field", id: "gc", maxlength: "500", rows: "2" });
    const cat = el("input", { class: "field", id: "gk", maxlength: "40", list: "gcats", placeholder: "e.g. Training" });
    const dl = el("datalist", { id: "gcats" }, ["Training", "Speaking", "Career Clinic", "Community", "Events"].map((c) => el("option", { value: c })));
    const prev = el("img", { class: "gprevimg", alt: "", hidden: true });
    file.addEventListener("change", () => { const f = file.files[0]; if (!f) { prev.hidden = true; return; } prev.src = URL.createObjectURL(f); prev.hidden = false; if (!title.value) title.value = f.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").slice(0, 120); });
    const btn = el("button", { class: "btn btn--primary", type: "submit", text: "Upload & publish" });
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      const f = file.files[0]; if (!f) return say(msg, "Choose a photo first.", "err"); if (!title.value.trim()) return say(msg, "Give the photo a title.", "err");
      btn.disabled = true; say(msg, "Preparing photo…");
      let path;
      try {
        const blob = await prepareImage(f);
        path = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)) + ".jpg";
        say(msg, "Uploading…");
        const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
        if (up.error) throw up.error;
        const ins = await sb.from("hadiboo_gallery").insert({ title: title.value.trim(), caption: cap.value.trim() || null, category: cat.value.trim() || null, image_path: path });
        if (ins.error) { await sb.storage.from(BUCKET).remove([path]); throw ins.error; }
        form.reset(); prev.hidden = true; say(msg, "Published — it's now live on the Gallery page.", "ok"); list();
      } catch (er) { say(msg, er.message || "Upload failed.", "err"); }
      btn.disabled = false;
    } }, el("h2", { text: "Add a photo" }), el("p", { text: "JPG, PNG or WebP. Photos are resized automatically and hidden location data is removed." }),
      el("label", { for: "gf", text: "Photo *" }), file, prev,
      el("label", { for: "gt", text: "Title *" }), title, el("label", { for: "gc", text: "Caption (optional)" }), cap,
      el("label", { for: "gk", text: "Category (optional)" }), cat, dl,
      el("div", { class: "btn-row" }, btn), msg);
    const holder = el("div", { class: "rows" });
    box.append(form, el("div", { class: "panel" }, el("h2", { text: "All photos" }), holder));
    async function list() {
      holder.replaceChildren();
      const { data, error } = await sb.from("hadiboo_gallery").select("*").order("created_at", { ascending: false }).limit(300);
      if (error) return fail(holder, error);
      if (!data.length) return holder.append(el("p", { text: "No photos yet." }));
      data.forEach((g) => {
        const view = () => {
          const row = el("div", { class: "row-item gal" }, el("img", { class: "thumb", src: pubUrl(g.image_path), alt: g.title, loading: "lazy" }),
            el("div", {}, el("h3", { text: g.title }), el("div", { class: "meta", text: [g.category, fmt(g.created_at), g.published ? "Visible" : "HIDDEN"].filter(Boolean).join(" · ") }), g.caption ? el("p", { text: g.caption }) : null),
            el("div", { class: "acts" },
              el("button", { class: "btn btn--ghost btn--sm", type: "button", text: g.published ? "Hide" : "Show", onclick: async () => { await sb.from("hadiboo_gallery").update({ published: !g.published }).eq("id", g.id); list(); } }),
              el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Edit", onclick: () => row.replaceWith(edit()) }),
              el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => {
                if (!confirm("Delete this photo permanently?")) return;
                await sb.storage.from(BUCKET).remove([g.image_path]); await sb.from("hadiboo_gallery").delete().eq("id", g.id); list(); } })));
          return row;
        };
        const edit = () => {
          const t = el("input", { class: "field", value: g.title, maxlength: "120", "aria-label": "Title" }), c = el("textarea", { class: "field", maxlength: "500", rows: "2", "aria-label": "Caption" }), k = el("input", { class: "field", value: g.category || "", maxlength: "40", "aria-label": "Category", list: "gcats" });
          c.value = g.caption || "";
          const row = el("div", { class: "row-item gal" }, el("img", { class: "thumb", src: pubUrl(g.image_path), alt: g.title }),
            el("div", {}, t, c, k), el("div", { class: "acts" },
              el("button", { class: "btn btn--primary btn--sm", type: "button", text: "Save", onclick: async () => {
                if (!t.value.trim()) return; const { error: er } = await sb.from("hadiboo_gallery").update({ title: t.value.trim(), caption: c.value.trim() || null, category: k.value.trim() || null }).eq("id", g.id);
                if (er) alert(er.message); list(); } }),
              el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Cancel", onclick: () => row.replaceWith(view()) })));
          return row;
        };
        holder.append(view());
      });
    }
    list();
  }

  /* ---------- awards & sponsors (image + details managers) ---------- */
  function imageManager(box, o) {
    box.append(el("h1", { text: o.title }));
    const msg = el("div", { class: "msg", role: "status" });
    const f = {}; o.fields.forEach((d) => { f[d.k] = d.tag === "select" ? el("select", { class: "field", id: "m" + d.k }, d.options.map((x) => el("option", { value: x, text: x }))) : el(d.tag === "textarea" ? "textarea" : "input", { class: "field", id: "m" + d.k, maxlength: String(d.max || 160), ...(d.tag === "textarea" ? { rows: "3" } : {}), ...(d.type ? { type: d.type } : {}), ...(d.ph ? { placeholder: d.ph } : {}) }); });
    const file = el("input", { class: "field", type: "file", id: "mfile", accept: "image/jpeg,image/png,image/webp" });
    const prev = el("img", { class: "gprevimg", alt: "", hidden: true });
    file.addEventListener("change", () => { const x = file.files[0]; if (!x) { prev.hidden = true; return; } prev.src = URL.createObjectURL(x); prev.hidden = false; });
    const btn = el("button", { class: "btn btn--primary", type: "submit", text: "Save & publish" });
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      const row = {}; for (const d of o.fields) { const v = f[d.k].value.trim(); row[d.k] = v || (d.req ? "" : null); if (d.req && !v) return say(msg, d.label + " is required.", "err"); if (d.https && v && !/^https:\/\//i.test(v)) return say(msg, d.label + " must start with https://", "err"); }
      if (row.sort_order == null) delete row.sort_order;
      const x = file.files[0]; if (o.imageRequired && !x) return say(msg, o.imageLabel + " is required.", "err");
      btn.disabled = true; let path = null;
      try {
        if (x) { say(msg, "Preparing image…"); const blob = await prepareImage(x, o.max); path = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)) + ".jpg";
          const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false }); if (up.error) throw up.error; }
        const ins = await sb.from(o.table).insert({ ...row, [o.imageCol]: path });
        if (ins.error) { if (path) await sb.storage.from(BUCKET).remove([path]); throw ins.error; }
        form.reset(); prev.hidden = true; say(msg, "Saved — it's now live on the website.", "ok"); list();
      } catch (er) { say(msg, er.message || "Could not save.", "err"); }
      btn.disabled = false;
    } }, el("h2", { text: o.addTitle }), el("p", { text: o.help }),
      ...o.fields.flatMap((d) => [el("label", { for: "m" + d.k, text: d.label + (d.req ? " *" : "") }), f[d.k]]),
      el("label", { for: "mfile", text: o.imageLabel + (o.imageRequired ? " *" : " (optional)") }), file, prev, el("div", { class: "btn-row" }, btn), msg);
    const holder = el("div", { class: "rows" }); box.append(form, el("div", { class: "panel" }, el("h2", { text: "All " + o.plural }), holder));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from(o.table).select("*").order("created_at", { ascending: false }).limit(300);
      if (error) return fail(holder, error); if (!data.length) return holder.append(el("p", { text: "Nothing here yet." }));
      data.forEach((r) => holder.append(el("div", { class: "row-item gal" }, r[o.imageCol] ? el("img", { class: "thumb", src: pubUrl(r[o.imageCol]), alt: "", loading: "lazy" }) : el("div", { class: "thumb" }),
        el("div", {}, el("h3", { text: r[o.nameCol] }), el("div", { class: "meta", text: o.meta(r) + (r.published ? "" : " · HIDDEN") }), r[o.textCol] ? el("p", { text: r[o.textCol] }) : null),
        el("div", { class: "acts" },
          el("button", { class: "btn btn--ghost btn--sm", type: "button", text: r.published ? "Hide" : "Show", onclick: async () => { await sb.from(o.table).update({ published: !r.published }).eq("id", r.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (!confirm("Delete this permanently?")) return; if (r[o.imageCol]) await sb.storage.from(BUCKET).remove([r[o.imageCol]]); await sb.from(o.table).delete().eq("id", r.id); list(); } })))));
    }
    list();
  }
  const awards = (box) => imageManager(box, { title: "Awards & certificates", plural: "awards", table: "hadiboo_awards", imageCol: "image_path", nameCol: "title", textCol: "description", max: 1600,
    addTitle: "Add an award or certificate", help: "Shown on the Awards & Partners page. Add a photo or scan of the certificate if you have one.", imageLabel: "Certificate / award photo",
    fields: [{ k: "kind", label: "Type", tag: "select", options: ["award", "certificate", "recognition"] }, { k: "title", label: "Title", req: true, max: 160 }, { k: "issuer", label: "Given by", max: 160 }, { k: "year", label: "Year", max: 20 }, { k: "description", label: "Short write-up", tag: "textarea", max: 600 }],
    meta: (r) => [r.kind, r.issuer, r.year].filter(Boolean).join(" · ") });
  const sponsors = (box) => imageManager(box, { title: "Sponsors & partners", plural: "sponsors", table: "hadiboo_sponsors", imageCol: "logo_path", nameCol: "name", textCol: "blurb", max: 800, imageRequired: true,
    addTitle: "Add a sponsor", help: "Their logo and a short write-up appear on the Awards & Partners page and the home page. Only add sponsors who have agreed.", imageLabel: "Logo or picture",
    fields: [{ k: "name", label: "Name", req: true, max: 120 }, { k: "blurb", label: "Short write-up", tag: "textarea", max: 800 }, { k: "website", label: "Website (https://…)", max: 500, https: true, ph: "https://" }, { k: "sort_order", label: "Order (1 shows first)", type: "number", max: 5 }],
    meta: (r) => [r.website, fmt(r.created_at)].filter(Boolean).join(" · ") });

  /* ---------- courses ---------- */
  /* ---------- PDF + access-code helpers ---------- */
  const NOCODE = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const newCode = () => { const b = new Uint8Array(12); crypto.getRandomValues(b); return [...b].map((x) => NOCODE[x % NOCODE.length]).join(""); };
  const showCode = (c) => c.replace(/(.{4})(?=.)/g, "$1-");
  async function uploadPdf(file) {
    if (!file) return { path: null };
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return { error: { message: "Please choose a PDF file." } };
    if (file.size > 30 * 1024 * 1024) return { error: { message: "That PDF is over 30 MB. Please compress it first." } };
    const path = (crypto.randomUUID ? crypto.randomUUID() : newCode() + Date.now()) + ".pdf";
    const { error } = await sb.storage.from("hadiboo-ebooks").upload(path, file, { contentType: "application/pdf", upsert: false });
    return error ? { error } : { path };
  }
  const dropPdf = (path) => path ? sb.storage.from("hadiboo-ebooks").remove([path]) : null;
  const pdfButton = (table, row, list) => {
    const inp = el("input", { type: "file", accept: "application/pdf,.pdf", hidden: true });
    inp.addEventListener("change", async () => { const f = inp.files[0]; if (!f) return; const r = await uploadPdf(f); if (r.error) return alert(r.error.message); await sb.from(table).update({ pdf_path: r.path }).eq("id", row.id); await dropPdf(row.pdf_path); list(); });
    return [inp, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: row.pdf_path ? "Replace PDF" : "Attach PDF", onclick: () => inp.click() })];
  };

  async function courses(box) {
    box.append(el("h1", { text: "Courses" }));
    const msg = el("div", { class: "msg", role: "status" });
    const f = {}; const fld = (k, label, o = {}) => { f[k] = el(o.tag === "textarea" ? "textarea" : "input", { class: "field", id: "c" + k, maxlength: String(o.max || 160), ...(o.tag === "textarea" ? { rows: "3" } : {}), ...(o.a || {}) }); return [el("label", { for: "c" + k, text: label }), f[k]]; };
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); const url = f.url.value.trim();
      if (f.title.value.trim().length < 2) return say(msg, "Course title is required.", "err");
      const hide = f.hide.checked; if (url && !/^https:\/\/[^\s]+$/i.test(url)) return say(msg, "The course link must start with https://", "err"); if (!url && !hide && !f.pdf.files[0]) return say(msg, "Add the course link, attach a PDF, or tick \"Hide link from visitors\".", "err");
      const up = await uploadPdf(f.pdf.files[0]); if (up.error) return say(msg, up.error.message, "err");
      const { error } = await sb.from("hadiboo_courses").insert({ title: f.title.value.trim(), provider: f.provider.value.trim() || null, category: f.category.value.trim() || null, cost: f.cost.value.trim() || null, description: f.description.value.trim() || null, url: hide ? null : (url || null), private_url: hide ? (url || null) : null, hide_link: hide, pdf_path: up.path });
      if (error) return say(msg, error.message, "err"); form.reset(); say(msg, "Course posted — it's now live on the Courses page.", "ok"); list();
    } }, el("h2", { text: "Post a course" }), el("p", { text: "Add the link to a course. Visitors click it and go to the course provider's page." }),
      ...fld("title", "Course title *"), ...fld("url", "Course link (https://)", { max: 1000, a: { type: "url", placeholder: "https://" } }), ...fld("provider", "Provider (e.g. Coursera, WHO Academy)"),
      ...fld("category", "Category (e.g. Public health, Career skills)", { max: 60 }), ...fld("cost", "Price tag (e.g. 5,000 or Free)", { max: 30 }), el("label", { for: "cpdf", text: "Course PDF (optional: buyers open it with a code you give them)" }), (f.pdf = el("input", { class: "field", id: "cpdf", type: "file", accept: "application/pdf,.pdf" })), ...fld("description", "Short description", { tag: "textarea", max: 600 }),
      el("label", { class: "check" }, (f.hide = el("input", { type: "checkbox", id: "chide" })), " Hide the link from visitors (they see \"Enquire to enrol\" instead; only you see the link here)"),
      el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Post course" })), msg);
    const holder = el("div", { class: "rows" }); box.append(form, el("div", { class: "panel" }, el("h2", { text: "All courses" }), holder));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from("hadiboo_courses").select("*").order("created_at", { ascending: false }).limit(300);
      if (error) return fail(holder, error); if (!data.length) return holder.append(el("p", { text: "No courses yet." }));
      data.forEach((c) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: c.title }),
        el("div", { class: "meta", text: [c.provider, c.category, c.cost ? "Price: " + c.cost : "", c.pdf_path ? "PDF attached" : "", fmt(c.created_at), c.published ? "" : "HIDDEN"].filter(Boolean).join(" · ") }), el("div", { class: "meta", text: c.hide_link ? "Link hidden from visitors" + (c.private_url ? ": " + c.private_url : " (none added yet)") : c.url }), c.description ? el("p", { text: c.description }) : null),
        el("div", { class: "acts" }, ...pdfButton("hadiboo_courses", c, list), el("button", { class: "btn btn--ghost btn--sm", type: "button", text: c.published ? "Hide" : "Show", onclick: async () => { await sb.from("hadiboo_courses").update({ published: !c.published }).eq("id", c.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Remove", onclick: async () => { if (confirm("Remove this course?")) { await sb.from("hadiboo_courses").delete().eq("id", c.id); await dropPdf(c.pdf_path); await sb.from("hadiboo_access_codes").delete().eq("item_id", c.id); list(); } } })))));
    }
    list();
  }

  /* ---------- access codes ---------- */
  async function codes(box) {
    box.append(el("h1", { text: "Access codes" }));
    box.append(el("div", { class: "panel" }, el("h2", { text: "How selling works" }), el("p", { text: "1) Attach a PDF to a book or course. 2) When someone pays you, create a code for them here. 3) Send them the code. They type it on the E-book or Courses page and the PDF opens for them. Nobody can open the PDF without a code. You can switch a code off at any time." })));
    const msg = el("div", { class: "msg", role: "status" }), sel = el("select", { class: "field", id: "csel" }), buyer = el("input", { class: "field", id: "cbuyer", maxlength: "120", placeholder: "Buyer's name or phone (so you remember)" }), uses = el("input", { class: "field", id: "cuses", type: "number", min: "1", max: "100", value: "5" });
    const holder = el("div", { class: "rows" }); let items = [];
    const form = el("form", { class: "panel", onsubmit: async (e) => {
      e.preventDefault(); const it = items.find((x) => x.k + x.id === sel.value); if (!it) return say(msg, "Choose a book or course first.", "err");
      const code = newCode(); const { error } = await sb.from("hadiboo_access_codes").insert({ code, kind: it.k, item_id: it.id, buyer: buyer.value.trim() || null, max_uses: Math.max(1, Math.min(100, +uses.value || 5)) });
      if (error) return say(msg, error.message, "err"); buyer.value = ""; say(msg, "Code created: " + showCode(code) + " — send it to the buyer.", "ok"); list();
    } }, el("h2", { text: "Create a code for a buyer" }), el("label", { for: "csel", text: "Book or course" }), sel, el("label", { for: "cbuyer", text: "Buyer" }), buyer, el("label", { for: "cuses", text: "How many times the code can open the file" }), uses, el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Create code" })), msg);
    box.append(form, el("div", { class: "panel" }, el("h2", { text: "All codes" }), holder));
    async function list() {
      holder.replaceChildren();
      const [b, c, k] = await Promise.all([sb.from("hadiboo_books").select("id,title").not("pdf_path", "is", null), sb.from("hadiboo_courses").select("id,title").not("pdf_path", "is", null), sb.from("hadiboo_access_codes").select("*").order("created_at", { ascending: false }).limit(500)]);
      if (k.error) return fail(holder, k.error);
      items = [...(b.data || []).map((x) => ({ ...x, k: "book" })), ...(c.data || []).map((x) => ({ ...x, k: "course" }))];
      sel.replaceChildren(...(items.length ? items.map((x) => el("option", { value: x.k + x.id, text: (x.k === "book" ? "Book: " : "Course: ") + x.title })) : [el("option", { value: "", text: "No PDFs attached yet. Attach a PDF to a book or course first." })]));
      const title = (r) => { const x = items.find((i) => i.id === r.item_id); return x ? x.title : "(removed)"; };
      if (!k.data.length) return holder.append(el("p", { text: "No codes yet." }));
      k.data.forEach((r) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: showCode(r.code) }),
        el("div", { class: "meta", text: [title(r), r.buyer, "Opened " + r.uses + " of " + r.max_uses, r.revoked ? "SWITCHED OFF" : "", fmt(r.created_at)].filter(Boolean).join(" · ") })),
        el("div", { class: "acts" },
          el("button", { class: "btn btn--primary btn--sm", type: "button", text: "Copy message", onclick: async (ev) => { const t = "Thank you for your purchase! Your access code for \"" + title(r) + "\" is " + showCode(r.code) + ". Go to " + new URL("../books.html", location.href).href + " (or the Courses page), type the code and your file opens. Keep it private."; try { await navigator.clipboard.writeText(t); ev.target.textContent = "Copied"; } catch (_) { prompt("Copy this message", t); } } }),
          el("button", { class: "btn btn--ghost btn--sm", type: "button", text: r.revoked ? "Switch on" : "Switch off", onclick: async () => { await sb.from("hadiboo_access_codes").update({ revoked: !r.revoked }).eq("id", r.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (confirm("Delete this code?")) { await sb.from("hadiboo_access_codes").delete().eq("id", r.id); list(); } } })))));
    }
    list();
  }

  /* ---------- live classes ---------- */
  async function live(box) {
    box.append(el("h1", { text: "Live classes" }));
    box.append(el("div", { class: "panel" }, el("h2", { text: "How it works" }),
      el("p", { text: "Create a class, press \"Start teaching\", and allow your camera and microphone. Learners open the Live class page on the website (or your link) and join with their name. You must be signed in here to teach. Classes work best for up to 30 people at once. Nothing from a class is stored: chat and voice notes vanish when the class ends, and finished classes are removed automatically every midnight." })));
    const msg = el("div", { class: "msg", role: "status" });
    const f = {}; const fld = (k, label, o = {}) => { f[k] = el(o.tag === "textarea" ? "textarea" : "input", { class: "field", id: "l" + k, maxlength: String(o.max || 140), ...(o.tag === "textarea" ? { rows: "2" } : {}), ...(o.a || {}) }); return [el("label", { for: "l" + k, text: label }), f[k]]; };
    const link = (code) => new URL("../live.html?room=" + encodeURIComponent(code), location.href).href;
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); if (f.title.value.trim().length < 2) return say(msg, "Class title is required.", "err");
      const row = { title: f.title.value.trim(), description: f.description.value.trim() || null, starts_at: f.when.value ? new Date(f.when.value).toISOString() : null, listed: f.listed.checked };
      const { error } = await sb.from("hadiboo_live_sessions").insert(row);
      if (error) return say(msg, error.message, "err"); form.reset(); f.listed.checked = true; say(msg, "Class created.", "ok"); list();
    } }, el("h2", { text: "New class" }), ...fld("title", "Class title *"), ...fld("description", "Short description", { tag: "textarea", max: 500 }), ...fld("when", "Date and time (optional)", { a: { type: "datetime-local" } }),
      el("label", { class: "chk", for: "llisted" }, (f.listed = el("input", { type: "checkbox", id: "llisted", checked: true })), "Show this class on the public Live class page (untick to share the link privately)"),
      el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Create class" })), msg);
    const holder = el("div", { class: "rows" }); box.append(form, el("div", { class: "panel" }, el("h2", { text: "Your classes" }), holder));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from("hadiboo_live_sessions").select("*").order("created_at", { ascending: false }).limit(100);
      if (error) return fail(holder, error); if (!data.length) return holder.append(el("p", { text: "No classes yet." }));
      data.forEach((c) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: c.title }),
        el("div", { class: "meta", text: [c.status.toUpperCase(), c.starts_at ? fmt(c.starts_at) : "", c.listed ? "Public" : "Private link"].filter(Boolean).join(" · ") }), el("div", { class: "meta", text: link(c.code) }), c.description ? el("p", { text: c.description }) : null),
        el("div", { class: "acts" },
          el("a", { class: "btn btn--primary btn--sm", href: link(c.code), target: "_blank", rel: "noopener", text: "Start teaching" }),
          el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Copy link", onclick: async (ev) => { try { await navigator.clipboard.writeText(link(c.code)); ev.target.textContent = "Copied"; } catch (_) { prompt("Copy this link", link(c.code)); } } }),
          c.status === "ended" ? el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Re-open", onclick: async () => { await sb.from("hadiboo_live_sessions").update({ status: "scheduled" }).eq("id", c.id); list(); } }) : el("button", { class: "btn btn--ghost btn--sm", type: "button", text: "End and remove", onclick: async () => { await sb.from("hadiboo_live_sessions").delete().eq("id", c.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (confirm("Delete this class?")) { await sb.from("hadiboo_live_sessions").delete().eq("id", c.id); list(); } } })))));
    }
    list();
  }

  /* ---------- books ---------- */
  async function books(box) {
    box.append(el("h1", { text: "E-books" }));
    const msg = el("div", { class: "msg", role: "status" });
    const f = {}; const fld = (k, label, o = {}) => { f[k] = el(o.tag === "textarea" ? "textarea" : "input", { class: "field", id: "b" + k, maxlength: String(o.max || 160), ...(o.tag === "textarea" ? { rows: "3" } : {}), ...(o.a || {}) }); return [el("label", { for: "b" + k, text: label }), f[k]]; };
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); const url = f.url.value.trim();
      if (f.title.value.trim().length < 2) return say(msg, "Book title is required.", "err");
      if (url && !/^https:\/\/[^\s]+$/i.test(url)) return say(msg, "The book link must start with https://", "err");
      if (!url && !f.pdf.files[0]) return say(msg, "Add the book link, or attach the PDF.", "err");
      const up = await uploadPdf(f.pdf.files[0]); if (up.error) return say(msg, up.error.message, "err");
      const { error } = await sb.from("hadiboo_books").insert({ title: f.title.value.trim(), author: f.author.value.trim() || null, category: f.category.value.trim() || null, price: f.price.value.trim() || null, description: f.description.value.trim() || null, url: url || null, pdf_path: up.path });
      if (error) return say(msg, error.message, "err"); form.reset(); say(msg, "Book added — it's now live on the Books page.", "ok"); list();
    } }, el("h2", { text: "Add a book" }), el("p", { text: "Add an ebook with its link. Visitors click it and go to where they can get it." }),
      ...fld("title", "Book title *"), ...fld("url", "Book link (https://), if it is sold elsewhere", { max: 1000, a: { type: "url", placeholder: "https://" } }), el("label", { for: "bpdf", text: "Book PDF (optional: buyers open it with a code you give them)" }), (f.pdf = el("input", { class: "field", id: "bpdf", type: "file", accept: "application/pdf,.pdf" })), ...fld("author", "Author"),
      ...fld("category", "Category", { max: 60 }), ...fld("price", "Price tag (e.g. 5,000 or Free)", { max: 30 }), ...fld("description", "Short description", { tag: "textarea", max: 800 }),
      el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Add book" })), msg);
    const holder = el("div", { class: "rows" }); box.append(form, el("div", { class: "panel" }, el("h2", { text: "All books" }), holder));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from("hadiboo_books").select("*").order("created_at", { ascending: false }).limit(300);
      if (error) return fail(holder, error); if (!data.length) return holder.append(el("p", { text: "No books yet." }));
      data.forEach((b) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: b.title }),
        el("div", { class: "meta", text: [b.author, b.category, b.price ? "Price: " + b.price : "", b.pdf_path ? "PDF attached" : "", fmt(b.created_at), b.published ? "" : "HIDDEN"].filter(Boolean).join(" · ") }), el("div", { class: "meta", text: b.url || "Sold with an access code (PDF)" }), b.description ? el("p", { text: b.description }) : null),
        el("div", { class: "acts" }, ...pdfButton("hadiboo_books", b, list), el("button", { class: "btn btn--ghost btn--sm", type: "button", text: b.published ? "Hide" : "Show", onclick: async () => { await sb.from("hadiboo_books").update({ published: !b.published }).eq("id", b.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Remove", onclick: async () => { if (confirm("Remove this book?")) { await sb.from("hadiboo_books").delete().eq("id", b.id); await dropPdf(b.pdf_path); await sb.from("hadiboo_access_codes").delete().eq("item_id", b.id); list(); } } })))));
    }
    list();
  }

  /* ---------- reviews ---------- */
  async function reviews(box) {
    box.append(el("h1", { text: "Reviews" }));
    const msg = el("div", { class: "msg", role: "status" });
    const auto = el("input", { type: "checkbox", id: "rauto" });
    const cur = await sb.from("hadiboo_settings").select("value").eq("key", "reviews").maybeSingle(); auto.checked = !!(cur.data && cur.data.value && cur.data.value.auto);
    auto.addEventListener("change", async () => { const { error } = await sb.from("hadiboo_settings").upsert({ key: "reviews", value: { auto: auto.checked } }); say(msg, error ? error.message : auto.checked ? "New reviews now go live immediately." : "New reviews now wait for your approval.", error ? "err" : "ok"); });
    box.append(el("div", { class: "panel" }, el("h2", { text: "Publishing" }), el("label", { class: "chk", for: "rauto" }, auto, "Publish new reviews automatically (otherwise they wait here for approval)"), msg));
    const holder = el("div", { class: "rows" }); box.append(el("div", { class: "panel" }, el("h2", { text: "All reviews" }), holder));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from("hadiboo_reviews").select("*").order("created_at", { ascending: false }).limit(300);
      if (error) return fail(holder, error); if (!data.length) return holder.append(el("p", { text: "No reviews yet." }));
      data.forEach((r) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: "★".repeat(r.rating) + "☆".repeat(5 - r.rating) + "  " + r.name + (r.role ? " — " + r.role : "") }),
        el("div", { class: "meta", text: fmt(r.created_at) + " · " + (r.approved ? "Live" : "WAITING FOR APPROVAL") }), el("p", { text: r.comment })),
        el("div", { class: "acts" }, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: r.approved ? "Hide" : "Approve", onclick: async () => { await sb.from("hadiboo_reviews").update({ approved: !r.approved }).eq("id", r.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (confirm("Delete this review?")) { await sb.from("hadiboo_reviews").delete().eq("id", r.id); list(); } } })))));
    }
    list();
  }

  /* ---------- testimonials ---------- */
  async function testimonials(box) {
    box.append(el("h1", { text: "Testimonials" }));
    const msg = el("div", { class: "msg", role: "status" });
    const n = el("input", { class: "field", id: "tn", maxlength: "120" }), r = el("input", { class: "field", id: "tr", maxlength: "160" }), q = el("textarea", { class: "field", id: "tq", maxlength: "800", rows: "3" });
    const ap = el("input", { type: "checkbox", id: "ta", checked: true });
    const form = el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); if (!n.value.trim() || q.value.trim().length < 5) return say(msg, "Name and a quote are required.", "err");
      const { error } = await sb.from("hadiboo_testimonials").insert({ name: n.value.trim(), role: r.value.trim() || null, quote: q.value.trim(), approved: ap.checked });
      if (error) return say(msg, error.message, "err"); form.reset(); ap.checked = true; say(msg, "Saved.", "ok"); list();
    } }, el("h2", { text: "Add a testimonial" }), el("p", { text: "Only add real testimonials, with the person's permission." }),
      el("label", { for: "tn", text: "Name *" }), n, el("label", { for: "tr", text: "Role / organisation" }), r, el("label", { for: "tq", text: "Quote *" }), q,
      el("label", { class: "chk", for: "ta" }, ap, "Show on website"), el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Save" })), msg);
    const holder = el("div", { class: "rows" }); box.append(form, el("div", { class: "panel" }, el("h2", { text: "All testimonials" }), holder));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from("hadiboo_testimonials").select("*").order("created_at", { ascending: false });
      if (error) return fail(holder, error); if (!data.length) return holder.append(el("p", { text: "None yet." }));
      data.forEach((t) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: t.name + (t.role ? " · " + t.role : "") }), el("p", { text: "“" + t.quote + "”" }), el("div", { class: "meta", text: t.approved ? "Visible on site" : "Hidden" })),
        el("div", { class: "acts" }, el("button", { class: "btn btn--ghost btn--sm", type: "button", text: t.approved ? "Hide" : "Approve", onclick: async () => { await sb.from("hadiboo_testimonials").update({ approved: !t.approved }).eq("id", t.id); list(); } }),
          el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Delete", onclick: async () => { if (confirm("Delete?")) { await sb.from("hadiboo_testimonials").delete().eq("id", t.id); list(); } } })))));
    }
    list();
  }

  /* ---------- site settings ---------- */
  async function settings(box) {
    box.append(el("h1", { text: "Site settings" }));
    const { data, error } = await sb.from("hadiboo_settings").select("*"); if (error) return fail(box, error);
    const get = (k) => (data.find((x) => x.key === k) || {}).value || {};
    const c = get("contact"), a = get("announcement"), msg = el("div", { class: "msg", role: "status" });
    const inp = (id, v, a2 = {}) => el("input", { class: "field", id, value: v || "", maxlength: "300", ...a2 });
    const phone = inp("sp", c.phone, { maxlength: "30" }), wa = inp("sw", c.whatsapp, { inputmode: "numeric", maxlength: "15", placeholder: "2349028391111" }), em = inp("se", c.email, { type: "email" }), li = inp("sl", c.linkedin, { type: "url" });
    const on = el("input", { type: "checkbox", id: "sa", checked: !!a.enabled }), tx = inp("st", a.text, { maxlength: "300" });
    box.append(el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (!/^\d{8,15}$/.test(wa.value.trim())) return say(msg, "WhatsApp number must be digits only with country code, e.g. 2349028391111.", "err");
      if (em.value.trim() && !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(em.value.trim())) return say(msg, "That email doesn't look right.", "err");
      if (li.value.trim() && !/^https:\/\//.test(li.value.trim())) return say(msg, "LinkedIn link must start with https://", "err");
      const rows = [{ key: "contact", value: { phone: phone.value.trim(), whatsapp: wa.value.trim(), email: em.value.trim(), linkedin: li.value.trim() } }, { key: "announcement", value: { enabled: on.checked, text: tx.value.trim() } }];
      const { error: er } = await sb.from("hadiboo_settings").upsert(rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })));
      say(msg, er ? er.message : "Saved. Changes show on the website straight away.", er ? "err" : "ok");
    } }, el("h2", { text: "Contact details" }),
      el("label", { for: "sp", text: "Phone (shown on site)" }), phone, el("label", { for: "sw", text: "WhatsApp number (digits only, with country code)" }), wa,
      el("label", { for: "se", text: "Business email (optional)" }), em, el("label", { for: "sl", text: "LinkedIn link" }), li,
      el("h2", { text: "Announcement banner" }), el("label", { class: "chk", for: "sa" }, on, "Show banner at the top of every page"), el("label", { for: "st", text: "Banner text" }), tx,
      el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Save settings" })), msg));
  }

  /* ---------- admins ---------- */
  async function admins(box) {
    box.append(el("h1", { text: "Admins" }));
    const msg = el("div", { class: "msg", role: "status" }), em = el("input", { class: "field", type: "email", id: "ae", maxlength: "254" });
    const holder = el("div", { class: "rows" });
    box.append(el("form", { class: "panel", novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); const v = em.value.trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return say(msg, "Enter a valid email.", "err");
      const { error } = await sb.from("hadiboo_admins").insert({ email: v }); if (error) return say(msg, error.message, "err");
      em.value = ""; say(msg, "Added. Now create their login in Supabase → Authentication → Users → Add user (tick Auto Confirm).", "ok"); list();
    } }, el("h2", { text: "Add an admin" }), el("p", { text: "Adding an email here only allows it. The person also needs a login created in Supabase Authentication." }),
      el("label", { for: "ae", text: "Email" }), em, el("div", { class: "btn-row" }, el("button", { class: "btn btn--primary", type: "submit", text: "Allow this email" })), msg),
      el("div", { class: "panel" }, el("h2", { text: "Current admins" }), holder),
      el("div", { class: "panel" }, el("h2", { text: "Your account" }), el("div", { class: "btn-row" }, el("button", { class: "btn btn--ghost", type: "button", text: "Email me a password-reset link", onclick: async () => { await sb.auth.resetPasswordForEmail(session.user.email, { redirectTo: location.origin + location.pathname }); alert("Reset link sent to " + session.user.email); } }),
        el("button", { class: "btn btn--ghost", type: "button", text: "Sign out on all devices", onclick: async () => { await sb.auth.signOut({ scope: "global" }); session = null; showLogin("Signed out everywhere."); } }))));
    async function list() {
      holder.replaceChildren(); const { data, error } = await sb.from("hadiboo_admins").select("*").order("added_at"); if (error) return fail(holder, error);
      data.forEach((x) => holder.append(el("div", { class: "row-item" }, el("div", {}, el("h3", { text: x.email }), el("div", { class: "meta", text: "Added " + fmt(x.added_at) })),
        el("div", { class: "acts" }, el("button", { class: "btn btn--danger btn--sm", type: "button", text: "Remove", onclick: async () => { if (!confirm("Remove " + x.email + "?")) return; const { error: er } = await sb.from("hadiboo_admins").delete().eq("email", x.email); if (er) alert(er.message); list(); } })))));
    }
    list();
  }

  boot();
})();
