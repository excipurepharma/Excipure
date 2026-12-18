// Excipure supplier portal: account, company, sites, licences, quality
// questionnaire and submission for review. What each user may read or change
// is enforced by the database (row level security); this page only guides.
(function () {
    "use strict";

    const $ = (id) => document.getElementById(id);
    const show = (id, on = true) => $(id).classList.toggle("hidden", !on);

    const cfg = window.EXCIPURE_SUPABASE || {};
    if (!cfg.url || !cfg.key || !window.supabase) {
        show("config-view");
        lucide.createIcons();
        return;
    }

    // Read before the client consumes the link in the address bar.
    let recovering = /type=recovery/.test(location.hash);
    const confirmingEmail = /type=signup/.test(location.hash);

    const db = window.supabase.createClient(cfg.url, cfg.key);
    const BUCKET = "documents";
    const MAX_FILE_BYTES = 10 * 1024 * 1024;
    const FILE_TYPES = ["application/pdf", "image/png", "image/jpeg"];
    const TERMS_VERSION = "supplier-2026-11";

    const CONSTITUTIONS = {
        pvt_ltd: "Private limited company",
        public_ltd: "Public limited company",
        llp: "LLP",
        partnership: "Partnership firm",
        proprietorship: "Proprietorship",
    };
    const BUSINESS_TYPES = {
        manufacturer: "Manufacturer",
        importer: "Authorised importer",
        distributor: "Distributor",
        repacker: "Repacker",
    };
    const SITE_TYPES = { manufacturing: "Manufacturing", warehouse: "Warehouse", both: "Manufacturing and warehouse" };
    const STORAGE = {
        cold_2_8c: "Cold (2–8 °C)",
        cool_8_15c: "Cool (8–15 °C)",
        controlled_15_25c: "Controlled room temperature (15–25 °C)",
        ambient_above_25c: "Ambient (above 25 °C)",
        other: "Other",
    };
    const LICENCE_TYPES = {
        drug_manufacturing: "Drug manufacturing licence (Form 25 / 28)",
        wholesale_drug: "Wholesale drug licence (Form 20B / 21B)",
        who_gmp_copp: "WHO-GMP / COPP",
        schedule_m: "Schedule M compliance",
        excipact_ipec: "EXCiPACT / IPEC-GMP",
        iso_9001: "ISO 9001",
        iso_22000_fssc: "ISO 22000 / FSSC 22000",
        fssai: "FSSAI",
        halal: "Halal",
        kosher: "Kosher",
        other: "Other",
    };
    const STATUS = {
        draft: ["Not submitted", "bg-slate-100 text-slate-500"],
        submitted: ["Awaiting review", "bg-blue-50 text-[#004b8d]"],
        under_review: ["Under review", "bg-amber-50 text-amber-700"],
        verified: ["Verified", "bg-green-50 text-[#1a7139]"],
        changes_requested: ["Changes requested", "bg-amber-50 text-amber-700"],
        rejected: ["Rejected", "bg-red-50 text-red-700"],
        suspended: ["Suspended", "bg-red-50 text-red-700"],
    };

    // Supplier qualification checklist QA007, questions 8 and 10-17 plus the
    // platform's own. sop: optional supporting file when the answer is yes.
    const QUESTIONS = [
        { key: "temp_rh_monitored", q: "Are temperature and relative humidity monitored in the storage areas?", sop: "temp_rh_sop_path" },
        { key: "excursion_procedure", q: "Is there a procedure for handling temperature or humidity excursions?", sop: "excursion_sop_path" },
        { key: "stored_on_pallets", q: "Are materials stored on pallets or racks, off the floor?", noNote: "storage_method_note" },
        { key: "pest_control", q: "Is there a pest control programme?", sop: "pest_control_path" },
        { key: "mixup_prevention", q: "Are there procedures to prevent mix-ups between materials?", sop: "mixup_sop_path" },
        { key: "complaint_procedure", q: "Is there a procedure for handling customer complaints?", sop: "complaint_sop_path" },
        { key: "rejected_area", q: "Is there a separate, secured area for rejected materials?" },
        { key: "repackaging", q: "Do you repack or relabel materials?", yesNote: "repackaging_details" },
        { key: "recall_procedure", q: "Is there a product recall procedure?", sop: "recall_sop_path" },
        { key: "notifies_changes", q: "Will you inform buyers before changing the process, site or source of a material?" },
        { key: "open_to_audits", q: "Are you open to audits by buyers or Excipure?" },
    ];

    const STEPS = [
        { key: "company", label: "Company", icon: "building-2" },
        { key: "sites", label: "Sites", icon: "factory" },
        { key: "licences", label: "Licences", icon: "badge-check" },
        { key: "quality", label: "Quality", icon: "clipboard-check" },
        { key: "submit", label: "Submit", icon: "send" },
    ];

    const state = {
        user: null,
        profile: null,
        supplier: null,
        priv: null,
        sites: [],
        licences: [],
        questionnaire: null,
        step: "company",
        editSiteId: null,
        editLicenceId: null,
        newQuestionnaire: false,
    };


    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------

    function esc(value) {
        return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    }

    function banner(message, kind = "error") {
        const el = $("banner");
        const styles = {
            error: "bg-red-50 text-red-700 border border-red-100",
            ok: "bg-green-50 text-[#1a7139] border border-green-100",
            info: "bg-blue-50 text-[#004b8d] border border-blue-100",
        };
        el.className = `max-w-5xl mx-auto mb-8 p-5 rounded-2xl font-bold ${styles[kind]}`;
        el.textContent = message;
        if (!message) el.classList.add("hidden");
        else window.scrollTo({ top: 0, behavior: "smooth" });
    }

    function friendlyError(error) {
        const m = error?.message || String(error);
        if (/gstin_key/.test(m)) return "This GSTIN is already registered. If it is your company, please contact us.";
        if (/gstin_check/.test(m)) return "Please check the GSTIN: 15 characters, for example 36ABCDE1234F1Z5.";
        if (/pan_check/.test(m)) return "Please check the PAN: 10 characters, for example ABCDE1234F.";
        if (/pincode_check/.test(m)) return "PIN code must be 6 digits.";
        if (/licences_site_id_supplier_id_fkey|licences_site_id_fkey|violates foreign key.*licences/.test(m)) return "This site has licences attached. Remove those licences first.";
        if (/supplier_products/.test(m) && /foreign key/.test(m)) return "This site is used by a product listing. Change the listing first.";
        if (/Invalid login credentials/.test(m)) return "Email or password is incorrect.";
        if (/Email not confirmed/.test(m)) return "Please confirm your email first: open the link we sent to your inbox.";
        if (/rate limit/i.test(m)) return "Too many attempts. Please wait a few minutes and try again.";
        return m;
    }

    const fmtDate = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");
    const today = () => new Date().toLocaleDateString("en-CA");
    const num = (v) => (v === null || v === undefined ? null : Number(v));

    function statusBadge(status) {
        const [label, cls] = STATUS[status] || [status, "bg-slate-100 text-slate-500"];
        return `<span class="inline-block px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider ${cls}">${esc(label)}</span>`;
    }

    // Uploads are stored as <time>-<random>-<original name>.<ext>; older ones have no name.
    function fileName(path) {
        const last = String(path).split("/").pop();
        const named = last.match(/^\d+-[a-z0-9]+-(.+)$/);
        return named ? named[1] : `Uploaded file (.${last.split(".").pop()})`;
    }

    function fileChip(path) {
        return `<span class="inline-flex items-center gap-2 font-semibold text-slate-700 break-all"><i data-lucide="file-text" class="w-4 h-4 shrink-0 text-[#004b8d]"></i>${esc(fileName(path))}</span>
            <button type="button" class="view-file text-[#004b8d] underline font-bold" data-path="${esc(path)}">View</button>`;
    }

    function optionalTag(required) {
        return required ? "" : ' <span class="normal-case tracking-normal font-bold text-slate-400">(optional)</span>';
    }

    // One form field. f: { name, label, type, required, options, attrs, hint, full }
    function field(f, value) {
        const id = "f-" + f.name;
        const req = f.required ? " required" : "";
        const attrs = f.attrs || "";
        let control;
        if (f.type === "select") {
            control = `<select id="${id}" name="${f.name}" class="inp"${req}><option value="">Select…</option>` +
                Object.entries(f.options).map(([k, label]) => `<option value="${k}"${k === value ? " selected" : ""}>${esc(label)}</option>`).join("") +
                "</select>";
        } else if (f.type === "textarea") {
            control = `<textarea id="${id}" name="${f.name}" rows="3" class="inp resize-none"${req} ${attrs}>${esc(value)}</textarea>`;
        } else if (f.type === "file") {
            control = `<input id="${id}" name="${f.name}" type="file" accept="application/pdf,image/png,image/jpeg" class="inp file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:bg-blue-50 file:text-[#004b8d] file:font-black"${value ? "" : req}>` +
                (value ? `<div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"><span class="text-slate-500 font-semibold">Uploaded:</span>${fileChip(value)}</div>
                    <p class="hint">Choose a new file only if you want to replace it.</p>` : "");
        } else {
            control = `<input id="${id}" name="${f.name}" type="${f.type || "text"}" value="${esc(value)}" class="inp"${req} ${attrs}>`;
        }
        return `<div class="${f.full ? "md:col-span-2" : ""}"><label class="lbl" for="${id}">${esc(f.label)}${optionalTag(f.required)}</label>${control}${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ""}</div>`;
    }

    // Form values by name; blank text becomes null, checkboxes become arrays.
    function values(form) {
        const out = {};
        for (const el of form.elements) {
            if (!el.name || el.type === "file" || el.type === "submit" || el.type === "button") continue;
            if (el.type === "checkbox") {
                out[el.name] = out[el.name] || [];
                if (el.checked) out[el.name].push(el.value);
            } else if (el.type === "radio") {
                if (el.checked) out[el.name] = el.value;
            } else {
                const v = el.value.trim();
                out[el.name] = v === "" ? null : v;
            }
        }
        return out;
    }

    const fileOf = (form, name) => form.elements[name]?.files?.[0] || null;

    function checkFile(file) {
        if (!file) return;
        if (!FILE_TYPES.includes(file.type)) throw new Error(`${file.name}: please upload a PDF, PNG or JPEG file.`);
        if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 10 MB.`);
    }

    // Files are never overwritten: every upload gets a new path.
    async function upload(file, kind) {
        checkFile(file);
        const ext = file.type === "application/pdf" ? "pdf" : file.type === "image/png" ? "png" : "jpg";
        const name = file.name.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "file";
        const path = `suppliers/${state.supplier.id}/${kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}.${ext}`;
        const { error } = await db.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
        if (error) throw error;
        return path;
    }

    async function viewFile(path) {
        const win = window.open("", "_blank");
        const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 60);
        if (error) {
            win?.close();
            banner(friendlyError(error));
            return;
        }
        if (win) win.location = data.signedUrl;
        else window.location = data.signedUrl;
    }

    // Runs a form action with the button disabled and errors shown in the banner.
    async function busy(form, action) {
        const button = form.querySelector('button[type="submit"]');
        const label = button?.textContent;
        if (button) {
            button.disabled = true;
            button.textContent = "Please wait…";
        }
        try {
            await action();
        } catch (error) {
            banner(friendlyError(error));
        } finally {
            if (button) {
                button.disabled = false;
                button.textContent = label;
            }
        }
    }


    // ---------------------------------------------------------------------
    // Signed out
    // ---------------------------------------------------------------------

    function showOnly(view) {
        for (const id of ["auth-view", "portal-view", "not-supplier-view", "config-view"]) show(id, id === view);
        const signOut = $("sign-out");
        signOut.classList.toggle("hidden", view === "auth-view");
        signOut.classList.toggle("flex", view !== "auth-view");
    }

    function showAuth(tab) {
        showOnly("auth-view");
        show("auth-tabs", tab === "signin" || tab === "register");
        for (const b of document.querySelectorAll(".auth-tab")) b.classList.toggle("active", b.dataset.tab === tab);
        for (const f of document.querySelectorAll(".auth-form")) f.classList.toggle("hidden", f.id !== `${tab}-form`);
        lucide.createIcons();
    }

    $("signin-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const form = e.target;
        busy(form, async () => {
            const v = values(form);
            const { error } = await db.auth.signInWithPassword({ email: v.email, password: form.elements.password.value });
            if (error) throw error;
            banner("");
        });
    });

    $("register-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const form = e.target;
        busy(form, async () => {
            const v = values(form);
            const { data, error } = await db.auth.signUp({
                email: v.email,
                password: form.elements.password.value,
                options: {
                    emailRedirectTo: `${location.origin}/supplier`,
                    data: {
                        role: "supplier",
                        full_name: v.full_name,
                        designation: v.designation,
                        phone: v.phone,
                        terms_version: TERMS_VERSION,
                    },
                },
            });
            if (error) throw error;
            // With email confirmation on, an existing address returns a user with no identities.
            if (data.user && data.user.identities?.length === 0) {
                throw new Error("An account with this email already exists. Please sign in instead.");
            }
            if (typeof gtag === "function") gtag("event", "sign_up", { method: "supplier_portal" });
            if (!data.session) {
                form.reset();
                showAuth("signin");
                banner(`Almost done: we've sent a confirmation link to ${v.email}. Open it to continue.`, "info");
            }
        });
    });

    $("forgot-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const form = e.target;
        busy(form, async () => {
            const { error } = await db.auth.resetPasswordForEmail(values(form).email, { redirectTo: `${location.origin}/supplier` });
            if (error) throw error;
            showAuth("signin");
            banner("If that email has an account, a reset link is on its way.", "info");
        });
    });

    $("reset-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const form = e.target;
        busy(form, async () => {
            const { error } = await db.auth.updateUser({ password: form.elements.password.value });
            if (error) throw error;
            recovering = false;
            history.replaceState(null, "", location.pathname);
            banner("Password updated.", "ok");
            await enterPortal();
        });
    });

    $("sign-out").addEventListener("click", async () => {
        await db.auth.signOut();
    });


    // ---------------------------------------------------------------------
    // Signed in: load everything the supplier owns
    // ---------------------------------------------------------------------

    async function loadAll() {
        const uid = state.user.id;
        const { data: profile, error } = await db.from("profiles").select("*").eq("id", uid).maybeSingle();
        if (error) throw error;
        if (!profile) throw new Error("Your account is not set up correctly. Please contact us.");
        state.profile = profile;
        if (profile.role !== "supplier") return false;

        const meta = state.user.user_metadata || {};
        if (!profile.terms_accepted_at && meta.terms_version) {
            await db.from("profiles")
                .update({ terms_version: meta.terms_version, terms_accepted_at: new Date().toISOString() })
                .eq("id", uid);
        }

        state.supplier = null;
        state.priv = null;
        state.sites = [];
        state.licences = [];
        state.questionnaire = null;
        const sid = profile.supplier_id;
        if (!sid) return true;

        const [s, p, sites, licences, q] = await Promise.all([
            db.from("suppliers").select("*").eq("id", sid).single(),
            db.from("supplier_private").select("*").eq("supplier_id", sid).maybeSingle(),
            db.from("supplier_sites").select("*").eq("supplier_id", sid).order("created_at"),
            db.from("licences").select("*").eq("supplier_id", sid).order("created_at"),
            db.from("quality_questionnaires").select("*").eq("supplier_id", sid).eq("is_current", true).maybeSingle(),
        ]);
        for (const r of [s, p, sites, licences, q]) if (r.error) throw r.error;
        state.supplier = s.data;
        state.priv = p.data;
        state.sites = sites.data;
        state.licences = licences.data;
        state.questionnaire = q.data;
        return true;
    }

    async function enterPortal() {
        try {
            const isSupplier = await loadAll();
            if (!isSupplier) {
                showOnly("not-supplier-view");
                return;
            }
            showOnly("portal-view");
            render();
        } catch (error) {
            showOnly("portal-view");
            banner(friendlyError(error));
        }
    }

    db.auth.onAuthStateChange((event, session) => {
        // Supabase asks that no other calls are awaited inside this callback.
        setTimeout(async () => {
            if (event === "PASSWORD_RECOVERY" || (recovering && session)) {
                state.user = session?.user ?? null;
                showAuth("reset");
                return;
            }
            if (event === "SIGNED_OUT" || !session) {
                Object.assign(state, { user: null, profile: null, supplier: null, step: "company" });
                showAuth("signin");
                return;
            }
            if (state.user?.id === session.user.id) return;   // token refresh etc.
            state.user = session.user;
            if (confirmingEmail) {
                history.replaceState(null, "", location.pathname);
                banner("Email confirmed. Welcome! Start with your company details.", "ok");
            }
            await enterPortal();
        }, 0);
    });


    // ---------------------------------------------------------------------
    // Portal rendering
    // ---------------------------------------------------------------------

    const requiredLicenceType = () =>
        (state.supplier?.business_types || []).includes("manufacturer") ? "drug_manufacturing" : "wholesale_drug";

    const needsCin = () => ["pvt_ltd", "public_ltd", "llp"].includes(state.supplier?.constitution);

    function hasRequiredLicence() {
        const type = requiredLicenceType();
        return state.licences.some((l) =>
            l.licence_type === type &&
            !["rejected", "suspended"].includes(l.status) &&
            (!l.valid_until || l.valid_until >= today()));
    }

    function stepDone(key) {
        const s = state.supplier;
        if (!s) return false;
        switch (key) {
            case "company": return !!s.org_chart_path && (!needsCin() || !!state.priv?.cin_llpin);
            case "sites": return state.sites.length > 0;
            case "licences": return hasRequiredLicence();
            case "quality": return !!state.questionnaire && state.questionnaire.status !== "rejected";
            case "submit": return !["draft", "changes_requested"].includes(s.status);
        }
        return false;
    }

    function render() {
        const s = state.supplier;
        $("portal-greeting").textContent = `Signed in as ${state.profile.full_name || state.user.email}`;
        $("portal-company").textContent = s ? s.legal_name : "Register your company";
        $("portal-status").innerHTML = s ? statusBadge(s.status) : "";

        $("steps").innerHTML = STEPS.map((step, i) => {
            const locked = i > 0 && !s;
            const done = stepDone(step.key);
            const active = state.step === step.key;
            const cls = active ? "bg-[#004b8d] text-white"
                : locked ? "text-slate-300 cursor-not-allowed"
                : "text-slate-500 hover:bg-slate-50";
            return `<button data-step="${step.key}" ${locked ? "disabled" : ""} class="flex flex-col md:flex-row items-center justify-center gap-1 md:gap-2 py-3 rounded-xl font-black text-xs md:text-sm uppercase tracking-wide transition ${cls}">
                <i data-lucide="${done ? "check-circle-2" : step.icon}" class="w-4 h-4 ${done && !active ? "text-[#1a7139]" : ""}"></i>${step.label}</button>`;
        }).join("");

        const content = { company: renderCompany, sites: renderSites, licences: renderLicences, quality: renderQuality, submit: renderSubmit };
        $("step-content").innerHTML = content[state.step]();
        lucide.createIcons();
    }

    function reviewNote(record) {
        return record?.review_note && ["changes_requested", "rejected", "suspended"].includes(record.status)
            ? `<div class="mb-6 p-4 rounded-2xl bg-amber-50 text-amber-800 font-semibold"><span class="font-black uppercase text-sm tracking-wider block mb-1">Note from Excipure</span>${esc(record.review_note)}</div>`
            : "";
    }

    function heading(title, text) {
        return `<h2 class="text-2xl font-black text-[#004b8d] uppercase mb-2">${esc(title)}</h2><p class="text-slate-500 font-medium mb-8">${text}</p>`;
    }


    // ---- Step 1: company -------------------------------------------------

    const COMPANY_FIELDS = [
        { name: "legal_name", label: "Legal name (as on the GST certificate)", required: true, full: true, attrs: 'maxlength="200"' },
        { name: "trade_name", label: "Trade / brand name", attrs: 'maxlength="200"' },
        { name: "constitution", label: "Constitution", type: "select", options: CONSTITUTIONS, required: true },
        { name: "gstin", label: "GSTIN", required: true, attrs: 'maxlength="15" pattern="[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][1-9A-Za-z][Zz][0-9A-Za-z]" style="text-transform:uppercase"', hint: "15 characters, e.g. 36ABCDE1234F1Z5" },
        { name: "pan", src: "priv", label: "PAN", attrs: 'maxlength="10" pattern="[A-Za-z]{5}[0-9]{4}[A-Za-z]" style="text-transform:uppercase"', hint: "Kept private: never shown to buyers" },
        { name: "cin_llpin", src: "priv", label: "CIN / LLPIN", attrs: 'maxlength="21" style="text-transform:uppercase"', hint: "Required for companies and LLPs" },
        { name: "year_established", label: "Year established", type: "number", attrs: 'min="1800" max="2100"' },
        { name: "registered_address", label: "Registered address", type: "textarea", required: true, full: true, attrs: 'maxlength="500"' },
        { name: "city", label: "City", required: true, attrs: 'maxlength="100"' },
        { name: "state", label: "State", required: true, attrs: 'maxlength="100"' },
        { name: "pincode", label: "PIN code", required: true, attrs: 'maxlength="6" pattern="[1-9][0-9]{5}"' },
        { name: "employee_count", label: "Number of employees", type: "number", required: true, attrs: 'min="0"' },
        { name: "website", label: "Website", type: "url", attrs: 'placeholder="https://"' },
        { name: "qa_head_name", label: "QA head: name", required: true, attrs: 'maxlength="120"' },
        { name: "qa_head_email", label: "QA head: email", type: "email", required: true },
        { name: "qa_head_phone", label: "QA head: phone", type: "tel", required: true, attrs: 'maxlength="15"' },
        { name: "sales_contact_name", src: "priv", label: "Sales contact: name", attrs: 'maxlength="120"' },
        { name: "sales_contact_email", src: "priv", label: "Sales contact: email", type: "email" },
        { name: "sales_contact_phone", src: "priv", label: "Sales contact: phone", type: "tel", attrs: 'maxlength="15"' },
        { name: "org_chart_path", label: "Organisation chart", type: "file", required: true, full: true, hint: "PDF, PNG or JPEG, up to 10 MB. Shows who is responsible for quality." },
    ];

    function renderCompany() {
        const s = state.supplier || {};
        const priv = state.priv || {};
        const types = s.business_types || [];
        const typeBoxes = Object.entries(BUSINESS_TYPES).map(([k, label]) =>
            `<label class="flex items-center gap-3 p-4 bg-slate-50 rounded-2xl font-bold text-slate-600 cursor-pointer">
                <input type="checkbox" name="business_types" value="${k}" ${types.includes(k) ? "checked" : ""} class="w-4 h-4 accent-[#004b8d]">${esc(label)}</label>`).join("");
        return reviewNote(state.supplier) +
            heading("Company details", "As on your GST registration. Excipure checks these against the GST and MCA portals.") +
            `<form id="company-form" class="grid md:grid-cols-2 gap-5">
                <div class="md:col-span-2"><span class="lbl">What does your company do?</span>
                    <div class="grid grid-cols-2 md:grid-cols-4 gap-3">${typeBoxes}</div>
                    <p class="hint">Only manufacturers and authorised importers can register.</p></div>
                ${COMPANY_FIELDS.map((f) => field(f, (f.src === "priv" ? priv : s)[f.name])).join("")}
                <div class="md:col-span-2 flex justify-end"><button type="submit" class="btn-primary">${state.supplier ? "Save changes" : "Save and continue"}</button></div>
            </form>` +
            (state.supplier?.status === "verified" ? '<p class="hint mt-4">Changing verified details sends your company back for review.</p>' : "");
    }

    async function saveCompany(form) {
        const v = values(form);
        const types = v.business_types || [];
        if (!types.includes("manufacturer") && !types.includes("importer")) {
            throw new Error("Only manufacturers and authorised importers can register. Please tick at least one of them.");
        }
        if (["pvt_ltd", "public_ltd", "llp"].includes(v.constitution) && !v.cin_llpin) {
            throw new Error("Please enter the CIN / LLPIN for a company or LLP.");
        }
        const chart = fileOf(form, "org_chart_path");
        checkFile(chart);

        const row = {
            legal_name: v.legal_name,
            trade_name: v.trade_name,
            constitution: v.constitution,
            business_types: types,
            gstin: v.gstin.toUpperCase(),
            registered_address: v.registered_address,
            city: v.city,
            state: v.state,
            pincode: v.pincode,
            year_established: num(v.year_established),
            employee_count: num(v.employee_count),
            website: v.website,
            qa_head_name: v.qa_head_name,
            qa_head_email: v.qa_head_email,
            qa_head_phone: v.qa_head_phone,
        };
        const isNew = !state.supplier;
        const query = isNew
            ? db.from("suppliers").insert(row)
            : db.from("suppliers").update(row).eq("id", state.supplier.id);
        const { data: supplier, error } = await query.select().single();
        if (error) throw error;
        state.supplier = supplier;

        const { error: privError } = await db.from("supplier_private").upsert({
            supplier_id: supplier.id,
            pan: v.pan ? v.pan.toUpperCase() : null,
            cin_llpin: v.cin_llpin ? v.cin_llpin.toUpperCase() : null,
            sales_contact_name: v.sales_contact_name,
            sales_contact_email: v.sales_contact_email,
            sales_contact_phone: v.sales_contact_phone,
        });
        if (privError) throw privError;

        if (chart) {
            const path = await upload(chart, "org-chart");
            const { error: chartError } = await db.from("suppliers").update({ org_chart_path: path }).eq("id", supplier.id);
            if (chartError) throw chartError;
        }

        await loadAll();
        if (isNew) state.step = "sites";
        banner(isNew ? "Company saved. Next, add your manufacturing site or warehouse." : "Company details saved.", "ok");
        render();
    }


    // ---- Step 2: sites ---------------------------------------------------

    const SITE_FIELDS = [
        { name: "name", label: "Site name", required: true, attrs: 'maxlength="120" placeholder="e.g. Unit 1, Jeedimetla"' },
        { name: "site_type", label: "Site type", type: "select", options: SITE_TYPES, required: true },
        { name: "address", label: "Address", type: "textarea", required: true, full: true, attrs: 'maxlength="500"' },
        { name: "city", label: "City", required: true, attrs: 'maxlength="100"' },
        { name: "state", label: "State", required: true, attrs: 'maxlength="100"' },
        { name: "pincode", label: "PIN code", required: true, attrs: 'maxlength="6" pattern="[1-9][0-9]{5}"' },
        { name: "storage_condition", label: "Storage condition", type: "select", options: STORAGE, required: true },
        { name: "storage_condition_note", label: "Storage details", full: true, attrs: 'maxlength="300"', hint: "Required if you chose Other" },
    ];

    function renderSites() {
        const editing = state.sites.find((x) => x.id === state.editSiteId) || {};
        const cards = state.sites.map((site) =>
            `<div class="p-5 bg-slate-50 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div><p class="font-black text-slate-800">${esc(site.name)} <span class="text-sm text-slate-500 uppercase tracking-wide ml-2">${esc(SITE_TYPES[site.site_type])}</span></p>
                <p class="text-base text-slate-600 font-medium">${esc(site.address)}, ${esc(site.city)}, ${esc(site.state)} ${esc(site.pincode)} · ${esc(STORAGE[site.storage_condition])}</p></div>
                <div class="flex gap-2 shrink-0">
                    <button data-action="edit-site" data-id="${site.id}" class="btn-light">Edit</button>
                    <button data-action="delete-site" data-id="${site.id}" class="btn-light">Delete</button>
                </div></div>`).join("");
        return heading("Sites", "Every manufacturing site and warehouse where you make or store the materials you will list.") +
            (cards ? `<div class="space-y-3 mb-10">${cards}</div>` : "") +
            `<h3 class="font-black text-slate-700 uppercase tracking-wider text-base mb-5">${state.editSiteId ? "Edit site" : "Add a site"}</h3>
            <form id="site-form" class="grid md:grid-cols-2 gap-5">
                ${SITE_FIELDS.map((f) => field(f, editing[f.name])).join("")}
                <div class="md:col-span-2 flex justify-end gap-3">
                    ${state.editSiteId ? '<button type="button" data-action="cancel-site" class="btn-light">Cancel</button>' : ""}
                    <button type="submit" class="btn-primary">${state.editSiteId ? "Save site" : "Add site"}</button></div>
            </form>` +
            (state.sites.length ? `<div class="flex justify-end mt-8"><button data-step="licences" class="btn-light">Next: licences →</button></div>` : "");
    }

    async function saveSite(form) {
        const v = values(form);
        if (v.storage_condition === "other" && !v.storage_condition_note) throw new Error("Please describe the storage condition.");
        const row = {
            name: v.name,
            site_type: v.site_type,
            address: v.address,
            city: v.city,
            state: v.state,
            pincode: v.pincode,
            storage_condition: v.storage_condition,
            storage_condition_note: v.storage_condition_note,
        };
        const { error } = state.editSiteId
            ? await db.from("supplier_sites").update(row).eq("id", state.editSiteId)
            : await db.from("supplier_sites").insert({ ...row, supplier_id: state.supplier.id });
        if (error) throw error;
        state.editSiteId = null;
        await loadAll();
        banner("Site saved.", "ok");
        render();
    }


    // ---- Step 3: licences ------------------------------------------------

    function renderLicences() {
        const required = requiredLicenceType();
        const editing = state.licences.find((x) => x.id === state.editLicenceId) || {};
        const siteOptions = Object.fromEntries(state.sites.map((x) => [x.id, `${x.name}, ${x.city}`]));
        const cards = state.licences.map((l) => {
            const site = state.sites.find((x) => x.id === l.site_id);
            const expired = l.valid_until && l.valid_until < today();
            return `<div class="p-5 bg-slate-50 rounded-2xl">
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div><p class="font-black text-slate-800">${esc(LICENCE_TYPES[l.licence_type])}${l.licence_type_note ? ` (${esc(l.licence_type_note)})` : ""} ${statusBadge(l.status)}</p>
                    <p class="text-base text-slate-600 font-medium">No. ${esc(l.number)} · ${esc(l.issuing_authority)} · ${esc(site?.name || "")}<br>
                    Issued ${fmtDate(l.issue_date)}${l.valid_until ? ` · <span class="${expired ? "text-red-600 font-bold" : ""}">valid until ${fmtDate(l.valid_until)}${expired ? " (expired)" : ""}</span>` : ""}</p>
                    <p class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">${fileChip(l.file_path)}</p></div>
                    <div class="flex gap-2 shrink-0">
                        <button data-action="edit-licence" data-id="${l.id}" class="btn-light">Edit</button>
                        ${l.status === "verified" ? "" : `<button data-action="delete-licence" data-id="${l.id}" class="btn-light">Delete</button>`}
                    </div></div>
                ${l.review_note && l.status !== "verified" ? `<p class="mt-3 text-base font-semibold text-amber-800">Excipure: ${esc(l.review_note)}</p>` : ""}
            </div>`;
        }).join("");

        if (!state.sites.length) {
            return heading("Licences", "Licences are issued for a site, so add a site first.") +
                '<button data-step="sites" class="btn-primary">Add a site</button>';
        }

        const fields = [
            { name: "licence_type", label: "Licence or certificate", type: "select", options: LICENCE_TYPES, required: true },
            { name: "licence_type_note", label: "If other, which one", attrs: 'maxlength="120"' },
            { name: "site_id", label: "Site", type: "select", options: siteOptions, required: true },
            { name: "number", label: "Licence / certificate number", required: true, attrs: 'maxlength="120"' },
            { name: "issuing_authority", label: "Issued by", required: true, attrs: 'maxlength="200" placeholder="e.g. Drugs Control Administration, Telangana"' },
            { name: "issue_date", label: "Issue date", type: "date", required: true },
            { name: "valid_until", label: "Valid until", type: "date", hint: "Leave blank only if it has no expiry date" },
            { name: "file_path", label: "Copy of the licence", type: "file", required: true, full: true, hint: "PDF, PNG or JPEG, up to 10 MB" },
        ];
        return heading("Licences and certificates",
            `Required for the Verified badge: your <b>${esc(LICENCE_TYPES[required])}</b>. Add other certificates too (WHO-GMP, ISO, FSSAI…): buyers' QA teams look for them.`) +
            (hasRequiredLicence() ? "" : `<div class="mb-8 p-4 rounded-2xl bg-blue-50 text-[#004b8d] font-semibold">Still needed: ${esc(LICENCE_TYPES[required])}</div>`) +
            (cards ? `<div class="space-y-3 mb-10">${cards}</div>` : "") +
            `<h3 class="font-black text-slate-700 uppercase tracking-wider text-base mb-5">${state.editLicenceId ? "Edit licence" : "Add a licence or certificate"}</h3>
            <form id="licence-form" class="grid md:grid-cols-2 gap-5">
                ${fields.map((f) => field(f, editing[f.name] ?? licenceDefault(f.name, required))).join("")}
                <div class="md:col-span-2 flex justify-end gap-3">
                    ${state.editLicenceId ? '<button type="button" data-action="cancel-licence" class="btn-light">Cancel</button>' : ""}
                    <button type="submit" class="btn-primary">${state.editLicenceId ? "Save licence" : "Add licence"}</button></div>
            </form>` +
            (hasRequiredLicence() ? `<div class="flex justify-end mt-8"><button data-step="quality" class="btn-light">Next: quality questionnaire →</button></div>` : "");
    }

    // For a new licence: the one still needed, and the only site if there is one.
    function licenceDefault(name, required) {
        if (state.editLicenceId) return undefined;
        if (name === "licence_type" && !hasRequiredLicence()) return required;
        if (name === "site_id" && state.sites.length === 1) return state.sites[0].id;
        return undefined;
    }

    async function saveLicence(form) {
        const v = values(form);
        if (v.licence_type === "other" && !v.licence_type_note) throw new Error("Please say which licence or certificate this is.");
        if (v.valid_until && v.valid_until <= v.issue_date) throw new Error("'Valid until' must be after the issue date.");
        const file = fileOf(form, "file_path");
        checkFile(file);
        const row = {
            licence_type: v.licence_type,
            licence_type_note: v.licence_type === "other" ? v.licence_type_note : null,
            site_id: v.site_id,
            number: v.number,
            issuing_authority: v.issuing_authority,
            issue_date: v.issue_date,
            valid_until: v.valid_until,
        };
        if (file) row.file_path = await upload(file, "licences");
        const { error } = state.editLicenceId
            ? await db.from("licences").update(row).eq("id", state.editLicenceId)
            : await db.from("licences").insert({ ...row, supplier_id: state.supplier.id, status: "submitted" });
        if (error) throw error;
        state.editLicenceId = null;
        await loadAll();
        banner("Licence saved.", "ok");
        render();
    }


    // ---- Step 4: quality questionnaire -----------------------------------

    function renderQuality() {
        const q = state.questionnaire;
        if (q && !state.newQuestionnaire) {
            const answers = QUESTIONS.map((item, i) =>
                `<tr class="border-b border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">${i + 1}. ${esc(item.q)}</td>
                <td class="py-3 font-black ${q[item.key] ? "text-[#1a7139]" : "text-slate-500"}">${q[item.key] ? "Yes" : "No"}
                ${item.sop && q[item.sop] ? `<div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">${fileChip(q[item.sop])}</div>` : ""}</td></tr>`).join("");
            return reviewNote(q) +
                heading("Quality questionnaire", `Signed by ${esc(q.signatory_name)} (${esc(q.signatory_designation)}) on ${fmtDate(q.signed_at)}. ${statusBadge(q.status)}`) +
                `<table class="w-full text-base mb-8"><tbody>${answers}
                    <tr class="border-b border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">How is material status identified?</td><td class="py-3 font-semibold">${esc(q.status_identification)}</td></tr>
                    <tr class="border-b border-slate-100"><td class="py-3 pr-4 text-slate-600 font-medium">Signature${q.seal_path ? " and seal" : ""}</td><td class="py-3"><div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">${fileChip(q.signature_path)}${q.seal_path ? fileChip(q.seal_path) : ""}</div></td></tr>
                </tbody></table>
                <div class="flex flex-col md:flex-row justify-between gap-3">
                    <button data-action="new-questionnaire" class="btn-light">Update answers (signs a new version)</button>
                    <button data-step="submit" class="btn-primary">Next: submit for review</button>
                </div>`;
        }

        const prev = q || {};
        const yesNo = (item, i) => {
            const val = prev[item.key];
            const radio = (v, label) => `<label class="flex items-center gap-2 font-bold text-slate-600 cursor-pointer">
                <input type="radio" name="${item.key}" value="${v}" required ${val === (v === "yes") && item.key in prev ? "checked" : ""} class="w-4 h-4 accent-[#004b8d]">${label}</label>`;
            return `<div class="p-5 bg-slate-50 rounded-2xl space-y-3">
                <p class="font-bold text-slate-700">${i + 1}. ${esc(item.q)}</p>
                <div class="flex gap-8">${radio("yes", "Yes")}${radio("no", "No")}</div>
                ${item.sop ? field({ name: item.sop, label: "SOP or record, if yes", type: "file" }, prev[item.sop]) : ""}
                ${item.noNote ? field({ name: item.noNote, label: "If no, how are materials stored?", attrs: 'maxlength="300"' }, prev[item.noNote]) : ""}
                ${item.yesNote ? field({ name: item.yesNote, label: "If yes, describe the repacking and where it is done", attrs: 'maxlength="300"' }, prev[item.yesNote]) : ""}
            </div>`;
        };
        const legalName = state.supplier.legal_name;
        return heading("Quality questionnaire", "Based on Excipure's supplier qualification checklist (QA007). Answer for all the sites you added. Once signed, answers cannot be edited, only replaced by a newly signed version.") +
            `<form id="quality-form" class="space-y-4">
                ${QUESTIONS.map(yesNo).join("")}
                <div class="grid md:grid-cols-2 gap-5 pt-4">
                    ${field({ name: "status_identification", label: "How do you identify material status (quarantine, approved, rejected)?", type: "textarea", required: true, full: true, attrs: 'maxlength="500" placeholder="e.g. Status labels on every container; separate quarantine and rejected areas"' }, prev.status_identification)}
                    ${field({ name: "last_inspection_authority", label: "Last regulatory inspection: by whom", attrs: 'maxlength="200"' }, prev.last_inspection_authority)}
                    ${field({ name: "last_inspection_date", label: "Last regulatory inspection: date", type: "date" }, prev.last_inspection_date)}
                </div>
                <div class="mt-8 p-6 border-2 border-[#004b8d]/20 rounded-2xl space-y-5">
                    <h3 class="font-black text-[#004b8d] uppercase tracking-wider text-base">Declaration</h3>
                    <div class="grid md:grid-cols-2 gap-5">
                        ${field({ name: "signatory_name", label: "Name of authorised signatory", required: true, attrs: 'maxlength="120"' }, prev.signatory_name ?? state.profile.full_name)}
                        ${field({ name: "signatory_designation", label: "Designation", required: true, attrs: 'maxlength="120"' }, prev.signatory_designation ?? state.profile.designation)}
                        ${field({ name: "signature_path", label: "Signature (scan or photo)", type: "file", required: true }, prev.signature_path)}
                        ${field({ name: "seal_path", label: "Company seal", type: "file" }, prev.seal_path)}
                    </div>
                    <label class="flex gap-3 items-start font-semibold text-slate-600">
                        <input type="checkbox" name="declaration" required class="mt-1 w-4 h-4 accent-[#004b8d]">
                        <span>I declare that the answers above are true and complete, that I am authorised to sign for <b>${esc(legalName)}</b>, and that we will inform Excipure of any change that affects them.</span>
                    </label>
                </div>
                <div class="flex justify-end gap-3 pt-2">
                    ${q ? '<button type="button" data-action="cancel-questionnaire" class="btn-light">Cancel</button>' : ""}
                    <button type="submit" class="btn-primary">Sign and submit</button>
                </div>
            </form>`;
    }

    async function saveQuality(form) {
        const v = values(form);
        const prev = state.questionnaire || {};
        const row = { supplier_id: state.supplier.id };
        for (const item of QUESTIONS) row[item.key] = v[item.key] === "yes";
        if (!row.stored_on_pallets && !v.storage_method_note) throw new Error("Question 3: please describe how materials are stored.");
        if (row.repackaging && !v.repackaging_details) throw new Error("Question 8: please describe the repacking.");

        // Check every file before uploading any of them.
        const fileNames = [...QUESTIONS.filter((x) => x.sop).map((x) => x.sop), "signature_path", "seal_path"];
        for (const name of fileNames) checkFile(fileOf(form, name));
        if (!fileOf(form, "signature_path") && !prev.signature_path) throw new Error("Please upload the signature.");

        for (const item of QUESTIONS.filter((x) => x.sop)) {
            const file = fileOf(form, item.sop);
            row[item.sop] = !row[item.key] ? null : file ? await upload(file, "sops") : prev[item.sop] ?? null;
        }
        const signature = fileOf(form, "signature_path");
        const seal = fileOf(form, "seal_path");
        Object.assign(row, {
            storage_method_note: row.stored_on_pallets ? null : v.storage_method_note,
            repackaging_details: row.repackaging ? v.repackaging_details : null,
            status_identification: v.status_identification,
            last_inspection_authority: v.last_inspection_authority,
            last_inspection_date: v.last_inspection_date,
            signatory_name: v.signatory_name,
            signatory_designation: v.signatory_designation,
            signature_path: signature ? await upload(signature, "signatures") : prev.signature_path,
            seal_path: seal ? await upload(seal, "signatures") : prev.seal_path ?? null,
            declaration_accepted: true,
            status: "submitted",
        });
        const { error } = await db.from("quality_questionnaires").insert(row);
        if (error) throw error;
        state.newQuestionnaire = false;
        await loadAll();
        state.step = "submit";
        banner("Questionnaire signed and saved.", "ok");
        render();
    }


    // ---- Step 5: submit for review ---------------------------------------

    function renderSubmit() {
        const s = state.supplier;
        const checks = [
            { ok: !!s.org_chart_path && (!needsCin() || !!state.priv?.cin_llpin), label: "Company details, CIN and organisation chart", step: "company" },
            { ok: state.sites.length > 0, label: "At least one site", step: "sites" },
            { ok: hasRequiredLicence(), label: `${LICENCE_TYPES[requiredLicenceType()]}, valid today`, step: "licences" },
            { ok: !!state.questionnaire && state.questionnaire.status !== "rejected", label: "Signed quality questionnaire", step: "quality" },
        ];
        const ready = checks.every((c) => c.ok);
        const list = checks.map((c) =>
            `<li class="flex items-center justify-between gap-4 p-4 bg-slate-50 rounded-2xl">
                <span class="flex items-center gap-3 font-bold ${c.ok ? "text-slate-700" : "text-slate-400"}">
                <i data-lucide="${c.ok ? "check-circle-2" : "circle"}" class="w-5 h-5 shrink-0 ${c.ok ? "text-[#1a7139]" : ""}"></i>${esc(c.label)}</span>
                ${c.ok ? "" : `<button data-step="${c.step}" class="btn-light">Complete</button>`}</li>`).join("");

        let action;
        if (["draft", "changes_requested"].includes(s.status)) {
            action = `<button data-action="submit-review" class="btn-primary" ${ready ? "" : "disabled"}>Submit for verification</button>` +
                (ready ? "" : '<p class="hint mt-3">Complete the items above to submit.</p>');
        } else if (s.status === "verified") {
            action = '<p class="font-bold text-[#1a7139]">Your company is verified. Next you will be able to list products and upload their documents.</p>';
        } else if (["submitted", "under_review"].includes(s.status)) {
            action = '<p class="font-bold text-[#004b8d]">Submitted. Excipure is checking your details with GST, MCA and the licensing authorities, and will contact your QA head if anything is needed.</p>';
        } else {
            action = '<p class="font-bold text-red-700">Please contact Excipure about your registration.</p>';
        }
        return reviewNote(s) +
            heading("Submit for verification", "When everything below is ticked, send your registration to Excipure. Verified suppliers get the badge and can list products for verified buyers.") +
            `<ul class="space-y-3 mb-8">${list}</ul>${action}`;
    }

    async function submitForReview() {
        const { error } = await db.from("suppliers").update({ status: "submitted" }).eq("id", state.supplier.id);
        if (error) throw error;
        if (typeof gtag === "function") gtag("event", "supplier_submitted");
        await loadAll();
        banner("Submitted for verification. Thank you!", "ok");
        render();
    }


    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------

    const formHandlers = {
        "company-form": saveCompany,
        "site-form": saveSite,
        "licence-form": saveLicence,
        "quality-form": saveQuality,
    };

    document.addEventListener("submit", (e) => {
        const handler = formHandlers[e.target.id];
        if (!handler) return;
        e.preventDefault();
        banner("");
        busy(e.target, () => handler(e.target));
    });

    document.addEventListener("click", async (e) => {
        const tab = e.target.closest(".auth-tab, .auth-tab-link");
        if (tab) {
            banner("");
            showAuth(tab.dataset.tab);
            return;
        }
        const file = e.target.closest(".view-file");
        if (file) {
            viewFile(file.dataset.path);
            return;
        }
        const step = e.target.closest("[data-step]");
        if (step && !step.disabled) {
            Object.assign(state, { step: step.dataset.step, editSiteId: null, editLicenceId: null, newQuestionnaire: false });
            banner("");
            render();
            window.scrollTo({ top: 0, behavior: "smooth" });
            return;
        }
        const button = e.target.closest("[data-action]");
        if (!button) return;
        const id = button.dataset.id;
        try {
            switch (button.dataset.action) {
                case "edit-site": state.editSiteId = id; break;
                case "cancel-site": state.editSiteId = null; break;
                case "edit-licence": state.editLicenceId = id; break;
                case "cancel-licence": state.editLicenceId = null; break;
                case "new-questionnaire": state.newQuestionnaire = true; break;
                case "cancel-questionnaire": state.newQuestionnaire = false; break;
                case "delete-site":
                case "delete-licence": {
                    const table = button.dataset.action === "delete-site" ? "supplier_sites" : "licences";
                    if (!confirm("Delete this? This cannot be undone.")) return;
                    const { error } = await db.from(table).delete().eq("id", id);
                    if (error) throw error;
                    await loadAll();
                    break;
                }
                case "submit-review":
                    button.disabled = true;
                    await submitForReview();
                    return;
            }
            render();
            if (button.dataset.action.startsWith("edit")) $("step-content").querySelector("form")?.scrollIntoView({ behavior: "smooth" });
        } catch (error) {
            banner(friendlyError(error));
            button.disabled = false;
        }
    });
})();
