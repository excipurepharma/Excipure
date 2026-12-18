// Shared by the supplier portal (supplier.js) and Excipure's admin page
// (admin.js): labels for database values, the QA007 questions, and small
// display helpers.
window.ExcipurePortal = (function () {
    "use strict";

    const BUCKET = "documents";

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

    function esc(value) {
        return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    }

    function banner(message, kind = "error") {
        const el = document.getElementById("banner");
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

    const fmtDate = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");
    const today = () => new Date().toLocaleDateString("en-CA");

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

    // Opens a private file through a one-minute signed link.
    async function viewFile(db, path) {
        const win = window.open("", "_blank");
        const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 60);
        if (error) {
            win?.close();
            banner(error.message);
            return;
        }
        if (win) win.location = data.signedUrl;
        else window.location = data.signedUrl;
    }

    // Runs a form action with the button disabled and errors shown in the banner.
    async function busy(form, action, friendlyError = (e) => e?.message || String(e)) {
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

    return {
        BUCKET, CONSTITUTIONS, BUSINESS_TYPES, SITE_TYPES, STORAGE, LICENCE_TYPES, STATUS, QUESTIONS,
        esc, banner, fmtDate, today, statusBadge, fileName, fileChip, viewFile, busy,
    };
})();
