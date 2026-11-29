// "I have a code": opens a purchased PDF. The file is private; only the server can hand out a short-lived link for a valid code.
(function () {
  window.hbPrice = (p) => { p = String(p || "").trim(); return /^[\d.,]+$/.test(p) ? "\u20A6" + p : p; };
  const box = document.getElementById("code-box"); if (!box) return;
  const S = window.HADIBOO_SB || {};
  const mk = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const h = mk("h2", "", "Already paid? Enter your code"), p = mk("p", "", "Type the access code you were given and your file opens. Codes look like ABCD-EFGH-JKLM.");
  const form = mk("form", ""), inp = mk("input", "field"), go = mk("button", "btn btn--primary", "Open my file"), msg = mk("p", "meta"), out = mk("div", "");
  inp.id = "code-in"; inp.maxLength = 40; inp.autocomplete = "off"; inp.placeholder = "Your access code"; inp.setAttribute("aria-label", "Access code"); go.type = "submit"; msg.setAttribute("role", "status");
  form.style.cssText = "display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;margin-top:.8rem"; inp.style.flex = "1 1 220px";
  form.append(inp, go); box.append(h, p, form, msg, out);
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); out.replaceChildren(); msg.style.color = ""; const code = inp.value.trim();
    if (code.replace(/[^A-Za-z0-9]/g, "").length < 8) { msg.textContent = "Please type your full code."; msg.style.color = "#b00020"; return; }
    if (!S.url) { msg.textContent = "Not available right now."; return; }
    go.disabled = true; msg.textContent = "Checking…";
    try {
      const r = await fetch(S.url.replace(/\/$/, "") + "/functions/v1/hadiboo-ebook", { method: "POST", headers: { apikey: S.anonKey, Authorization: "Bearer " + S.anonKey, "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) { msg.textContent = d.error || "That code isn't valid."; msg.style.color = "#b00020"; }
      else {
        msg.textContent = "Code accepted: " + (d.title || "your file") + ". The link works for 15 minutes.";
        const a = mk("a", "btn btn--primary", "Open / download my PDF"); a.href = d.url; a.target = "_blank"; a.rel = "noopener noreferrer"; out.append(a); inp.value = "";
        try { window.open(d.url, "_blank", "noopener"); } catch (_) {}
      }
    } catch (_) { msg.textContent = "Couldn't reach the server. Please check your internet and try again."; msg.style.color = "#b00020"; }
    go.disabled = false;
  });
})();
