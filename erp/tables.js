// ==========================================================================
// MODULE 04: TABLE & FLOOR PLAN MANAGEMENT ENGINE (100% UNFREEZE & REAL-TIME)
// 🎨 ARCHITECTURAL RESTAURANT FLOOR PLAN ENGINE (EXACT CLIENT PHOTO REPLICA)
// 100% COMPATIBLE WITH EXISTING POS, BILLING & REALTIME FIREBASE LOGIC
// 🔴 100% REAL-TIME OCCUPIED RED HIGHLIGHT + TOUCH SCREEN & MOUSE EDIT ENGINE
// 🔒 DYNAMIC TABLE ORDER MODE ACTIVATION & ALL 36 TABLES INCLUDED
// 🛡️ REPAIRED: SAFE TABLE MERGE (NOTE CONCATENATION + GUEST BILL LOCK GUARD)
// 🛡️ REPAIRED: AREA FILTER POINTER-LOCK (NO ACCIDENTAL TAP ON DIMMED TABLES)
// ==========================================================================

import { erpState, currentTenant, currentAreaFilter, setCurrentAreaFilter, setActiveBillId } from './state.js';
import { showLiveToast, escapeHTML, normalizeTableKey, isSameTable } from './utils.js';

let dbRef = null;
let pushFn = null;
let updateFn = null;
let removeFn = null;
let setFn = null;
let switchViewFn = null;
let renderBillTabsFn = null;
let syncActiveBillFn = null;

// Interaction Mode: 'order' (Default: Opens POS) | 'edit' (Opens Edit Modal)
export let currentFloorPlanMode = "order";
export let floorPlanViewMode = "cards";

export function setFloorPlanViewMode() {
  floorPlanViewMode = "cards";
  renderTablesFloorGrid();
}

export function initTablesContext(dbRefInst, pushM, updateM, removeM, setM, switchV, renderTabs, syncBill) {
  dbRef = dbRefInst;
  pushFn = pushM;
  updateFn = updateM;
  removeFn = removeM;
  setFn = setM;
  switchViewFn = switchV;
  renderBillTabsFn = renderTabs;
  syncActiveBillFn = syncBill;
}

// 🛡️ SAFE TABLE KEY HELPER ("01"/"Table 01" match, "VIP-1" stays separate)
function extractTableNum(val) {
  return normalizeTableKey(val);
}

// ==========================================================================
// 1. FLOOR AREAS MANAGEMENT
// ==========================================================================

export function openAreaModal() {
  document.getElementById("areaModal")?.classList.remove("hidden");
  setTimeout(() => document.getElementById("newAreaName")?.focus(), 50);
}

export function closeAreaModal() {
  document.getElementById("areaModal")?.classList.add("hidden");
}

