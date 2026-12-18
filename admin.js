// Excipure admin: review supplier registrations, record verification
// decisions, and watch expiring licences and documents.
//
// A decision is a row in public.verifications; a database trigger copies its
// result onto the licence, questionnaire or supplier. The database refuses to
// verify a supplier that does not meet the Verified badge minimum, and only
// profiles with role 'admin' can do any of this (row level security).
(function () {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const show = (id, on = true) => $(id).classList.toggle("hidden", !on);

    const cfg = window.EXCIPURE_SUPABASE || {};
    if (!cfg.url || !cfg.key || !window.supabase) {
        show("config-view");
        return;
    }

    const db = window.supabase.createClient(cfg.url, cfg.key);
    const {
        CONSTITUTIONS, BUSINESS_TYPES, SITE_TYPES, STORAGE, LICENCE_TYPES, QUESTIONS,
        esc, banner, fmtDate, today, statusBadge, fileChip,
    } = window.ExcipurePortal;

    const METHODS = {
        gst_portal: "GST portal",
        mca_portal: "MCA portal",
        state_fda_cdsco: "State FDA / CDSCO records",
        call_issuing_office: "Called the issuing office",
        site_audit: "Site audit",
        document_review: "Document review",
    };
    const ENTITY_METHODS = {
        supplier: ["gst_portal", "mca_portal", "document_review", "site_audit"],
        licence: ["state_fda_cdsco", "call_issuing_office", "document_review"],
        questionnaire: ["document_review", "site_audit"],
    };
    const RESULTS = { verified: "Verify", changes_requested: "Request changes", rejected: "Reject" };
    const ENTITY_LABELS = { supplier: "Company", licence: "Licence", questionnaire: "Questionnaire", document: "Document", listing: "Listing", buyer: "Buyer" };
    const PENDING = ["submitted", "under_review"];

    const TABS = [
        { key: "queue", label: "Review queue", icon: "inbox" },
        { key: "all", label: "All suppliers", icon: "building-2" },
        { key: "expiring", label: "Expiring", icon: "calendar-clock" },
    ];

    const state = {
        user: null,
        tab: "queue",
        suppliers: [],
        licences: [],
        questionnaires: [],
        expiring: [],
        detail: null,   // the supplier being reviewed, with everything it owns
    };

    function friendlyError(error) {
        const m = error?.message || String(error);
        if (/does not meet the Verified badge minimum/.test(m)) {
            return "This company can't be verified yet: verify its required drug licence and its quality questionnaire first, and check it has an organisation chart (and CIN for a company or LLP).";
        }
        if (/verifications_check/.test(m)) return "Please write a note to the supplier explaining what to change.";
        if (/Invalid login credentials/.test(m)) return "Email or password is incorrect.";
        if (/row-level security|permission denied/.test(m)) return "Your account doesn't have admin access for this.";
        return m;
    }

    const busy = (form, action) => window.ExcipurePortal.busy(form, action, friendlyError);


    // ---------------------------------------------------------------------
    // Sign in
    // ---------------------------------------------------------------------

    function showOnly(view) {
        for (const id of ["auth-view", "admin-view", "not-admin-view"]) show(id, id === view);
        $("sign-out").classList.toggle("hidden", view === "auth-view");
        $("sign-out").classList.toggle("flex", view !== "auth-view");
        lucide.createIcons();
    }

    $("signin-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const form = e.target;
        busy(form, async () => {
            const { error } = await db.auth.signInWithPassword({
                email: form.elements.email.value.trim(),
                password: form.elements.password.value,
            });
            if (error) throw error;
            banner("");
        });
    });

    $("sign-out").addEventListener("click", () => db.auth.signOut());

    db.auth.onAuthStateChange((event, session) => {
        // Supabase asks that no other calls are awaited inside this callback.
        setTimeout(async () => {
            if (!session) {
                state.user = null;
                state.detail = null;
                showOnly("auth-view");
                return;
            }
            if (state.user?.id === session.user.id) return;
            state.user = session.user;
            try {
                const { data: profile, error } = await db.from("profiles").select("role").eq("id", session.user.id).maybeSingle();
                if (error) throw error;
                if (profile?.role !== "admin") {
                    $("not-admin-email").textContent = session.user.email;
                    showOnly("not-admin-view");
                    return;
                }
                showOnly("admin-view");
                await loadOverview();
                render();
            } catch (error) {
                showOnly("admin-view");
                banner(friendlyError(error));
            }
        }, 0);
    });


    // ---------------------------------------------------------------------
    // Data
    // ---------------------------------------------------------------------

    async function loadOverview() {
        const [s, l, q] = await Promise.all([
            db.from("suppliers").select("id, legal_name, trade_name, city, state, gstin, business_types, status, updated_at").order("updated_at", { ascending: false }),
            db.from("licences").select("id, supplier_id, status"),
            db.from("quality_questionnaires").select("id, supplier_id, status").eq("is_current", true),
        ]);
        for (const r of [s, l, q]) if (r.error) throw r.error;
        state.suppliers = s.data;
        state.licences = l.data;
        state.questionnaires = q.data;
    }

    async function loadExpiring() {
        const { data, error } = await db.from("expiring_items").select("*").order("valid_until");
        if (error) throw error;
        state.expiring = data;
    }

    async function loadDetail(id) {
        const [s, p, people, sites, licences, q] = await Promise.all([
            db.from("suppliers").select("*").eq("id", id).single(),
            db.from("supplier_private").select("*").eq("supplier_id", id).maybeSingle(),
            db.from("profiles").select("full_name, designation, phone").eq("supplier_id", id),
            db.from("supplier_sites").select("*").eq("supplier_id", id).order("created_at"),
            db.from("licences").select("*").eq("supplier_id", id).order("created_at"),
            db.from("quality_questionnaires").select("*").eq("supplier_id", id).eq("is_current", true).maybeSingle(),
        ]);
        for (const r of [s, p, people, sites, licences, q]) if (r.error) throw r.error;
        const ids = [id, ...licences.data.map((l) => l.id), ...(q.data ? [q.data.id] : [])];
        const history = await db.from("verifications").select("*").in("entity_id", ids).order("checked_at", { ascending: false });
        if (history.error) throw history.error;
        state.detail = {
            supplier: s.data,
            priv: p.data || {},
            people: people.data,
            sites: sites.data,
            licences: licences.data,
            questionnaire: q.data,
            history: history.data,
        };
    }

    // Items waiting for a decision: licences and the current questionnaire.
    function pendingItems(supplierId) {
        return state.licences.filter((l) => l.supplier_id === supplierId && PENDING.includes(l.status)).length +
            state.questionnaires.filter((q) => q.supplier_id === supplierId && PENDING.includes(q.status)).length;
    }

    // Submitted companies, and already-reviewed ones with new items to check.
    function inQueue(s) {
        return PENDING.includes(s.status) || (s.status !== "draft" && pendingItems(s.id) > 0);
    }


    // ---------------------------------------------------------------------
    // Rendering
    // ---------------------------------------------------------------------

    function render() {
        const queueCount = state.suppliers.filter(inQueue).length;
        $("tabs").innerHTML = TABS.map((t) => {
            const active = !state.detail && state.tab === t.key;
            const count = t.key === "queue" && queueCount ? ` <span class="ml-1 px-2 py-0.5 rounded-full text-xs ${active ? "bg-white text-[#004b8d]" : "bg-[#004b8d] text-white"}">${queueCount}</span>` : "";
            return `<button data-tab="${t.key}" class="flex items-center gap-2 px-4 py-3 rounded-xl font-black text-sm uppercase tracking-wide transition ${active ? "bg-[#004b8d] text-white" : "text-slate-500 hover:bg-slate-50"}">
                <i data-lucide="${t.icon}" class="w-4 h-4"></i>${t.label}${count}</button>`;
        }).join("");

        let html;
        if (state.detail) html = renderDetail();
        else if (state.tab === "expiring") html = renderExpiring();
        else html = renderList(state.tab === "queue" ? state.suppliers.filter(inQueue) : state.suppliers);
        $("admin-content").innerHTML = html;
        lucide.createIcons();
    }

    function renderList(rows) {
        if (!rows.length) {
            return `<div class="card text-center text-slate-500 font-semibold">${state.tab === "queue" ? "Nothing waiting for review." : "No suppliers have registered yet."}</div>`;
        }
        return `<div class="space-y-3">${rows.map((s) => {
            const pending = pendingItems(s.id);
            return `<button data-open="${s.id}" class="w-full text-left card !p-5 md:!p-6 hover:border-[#004b8d] transition flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div><p class="text-lg font-black text-slate-800">${esc(s.legal_name)}</p>
                <p class="text-base text-slate-500 font-medium">${esc(s.city)}, ${esc(s.state)} · GSTIN ${esc(s.gstin)} · ${(s.business_types || []).map((t) => esc(BUSINESS_TYPES[t])).join(", ")}</p>
                <p class="text-sm text-slate-400 font-semibold mt-1">Updated ${fmtDate(s.updated_at)}</p></div>
                <div class="flex items-center gap-3 shrink-0">${pending ? `<span class="text-sm font-black text-[#004b8d]">${pending} to check</span>` : ""}${statusBadge(s.status)}</div>
            </button>`;
        }).join("")}</div>`;
    }

    function renderExpiring() {
        if (!state.expiring.length) {
            return '<div class="card text-center text-slate-500 font-semibold">No verified licence or document expires in the next 60 days.</div>';
        }
        const name = (id) => state.suppliers.find((s) => s.id === id)?.legal_name || "Unknown supplier";
        return `<div class="card overflow-x-auto"><table class="w-full text-base">
            <thead><tr class="text-left text-sm text-slate-500 uppercase tracking-wider"><th class="pb-3 pr-4">Supplier</th><th class="pb-3 pr-4">Item</th><th class="pb-3 pr-4">Valid until</th><th class="pb-3">Days left</th></tr></thead>
            <tbody>${state.expiring.map((x) => `<tr class="border-t border-slate-100">
                <td class="py-3 pr-4"><button data-open="${x.supplier_id}" class="font-bold text-[#004b8d] underline text-left">${esc(name(x.supplier_id))}</button></td>
                <td class="py-3 pr-4 font-medium">${esc(x.kind === "licence" ? LICENCE_TYPES[x.label] || x.label : x.label.toUpperCase())}</td>
                <td class="py-3 pr-4 font-medium">${fmtDate(x.valid_until)}</td>
                <td class="py-3 font-black ${x.days_left <= 15 ? "text-red-600" : "text-amber-700"}">${x.days_left}</td></tr>`).join("")}
            </tbody></table></div>`;
    }

    const kv = (label, value) => value === null || value === undefined || value === ""
        ? ""
        : `<div><dt class="text-sm font-black text-slate-400 uppercase tracking-wider">${esc(label)}</dt><dd class="text-base font-semibold text-slate-800 break-words">${value}</dd></div>`;

    const requiredLicenceType = (s) => (s.business_types || []).includes("manufacturer") ? "drug_manufacturing" : "wholesale_drug";
    const needsCin = (s) => ["pvt_ltd", "public_ltd", "llp"].includes(s.constitution);

    // The same rules as supplier_meets_badge_minimum() in the database.
    function badgeChecks(d) {
        const s = d.supplier;
        const required = requiredLicenceType(s);
        return [
            { ok: !!s.org_chart_path, label: "Organisation chart uploaded" },
            { ok: !needsCin(s) || !!d.priv.cin_llpin, label: needsCin(s) ? "CIN / LLPIN given" : "CIN not needed for this constitution" },
            {
                ok: d.licences.some((l) => l.licence_type === required && l.status === "verified" && (!l.valid_until || l.valid_until >= today())),
                label: `${LICENCE_TYPES[required]} verified and valid`,
            },
            { ok: d.questionnaire?.status === "verified", label: "Current quality questionnaire verified" },
        ];
    }

    function decisionForm(entity, id, record, { canVerify = true, verifyHint = "", reviewDate = false } = {}) {
        const open = !["verified", "rejected"].includes(record.status);
        const methods = ENTITY_METHODS[entity].map((m) => `<option value="${m}">${esc(METHODS[m])}</option>`).join("");
        const results = Object.entries(RESULTS).map(([value, label]) => {
            const disabled = value === "verified" && !canVerify;
            return `<label class="flex items-center gap-2 font-bold ${disabled ? "text-slate-300" : "text-slate-700"} cursor-pointer">
                <input type="radio" name="result" value="${value}" required ${disabled ? "disabled" : ""} class="w-4 h-4 accent-[#004b8d]">${label}</label>`;
        }).join("");
        return `<details class="mt-5 border-t border-slate-100 pt-4" ${open ? "open" : ""}>
            <summary class="cursor-pointer font-black text-sm uppercase tracking-wider text-[#004b8d]">${open ? "Record a decision" : "Change the decision"}</summary>
            <form class="decision-form grid md:grid-cols-2 gap-4 mt-4" data-entity="${entity}" data-id="${id}">
                <div class="md:col-span-2 flex flex-wrap gap-6">${results}</div>
                ${!canVerify && verifyHint ? `<p class="md:col-span-2 hint !mt-0">${esc(verifyHint)}</p>` : ""}
                <div><label class="lbl">How you checked</label><select name="method" class="inp" required>${methods}</select></div>
                ${reviewDate ? '<div><label class="lbl">Next review date <span class="normal-case tracking-normal text-slate-400">(optional)</span></label><input type="date" name="next_review_date" class="inp"></div>' : "<div></div>"}
                <div class="md:col-span-2"><label class="lbl">Note to the supplier</label><textarea name="notes_to_party" rows="2" class="inp resize-none" maxlength="1000" placeholder="Required when requesting changes or rejecting. The supplier sees this."></textarea></div>
                <div class="md:col-span-2"><label class="lbl">Internal note <span class="normal-case tracking-normal text-slate-400">(Excipure only)</span></label><textarea name="internal_notes" rows="2" class="inp resize-none" maxlength="1000"></textarea></div>
                <div class="md:col-span-2 flex justify-end"><button type="submit" class="btn-primary">Record decision</button></div>
            </form></details>`;
    }

    function renderDetail() {
        const d = state.detail;
        const s = d.supplier;
        const p = d.priv;
        const checks = badgeChecks(d);
        const canVerify = checks.every((c) => c.ok);

        const company = `<div class="card">
            <div class="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-6">
                <div><p class="text-sm font-black text-slate-400 uppercase tracking-wider mb-1">${(s.business_types || []).map((t) => esc(BUSINESS_TYPES[t])).join(" · ")}</p>
                <h1 class="text-2xl md:text-3xl font-black text-[#004b8d] uppercase">${esc(s.legal_name)}</h1>
                ${s.trade_name ? `<p class="text-base text-slate-500 font-semibold">Trading as ${esc(s.trade_name)}</p>` : ""}</div>
                <div class="flex flex-col items-start md:items-end gap-2">${statusBadge(s.status)}
                ${s.status === "submitted" ? '<button data-action="under-review" class="btn-light">Mark as under review</button>' : ""}</div>
            </div>
            <dl class="grid md:grid-cols-3 gap-5">
                ${kv("GSTIN", `${esc(s.gstin)} <a href="https://services.gst.gov.in/services/searchtp" target="_blank" rel="noopener" class="text-sm text-[#004b8d] underline ml-1">Check on GST portal</a>`)}
                ${kv("PAN", esc(p.pan))}
                ${kv("CIN / LLPIN", p.cin_llpin ? `${esc(p.cin_llpin)} <a href="https://www.mca.gov.in/content/mca/global/en/mca/master-data/MDS.html" target="_blank" rel="noopener" class="text-sm text-[#004b8d] underline ml-1">Check on MCA</a>` : "")}
                ${kv("Constitution", esc(CONSTITUTIONS[s.constitution]))}
                ${kv("Established", esc(s.year_established))}
                ${kv("Employees", esc(s.employee_count))}
                <div class="md:col-span-3">${kv("Registered address", `${esc(s.registered_address)}, ${esc(s.city)}, ${esc(s.state)} ${esc(s.pincode)}`)}</div>
                ${kv("Website", s.website ? `<a href="${esc(s.website)}" target="_blank" rel="noopener" class="text-[#004b8d] underline">${esc(s.website)}</a>` : "")}
                ${kv("QA head", `${esc(s.qa_head_name)}<br><span class="text-slate-500">${esc(s.qa_head_email)} · ${esc(s.qa_head_phone)}</span>`)}
                ${kv("Sales contact", p.sales_contact_name ? `${esc(p.sales_contact_name)}<br><span class="text-slate-500">${esc(p.sales_contact_email)} · ${esc(p.sales_contact_phone)}</span>` : "")}
                ${kv("Registered by", d.people.map((x) => `${esc(x.full_name)}${x.designation ? `, ${esc(x.designation)}` : ""}<br><span class="text-slate-500">${esc(x.phone)}</span>`).join("<br>"))}
                ${kv("Organisation chart", s.org_chart_path ? `<span class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">${fileChip(s.org_chart_path)}</span>` : '<span class="text-red-600">Not uploaded</span>')}
            </dl>
        </div>`;

        const sites = `<div class="card"><h2 class="section-title">Sites</h2>${d.sites.length ? d.sites.map((x) =>
            `<div class="py-3 border-t border-slate-100 first:border-0"><p class="font-black text-slate-800">${esc(x.name)} <span class="text-sm text-slate-500 uppercase ml-2">${esc(SITE_TYPES[x.site_type])}</span></p>
            <p class="text-base text-slate-600 font-medium">${esc(x.address)}, ${esc(x.city)}, ${esc(x.state)} ${esc(x.pincode)} · ${esc(STORAGE[x.storage_condition])}${x.storage_condition_note ? ` (${esc(x.storage_condition_note)})` : ""}</p></div>`).join("")
            : '<p class="text-slate-500 font-semibold">No sites added.</p>'}</div>`;

        const required = requiredLicenceType(s);
        const licences = `<div class="card"><h2 class="section-title">Licences and certificates</h2>${d.licences.length ? d.licences.map((l) => {
            const site = d.sites.find((x) => x.id === l.site_id);
            const expired = l.valid_until && l.valid_until < today();
            return `<div class="p-5 bg-slate-50 rounded-2xl mb-4">
                <div class="flex flex-col md:flex-row md:items-start justify-between gap-3">
                    <div><p class="font-black text-slate-800">${esc(LICENCE_TYPES[l.licence_type])}${l.licence_type_note ? ` (${esc(l.licence_type_note)})` : ""}
                    ${l.licence_type === required ? '<span class="ml-2 text-xs font-black text-[#1a7139] uppercase">Required for badge</span>' : ""}</p>
                    <p class="text-base text-slate-600 font-medium">No. <b>${esc(l.number)}</b> · ${esc(l.issuing_authority)} · ${esc(site?.name || "")}<br>
                    Issued ${fmtDate(l.issue_date)}${l.valid_until ? ` · <span class="${expired ? "text-red-600 font-bold" : ""}">valid until ${fmtDate(l.valid_until)}${expired ? " (expired)" : ""}</span>` : " · no expiry date"}</p>
                    <p class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">${fileChip(l.file_path)}</p></div>
                    ${statusBadge(l.status)}
                </div>
                ${l.review_note ? `<p class="mt-3 text-sm font-semibold text-slate-500">Last note to supplier: ${esc(l.review_note)}</p>` : ""}
                ${decisionForm("licence", l.id, l)}
            </div>`;
        }).join("") : '<p class="text-slate-500 font-semibold">No licences uploaded.</p>'}</div>`;

        const q = d.questionnaire;
        const questionnaire = `<div class="card"><h2 class="section-title">Quality questionnaire</h2>${q ? `
            <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
                <p class="text-base text-slate-600 font-medium">Signed by <b>${esc(q.signatory_name)}</b> (${esc(q.signatory_designation)}) on ${fmtDate(q.signed_at)}</p>${statusBadge(q.status)}</div>
            <table class="w-full text-base"><tbody>
                ${QUESTIONS.map((item, i) => {
                    const yes = q[item.key];
                    const note = (item.noNote && !yes && q[item.noNote]) || (item.yesNote && yes && q[item.yesNote]);
                    return `<tr class="border-t border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">${i + 1}. ${esc(item.q)}</td>
                    <td class="py-3 font-black whitespace-nowrap ${yes ? "text-[#1a7139]" : "text-amber-700"}">${yes ? "Yes" : "No"}</td></tr>
                    ${note || (item.sop && q[item.sop]) ? `<tr><td colspan="2" class="pb-3 text-sm">${note ? `<span class="font-semibold text-slate-600">${esc(note)}</span> ` : ""}${item.sop && q[item.sop] ? `<span class="inline-flex flex-wrap items-center gap-x-3">${fileChip(q[item.sop])}</span>` : ""}</td></tr>` : ""}`;
                }).join("")}
                <tr class="border-t border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">How is material status identified?</td><td class="py-3 font-semibold">${esc(q.status_identification)}</td></tr>
                ${q.last_inspection_authority || q.last_inspection_date ? `<tr class="border-t border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">Last regulatory inspection</td><td class="py-3 font-semibold">${esc(q.last_inspection_authority)} ${fmtDate(q.last_inspection_date)}</td></tr>` : ""}
                <tr class="border-t border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">Signature${q.seal_path ? " and seal" : ""}</td><td class="py-3"><span class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">${fileChip(q.signature_path)}${q.seal_path ? fileChip(q.seal_path) : ""}</span></td></tr>
            </tbody></table>
            ${decisionForm("questionnaire", q.id, q)}` : '<p class="text-slate-500 font-semibold">Not signed yet.</p>'}</div>`;

        const verdict = `<div class="card border-2 !border-[#004b8d]/20"><h2 class="section-title">Company decision</h2>
            <ul class="space-y-2 mb-2">${checks.map((c) => `<li class="flex items-center gap-3 font-bold ${c.ok ? "text-slate-700" : "text-slate-400"}">
                <i data-lucide="${c.ok ? "check-circle-2" : "circle"}" class="w-5 h-5 shrink-0 ${c.ok ? "text-[#1a7139]" : ""}"></i>${esc(c.label)}</li>`).join("")}</ul>
            ${s.status === "draft" ? '<p class="hint">The supplier has not submitted yet.</p>' : ""}
            ${decisionForm("supplier", s.id, s, { canVerify, verifyHint: "Verify becomes available when every item above is ticked.", reviewDate: true })}
        </div>`;

        const history = `<div class="card"><h2 class="section-title">Decision history</h2>${d.history.length ? d.history.map((h) =>
            `<div class="py-3 border-t border-slate-100 first:border-0">
                <p class="font-bold text-slate-800">${esc(ENTITY_LABELS[h.entity])}: ${statusBadge(h.result)} <span class="text-sm text-slate-500 font-semibold ml-1">${esc(METHODS[h.method])} · ${new Date(h.checked_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span></p>
                ${h.notes_to_party ? `<p class="text-base text-slate-600 font-medium">To supplier: ${esc(h.notes_to_party)}</p>` : ""}
                ${h.internal_notes ? `<p class="text-base text-slate-500 font-medium italic">Internal: ${esc(h.internal_notes)}</p>` : ""}
            </div>`).join("") : '<p class="text-slate-500 font-semibold">No decisions recorded yet.</p>'}</div>`;

        return `<button data-action="back" class="btn-light mb-6">← Back</button>
            <div class="space-y-6">${company}${sites}${licences}${questionnaire}${verdict}${history}</div>`;
    }


    // ---------------------------------------------------------------------
    // Actions
    // ---------------------------------------------------------------------

    async function openSupplier(id) {
        banner("");
        await loadDetail(id);
        render();
        window.scrollTo({ top: 0 });
    }

    async function recordDecision(form) {
        const data = new FormData(form);
        const result = data.get("result");
        const note = (data.get("notes_to_party") || "").trim();
        if (result !== "verified" && !note) throw new Error("Please write a note to the supplier explaining what to change.");
        const row = {
            entity: form.dataset.entity,
            entity_id: form.dataset.id,
            method: data.get("method"),
            result,
            notes_to_party: note || null,
            internal_notes: (data.get("internal_notes") || "").trim() || null,
            next_review_date: data.get("next_review_date") || null,
        };
        const { error } = await db.from("verifications").insert(row);
        if (error) throw error;
        const supplierId = state.detail.supplier.id;
        await Promise.all([loadOverview(), loadDetail(supplierId)]);
        render();
        banner(`${ENTITY_LABELS[row.entity]}: decision recorded (${RESULTS[result].toLowerCase()}).`, "ok");
    }

    document.addEventListener("submit", (e) => {
        if (!e.target.classList.contains("decision-form")) return;
        e.preventDefault();
        banner("");
        busy(e.target, () => recordDecision(e.target));
    });

    document.addEventListener("click", async (e) => {
        const file = e.target.closest(".view-file");
        try {
            if (file) {
                window.ExcipurePortal.viewFile(db, file.dataset.path);
                return;
            }
            const tab = e.target.closest("[data-tab]");
            if (tab) {
                banner("");
                state.detail = null;
                state.tab = tab.dataset.tab;
                if (state.tab === "expiring") await loadExpiring();
                else await loadOverview();
                render();
                return;
            }
            const open = e.target.closest("[data-open]");
            if (open) {
                await openSupplier(open.dataset.open);
                return;
            }
            const action = e.target.closest("[data-action]")?.dataset.action;
            if (action === "sign-out") {
                await db.auth.signOut();
            } else if (action === "back") {
                state.detail = null;
                await loadOverview();
                render();
            } else if (action === "under-review") {
                const { error } = await db.from("suppliers").update({ status: "under_review" }).eq("id", state.detail.supplier.id);
                if (error) throw error;
                await openSupplier(state.detail.supplier.id);
                banner("Marked as under review. The supplier now sees this status.", "info");
            }
        } catch (error) {
            banner(friendlyError(error));
        }
    });
})();
