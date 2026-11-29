(function () {
  "use strict";

  var Rules = window.AppealRules;
  var Safety = window.AppealSafety;
  var Samples = window.AppealSamples.SAMPLES;
  var Letter = window.AppealLetter;
  var Reader = window.AppealReader;
  var Composer = window.AppealComposer;

  var STORAGE_KEY = "appealAssist.notice-test.v1";
  var STEP_NAMES = ["Start", "Your plan", "Notice", "Options", "Checklist", "Draft", "Review", "Download"];
  // Suggested, not required. The 2026 Silver Leaf contract has no fixed
  // list of documents for a medical necessity appeal. Healthfirst names
  // anything else it needs when it confirms the appeal (Section XX,
  // pages 80 to 81, per the team's US-04 research).
  var CHECKLIST = [
    { id: "notice", label: "A copy of the denial notice" },
    { id: "doctor", label: "A statement from your treating doctor about why hospital care was needed",
      planned: "A statement from your physician explaining why inpatient admission is medically necessary" },
    { id: "records", label: "Records from the hospital stay, such as admission notes, progress notes and the discharge summary",
      planned: "Relevant medical records, clinical evaluations or treatment plans that support the planned admission" },
    { id: "requested", label: "Any additional information your plan asks for" },
    { id: "planDocs", label: "The documents and criteria the plan used to make its decision (you can ask the plan for these)" },
    { id: "coverage", label: "Your plan's coverage document, such as the member handbook or evidence of coverage" },
    { id: "log", label: "Your own notes: dates, calls, and names of people you spoke with" }
  ];
  var DETAIL_FIELDS = ["planName", "service", "noticeDate", "reason", "instructions"];

  // Personal identifiers are never collected. The letter keeps
  // placeholders for them, added privately after download.
  var SENDER_FIELDS = ["appealsAddress", "date"];
  function todayIso() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function freshState() {
    return {
      step: 0,
      ack: false,
      scopeConfirmed: true,
      careTiming: "",
      receivedDate: "",
      state: "NY",
      planType: "aca",
      plan: "healthfirst-silver-leaf",
      details: { planName: "", service: "", noticeDate: "", reason: "", instructions: "" },
      checklist: CHECKLIST.map(function (c) { return { id: c.id, have: false, attach: false }; }),
      // A document the user names themselves on the documents step.
      otherDoc: { on: false, text: "" },
      clinician: { text: "", unsure: false },
      sender: { appealsAddress: "", date: todayIso() },
      letter: "",
      letterSource: "",
      letterEdited: false,
      reviewed: false,
      fills: [],
      deferred: [],
      // Appeals address read from a notice file, so it can be marked and
      // cleared again. Empty once the user types their own.
      addressFromNotice: "",
      // Notice details changed after the user edited the letter by hand.
      letterStale: false,
      // An outpatient notice was read. Only a new upload or an example clears it.
      noticeBlocked: false,
      // User ticked "This is an inpatient denial notice".
      inpatientConfirmed: false
    };
  }

  var S = freshState();
  var noticeFile = null;
  var testIdentity = {};

  // ---------- storage (browser only, may be unavailable) ----------
  function save() {
    // Kept in memory only, so details read from a notice are not stored.
  }
  function loadSaved() {
    return null;
  }
  function clearSaved() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  }
  function adopt(obj) {
    var base = freshState();
    if (!obj || typeof obj !== "object") return base;
    Object.keys(base).forEach(function (k) {
      if (k in obj && ["details", "checklist", "sender", "fills", "deferred", "clinician", "otherDoc"].indexOf(k) === -1) base[k] = obj[k];
    });
    // Saved progress may name an insurance type or plan we no longer offer.
    if (!Rules.INSURANCE_TYPES.some(function (t) { return t.id === base.planType; })) base.planType = "";
    if (!plansFor(base.planType).some(function (p) { return p.id === base.plan; })) base.plan = "";
    ["fills", "deferred"].forEach(function (k) {
      if (Array.isArray(obj[k])) base[k] = obj[k].filter(function (x) { return typeof x === "string"; });
    });
    if (obj.clinician && typeof obj.clinician === "object") {
      base.clinician.text = typeof obj.clinician.text === "string" ? obj.clinician.text : "";
      base.clinician.unsure = Boolean(obj.clinician.unsure);
    }
    if (obj.otherDoc && typeof obj.otherDoc === "object") {
      base.otherDoc.on = Boolean(obj.otherDoc.on);
      base.otherDoc.text = typeof obj.otherDoc.text === "string" ? obj.otherDoc.text : "";
    }
    SENDER_FIELDS.forEach(function (f) {
      if (obj.sender && typeof obj.sender[f] === "string") base.sender[f] = obj.sender[f];
    });
    DETAIL_FIELDS.forEach(function (f) {
      if (obj.details && typeof obj.details[f] === "string") base.details[f] = obj.details[f];
    });
    var prev = {};
    (obj.checklist || []).forEach(function (c) { if (c && c.id) prev[c.id] = c; });
    base.checklist.forEach(function (c) {
      c.have = Boolean(prev[c.id] && prev[c.id].have);
      c.attach = c.have;
    });
    return base;
  }

  // ---------- helpers ----------
  function $(sel) { return document.querySelector(sel); }
  function $all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text != null) node.textContent = text;
    return node;
  }
  function announce(msg) {
    var s = $("#status");
    s.textContent = "";
    setTimeout(function () { s.textContent = msg; }, 50);
  }
  function setStatus(id, msg, isErr) {
    var n = $(id);
    n.textContent = msg || "";
    n.classList.toggle("err", Boolean(isErr));
  }
  function typeLabel(id) {
    var t = Rules.INSURANCE_TYPES.filter(function (x) { return x.id === id; })[0];
    return t ? t.label : "";
  }
  function stateLabel(id) {
    var s = Rules.STATES.filter(function (x) { return x.id === id; })[0];
    return s ? s.label : "";
  }
  // Planned admission scenario: the plan denied care before the stay.
  function isPlanned() {
    var p = plansFor(S.planType).filter(function (x) { return x.id === S.plan; })[0];
    return Boolean(p && p.scenario === "planned" && S.careTiming === "planned");
  }
  function checklistLabel(id) {
    var c = CHECKLIST.filter(function (x) { return x.id === id; })[0];
    if (id === "requested" && isSilverLeaf()) return "Any additional information requested by Healthfirst";
    return c ? (isPlanned() && c.planned) || c.label : "";
  }
  function isSilverLeaf() { return S.plan === "healthfirst-silver-leaf"; }
  function haveLabels() {
    return S.checklist.filter(function (c) { return c.have; }).map(function (c) { return checklistLabel(c.id); });
  }
  // The document the user named under Other, or nothing when unticked.
  function otherDocs() {
    var name = S.otherDoc.on ? Composer.docName(S.otherDoc.text) : "";
    return name ? [name] : [];
  }
  // Every personal gap can be filled on the Review step with made up
  // details, or left for later. None is locked any more.
  function isFictional(g) {
    return Composer.FICTIONAL_GAPS.indexOf(g) !== -1;
  }
  function isPrivate(g) {
    return Composer.PRIVATE_GAPS.indexOf(g) !== -1 && !isFictional(g);
  }
  // Gaps still waiting on the user: not filled, not left for later, not private.
  function openGaps() {
    return Letter.findPlaceholders(S.letter).filter(function (g) {
      return S.deferred.indexOf(g) === -1 && !isPrivate(g);
    });
  }
  function showError(section, msg) {
    var box = section.querySelector(".error");
    if (!box) {
      box = el("p", { "class": "error", role: "alert" });
      var actions = section.querySelectorAll(".actions");
      actions[actions.length - 1].before(box);
    }
    box.textContent = msg;
  }
  function clearError(section) {
    var box = section.querySelector(".error");
    if (box) box.remove();
  }

  // Two-click confirm. Works where window.confirm is blocked.
  function confirmClick(btn, prompt, action) {
    var original = btn.textContent;
    btn.addEventListener("click", function () {
      if (btn.getAttribute("data-armed") !== "1") {
        btn.setAttribute("data-armed", "1");
        btn.textContent = prompt;
        announce(prompt);
        setTimeout(function () {
          btn.removeAttribute("data-armed");
          btn.textContent = original;
        }, 5000);
        return;
      }
      btn.removeAttribute("data-armed");
      btn.textContent = original;
      action();
    });
  }

  // Uses the viewer's save dialog on claude.ai, a normal download elsewhere.
  var downloadsPromise = null;
  function getDownloads() {
    if (!downloadsPromise) {
      downloadsPromise = (window.claude && typeof window.claude.use === "function")
        ? window.claude.use("downloads").catch(function () { return null; })
        : Promise.resolve(null);
    }
    return downloadsPromise;
  }
  function knownPlanLabels() {
    return Object.keys(Rules.PLANS).reduce(function (all, k) {
      return all.concat(Rules.PLANS[k].map(function (p) { return p.label; }));
    }, []);
  }
  function hasRuntime() { return Boolean(window.claude && typeof window.claude.use === "function"); }
  function isIOS() {
    return /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }
  function saveFile(filename, content, type) {
    // Outside claude.ai (GitHub Pages, local file) save inside the tap
    // itself. iPhone Safari ignores a download started after the tap's turn.
    if (!hasRuntime()) {
      try { return Promise.resolve(localSave(filename, content, type)); }
      catch (e) { return Promise.resolve(failed(filename, e && e.message)); }
    }
    return getDownloads().then(function (dl) {
      if (dl) {
        return dl.save({ filename: filename, data: new Blob([content], { type: type }) }).then(
          function () { return "Saved " + filename + "."; },
          function (e) {
            var code = e && e.code;
            if (code === "declined") return "Download cancelled. Your draft is still here.";
            if (code === "rate_limited") return "A save prompt is already open. Finish it, then try again.";
            if (code === "unavailable" || code === "not_granted" || code === "capability_disabled" || code === "capability_removed" || !code) {
              return hostBlocked(blobDownload(filename, content, type));
            }
            return failed(filename, code + (e.message ? ": " + e.message : ""));
          }
        );
      }
      return hostBlocked(blobDownload(filename, content, type));
    }).catch(function (e) { return failed(filename, e && e.message); });
  }
  // claude.ai lets only members of the owner's organization download from
  // a shared page. Everyone else is sent to the public app link.
  var PUBLIC_URL = "https://tareq-stonybrook.github.io/vibe_coding/appeal-assist/";
  function hostBlocked(msg) {
    return msg + " On a shared claude.ai link, downloads work only for members of its organization. " +
      "Use Copy letter and paste it into Word or Notes, or open " + PUBLIC_URL + " to download.";
  }
  // Nothing is lost on failure: the draft stays saved in the page.
  function failed(filename, detail) {
    return "Could not save " + filename + (detail ? " (" + detail + ")" : "") +
      ". Your draft is still here until you reload. Try the other format, or use Copy letter.";
  }
  // iPhone and iPad: open the share sheet, which has Save to Files.
  // Falls back to a normal download where sharing files is not supported.
  function localSave(filename, content, type) {
    if (isIOS() && navigator.share && navigator.canShare && typeof File === "function") {
      var file = new File([content], filename, { type: type });
      if (navigator.canShare({ files: [file] })) {
        return navigator.share({ files: [file] }).then(
          function () { return "Shared " + filename + ". If you chose Save to Files, it is in the Files app. Your draft is still here until you reload."; },
          function (e) {
            if (e && e.name === "AbortError") return "Save cancelled. Your draft is still here. Tap the button again and choose Save to Files.";
            return blobDownload(filename, content, type);
          }
        );
      }
    }
    return blobDownload(filename, content, type);
  }
  function blobDownload(filename, content, type) {
    var url = URL.createObjectURL(new Blob([content], { type: type }));
    var a = el("a", { href: url, download: filename, hidden: "" });
    document.body.appendChild(a);
    a.click();
    // iPhone Safari asks before downloading. Keep the link and its file
    // alive long enough for that answer, or the download fails.
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 60000);
    // The browser or the page host can still block this download without
    // telling the page, so the message does not claim success.
    return "Download of " + filename + " started. If no file appears, use Copy letter. Your draft is still here until you reload.";
  }

  // ---------- step navigation ----------
  function validate(step) {
    if (step === 0 && !S.ack) return "Check the box to confirm you understand what this guide does.";
    if (step === 1 && !S.state) return "Choose your state.";
    if (step === 1 && !S.planType) return "Choose your insurance type.";
    if (step === 1 && plansFor(S.planType).length && !S.plan) return "Choose your plan.";
    if (step === 1 && !S.scopeConfirmed) return "This plan combination is not supported. Select New York, ACA marketplace and Healthfirst Silver Leaf to test the supported scenario.";
    if (step === 1 && S.careTiming !== "planned") return S.careTiming === "received" ? "Care already received is outside this app's scope. Use the appeal instructions on your notice or contact your plan." : "Confirm that the denied admission is still planned. If unsure, contact your health plan or care team before continuing.";
    if (step >= 2) {
      var issue = Safety.scopeError(S) || Safety.dateError(S.details.noticeDate, S.receivedDate, todayIso());
      if (issue) return issue;
    }
    if (step === 4 && S.otherDoc.on && !Composer.docName(S.otherDoc.text)) return "Type the name of your other document, or untick Other.";
    if (step >= 5 && S.letterStale) return "Your case details changed. Press Write my letter to rebuild the draft, then review it again.";
    if (step === 5 && !S.letter.trim()) return "Press Write my letter first.";
    if (step === 6 && openGaps().length) return "Fill in each gap or leave it for later before download.";
    if (step === 6 && !S.reviewed) return "Confirm you read the whole letter.";
    return "";
  }

  function go(step) {
    S.step = Math.max(0, Math.min(STEP_NAMES.length - 1, step));
    render();
    save();
    var section = $('.step[data-step="' + S.step + '"]');
    var h = section.querySelector("h1");
    h.setAttribute("tabindex", "-1");
    h.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    announce("Step " + (S.step + 1) + " of " + STEP_NAMES.length + ": " + STEP_NAMES[S.step]);
  }

  function next() {
    var section = $('.step[data-step="' + S.step + '"]');
    var msg = validate(S.step);
    if (msg) { showError(section, msg); return; }
    clearError(section);
    go(S.step + 1);
  }

  // ---------- rendering ----------
  function renderSteps() {
    var list = $("#step-list");
    list.innerHTML = "";
    STEP_NAMES.forEach(function (name, i) {
      var li = el("li", {});
      li.appendChild(el("span", { "class": "step-num" }, (i + 1) + "."));
      li.appendChild(el("span", { "class": "step-name" }, " " + name));
      if (i === S.step) li.setAttribute("aria-current", "step");
      if (i < S.step) li.className = "complete";
      list.appendChild(li);
    });
    document.documentElement.setAttribute("data-screen", S.step === 0 ? "start" : "flow");
    $("#step-count").textContent = S.step === 0 ? "" : "Step " + (S.step + 1) + " of " + STEP_NAMES.length;
    $("#progress-fill").style.width = (S.step / (STEP_NAMES.length - 1) * 100) + "%";
  }

  function updateScopeFeedback() {
    S.scopeConfirmed = S.state === "NY" && S.planType === "aca" && S.plan === "healthfirst-silver-leaf";
    var message = !S.scopeConfirmed ? "This combination is not supported yet. Check the choices above or use the instructions on your denial notice. We won’t apply Silver Leaf rules to another plan." : S.careTiming === "received" ? "Care already received is outside this test’s scope. Use your notice or contact the plan for the right appeal process." : S.careTiming === "unsure" ? "Contact your health plan or care team to confirm whether this is a planned admission before continuing." : S.careTiming === "planned" ? "This case fits the test. Next, add a fictional denial notice." : "Plan supported. Choose whether the denied admission has happened.";
    $("#scope-feedback").textContent = message;
    $("#scope-feedback").classList.toggle("unsupported", !S.scopeConfirmed || S.careTiming === "received" || S.careTiming === "unsure");
  }
  function renderContext() {
    $("#state").value = S.state;
    $("#insurance-type").value = S.planType;
    $("#plan").value = S.plan;
    $("#care-timing").value = S.careTiming;
    updateScopeFeedback();
  }

  function plansFor(type) {
    return Rules.PLANS[type] || [];
  }
  function planLabel(id) {
    var p = plansFor(S.planType).filter(function (x) { return x.id === id; })[0];
    return p ? p.label : "";
  }

  // Plan picker shows only for insurance types that list plans.
  function renderPlan() { $("#plan").value = S.plan; updateScopeFeedback(); }

  function caseFields() {
    return [
      {label:"Plan name", value:S.details.planName, id:"planName"},
      {label:"Inpatient service", value:S.details.service, id:"service"},
      {label:"Notice date", value:S.details.noticeDate, id:"noticeDate"},
      {label:"Denial reason", value:S.details.reason, id:"reason"},
      {label:"Appeal instructions", value:S.details.instructions, id:"instructions"},
      {label:"Appeals mailing address", value:S.sender.appealsAddress, id:"notice-address"}
    ];
  }
  function editNoticeField(id) {
    if (S.step !== 2) go(2);
    var input = $("#" + id);
    input.focus(); input.scrollIntoView({behavior:"smooth", block:"center"});
  }
  function renderCaseReview(target, overview) {
    var box = $(target); box.replaceChildren();
    var fields = caseFields();
    var missing = fields.filter(function(f){return !f.value.trim();});
    var supplied = fields.length - missing.length;
    box.appendChild(el("p", {"class":"eyebrow"}, overview ? "NOTICE CHECK" : "BEFORE YOU PREPARE YOUR LETTER"));
    box.appendChild(el("h2", {}, overview ? supplied + " of 6 notice details entered" : "What still needs your attention"));
    box.appendChild(el("p", {"class":"hint"}, "Entered does not mean verified. Check every detail against the fictional notice. Blank items stay as placeholders where needed."));
    var list = el("ul", {"class":"case-field-list"});
    (overview ? fields : missing).forEach(function(f){
      var present = Boolean(f.value.trim());
      var row = el("li", {});
      row.appendChild(el("span", {}, f.label));
      row.appendChild(el("span", {"class":"case-badge" + (present ? " entered" : "")}, present ? "Entered · check it" : "Not entered"));
      var button = el("button", {type:"button", "class":"secondary", "aria-label":(present ? "Check " : "Add ") + f.label.toLowerCase()}, present ? "Check" : "Add");
      button.addEventListener("click", function(){editNoticeField(f.id);}); row.appendChild(button); list.appendChild(row);
    });
    box.appendChild(list);
    if (!overview && !missing.length) box.appendChild(el("p", {}, "All six notice fields have text. Confirm they are accurate before continuing."));
    if (!S.receivedDate) box.appendChild(el("p", {"class":"hint"}, "Received date unknown: the deadline shown is an estimate. Add the actual date on the notice step if you know it, or confirm with the plan."));
    if (!overview) {
      box.appendChild(el("p", {}, S.clinician.text.trim() ? "Clinician explanation entered. Check that it supports the planned admission." : "Still to gather: your clinician’s explanation of why the planned inpatient admission is needed. You can add it on the draft step."));
      box.appendChild(el("p", {"class":"hint"}, "Name, member ID, reference number and other missing letter details are checked separately on the Review step. Do not enter real patient information."));
      var edit = el("button", {type:"button", "class":"secondary"}, "Review all notice details");
      edit.addEventListener("click", function(){go(2);}); box.appendChild(edit);
    }
  }

  function renderNotice() {
    // The plan picker starts on Silver Leaf, so its change event may never
    // fire. Fill the plan name here too, unless the user typed their own.
    if (!S.details.planName.trim() && planLabel(S.plan)) S.details.planName = planLabel(S.plan);
    $("#received-date").value = S.receivedDate;
    var sel = $("#sample");
    sel.innerHTML = "";
    var matching = Samples.filter(function (s) {
      return (!S.state || s.state === S.state) && (!S.planType || s.planType === S.planType);
    });
    matching.forEach(function (s, i) {
      sel.appendChild(el("option", { value: s.id }, "Example " + (i + 1) + ": " + s.service));
    });
    DETAIL_FIELDS.forEach(function (f) { $("#" + f).value = S.details[f] || ""; });
    checkNoticeDate();
    $("#inpatient-confirm").checked = S.inpatientConfirmed;
    $("#inpatient-confirm").disabled = S.noticeBlocked;
    $("#inpatient-confirm-hint").hidden = !S.noticeBlocked;
    $("#notice-address").value = S.sender.appealsAddress;
    renderCaseReview("#notice-review", true);
  }

  // A notice date far in the past or in the future is usually a misread
  // or a typing slip, and it drives the deadline shown on the next step.
  function checkNoticeDate() {
    var box = $("#noticeDate-warn");
    var v = S.details.noticeDate;
    var msg = "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      var days = Math.round((new Date(todayIso() + "T00:00:00Z") - new Date(v + "T00:00:00Z")) / 86400000);
      if (days < 0) msg = "This date is in the future. Check it against the date printed on your notice.";
      else if (days > 365) msg = "This date is more than a year ago. Check it is the date of the notice, not a birth date or a date of service.";
    }
    box.textContent = msg;
    box.hidden = !msg;
  }

  // A new notice replaces the old one, so a letter written from the old
  // details is dropped and written again on the letter step.
  function unreview() { S.reviewed = false; $("#reviewed").checked = false; }
  function changedCase() {
    unreview();
    if (S.letter) S.letterStale = true;
    if (S.step === 5 && S.letterStale) setStatus("#letter-status", "Your case details changed. Press Write my letter and review the new draft.", true);
  }
  function clearCaseExtras() {
    testIdentity = {};
    $("#identity-summary").hidden = true;
    $("#identity-preview").textContent = "";
    S.receivedDate = ""; $("#received-date").value = "";
    S.clinician = {text:"", unsure:false};
    S.checklist.forEach(function(c){ c.have = c.attach = false; });
    S.otherDoc = {on:false, text:""};
    S.sender = {appealsAddress:"", date:todayIso()}; S.addressFromNotice = "";
    resetLetter();
  }
  function resetLetter() {
    var had = Boolean(S.letter && S.letterEdited);
    S.letter = "";
    S.letterSource = "";
    S.letterEdited = false;
    S.letterStale = false;
    S.reviewed = false;
    S.fills = [];
    S.deferred = [];
    return had;
  }
  // Each new notice needs its own inpatient confirmation.
  function setNoticeBlock(blocked) {
    S.noticeBlocked = blocked;
    S.inpatientConfirmed = false;
    var box = $("#inpatient-confirm");
    box.checked = false;
    box.disabled = blocked;
    $("#inpatient-confirm-hint").hidden = !blocked;
  }

  function renderGuide() {
    renderCaseReview("#case-todo", false);
    var rules = Rules.getRules(S.state, S.planType);
    $("#guide-context").textContent = "Showing results for " + stateLabel(S.state) + ", " + typeLabel(S.planType) +
      (planLabel(S.plan) ? ", " + planLabel(S.plan) : "") + ".";

    var reasonBox = $("#guide-reason");
    reasonBox.innerHTML = "";
    reasonBox.appendChild(el("h2", {}, "What was denied?"));
    var facts = el("dl", { "class": "facts" });
    function fact(k, v, missing) {
      facts.appendChild(el("dt", {}, k));
      facts.appendChild(el("dd", v ? {} : { "class": "missing" }, v || missing));
    }
    fact("Denied by", S.details.planName.trim() || planLabel(S.plan), "Not entered yet");
    fact("Date of notice", S.details.noticeDate ? Letter.formatDate(S.details.noticeDate) : "", "Not entered yet");
    fact("Service denied", S.details.service.trim(), "Not entered yet");
    reasonBox.appendChild(facts);
    reasonBox.appendChild(el("h3", {}, "Why was it denied?"));
    if (S.details.reason.trim()) reasonBox.appendChild(el("blockquote", {}, S.details.reason.trim()));
    else reasonBox.appendChild(el("p", {}, "You have not entered the denial reason yet. Go back to add it, or fill it in later in the letter."));
    var plain = Composer.explainDenial(S.details.reason, S.details.service, isPlanned());
    if (plain.length) {
      var meaning = el("details", { "class": "rule-details" });
      meaning.appendChild(el("summary", {}, "What this means, in plain words"));
      plain.forEach(function (t) { meaning.appendChild(el("p", {}, t)); });
      reasonBox.appendChild(meaning);
    }

    var box = $("#guide-rules");
    box.innerHTML = "";
    var sourceBox = null;
    var card = el("div", { "class": "tile" });
    card.appendChild(el("h2", {}, "Your next steps"));
    var actions = el("ol", {"class":"next-steps"});
    ["Confirm your deadline and where to send the appeal.", "Ask your clinician for support for the planned admission. If the matter is urgent, ask about expedited review.", "Gather the documents you will attach, then prepare your draft."].forEach(function(t){ actions.appendChild(el("li", {}, t)); }); card.appendChild(actions);
    if (!rules.teamConfirmed) card.appendChild(el("p", {"class":"warn", role:"note"}, "Guidance is still under team review. Check that this contract applies to the case, and confirm deadlines and requirements with the plan."));

    if (rules.deadlines.length) {
      if (rules.sourceUrl) {
        var src = el("p", {}, "Source: ");
        src.appendChild(el("a", { href: rules.sourceUrl, target: "_blank", rel: "noopener noreferrer" }, "Healthfirst Silver Leaf 2026 Certificate of Coverage"));
        var backup = el("p", {"class":"hint"});
        backup.appendChild(document.createTextNode("PDF not opening? "));
        backup.appendChild(el("a", {href:"https://healthfirst.org/individual-and-family-health-plans/member-resources/documents", target:"_blank", rel:"noopener noreferrer"}, "Find the contract on Healthfirst’s plan documents page"));
        backup.appendChild(document.createTextNode(" (choose 2026, then Silver Leaf). External pages open in a new tab; PDF page jumps depend on your browser."));
        src.appendChild(el("span", { "class": "visually-hidden" }, " (opens in new tab)"));
        var contract = el("details", { "class": "rule-details" });
        contract.appendChild(el("summary", {}, "Where these rules come from"));
        contract.appendChild(src);
        contract.appendChild(backup);
        sourceBox = contract;
      }
      card.appendChild(el("p", { "class": "warn", role: "note" }, "Confirm every deadline on your denial notice."));
    }
    if (!rules.deadlines.length && !rules.paths.length) {
      var note = el("div", { "class": "warn", role: "note" });
      note.appendChild(el("p", {}, "We have not yet checked appeal rules or deadlines for " +
        (planLabel(S.plan) ? planLabel(S.plan) + " (" + typeLabel(S.planType) + ") in " + stateLabel(S.state) : stateLabel(S.state) + " and " + typeLabel(S.planType)) +
        " against an official source, so we do not show them here."));
      note.appendChild(el("p", { style: "margin:0" }, "Check your denial notice and plan documents for the appeal steps and deadline. If anything is unclear, call the number on your notice or insurance card."));
      card.appendChild(note);
    } else {
      if (isPlanned()) card.appendChild(el("p", {}, "These rules are for a planned inpatient admission the plan denied before your stay."));
      if (rules.paths.length) {
        var paths = el("details", {"class":"rule-details"}); paths.appendChild(el("summary", {}, "Explore standard, urgent and external appeals"));
        rules.paths.forEach(function (p) { paths.appendChild(renderRule(p, rules)); }); card.appendChild(paths);
      }
      var yours = rules.deadlines.filter(function (d) { return d.who !== "plan"; });
      var theirs = rules.deadlines.filter(function (d) { return d.who === "plan"; });
      if (yours.length) {
        card.appendChild(el("h3", {}, "Your deadlines to ask for an appeal"));
        var late = yours.filter(function (d) { var st = deadlineStatus(d); return st && st.past; });
        if (late.length) card.appendChild(renderPastAlert(late[0], rules));
        yours.forEach(function (d) { card.appendChild(renderRule(d, rules)); });
      }
      if (theirs.length) {
        var responses = el("details", {"class":"rule-details"}); responses.appendChild(el("summary", {}, "How long the plan has to respond"));
        theirs.forEach(function (d) { responses.appendChild(renderRule(d, rules)); }); card.appendChild(responses);
      }
    }
    if (rules.contacts.length || rules.missing.length) {
      var contacts = el("details", {"class":"rule-details"}); contacts.appendChild(el("summary", {}, "All contact numbers and mailing guidance"));
      rules.contacts.forEach(function (c) { contacts.appendChild(renderRule(c, rules)); });
      rules.missing.forEach(function (m) { contacts.appendChild(el("p", { "class": "missing" }, m)); }); card.appendChild(contacts);
    } else if (rules.deadlines.length || rules.paths.length) {
      card.appendChild(el("p", {}, "We have no checked contact details for this plan. Use the phone number and address on your notice."));
    }

    if (sourceBox) card.appendChild(sourceBox);
    var help = Rules.HELP_LINKS[S.planType] || Rules.HELP_LINKS.general;
    var p = el("p", { style: "margin:0" }, "Official help: ");
    p.appendChild(el("a", { href: help.url, target: "_blank", rel: "noopener noreferrer" }, help.label));
    card.appendChild(p);
    box.appendChild(card);

    var instr = $("#guide-instructions");
    instr.innerHTML = "";
    instr.appendChild(el("h2", {}, "Appeal instructions from your notice"));
    if (S.details.instructions.trim()) {
      instr.appendChild(el("blockquote", {}, S.details.instructions.trim()));
      // The notice may point to details printed elsewhere on it. Say so
      // instead of leaving the user looking for something not shown here.
      if (/below|above|last page|back of|next page|page \d|enclosed|attached|printed on|on this notice/i.test(S.details.instructions)) {
        instr.appendChild(el("p", { "class": "missing" }, "Your notice refers to details printed elsewhere on it, such as an address. Check that these details were copied correctly. Any missing address must be added on the draft step before sending."));
      }
    } else instr.appendChild(el("p", {}, "You did not enter appeal instructions. Look on your notice for a section like \"Your right to appeal\"."));
  }

  // Earliest possible filing deadline (notice date + days) against today.
  // The real deadline counts from the day the notice arrived, so it can
  // only be the same or later. Returns null when it cannot be worked out.
  function deadlineStatus(r) {
    if (typeof r.days !== "number" || !r.estimateFromNotice) return null;
    return Safety.deadline(S.details.noticeDate, S.receivedDate, r.days, todayIso());
  }

  function telHref(num) { return "tel:+1" + num.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); }
  function callLink(c) {
    var a = el("a", { href: telHref(c.rule), "class": "call" }, "Call " + (c.short || c.label) + ": " + c.rule);
    return a;
  }
  function contactById(rules, id) {
    return (rules.contacts || []).filter(function (c) { return c.id === id; })[0];
  }
  function callRow(rules, ids) {
    var dd = el("dd", { "class": "calls" });
    (ids || []).forEach(function (id) {
      var c = contactById(rules, id);
      if (c) dd.appendChild(callLink(c));
    });
    return dd.childNodes.length ? dd : null;
  }

  // Shown above the deadlines when the filing deadline has passed, so the
  // user sees what to do next instead of sorting through the list.
  function renderPastAlert(r, rules) {
    var st = deadlineStatus(r);
    var box = el("div", { "class": "past-alert", role: "alert" });
    box.appendChild(el("p", { "class": "past-title" }, "Your deadline to " + r.label.toLowerCase() + " may have passed"));
    box.appendChild(el("p", {}, (st.estimated ? "Using the notice date as an estimate, the calculated date was " : "Using the received date you entered, the calculated date was ") +
      Letter.formatDate(st.iso) + ", " + Math.abs(st.left) + (Math.abs(st.left) === 1 ? " day" : " days") +
      (st.estimated ? " ago. Your received date may change this estimate. Confirm the actual deadline with the plan." : " ago. Confirm the deadline and any available next steps with the plan.")));
    box.appendChild(el("p", {}, "What to do now:"));
    var ol = el("ol", {});
    var appeals = contactById(rules, "appeals");
    var help = contactById(rules, "help");
    var li1 = el("li", {}, "Call the plan today. Ask if your appeal can still be accepted and what date they count from. ");
    if (appeals) li1.appendChild(callLink(appeals));
    ol.appendChild(li1);
    var li2 = el("li", {}, "Ask for free help with a late appeal. ");
    if (help) li2.appendChild(callLink(help));
    ol.appendChild(li2);
    ol.appendChild(el("li", {}, "Write down who you spoke with, the date and what they said."));
    box.appendChild(ol);
    return box;
  }

  // One rule or deadline. The name, the date worked out for this case and
  // the call buttons stay visible. The full wording, what it counts from
  // and the source open on request, so the page is quicker to read.
  function renderRule(r, rules) {
    var st = deadlineStatus(r);
    var wrap = el("dl", { "class": "deadline" + (st && st.past ? " past" : st && st.soon ? " soon" : "") });
    var head = el("dt", {}, r.label);
    if (st && st.past) head.appendChild(el("span", { "class": "badge past" }, "Check deadline"));
    else if (st && st.soon) head.appendChild(el("span", { "class": "badge soon" }, (st.estimated ? "Estimated: " : "Calculated: ") + (st.left === 0 ? "today" : st.left + " days")));
    wrap.appendChild(head);
    var isContact = Boolean(r.id && /^[\d-]+$/.test(r.rule));
    var cut = /[.?!]\s+(?=[A-Z])/.exec(r.rule);
    var lead = cut ? r.rule.slice(0, cut.index + 1) : r.rule;
    var hasMore = lead !== r.rule;
    // A contact entry: the number itself is a call link.
    if (isContact) {
      var num = el("dd", {});
      num.appendChild(el("a", { href: telHref(r.rule), "class": "call" }, "Call " + r.rule));
      wrap.appendChild(num);
    } else {
      // The first sentence of the checked wording carries the time limit.
      wrap.appendChild(el("dd", { "class": "deadline-key" }, lead));
    }
    if (st) {
      var when = Letter.formatDate(st.iso);
      wrap.appendChild(el("dt", {}, st.estimated ? "Estimated deadline (notice date)" : "Calculated deadline (received date)"));
      wrap.appendChild(el("dd", {}, when + ". " +
        (st.estimated ? "The received date is unknown, so this is only an estimate. " : "Based on the received date you entered. ") +
        "Confirm with the plan and your notice." + (st.past ? " This date is in the past; contact the plan about next steps." : "")));
    }
    var calls = rules ? callRow(rules, r.call) : null;
    if (calls) wrap.appendChild(calls);
    // Source and date checked beside every rule, on one line.
    var src = el("p", { "class": "source" });
    src.appendChild(document.createTextNode("Source: "));
    var name = r.where ? "plan contract, " + r.where : r.citation;
    if (r.sourceUrl) src.appendChild(el("a", { href: r.sourceUrl, target: "_blank", rel: "noopener noreferrer" }, name));
    else src.appendChild(document.createTextNode(name));
    src.appendChild(document.createTextNode(". Research date: " + Letter.formatDate(r.verifiedOn) + ". " + (r.verifiedBy || "") + "."));
    var more = el("details", { "class": "source-details" });
    var summary = el("summary", {}, hasMore && !isContact ? "Full explanation and source" : "Source and review information");
    summary.appendChild(el("span", { "class": "visually-hidden" }, ": " + r.label));
    more.appendChild(summary);
    if (!isContact) {
      if (hasMore) more.appendChild(el("p", { "class": "rule-text" }, r.rule));
      if (r.countFrom) more.appendChild(el("p", { "class": "rule-text" }, "Counted from: " + r.countFrom + "."));
    }
    more.appendChild(src);
    var moreRow = el("dd", {}); moreRow.appendChild(more); wrap.appendChild(moreRow);
    return wrap;
  }

  function renderChecklist() {
    var box = $("#checklist");
    // Other is fixed markup. Lift it out before the list is rebuilt, then
    // put it back as the last row.
    var otherRow = $("#cl-other-row");
    otherRow.remove();
    box.innerHTML = "";
    S.checklist.forEach(function (c) {
      var item = el("div", { "class": "check-item" });
      var row = el("div", { "class": "check" });
      var input = el("input", { type: "checkbox", id: "cl-" + c.id });
      input.checked = c.have;
      row.appendChild(input);
      row.appendChild(el("label", { "for": "cl-" + c.id }, checklistLabel(c.id)));
      item.appendChild(row);
      // A ticked item is listed as enclosed in the letter.
      input.addEventListener("change", function () {
        c.have = c.attach = input.checked;
        changedCase();
        save();
      });
      box.appendChild(item);
    });
    // Other: the user names a document that is not on the list.
    box.appendChild(otherRow);
    var other = $("#cl-other"), name = $("#cl-other-text");
    other.checked = S.otherDoc.on;
    name.value = S.otherDoc.text;
    $("#cl-other-field").hidden = !S.otherDoc.on;
    $("#docs-reminder").textContent = "Not every appeal requires the same documents. Check your denial notice and contact " +
      (isSilverLeaf() ? "Healthfirst" : "your plan") + " to confirm what information is needed for your specific appeal.";
    $("#missing-help").textContent = isPlanned()
      ? "Ask your clinician's office for records that support the planned admission, and for a letter explaining why inpatient care rather than the alternative named in your notice is needed. You can also ask your plan for the documents it used to decide. Do not guess at medical details in your letter."
      : "Ask your care team or the hospital's medical records office for records from your stay. You can also ask your plan for the documents it used to decide. Do not guess at medical details in your letter.";
  }

  function renderDraft() {
    SENDER_FIELDS.forEach(function (f) { $("#s-" + f).value = S.sender[f] || ""; });
    $("#clinician-legend").textContent = "What explanation has your clinician provided for why inpatient care " +
      (isPlanned() ? "is" : "was") + " needed?";
    $("#clinician").value = S.clinician.text;
    $("#clinician-unsure").checked = S.clinician.unsure;
    $("#clinician").disabled = S.clinician.unsure;
    if (!S.letter || !S.letterEdited) writeLetter();
    $("#letter").value = S.letter;
    markAddress();
    if (S.letterStale) setStatus("#letter-status", "You changed the notice details after editing this letter. Press Write my letter to use the new details. That replaces your edits.");
  }

  function markAddress() {
    var fromNotice = Boolean(S.addressFromNotice && S.sender.appealsAddress === S.addressFromNotice);
    $("#s-appealsAddress").classList.toggle("filled", fromNotice);
    $("#s-appealsAddress-hint").textContent = fromNotice
      ? "Read from your notice file. Check it against the notice."
      : "Where your notice says to send the appeal.";
  }

  function writeLetter() {
    var issue = Safety.scopeError(S);
    if (issue) { setStatus("#letter-status", issue, true); return; }
    S.letter = Composer.compose({
      details: S.details,
      checklist: S.checklist,
      otherDocs: otherDocs(),
      clinician: S.clinician,
      sender: S.sender,
      syntheticIdentity: testIdentity,
      planned: isPlanned(),
      legal: Rules.getRules(S.state, S.planType).legal
    });
    S.deferred = [];
    S.letterSource = "composer";
    S.letterStale = false;
    S.letterEdited = false;
    S.reviewed = false;
    $("#letter").value = S.letter;
    save();
  }

  function renderReview() {
    $("#letter-review").value = S.letter;
    $("#reviewed").checked = S.reviewed;
    renderReviewList();
  }

  function renderWarnings() {
    var box = $("#review-warnings");
    box.innerHTML = "";
    var sources = DETAIL_FIELDS.map(function (f) { return S.details[f]; })
      .concat(SENDER_FIELDS.map(function (f) { return S.sender[f]; }))
      .concat(Object.keys(testIdentity).map(function (k) { return testIdentity[k]; }))
      .concat(S.fills).concat([S.clinician.text]).concat(haveLabels()).concat(otherDocs())
      .concat([Composer.legalText(Rules.getRules(S.state, S.planType).legal)]);
    var extra = Letter.findUnsupported(S.letter, sources);
    var reasonOk = Letter.containsReason(S.letter, S.details.reason);
    var stray = Letter.findStrayBrackets(S.letter);
    if (stray.length) {
      var b = el("div", { "class": "warn", role: "note" });
      b.appendChild(el("h2", {}, "Remove leftover brackets"));
      b.appendChild(el("p", {}, "These still have square brackets around them: " + stray.join(", ") + ". Letters read better without them."));
      var fix = el("button", { type: "button", "class": "secondary small" }, "Remove the brackets for me");
      fix.addEventListener("click", function () {
        S.letter = Letter.removeStrayBrackets(S.letter);
        S.letterEdited = true;
        unreview();
        $("#letter-review").value = S.letter;
        renderReviewList();
        save();
        announce("Brackets removed.");
      });
      b.appendChild(fix);
      box.appendChild(b);
    }
    if (!extra.length && reasonOk) return;
    var w = el("div", { "class": "warn", role: "note" });
    w.appendChild(el("h2", {}, "Double check these"));
    var ul = el("ul");
    if (!reasonOk) ul.appendChild(el("li", {}, "The letter does not repeat the denial reason exactly as you entered it."));
    extra.forEach(function (n) {
      ul.appendChild(el("li", {}, "\"" + n + "\" is not in anything you entered. Remove it unless you added it yourself and know it is correct."));
    });
    w.appendChild(ul);
    box.appendChild(w);
  }

  function renderReviewList() {
    var list = $("#review-list");
    var gaps = Letter.findPlaceholders(S.letter);
    S.deferred = S.deferred.filter(function (g) { return gaps.indexOf(g) !== -1; });
    var open = openGaps();
    list.innerHTML = "";
    var card = el("div", { "class": "tile" });
    if (!gaps.length) {
      card.appendChild(el("p", { style: "margin:0" }, "Every gap is filled in."));
    } else {
      var later = gaps.length - open.length;
      card.appendChild(el("h2", {}, gaps.length +
        (gaps.length === 1 ? " detail still needs" : " details still need") + " to be completed"));
      if (open.length) {
        card.appendChild(el("p", {}, open.length + (open.length === 1 ? " needs" : " need") +
          " your choice here: fill " + (open.length === 1 ? "it" : "them") + " in or leave " +
          (open.length === 1 ? "it" : "them") + " for later."));
      }
      if (later) {
        card.appendChild(el("p", {}, later + (later === 1 ? " item is" : " items are") +
          " still missing and stay marked in the downloaded draft. The draft is not ready to send until you complete " +
          (later === 1 ? "it." : "them.")));
      }
      gaps.forEach(function (g) {
        var row = el("div", { "class": "review-item" });
        if (isPrivate(g)) {
          row.appendChild(el("span", { "class": "ph" }, g));
          row.appendChild(el("p", { "class": "hint deferred" }, "Add this privately after you download the draft."));
          card.appendChild(row);
          return;
        }
        var fid = "fill-" + Math.random().toString(36).slice(2, 8);
        // Clicking the gap moves to its fill box.
        row.appendChild(el("label", { "class": "ph", "for": fid }, g));
        if (S.deferred.indexOf(g) !== -1) {
          var back = el("div", { "class": "fill-row" });
          back.appendChild(el("p", { "class": "hint deferred" }, "Left for later. It stays marked in the downloaded draft."));
          var undo = el("button", { type: "button", "class": "secondary small" }, "Fill in now");
          undo.setAttribute("aria-label", "Fill in " + g + " now");
          undo.addEventListener("click", function () {
            S.deferred = S.deferred.filter(function (x) { return x !== g; });
            renderReviewList();
            save();
          });
          back.appendChild(undo);
          row.appendChild(back);
          card.appendChild(row);
          return;
        }
        var fillRow = el("div", { "class": "fill-row" });
        var input = el("input", { type: "text", id: fid, autocomplete: "off" });
        input.setAttribute("aria-label", "Text to replace " + g);
        input.setAttribute("placeholder", isFictional(g) ? "Fictional details only, no brackets" : "Type it here, no brackets");
        var fill = el("button", { type: "button", "class": "primary small" }, "Fill in");
        fill.setAttribute("aria-label", "Fill in " + g);
        function doFill() {
          var v = input.value.trim().replace(/^\[|\]$/g, "").trim();
          if (!v) { input.focus(); return; }
          S.letter = S.letter.split(g).join(v);
          S.fills.push(v);
          S.letterEdited = true;
          unreview();
          $("#letter-review").value = S.letter;
          renderReviewList();
          save();
          announce("Filled in.");
        }
        fill.addEventListener("click", doFill);
        input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); doFill(); } });
        // Leaving a gap for later keeps it in the letter. Nothing is
        // removed, so a missing item never looks complete.
        var defer = el("button", { type: "button", "class": "secondary small" }, "Leave for later");
        defer.setAttribute("aria-label", "Leave " + g + " for later. It stays in the letter");
        defer.addEventListener("click", function () {
          S.deferred.push(g);
          renderReviewList();
          save();
          announce("Left for later. It stays marked in the letter.");
        });
        fillRow.appendChild(input);
        fillRow.appendChild(fill);
        fillRow.appendChild(defer);
        row.appendChild(fillRow);
        card.appendChild(row);
      });
    }
    list.appendChild(card);
    renderWarnings();
    $("#to-download").disabled = Boolean(open.length) || !S.reviewed;
  }

  function renderDownload() {
    var gaps = Letter.findPlaceholders(S.letter);
    var box = $("#incomplete");
    box.hidden = !gaps.length;
    box.innerHTML = "";
    if (gaps.length) {
      box.appendChild(el("h2", {}, "This draft is not ready to send"));
      box.appendChild(el("p", {}, gaps.length + (gaps.length === 1 ? " item is" : " items are") +
        " still marked [ADD: ...]. The downloaded file keeps " + (gaps.length === 1 ? "it" : "them") +
        " and says so at the top. Complete " + (gaps.length === 1 ? "it" : "them") + " privately before you send the letter."));
      var ul = el("ul");
      gaps.forEach(function (g) { ul.appendChild(el("li", {}, g)); });
      box.appendChild(ul);
    }
    var text = S.details.instructions.trim();
    $("#submit-instructions").textContent = text || "You did not enter appeal instructions. Check your notice for where and how to send your appeal.";
  }

  function render() {
    renderSteps();
    $all(".step").forEach(function (sec) {
      sec.hidden = Number(sec.getAttribute("data-step")) !== S.step;
    });
    $("#ack").checked = S.ack;
    var saved = loadSaved();
    $("#resume").hidden = !(S.step === 0 && saved && saved.step > 0);
    if (S.step === 1) renderContext();
    if (S.step === 2) renderNotice();
    if (S.step === 3) renderGuide();
    if (S.step === 4) renderChecklist();
    if (S.step === 5) renderDraft();
    if (S.step === 6) renderReview();
    if (S.step === 7) renderDownload();
  }

  // ---------- notice upload ----------
  function pickFile(file) {
    noticeFile = file || null;
    $("#file-row").hidden = !file;
    $("#file-name").textContent = file ? "Selected: " + file.name : "";
    $("#read-notice").disabled = !file;
    setStatus("#read-status", "");
  }

  // A chosen file is not read until the user confirms it is an example.
  var pendingFile = null;
  function askSynthetic(file) {
    if (!file) { pickFile(null); return; }
    pendingFile = file;
    var d = $("#synthetic-confirm");
    $("#synthetic-file").textContent = "File: " + file.name;
    if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
    $("#synthetic-ok").focus();
  }
  function closeSynthetic(ok) {
    var d = $("#synthetic-confirm");
    if (typeof d.close === "function" && d.open) d.close(); else d.removeAttribute("open");
    var file = pendingFile;
    pendingFile = null;
    if (ok) {
      pickFile(file);
      $("#read-notice").focus();
    } else {
      $("#notice-file").value = "";
      pickFile(noticeFile);
      $("#notice-file").focus();
      setStatus("#read-status", "File not used. Only example notice files can be read.");
    }
  }

  // Drop the chosen file and any field values read from it that the user has not edited.
  function removeFile() {
    var cleared = 0;
    testIdentity = {};
    $("#identity-preview").textContent = "";
    DETAIL_FIELDS.forEach(function (f) {
      var input = $("#" + f);
      if (input.classList.contains("filled")) {
        input.classList.remove("filled");
        input.value = "";
        S.details[f] = "";
        cleared++;
      }
    });
    if (S.addressFromNotice && S.sender.appealsAddress === S.addressFromNotice) {
      S.sender.appealsAddress = "";
      cleared++;
    }
    S.addressFromNotice = "";
    clearCaseExtras();
    save();
    checkNoticeDate();
    $("#notice-file").value = "";
    pickFile(null);
    setStatus("#read-status", cleared
      ? "File removed. Cleared the details read from it. Upload the right notice or type them below."
      : "File removed. Upload the right notice or type the details below.");
    $("#notice-file").focus();
  }

  function readNotice() {
    var file = noticeFile;
    if (!file) return;
    $("#read-notice").disabled = true;
    setStatus("#read-status", "Reading your notice.");
    Reader.readFile(file, { knownPlans: knownPlanLabels() }).then(function (out) {
      if (file !== noticeFile) return; // removed or replaced while reading
      clearCaseExtras();
      if (out.service && Safety.notInpatient(out.service)) {
        // Outpatient notice: clear everything read and lock the step.
        DETAIL_FIELDS.forEach(function (f) { S.details[f] = ""; $("#" + f).value = ""; $("#" + f).classList.remove("filled"); });
        S.clinician = { text: "", unsure: false };
        setNoticeBlock(true);
        checkNoticeDate();
        $("#notice-address").value = "";
        renderCaseReview("#notice-review", true);
        setStatus("#read-status", "This notice denies \u201c" + out.service + "\u201d, which is not an inpatient admission. " + Safety.OUTPATIENT_MSG, true);
        return;
      }
      setNoticeBlock(false);
      var filled = [];
      DETAIL_FIELDS.forEach(function (f) {
        var input = $("#" + f);
        S.details[f] = out[f] || "";
        input.value = S.details[f];
        input.classList.toggle("filled", Boolean(out[f]));
        if (out[f]) filled.push(f);
      });
      // A replacement notice starts a new case, including address and clinician input.
      var address = (out.appealsAddress || "").replace(/[\[\]]/g, "");
      S.sender.appealsAddress = S.addressFromNotice = address;
      testIdentity = out.testIdentity || {};
      $("#identity-summary").hidden = !Object.keys(testIdentity).some(function(k){ return Boolean(testIdentity[k]); });
      $("#identity-preview").textContent = [testIdentity.name && "Name: " + testIdentity.name, testIdentity.address && "Address: " + testIdentity.address, testIdentity.phone && "Phone: " + testIdentity.phone, testIdentity.memberId && "Member ID: " + testIdentity.memberId, testIdentity.refNumber && "Reference: " + testIdentity.refNumber].filter(Boolean).join(" · ");
      S.clinician = { text: "", unsure: false };
      S.checklist.forEach(function (c) { c.have = c.attach = false; });
      S.otherDoc = { on: false, text: "" };
      var rewrote = resetLetter();
      checkNoticeDate();
      $("#notice-address").value = S.sender.appealsAddress;
      renderCaseReview("#notice-review", true);
      save();
      setStatus("#read-status", filled.length
        ? "Filled " + filled.length + " of 5 fields, outlined in green. Check each one against your notice." +
          (filled.length < 5 ? " Type anything still blank." : "") +
          (address ? " Also found the appeals address. It is filled in on the letter step." : "") +
          (rewrote ? " Your letter will be written again from these details." : "")
        : "Could not find the details in that file. Type them below.", !filled.length);
      if (filled.length && !out.service) setStatus("#read-status", $("#read-status").textContent + " Type the inpatient service that was denied.");
    }, function (e) {
      if (file !== noticeFile) return;
      setStatus("#read-status", Reader.errorMessage(e), true);
    }).then(function () {
      $("#read-notice").disabled = !noticeFile;
    });
  }

  function confirmReplace(btn, action) {
    if (S.letterEdited && btn.getAttribute("data-armed") !== "1") {
      var original = btn.textContent;
      btn.setAttribute("data-armed", "1");
      btn.textContent = "Click again to replace your edits";
      setTimeout(function () {
        btn.removeAttribute("data-armed");
        btn.textContent = original;
      }, 5000);
      return;
    }
    if (btn.getAttribute("data-armed") === "1") {
      btn.removeAttribute("data-armed");
      btn.textContent = "Write my letter";
    }
    action();
  }

  // ---------- events ----------
  function bind() {
    $all("[data-next]").forEach(function (b) { b.addEventListener("click", next); });
    $("#cl-other").addEventListener("change", function () {
      S.otherDoc.on = this.checked;
      $("#cl-other-field").hidden = !this.checked;
      if (this.checked) $("#cl-other-text").focus();
      changedCase();
      save();
    });
    $("#cl-other-text").addEventListener("input", function () {
      S.otherDoc.text = this.value;
      changedCase();
      save();
    });
    $all("[data-back]").forEach(function (b) { b.addEventListener("click", function () { go(S.step - 1); }); });

    $("#scope-confirm").addEventListener("change", function(e){ S.scopeConfirmed=e.target.checked; changedCase(); });
    $("#care-timing").addEventListener("change", function(e){ S.careTiming=e.target.value; changedCase(); updateScopeFeedback(); });
    $("#received-date").addEventListener("input", function(e){ S.receivedDate=e.target.value; changedCase(); renderCaseReview("#notice-review", true); });
    $("#ack").addEventListener("change", function (e) { S.ack = e.target.checked; save(); });
    $("#resume").addEventListener("click", function () {
      S = adopt(loadSaved());
      go(S.step);
    });

    $("#state").addEventListener("change", function (e) { S.state = e.target.value; changedCase(); updateScopeFeedback(); save(); });
    $("#insurance-type").addEventListener("change", function(e) { S.planType=e.target.value; changedCase(); updateScopeFeedback(); });
    $("#plan").addEventListener("change", function (e) {
      var old = planLabel(S.plan);
      S.plan = e.target.value;
      // Fill the plan name on the notice step unless the user typed their own.
      if (!S.details.planName || S.details.planName === old) S.details.planName = planLabel(S.plan);
      changedCase(); updateScopeFeedback(); save();
    });

    DETAIL_FIELDS.forEach(function (f) {
      $("#" + f).addEventListener("input", function (e) {
        S.details[f] = e.target.value;
        e.target.classList.remove("filled");
        changedCase();
        if (f === "noticeDate") checkNoticeDate();
        renderCaseReview("#notice-review", true);
        save();
      });
    });

    $("#notice-address").addEventListener("input", function(e){
      S.sender.appealsAddress = e.target.value.replace(/[\[\]]/g, "");
      S.addressFromNotice = ""; changedCase(); renderCaseReview("#notice-review", true); save();
    });

    var dz = $("#dropzone");
    $("#notice-file").addEventListener("change", function (e) { askSynthetic(e.target.files && e.target.files[0]); });
    $("#synthetic-ok").addEventListener("click", function () { closeSynthetic(true); });
    $("#synthetic-cancel").addEventListener("click", function () { closeSynthetic(false); });
    $("#synthetic-confirm").addEventListener("cancel", function (e) { e.preventDefault(); closeSynthetic(false); });
    ["dragenter", "dragover"].forEach(function (t) {
      dz.addEventListener(t, function () { dz.classList.add("drag"); });
    });
    ["dragleave", "drop"].forEach(function (t) {
      dz.addEventListener(t, function () { dz.classList.remove("drag"); });
    });
    $("#read-notice").addEventListener("click", readNotice);
    $("#inpatient-confirm").addEventListener("change", function (e) {
      S.inpatientConfirmed = !S.noticeBlocked && e.target.checked;
      e.target.checked = S.inpatientConfirmed;
      changedCase();
    });
    $("#remove-file").addEventListener("click", removeFile);
    $("#dl-sample-docx").addEventListener("click", function () {
      var id = $("#sample").value;
      var s = Samples.filter(function (x) { return x.id === id; })[0];
      if (!s) return;
      var bytes = window.AppealDocx.build(Reader.sampleToText(s, typeLabel(s.planType)).split("\n"));
      saveFile("example-notice-" + s.id + ".docx", bytes,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document").then(announce);
    });
    $("#dl-sample").addEventListener("click", function () {
      var id = $("#sample").value;
      var s = Samples.filter(function (x) { return x.id === id; })[0];
      if (!s) return;
      saveFile("example-notice-" + s.id + ".txt", Reader.sampleToText(s, typeLabel(s.planType)), "text/plain;charset=utf-8").then(announce);
    });

    $("#load-sample").addEventListener("click", function () {
      var id = $("#sample").value;
      var s = Samples.filter(function (x) { return x.id === id; })[0];
      if (!s) return;
      clearCaseExtras();
      pickFile(null); $("#notice-file").value = "";
      DETAIL_FIELDS.forEach(function (f) { S.details[f] = s[f] || ""; $("#" + f).classList.remove("filled"); });
      S.sender.appealsAddress = S.addressFromNotice = s.appealsAddress || "";
      resetLetter();
      setNoticeBlock(false);
      setStatus("#read-status", "");
      renderNotice();
      $("#sample").value = id;
      save();
      announce("Example notice loaded. Review the fields below.");
    });

    // Until the user edits the letter by hand, it follows these inputs live.
    SENDER_FIELDS.forEach(function (f) {
      $("#s-" + f).addEventListener("input", function (e) {
        S.sender[f] = e.target.value.replace(/[\[\]]/g, "");
        if (e.target.value !== S.sender[f]) e.target.value = S.sender[f];
        if (f === "appealsAddress") { S.addressFromNotice = ""; markAddress(); }
        if (!S.letterEdited) writeLetter(); else { changedCase(); save(); }
      });
    });
    $("#clinician").addEventListener("input", function (e) {
      S.clinician.text = e.target.value;
      if (!S.letterEdited) writeLetter(); else { changedCase(); save(); }
    });
    $("#clinician-unsure").addEventListener("change", function (e) {
      S.clinician.unsure = e.target.checked;
      $("#clinician").disabled = S.clinician.unsure;
      if (!S.letterEdited) writeLetter(); else { changedCase(); save(); }
    });
    $("#write-letter").addEventListener("click", function () {
      confirmReplace($("#write-letter"), function () {
        writeLetter();
        setStatus("#letter-status", "Letter written from your details. Read it closely and edit anything.");
      });
    });
    $("#letter").addEventListener("input", function (e) {
      S.letter = e.target.value;
      S.letterEdited = true;
      S.reviewed = false;
      save();
    });

    $("#letter-review").addEventListener("input", function (e) {
      S.letter = e.target.value;
      S.letterEdited = true;
      S.reviewed = false;
      $("#reviewed").checked = false;
      renderReviewList();
      save();
    });
    $("#reviewed").addEventListener("change", function (e) {
      S.reviewed = e.target.checked;
      renderReviewList();
      save();
    });

    $("#dl-docx").addEventListener("click", function () {
      saveFile("appeal-letter-draft.docx", Letter.toDocx(S.letter),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document").then(function (m) { setStatus("#dl-status", m); });
    });
    $("#dl-txt").addEventListener("click", function () {
      saveFile("appeal-letter-draft.txt", Letter.toPlainText(S.letter), "text/plain;charset=utf-8").then(function (m) { setStatus("#dl-status", m); });
    });
    $("#copy-letter").addEventListener("click", function () {
      var text = Letter.toPlainText(S.letter);
      function done(msg) { setStatus("#dl-status", msg); }
      function fallback() {
        go(6);
        var ta = $("#letter-review");
        ta.focus();
        ta.select();
        announce("Letter selected. Press copy on your keyboard.");
      }
      try {
        navigator.clipboard.writeText(text).then(function () { done("Letter copied. Paste it into Word or Google Docs."); }, fallback);
      } catch (e) { fallback(); }
    });

    confirmClick($("#start-over"), "Click again to clear everything", function () {
      clearSaved();
      pickFile(null); pendingFile=null; $("#notice-file").value="";
      S = freshState();
      testIdentity = {};
      $("#identity-summary").hidden = true;
      $("#identity-preview").textContent = "";
      go(0);
    });
    confirmClick($("#clear"), "Click again to clear saved progress", function () {
      clearSaved();
      pickFile(null); pendingFile=null; $("#notice-file").value="";
      S = freshState();
      testIdentity = {};
      $("#identity-summary").hidden = true;
      $("#identity-preview").textContent = "";
      go(0);
      announce("Saved progress cleared.");
    });
    $("#save-file").addEventListener("click", function () {
      saveFile("appeal-assist-progress.json", JSON.stringify(S, null, 2), "application/json").then(announce);
    });
    $("#load-file").addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          S = adopt(JSON.parse(reader.result));
          go(S.step);
          announce("Progress loaded from file.");
        } catch (err) {
          announce("That file could not be read as saved progress.");
        }
        e.target.value = "";
      };
      reader.readAsText(file);
    });
  }

  bind();
  render();
})();

