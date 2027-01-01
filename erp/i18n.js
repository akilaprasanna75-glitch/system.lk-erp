// ==========================================================================
// 🌐 BILINGUAL LANGUAGE ENGINE (සිංහල / ENGLISH)
// Non-breaking client-side translator that preserves original text in WeakMaps
// so switching EN <-> SI never loses data or modifies thermal receipts / DB.
// ==========================================================================

const STORAGE_KEY = "erp_app_lang";
const SINHALA_RE = /[\u0D80-\u0DFF]/;

// Exact Sinhala / mixed phrases -> natural English equivalents
const EXACT_EN_MAP = {
  // Auth & Lock
  "Email ලිපිනය": "Email Address",
  "මුරපදය (Password)": "Password",
  "කවුන්ටරය අගුළු හරින්න (Unlock POS)": "Unlock POS",
  "පද්ධතියට ඇතුළු වන්න (Login)": "Login to System",
  "අගුළු හරින්න": "Unlock",
  "ඔබේ PIN අංකය ඇතුළත් කරන්න": "Enter your PIN",
  "සේවක PIN අංකය": "Employee PIN",
  "කවුන්ටරය අගුළු ලෑම": "Lock Counter",
  "Email ලිපිනය ඇතුළත් කරන්න": "Enter Email Address",
  "මුරපදය (Password) ඇතුළත් කරන්න": "Enter Password",

  // Header & Common
  "දැනුම්දීම් කිසිවක් නැත...": "No notifications...",
  "දැන්ම Restart කරන්න": "Restart Now",
  "පසුව (Later)": "Later",
  "නව Update එකක් තිබේදැයි පරීක්ෂා කරමින්...": "Checking for updates...",
  "GitHub Releases පරීක්ෂා කරමින්...": "Checking GitHub Releases...",
  "GitHub Releases හරහා නවතම Desktop (.exe) / Mobile (.apk) updates ලබා ගන්න.": "Get the latest Desktop (.exe) / Mobile (.apk) updates from GitHub Releases.",
  "නව Version එකක් ඇත!": "New Version Available!",
  "දැන්ම Update කරන්න (Download APK)": "Update Now (Download APK)",
  "පසුව කරන්න (Later)": "Later",

  // Owner Mobile Dashboard
  "සජීවී විකුණුම්, ආදායම් සහ ලාභ තත්ත්වය (Phone / Web)": "Live sales, revenue & profit overview (Phone / Web)",
  "සම්පූර්ණ වාර්තා සහ ඉක්මන් ක්‍රියා": "Full Reports & Quick Actions",
  "අද දින විකුණුම් (Today's Sales)": "Today's Sales",
  "ශුද්ධ ආදායම (Net Revenue)": "Net Revenue",
  "ශුද්ධ ලාභය (Net Profit P&L)": "Net Profit (P&L)",
  "සක්‍රිය ඇණවුම් (Active Orders)": "Active Orders",
  "අවසන් බිල්පත් (Completed)": "Completed Bills",

  // POS & Cart
  "Search Dishes (කෑම සොයන්න)": "Search Dishes",
  "Search dishes (කෑම වර්ග සොයන්න)...": "Search dishes...",
  "Settle වූ පසු Paid Receipt Print කරන්න": "Print Paid Receipt after settling",
  "Settle Payment (ගෙවීම අවසන් කරන්න)": "Settle Payment",
  "ගෙවීම අවසන් කරන්න": "Settle Payment",
  "Order Cart එක": "Order Cart",
  "කුස්සියට යවන්න": "Send to Kitchen",
  "ආපසු": "Back",
  "මෙම කෑම වර්ගය ඇණවුමට එක් කරන්න": "Add item to order",
  "තවම ඇණවුම් කර නැත": "No items added yet",
  "වට්ටම්": "Discount",
  "මුළු මුදල": "Total",

  // Tables
  "මේස වල සජීවී තත්ත්වය, කලාප (Areas) සහ වේටර්වරු පාලනය": "Manage live table status, areas, and assigned waiters",
  "-- වේටර්වරයෙකු තෝරන්න (Select Waiter) --": "-- Select Waiter --",
  "තවම Table Cards කිසිවක් සාදා නොමැත": "No table cards created yet",
  "මෙම Area එකේ Table Cards නොමැත.": "No table cards in this area.",
  "Edit Mode Active: වෙනස් කිරීමට අවශ්‍ය Table Card එක මත Touch / Click කරන්න.": "Edit Mode Active: Tap/Click a table card to edit.",

  // Kitchen (KDS)
  "කුස්සියට ලැබෙන ඇණවුම් සජීවීව පෙන්වීම (Individual KOT Tickets)": "Live kitchen order queue (Individual KOT Tickets)",
  "කුස්සියේ/බාර් එකේ පිළියෙළ කළ යුතු කෑම (KOT/BOT Items)": "Items to prepare in Kitchen/Bar (KOT/BOT)",

  // Menu & Recipes
  "සියලුම කෑම වර්ග ලැයිස්තුව": "All menu dishes list",
  "කෑමේ නම (Dish Name)": "Dish Name",
  "කෑම වර්ග තවම ඇතුළත් කර නැත... (+ Add Dish & Recipe ඔබන්න)": "No dishes added yet... (Click + Add Dish & Recipe)",

  // Inventory & Wastage
  "අමුද්‍රව්‍ය තවම ඇතුළත් කර නැත...": "No raw materials added yet...",
  "🍽️ F&B (ආපනශාලා තට්ටුව)": "🍽️ F&B (Restaurant Floor)",
  "නිකුත් කිරීමේ සටහන් (Store Issues) නොමැත...": "No store issue records...",
  "කල් ඉකුත් විය (Expired)": "Expired",
  "නරක් විය (Damaged/Spoiled)": "Damaged / Spoiled",
  "පිච්චුණි (Burned/Cooking Waste)": "Burned / Cooking Waste",
  "හැලුණි (Spill/Drop)": "Spill / Drop",
  "නාස්ති වූ වාර්තා (Wastage Logs) නොමැත...": "No wastage logs...",
  "ද්‍රව්‍යයේ නම (Material Name)": "Material Name",
  "kg (කිලෝග්‍රෑම්)": "kg",
  "g (ග්‍රෑම්)": "g",
  "l (ලීටර්)": "l",
  "ml (මිලිලීටර්)": "ml",

  // Suppliers & Customers
  "සැපයුම්කරුවන් තවම ලියාපදිංචි කර නැත...": "No suppliers registered yet...",
  "පාරිභෝගිකයින් තවම ලියාපදිංචි කර නැත... (+ Add Customer ඔබන්න)": "No customers registered yet... (Click + Add Customer)",
  "මුළු බඩු ගැනීම් (Purchases)": "Total Purchases",
  "මුළු ගෙවූ මුදල (Paid)": "Total Paid",
  "ගෙවීමට ඇති ණය (Debt)": "Payable Debt",
  "ගිණුම් ප්‍රකාශනය (Transaction Statement)": "Transaction Statement",
  "ගනුදෙනු දත්ත නොමැත...": "No transaction records...",

  // Petty Cash
  "අද (Today)": "Today",
  "ඊයේ (Yesterday)": "Yesterday",
  "මේ සතිය (This Week)": "This Week",
  "මේ මාසය (This Month)": "This Month",
  "සියල්ල (All)": "All",
  "සියල්ල (All Time)": "All Time",
  "මුදල් පෙට්ටියේ සටහන් නොමැත...": "No petty cash records...",
  "ගනුදෙනු වර්ගය (Transaction Type)": "Transaction Type",
  "මූලාශ්‍රය / වර්ගය (Source / Category)": "Source / Category",
  "මුදල (Amount Rs.)": "Amount (Rs.)",
  "විස්තරය / හේතුව (Description / Voucher No)": "Description / Voucher No",
  "භාරගත් / වියදම් කළ පුද්ගලයා (Handled By)": "Handled By",

  // Attendance & Payroll
  "අද දින සජීවීව වැටුණු පැමිණීම් (Today's Live Scans)": "Today's Live Attendance Scans",
  "අද දින ස්කෑන් සටහන් නොමැත...": "No scans recorded today...",
  "සේවක විස්තර, දෛනික පැමිණීම් වාර්තා සහ මාසික වැටුප් පත්‍රිකා පාලනය": "Manage staff profiles, daily attendance, and monthly payroll",
  "සේවකයින් තවම ලියාපදිංචි කර නැත... (+ Add Employee ඔබන්න)": "No employees registered yet... (Click + Add Employee)",
  "පැමිණීමේ සටහන් නොමැත...": "No attendance records...",
  "මාසික වැටුප් දත්ත ගණනය වෙමින් පවතී...": "Calculating monthly payroll...",
  "ඔව් (8% EPF / 3% ETF)": "Yes (8% EPF / 3% ETF)",
  "නැත (Non-EPF)": "No (Non-EPF)",
  "සේවකයා තෝරන්න (Employee)": "Select Employee",
  "දිනය (Date)": "Date",
  "හේතුව / විස්තරය (Reason / Description)": "Reason / Description",
  "අදාළ මාසයට පමණක් බලපාන අමතර දීමනා, බෝනස් හෝ අඩු කිරීම්": "Monthly allowances, bonuses, or deductions",

  // Reports & Pending
  "බිල්පත් තොරතුරු පූරණය වෙමින් පවතී...": "Loading invoice details...",
  "පැයෙන් පැය විකුණුම් දත්ත නැත...": "No hourly sales data...",
  "වේටර්වරුන්ගේ විකුණුම් දත්ත නැත...": "No waiter sales data...",
  "විකුණුම් දත්ත නොමැත...": "No sales data...",
  "මුළු හිඟ ණය මුදල (Total Outstanding Credit)": "Total Outstanding Credit",
  "පාරිභෝගිකයින්ගෙන් හෝටලයට ලැබීමට ඇති මුදල්": "Pending receivables from credit customers",
  "ණයට ලබාදුන් බිල්පත් නොමැත...": "No credit bills found...",
  "Sync වීමට ඉතිරි Local DB බිල් කිසිවක් නොමැත (100% Synced).": "No pending local DB bills to sync (100% Synced).",
  "මුදල් නෝට්ටු ගණකය": "Cash Denomination Counter",
  "නෝට්ටු ගණන හෝ මුළු මුදල ඇතුළත් කරන්න...": "Enter note count or total amount...",

  // Settings & Backup & Danger Zone
  "බිල්පතේ මුද්‍රණය වන හෝටලයේ විස්තර සකසන්න.": "Configure restaurant details printed on receipts.",
  "හෝටලයේ නම (Hotel / Restaurant Name)": "Hotel / Restaurant Name",
  "දුරකථන අංක (Contact Tel / Mobile)": "Contact Tel / Mobile",
  "ලිපිනය (Restaurant Address)": "Restaurant Address",
  "රජයේ බදු අංකය (TIN / VAT Reg No)": "Tax ID (TIN / VAT Reg No)",
  "බිල්පතේ යට පණිවිඩය (Receipt Footer Note)": "Receipt Footer Note",
  "Restaurant Receipt Logo (බිල්පතේ ලාංඡනය)": "Restaurant Receipt Logo",
  "මෙම Restaurant එකට අදාළ Logo (PNG / JPG) එක තෝරන්න.": "Select the logo (PNG / JPG) for this restaurant.",
  "🖥️ මෙම උපාංගයේ කාර්යභාරය (Terminal Role & Multi-PC Mode)": "🖥️ Terminal Role & Multi-PC Mode",
  "80mm (Standard 3-Inch - ලොකු රෝල්)": "80mm (Standard 3-Inch)",
  "58mm (Compact 2-Inch - පොඩි රෝල්)": "58mm (Compact 2-Inch)",
  "අමුද්‍රව්‍ය තොග කැපෙන ස්ථිර ක්‍රමය (INVENTORY DEDUCTION MODE)": "INVENTORY DEDUCTION MODE",
  "බිල දමද්දී කෑම වට්ටෝරුවට (Recipe) අනුව අමුද්‍රව්‍ය ස්වයංක්‍රීයව කැපේ.": "Automatically deducts raw materials per dish recipe on billing.",
  "ලකුණු හිමිවන අනුපාතය සහ ලකුණක් බිලෙන් අඩු කරද්දී ලැබෙන රුපියල් වටිනාකම මෙතැනින් සකසන්න.": "Configure loyalty point earning rate and redemption value.",
  "වියදම් කරන රුපියල් ගණන (Rs.)": "Spend Amount (Rs.)",
  "බිලෙන් අඩු වන මුදල (Redeem Value)": "Redeem Value (Rs.)",
  "මෙම පැය ගණනට වඩා වැඩ කළ විට ස්වයංක්‍රීයව OT ලෙස ගණනය වේ.": "Hours worked beyond this count automatically as OT.",
  "බිල්පත් අවසන් කිරීමේ ක්‍රමය (BILLING SETTLEMENT MODE)": "BILLING SETTLEMENT MODE",
  "කවුන්ටරයට මිශ්‍ර කර නොමැත": "Not assigned to counter",
  "හෝටලයේ සම්පූර්ණ දත්ත සුරක්ෂිතව බාගත කරගන්න හෝ Restore කරන්න.": "Safely download or restore your complete restaurant database.",
  "කලින් Download කළ .JSON ගොනුව තෝරා සම්පූර්ණ පද්ධතිය Restore කරගන්න.": "Select a previously downloaded .JSON file to restore the database.",
  "Live Go-Live කිරීමට පෙර Test Invoices, Active Bills, Kitchen Orders, Petty Cash, Z-Reports සහ Daily Summaries පමණක් ඉවත් කරන්න. (Menu, Inventory, Employees, Settings ආරක්ෂිතව ඉතිරි වේ.)": "Before going live, clear only test invoices, active bills, kitchen orders, petty cash, Z-reports, and daily summaries. (Menu, Inventory, Employees & Settings are preserved.)",
  "Reset කිරීමට පෙර: ① Owner PIN ② \"RESET\" confirmation ③ ස්වයංක්‍රීය Full JSON Backup Download එක අනිවාර්යයි.": "Before reset: ① Owner PIN ② \"RESET\" confirmation ③ Automatic full JSON backup download are required.",
  "Software Updates": "Software Updates"
};