export async function handleAddAreaSubmit(e) {
  e.preventDefault();
  const nameInput = document.getElementById("newAreaName");
  const areaName = nameInput?.value.trim();
  
  if (!areaName) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර Area නම ඇතුළත් කරන්න.", "warning", "fa-layer-group");
    if (nameInput) nameInput.focus();
    return;
  }
  
  const tempAreaId = "area_" + Date.now();
  if (!erpState.areas) erpState.areas = {};
  erpState.areas[tempAreaId] = { name: areaName };
  
  renderAreaListModalUI();
  renderAreaFiltersUI();
  populateTableAreaDropdown();
  if (nameInput) nameInput.value = "";

  try {
    if (dbRef && pushFn && currentTenant && navigator.onLine) {
      await pushFn(dbRef(`tenants/${currentTenant}/areas`), { name: areaName });
    }
    showLiveToast("🏢 Area Added", `"${areaName}" කලාපය සාර්ථකව එකතු විය.`, "success", "fa-layer-group");
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "Area එකතු කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

export function renderAreaListModalUI() {
  const container = document.getElementById("areaListContainer");
  if (!container) return;
  container.innerHTML = "";
  
  const areaEntries = Object.entries(erpState.areas || {});
  if (areaEntries.length === 0) {
    container.innerHTML = `<p class="text-center text-gray-400 py-4 text-xs">Floor Areas කිසිවක් නැත...</p>`;
    return;
  }
  
  areaEntries.forEach(([id, area]) => {
    const row = document.createElement("div");
    row.className = "flex justify-between items-center p-2.5 rounded-xl bg-gray-50 border border-gray-200 text-xs";
    row.innerHTML = `
      <span class="font-bold text-gray-800 flex items-center gap-2">
        <i class="fa-solid fa-layer-group text-blue-600"></i> ${escapeHTML(area.name)}
      </span>
      <button onclick="deleteArea('${id}')" class="text-red-500 hover:text-red-700 p-1 transition cursor-pointer"><i class="fa-solid fa-trash"></i></button>
    `;
    container.appendChild(row);
  });
}

export async function deleteArea(id) {
  if (confirm("මෙම Floor Area එක මකා දැමීමට අවශ්‍යද?")) {
    if (erpState.areas) delete erpState.areas[id];
    renderAreaListModalUI();
    renderAreaFiltersUI();
    populateTableAreaDropdown();

    if (dbRef && removeFn && currentTenant && navigator.onLine) {
      try {
        await removeFn(dbRef(`tenants/${currentTenant}/areas/${id}`));
      } catch (e) {}
    }
    showLiveToast("🗑️ Area Removed", "කලාපය සාර්ථකව ඉවත් කරන ලදී.", "warning", "fa-trash");
  }
}

export function renderAreaFiltersUI() {
  const container = document.getElementById("tableAreaFilters");
  if (!container) return;
  container.innerHTML = "";
  
  const allBtn = document.createElement("button");
  allBtn.className = `px-3.5 py-1.5 rounded-xl whitespace-nowrap font-bold transition text-xs cursor-pointer ${
    currentAreaFilter === "ALL" ? "bg-gray-900 text-white shadow-sm" : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-100"
  }`;
  allBtn.innerText = "All Areas (සියල්ල)";
  allBtn.onclick = () => filterTableByArea("ALL");
  container.appendChild(allBtn);
  
  Object.entries(erpState.areas || {}).forEach(([id, area]) => {
    const btn = document.createElement("button");
    btn.className = `px-3.5 py-1.5 rounded-xl whitespace-nowrap font-bold transition text-xs cursor-pointer ${
      currentAreaFilter === area.name ? "bg-blue-600 text-white shadow-sm" : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-100"
    }`;
    btn.innerText = area.name;
    btn.onclick = () => filterTableByArea(area.name);
    container.appendChild(btn);
  });
}

export function filterTableByArea(areaName) {
  setCurrentAreaFilter(areaName);
  renderAreaFiltersUI();
  renderTablesFloorGrid();
}

export function populateTableAreaDropdown() {
  const sel = document.getElementById("tableAreaSelect");
  if (!sel) return;
  sel.innerHTML = `<option value="">Main Dining Hall</option>`;
  Object.entries(erpState.areas || {}).forEach(([id, area]) => {
    sel.innerHTML += `<option value="${area.name}">${area.name}</option>`;
  });
}

export function populateTableWaiterDropdown() {
  const sel = document.getElementById("tableWaiterSelect");
  if (!sel) return;
  sel.innerHTML = `<option value="">-- වේටර්වරයෙකු තෝරන්න (Select Waiter) --</option>`;
  Object.entries(erpState.employees || {}).forEach(([id, emp]) => {
    if (emp.role === "Waiter") {
      sel.innerHTML += `<option value="${emp.name}">${emp.name} (${emp.empId || 'EMP'})</option>`;
    }
  });
}

// ==========================================================================
// 2. TABLES MANAGEMENT & EDIT MODALS
// ==========================================================================

export function openTableModal(mode, tableId = null) {
  const modal = document.getElementById("tableModal");
  const form = document.getElementById("tableForm");
  if (form) form.reset();
  const editId = document.getElementById("editTableId");
  if (editId) editId.value = "";
  
  populateTableAreaDropdown();
  populateTableWaiterDropdown();
  
  if (mode === "edit" && tableId && erpState.tables[tableId]) {
    const t = erpState.tables[tableId];
    const title = document.getElementById("tableModalTitle");
    if (title) title.innerText = "Edit Table";
    if (editId) editId.value = tableId;
    
    const noIn = document.getElementById("tableNoInput");
    const areaSel = document.getElementById("tableAreaSelect");
    const capIn = document.getElementById("tableCapacity");
    const wSel = document.getElementById("tableWaiterSelect");
    
    if (noIn) noIn.value = t.tableNo || "";
    if (areaSel) areaSel.value = t.area || "";
    if (capIn) capIn.value = t.capacity || 4;
    if (wSel) wSel.value = t.assignedWaiter || "";
  } else {
    const title = document.getElementById("tableModalTitle");
    if (title) title.innerText = "Add New Table";
  }
  
  modal?.classList.remove("hidden");
  setTimeout(() => document.getElementById("tableNoInput")?.focus(), 50);
}

// ⚙️ FAST EDIT TABLE DIRECTLY FROM FLOOR PLAN (BY NUMBER - SAFE MATCHER)
export function editTableByNumber(numStr) {
  const foundEntry = Object.entries(erpState.tables || {}).find(([id, t]) => {
    return isSameTable(t.tableNo, numStr);
  });
  
  if (foundEntry) {
    openTableModal('edit', foundEntry[0]);
  } else {
    openTableModal('add');
    const noIn = document.getElementById("tableNoInput");
    if (noIn) noIn.value = numStr;
  }
}

export function closeTableModal() {
  document.getElementById("tableModal")?.classList.add("hidden");
}

// 🛡️ REPAIRED: Clean single-reference table creation without duplicates
export async function handleTableSubmit(e) {
  e.preventDefault();
  const editId = document.getElementById("editTableId")?.value;
  const noIn = document.getElementById("tableNoInput");
  const tableData = {
    tableNo: noIn?.value.trim() || "",
    area: document.getElementById("tableAreaSelect")?.value || "Main Dining",
    capacity: parseInt(document.getElementById("tableCapacity")?.value || 4),
    assignedWaiter: document.getElementById("tableWaiterSelect")?.value || "",
    status: editId && erpState.tables[editId] ? erpState.tables[editId].status : "Available",
    updatedAt: new Date().toISOString()
  };
  
  if (!tableData.tableNo) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර Table Number එක ඇතුළත් කරන්න.", "warning", "fa-chair");
    if (noIn) noIn.focus();
    return;
  }
  
  try {
    if (dbRef && currentTenant && navigator.onLine) {
      if (editId && updateFn) {
        await updateFn(dbRef(`tenants/${currentTenant}/tables/${editId}`), tableData);
        if (erpState.tables && erpState.tables[editId]) {
          Object.assign(erpState.tables[editId], tableData);
        }
      } else if (pushFn) {
        const newRef = await pushFn(dbRef(`tenants/${currentTenant}/tables`), tableData);
        if (!erpState.tables) erpState.tables = {};
        erpState.tables[newRef.key] = tableData;
      }
    } else {
      const targetId = editId || ("tbl_" + Date.now());
      if (!erpState.tables) erpState.tables = {};
      erpState.tables[targetId] = tableData;
    }

    closeTableModal();
    renderTablesFloorGrid();
    showLiveToast("🍽️ Table Saved", `Table ${tableData.tableNo} සාර්ථකව සේව් විය.`, "success", "fa-chair");
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "මේසය සේව් කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

// ==========================================================================
// 3. ARCHITECTURAL FLOOR PLAN GRID (REAL-TIME OCCUPIED RED & EDIT TOGGLE)
// ==========================================================================

export function setFloorPlanMode(mode) {
  currentFloorPlanMode = mode;
  const orderBtn = document.getElementById("fpModeOrderBtn");
  const editBtn = document.getElementById("fpModeEditBtn");
  const banner = document.getElementById("fpModeBanner");

  if (mode === "edit") {
    if (editBtn) editBtn.className = "px-3 py-1.5 rounded-xl font-black bg-amber-500 text-white shadow-xs cursor-pointer";
    if (orderBtn) orderBtn.className = "px-3 py-1.5 rounded-xl font-bold text-slate-600 hover:text-slate-900 cursor-pointer";
    if (banner) banner.classList.remove("hidden");
    showLiveToast("⚙️ Table Edit Mode Active", "වෙනස් කිරීමට අවශ්‍ය මේසය මත Touch කරන්න.", "info", "fa-pen-to-square");
  } else {
    if (orderBtn) orderBtn.className = "px-3 py-1.5 rounded-xl font-black bg-blue-600 text-white shadow-xs cursor-pointer";
    if (editBtn) editBtn.className = "px-3 py-1.5 rounded-xl font-bold text-slate-600 hover:text-slate-900 cursor-pointer";
    if (banner) banner.classList.add("hidden");
  }
}

export function handleTableClick(no) {
  if (currentFloorPlanMode === "edit") {
    editTableByNumber(no);
  } else {
    linkTableToPos(no);
  }
}

// Helper: natural sort for table labels ("01" < "02" < "10" < "VIP-1")
function compareTableLabels(a, b) {
  return String(a || "").localeCompare(String(b || ""), undefined, { numeric: true, sensitivity: "base" });
}

// Helper: live bill stats for a table card
function getTableActiveBillStats(tableNo, activeBills) {
  const bills = Object.values(activeBills || {}).filter(b => isSameTable(b.tableNo, tableNo));
  let itemCount = 0;
  let totalAmount = 0;
  let guestBillPrinted = false;
  let activeWaiter = "";
  let billCount = 0;

  bills.forEach(b => {
    const cart = Array.isArray(b.cart) ? b.cart : [];
    if (cart.length > 0 || b.guestBillPrinted) {
      billCount++;
    }
    if (b.guestBillPrinted) guestBillPrinted = true;
    if (!activeWaiter && b.waiterName) activeWaiter = b.waiterName;
    cart.forEach(it => {
      const q = parseInt(it.qty, 10) || 0;
      const p = parseFloat(it.price) || 0;
      itemCount += q;
      totalAmount += q * p;
    });
  });

  return { billCount, itemCount, totalAmount, guestBillPrinted, activeWaiter };
}

// Quick-create tables for a new restaurant (e.g. 10, 20, 36 tables)
export async function generateQuickTables(count = 12) {
  const qty = Math.min(100, Math.max(1, parseInt(count, 10) || 12));
  if (!erpState.tables) erpState.tables = {};

  const existingKeys = new Set(Object.values(erpState.tables).map(t => extractTableNum(t?.tableNo)));
  const created = [];

  for (let i = 1; i <= qty; i++) {
    const label = i < 10 ? `0${i}` : `${i}`;
    if (existingKeys.has(extractTableNum(label))) continue;
    const tableData = {
      tableNo: label,
      area: "Main Dining",
      capacity: 4,
      assignedWaiter: "",
      status: "Available",
      updatedAt: new Date().toISOString()
    };
    if (dbRef && pushFn && currentTenant && navigator.onLine) {
      try {
        const newRef = await pushFn(dbRef(`tenants/${currentTenant}/tables`), tableData);
        erpState.tables[newRef.key] = tableData;
      } catch (e) {
        erpState.tables[`tbl_${Date.now()}_${i}`] = tableData;
      }
    } else {
      erpState.tables[`tbl_${Date.now()}_${i}`] = tableData;
    }
    created.push(label);
  }

  try { localStorage.setItem("cached_erp_tables", JSON.stringify(erpState.tables)); } catch (e) {}
  renderTablesFloorGrid();
  if (created.length > 0) {
    showLiveToast("🍽️ Tables Created", `Table cards ${created.length} ක් සාර්ථකව සාදන ලදී.`, "success", "fa-chair");
  } else {
    showLiveToast("ℹ️ Tables Already Exist", "එම අංක සහිත මේස දැනටමත් පවතී.", "info", "fa-circle-info");
  }
}

export function renderTablesFloorGrid() {
  const container = document.getElementById("tablesGrid");
  if (!container) return;
  container.innerHTML = "";

  const activeBills = erpState.activeBills || {};
  const tablesObj = erpState.tables || {};
  const kitchenOrders = erpState.kitchenOrders || {};

  // 🔗 MERGE STATUS DETECTOR
  function getTableMergeInfo(tableData) {
    const targetKey = extractTableNum(tableData.tableNo);
    if (!targetKey) return { isMergedSource: false, isMergedTarget: false, mergedInto: "", mergedWith: [] };

    if (tableData.status === "Merged" && tableData.mergedInto) {
      return { isMergedSource: true, isMergedTarget: false, mergedInto: tableData.mergedInto, mergedWith: [] };
    }
    for (const b of Object.values(activeBills)) {
      if (b.mergedTables && Array.isArray(b.mergedTables) && b.mergedTables.some(m => isSameTable(m, tableData.tableNo))) {
        return { isMergedSource: true, isMergedTarget: false, mergedInto: b.tableNo, mergedWith: [] };
      }
    }
    for (const t of Object.values(tablesObj)) {
      if (t.mergedWith && Array.isArray(t.mergedWith) && t.mergedWith.some(m => isSameTable(m, tableData.tableNo))) {
        return { isMergedSource: true, isMergedTarget: false, mergedInto: t.tableNo, mergedWith: [] };
      }
    }

    if (tableData.mergedWith && Array.isArray(tableData.mergedWith) && tableData.mergedWith.length > 0) {
      return { isMergedSource: false, isMergedTarget: true, mergedInto: "", mergedWith: tableData.mergedWith };
    }
    for (const b of Object.values(activeBills)) {
      if (isSameTable(b.tableNo, tableData.tableNo) && b.mergedTables && Array.isArray(b.mergedTables) && b.mergedTables.length > 0) {
        return { isMergedSource: false, isMergedTarget: true, mergedInto: "", mergedWith: b.mergedTables };
      }
    }

    return { isMergedSource: false, isMergedTarget: false, mergedInto: "", mergedWith: [] };
  }

  // 🔴 100% REAL-TIME OCCUPANCY CHECK
  function isTableOccupied(tableData) {
    if (!extractTableNum(tableData.tableNo)) return false;
    if (tableData.status === "Occupied") return true;

    for (const b of Object.values(activeBills)) {
      if (isSameTable(b.tableNo, tableData.tableNo) && ((b.cart && b.cart.length > 0) || b.guestBillPrinted)) {
        return true;
      }
    }
    for (const k of Object.values(kitchenOrders)) {
      if (isSameTable(k.tableNo, tableData.tableNo) && k.status === "Cooking") {
        return true;
      }
    }
    return false;
  }

  // Build unified list of Table Cards: all saved tables + any live active bill table not yet saved
  const seenKeys = new Set();
  const allTableEntries = [];

  Object.entries(tablesObj).forEach(([id, t]) => {
    if (!t || !t.tableNo) return;
    const k = extractTableNum(t.tableNo);
    if (k) seenKeys.add(k);
    allTableEntries.push({ id, ...t });
  });

  Object.values(activeBills).forEach(b => {
    if (!b || !b.tableNo) return;
    const hasLive = (Array.isArray(b.cart) && b.cart.length > 0) || b.guestBillPrinted;
    if (!hasLive) return;
    const k = extractTableNum(b.tableNo);
    if (k && !seenKeys.has(k)) {
      seenKeys.add(k);
      allTableEntries.push({
        id: null,
        tableNo: String(b.tableNo).trim(),
        area: "Main Dining",
        capacity: 4,
        assignedWaiter: b.waiterName || "",
        status: "Occupied"
      });
    }
  });

  // Sort naturally
  allTableEntries.sort((a, b) => compareTableLabels(a.tableNo, b.tableNo));

  // Filter by selected area
  const visibleTables = allTableEntries.filter(t => {
    if (currentAreaFilter === "ALL") return true;
    return (t.area || "Main Dining") === currentAreaFilter;
  });

  // Live summary counts
  let availableCount = 0;
  let occupiedCount = 0;
  let mergedCount = 0;
  visibleTables.forEach(tData => {
    const mergeInfo = getTableMergeInfo(tData);
    const occupied = isTableOccupied(tData);
    if (mergeInfo.isMergedSource) mergedCount++;
    else if (occupied) occupiedCount++;
    else availableCount++;
  });

  const renderTableCardHtml = (tData) => {
    const occupied = isTableOccupied(tData);
    const mergeInfo = getTableMergeInfo(tData);
    const stats = getTableActiveBillStats(tData.tableNo, activeBills);
    const safeNo = escapeHTML(tData.tableNo);
    const safeJsNo = String(tData.tableNo || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const displayWaiter = stats.activeWaiter || tData.assignedWaiter || "";
    const rawDisplayTitle = /^\d+$/.test(String(tData.tableNo || "").trim())
      ? `Table ${safeNo}`
      : safeNo;

    let cardClasses = "bg-white text-slate-900 border-emerald-300 hover:border-blue-500 hover:shadow-md";
    let statusBadgeHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-50 text-emerald-700 border border-emerald-200"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Available</span>`;
    let accentBar = "bg-emerald-500";

    if (mergeInfo.isMergedSource) {
      cardClasses = "bg-purple-600 text-white border-purple-800 shadow-md";
      statusBadgeHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-white/20 text-white"><i class="fa-solid fa-link text-[9px]"></i>Merged</span>`;
      accentBar = "bg-purple-300";
    } else if (occupied) {
      cardClasses = "bg-red-600 text-white border-red-800 shadow-md";
      statusBadgeHtml = stats.guestBillPrinted
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-300 text-amber-950"><i class="fa-solid fa-lock text-[9px]"></i>Bill Printed</span>`
        : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-white/20 text-white"><span class="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>Occupied</span>`;
      accentBar = "bg-red-300";
    } else if (mergeInfo.isMergedTarget) {
      cardClasses = "bg-white text-slate-900 border-purple-500 ring-2 ring-purple-200 hover:shadow-md";
    }

    const secondaryMuted = (mergeInfo.isMergedSource || occupied) ? "text-white/90" : "text-slate-500";
    const areaChipClass = (mergeInfo.isMergedSource || occupied)
      ? "bg-black/20 text-white"
      : "bg-slate-100 text-slate-600";

    return `
      <div onclick="handleTableClick('${safeJsNo}')" oncontextmenu="event.preventDefault(); editTableByNumber('${safeJsNo}')"
           class="group relative overflow-hidden rounded-2xl border-2 p-3.5 cursor-pointer transition-all duration-150 active:scale-[0.97] flex flex-col justify-between min-h-[142px] ${cardClasses}">
        <div class="absolute top-0 left-0 right-0 h-1 ${accentBar}"></div>

        <div>
          <div class="flex items-start justify-between gap-1.5 pt-0.5">
            <div class="min-w-0">
              <div class="font-black text-lg leading-tight tracking-tight truncate">${rawDisplayTitle}</div>
              <span class="inline-block mt-1 text-[10px] font-bold px-2 py-0.5 rounded-md ${areaChipClass}">
                ${escapeHTML(tData.area || "Main Dining")}
              </span>
            </div>
            <div class="shrink-0">${statusBadgeHtml}</div>
          </div>

          <div class="mt-2.5 space-y-1 text-[11px] font-bold ${secondaryMuted}">
            <div class="flex items-center justify-between gap-2">
              <span><i class="fa-solid fa-users mr-1 opacity-80"></i>${tData.capacity || 4} Seats</span>
              ${stats.billCount > 1 ? `<span class="px-1.5 py-0.5 rounded bg-black/25 text-white text-[9px] font-black">${stats.billCount} Bills</span>` : ""}
            </div>
            ${displayWaiter ? `<div class="truncate"><i class="fa-solid fa-user-tie mr-1 opacity-80"></i>${escapeHTML(displayWaiter)}</div>` : ""}
            ${mergeInfo.isMergedSource ? `<div class="font-black text-white mt-1"><i class="fa-solid fa-arrow-right-to-bracket mr-1"></i>Into T-${escapeHTML(mergeInfo.mergedInto)}</div>` : ""}
            ${mergeInfo.isMergedTarget ? `<div class="font-black text-[10px] px-1.5 py-0.5 rounded w-fit mt-1 ${occupied ? 'bg-purple-900/50 text-purple-100' : 'bg-purple-100 text-purple-800'}"><i class="fa-solid fa-link mr-1"></i>+${escapeHTML(mergeInfo.mergedWith.join(", "))}</div>` : ""}
          </div>
        </div>

        <div class="mt-3 pt-2 border-t ${mergeInfo.isMergedSource || occupied ? 'border-white/20' : 'border-slate-100'} flex items-center justify-between gap-1">
          ${occupied && !mergeInfo.isMergedSource ? `
            <div class="min-w-0">
              <div class="text-[10px] font-bold text-white/80 leading-none">${stats.itemCount} item${stats.itemCount === 1 ? "" : "s"}</div>
              <div class="text-sm font-black leading-tight mt-0.5 truncate">Rs. ${stats.totalAmount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
            </div>
          ` : `
            <span class="text-[10px] font-extrabold uppercase tracking-wide ${mergeInfo.isMergedSource ? 'text-white/80' : 'text-emerald-600'}">
              ${mergeInfo.isMergedSource ? 'Open Host Table' : 'Tap to Order'}
            </span>
          `}

          ${currentFloorPlanMode === "edit" ? `
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="event.stopPropagation(); editTableByNumber('${safeJsNo}')" class="w-7 h-7 rounded-lg bg-amber-400 hover:bg-amber-500 text-slate-900 text-xs flex items-center justify-center shadow-sm cursor-pointer" title="Edit Table">
                <i class="fa-solid fa-pen"></i>
              </button>
              ${tData.id ? `
                <button type="button" onclick="event.stopPropagation(); deleteTable('${tData.id}')" class="w-7 h-7 rounded-lg bg-slate-900/80 hover:bg-black text-white text-xs flex items-center justify-center shadow-sm cursor-pointer" title="Delete Table">
                  <i class="fa-solid fa-trash"></i>
                </button>
              ` : ""}
            </div>
          ` : `<i class="fa-solid fa-chevron-right text-[11px] opacity-60 group-hover:translate-x-0.5 transition-transform"></i>`}
        </div>
      </div>
    `;
  };

  let mainContentHtml = "";
  if (allTableEntries.length === 0) {
    mainContentHtml = `
      <div class="py-12 px-4 text-center bg-white rounded-2xl border-2 border-dashed border-slate-300 space-y-4">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center text-2xl">
          <i class="fa-solid fa-chair"></i>
        </div>
        <div class="space-y-1">
          <h4 class="text-slate-800 font-black text-base">තවම Table Cards කිසිවක් සාදා නොමැත</h4>
          <p class="text-slate-500 text-xs max-w-md mx-auto">
            ඔබේ හෝටලයේ මේස ගණන අනුව පහත බටනයකින් එක් ක්ලික් එකකින් සාදාගන්න, නැතහොත් "Add / Edit Table" මඟින් තනි තනිව එකතු කරන්න.
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
          <button type="button" onclick="openTableModal('add')" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-sm cursor-pointer">
            <i class="fa-solid fa-plus mr-1"></i> Add Custom Table
          </button>
          <button type="button" onclick="generateQuickTables(10)" class="px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 rounded-xl text-xs font-black cursor-pointer">
            + 10 Tables
          </button>
          <button type="button" onclick="generateQuickTables(20)" class="px-3.5 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-300 rounded-xl text-xs font-black cursor-pointer">
            + 20 Tables
          </button>
          <button type="button" onclick="generateQuickTables(36)" class="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-xl text-xs font-black cursor-pointer">
            + 36 Tables
          </button>
        </div>
      </div>
    `;
  } else if (visibleTables.length === 0) {
    mainContentHtml = `
      <div class="py-12 px-4 text-center bg-white rounded-2xl border border-dashed border-slate-300 space-y-2">
        <p class="text-slate-600 font-bold text-sm">මෙම Area එකේ Table Cards නොමැත.</p>
        <button type="button" onclick="filterTableByArea('ALL')" class="px-3.5 py-1.5 bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer">
          Show All Areas
        </button>
      </div>
    `;
  } else {
    mainContentHtml = `
      <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
        ${visibleTables.map(tData => renderTableCardHtml(tData)).join("")}
      </div>
    `;
  }

  const floorPlanWrapper = document.createElement("div");
  floorPlanWrapper.className = "w-full bg-slate-50 border border-slate-200 rounded-3xl p-4 sm:p-5 shadow-inner flex flex-col justify-between gap-4";

  floorPlanWrapper.innerHTML = `
    <!-- EDIT MODE ACTIVE ALERT BANNER -->
    <div id="fpModeBanner" class="${currentFloorPlanMode === 'edit' ? '' : 'hidden'} p-2.5 bg-amber-500 text-white rounded-xl text-center font-bold text-xs shadow-xs flex items-center justify-center gap-2">
      <i class="fa-solid fa-pen-to-square"></i>
      <span>Edit Mode Active: වෙනස් කිරීමට අවශ්‍ය Table Card එක මත Touch / Click කරන්න.</span>
      <button type="button" onclick="setFloorPlanMode('order')" class="ml-2 px-2.5 py-0.5 bg-black/25 hover:bg-black/40 text-white rounded-md text-[10px] cursor-pointer">Done</button>
    </div>

    ${allTableEntries.length > 0 ? `
      <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 text-xs font-bold">
        <div class="flex items-center gap-2 sm:gap-3 flex-wrap">
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white border border-emerald-200 text-emerald-700">
            <span class="w-2.5 h-2.5 rounded-full bg-emerald-500"></span> Available: <b>${availableCount}</b>
          </span>
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white border border-red-200 text-red-700">
            <span class="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse"></span> Occupied: <b>${occupiedCount}</b>
          </span>
          ${mergedCount > 0 ? `
            <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white border border-purple-200 text-purple-700">
              <span class="w-2.5 h-2.5 rounded-full bg-purple-600"></span> Merged: <b>${mergedCount}</b>
            </span>
          ` : ""}
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <div class="flex bg-slate-200 p-1 rounded-2xl text-[11px] font-bold">
            <button type="button" onclick="setFloorPlanMode('order')" id="fpModeOrderBtn" class="px-3 py-1 rounded-xl transition ${currentFloorPlanMode === 'order' ? 'bg-blue-600 text-white shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'} cursor-pointer">
              <i class="fa-solid fa-utensils mr-1"></i>Order Mode
            </button>
            <button type="button" onclick="setFloorPlanMode('edit')" id="fpModeEditBtn" class="px-3 py-1 rounded-xl transition ${currentFloorPlanMode === 'edit' ? 'bg-amber-500 text-white shadow-xs font-black' : 'text-slate-600 hover:text-slate-900'} cursor-pointer">
              <i class="fa-solid fa-pen-to-square mr-1"></i>Edit Mode
            </button>
          </div>
          <button type="button" onclick="openMergeTableModal()" class="px-3 py-1.5 bg-purple-50 hover:bg-purple-100 border border-purple-300 text-purple-700 rounded-xl transition shadow-xs cursor-pointer font-bold text-xs">
            <i class="fa-solid fa-object-group text-purple-600 mr-1"></i> Merge / Move
          </button>
          <span class="font-bold text-slate-500 hidden sm:inline">Total: ${visibleTables.length}</span>
        </div>
      </div>
    ` : ""}

    ${mainContentHtml}
  `;

  container.appendChild(floorPlanWrapper);
}

// 🔄 AUTO-REFRESH FLOOR PLAN ON SIDEBAR NAVIGATION
if (typeof document !== "undefined") {
  document.getElementById("nav-tables")?.addEventListener("click", () => {
    setTimeout(renderTablesFloorGrid, 60);
  });
}

// ==========================================================================
// 4. INSTANT TABLE-TO-POS LINK & ACTIONS ENGINE
// ==========================================================================

export function linkTableToPos(tableNo) {
  if (window.setTableOrderMode) {
    window.setTableOrderMode(true);
  }

  if (!erpState.activeBills) erpState.activeBills = {};
  const targetNum = extractTableNum(tableNo);
  
  let actualTableNo = tableNo;
  const matchedTbl = Object.values(erpState.tables || {}).find(t => extractTableNum(t.tableNo) === targetNum);
  if (matchedTbl && matchedTbl.status === "Merged" && matchedTbl.mergedInto) {
    actualTableNo = matchedTbl.mergedInto;
    showLiveToast("🔗 Merged Table", `Table ${tableNo} එක Table ${actualTableNo} සමඟ Merge කර ඇත.`, "info", "fa-object-group");
  } else {
    const parentBill = Object.values(erpState.activeBills).find(b => 
      b.mergedTables && Array.isArray(b.mergedTables) && b.mergedTables.some(m => extractTableNum(m) === targetNum)
    );
    if (parentBill && parentBill.tableNo) {
      actualTableNo = parentBill.tableNo;
      showLiveToast("🔗 Merged Table", `Table ${tableNo} එක Table ${actualTableNo} සමඟ Merge කර ඇත.`, "info", "fa-object-group");
    }
  }

  const finalTargetNum = extractTableNum(actualTableNo);
  
  const matchingBillKeys = Object.keys(erpState.activeBills).filter(k => {
  const bNo = extractTableNum(erpState.activeBills[k].tableNo);
  return bNo === finalTargetNum;
});
let matchedBillKey = matchingBillKeys[0];
if (matchingBillKeys.length > 1) {
  showLiveToast("✂️ Split Bills Active", `Table ${actualTableNo} සඳහා බිල් ${matchingBillKeys.length} ක් ඇත. ඉහළ Bill Tabs වලින් අවශ්‍ය බිල තෝරන්න.`, "info", "fa-scissors");
}
  
  if (!matchedBillKey) {
    const termCode = (window.getTerminalCode ? window.getTerminalCode() : "TRM").toLowerCase();
    matchedBillKey = `bill_${Date.now()}_${termCode}_${Math.floor(10 + Math.random() * 89)}`;
    const newBillPayload = {
      name: `Table ${actualTableNo}`,
      orderType: "Dine-in",
      tableNo: actualTableNo,
      waiterName: "",
      cart: [],
      discountType: "fixed",
      discountVal: 0,
      loyaltyPointsRedeemed: 0,
      selectedPayMethod: "cash",
      guestBillPrinted: false,
      pendingInvoiceNumber: "",
      ownerTerminalId: window.getTerminalId ? window.getTerminalId() : "",
      ownerLabel: window.getTerminalCode ? window.getTerminalCode() : "",
      updatedAt: new Date().toISOString()
    };

    const tObj = Object.values(erpState.tables || {}).find(t => {
      const tNo = extractTableNum(t.tableNo);
      return tNo === finalTargetNum;
    });

    if (tObj && tObj.assignedWaiter) {
      newBillPayload.waiterName = tObj.assignedWaiter;
    }

    const isDesktopPC = !!(window.electronAPI && window.electronAPI.printSilent);
    if (!isDesktopPC) {
      newBillPayload._isLocalDraft = true;
    }

    erpState.activeBills[matchedBillKey] = newBillPayload;

    if (isDesktopPC && window.isRealCloudReady && window.isRealCloudReady() && dbRef && setFn && currentTenant) {
      setFn(dbRef(`tenants/${currentTenant}/activeBills/${matchedBillKey}`), newBillPayload).catch(() => {});
    }
  }

  const matchedTableEntry = Object.entries(erpState.tables || {}).find(([id, t]) => {
    const tNo = extractTableNum(t.tableNo);
    return tNo === finalTargetNum;
  });

  const isDesktopPCNow = !!(window.electronAPI && window.electronAPI.printSilent);
  if (isDesktopPCNow && matchedTableEntry && matchedTableEntry[1].status !== "Occupied") {
    matchedTableEntry[1].status = "Occupied";
    if (window.isRealCloudReady && window.isRealCloudReady() && dbRef && updateFn && currentTenant) {
      updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTableEntry[0]}`), { status: "Occupied" }).catch(() => {});
    }
  }

  if (setActiveBillId) setActiveBillId(matchedBillKey);
  if (switchViewFn) switchViewFn("pos");
  if (renderBillTabsFn) renderBillTabsFn();
  if (syncActiveBillFn) syncActiveBillFn();
}

export async function deleteTable(id) {
  const tObj = erpState.tables?.[id];
  if (tObj) {
    const hasOpenBill = Object.values(erpState.activeBills || {}).some(
      b => isSameTable(b.tableNo, tObj.tableNo) && ((b.cart && b.cart.length > 0) || b.guestBillPrinted)
    );
    if (hasOpenBill) {
      showLiveToast("🚫 මැකිය නොහැක", `Table ${tObj.tableNo} හි දැනටමත් සක්‍රීය බිලක් ඇත. මුලින් එය Settle කරන්න.`, "warning", "fa-lock");
      return;
    }
  }
  if (confirm("මෙම Table එක මකා දැමීමට අවශ්‍යද?")) {
    if (erpState.tables) delete erpState.tables[id];
    renderTablesFloorGrid();

    if (dbRef && removeFn && currentTenant && navigator.onLine) {
      try {
        await removeFn(dbRef(`tenants/${currentTenant}/tables/${id}`));
      } catch (e) {}
    }
    showLiveToast("🗑️ Table Removed", "මේසය සාර්ථකව මකා දමන ලදී.", "warning", "fa-trash");
  }
}

// ==========================================================================
// 5. MERGE, UNMERGE & MOVE TABLES ENGINE (CHAINED MERGE + DISCOUNT SAFE)
// ==========================================================================

function getAllAvailableTableLabelsForSelect() {
  const seenKeys = new Set();
  const list = [];

  Object.values(erpState.tables || {}).forEach(t => {
    if (!t || !t.tableNo) return;
    const k = extractTableNum(t.tableNo);
    if (k && !seenKeys.has(k)) {
      seenKeys.add(k);
      list.push(String(t.tableNo).trim());
    }
  });

  Object.values(erpState.activeBills || {}).forEach(b => {
    if (!b || !b.tableNo) return;
    const k = extractTableNum(b.tableNo);
    if (k && !seenKeys.has(k)) {
      seenKeys.add(k);
      list.push(String(b.tableNo).trim());
    }
  });

  return list.sort(compareTableLabels);
}

export function renderActiveMergedTablesListUI() {
  const container = document.getElementById("mergedTablesActiveList");
  if (!container) return;

  const mergedEntries = Object.entries(erpState.tables || {}).filter(
    ([, t]) => t && t.status === "Merged" && t.mergedInto
  );

  if (mergedEntries.length === 0) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  container.classList.remove("hidden");
  container.innerHTML = `
    <span class="text-[10px] font-black text-purple-900 uppercase block">Currently Merged Tables (වෙන් කිරීමට Unmerge ඔබන්න):</span>
    <div class="max-h-28 overflow-y-auto space-y-1">
      ${mergedEntries.map(([, t]) => {
        const safeNo = escapeHTML(t.tableNo);
        const safeHost = escapeHTML(t.mergedInto);
        const jsNo = String(t.tableNo || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
        return `
          <div class="flex justify-between items-center p-1.5 px-2.5 bg-purple-50 border border-purple-200 rounded-xl text-[11px]">
            <span><b>Table ${safeNo}</b> &rarr; Merged into <b>Table ${safeHost}</b></span>
            <button type="button" onclick="unmergeSingleTable('${jsNo}')" class="bg-white hover:bg-red-50 text-red-600 border border-red-200 px-2 py-0.5 rounded-lg text-[10px] font-black cursor-pointer">
              Unmerge
            </button>
          </div>
        `;
      }).join("")}
    </div>
  `;
}

export async function unmergeSingleTable(srcTableNo) {
  const srcEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, srcTableNo));
  if (!srcEntry) return;
  const hostNo = srcEntry[1].mergedInto;

  // Release source table
  srcEntry[1].status = "Available";
  delete srcEntry[1].mergedInto;

  // Update host table & host bill's mergedTables list
  const hostBillEntry = Object.entries(erpState.activeBills || {}).find(([, b]) => isSameTable(b.tableNo, hostNo));
  const isCloudReady = window.isRealCloudReady ? window.isRealCloudReady() : navigator.onLine;
  if (hostBillEntry) {
    const [, hBill] = hostBillEntry;
    if (Array.isArray(hBill.mergedTables)) {
      hBill.mergedTables = hBill.mergedTables.filter(m => !isSameTable(m, srcTableNo));
      hBill.name = hBill.mergedTables.length > 0
        ? `Table ${hBill.tableNo} (+${hBill.mergedTables.join(', +')})`
        : `Table ${hBill.tableNo}`;
      if (isCloudReady && dbRef && updateFn && currentTenant) {
        updateFn(dbRef(`tenants/${currentTenant}/activeBills/${hostBillEntry[0]}`), {
          mergedTables: hBill.mergedTables.length > 0 ? hBill.mergedTables : null,
          name: hBill.name
        }).catch(() => {});
      } else if (window.electronAPI && window.electronAPI.vaultSaveDirtyBill && currentTenant) {
        window.electronAPI.vaultSaveDirtyBill({
          tenantId: currentTenant,
          billKey: hostBillEntry[0],
          billData: { ...hBill },
          tableNo: hBill.tableNo || "",
          updatedAt: new Date().toISOString()
        }).catch(() => {});
      }
    }
  }

  const hostTblEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, hostNo));
  if (hostTblEntry && Array.isArray(hostTblEntry[1].mergedWith)) {
    hostTblEntry[1].mergedWith = hostTblEntry[1].mergedWith.filter(m => !isSameTable(m, srcTableNo));
    if (isCloudReady && dbRef && updateFn && currentTenant) {
      updateFn(dbRef(`tenants/${currentTenant}/tables/${hostTblEntry[0]}`), {
        mergedWith: hostTblEntry[1].mergedWith.length > 0 ? hostTblEntry[1].mergedWith : null
      }).catch(() => {});
    }
  }

  if (isCloudReady && dbRef && updateFn && currentTenant) {
    updateFn(dbRef(`tenants/${currentTenant}/tables/${srcEntry[0]}`), {
      status: "Available",
      mergedInto: null
    }).catch(() => {});
  }
  try { localStorage.setItem("cached_erp_tables", JSON.stringify(erpState.tables)); } catch (e) {}
  try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}

  renderActiveMergedTablesListUI();
  openMergeTableModal();
  renderTablesFloorGrid();
  if (renderBillTabsFn) renderBillTabsFn();
  showLiveToast("🔓 Table Unmerged", `Table ${srcTableNo} නැවත Available කරන ලදී.`, "info", "fa-link-slash");
}

