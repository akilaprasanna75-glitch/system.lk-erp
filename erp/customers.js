// ==========================================================================
// MODULE 13: CUSTOMER DIRECTORY, CRM, 360° PROFILE & LOYALTY POINTS ENGINE
// 5-YEAR PRODUCTION HARDENED ARCHITECTURE (OFFLINE-FIRST + VAULT SYNCED)
// 🛡️ PHONE DUPLICATE SHIELD, XSS SAFE & LIVE CREDIT/INVOICE TRACKING
// 📄 100% VECTOR HIGH-CONTRAST A4 PDF & EXCEL (CSV) CRM EXPORT HUB
// ==========================================================================

import { erpState, currentTenant } from './state.js';
import { showLiveToast, downloadCSVFile, generateReportPDF, getLocalDateString, escapeHTML } from './utils.js';

let dbRef = null;
let pushFn = null;
let updateFn = null;
let removeFn = null;
let transactionFn = null;
let setFn = null;

// 🛡️ Double-Submission Lock, Context Flags & Debounce Timers
let isSubmittingCustomer = false;
let attachToPosOnSave = false;
let customerSearchDebounceTimer = null;
let currentCustomerDisplayLimit = 80;
let activeProfileCustomerId = null;

export function initCustomersContext(dbRefInstance, pushMethod, updateMethod, removeMethod, runTransactionMethod = null, setMethod = null) {
  dbRef = dbRefInstance;
  pushFn = pushMethod;
  updateFn = updateMethod;
  removeFn = removeMethod;
  transactionFn = runTransactionMethod;
  setFn = setMethod;
}

// ==========================================================================
// 🔧 PHONE NORMALIZATION, VALIDATION & OFFLINE CACHE HELPERS
// ==========================================================================
export function normalizePhoneDigits(phone) {
  return String(phone || "").replace(/\D/g, "");
}

export function isSameCustomerPhone(phoneA, phoneB) {
  const a = normalizePhoneDigits(phoneA);
  const b = normalizePhoneDigits(phoneB);
  if (a.length < 7 || b.length < 7) return false;
  if (a === b) return true;
  if (a.length >= 9 && b.length >= 9) {
    return a.slice(-9) === b.slice(-9);
  }
  return false;
}