const originalTextMap = new WeakMap();
const originalAttrMap = new WeakMap(); // element -> { placeholder?, title? }
let currentLang = readSavedLang();
let observer = null;
let rafPending = false;
let isTranslating = false;

function readSavedLang() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "en" ? "en" : "si";
  } catch (e) {
    return "si";
  }
}

function translateToEnglish(raw) {
  if (!raw || !SINHALA_RE.test(raw)) return raw;
  const leading = raw.match(/^\s*/)[0];
  const trailing = raw.match(/\s*$/)[0];
  const trimmed = raw.trim();

  // 1. Exact phrase match
  if (EXACT_EN_MAP[trimmed]) {
    return leading + EXACT_EN_MAP[trimmed] + trailing;
  }

  let s = trimmed;

  // 2. Replace "English (Sinhala)" -> "English"
  s = s.replace(/\s*\(([^()]*[\u0D80-\u0DFF][^()]*)\)/g, (m, inner) => {
    // If parenthetical contains both English & Sinhala, strip only if outside already has English
    if (/[A-Za-z]{2,}/.test(s.replace(m, ""))) {
      return "";
    }
    return m;
  });

  // 3. Replace "Sinhala (English)" -> "English"
  const leadSinBracket = s.match(/^([^()]*[\u0D80-\u0DFF][^()]*)\s*\(([^()]*[A-Za-z][^()]*)\)\s*$/);
  if (leadSinBracket && !SINHALA_RE.test(leadSinBracket[2])) {
    s = leadSinBracket[2].trim();
  }

  // 4. Clean dangling punctuation after stripping
  s = s.replace(/\s{2,}/g, " ").replace(/\s*[-–|\/]\s*$/, "").trim();

  // 5. Fallback partial dictionary replacements for common Sinhala UI tokens
  if (SINHALA_RE.test(s)) {
    const tokenReplacements = [
      ["තහවුරු කරන්න", "Confirm"],
      ["අවලංගු කරන්න", "Cancel"],
      ["මකන්න", "Delete"],
      ["සුරකින්න", "Save"],
      ["සංස්කරණය", "Edit"],
      ["එකතු කරන්න", "Add"],
      ["සොයන්න", "Search"],
      ["වසන්න", "Close"],
      ["මුද්‍රණය කරන්න", "Print"],
      ["බාගත කරන්න", "Download"],
      ["නව ", "New "],
      ["මුළු ", "Total "],
      ["අද ", "Today "],
      ["සියලුම ", "All "]
    ];
    for (const [si, en] of tokenReplacements) {
      if (s.includes(si)) s = s.split(si).join(en);
    }
  }

  return leading + s + trailing;
}