export function openMergeTableModal() {
  const srcSel = document.getElementById("mergeSourceTableSelect");
  const tgtSel = document.getElementById("mergeTargetTableSelect");
  if (!srcSel || !tgtSel) return;
  
  srcSel.innerHTML = `<option value="">-- Source Table (අස්කරන මේසය) --</option>`;
  tgtSel.innerHTML = `<option value="">-- Target Table (එකතු වන මේසය) --</option>`;
  
  const allTablesList = getAllAvailableTableLabelsForSelect();
  
  allTablesList.forEach(tNo => {
    const tData = Object.values(erpState.tables || {}).find(t => isSameTable(t.tableNo, tNo)) || { tableNo: tNo };
    const bill = Object.values(erpState.activeBills || {}).find(b => isSameTable(b.tableNo, tNo));
    const hasOrder = bill && bill.cart && bill.cart.length > 0;
    const isMerged = tData.status === "Merged" && tData.mergedInto;
    
    let label = `Table ${escapeHTML(tNo)}`;
    if (isMerged) {
      label += ` (🔗 Merged into T-${escapeHTML(tData.mergedInto)})`;
    } else if (tData.mergedWith && Array.isArray(tData.mergedWith) && tData.mergedWith.length > 0) {
      label += ` (🔗 Host: +${escapeHTML(tData.mergedWith.join(', +'))})`;
    } else if (bill?.guestBillPrinted) {
      label += ` (🔒 Guest Bill Printed)`;
    } else if (hasOrder) {
      label += ` (Active Orders)`;
    }
    
    srcSel.innerHTML += `<option value="${escapeHTML(tNo)}">${label}</option>`;
    tgtSel.innerHTML += `<option value="${escapeHTML(tNo)}">${label}</option>`;
  });

  renderActiveMergedTablesListUI();
  document.getElementById("mergeTableModal")?.classList.remove("hidden");
}