function isValidEmailFormat(email) {
  if (!email) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function isCloudSyncReady() {
  if (window.isRealCloudReady) return !!window.isRealCloudReady();
  return !!(navigator.onLine && window.authInstance?.currentUser);
}

function persistCustomersLocalCache() {
  try {
    localStorage.setItem("cached_erp_customers", JSON.stringify(erpState.customers || {}));
  } catch (e) {}
  if (window.electronAPI && window.electronAPI.vaultSaveSnapshot && currentTenant) {
    window.electronAPI.vaultSaveSnapshot({
      tenantId: currentTenant,
      nodeKey: "customers",
      data: erpState.customers || {}
    }).catch(() => {});
  }
}

function getPendingCustomersQueueKey(tenantId = currentTenant) {
  return tenantId ? `pending_offline_customers_${tenantId}` : null;
}

function readPendingOfflineCustomers(tenantId = currentTenant) {
  const key = getPendingCustomersQueueKey(tenantId);
  if (!key) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function writePendingOfflineCustomers(ops, tenantId = currentTenant) {
  const key = getPendingCustomersQueueKey(tenantId);
  if (!key) return;
  try {
    if (!ops || ops.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(ops));
  } catch (e) {}
}

function enqueueOfflineCustomerOp(opItem, tenantId = currentTenant) {
  const list = readPendingOfflineCustomers(tenantId);
  list.push({ ...opItem, queuedAt: new Date().toISOString() });
  writePendingOfflineCustomers(list, tenantId);
  if (window.updatePendingSyncBadgeUI) window.updatePendingSyncBadgeUI();
}

export function applyPendingOfflineCustomersToState(tenantId = currentTenant) {
  const ops = readPendingOfflineCustomers(tenantId);
  if (!ops.length) return;
  if (!erpState.customers) erpState.customers = {};

  ops.forEach(item => {
    const id = item.customerId;
    if (!id) return;
    if (item.op === "set" && item.data) {
      erpState.customers[id] = { ...(erpState.customers[id] || {}), ...item.data };
    } else if (item.op === "update" && item.data) {
      if (erpState.customers[id]) {
        Object.assign(erpState.customers[id], item.data);
      }
    } else if (item.op === "loyalty") {
      if (erpState.customers[id]) {
        const delta = parseFloat(item.delta || 0);
        erpState.customers[id].loyaltyPoints = Math.max(0, Math.round((parseFloat(erpState.customers[id].loyaltyPoints || 0) + delta) * 100) / 100);
        if (item.lastLoyaltyAdjustment) {
          erpState.customers[id].lastLoyaltyAdjustment = item.lastLoyaltyAdjustment;
        }
      }
    } else if (item.op === "delete") {
      delete erpState.customers[id];
    }
  });
}

export async function syncOfflineCustomersToCloud() {
  if (!currentTenant || !dbRef || !isCloudSyncReady()) return { synced: 0 };
  const ops = readPendingOfflineCustomers(currentTenant);
  if (!ops.length) return { synced: 0 };

  const timeoutP = (ms = 5000) => new Promise((_, rej) => setTimeout(() => rej(new Error("Firebase Timeout")), ms));
  const remaining = [];
  let syncedCount = 0;

  for (let idx = 0; idx < ops.length; idx++) {
    const item = ops[idx];
    const custId = item.customerId;
    if (!custId) continue;

    try {
      const custPath = `tenants/${currentTenant}/customers/${custId}`;
      if (item.op === "set") {
        if (setFn) {
          await Promise.race([setFn(dbRef(custPath), item.data), timeoutP()]);
        } else if (updateFn) {
          await Promise.race([updateFn(dbRef(`tenants/${currentTenant}/customers`), { [custId]: item.data }), timeoutP()]);
        }
      } else if (item.op === "update" && updateFn) {
        await Promise.race([updateFn(dbRef(custPath), item.data), timeoutP()]);
      } else if (item.op === "loyalty") {
        const delta = parseFloat(item.delta || 0);
        if (transactionFn) {
          await Promise.race([
            transactionFn(dbRef(custPath), (curr) => {
              if (!curr) return curr;
              return {
                ...curr,
                loyaltyPoints: Math.max(0, Math.round((parseFloat(curr.loyaltyPoints || 0) + delta) * 100) / 100),
                lastLoyaltyAdjustment: item.lastLoyaltyAdjustment || curr.lastLoyaltyAdjustment || null
              };
            }),
            timeoutP()
          ]);
        } else if (updateFn && item.fallbackNewPoints !== undefined) {
          await Promise.race([
            updateFn(dbRef(custPath), {
              loyaltyPoints: item.fallbackNewPoints,
              lastLoyaltyAdjustment: item.lastLoyaltyAdjustment || null
            }),
            timeoutP()
          ]);
        }
      } else if (item.op === "delete" && removeFn) {
        await Promise.race([removeFn(dbRef(custPath)), timeoutP()]);
      }
      syncedCount++;
    } catch (err) {
      for (let r = idx; r < ops.length; r++) remaining.push(ops[r]);
      break;
    }
  }

  writePendingOfflineCustomers(remaining, currentTenant);
  persistCustomersLocalCache();
  return { synced: syncedCount, remaining: remaining.length };
}

function findDuplicatePhoneCustomer(cleanPhone, excludeCustomerId = null) {
  return Object.entries(erpState.customers || {}).find(([id, cust]) => {
    if (excludeCustomerId && id === excludeCustomerId) return false;
    return isSameCustomerPhone(cust?.phone, cleanPhone);
  }) || null;
}

export function getCustomerUnpaidCredit(customerId, customerPhone = "") {
  let unpaid = 0;
  Object.values(erpState.customerCredits || {}).forEach(c => {
    if (!c || c.status !== "Unpaid") return;
    const matchById = !!(customerId && c.customerId && c.customerId === customerId);
    const matchByPhone = !!(customerPhone && isSameCustomerPhone(c.customerPhone, customerPhone));
    if (matchById || matchByPhone) {
      unpaid += parseFloat(c.amount || 0);
    }
  });
  return Math.round(unpaid * 100) / 100;
}

// ==========================================================================
// 1. OPEN / CLOSE CUSTOMER MODAL
// ==========================================================================
export function openCustomerModal(mode = 'add', customerId = null, attachToPos = false, prefillQuery = "") {
  const dropdown = document.getElementById("posCustomerSearchResults");
  if (dropdown) {
    dropdown.classList.add("hidden");
    dropdown.innerHTML = "";
  }

  attachToPosOnSave = !!attachToPos;

  const modal = document.getElementById("customerModal");
  const form = document.getElementById("customerForm");
  if (form) form.reset();

  const editIdInput = document.getElementById("editCustomerId");
  if (editIdInput) editIdInput.value = "";

  const titleEl = document.getElementById("customerModalTitle");
  const nameIn = document.getElementById("custNameInput");
  const phoneIn = document.getElementById("custPhoneInput");
  const emailIn = document.getElementById("custEmailInput");
  const addrIn = document.getElementById("custAddressInput");
  const noteIn = document.getElementById("custNotesInput");

  if (mode === 'edit' && customerId && erpState.customers && erpState.customers[customerId]) {
    const cust = erpState.customers[customerId];
    if (titleEl) titleEl.innerText = "Edit Customer Details";
    if (editIdInput) editIdInput.value = customerId;

    if (nameIn) nameIn.value = cust.name || "";
    if (phoneIn) phoneIn.value = cust.phone || "";
    if (emailIn) emailIn.value = cust.email || "";
    if (addrIn) addrIn.value = cust.address || "";
    if (noteIn) noteIn.value = cust.notes || "";
  } else {
    if (titleEl) titleEl.innerText = attachToPos ? "Quick Register & Attach to Bill" : "Register New Customer";
    const cleanPrefill = String(prefillQuery || "").trim();
    if (cleanPrefill) {
      const digitsOnly = cleanPrefill.replace(/\D/g, "");
      if (digitsOnly.length >= 3 && digitsOnly.length >= cleanPrefill.replace(/\s+/g, "").length * 0.6) {
        if (phoneIn) phoneIn.value = cleanPrefill;
      } else {
        if (nameIn) nameIn.value = cleanPrefill;
      }
    }
  }

  modal?.classList.remove("hidden");
  setTimeout(() => {
    if (nameIn && !nameIn.value) nameIn.focus();
    else if (phoneIn && !phoneIn.value) phoneIn.focus();
    else nameIn?.focus();
  }, 50);
}

export function closeCustomerModal() {
  const modal = document.getElementById("customerModal");
  if (modal) modal.classList.add("hidden");
  const wasPosFlow = attachToPosOnSave;
  attachToPosOnSave = false;
  isSubmittingCustomer = false;

  setTimeout(() => {
    if (wasPosFlow) {
      const posSearch = document.getElementById("posSearchInput");
      if (posSearch && !posSearch.closest(".hidden")) posSearch.focus();
    }
  }, 60);
}

// ==========================================================================
// 2. SUBMIT / SAVE CUSTOMER RECORD (OFFLINE SAFE + DUPLICATE PHONE SHIELD)
// ==========================================================================
export async function handleCustomerSubmit(e) {
  if (e) e.preventDefault();

  if (isSubmittingCustomer) return;
  isSubmittingCustomer = true;

  const editId = document.getElementById("editCustomerId")?.value || "";
  const nameIn = document.getElementById("custNameInput");
  const phoneIn = document.getElementById("custPhoneInput");
  const emailIn = document.getElementById("custEmailInput");
  const addrIn = document.getElementById("custAddressInput");
  const noteIn = document.getElementById("custNotesInput");

  const name = nameIn?.value.trim() || "";
  const phone = phoneIn?.value.trim() || "";
  const email = emailIn?.value.trim() || "";
  const address = addrIn?.value.trim() || "";
  const notes = noteIn?.value.trim() || "";

  if (!name || !phone) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර පාරිභෝගිකයාගේ නම සහ දුරකථන අංකය ඇතුළත් කරන්න.", "warning", "fa-user-tag");
    if (!name && nameIn) nameIn.focus();
    else if (!phone && phoneIn) phoneIn.focus();
    isSubmittingCustomer = false;
    return;
  }

  const cleanPhone = normalizePhoneDigits(phone);
  if (cleanPhone.length < 7 || cleanPhone.length > 15) {
    showLiveToast("⚠️ වැරදි දුරකථන අංකයකි", "කරුණාකර අවම වශයෙන් ඉලක්කම් 7ක් සහිත නිවැරදි දුරකථන අංකයක් ඇතුළත් කරන්න.", "warning", "fa-phone-slash");
    if (phoneIn) {
      phoneIn.focus();
      phoneIn.select();
    }
    isSubmittingCustomer = false;
    return;
  }

  if (!isValidEmailFormat(email)) {
    showLiveToast("⚠️ වැරදි Email ලිපිනයකි", "කරුණාකර නිවැරදි Email ලිපිනයක් ඇතුළත් කරන්න.", "warning", "fa-envelope");
    if (emailIn) {
      emailIn.focus();
      emailIn.select();
    }
    isSubmittingCustomer = false;
    return;
  }

  const dupEntry = findDuplicatePhoneCustomer(cleanPhone, editId || null);
  if (dupEntry) {
    const [, dupCust] = dupEntry;
    showLiveToast(
      "⚠️ අංකය දැනටමත් ඇත!",
      `${cleanPhone} දුරකථන අංකය "${dupCust.name}" නමින් දැනටමත් ලියාපදිංචි කර ඇත.`,
      "warning",
      "fa-user-shield"
    );
    if (phoneIn) {
      phoneIn.focus();
      phoneIn.select();
    }
    isSubmittingCustomer = false;
    return;
  }

  const customerData = {
    name,
    phone: cleanPhone,
    email,
    address,
    notes,
    updatedAt: new Date().toISOString()
  };

  try {
    if (!currentTenant) {
      throw new Error("Tenant session active නොමැත.");
    }
    if (!erpState.customers) erpState.customers = {};

    const cloudReady = isCloudSyncReady();
    const shouldAttachToPos = attachToPosOnSave;

    if (editId) {
      if (erpState.customers[editId]) {
        Object.assign(erpState.customers[editId], customerData);
      }
      persistCustomersLocalCache();

      let cloudUpdated = false;
      if (cloudReady && dbRef && updateFn) {
        try {
          await Promise.race([
            updateFn(dbRef(`tenants/${currentTenant}/customers/${editId}`), customerData),
            new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 5000))
          ]);
          cloudUpdated = true;
        } catch (err) {
          cloudUpdated = false;
        }
      }

      if (!cloudUpdated) {
        enqueueOfflineCustomerOp({ op: "update", customerId: editId, data: customerData }, currentTenant);
      }

      if (window.refreshPosAttachedCustomerUI) window.refreshPosAttachedCustomerUI();
      if (activeProfileCustomerId === editId) refreshOpenCustomerProfileModal();

      showLiveToast(
        cloudUpdated ? "👤 Customer Updated" : "👤 Saved Offline (Will Auto-Sync)",
        `${name} ගේ විස්තර සාර්ථකව යාවත්කාලීන විය.`,
        cloudUpdated ? "success" : "info",
        "fa-user-check"
      );
    } else {
      const newKey = `cust_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const newRecord = {
        ...customerData,
        loyaltyPoints: 0,
        totalVisits: 0,
        totalSpend: 0,
        createdAt: new Date().toISOString()
      };

      erpState.customers[newKey] = newRecord;
      persistCustomersLocalCache();

      let cloudCreated = false;
      if (cloudReady && dbRef) {
        try {
          if (setFn) {
            await Promise.race([
              setFn(dbRef(`tenants/${currentTenant}/customers/${newKey}`), newRecord),
              new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 5000))
            ]);
            cloudCreated = true;
          } else if (updateFn) {
            await Promise.race([
              updateFn(dbRef(`tenants/${currentTenant}/customers`), { [newKey]: newRecord }),
              new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 5000))
            ]);
            cloudCreated = true;
          }
        } catch (err) {
          cloudCreated = false;
        }
      }

      if (!cloudCreated) {
        enqueueOfflineCustomerOp({ op: "set", customerId: newKey, data: newRecord }, currentTenant);
      }

      if (shouldAttachToPos) {
        selectCustomerForCurrentBill(newKey);
      }

      showLiveToast(
        cloudCreated ? "👤 Customer Registered" : "👤 Registered Offline (Will Auto-Sync)",
        `${name} සාර්ථකව ලියාපදිංචි කරන ලදී.`,
        cloudCreated ? "success" : "info",
        "fa-user-plus"
      );
    }

    closeCustomerModal();
    renderCustomersTable();
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "පාරිභෝගික විස්තර සේව් කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  } finally {
    isSubmittingCustomer = false;
  }
}

// ==========================================================================
// 3. DEBOUNCED INSTANT SEARCH & CRM KPI SUMMARY
// ==========================================================================
export function onCustomerSearchInput() {
  if (customerSearchDebounceTimer) clearTimeout(customerSearchDebounceTimer);
  customerSearchDebounceTimer = setTimeout(() => {
    currentCustomerDisplayLimit = 80;
    renderCustomersTable();
  }, 120);
}

function updateCustomerDirectorySummaryCards(allEntries) {
  let totalPoints = 0;
  let totalSpend = 0;

  allEntries.forEach(([, c]) => {
    totalPoints += Math.max(0, parseFloat(c.loyaltyPoints || 0));
    totalSpend += Math.max(0, parseFloat(c.totalSpend || 0));
  });

  let totalUnpaidCredit = 0;
  Object.values(erpState.customerCredits || {}).forEach(cr => {
    if (cr && cr.status === "Unpaid") {
      totalUnpaidCredit += parseFloat(cr.amount || 0);
    }
  });

  const countEl = document.getElementById("custStatTotalCount");
  const spendEl = document.getElementById("custStatTotalSpend");
  const pointsEl = document.getElementById("custStatTotalPoints");
  const creditEl = document.getElementById("custStatTotalCredit");

  if (countEl) countEl.innerText = `${allEntries.length}`;
  if (spendEl) spendEl.innerText = `Rs. ${totalSpend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (pointsEl) pointsEl.innerText = `${Math.round(totalPoints * 100) / 100} Pts`;
  if (creditEl) creditEl.innerText = `Rs. ${totalUnpaidCredit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ==========================================================================
// 4. HIGH-PERFORMANCE DOM-SLICED CUSTOMERS DIRECTORY TABLE
// ==========================================================================
export function renderCustomersTable() {
  const tbody = document.getElementById("customersTableBody");
  const badge = document.getElementById("customerCountBadge");
  const searchInput = document.getElementById("customerDirectorySearchInput");
  const query = (searchInput?.value || "").toLowerCase().trim();

  const allEntries = Object.entries(erpState.customers || {});
  updateCustomerDirectorySummaryCards(allEntries);

  if (!tbody) return;

  let list = allEntries;
  if (query) {
    list = list.filter(([, c]) => {
      const name = (c.name || "").toLowerCase();
      const phone = (c.phone || "").toLowerCase();
      const email = (c.email || "").toLowerCase();
      const address = (c.address || "").toLowerCase();
      const notes = (c.notes || "").toLowerCase();
      return name.includes(query) || phone.includes(query) || email.includes(query) || address.includes(query) || notes.includes(query);
    });
  }

  const totalMatchingCount = list.length;
  if (badge) badge.innerText = `${totalMatchingCount} Customers`;

  if (totalMatchingCount === 0) {
    if (query) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-10 text-gray-400">"${escapeHTML(query)}" සඳහා පාරිභෝගිකයින් හමු නොවීය...</td></tr>`;
    } else {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-10 text-gray-400">පාරිභෝගිකයින් තවම ලියාපදිංචි කර නැත... (+ Add Customer ඔබන්න)</td></tr>`;
    }
    return;
  }

  tbody.innerHTML = "";
  list.sort((a, b) => (parseFloat(b[1].loyaltyPoints || 0)) - (parseFloat(a[1].loyaltyPoints || 0)));

  const visibleSubset = list.slice(0, currentCustomerDisplayLimit);

  visibleSubset.forEach(([id, c]) => {
    const points = Math.max(0, Math.round(parseFloat(c.loyaltyPoints || 0) * 100) / 100);
    const visits = Math.max(0, parseInt(c.totalVisits || 0, 10));
    const spend = Math.max(0, parseFloat(c.totalSpend || 0));
    const unpaidCredit = getCustomerUnpaidCredit(id, c.phone);
    const lastVisitTxt = c.lastVisit ? new Date(c.lastVisit).toLocaleDateString() : "No Visits";

    const tr = document.createElement("tr");
    tr.className = "hover:bg-gray-50 border-b border-gray-100";
    tr.innerHTML = `
      <td class="p-3.5">
        <button type="button" onclick="openCustomerProfileModal('${id}')" class="font-extrabold text-gray-900 hover:text-blue-700 text-left block cursor-pointer">${escapeHTML(c.name)}</button>
        <span class="text-[10px] text-gray-400 font-semibold">${escapeHTML(c.address || c.email || 'No Address')}</span>
      </td>
      <td class="p-3.5 font-mono font-bold text-blue-600">${escapeHTML(c.phone || '-')}</td>
      <td class="p-3.5 text-center">
        <span class="font-bold text-gray-800 block">${visits} Visits</span>
        <span class="text-[9.5px] text-gray-400 font-semibold">${escapeHTML(lastVisitTxt)}</span>
      </td>
      <td class="p-3.5 font-bold text-gray-900">Rs. ${spend.toFixed(2)}</td>
      <td class="p-3.5">
        ${unpaidCredit > 0
          ? `<span class="px-2.5 py-1 rounded-full text-[11px] font-black bg-red-100 text-red-700 border border-red-200">Rs. ${unpaidCredit.toFixed(2)}</span>`
          : `<span class="text-[11px] font-bold text-gray-400">Rs. 0.00</span>`}
      </td>
      <td class="p-3.5">
        <span class="px-3 py-1 rounded-full text-xs font-black ${
          points > 100 ? 'bg-purple-100 text-purple-800 border border-purple-300' : 'bg-gray-100 text-gray-800'
        }">
          ⭐ ${points} Pts
        </span>
      </td>
      <td class="p-3.5 text-gray-500 text-[11px] truncate max-w-[160px]">${escapeHTML(c.notes || '-')}</td>
      <td class="p-3.5 text-right space-x-1 whitespace-nowrap">
        <button type="button" onclick="openCustomerProfileModal('${id}')" title="Customer History & Profile" class="bg-blue-50 text-blue-700 hover:bg-blue-600 hover:text-white border border-blue-200 px-2 py-1 rounded-lg text-xs font-bold transition cursor-pointer">
          <i class="fa-solid fa-eye mr-0.5"></i> History
        </button>
        <button type="button" onclick="openLoyaltyAdjustModal('${id}')" title="Adjust Points" class="bg-purple-50 text-purple-700 hover:bg-purple-600 hover:text-white border border-purple-200 px-2 py-1 rounded-lg text-xs font-bold transition cursor-pointer">
          <i class="fa-solid fa-star-half-stroke mr-0.5"></i> Points
        </button>
        <button type="button" onclick="openCustomerModal('edit', '${id}')" title="Edit Customer" class="text-blue-600 hover:text-blue-800 p-1 cursor-pointer"><i class="fa-solid fa-pen"></i></button>
        <button type="button" onclick="deleteCustomer('${id}')" title="Delete Customer" class="text-red-500 hover:text-red-700 p-1 cursor-pointer"><i class="fa-solid fa-trash"></i></button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  if (totalMatchingCount > currentCustomerDisplayLimit) {
    const loadMoreRow = document.createElement("tr");
    loadMoreRow.innerHTML = `
      <td colspan="8" class="text-center py-4 bg-gray-50 border-t border-gray-200">
        <button type="button" onclick="loadMoreCustomersUI()" class="px-5 py-2 bg-white hover:bg-blue-50 border border-blue-300 text-blue-700 font-bold text-xs rounded-xl shadow-xs transition cursor-pointer">
          <i class="fa-solid fa-circle-chevron-down mr-1"></i> තවත් පාරිභෝගිකයින් පෙන්වන්න (+80 Load More - Remaining: ${totalMatchingCount - currentCustomerDisplayLimit})
        </button>
      </td>
    `;
    tbody.appendChild(loadMoreRow);
  }
}

export function loadMoreCustomersUI() {
  currentCustomerDisplayLimit += 80;
  renderCustomersTable();
}

// ==========================================================================
// 5. DELETE CUSTOMER RECORD (OFFLINE SAFE)
// ==========================================================================
export async function deleteCustomer(id) {
  if (window.requireManagerPinOrPermission && !(await window.requireManagerPinOrPermission("customers", "Customer වාර්තාව මකා දැමීම"))) return;
  const cust = erpState.customers?.[id];
  if (!cust) return;

  const unpaid = getCustomerUnpaidCredit(id, cust.phone);
  const warnText = unpaid > 0
    ? `⚠️ මෙම පාරිභෝගිකයාට නොපියවූ ණය මුදලක් (Rs. ${unpaid.toFixed(2)}) ඇත!\n\nඑසේ තිබියදීත් "${cust.name}" ඉවත් කිරීමට අවශ්‍යද?`
    : `"${cust.name}" පාරිභෝගිකයා ඉවත් කිරීමට අවශ්‍යද?`;

  if (!confirm(warnText)) return;

  delete erpState.customers[id];
  persistCustomersLocalCache();
  renderCustomersTable();
  if (window.refreshPosAttachedCustomerUI) window.refreshPosAttachedCustomerUI();
  if (activeProfileCustomerId === id) closeCustomerProfileModal();

  let cloudDeleted = false;
  if (isCloudSyncReady() && dbRef && removeFn && currentTenant) {
    try {
      await Promise.race([
        removeFn(dbRef(`tenants/${currentTenant}/customers/${id}`)),
        new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 5000))
      ]);
      cloudDeleted = true;
    } catch (e) {
      cloudDeleted = false;
    }
  }

  if (!cloudDeleted && currentTenant) {
    enqueueOfflineCustomerOp({ op: "delete", customerId: id }, currentTenant);
  }

  showLiveToast("🗑️ Customer Removed", `${cust.name} සාර්ථකව ඉවත් කරන ලදී.`, "warning", "fa-trash");
}

// ==========================================================================
// 6. LOYALTY MANUAL ADJUSTMENT MODAL (OFFLINE SAFE)
// ==========================================================================
let currentAdjustCustomerId = null;

export function openLoyaltyAdjustModal(customerId) {
  currentAdjustCustomerId = customerId;
  const cust = erpState.customers?.[customerId];
  if (!cust) return;

  const nameEl = document.getElementById("loyaltyAdjustCustName");
  const currentPtsEl = document.getElementById("loyaltyAdjustCurrentPts");
  const ptsIn = document.getElementById("loyaltyAdjustPtsInput");
  const reasonIn = document.getElementById("loyaltyAdjustReasonInput");

  if (nameEl) nameEl.innerText = `${cust.name} (${cust.phone})`;
  if (currentPtsEl) currentPtsEl.innerText = `${cust.loyaltyPoints || 0} Points`;
  if (ptsIn) ptsIn.value = "";
  if (reasonIn) reasonIn.value = "";

  document.getElementById("loyaltyAdjustModal")?.classList.remove("hidden");
  setTimeout(() => ptsIn?.focus(), 50);
}

export function closeLoyaltyAdjustModal() {
  document.getElementById("loyaltyAdjustModal")?.classList.add("hidden");
  currentAdjustCustomerId = null;
}

export async function submitLoyaltyAdjustment(e) {
  if (e) e.preventDefault();
  if (!currentAdjustCustomerId) return;

  const cust = erpState.customers?.[currentAdjustCustomerId];
  if (!cust) return;

  const ptsIn = document.getElementById("loyaltyAdjustPtsInput");
  const reasonIn = document.getElementById("loyaltyAdjustReasonInput");
  const pointsDelta = parseFloat(ptsIn?.value || 0);
  const reason = reasonIn?.value.trim() || "Manual Adjustment";

  if (pointsDelta === 0 || isNaN(pointsDelta)) {
    showLiveToast("⚠️ Points අගය", "කරුණාකර වෙනස් කරන Points අගය ඇතුළත් කරන්න.", "warning", "fa-star");
    if (ptsIn) {
      ptsIn.focus();
      ptsIn.select();
    }
    return;
  }

  try {
    const newPoints = Math.max(0, Math.round((parseFloat(cust.loyaltyPoints || 0) + pointsDelta) * 100) / 100);
    const adjMeta = {
      delta: pointsDelta,
      reason: reason,
      date: new Date().toISOString()
    };

    cust.loyaltyPoints = newPoints;
    cust.lastLoyaltyAdjustment = adjMeta;
    persistCustomersLocalCache();

    let cloudSynced = false;
    if (isCloudSyncReady() && dbRef && currentTenant) {
      try {
        if (transactionFn) {
          await Promise.race([
            transactionFn(dbRef(`tenants/${currentTenant}/customers/${currentAdjustCustomerId}`), (curr) => {
              if (!curr) return curr;
              return {
                ...curr,
                loyaltyPoints: Math.max(0, Math.round((parseFloat(curr.loyaltyPoints || 0) + pointsDelta) * 100) / 100),
                lastLoyaltyAdjustment: adjMeta
              };
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 5000))
          ]);
          cloudSynced = true;
        } else if (updateFn) {
          await Promise.race([
            updateFn(dbRef(`tenants/${currentTenant}/customers/${currentAdjustCustomerId}`), {
              loyaltyPoints: newPoints,
              lastLoyaltyAdjustment: adjMeta
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 5000))
          ]);
          cloudSynced = true;
        }
      } catch (err) {
        cloudSynced = false;
      }
    }

    if (!cloudSynced && currentTenant) {
      enqueueOfflineCustomerOp({
        op: "loyalty",
        customerId: currentAdjustCustomerId,
        delta: pointsDelta,
        fallbackNewPoints: newPoints,
        lastLoyaltyAdjustment: adjMeta
      }, currentTenant);
    }

    if (window.refreshPosAttachedCustomerUI) window.refreshPosAttachedCustomerUI();
    if (activeProfileCustomerId === currentAdjustCustomerId) refreshOpenCustomerProfileModal();

    showLiveToast(
      cloudSynced ? "⭐ Loyalty Updated" : "⭐ Loyalty Updated Offline",
      `Points අගය සාර්ථකව යාවත්කාලීන විය. (New Balance: ${newPoints})`,
      cloudSynced ? "success" : "info",
      "fa-star"
    );

    closeLoyaltyAdjustModal();
    renderCustomersTable();
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "Points යාවත්කාලීන කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

// ==========================================================================
// 7. CUSTOMER 360° PROFILE, PURCHASE HISTORY & CREDIT LEDGER MODAL
// ==========================================================================
function getCustomerInvoicesList(customerId, customerPhone) {
  return Object.entries(erpState.invoices || {})
    .filter(([, inv]) => {
      if (!inv) return false;
      if (inv.customerId && inv.customerId === customerId) return true;
      if (customerPhone && isSameCustomerPhone(inv.customerPhone || inv.payment?.customerPhone, customerPhone)) return true;
      return false;
    })
    .sort((a, b) => new Date(b[1].createdAt || 0).getTime() - new Date(a[1].createdAt || 0).getTime());
}

function getCustomerCreditsList(customerId, customerPhone) {
  return Object.entries(erpState.customerCredits || {})
    .filter(([, c]) => {
      if (!c) return false;
      if (c.customerId && c.customerId === customerId) return true;
      if (customerPhone && isSameCustomerPhone(c.customerPhone, customerPhone)) return true;
      return false;
    })
    .sort((a, b) => {
      if (a[1].status === "Unpaid" && b[1].status !== "Unpaid") return -1;
      if (b[1].status === "Unpaid" && a[1].status !== "Unpaid") return 1;
      return new Date(b[1].createdAt || 0).getTime() - new Date(a[1].createdAt || 0).getTime();
    });
}

export function openCustomerProfileModal(customerId) {
  const cust = erpState.customers?.[customerId];
  if (!cust) return;
  activeProfileCustomerId = customerId;

  const modal = document.getElementById("customerProfileModal");
  if (!modal) return;

  const nameEl = document.getElementById("profCustName");
  const metaEl = document.getElementById("profCustMeta");
  const notesEl = document.getElementById("profCustNotes");
  const visitsEl = document.getElementById("profCustVisits");
  const spendEl = document.getElementById("profCustSpend");
  const ptsEl = document.getElementById("profCustPoints");
  const credEl = document.getElementById("profCustCredit");

  const unpaidCredit = getCustomerUnpaidCredit(customerId, cust.phone);

  if (nameEl) nameEl.innerText = cust.name || "Customer";
  if (metaEl) {
    const parts = [cust.phone || "-"];
    if (cust.email) parts.push(cust.email);
    if (cust.address) parts.push(cust.address);
    metaEl.innerText = parts.join("  •  ");
  }
  if (notesEl) {
    notesEl.innerText = cust.notes ? `📝 Notes: ${cust.notes}` : "විශේෂ සටහන් ඇතුළත් කර නැත.";
  }

  if (visitsEl) visitsEl.innerText = `${parseInt(cust.totalVisits || 0, 10)}`;
  if (spendEl) spendEl.innerText = `Rs. ${parseFloat(cust.totalSpend || 0).toFixed(2)}`;
  if (ptsEl) ptsEl.innerText = `${Math.round(parseFloat(cust.loyaltyPoints || 0) * 100) / 100} Pts`;
  if (credEl) credEl.innerText = `Rs. ${unpaidCredit.toFixed(2)}`;

  // Quick action buttons inside profile
  const btnEdit = document.getElementById("profBtnEditCustomer");
  const btnPts = document.getElementById("profBtnAdjustPoints");
  const btnLinkPos = document.getElementById("profBtnLinkToPos");
  if (btnEdit) btnEdit.onclick = () => { closeCustomerProfileModal(); openCustomerModal('edit', customerId); };
  if (btnPts) btnPts.onclick = () => { openLoyaltyAdjustModal(customerId); };
  if (btnLinkPos) btnLinkPos.onclick = () => {
    selectCustomerForCurrentBill(customerId);
    closeCustomerProfileModal();
    if (window.switchView) window.switchView("pos");
  };

  // Invoices History
  const invTbody = document.getElementById("profInvoicesTableBody");
  const invList = getCustomerInvoicesList(customerId, cust.phone);
  if (invTbody) {
    if (invList.length === 0) {
      invTbody.innerHTML = `<tr><td colspan="6" class="text-center py-6 text-gray-400">මෙම පාරිභෝගිකයාගේ බිල්පත් ඉතිහාසයක් තවම නොමැත.</td></tr>`;
    } else {
      invTbody.innerHTML = invList.slice(0, 50).map(([invId, inv]) => {
        const isVoided = inv.status === "Voided";
        const payM = (inv.payment?.method || "cash").toUpperCase();
        const dtStr = inv.createdAt ? new Date(inv.createdAt).toLocaleString() : (inv.date || "-");
        const earned = parseFloat(inv.loyaltyPointsEarned || 0);
        const redeemed = parseFloat(inv.loyaltyPointsRedeemed || 0);
        const ptsTxt = (earned > 0 || redeemed > 0)
          ? `${earned > 0 ? `+${earned}` : ""}${earned > 0 && redeemed > 0 ? " / " : ""}${redeemed > 0 ? `-${redeemed}` : ""} Pts`
          : "-";

        return `
          <tr class="border-b border-gray-100 ${isVoided ? 'bg-red-50/40 opacity-60' : 'hover:bg-gray-50'}">
            <td class="p-2.5 font-mono font-bold text-blue-700">${escapeHTML(inv.invoiceNumber || "-")}</td>
            <td class="p-2.5 text-gray-500 text-[11px]">${escapeHTML(dtStr)}</td>
            <td class="p-2.5"><span class="px-2 py-0.5 rounded bg-gray-100 text-gray-700 text-[10px] font-bold">${escapeHTML(payM)}</span></td>
            <td class="p-2.5 text-[11px] font-bold text-purple-700">${escapeHTML(ptsTxt)}</td>
            <td class="p-2.5 font-black ${isVoided ? 'line-through text-gray-400' : 'text-gray-900'}">Rs. ${parseFloat(inv.netTotal || 0).toFixed(2)} ${isVoided ? '<span class="text-[9px] text-red-600 font-bold ml-1">VOID</span>' : ''}</td>
            <td class="p-2.5 text-right space-x-1 whitespace-nowrap">
              <button type="button" onclick="reprintInvoice('${invId}')" title="Reprint Receipt" class="bg-gray-100 hover:bg-gray-200 text-gray-700 px-2 py-1 rounded text-[10px] font-bold cursor-pointer"><i class="fa-solid fa-print"></i></button>
              <button type="button" onclick="shareWhatsAppInvoice('${invId}')" title="Send WhatsApp" class="bg-green-100 hover:bg-green-200 text-green-700 px-2 py-1 rounded text-[10px] font-bold cursor-pointer"><i class="fa-brands fa-whatsapp"></i></button>
            </td>
          </tr>
        `;
      }).join("");
    }
  }

  // Credit History
  const credTbody = document.getElementById("profCreditsTableBody");
  const credList = getCustomerCreditsList(customerId, cust.phone);
  if (credTbody) {
    if (credList.length === 0) {
      credTbody.innerHTML = `<tr><td colspan="5" class="text-center py-6 text-gray-400">ණය බිල්පත් වාර්තා කිසිවක් නොමැත.</td></tr>`;
    } else {
      credTbody.innerHTML = credList.map(([cId, c]) => {
        const isUnpaid = c.status === "Unpaid";
        const isVoid = c.status === "Voided";
        return `
          <tr class="border-b border-gray-100 ${isVoid ? 'opacity-60' : 'hover:bg-gray-50'}">
            <td class="p-2.5 font-mono font-bold text-blue-700">${escapeHTML(c.invoiceNumber || "-")}</td>
            <td class="p-2.5 text-gray-500 text-[11px]">${escapeHTML(c.date || (c.createdAt ? new Date(c.createdAt).toLocaleDateString() : "-"))}</td>
            <td class="p-2.5 font-black ${isVoid ? 'line-through text-gray-400' : isUnpaid ? 'text-red-600' : 'text-green-700'}">Rs. ${parseFloat(c.amount || 0).toFixed(2)}</td>
            <td class="p-2.5">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isVoid ? 'bg-gray-200 text-gray-600' : isUnpaid ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}">${escapeHTML(c.status || "Unpaid")}</span>
            </td>
            <td class="p-2.5 text-right">
              ${isUnpaid ? `<button type="button" onclick="settleCustomerCredit('${cId}')" class="bg-green-600 hover:bg-green-700 text-white px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer">Settle Credit</button>` : `<span class="text-[10px] font-bold text-gray-400">${isVoid ? 'Voided' : 'Settled'}</span>`}
            </td>
          </tr>
        `;
      }).join("");
    }
  }

  modal.classList.remove("hidden");
}

export function refreshOpenCustomerProfileModal() {
  if (!activeProfileCustomerId) return;
  const modal = document.getElementById("customerProfileModal");
  if (!modal || modal.classList.contains("hidden")) return;
  if (!erpState.customers?.[activeProfileCustomerId]) {
    closeCustomerProfileModal();
    return;
  }
  openCustomerProfileModal(activeProfileCustomerId);
}

export function closeCustomerProfileModal() {
  document.getElementById("customerProfileModal")?.classList.add("hidden");
  activeProfileCustomerId = null;
}

export function exportCustomerStatementPDF() {
  if (!activeProfileCustomerId) return;
  const cust = erpState.customers?.[activeProfileCustomerId];
  if (!cust) return;

  const invList = getCustomerInvoicesList(activeProfileCustomerId, cust.phone);
  const unpaidCredit = getCustomerUnpaidCredit(activeProfileCustomerId, cust.phone);

  const rows = invList.map(([, inv]) => [
    inv.invoiceNumber + (inv.status === "Voided" ? " (VOID)" : ""),
    inv.date || (inv.createdAt ? new Date(inv.createdAt).toLocaleDateString() : "-"),
    (inv.payment?.method || "cash").toUpperCase(),
    `+${inv.loyaltyPointsEarned || 0} / -${inv.loyaltyPointsRedeemed || 0}`,
    parseFloat(inv.netTotal || 0).toFixed(2)
  ]);

  generateReportPDF({
    reportTitle: `Customer Statement: ${cust.name}`,
    subtitle: `Phone: ${cust.phone || '-'} | Generated: ${new Date().toLocaleDateString()}`,
    orientation: "portrait",
    summaryCards: [
      { label: "Total Visits", value: `${cust.totalVisits || 0}` },
      { label: "Cumulative Spend", value: `Rs. ${parseFloat(cust.totalSpend || 0).toFixed(2)}`, color: "#2563eb" },
      { label: "Loyalty Points", value: `${cust.loyaltyPoints || 0} Pts`, color: "#7c3aed" },
      { label: "Unpaid Credit", value: `Rs. ${unpaidCredit.toFixed(2)}`, color: "#dc2626" }
    ],
    columns: [
      { label: "Invoice #", bold: true },
      { label: "Date" },
      { label: "Payment" },
      { label: "Loyalty (+/-)" },
      { label: "Net Total (Rs.)", align: "right", bold: true }
    ],
    rows: rows.length > 0 ? rows : [["-", "-", "-", "-", "0.00"]]
  });
}

// ==========================================================================
// 8. POS CUSTOMER SELECTION & ATTACHMENT
// ==========================================================================
export function onPosCustomerSearch(input) {
  if (window.isCurrentBillLocked && window.isCurrentBillLocked()) {
    if (input) input.value = "";
    return;
  }
  const rawQuery = input?.value || "";
  const query = rawQuery.toLowerCase().trim();
  const dropdown = document.getElementById("posCustomerSearchResults");
  if (!dropdown) return;

  if (!query) {
    dropdown.classList.add("hidden");
    dropdown.innerHTML = "";
    return;
  }

  const list = Object.entries(erpState.customers || {}).filter(([, c]) => {
    const name = (c.name || "").toLowerCase();
    const phone = (c.phone || "").toLowerCase();
    return name.includes(query) || phone.includes(query);
  });

  if (list.length === 0) {
    dropdown.innerHTML = `
      <div class="p-2.5 text-center text-gray-400 text-xs font-bold">
        පාරිභෝගිකයා හමු නොවීය.
        <button type="button" id="posQuickRegisterCustBtn" class="text-blue-600 underline block mx-auto mt-1 cursor-pointer">+ Register New Customer</button>
      </div>
    `;
    const regBtn = document.getElementById("posQuickRegisterCustBtn");
    if (regBtn) {
      regBtn.onclick = () => openCustomerModal('add', null, true, rawQuery.trim());
    }
    dropdown.classList.remove("hidden");
    return;
  }

  dropdown.innerHTML = list.slice(0, 6).map(([id, c]) => {
    const unpaid = getCustomerUnpaidCredit(id, c.phone);
    return `
      <div onclick="selectCustomerForCurrentBill('${id}')" class="p-2 hover:bg-blue-50 border-b border-gray-100 cursor-pointer flex justify-between items-center transition select-none">
        <div>
          <span class="font-extrabold text-xs text-gray-900 block">${escapeHTML(c.name)}</span>
          <span class="text-[10px] text-gray-500 font-mono">${escapeHTML(c.phone)}${unpaid > 0 ? ` <span class="text-red-600 font-bold">• ණය Rs.${unpaid.toFixed(0)}</span>` : ''}</span>
        </div>
        <span class="text-[10px] font-black bg-purple-100 text-purple-800 px-2 py-0.5 rounded-full">⭐ ${c.loyaltyPoints || 0} Pts</span>
      </div>
    `;
  }).join("");
  dropdown.classList.remove("hidden");
}

export function selectCustomerForCurrentBill(customerId) {
  if (window.isCurrentBillLocked && window.isCurrentBillLocked()) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Customer වෙනස් කළ නොහැක.", "warning", "fa-lock");
    return;
  }
  const cust = erpState.customers?.[customerId];
  const dropdown = document.getElementById("posCustomerSearchResults");
  if (dropdown) {
    dropdown.classList.add("hidden");
    dropdown.innerHTML = "";
  }

  const searchInput = document.getElementById("posCustomerSearchInput");
  const badgeContainer = document.getElementById("posSelectedCustomerBadge");
  const nameLabel = document.getElementById("posSelectedCustomerName");
  const pointsBadge = document.getElementById("posSelectedCustomerPoints");
  const hiddenId = document.getElementById("posAttachedCustomerId");
  const redeemBox = document.getElementById("posLoyaltyRedeemBox");
  const redeemInput = document.getElementById("cartLoyaltyRedeemInput");

  if (!cust) return;

  const loyaltyEnabled = erpState.settings?.loyaltyEnabled !== false;
  if (searchInput) searchInput.value = "";
  if (hiddenId) hiddenId.value = customerId;
  if (nameLabel) nameLabel.innerText = `${cust.name} (${cust.phone})`;
  if (pointsBadge) pointsBadge.innerText = `⭐ ${cust.loyaltyPoints || 0} Points Available`;
  if (badgeContainer) badgeContainer.classList.remove("hidden");
  if (redeemBox) {
    if (loyaltyEnabled) redeemBox.classList.remove("hidden");
    else redeemBox.classList.add("hidden");
  }
  if (redeemInput) {
    redeemInput.value = "";
    redeemInput.max = cust.loyaltyPoints || 0;
  }

  const creditNameIn = document.getElementById("creditCustomerName");
  const creditPhoneIn = document.getElementById("creditCustomerPhone");
  if (creditNameIn) creditNameIn.value = cust.name || "";
  if (creditPhoneIn) creditPhoneIn.value = cust.phone || "";

  const customerLinkData = {
    customerId: customerId,
    customerName: cust.name,
    customerPhone: cust.phone,
    loyaltyPointsAvailable: cust.loyaltyPoints || 0,
    loyaltyPointsRedeemed: 0
  };

  if (window.persistActiveBillToCloud) {
    window.persistActiveBillToCloud(customerLinkData);
  }

  if (window.recalculateCartTotalsUI) {
    window.recalculateCartTotalsUI();
  }

  showLiveToast("👤 Customer Linked", `${cust.name} (${cust.loyaltyPoints || 0} Pts) මෙම බිලට සම්බන්ධ කරන ලදී.`, "info", "fa-user-check");
}

export function removeCustomerFromCurrentBill() {
  if (window.isCurrentBillLocked && window.isCurrentBillLocked()) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Customer ඉවත් කළ නොහැක.", "warning", "fa-lock");
    return;
  }
  const badgeContainer = document.getElementById("posSelectedCustomerBadge");
  const hiddenId = document.getElementById("posAttachedCustomerId");
  const redeemBox = document.getElementById("posLoyaltyRedeemBox");
  const redeemInput = document.getElementById("cartLoyaltyRedeemInput");
  const creditNameIn = document.getElementById("creditCustomerName");
  const creditPhoneIn = document.getElementById("creditCustomerPhone");

  if (badgeContainer) badgeContainer.classList.add("hidden");
  if (redeemBox) redeemBox.classList.add("hidden");
  if (hiddenId) hiddenId.value = "";
  if (redeemInput) redeemInput.value = "";
  if (creditNameIn) creditNameIn.value = "";
  if (creditPhoneIn) creditPhoneIn.value = "";

  if (window.persistActiveBillToCloud) {
    window.persistActiveBillToCloud({
      customerId: "",
      customerName: "",
      customerPhone: "",
      loyaltyPointsAvailable: 0,
      loyaltyPointsRedeemed: 0
    });
  }

  if (window.recalculateCartTotalsUI) {
    window.recalculateCartTotalsUI();
  }

  showLiveToast("👤 Customer Unlinked", "පාරිභෝගිකයා බිලෙන් ඉවත් කරන ලදී.", "info", "fa-user-minus");
}

// 📄 9. EXPORT CUSTOMERS DIRECTORY TO VECTOR A4 PDF
export function exportCustomersToPDF() {
  const entries = Object.entries(erpState.customers || {});
  if (entries.length === 0) {
    showLiveToast("ℹ️ Export Notice", "Export කිරීමට පාරිභෝගික දත්ත නොමැත.", "info", "fa-circle-info");
    return;
  }

  entries.sort((a, b) => (parseFloat(b[1].loyaltyPoints || 0)) - (parseFloat(a[1].loyaltyPoints || 0)));

  let totalPoints = 0;
  let totalSpend = 0;
  let totalCredit = 0;
  const rows = entries.map(([id, c]) => {
    const pts = parseFloat(c.loyaltyPoints || 0);
    const sp = parseFloat(c.totalSpend || 0);
    const cr = getCustomerUnpaidCredit(id, c.phone);
    totalPoints += pts;
    totalSpend += sp;
    totalCredit += cr;
    return [
      c.name || "-",
      c.phone || "-",
      c.address || "-",
      c.totalVisits || 0,
      sp.toFixed(2),
      cr.toFixed(2),
      pts,
      c.notes || "-"
    ];
  });

  generateReportPDF({
    reportTitle: "Customer Directory, Credit & Loyalty Rewards Report",
    subtitle: `Registered Customer Base | Generated: ${new Date().toLocaleDateString()}`,
    orientation: "landscape",
    summaryCards: [
      { label: "Total Members", value: `${entries.length} Customers` },
      { label: "Cumulative Spend", value: `Rs. ${totalSpend.toFixed(2)}`, color: "#2563eb" },
      { label: "Active Loyalty Points", value: `${Math.round(totalPoints * 100) / 100} Points`, color: "#7c3aed" },
      { label: "Unpaid Customer Credit", value: `Rs. ${totalCredit.toFixed(2)}`, color: "#dc2626" }
    ],
    columns: [
      { label: "Customer Name", bold: true },
      { label: "Mobile Phone" },
      { label: "Address / Area" },
      { label: "Visits", align: "center" },
      { label: "Total Spent (Rs.)", align: "right", bold: true },
      { label: "Unpaid Credit (Rs.)", align: "right", bold: true },
      { label: "Points", align: "center", bold: true },
      { label: "Notes" }
    ],
    rows: rows
  });
}

// 📊 9.1 EXPORT CUSTOMERS DIRECTORY TO CSV
export function exportCustomersToCSV() {
  const entries = Object.entries(erpState.customers || {});
  if (entries.length === 0) {
    showLiveToast("ℹ️ Export Notice", "Export කිරීමට පාරිභෝගික දත්ත නොමැත.", "info", "fa-circle-info");
    return;
  }

  let csv = "Customer Name,Phone Number,Email,Address,Total Visits,Total Spent (Rs.),Unpaid Credit (Rs.),Loyalty Points,Last Visit,Notes\n";
  entries.forEach(([id, c]) => {
    const cr = getCustomerUnpaidCredit(id, c.phone);
    csv += `"${(c.name || '').replace(/"/g, '""')}","${c.phone || ''}","${c.email || ''}","${(c.address || '').replace(/"/g, '""')}","${c.totalVisits || 0}","${parseFloat(c.totalSpend || 0).toFixed(2)}","${cr.toFixed(2)}","${c.loyaltyPoints || 0}","${c.lastVisit ? new Date(c.lastVisit).toLocaleDateString() : '-'}","${(c.notes || '').replace(/"/g, '""')}"\n`;
  });

  downloadCSVFile(csv, `Customer_Directory_${getLocalDateString()}.csv`);
}