function shouldSkipElement(el) {
  if (!el || el.nodeType !== 1) return true;
  const tag = el.tagName;
  if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEXTAREA" || tag === "CODE" || tag === "PRE") {
    return true;
  }
  if (el.id === "receiptPrintArea" || el.closest("#receiptPrintArea")) return true;
  if (el.dataset && el.dataset.noI18n === "1") return true;
  if (el.classList && el.classList.contains("no-i18n")) return true;
  return false;
}

function applyToTextNode(node, lang) {
  const parent = node.parentElement;
  if (!parent || shouldSkipElement(parent)) return;
  if (!node.nodeValue || !node.nodeValue.trim()) return;

  if (lang === "en") {
    if (!originalTextMap.has(node)) {
      if (!SINHALA_RE.test(node.nodeValue)) return;
      originalTextMap.set(node, node.nodeValue);
    }
    const orig = originalTextMap.get(node);
    const next = translateToEnglish(orig);
    if (node.nodeValue !== next) node.nodeValue = next;
  } else {
    if (originalTextMap.has(node)) {
      const orig = originalTextMap.get(node);
      if (node.nodeValue !== orig) node.nodeValue = orig;
    }
  }
}

function applyToElementAttrs(el, lang) {
  if (shouldSkipElement(el)) return;
  const attrs = ["placeholder", "title"];
  let saved = originalAttrMap.get(el);

  for (const attr of attrs) {
    if (!el.hasAttribute(attr)) continue;
    const cur = el.getAttribute(attr);
    if (lang === "en") {
      if (!saved) {
        saved = {};
        originalAttrMap.set(el, saved);
      }
      if (saved[attr] === undefined) {
        if (!SINHALA_RE.test(cur)) continue;
        saved[attr] = cur;
      }
      const next = translateToEnglish(saved[attr]);
      if (cur !== next) el.setAttribute(attr, next);
    } else if (saved && saved[attr] !== undefined) {
      if (cur !== saved[attr]) el.setAttribute(attr, saved[attr]);
    }
  }
}