export function closeMergeTableModal() {
  document.getElementById("mergeTableModal")?.classList.add("hidden");
}

// 🔄 MOVE ORDER FROM ONE TABLE TO AN EMPTY TABLE (FREES SOURCE TABLE AS AVAILABLE)
export async function handleMoveTableOnly() {
  const srcTableNo = document.getElementById("mergeSourceTableSelect")?.value;
  const tgtTableNo = document.getElementById("mergeTargetTableSelect")?.value;

  if (!srcTableNo || !tgtTableNo) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර මේස දෙකම තෝරන්න.", "warning", "fa-arrows-left-right");
    return;
  }
  if (isSameTable(srcTableNo, tgtTableNo)) {
    showLiveToast("⚠️ නොගැලපීමක්", "වෙනස් මේස දෙකක් තෝරන්න.", "warning", "fa-triangle-exclamation");
    return;
  }

  const activeBills = erpState.activeBills || {};
  const srcBillKey = Object.keys(activeBills).find(k => isSameTable(activeBills[k].tableNo, srcTableNo));
  const tgtBillKey = Object.keys(activeBills).find(k => isSameTable(activeBills[k].tableNo, tgtTableNo));

  if (!srcBillKey || !activeBills[srcBillKey]?.cart?.length) {
    showLiveToast("⚠️ ඇණවුම් නැත", `Table ${srcTableNo} හි මාරු කිරීමට කෑම ඇණවුම් නොමැත.`, "warning", "fa-circle-exclamation");
    return;
  }
  if (activeBills[srcBillKey]?.guestBillPrinted) {
    showLiveToast("🔒 මාරු කළ නොහැක", `Table ${srcTableNo} හි Guest Bill එක Print කර ඇත.`, "warning", "fa-lock");
    return;
  }
  if (tgtBillKey && ((activeBills[tgtBillKey].cart && activeBills[tgtBillKey].cart.length > 0) || activeBills[tgtBillKey].guestBillPrinted)) {
    showLiveToast("⚠️ Target මේසය හිස් නැත", `Table ${tgtTableNo} හි දැනටමත් ඇණවුම් ඇත. එවැනි විට "Merge Tables Now" භාවිත කරන්න.`, "warning", "fa-object-group");
    return;
  }

  const srcBill = activeBills[srcBillKey];
  srcBill.tableNo = tgtTableNo;
  srcBill.name = Array.isArray(srcBill.mergedTables) && srcBill.mergedTables.length > 0
    ? `Table ${tgtTableNo} (+${srcBill.mergedTables.join(', +')})`
    : `Table ${tgtTableNo}`;
  srcBill.updatedAt = new Date().toISOString();

  // Update source & target tables status
  const srcTblEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, srcTableNo));
  let tgtTblEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, tgtTableNo));

  if (srcTblEntry) {
    srcTblEntry[1].status = "Available";
    delete srcTblEntry[1].mergedWith;
  }
  if (tgtTblEntry) {
    tgtTblEntry[1].status = "Occupied";
    if (Array.isArray(srcBill.mergedTables) && srcBill.mergedTables.length > 0) {
      tgtTblEntry[1].mergedWith = srcBill.mergedTables;
    }
  } else {
    const newTgtId = "tbl_" + Date.now();
    erpState.tables[newTgtId] = { tableNo: tgtTableNo, status: "Occupied" };
    tgtTblEntry = [newTgtId, erpState.tables[newTgtId]];
  }

  const isCloudReady = window.isRealCloudReady ? window.isRealCloudReady() : navigator.onLine;
  // Update KDS cooking orders to reflect new tableNo
  Object.entries(erpState.kitchenOrders || {}).forEach(([kId, ko]) => {
    if (ko.status === "Cooking" && isSameTable(ko.tableNo, srcTableNo)) {
      ko.tableNo = tgtTableNo;
      if (isCloudReady && dbRef && updateFn && currentTenant) {
        updateFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${kId}`), { tableNo: tgtTableNo }).catch(() => {});
      }
    }
  });

  if (isCloudReady && dbRef && updateFn && currentTenant) {
    updateFn(dbRef(`tenants/${currentTenant}/activeBills/${srcBillKey}`), {
      tableNo: tgtTableNo,
      name: srcBill.name,
      updatedAt: srcBill.updatedAt
    }).catch(() => {});
    if (srcTblEntry) {
      updateFn(dbRef(`tenants/${currentTenant}/tables/${srcTblEntry[0]}`), { status: "Available", mergedWith: null }).catch(() => {});
    }
    if (tgtTblEntry) {
      updateFn(dbRef(`tenants/${currentTenant}/tables/${tgtTblEntry[0]}`), {
        status: "Occupied",
        mergedWith: (Array.isArray(srcBill.mergedTables) && srcBill.mergedTables.length > 0) ? srcBill.mergedTables : null
      }).catch(() => {});
    }
  } else if (window.electronAPI && window.electronAPI.vaultSaveDirtyBill && currentTenant) {
    window.electronAPI.vaultSaveDirtyBill({
      tenantId: currentTenant,
      billKey: srcBillKey,
      billData: { ...srcBill },
      tableNo: tgtTableNo,
      updatedAt: srcBill.updatedAt
    }).catch(() => {});
  }
  try { localStorage.setItem("cached_erp_tables", JSON.stringify(erpState.tables)); } catch (e) {}
  try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}

  closeMergeTableModal();
  renderTablesFloorGrid();
  if (setActiveBillId) setActiveBillId(srcBillKey);
  if (switchViewFn) switchViewFn("pos");
  if (renderBillTabsFn) renderBillTabsFn();
  if (syncActiveBillFn) syncActiveBillFn();
  showLiveToast("🔄 Table Moved", `Table ${srcTableNo} හි ඇණවුම Table ${tgtTableNo} වෙත මාරු කරන ලදී.`, "success", "fa-arrows-left-right");
}

export async function handleMergeTables(e) {
  if (e) e.preventDefault();
  const srcTableNo = document.getElementById("mergeSourceTableSelect")?.value;
  const tgtTableNo = document.getElementById("mergeTargetTableSelect")?.value;
  
  if (!srcTableNo || !tgtTableNo) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර මේස දෙකම තෝරන්න.", "warning", "fa-object-group");
    return;
  }
  
  if (isSameTable(srcTableNo, tgtTableNo)) {
    showLiveToast("⚠️ නොගැලපීමක්", "එකම මේසය තෝරාගත නොහැක. වෙනස් මේස දෙකක් තෝරන්න.", "warning", "fa-triangle-exclamation");
    return;
  }
  
  const activeBills = erpState.activeBills || {};
  const srcTblCheck = Object.values(erpState.tables || {}).find(t => isSameTable(t.tableNo, srcTableNo));
  const tgtTblCheck = Object.values(erpState.tables || {}).find(t => isSameTable(t.tableNo, tgtTableNo));

  if (srcTblCheck?.status === "Merged" && srcTblCheck?.mergedInto) {
    showLiveToast("⚠️ දැනටමත් Merge කර ඇත", `Table ${srcTableNo} දැනටමත් Table ${srcTblCheck.mergedInto} ට Merge කර ඇත. කරුණාකර Table ${srcTblCheck.mergedInto} තෝරන්න.`, "warning", "fa-link");
    return;
  }
  if (tgtTblCheck?.status === "Merged" && tgtTblCheck?.mergedInto) {
    showLiveToast("⚠️ Target මේසය Merge වී ඇත", `Table ${tgtTableNo} දැනටමත් Table ${tgtTblCheck.mergedInto} ට Merge කර ඇත. කරුණාකර Host මේසය (${tgtTblCheck.mergedInto}) තෝරන්න.`, "warning", "fa-link");
    return;
  }

  const srcBillKey = Object.keys(activeBills).find(k => isSameTable(activeBills[k].tableNo, srcTableNo));
  let tgtBillKey = Object.keys(activeBills).find(k => isSameTable(activeBills[k].tableNo, tgtTableNo));

  if (srcBillKey && activeBills[srcBillKey]?.guestBillPrinted) {
    showLiveToast("🔒 Merge කළ නොහැක", `Table ${srcTableNo} හි Guest Bill එක දැනටමත් Print කර ඇත. මුලින් එය Settle කරන්න.`, "warning", "fa-lock");
    return;
  }
  if (tgtBillKey && activeBills[tgtBillKey]?.guestBillPrinted) {
    showLiveToast("🔒 Merge කළ නොහැක", `Table ${tgtTableNo} හි Guest Bill එක දැනටමත් Print කර ඇත. මුලින් එය Settle කරන්න.`, "warning", "fa-lock");
    return;
  }
  
  const srcBillObj = srcBillKey ? activeBills[srcBillKey] : null;
  const srcCart = (srcBillObj && srcBillObj.cart) ? [...srcBillObj.cart] : [];
  
  if (srcCart.length === 0) {
    showLiveToast("⚠️ ඇණවුම් නැත", `Table ${srcTableNo} හි එකතු කිරීමට කෑම ඇණවුම් කිසිවක් නොමැත.`, "warning", "fa-circle-exclamation");
    return;
  }
  
  try {
    if (!tgtBillKey) {
      tgtBillKey = "bill_" + Date.now();
      const newTgtPayload = {
        name: `Table ${tgtTableNo}`,
        orderType: "Dine-in",
        tableNo: tgtTableNo,
        waiterName: srcBillObj?.waiterName || "",
        customerId: srcBillObj?.customerId || "",
        customerName: srcBillObj?.customerName || "",
        customerPhone: srcBillObj?.customerPhone || "",
        loyaltyPointsRedeemed: srcBillObj?.loyaltyPointsRedeemed || 0,
        cart: [],
        discountType: srcBillObj?.discountType || "fixed",
        discountVal: 0,
        selectedPayMethod: "cash",
        guestBillPrinted: false,
        pendingInvoiceNumber: "",
        updatedAt: new Date().toISOString()
      };
      erpState.activeBills[tgtBillKey] = newTgtPayload;
      if ((window.isRealCloudReady ? window.isRealCloudReady() : navigator.onLine) && dbRef && setFn && currentTenant) {
        setFn(dbRef(`tenants/${currentTenant}/activeBills/${tgtBillKey}`), newTgtPayload).catch(() => {});
      }
    }
    
    const tgtBill = activeBills[tgtBillKey] || { cart: [] };
    const mergedCart = tgtBill.cart ? [...tgtBill.cart] : [];
    
    if (!tgtBill.waiterName && srcBillObj?.waiterName) {
      tgtBill.waiterName = srcBillObj.waiterName;
    }
    if (!tgtBill.customerId && srcBillObj?.customerId) {
      tgtBill.customerId = srcBillObj.customerId;
      tgtBill.customerName = srcBillObj.customerName;
      tgtBill.customerPhone = srcBillObj.customerPhone;
      tgtBill.loyaltyPointsRedeemed = srcBillObj.loyaltyPointsRedeemed || 0;
    } else if (tgtBill.customerId && srcBillObj?.customerId === tgtBill.customerId) {
      tgtBill.loyaltyPointsRedeemed = parseFloat(tgtBill.loyaltyPointsRedeemed || 0) + parseFloat(srcBillObj.loyaltyPointsRedeemed || 0);
    }

    // Preserve fixed discount safely across merge
    if (srcBillObj && parseFloat(srcBillObj.discountVal || 0) > 0) {
      if ((tgtBill.discountType || "fixed") === "fixed" && (srcBillObj.discountType || "fixed") === "fixed") {
        tgtBill.discountVal = Math.round((parseFloat(tgtBill.discountVal || 0) + parseFloat(srcBillObj.discountVal || 0)) * 100) / 100;
      } else if (parseFloat(tgtBill.discountVal || 0) === 0) {
        tgtBill.discountType = srcBillObj.discountType;
        tgtBill.discountVal = parseFloat(srcBillObj.discountVal || 0);
      }
    }

    srcCart.forEach(srcItem => {
      const existing = mergedCart.find(i => i.dishId === srcItem.dishId);
      if (existing) {
        existing.qty = (parseInt(existing.qty) || 0) + (parseInt(srcItem.qty) || 0);
        existing.sentQty = (parseInt(existing.sentQty) || 0) + (parseInt(srcItem.sentQty) || 0);

        if (srcItem.note && srcItem.note.trim()) {
          const sNote = srcItem.note.trim();
          if (existing.note && existing.note.trim() && !existing.note.includes(sNote)) {
            existing.note = `${existing.note.trim()}; ${sNote}`;
          } else if (!existing.note || !existing.note.trim()) {
            existing.note = sNote;
          }
        }
      } else {
        mergedCart.push(srcItem);
      }
    });
    
    tgtBill.cart = mergedCart;

    // Flatten Chained Merges (e.g. if srcTable already had tables merged into it, move ALL to tgtTable)
    const srcSubMerged = Array.isArray(srcBillObj?.mergedTables) ? srcBillObj.mergedTables : (Array.isArray(srcTblCheck?.mergedWith) ? srcTblCheck.mergedWith : []);
    const existingMerged = Array.isArray(tgtBill.mergedTables) ? tgtBill.mergedTables : [];
    const updatedMerged = Array.from(new Set([...existingMerged, srcTableNo, ...srcSubMerged])).filter(m => !isSameTable(m, tgtTableNo));
    tgtBill.mergedTables = updatedMerged;
    tgtBill.name = `Table ${tgtTableNo} (+${updatedMerged.join(', +')})`;

    // Update any chained child tables' mergedInto pointer to tgtTableNo
    const isCloudReady = window.isRealCloudReady ? window.isRealCloudReady() : navigator.onLine;
    srcSubMerged.forEach(childNo => {
      const childEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, childNo));
      if (childEntry) {
        childEntry[1].status = "Merged";
        childEntry[1].mergedInto = tgtTableNo;
        if (isCloudReady && dbRef && updateFn && currentTenant) {
          updateFn(dbRef(`tenants/${currentTenant}/tables/${childEntry[0]}`), { status: "Merged", mergedInto: tgtTableNo }).catch(() => {});
        }
      }
    });
    
    if (srcBillKey) {
      delete erpState.activeBills[srcBillKey];
      if (window.electronAPI && window.electronAPI.vaultClearDirtyBill && currentTenant) {
        window.electronAPI.vaultClearDirtyBill({ tenantId: currentTenant, billKey: srcBillKey }).catch(() => {});
      }
    }
    
    let srcTableEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, srcTableNo));
    let tgtTableEntry = Object.entries(erpState.tables || {}).find(([, t]) => isSameTable(t.tableNo, tgtTableNo));
    
    if (srcTableEntry) {
      srcTableEntry[1].status = "Merged";
      srcTableEntry[1].mergedInto = tgtTableNo;
      delete srcTableEntry[1].mergedWith;
    } else {
      const newSrcId = "tbl_" + Date.now();
      erpState.tables[newSrcId] = { tableNo: srcTableNo, status: "Merged", mergedInto: tgtTableNo };
      srcTableEntry = [newSrcId, erpState.tables[newSrcId]];
    }
    
    if (tgtTableEntry) {
      tgtTableEntry[1].status = "Occupied";
      tgtTableEntry[1].mergedWith = updatedMerged;
    } else {
      const newTgtId = "tbl_" + (Date.now() + 1);
      erpState.tables[newTgtId] = { tableNo: tgtTableNo, status: "Occupied", mergedWith: updatedMerged };
      tgtTableEntry = [newTgtId, erpState.tables[newTgtId]];
    }
    try { localStorage.setItem("cached_erp_tables", JSON.stringify(erpState.tables)); } catch (e) {}
    try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
    
    closeMergeTableModal();
    renderTablesFloorGrid();
    if (setActiveBillId) setActiveBillId(tgtBillKey);
    if (switchViewFn) switchViewFn("pos");
    if (renderBillTabsFn) renderBillTabsFn();
    if (syncActiveBillFn) syncActiveBillFn();
    
    if (isCloudReady && dbRef && currentTenant) {
      if (updateFn) updateFn(dbRef(`tenants/${currentTenant}/activeBills/${tgtBillKey}`), {
        cart: mergedCart,
        mergedTables: updatedMerged,
        name: tgtBill.name,
        waiterName: tgtBill.waiterName || "",
        customerId: tgtBill.customerId || "",
        customerName: tgtBill.customerName || "",
        customerPhone: tgtBill.customerPhone || "",
        discountType: tgtBill.discountType || "fixed",
        discountVal: tgtBill.discountVal || 0,
        loyaltyPointsRedeemed: tgtBill.loyaltyPointsRedeemed || 0
      }).catch(() => {});
      if (removeFn && srcBillKey) removeFn(dbRef(`tenants/${currentTenant}/activeBills/${srcBillKey}`)).catch(() => {});
      if (updateFn && srcTableEntry) updateFn(dbRef(`tenants/${currentTenant}/tables/${srcTableEntry[0]}`), {
        status: "Merged",
        mergedInto: tgtTableNo,
        mergedWith: null
      }).catch(() => {});
      if (updateFn && tgtTableEntry) updateFn(dbRef(`tenants/${currentTenant}/tables/${tgtTableEntry[0]}`), {
        status: "Occupied",
        mergedWith: updatedMerged
      }).catch(() => {});
    } else if (window.electronAPI && window.electronAPI.vaultSaveDirtyBill && currentTenant) {
      window.electronAPI.vaultSaveDirtyBill({
        tenantId: currentTenant,
        billKey: tgtBillKey,
        billData: { ...tgtBill },
        tableNo: tgtTableNo,
        updatedAt: new Date().toISOString()
      }).catch(() => {});
    }
    
    showLiveToast("🍽️ Tables Merged", `Table ${srcTableNo} සාර්ථකව Table ${tgtTableNo} සමඟ Merge කරන ලදී.`, "success", "fa-object-group");
    
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "Merge කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

// Global Window Exports
window.openAreaModal = openAreaModal;
window.closeAreaModal = closeAreaModal;
window.handleAddAreaSubmit = handleAddAreaSubmit;
window.deleteArea = deleteArea;
window.filterTableByArea = filterTableByArea;
window.openTableModal = openTableModal;
window.closeTableModal = closeTableModal;
window.handleTableSubmit = handleTableSubmit;
window.deleteTable = deleteTable;
window.linkTableToPos = linkTableToPos;
window.openMergeTableModal = openMergeTableModal;
window.closeMergeTableModal = closeMergeTableModal;
window.handleMergeTables = handleMergeTables;
window.handleMoveTableOnly = handleMoveTableOnly;
window.unmergeSingleTable = unmergeSingleTable;
window.renderTablesFloorGrid = renderTablesFloorGrid;
window.handleTableClick = handleTableClick;
window.editTableByNumber = editTableByNumber;
window.setFloorPlanMode = setFloorPlanMode;
window.setFloorPlanViewMode = setFloorPlanViewMode;
window.generateQuickTables = generateQuickTables;