// Global Click Handler
document.addEventListener("click", (e) => {
  const searchInput = document.getElementById("posCustomerSearchInput");
  const dropdown = document.getElementById("posCustomerSearchResults");
  if (dropdown && !dropdown.classList.contains("hidden")) {
    if (!dropdown.contains(e.target) && e.target !== searchInput) {
      dropdown.classList.add("hidden");
    }
  }
});

// Global Window Exports
window.openCustomerModal = openCustomerModal;
window.closeCustomerModal = closeCustomerModal;
window.handleCustomerSubmit = handleCustomerSubmit;
window.onCustomerSearchInput = onCustomerSearchInput;
window.renderCustomersTable = renderCustomersTable;
window.loadMoreCustomersUI = loadMoreCustomersUI;
window.deleteCustomer = deleteCustomer;
window.openLoyaltyAdjustModal = openLoyaltyAdjustModal;
window.closeLoyaltyAdjustModal = closeLoyaltyAdjustModal;
window.submitLoyaltyAdjustment = submitLoyaltyAdjustment;
window.openCustomerProfileModal = openCustomerProfileModal;
window.refreshOpenCustomerProfileModal = refreshOpenCustomerProfileModal;
window.closeCustomerProfileModal = closeCustomerProfileModal;
window.exportCustomerStatementPDF = exportCustomerStatementPDF;
window.onPosCustomerSearch = onPosCustomerSearch;
window.selectCustomerForCurrentBill = selectCustomerForCurrentBill;
window.removeCustomerFromCurrentBill = removeCustomerFromCurrentBill;
window.exportCustomersToCSV = exportCustomersToCSV;
window.exportCustomersToPDF = exportCustomersToPDF;