function walkAndTranslate(root, lang) {
  if (!root) return;
  if (root.nodeType === 3) {
    applyToTextNode(root, lang);
    return;
  }
  if (root.nodeType !== 1 && root.nodeType !== 9) return;
  const startNode = root.nodeType === 9 ? root.body : root;
  if (!startNode || (startNode.nodeType === 1 && shouldSkipElement(startNode))) return;

  const walker = document.createTreeWalker(
    startNode,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === 1 && shouldSkipElement(node)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  let n = startNode;
  while (n) {
    if (n.nodeType === 3) {
      applyToTextNode(n, lang);
    } else if (n.nodeType === 1) {
      applyToElementAttrs(n, lang);
    }
    n = walker.nextNode();
  }
}

function updateLanguageToggleUI(lang) {
  document.documentElement.lang = lang;

  const buttons = [
    { id: "langBtnSi", active: lang === "si" },
    { id: "langBtnEn", active: lang === "en" },
    { id: "loginLangBtnSi", active: lang === "si" },
    { id: "loginLangBtnEn", active: lang === "en" }
  ];

  for (const b of buttons) {
    const el = document.getElementById(b.id);
    if (!el) continue;
    const isLogin = b.id.startsWith("login");
    if (isLogin) {
      el.className = b.active
        ? "px-2.5 py-1 rounded-lg bg-blue-600 text-white font-black text-[11px] shadow-xs transition cursor-pointer"
        : "px-2.5 py-1 rounded-lg text-gray-600 hover:text-gray-900 font-bold text-[11px] transition cursor-pointer";
    } else {
      el.className = b.active
        ? "flex-1 py-2.5 px-3 rounded-xl border-2 border-blue-600 bg-blue-50 text-blue-800 font-black text-xs flex items-center justify-center gap-2 shadow-sm transition cursor-pointer"
        : "flex-1 py-2.5 px-3 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer";
    }
  }

  const badge = document.getElementById("activeLanguageBadge");
  if (badge) {
    badge.textContent = lang === "en" ? "English" : "සිංහල";
  }
}

function scheduleTranslate(root) {
  if (currentLang !== "en" || rafPending || isTranslating) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    isTranslating = true;
    try {
      walkAndTranslate(root || document.body, currentLang);
    } finally {
      isTranslating = false;
    }
  });
}

function startObserver() {
  if (observer || !document.body) return;
  observer = new MutationObserver((mutations) => {
    if (currentLang !== "en" || isTranslating) return;
    let shouldRun = false;
    for (const m of mutations) {
      if (m.type === "childList" && m.addedNodes.length > 0) {
        shouldRun = true;
        break;
      }
      if (m.type === "characterData" && m.target?.nodeValue && SINHALA_RE.test(m.target.nodeValue)) {
        shouldRun = true;
        break;
      }
    }
    if (shouldRun) scheduleTranslate(document.body);
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true
  });
}

export function getAppLanguage() {
  return currentLang;
}

export function t(siText, enText) {
  return currentLang === "en" ? enText : siText;
}

export function setAppLanguage(lang, notify = true) {
  const next = lang === "en" ? "en" : "si";
  currentLang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch (e) {}

  isTranslating = true;
  try {
    walkAndTranslate(document.body, next);
  } finally {
    isTranslating = false;
  }
  updateLanguageToggleUI(next);

  if (notify && typeof window.showLiveToast === "function") {
    if (next === "en") {
      window.showLiveToast("Language Updated", "Display language changed to English.", "success", "fa-language");
    } else {
      window.showLiveToast("භාෂාව යාවත්කාලීන විය", "පද්ධතියේ භාෂාව සිංහල ලෙස සකසන ලදී.", "success", "fa-language");
    }
  }
  return next;
}

export function initLanguageEngine() {
  const run = () => {
    updateLanguageToggleUI(currentLang);
    if (currentLang === "en") {
      isTranslating = true;
      try {
        walkAndTranslate(document.body, "en");
      } finally {
        isTranslating = false;
      }
    }
    startObserver();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else {
    run();
  }
}

window.setAppLanguage = setAppLanguage;
window.getAppLanguage = getAppLanguage;
window.t = t;
initLanguageEngine();
