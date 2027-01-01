// ==========================================================================
// MODULE 11: POS ENGINE (CENTRAL PRINT HUB, FIFO QUEUE & ACTIVE FOCUS GUARD)
// 5-YEAR PRODUCTION HARDENED ARCHITECTURE (HIGH-CONTRAST PURE-BLACK RECEIPT)
// 🛡️ DUAL PAPER WIDTH (80MM / 58MM) & ZERO PERMISSION-DENIED SYNC ENGINE
// 🛡️ DUAL-LAYER MULTI-DEVICE KOT/BOT DE-DUPLICATION ENGINE
// ❌ KOT / BOT ORDER & ITEM CANCELLATION (VOID) ENGINE INTEGRATED
// 🔒 DYNAMIC TABLE-ORDER CHECKOUT HIDING GUARD (METHOD 01)
// 💳 MULTI-CARD (VISA/MASTER/AMEX/FRIMI) RECONCILIATION READY
// ⚡ ZERO-RACE-CONDITION BILL RESETS & OFFLINE FLOAT ENGINE
// 🚫 100% GHOST-CUSTOMER IMMUNE PERSISTENCE ENGINE
// ==========================================================================

import { get, onValue } from './vendor/firebase.bundle.js';
import { erpState, currentTenant, currentTenantInfo, currentUserRole, activeBillId, setActiveBillId, currentCategoryFilter, setCurrentCategoryFilter } from './state.js';
import { showLiveToast, sendInvoiceViaWhatsApp, showCustomInputModal, getLocalDateString, escapeHTML } from './utils.js';
import { convertRecipeQtyToBaseUnit, getDishStationTarget } from './menu.js';
import { formatReceiptRawText, formatStationOrderTicket, formatCancellationTicket, sendDirectSilentPrint } from './printer.js';

let dbRef = null;
let pushFn = null;
let updateFn = null;
let removeFn = null;
let setFn = null;
let localDBInstance = null;
let transactionFn = null;

let isOfflineSyncInProgress = false;
let isSendingToKitchen = false;
let isProcessingOrder = false;
export let currentDiscountType = "fixed";

// 🔒 TABLE ORDER TAKING MODE
export let isTableOrderMode = false;

export function updatePreBillButtonVisibility() {
  const row = document.getElementById("posKitchenPreBillRow");
  const btnPre = document.getElementById("btnPrePrintBill");
  const isEnabled = !!erpState.settings?.preBillEnabled;
  if (btnPre) {
    if (isEnabled) btnPre.classList.remove("hidden");
    else btnPre.classList.add("hidden");
  }
  if (row) {
    row.className = isEnabled ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-1 gap-1.5";
  }
}

export function setTableOrderMode(val) {
  if (currentUserRole === "waiter") {
    isTableOrderMode = true;
  } else {
    isTableOrderMode = !!val;
  }
  updateCheckoutButtonsVisibility();
}

export function updateCheckoutButtonsVisibility() {
  const wrapper = document.getElementById("posCheckoutActionsWrapper");
  const directRow = document.getElementById("posDirectCheckoutRow");
  const twoStepBox = document.getElementById("posTwoStepCheckoutBox");
  const printFinalCb = document.getElementById("settlePrintFinalReceiptCb");
  let noticeEl = document.getElementById("posTableOrderModeNotice");
  
  if (!noticeEl && wrapper?.parentElement) {
    noticeEl = document.createElement("div");
    noticeEl.id = "posTableOrderModeNotice";
    noticeEl.className = "hidden p-2 rounded-xl bg-amber-50 border border-amber-200 text-center text-xs text-amber-900 font-bold shadow-xs";
    noticeEl.innerHTML = `<i class="fa-solid fa-bell-concierge mr-1 text-amber-600"></i> <span>Order Taking Mode: කෑම තෝරා "Send Kitchen" ඔබන්න. (බිල Settle කිරීම Cashier කවුන්ටරයෙන් පමණි)</span>`;
    wrapper.parentElement.appendChild(noticeEl);
  }
  
  const floatBtn = document.getElementById("btnOpenShiftFloat");
  const discRowWrap = document.getElementById("posDiscountRowWrapper");
  const isWaiterRestricted = (currentUserRole === "waiter") || isTableOrderMode;
  if (isWaiterRestricted) {
    if (wrapper) wrapper.classList.add("hidden");
    if (floatBtn) floatBtn.classList.add("hidden");
    if (discRowWrap && currentUserRole === "waiter") discRowWrap.classList.add("hidden");
    if (noticeEl) noticeEl.classList.remove("hidden");
    return;
  }

  if (wrapper) wrapper.classList.remove("hidden");
  if (floatBtn) floatBtn.classList.remove("hidden");
  if (discRowWrap) discRowWrap.classList.remove("hidden");
  if (noticeEl) noticeEl.classList.add("hidden");
  
  const isTwoStep = (erpState.settings?.billSettleMode === "two_step");
  if (isTwoStep) {
    if (directRow) directRow.classList.add("hidden");
    if (twoStepBox) twoStepBox.classList.remove("hidden");
    if (printFinalCb) {
      const savedPref = localStorage.getItem("pos_settle_print_final");
      printFinalCb.checked = (savedPref !== "0");
    }
  } else {
    if (twoStepBox) twoStepBox.classList.add("hidden");
    if (directRow) directRow.classList.remove("hidden");
  }
}

// Sidebar Listener
setTimeout(() => {
  document.getElementById("nav-pos")?.addEventListener("click", () => {
    setTableOrderMode(false);
  });
}, 300);

// Helper: Check Firebase Auth Session
function isAuthReady() {
  return !!(window.authInstance && window.authInstance.currentUser);
}

// Dual-Screen Web BroadcastChannel Fallback
const cfdBroadcastChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel("restaurant_customer_display") : null;

// Lock timer for Customer Display
let cfdSettledHoldUntil = 0;

// 🛡️ BACKGROUND FIFO PRINT QUEUE
let printJobQueue = [];
let isProcessingPrintQueue = false;

async function processPrintJobQueue() {
  if (isProcessingPrintQueue || printJobQueue.length === 0) return;
  isProcessingPrintQueue = true;

  while (printJobQueue.length > 0) {
    const currentJob = printJobQueue.shift();
    try {
      if (typeof currentJob === "function") {
        await currentJob();
      }
    } catch (err) {
      console.error("Print queue job execution error:", err);
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }

  isProcessingPrintQueue = false;
}

export function enqueuePrintJob(jobFn) {
  printJobQueue.push(jobFn);
  processPrintJobQueue();
}

export function initPosContext(dbRefInstance, pushMethod, updateMethod, removeMethod, setMethod, localDB, runTransactionMethod = null) {
  dbRef = dbRefInstance;
  pushFn = pushMethod;
  updateFn = updateMethod;
  removeFn = removeMethod;
  setFn = setMethod;
  localDBInstance = localDB;
  transactionFn = runTransactionMethod;
}

// 🖥️ DUAL SCREEN LIVE SYNC DISPATCHER
export function syncLiveCustomerDisplay(isSettled = false, paymentData = null) {
  const nowMs = Date.now();

  if (isSettled) {
    cfdSettledHoldUntil = nowMs + 10000;
  } else if (nowMs < cfdSettledHoldUntil) {
    return;
  }

  const currentBill = getActiveBillData();
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : (currentBill.discountVal || 0)) || 0;
  const oType = document.getElementById("orderType")?.value || currentBill.orderType || "Dine-in";
  
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyRedeemed = parseFloat(redeemIn ? redeemIn.value : (currentBill.loyaltyPointsRedeemed || 0)) || 0;

  const totals = calculateOrderTotals(currentBill.cart || [], currentDiscountType, discVal, oType, loyaltyRedeemed);

  const payload = {
    hotelName: currentTenantInfo?.hotelName || "Restaurant ERP",
    footerNote: currentTenantInfo?.footerNote || "*** Thank You! Please Visit Us Again ***",
    cart: isSettled ? (paymentData?.items || currentBill.cart || []) : (currentBill.cart || []),
    subtotal: totals.subtotal,
    discountAmount: totals.discountAmount + (totals.loyaltyDiscount || 0),
    scAmount: totals.scAmount,
    vatAmount: totals.vatAmount,
    cslAmount: totals.cslAmount,
    netTotal: totals.netTotal,
    isSettled: isSettled,
    paymentMethod: paymentData ? paymentData.method : (currentBill.selectedPayMethod || "cash"),
    cashTendered: paymentData ? paymentData.cashTendered : parseFloat(document.getElementById("cashTendered")?.value || 0),
    change: paymentData ? paymentData.change : parseFloat(document.getElementById("cashChangeVal")?.innerText?.replace(/[^\d.]/g, '') || 0)
  };

  if (window.electronAPI && window.electronAPI.syncCustomerDisplay) {
    window.electronAPI.syncCustomerDisplay(payload);
  }

  if (cfdBroadcastChannel) {
    cfdBroadcastChannel.postMessage(payload);
  }
}

function getEffectivePrinters() {
  return window.getEffectivePrintersConfig ? window.getEffectivePrintersConfig() : (erpState.settings?.printers || {});
}

function shouldRelayKotToMain() {
  const isDesktopPrinterHost = !!(window.electronAPI && window.electronAPI.printSilent);
  if (!isDesktopPrinterHost) return true;
  if (window.isSecondaryCashierPC && window.isSecondaryCashierPC()) {
    const mode = window.getSecondaryKotMode ? window.getSecondaryKotMode() : "relay_to_main";
    return mode === "relay_to_main";
  }
  return false;
}

// 🔒 UNIQUE COLLISION-PROOF NUMBER GENERATORS (MULTI-PC + MULTI-MOBILE SAFE)
export function generateCollisionProofInvoiceNumber() {
  const dStr = getLocalDateString().replace(/-/g, '').slice(2);
  const now = new Date();
  const timePart = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0') + String(now.getSeconds()).padStart(2, '0');
  const termCode = (window.getTerminalCode ? window.getTerminalCode() : "P1").replace(/[^A-Z0-9]/gi, "").slice(0, 3).toUpperCase();
  const salt = String(Math.floor(10 + Math.random() * 90));
  return `INV-${dStr}-${timePart}${termCode}${salt}`;
}

export function generateCollisionProofEstimateNumber() {
  const now = new Date();
  const timePart = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0') + String(now.getSeconds()).padStart(2, '0');
  const termCode = (window.getTerminalCode ? window.getTerminalCode() : "P1").replace(/[^A-Z0-9]/gi, "").slice(0, 3).toUpperCase();
  const salt = String(Math.floor(100 + Math.random() * 900));
  return `EST-${timePart}-${termCode}${salt}`;
}

export function isCurrentBillLocked() {
  return !!getActiveBillData().guestBillPrinted;
}
window.isCurrentBillLocked = isCurrentBillLocked;

export function setDiscountType(type, skipLockCheck = false) {
  if (!skipLockCheck && isCurrentBillLocked()) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Settle කරන තෙක් Discount වෙනස් කළ නොහැක.", "warning", "fa-lock");
    return;
  }
  currentDiscountType = type;
  const fixBtn = document.getElementById("discTypeFixedBtn");
  const pctBtn = document.getElementById("discTypePercentBtn");
  
  if (type === "fixed") {
    if (fixBtn) fixBtn.className = "px-2 py-0.5 rounded text-[10px] font-bold bg-purple-600 text-white shadow-xs cursor-pointer";
    if (pctBtn) pctBtn.className = "px-2 py-0.5 rounded text-[10px] font-bold bg-gray-200 text-gray-700 cursor-pointer";
  } else {
    if (pctBtn) pctBtn.className = "px-2 py-0.5 rounded text-[10px] font-bold bg-purple-600 text-white shadow-xs cursor-pointer";
    if (fixBtn) fixBtn.className = "px-2 py-0.5 rounded text-[10px] font-bold bg-gray-200 text-gray-700 cursor-pointer";
  }
  
  recalculateCartTotalsUI();
}

export function getActiveBillData() {
  if (erpState.activeBills && erpState.activeBills[activeBillId]) {
    return erpState.activeBills[activeBillId];
  }
  return {
    name: "Bill #1",
    orderType: "Dine-in",
    tableNo: "",
    waiterName: "",
    customerId: "",
    customerName: "",
    customerPhone: "",
    cart: [],
    discountType: "fixed",
    discountVal: 0,
    loyaltyPointsRedeemed: 0,
    selectedPayMethod: "cash",
    guestBillPrinted: false,
    pendingInvoiceNumber: ""
  };
}

export async function persistActiveBillToCloud(updatedObj) {
  if (!erpState.activeBills) erpState.activeBills = {};
  const termId = window.getTerminalId ? window.getTerminalId() : "";
  const termCode = window.getTerminalCode ? window.getTerminalCode() : "C1";
  if (!erpState.activeBills[activeBillId]) {
    erpState.activeBills[activeBillId] = {
      name: `${termCode} Bill`,
      orderType: "Dine-in",
      tableNo: "",
      waiterName: "",
      cart: [],
      discountType: "fixed",
      discountVal: 0,
      selectedPayMethod: "cash",
      ownerTerminalId: termId,
      ownerLabel: termCode
    };
  }
  Object.assign(erpState.activeBills[activeBillId], updatedObj, {
    updatedAt: new Date().toISOString()
  });
  
  if (!currentTenant || !activeBillId || !dbRef || !updateFn) return;
  
  const bill = erpState.activeBills[activeBillId];
  const hasRealContent = (Array.isArray(bill.cart) && bill.cart.length > 0) || !!(bill.tableNo && bill.tableNo.trim()) || !!bill.guestBillPrinted;
  if (bill._isLocalDraft && !hasRealContent) {
    try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
    return;
  }

  const wasLocalDraft = !!bill._isLocalDraft;
  delete bill._isLocalDraft;

  const isDesktopPC = !!(window.electronAPI && window.electronAPI.printSilent);
  const billSnapshot = { ...bill };
  delete billSnapshot._isLocalDraft;
  delete billSnapshot._cloudSynced;
  
  if (window.isRealCloudReady && window.isRealCloudReady()) {
    try {
      if (wasLocalDraft && setFn) {
        await setFn(dbRef(`tenants/${currentTenant}/activeBills/${activeBillId}`), billSnapshot).catch(() => {});
        bill._cloudSynced = true;
      } else {
        const cleanPatch = { ...updatedObj, updatedAt: new Date().toISOString() };
        delete cleanPatch._isLocalDraft;
        delete cleanPatch._cloudSynced;
        updateFn(dbRef(`tenants/${currentTenant}/activeBills/${activeBillId}`), cleanPatch).catch(() => {});
      }
    } catch (err) {
      console.warn("Active bill sync queued offline:", err.message);
    }
  } else if (isDesktopPC && window.electronAPI && window.electronAPI.vaultSaveDirtyBill) {
    // Main PC එක Offline වෙලාවක Open Bill එකකට කෑම දැම්මොත් Hard Disk Vault එකේ ආරක්ෂා කරයි
    window.electronAPI.vaultSaveDirtyBill({
      tenantId: currentTenant,
      billKey: activeBillId,
      billData: billSnapshot,
      tableNo: billSnapshot.tableNo || "",
      updatedAt: new Date().toISOString()
    }).catch(() => {});
  }
  try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
}

export async function addNewBillTab() {
  cfdSettledHoldUntil = 0;
  setTableOrderMode(false);
  const termId = window.getTerminalId ? window.getTerminalId() : "";
  const termCode = window.getTerminalCode ? window.getTerminalCode() : "C1";
  const myCount = Object.values(erpState.activeBills || {}).filter(b => !b.tableNo && (!b.ownerTerminalId || b.ownerTerminalId === termId)).length + 1;
  const newKey = `bill_${Date.now()}_${termCode.toLowerCase()}_${Math.floor(10 + Math.random() * 89)}`;

  const newBillPayload = {
    name: `${termCode} #${myCount}`,
    orderType: "Dine-in",
    tableNo: "",
    waiterName: "",
    customerId: "",
    customerName: "",
    customerPhone: "",
    cart: [],
    discountType: "fixed",
    discountVal: 0,
    loyaltyPointsRedeemed: 0,
    selectedPayMethod: "cash",
    ownerTerminalId: termId,
    ownerLabel: termCode,
    _isLocalDraft: true,
    updatedAt: new Date().toISOString()
  };

  if (!erpState.activeBills) erpState.activeBills = {};
  erpState.activeBills[newKey] = newBillPayload;
  setActiveBillId(newKey);
  renderBillTabsBar();
  syncActiveBillToFormUI();

  try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
}

export function switchBillTab(key) {
  cfdSettledHoldUntil = 0;
  setTableOrderMode(false);
  setActiveBillId(key);
  renderBillTabsBar();
  syncActiveBillToFormUI();
}

function extractTableNum(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (!s) return null;
  const m = s.match(/^(?:table|tbl|t)?[\s\-_#]*0*(\d+)$/i);
  if (m) return `num_${parseInt(m[1], 10)}`;
  return `str_${s.toLowerCase()}`;
}

export async function closeBillTab(key, ev) {
  if (ev) ev.stopPropagation();
  const keys = Object.keys(erpState.activeBills || {});
  if (keys.length <= 1) {
    showLiveToast("ℹ️ Bill Tab Notice", "අවම වශයෙන් එක් Bill Tab එකක්වත් තිබිය යුතුය.", "info", "fa-circle-info");
    return;
  }
  
  const b = erpState.activeBills[key];
  if (!b) return;
  
  if (b.guestBillPrinted) {
    showLiveToast("🔒 බිල Lock කර ඇත!", `${b.name} සඳහා Guest Bill එක දැනටමත් Print කර ඇත. Payment Method තෝරා Settle Payment කිරීමෙන් පමණක් මෙය ඉවත් කළ හැක!`, "warning", "fa-lock");
    return;
  }
  
  const cartList = b.cart || [];
  const hasSentItems = cartList.some(i => (parseInt(i.sentQty) || 0) > 0);
  
  if (hasSentItems) {
    const confirmMsg = `⚠️ ${b.name} හි කුස්සියට/බාර් එකට යැවූ කෑම (Sent KOT/BOT) අඩංගුයි. මෙම Tab එක වැසීමට නම් සියලුම ඇණවුම් අවලංගු (Cancel KOT/BOT) කළ යුතුය. ඉදිරියට යාමට අවශ්‍යද?`;
    if (!confirm(confirmMsg)) return;
    
    const reason = await showCustomInputModal(
      "Cancel Table Order & Close Tab",
      "උදා: Table Cancelled / Wrong Table",
      "",
      `Table ${b.tableNo || 'N/A'} හි මුළු ඇණවුමම අවලංගු කිරීමට හේතුව ඇතුළත් කරන්න`,
      "fa-ban"
    );
    
    if (!reason || !reason.trim()) {
      showLiveToast("ℹ️ Action Cancelled", "හේතුවක් ඇතුළත් නොකළ බැවින් Tab එක වැසීම නැවතුණි.", "info", "fa-circle-info");
      return;
    }
    
    const cancelReason = reason.trim();
    const staffName = b.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
    const kitchenCancelItems = [];
    const kitchen2CancelItems = [];
    const barCancelItems = [];
    
    for (const item of cartList) {
      const sentQ = parseInt(item.sentQty) || 0;
      if (sentQ > 0) {
        const expandedCancels = expandCartItemToKitchenItems(item, sentQ, { isCancel: true, reason: cancelReason });
        expandedCancels.forEach(pItem => {
          if (pItem.station === "bar") barCancelItems.push(pItem);
          else if (pItem.station === "kitchen2") kitchen2CancelItems.push(pItem);
          else kitchenCancelItems.push(pItem);
        });
      }
    }
    
    if (!shouldRelayKotToMain()) {
      enqueuePrintJob(async () => {
        const pr = getEffectivePrinters();
        const kitchenPrinter = (pr.p2?.device || pr.p1?.device || "").trim();
        const kitchen2Printer = (pr.p6?.device || kitchenPrinter || pr.p1?.device || "").trim();
        const barPrinter = (pr.p3?.device || kitchenPrinter || pr.p1?.device || "").trim();
        let lastPrintedDev = "";

        const printCancelGroup = async (items, printerDev, ticketType) => {
          if (items.length === 0) return;
          if (lastPrintedDev && printerDev && lastPrintedDev.toLowerCase() === printerDev.toLowerCase()) {
            await new Promise(resolve => setTimeout(resolve, 450));
          }
          const htmlSlip = formatCancellationTicket({
            tableNo: b.tableNo || "N/A",
            orderType: b.orderType || "Dine-in",
            waiterName: staffName,
            timestamp: new Date().toISOString(),
            items
          }, ticketType);
          await sendDirectSilentPrint(printerDev, htmlSlip);
          lastPrintedDev = printerDev;
        };

        await printCancelGroup(kitchenCancelItems, kitchenPrinter, "KOT");
        await printCancelGroup(kitchen2CancelItems, kitchen2Printer, "KOT2");
        await printCancelGroup(barCancelItems, barPrinter, "BOT");
      });
    } else {
      showLiveToast("🖨️ Sending Cancel Slip...", "Main PC #1 එකෙන් Cancel Slip එක Print වෙමින් පවතී...", "info", "fa-spinner fa-spin");
      const allCancelItems = [...kitchenCancelItems, ...kitchen2CancelItems, ...barCancelItems];
      const ackOk = await sendMobileCancelPrintAndWaitAck(allCancelItems, b);
      if (!ackOk) return;
    }
    
    for (const item of [...kitchenCancelItems, ...kitchen2CancelItems, ...barCancelItems]) {
      await markKDSItemAsCancelled(b.tableNo, item.dishId, item.name, item.qty, cancelReason);
    }
    
    showLiveToast("❌ Order Cancelled", "සියලුම කෑම අවලංගු කර කුස්සියට හා බාර් එකට දැනුම් දෙන ලදී.", "warning", "fa-ban");
  } else if (cartList.length > 0) {
    if (!confirm(`${b.name} හි කෑම ඇණවුම් අඩංගුයි. මෙම බිල ඉවත් කිරීමට අවශ්‍යද?`)) {
      return;
    }
  }
  
  if (b.tableNo) {
    const allTablesToRelease = [b.tableNo, ...(b.mergedTables || [])];
    allTablesToRelease.forEach(tblNumStr => {
      const tNum = extractTableNum(tblNumStr);
      const hasOtherBillsOnTable = Object.entries(erpState.activeBills || {}).some(
        ([k, bill]) => k !== key && (extractTableNum(bill.tableNo) === tNum || (bill.mergedTables && bill.mergedTables.some(m => extractTableNum(m) === tNum))) && bill.cart && bill.cart.length > 0
      );
      if (!hasOtherBillsOnTable) {
        const matchedTable = Object.entries(erpState.tables || {}).find(([id, t]) => extractTableNum(t.tableNo) === tNum);
        if (matchedTable) {
          matchedTable[1].status = "Available";
          delete matchedTable[1].mergedInto;
          delete matchedTable[1].mergedWith;
          if (dbRef && updateFn && currentTenant && (window.isRealCloudReady ? window.isRealCloudReady() : (navigator.onLine && isAuthReady()))) {
            updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), {
              status: "Available",
              mergedInto: null,
              mergedWith: null
            }).catch(() => {});
          }
        }
      }
    });
  }
  
  delete erpState.activeBills[key];
  
  if (window.electronAPI && window.electronAPI.vaultClearDirtyBill && currentTenant) {
    window.electronAPI.vaultClearDirtyBill({ tenantId: currentTenant, billKey: key }).catch(() => {});
  }
  try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
  try { localStorage.setItem("cached_erp_tables", JSON.stringify(erpState.tables)); } catch (e) {}
  
  if (dbRef && removeFn && currentTenant && (window.isRealCloudReady ? window.isRealCloudReady() : (navigator.onLine && isAuthReady()))) {
    try {
      removeFn(dbRef(`tenants/${currentTenant}/activeBills/${key}`)).catch(() => {});
    } catch (e) {}
  }
  if (activeBillId === key) {
    const remain = Object.keys(erpState.activeBills);
    setActiveBillId(remain[0]);
  }
  renderBillTabsBar();
  syncActiveBillToFormUI();
}

export function renderBillTabsBar() {
  const container = document.getElementById("billTabsList");
  if (!container) return;
  container.innerHTML = "";
  
  const allActiveBills = Object.entries(erpState.activeBills || {});
  
  allActiveBills.forEach(([key, billObj]) => {
    const isCurrent = key === activeBillId;
    const cartArr = billObj.cart || [];
    const itemCount = cartArr.reduce((total, i) => total + (parseInt(i.qty) || 0), 0);
    const hasActiveOrders = itemCount > 0;
    const isMergedBill = Array.isArray(billObj.mergedTables) && billObj.mergedTables.length > 0;
    
    const tabBtn = document.createElement("div");
    tabBtn.className = `px-2.5 py-1 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 border select-none transition ${
      isCurrent 
        ? isMergedBill ? "bg-purple-700 text-white border-purple-700 shadow-sm" : "bg-blue-600 text-white border-blue-600 shadow-sm" 
        : isMergedBill
          ? "bg-purple-50 text-purple-900 border-purple-300 hover:bg-purple-100"
          : hasActiveOrders
            ? "bg-yellow-50 text-yellow-900 border-yellow-300 hover:bg-yellow-100"
            : "bg-gray-100 text-gray-600 border-gray-200 hover:bg-gray-200"
    }`;
    tabBtn.onclick = () => switchBillTab(key);
    
    let label = billObj.tableNo ? `Table ${billObj.tableNo}` : billObj.name;
if (isMergedBill) {
  label = `🔗 Table ${billObj.tableNo} (+${billObj.mergedTables.join(', +')})`;
}
const isGuestBillPrinted = !!billObj.guestBillPrinted;
const myTermId = window.getTerminalId ? window.getTerminalId() : "";
const otherOwnerBadge = (!billObj.tableNo && billObj.ownerLabel && billObj.ownerTerminalId && billObj.ownerTerminalId !== myTermId)
  ? `<span class="text-[8px] px-1 rounded bg-slate-200 text-slate-700 font-black">${escapeHTML(billObj.ownerLabel)}</span>`
  : "";

tabBtn.innerHTML = `
      <div class="flex items-center gap-1">
        ${isGuestBillPrinted ? `<span title="Guest Bill Printed - Awaiting Payment">🧾</span>` : (hasActiveOrders ? `<span class="w-2 h-2 rounded-full ${isCurrent ? 'bg-white' : isMergedBill ? 'bg-purple-600' : 'bg-yellow-500'} animate-pulse"></span>` : '')}
        ${otherOwnerBadge}
        <span>${label}</span>
      </div>
      <span class="text-[9px] px-1.5 py-0.2 rounded-full font-black ${isCurrent ? 'bg-black/30 text-white' : 'bg-gray-200 text-gray-800'}">${itemCount}</span>
      ${(allActiveBills.length > 1 && !isGuestBillPrinted) ? `<i class="fa-solid fa-xmark hover:text-red-400 text-xs ml-0.5 p-0.5 cursor-pointer" onclick="closeBillTab('${key}', event)"></i>` : ""}
    `;
    container.appendChild(tabBtn);
  });
}

// 🛡️ SYNC BILL TO FORM UI (100% GHOST CUSTOMER RESET FIXED)
export function syncActiveBillToFormUI() {
  const currentBill = getActiveBillData();
  const oType = document.getElementById("orderType");
  const oTab = document.getElementById("orderTable");
  const bTitle = document.getElementById("currentBillTitle");
  const bSub = document.getElementById("currentBillSubtitle");
  const discIn = document.getElementById("cartDiscountInput");

  const activeEl = document.activeElement;

  if (oType && activeEl !== oType) oType.value = currentBill.orderType || "Dine-in";
  if (oTab && activeEl !== oTab) oTab.value = currentBill.tableNo || "";
  if (discIn && activeEl !== discIn) discIn.value = currentBill.discountVal || "";

  setDiscountType(currentBill.discountType || "fixed", true);

const label = currentBill.tableNo ? `Table ${currentBill.tableNo}` : currentBill.name;
if (bTitle) bTitle.innerHTML = `<i class="fa-solid fa-receipt text-blue-600"></i> ${label}`;
if (bSub) bSub.innerText = `${currentBill.orderType} (Table: ${currentBill.tableNo || 'N/A'}${currentBill.waiterName ? ' | ' + currentBill.waiterName : ''})`;

// 🛡️ Clean Customer CRM Linking (No stale text retention)
refreshPosAttachedCustomerUI();

// 🔒 STRICT 2-STEP LOCKDOWN: When Guest Bill is printed, EVERYTHING on Cart is strictly locked until Settled!
const isLocked = !!currentBill.guestBillPrinted;
const banner = document.getElementById("posGuestBillPrintedBanner");
const noLbl = document.getElementById("posGuestBillNoLabel");
const clearBtn = document.getElementById("btnClearCurrentCart");
const custSearchIn = document.getElementById("posCustomerSearchInput");
const fixBtn = document.getElementById("discTypeFixedBtn");
const pctBtn = document.getElementById("discTypePercentBtn");
const badgeContainer = document.getElementById("posSelectedCustomerBadge");
const redeemInput = document.getElementById("cartLoyaltyRedeemInput");
const custRemoveBtn = badgeContainer?.querySelector("button");

if (oType) oType.disabled = isLocked;
if (oTab) oTab.disabled = isLocked;
if (discIn) discIn.disabled = isLocked;
if (redeemInput) redeemInput.disabled = isLocked;
if (custSearchIn) custSearchIn.disabled = isLocked;
if (fixBtn) fixBtn.disabled = isLocked;
if (pctBtn) pctBtn.disabled = isLocked;
if (custRemoveBtn) custRemoveBtn.classList.toggle("hidden", isLocked);

if (isLocked) {
  if (banner) banner.classList.remove("hidden");
  if (noLbl) noLbl.innerText = (currentBill.pendingInvoiceNumber || "").replace(/^INV-/, "") || "Printed";
  if (clearBtn) {
    clearBtn.className = "text-[11px] bg-gray-200 text-gray-400 font-extrabold px-2 py-1 rounded-lg border border-gray-300 cursor-not-allowed";
    clearBtn.title = "Guest Bill Printed - Payment Settle කරන තෙක් Clear කළ නොහැක";
  }
} else {
  if (banner) banner.classList.add("hidden");
  if (clearBtn) {
    clearBtn.className = "text-[11px] bg-red-50 text-red-600 hover:bg-red-100 font-extrabold px-2 py-1 rounded-lg border border-red-200 transition cursor-pointer active:scale-95";
    clearBtn.title = "Clear Cart";
  }
}

selectPayMethod(currentBill.selectedPayMethod || "cash", false);
renderCartItemsUI();
syncLiveCustomerDisplay();
updateCheckoutButtonsVisibility();
}

export function refreshPosAttachedCustomerUI() {
  const currentBill = getActiveBillData();
  const activeEl = document.activeElement;
  const badgeContainer = document.getElementById("posSelectedCustomerBadge");
  const nameLabel = document.getElementById("posSelectedCustomerName");
  const pointsBadge = document.getElementById("posSelectedCustomerPoints");
  const hiddenId = document.getElementById("posAttachedCustomerId");
  const redeemBox = document.getElementById("posLoyaltyRedeemBox");
  const redeemInput = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyEnabled = erpState.settings?.loyaltyEnabled !== false;

  if (currentBill.customerId && erpState.customers && erpState.customers[currentBill.customerId]) {
    const cust = erpState.customers[currentBill.customerId];
    const pts = Math.max(0, Math.round(parseFloat(cust.loyaltyPoints || 0) * 100) / 100);
    if (hiddenId) hiddenId.value = currentBill.customerId;
    if (nameLabel) nameLabel.innerText = `${cust.name} (${cust.phone})`;
    if (pointsBadge) pointsBadge.innerText = `⭐ ${pts} Points Available`;
    if (badgeContainer) badgeContainer.classList.remove("hidden");
    if (redeemBox) {
      if (loyaltyEnabled) redeemBox.classList.remove("hidden");
      else redeemBox.classList.add("hidden");
    }
    if (redeemInput) {
      redeemInput.max = pts;
      if (activeEl !== redeemInput) {
        redeemInput.value = loyaltyEnabled ? (currentBill.loyaltyPointsRedeemed || "") : "";
      }
    }
  } else {
    if (badgeContainer) badgeContainer.classList.add("hidden");
    if (redeemBox) redeemBox.classList.add("hidden");
    if (hiddenId) hiddenId.value = "";
    if (nameLabel) nameLabel.innerText = "";
    if (pointsBadge) pointsBadge.innerText = "";
    if (redeemInput && activeEl !== redeemInput) redeemInput.value = "";
  }
}

export async function updateCurrentBillSettings() {
    const currentBill = getActiveBillData();
    if (currentBill.guestBillPrinted) {
      const oTypeEl = document.getElementById("orderType");
      const oTabEl = document.getElementById("orderTable");
      if (oTypeEl) oTypeEl.value = currentBill.orderType || "Dine-in";
      if (oTabEl) oTabEl.value = currentBill.tableNo || "";
      showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Settle කරන තෙක් Order Type හෝ Table වෙනස් කළ නොහැක.", "warning", "fa-lock");
      return;
    }
    const orderType = document.getElementById("orderType")?.value || "Dine-in";
let tableNo = document.getElementById("orderTable")?.value.trim() || "";
if (tableNo) {
  const mTbl = Object.values(erpState.tables || {}).find(t => window.isSameTable ? window.isSameTable(t.tableNo, tableNo) : String(t.tableNo) === tableNo);
  if (mTbl && mTbl.status === "Merged" && mTbl.mergedInto) {
    tableNo = mTbl.mergedInto;
    const oTabEl = document.getElementById("orderTable");
    if (oTabEl) oTabEl.value = tableNo;
    showLiveToast("🔗 Merged Table", `Table ${mTbl.tableNo} එක Table ${tableNo} සමඟ Merge කර ඇත.`, "info", "fa-object-group");
  }
}

let matchedWaiter = "";
  if (tableNo) {
    const tObj = Object.values(erpState.tables || {}).find(t => t.tableNo === tableNo);
    if (tObj && tObj.assignedWaiter) {
      matchedWaiter = tObj.assignedWaiter;
    }
  }
  
  const bTitle = document.getElementById("currentBillTitle");
  const bSub = document.getElementById("currentBillSubtitle");
  const label = tableNo ? `Table ${tableNo}` : (getActiveBillData().name || "Bill #1");
  if (bTitle) bTitle.innerHTML = `<i class="fa-solid fa-receipt text-blue-600"></i> ${label}`;
  if (bSub) bSub.innerText = `${orderType} (Table: ${tableNo || 'N/A'}${matchedWaiter ? ' | ' + matchedWaiter : ''})`;
  
  await persistActiveBillToCloud({
    orderType: orderType,
    tableNo: tableNo,
    waiterName: matchedWaiter
  });
  
  if (tableNo) {
    const matchedTable = Object.entries(erpState.tables || {}).find(([id, t]) => t.tableNo === tableNo);
    if (matchedTable) {
      matchedTable[1].status = "Occupied";
      if (dbRef && updateFn && currentTenant && navigator.onLine && isAuthReady()) {
        updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), { status: "Occupied" }).catch(() => {});
      }
    }
  }
  
  renderBillTabsBar();
  recalculateCartTotalsUI();
}

export function onPosSearchInput() {
  renderPOSDishesGrid();
}

export function filterPosByCategory(categoryName) {
  setCurrentCategoryFilter(categoryName);
  renderDishCategoriesFilterUI();
  renderPOSDishesGrid();
}

const POS_COLOR_PALETTE = [
  { solidBg: "#2563eb", softBg: "#eff6ff", border: "#93c5fd", text: "#1e3a8a", badgeBg: "#dbeafe", badgeText: "#1d4ed8" }, // Blue
  { solidBg: "#d97706", softBg: "#fffbeb", border: "#fcd34d", text: "#78350f", badgeBg: "#fef3c7", badgeText: "#b45309" }, // Amber
  { solidBg: "#059669", softBg: "#ecfdf5", border: "#6ee7b7", text: "#064e3b", badgeBg: "#d1fae5", badgeText: "#047857" }, // Emerald
  { solidBg: "#7c3aed", softBg: "#f5f3ff", border: "#c4b5fd", text: "#4c1d95", badgeBg: "#ede9fe", badgeText: "#6d28d9" }, // Purple
  { solidBg: "#e11d48", softBg: "#fff1f2", border: "#fda4af", text: "#881337", badgeBg: "#ffe4e6", badgeText: "#be123c" }, // Rose
  { solidBg: "#0d9488", softBg: "#f0fdfa", border: "#5eead4", text: "#134e4a", badgeBg: "#ccfbf1", badgeText: "#0f766e" }, // Teal
  { solidBg: "#4f46e5", softBg: "#eef2ff", border: "#a5b4fc", text: "#312e81", badgeBg: "#e0e7ff", badgeText: "#4338ca" }, // Indigo
  { solidBg: "#ea580c", softBg: "#fff7ed", border: "#fdba74", text: "#7c2d12", badgeBg: "#ffedd5", badgeText: "#c2410c" } // Orange
];

function getCategoryColorTheme(categoryName) {
  const cleanName = (categoryName || "").toLowerCase().trim();
  const cats = Object.values(erpState.dishCategories || {});
  const idx = cats.findIndex(c => (c.name || "").toLowerCase().trim() === cleanName);
  if (idx >= 0) {
    return POS_COLOR_PALETTE[idx % POS_COLOR_PALETTE.length];
  }
  let hash = 0;
  for (let i = 0; i < cleanName.length; i++) {
    hash = cleanName.charCodeAt(i) + ((hash << 5) - hash);
  }
  return POS_COLOR_PALETTE[Math.abs(hash) % POS_COLOR_PALETTE.length];
}

export function renderDishCategoriesFilterUI() {
  const container = document.getElementById("categoryFilters");
  if (!container) return;
  container.innerHTML = "";
  
const isAllActive = currentCategoryFilter === "ALL";
const allButton = document.createElement("button");
allButton.className = "rounded-2xl whitespace-nowrap font-black transition cursor-pointer active:scale-95";
allButton.style.cssText = isAllActive ?
  "padding: 12px 20px; font-size: 15px; background-color: #0f172a; color: #ffffff; border: 2px solid #0f172a; box-shadow: 0 4px 10px rgba(0,0,0,0.2);" :
  "padding: 12px 20px; font-size: 15px; background-color: #ffffff; color: #1e293b; border: 2px solid #cbd5e1;";
allButton.innerText = "All Items";
allButton.onclick = () => filterPosByCategory("ALL");
container.appendChild(allButton);

Object.entries(erpState.dishCategories || {}).forEach(([id, cat]) => {
  const theme = getCategoryColorTheme(cat.name);
  const isActive = currentCategoryFilter === cat.name;
  const b = document.createElement("button");
  b.className = "rounded-2xl whitespace-nowrap font-black transition cursor-pointer active:scale-95";
  b.style.cssText = isActive ?
    `padding: 12px 20px; font-size: 15px; background-color: ${theme.solidBg}; color: #ffffff; border: 2px solid #0f172a; box-shadow: 0 4px 10px rgba(0,0,0,0.2);` :
    `padding: 12px 20px; font-size: 15px; background-color: ${theme.badgeBg}; color: ${theme.text}; border: 2px solid ${theme.border};`;
  b.innerText = cat.name;
  b.onclick = () => filterPosByCategory(cat.name);
  container.appendChild(b);
});
}

export function checkDishStockAvailability(dish) {
  if (erpState.settings?.inventoryMode === "issue") {
    return { isAvailable: true, portionsLeft: 999, outMaterialName: "" };
  }

  if (!dish.ingredients || !Array.isArray(dish.ingredients) || dish.ingredients.length === 0) {
    return { isAvailable: true, portionsLeft: 999, outMaterialName: "" };
  }

  let minPortions = 999999;
  let outMaterial = "";

  for (const ing of dish.ingredients) {
    const raw = erpState.rawItems[ing.rawId];
    if (!raw) continue;

    const availableStock = parseFloat(raw.stock || 0);
    const convertedPerPortion = convertRecipeQtyToBaseUnit(raw.unit, ing.qty, ing.unit);

    if (convertedPerPortion > 0) {
      const portions = Math.floor(availableStock / convertedPerPortion);
      if (portions < minPortions) {
        minPortions = portions;
        outMaterial = raw.name;
      }
    }
  }

  return {
    isAvailable: minPortions > 0,
    portionsLeft: minPortions === 999999 ? 999 : minPortions,
    outMaterialName: outMaterial
  };
}

export function renderPOSDishesGrid() {
  syncPromoCodesDatalist();
  const container = document.getElementById("posGrid");
  const searchInput = document.getElementById("posSearchInput");
  const searchQuery = (searchInput?.value || "").toLowerCase().trim();
  if (!container) return;
  container.innerHTML = "";

  let dishesObj = erpState.dishes || {};
  if (Object.keys(dishesObj).length === 0) {
    try {
      const cached = localStorage.getItem("cached_erp_dishes");
      if (cached) {
        dishesObj = JSON.parse(cached);
        erpState.dishes = dishesObj;
      }
    } catch (e) {}
  }

  const dishesList = Object.entries(dishesObj).filter(([id, dish]) => {
    const matchesCategory = searchQuery 
      ? true 
      : (currentCategoryFilter === "ALL" || (dish.category || "").toLowerCase().trim() === currentCategoryFilter.toLowerCase().trim());

    const dishName = (dish.name || "").toLowerCase();
    const dishCategory = (dish.category || "").toLowerCase();
    const matchesQuery = !searchQuery || dishName.includes(searchQuery) || dishCategory.includes(searchQuery);

    return matchesCategory && matchesQuery;
  });

  if (dishesList.length === 0) {
    container.innerHTML = `<div class="col-span-full py-12 text-center text-xs text-gray-400 bg-white rounded-2xl border border-gray-200">කෑම වර්ග හමු නොවුණි... (Menu එකට කෑම ඇතුළත් කරන්න)</div>`;
    return;
  }

  dishesList.forEach(([dishId, dish]) => {
    const stockInfo = checkDishStockAvailability(dish);
    const isOut = !stockInfo.isAvailable;
    const isLow = stockInfo.isAvailable && stockInfo.portionsLeft <= 3 && stockInfo.portionsLeft > 0;
    const station = getDishStationTarget(dishId);
    const isBar = station === "bar";
    const isKitchen2 = station === "kitchen2";

const theme = getCategoryColorTheme(dish.category);
const cardElem = document.createElement("div");
cardElem.className = `p-2 rounded-xl transition select-none flex flex-col justify-between ${
      isOut 
        ? "bg-gray-100 border-2 border-red-200 opacity-60 cursor-not-allowed" 
        : "shadow-2xs cursor-pointer active:scale-95"
    }`;

if (!isOut) {
  cardElem.style.cssText = `background-color: ${theme.softBg}; border: 1.5px solid ${theme.border}; border-left: 4px solid ${theme.solidBg};`;
}

cardElem.onclick = () => {
  if (isOut) {
    showLiveToast("🚫 Out of Stock", `${dish.name} සඳහා අවශ්‍ය ${stockInfo.outMaterialName} තොග අවසන් වී ඇත!`, "warning", "fa-ban");
    return;
  }
  addDishToActiveCart(dishId, dish);
};

cardElem.innerHTML = `
      <div>
        <div class="flex justify-between items-center gap-1">
          <span style="${isOut ? '' : `background-color: ${theme.badgeBg}; color: ${theme.badgeText};`}" class="text-[8.5px] font-black px-1.5 py-0.2 rounded uppercase truncate">
            ${isBar ? '🍹 ' + (dish.category || 'Bar') : isKitchen2 ? '🔥 ' + (dish.category || 'Kitchen 2') : (dish.category || 'Kitchen')}
          </span>
          ${
            isOut 
              ? `<span class="text-[8px] bg-red-500 text-white font-black px-1 py-0.2 rounded uppercase animate-pulse shrink-0">Out</span>`
              : isLow 
                ? `<span class="text-[8px] bg-yellow-100 text-yellow-800 font-bold px-1 py-0.2 rounded uppercase shrink-0">${stockInfo.portionsLeft} Left</span>`
                : ''
           }
        </div>
        <h4 class="font-bold text-[11px] text-gray-900 mt-1 line-clamp-2 leading-tight">${dish.name}</h4>
      </div>
      <div class="mt-1.5 flex items-center justify-between">
        <span style="${isOut ? '' : `color: ${theme.solidBg};`}" class="font-black text-[11px]">Rs. ${parseFloat(dish.price).toFixed(2)}</span>
        <div style="${isOut ? '' : `background-color: ${theme.solidBg}; color: #ffffff;`}" class="w-5 h-5 rounded-md ${isOut ? 'bg-gray-300 text-gray-500' : ''} flex items-center justify-center text-[10px]">
          <i class="fa-solid ${isOut ? 'fa-ban' : 'fa-plus'}"></i>
        </div>
      </div>
    `;
    container.appendChild(cardElem);
  });
}

function getPromotionsMap() {
  let promos = erpState.promotions || {};
  if (Object.keys(promos).length === 0) {
    try {
      const cached = localStorage.getItem("cached_erp_promotions");
      if (cached) {
        promos = JSON.parse(cached);
        erpState.promotions = promos;
      }
    } catch (e) {}
  }
  return promos;
}

function getPromoComponentsForCartItem(item) {
  if (item && Array.isArray(item.promoComponents) && item.promoComponents.length > 0) {
    return item.promoComponents;
  }
  const pId = item?.promoId || String(item?.dishId || "").replace(/^promo_/, "");
  const promo = getPromotionsMap()[pId];
  return (promo && Array.isArray(promo.components)) ? promo.components : [];
}

function expandCartItemToKitchenItems(item, qtyCount, opts = {}) {
  const baseQty = Math.max(1, parseInt(qtyCount, 10) || 1);
  if (item?.isPromo || String(item?.dishId || "").startsWith("promo_")) {
    const comps = getPromoComponentsForCartItem(item);
    const pCode = item?.promoCode || getPromotionsMap()[item?.promoId || String(item?.dishId || "").replace(/^promo_/, "")]?.code || "PROMO";
    return comps.map(comp => {
      const liveDish = erpState.dishes?.[comp.dishId];
      const compName = liveDish?.name || comp.name || "Dish";
      const compQty = Math.max(1, parseInt(comp.qty, 10) || 1) * baseQty;
      const station = getDishStationTarget(comp.dishId);
      const promoTag = comp.isFree ? `PROMO ${pCode} - FREE` : `PROMO ${pCode}`;
      if (opts.isCancel) {
        return {
          dishId: comp.dishId,
          name: compName,
          qty: compQty,
          reason: opts.reason ? `${opts.reason} [${promoTag}]` : `[${promoTag}]`,
          station
        };
      }
      const userNote = (opts.note !== undefined ? opts.note : item.note) || "";
      return {
        dishId: comp.dishId,
        name: compName,
        qty: compQty,
        note: userNote ? `[${promoTag}] ${userNote}` : `[${promoTag}]`,
        isAddOn: !!opts.isAddOn,
        promoCode: pCode,
        isFreePromoItem: !!comp.isFree,
        station
      };
    });
  }

  const station = getDishStationTarget(item.dishId);
  if (opts.isCancel) {
    return [{
      dishId: item.dishId,
      name: item.name,
      qty: baseQty,
      reason: opts.reason || "",
      station
    }];
  }
  return [{
    dishId: item.dishId,
    name: item.name,
    qty: baseQty,
    note: (opts.note !== undefined ? opts.note : item.note) || "",
    isAddOn: !!opts.isAddOn,
    station
  }];
}

function getCommittedRawQtyAcrossOpenBills() {
  const committedRawQty = {};
  const addDishNeeds = (dId, multQty) => {
    const d = erpState.dishes?.[dId];
    if (!d || !Array.isArray(d.ingredients)) return;
    d.ingredients.forEach(ing => {
      const raw = erpState.rawItems?.[ing.rawId];
      if (!raw) return;
      const perPortion = convertRecipeQtyToBaseUnit(raw.unit, ing.qty, ing.unit);
      if (perPortion > 0) {
        committedRawQty[ing.rawId] = (committedRawQty[ing.rawId] || 0) + (perPortion * multQty);
      }
    });
  };

  Object.values(erpState.activeBills || {}).forEach(bill => {
    (bill.cart || []).forEach(it => {
      const q = parseInt(it.qty, 10) || 0;
      if (q <= 0) return;
      if (it.isPromo || String(it.dishId || "").startsWith("promo_")) {
        const comps = getPromoComponentsForCartItem(it);
        comps.forEach(comp => {
          addDishNeeds(comp.dishId, q * (parseInt(comp.qty, 10) || 1));
        });
      } else {
        addDishNeeds(it.dishId, q);
      }
    });
  });
  return committedRawQty;
}

function canAddMoreOfDishList(dishRequests = [], labelName = "Dish") {
  if (erpState.settings?.inventoryMode === "issue") return true;
  const neededRaw = {};
  for (const req of dishRequests) {
    const dish = erpState.dishes?.[req.dishId];
    if (!dish || !Array.isArray(dish.ingredients)) continue;
    const mult = Math.max(1, parseInt(req.qty, 10) || 1);
    for (const ing of dish.ingredients) {
      const raw = erpState.rawItems?.[ing.rawId];
      if (!raw) continue;
      const perPortion = convertRecipeQtyToBaseUnit(raw.unit, ing.qty, ing.unit);
      if (perPortion > 0) {
        neededRaw[ing.rawId] = (neededRaw[ing.rawId] || 0) + (perPortion * mult);
      }
    }
  }
  const rawEntries = Object.entries(neededRaw);
  if (rawEntries.length === 0) return true;

  const committedRawQty = getCommittedRawQtyAcrossOpenBills();
  for (const [rawId, neededQty] of rawEntries) {
    const raw = erpState.rawItems?.[rawId];
    if (!raw) continue;
    const availableStock = parseFloat(raw.stock || 0);
    const alreadyCommitted = committedRawQty[rawId] || 0;
    if ((alreadyCommitted + neededQty) - availableStock > 1e-6) {
      showLiveToast(
        "🚫 Stock සීමාව ඉක්මවා ඇත",
        `${labelName} සඳහා අවශ්‍ය "${raw.name}" තොගය (Avail: ${availableStock} ${raw.unit}) Open Bills වල ඇණවුම් සමඟ ප්‍රමාණවත් නොවේ!`,
        "warning",
        "fa-ban"
      );
      return false;
    }
  }
  return true;
}

function canAddMoreOfDish(dishId, cartItemOverride = null) {
  if (erpState.settings?.inventoryMode === "issue") return true;
  if (cartItemOverride?.isPromo || String(dishId || "").startsWith("promo_")) {
    const comps = getPromoComponentsForCartItem(cartItemOverride || { dishId });
    return canAddMoreOfDishList(
      comps.map(c => ({ dishId: c.dishId, qty: c.qty || 1 })),
      cartItemOverride?.name || "Promotion"
    );
  }
  const dish = erpState.dishes?.[dishId];
  if (!dish || !dish.ingredients || !Array.isArray(dish.ingredients) || dish.ingredients.length === 0) return true;
  return canAddMoreOfDishList([{ dishId, qty: 1 }], dish.name);
}

export function syncPromoCodesDatalist() {
  const dl = document.getElementById("posPromoCodesDatalist");
  if (!dl) return;
  const promos = getPromotionsMap();
  dl.innerHTML = "";
  Object.values(promos).forEach(p => {
    if (p && p.active !== false && p.code) {
      const opt = document.createElement("option");
      opt.value = p.code;
      opt.label = `${p.name || p.code} - Rs. ${parseFloat(p.price || 0).toFixed(2)}`;
      dl.appendChild(opt);
    }
  });
}

export function openPosPromoQuickPickModal() {
  const modal = document.getElementById("posPromoPickModal");
  const container = document.getElementById("posPromoPickListContainer");
  if (!modal || !container) return;

  const promos = Object.entries(getPromotionsMap()).filter(([, p]) => p && p.active !== false);
  if (promos.length === 0) {
    container.innerHTML = `<p class="text-center text-gray-400 py-8 text-xs bg-gray-50 rounded-xl border border-dashed border-gray-200">දැනට Active Promotions කිසිවක් නැත. Menu -> Promotions / Combos වෙතින් සාදන්න.</p>`;
  } else {
    container.innerHTML = "";
    promos.forEach(([id, p]) => {
      const compsText = (p.components || []).map(c => {
        const dName = erpState.dishes?.[c.dishId]?.name || c.name || "Dish";
        return `${c.qty || 1}x ${dName}${c.isFree ? ' (FREE)' : ''}`;
      }).join(" + ");
      const card = document.createElement("button");
      card.type = "button";
      card.className = "w-full text-left p-3 rounded-xl bg-amber-50/70 hover:bg-amber-100 border border-amber-200 space-y-1 transition cursor-pointer active:scale-95";
      card.onclick = () => {
        closePosPromoQuickPickModal();
        applyPromoCodeToCart(p.code);
      };
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="px-2 py-0.5 rounded-lg bg-amber-600 text-white font-mono font-black text-[11px]">${escapeHTML(p.code)}</span>
          <span class="font-black text-blue-700 text-xs">Rs. ${parseFloat(p.price || 0).toFixed(2)}</span>
        </div>
        <div class="font-extrabold text-gray-900 text-xs">${escapeHTML(p.name || p.code)}</div>
        <div class="text-[10.5px] font-semibold text-gray-600">${escapeHTML(compsText)}</div>
      `;
      container.appendChild(card);
    });
  }
  modal.classList.remove("hidden");
}

export function closePosPromoQuickPickModal() {
  document.getElementById("posPromoPickModal")?.classList.add("hidden");
}

export async function applyPromoCodeToCart(explicitCode = null) {
  const currentBill = getActiveBillData();
  if (currentBill.guestBillPrinted) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් බිල Settle කරන තෙක් Promo Code එකතු කළ නොහැක!", "warning", "fa-lock");
    return;
  }

  const inputEl = document.getElementById("posPromoCodeInput");
  const rawCode = explicitCode !== null ? String(explicitCode) : (inputEl?.value || "");
  const cleanCode = rawCode.trim().toUpperCase().replace(/\s+/g, "");

  if (!cleanCode) {
    showLiveToast("⚠️ Promo Code", "කරුණාකර Promo Code එකක් ඇතුළත් කරන්න.", "warning", "fa-ticket");
    inputEl?.focus();
    return;
  }

  const promos = getPromotionsMap();
  const matchedEntry = Object.entries(promos).find(([, p]) => (p?.code || "").trim().toUpperCase() === cleanCode);
  if (!matchedEntry) {
    showLiveToast("❌ Promo Code හමු නොවීය", `"${cleanCode}" නමින් Promo Code එකක් නොමැත.`, "warning", "fa-ticket");
    return;
  }

  const [promoId, promo] = matchedEntry;
  if (promo.active === false) {
    showLiveToast("⏸️ Promo Inactive", `"${cleanCode}" Promotion එක දැනට අක්‍රිය කර ඇත.`, "warning", "fa-ticket");
    return;
  }

  const comps = (promo.components || []).map(c => ({
    dishId: c.dishId,
    name: erpState.dishes?.[c.dishId]?.name || c.name || "Dish",
    qty: Math.max(1, parseInt(c.qty, 10) || 1),
    isFree: !!c.isFree
  }));

  if (comps.length === 0) {
    showLiveToast("⚠️ Empty Promotion", "මෙම Promotion එකට කෑම වර්ග ඇතුළත් කර නැත.", "warning", "fa-utensils");
    return;
  }

  const promoLabel = `🎟️ [${promo.code}] ${promo.name}`;
  if (!canAddMoreOfDishList(comps.map(c => ({ dishId: c.dishId, qty: c.qty })), promoLabel)) return;

  cfdSettledHoldUntil = 0;
  const promoCartKey = `promo_${promoId}`;
  const cartList = currentBill.cart ? [...currentBill.cart] : [];
  const existing = cartList.find(i => i.dishId === promoCartKey);

  if (existing) {
    existing.qty = (parseInt(existing.qty, 10) || 0) + 1;
    existing.sentQty = parseInt(existing.sentQty, 10) || 0;
    existing.promoComponents = comps;
  } else {
    cartList.push({
      dishId: promoCartKey,
      isPromo: true,
      promoId: promoId,
      promoCode: promo.code,
      name: promoLabel,
      price: parseFloat(promo.price || 0),
      qty: 1,
      sentQty: 0,
      note: "",
      promoComponents: comps
    });
  }

  if (inputEl && explicitCode === null) inputEl.value = "";
  currentBill.cart = cartList;
  renderCartItemsUI();
  recalculateCartTotalsUI();
  renderBillTabsBar();

  const isDesktopPC = !!(window.electronAPI && window.electronAPI.printSilent);
  if (isDesktopPC) {
    persistActiveBillToCloud({ cart: cartList });
    if (currentBill.tableNo && dbRef && updateFn && currentTenant && window.isRealCloudReady && window.isRealCloudReady()) {
      const matchedTable = Object.entries(erpState.tables || {}).find(([, t]) => t.tableNo === currentBill.tableNo);
      if (matchedTable) {
        updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), { status: "Occupied" }).catch(() => {});
      }
    }
  }

  syncLiveCustomerDisplay();
  showLiveToast("🎟️ Promo Applied", `${promo.code} (${comps.length} items) Cart එකට එක් විය.`, "success", "fa-ticket");
}

export async function addDishToActiveCart(dishId, dish) {
    const currentBill = getActiveBillData();
    if (currentBill.guestBillPrinted) {
      showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් බිල Settle කරන තෙක් Cart එකට කිසිවක් එකතු කළ නොහැක!", "warning", "fa-lock");
      return;
    }
    if (!canAddMoreOfDish(dishId)) return;
    
    cfdSettledHoldUntil = 0;
    const cartList = currentBill.cart ? [...currentBill.cart] : [];
    const foundItem = cartList.find(i => i.dishId === dishId);

  if (foundItem) {
    foundItem.qty = (parseInt(foundItem.qty) || 0) + 1;
    foundItem.sentQty = parseInt(foundItem.sentQty) || 0;
  } else {
    cartList.push({
      dishId: dishId,
      name: dish.name,
      price: parseFloat(dish.price),
      qty: 1,
      sentQty: 0,
      note: ""
    });
  }

currentBill.cart = cartList;
renderCartItemsUI();
recalculateCartTotalsUI();
renderBillTabsBar();

const isDesktopPC = !!(window.electronAPI && window.electronAPI.printSilent);
if (isDesktopPC) {
  persistActiveBillToCloud({ cart: cartList });
  if (currentBill.tableNo && dbRef && updateFn && currentTenant && window.isRealCloudReady && window.isRealCloudReady()) {
    const matchedTable = Object.entries(erpState.tables || {}).find(([id, t]) => t.tableNo === currentBill.tableNo);
    if (matchedTable) {
      updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), { status: "Occupied" }).catch(() => {});
    }
  }
}

syncLiveCustomerDisplay();
}

// 📱 HELPER: SEND MOBILE WAITER CANCELLATION TO MAIN PC PRINTER & WAIT FOR ACK
async function sendMobileCancelPrintAndWaitAck(cancelItems, currentBill) {
  if (!(window.isRealCloudReady && window.isRealCloudReady()) || !dbRef || !pushFn || !currentTenant) {
    showLiveToast("❌ Internet සම්බන්ධතාවය නැත", "Cancel Slip එක Main PC එකට යැවීමට Internet සම්බන්ධතාවය පරීක්ෂා කරන්න.", "warning", "fa-wifi");
    return false;
  }

  let sysStatus = erpState.systemStatus || {};
  try {
    const sSnap = await Promise.race([
      get(dbRef(`tenants/${currentTenant}/systemStatus`)),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Status Timeout")), 3000))
    ]);
    if (sSnap && sSnap.exists()) sysStatus = sSnap.val();
  } catch (e) {}

  const serverNow = window.getServerNowMs ? window.getServerNowMs() : Date.now();
  const pingAgeMs = serverNow - parseFloat(sysStatus.pcLastPing || 0);

  if (!sysStatus.pcOnline || pingAgeMs > 35000) {
    showLiveToast(
      "❌ Main PC එකට Internet නැත!",
      "Cancel Slip එක Print කිරීමට Main PC එකට Internet නොමැත. Main PC එක පරීක්ෂා කර නැවත උත්සාහ කරන්න.",
      "warning",
      "fa-triangle-exclamation"
    );
    return false;
  }

  const staffName = currentBill.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
  const pendingCancelPayload = {
    billKey: activeBillId,
    orderType: currentBill.orderType || "Dine-in",
    tableNo: currentBill.tableNo || "N/A",
    waiterName: staffName,
    cashierName: staffName,
    items: cancelItems,
    timestamp: new Date().toISOString(),
    createdAtServerMs: serverNow,
    status: "PendingCancelPrint",
    isCancelSlip: true,
    isPrinted: false,
    printError: ""
  };

  let cancelRef = null;
  try {
    cancelRef = await Promise.race([
      pushFn(dbRef(`tenants/${currentTenant}/kitchenOrders`), pendingCancelPayload),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Upload Timeout")), 4000))
    ]);
  } catch (err) {
    showLiveToast("❌ Main PC එකට යැවීම අසාර්ථකයි", "Internet සම්බන්ධතාවය දුර්වලයි. නැවත උත්සාහ කරන්න.", "warning", "fa-wifi");
    return false;
  }

  const ackResult = await new Promise((resolve) => {
    let finished = false;
    let unsubAck = null;

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        if (unsubAck) try { unsubAck(); } catch (e) {}
        resolve({ ok: false, reason: "timeout" });
      }
    }, 6500);

    unsubAck = onValue(dbRef(`tenants/${currentTenant}/kitchenOrders/${cancelRef.key}`), (snap) => {
      const val = snap.val();
      if (!val || finished) return;
      if (val.isPrinted === true) {
        finished = true;
        clearTimeout(timer);
        if (unsubAck) try { unsubAck(); } catch (e) {}
        resolve({ ok: true });
      } else if (val.printError) {
        finished = true;
        clearTimeout(timer);
        if (unsubAck) try { unsubAck(); } catch (e) {}
        resolve({ ok: false, reason: "printer", error: val.printError });
      }
    });
  });

  if (!ackResult.ok) {
    if (cancelRef && cancelRef.key && updateFn) {
      updateFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${cancelRef.key}`), { status: "Aborted" }).catch(() => {});
    }
    if (ackResult.reason === "printer") {
      showLiveToast("🖨️ Main PC Printer දෝෂයකි", `Cancel Slip Print වීම අසාර්ථකයි (${ackResult.error}).`, "warning", "fa-print");
    } else {
      showLiveToast("❌ Main PC Print Confirm වුණේ නැත", "Main PC එකෙන් Cancel Slip Print වීම තහවුරු නොවූ බැවින් Cancel නොකරන ලදී.", "warning", "fa-triangle-exclamation");
    }
    return false;
  }

  return true;
}

// 🛡️ KDS (KITCHEN DISPLAY) REALTIME PARTIAL & FULL CANCELLATION SYNC HELPER
export async function markKDSItemAsCancelled(tableNo, dishId, dishName, cancelQty, reason) {
  if (!dbRef || !updateFn || !currentTenant) return;

  const cleanTargetNo = String(tableNo || "").replace(/\D/g, "");
  const activeKitchenOrders = Object.entries(erpState.kitchenOrders || {});
  let remainingToCancel = parseInt(cancelQty) || 0;
  if (remainingToCancel <= 0) return;

  activeKitchenOrders.sort((a, b) => new Date(b[1].timestamp || 0).getTime() - new Date(a[1].timestamp || 0).getTime());

  for (const [orderId, order] of activeKitchenOrders) {
    if (remainingToCancel <= 0) break;
    const cleanOrderNo = String(order.tableNo || "").replace(/\D/g, "");
    const isTableMatch = (cleanTargetNo && cleanOrderNo === cleanTargetNo) || (String(order.tableNo || '').trim().toLowerCase() === String(tableNo || '').trim().toLowerCase());

    if (order.status === "Cooking" && isTableMatch && Array.isArray(order.items)) {
      let orderModified = false;
      const updatedItems = [];

      for (const item of order.items) {
        const itemQty = parseInt(item.qty) || 0;
        if (remainingToCancel > 0 && (item.dishId === dishId || item.name === dishName) && !item.isCancelled && itemQty > 0) {
          orderModified = true;
          if (remainingToCancel >= itemQty) {
            updatedItems.push({
              ...item,
              isCancelled: true,
              cancelReason: reason,
              cancelledQty: itemQty
            });
            remainingToCancel -= itemQty;
          } else {
            const keepQty = itemQty - remainingToCancel;
            updatedItems.push({
              ...item,
              qty: keepQty
            });
            updatedItems.push({
              ...item,
              qty: remainingToCancel,
              isCancelled: true,
              cancelReason: reason,
              cancelledQty: remainingToCancel
            });
            remainingToCancel = 0;
          }
        } else {
          updatedItems.push(item);
        }
      }

      if (orderModified) {
        try {
          await updateFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${orderId}`), {
            items: updatedItems
          });
          if (erpState.kitchenOrders[orderId]) {
            erpState.kitchenOrders[orderId].items = updatedItems;
          }
        } catch (e) {
          console.warn("KDS Cancel sync error:", e.message);
        }
      }
    }
  }
}

// 🛡️ SMART CHANGE CART QTY (SUPPORTS BOTH MAIN PC & MOBILE WAITER CANCELLATION PRINTING)
export async function changeCartQty(dishId, stepDelta) {
    const currentBill = getActiveBillData();
    if (currentBill.guestBillPrinted) {
      showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් බිල Settle කරන තෙක් කිසිවක් වෙනස් කළ නොහැක!", "warning", "fa-lock");
      return;
    }
    cfdSettledHoldUntil = 0;
    let cartList = currentBill.cart ? [...currentBill.cart] : [];
  const targetItem = cartList.find(i => i.dishId === dishId);
  if (!targetItem) return;

  const currentQty = parseInt(targetItem.qty) || 0;
  const sentQty = parseInt(targetItem.sentQty) || 0;
  const unsentQty = Math.max(0, currentQty - sentQty);
  const isDesktopPrinterHost = !!(window.electronAPI && window.electronAPI.printSilent);

  // ❌ අවස්ථාව 1: කුස්සියට/බාර් එකට දැනටමත් යවා ඇති කෑමක් අවලංගු කිරීම (Cancellation Workflow)
  if (stepDelta < 0 && unsentQty === 0 && sentQty > 0) {
    const cancelQty = Math.min(sentQty, Math.abs(stepDelta));

    const reason = await showCustomInputModal(
      `Cancel KOT/BOT: ${targetItem.name}`,
      "උදා: Guest changed mind / Order delayed",
      "",
      `Table ${currentBill.tableNo || 'N/A'} සඳහා යැවූ කෑම අවලංගු කිරීමට හේතුව ඇතුළත් කරන්න`,
      "fa-ban"
    );

    if (!reason || !reason.trim()) {
      showLiveToast("ℹ️ Cancellation Aborted", "හේතුවක් ඇතුළත් නොකළ බැවින් අවලංගු කිරීම නැවතුණි.", "info", "fa-circle-info");
      return;
    }

    const cancelReason = reason.trim();
    const staffName = currentBill.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
    const cancelItemsList = expandCartItemToKitchenItems(targetItem, cancelQty, { isCancel: true, reason: cancelReason });

    if (!shouldRelayKotToMain()) {
      // Main PC (or PC #2 Direct LAN mode): Local Print Immediately (supports multi-station Promos!)
      const k1C = cancelItemsList.filter(c => c.station === "kitchen");
      const k2C = cancelItemsList.filter(c => c.station === "kitchen2");
      const barC = cancelItemsList.filter(c => c.station === "bar");
      enqueuePrintJob(async () => {
        const pr = getEffectivePrinters();
        const k1Printer = (pr.p2?.device || pr.p1?.device || "").trim();
        const k2Printer = (pr.p6?.device || k1Printer || pr.p1?.device || "").trim();
        const barPrinter = (pr.p3?.device || k1Printer || pr.p1?.device || "").trim();
        let lastPrintedDev = "";
        const printCancelBatch = async (items, targetPrinter, ticketKind) => {
          if (items.length === 0) return;
          if (lastPrintedDev && targetPrinter && lastPrintedDev.toLowerCase() === targetPrinter.toLowerCase()) {
            await new Promise(resolve => setTimeout(resolve, 450));
          }
          const htmlSlip = formatCancellationTicket({
            tableNo: currentBill.tableNo || "N/A",
            orderType: currentBill.orderType || "Dine-in",
            waiterName: staffName,
            timestamp: new Date().toISOString(),
            items
          }, ticketKind);
          await sendDirectSilentPrint(targetPrinter, htmlSlip);
          lastPrintedDev = targetPrinter;
        };
        await printCancelBatch(k1C, k1Printer, "KOT");
        await printCancelBatch(k2C, k2Printer, "KOT2");
        await printCancelBatch(barC, barPrinter, "BOT");
      });
    } else {
      // Mobile Waiter App or PC #2 Relay: Send Cancel Print to Main PC #1 & Wait for Confirmation
      showLiveToast("🖨️ Sending Cancel Slip...", "Main PC #1 එකෙන් Cancel Slip එක Print වෙමින් පවතී...", "info", "fa-spinner fa-spin");
      const ackOk = await sendMobileCancelPrintAndWaitAck(cancelItemsList, currentBill);
      if (!ackOk) return;
    }

    // Update KDS accurately (Supports Partial Qty Cancellation & Promo Components!)
    for (const cIt of cancelItemsList) {
      await markKDSItemAsCancelled(currentBill.tableNo, cIt.dishId, cIt.name, cIt.qty, cancelReason);
    }

    const newQty = currentQty - cancelQty;
    const newSentQty = sentQty - cancelQty;

    if (newQty <= 0) {
      cartList = cartList.filter(i => i.dishId !== dishId);
    } else {
      targetItem.qty = newQty;
      targetItem.sentQty = Math.max(0, newSentQty);
    }

    showLiveToast("❌ Order Cancelled", `${targetItem.name} x${cancelQty} අවලංගු කර කුස්සියට/බාර් එකට දැනුම් දෙන ලදී.`, "warning", "fa-ban");

  } else if (stepDelta < 0 && unsentQty > 0) {
    const newQty = currentQty - 1;
    if (newQty <= 0) {
      cartList = cartList.filter(i => i.dishId !== dishId);
    } else {
      targetItem.qty = newQty;
      targetItem.sentQty = Math.min(sentQty, newQty);
    }
  } else if (stepDelta > 0) {
  if (!canAddMoreOfDish(dishId, targetItem)) return;
  targetItem.qty = currentQty + stepDelta;
}

  currentBill.cart = cartList;
  renderCartItemsUI();
  recalculateCartTotalsUI();
  renderBillTabsBar();

  const wasSentItemVoided = (stepDelta < 0 && unsentQty === 0 && sentQty > 0);
  if (isDesktopPrinterHost || wasSentItemVoided) {
    persistActiveBillToCloud({ cart: cartList });
  }
  syncLiveCustomerDisplay();
}

export async function updateCartItemNote(dishId) {
  const currentBill = getActiveBillData();
  if (currentBill.guestBillPrinted) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් බිල Settle කරන තෙක් Note වෙනස් කළ නොහැක!", "warning", "fa-lock");
    return;
  }
  const cartList = currentBill.cart ? [...currentBill.cart] : [];
  const targetItem = cartList.find(i => i.dishId === dishId);
  if (!targetItem) return;
  
  const newNote = await showCustomInputModal(
    `Order Note: ${targetItem.name}`,
    "උදා: Less Spicy, No Ice, Extra Gravy",
    targetItem.note || "",
    "කුස්සියට යැවිය යුතු සටහන ඇතුළත් කරන්න",
    "fa-note-sticky"
  );
  
  if (newNote !== null) {
    targetItem.note = newNote.trim();
    const isDesktopPC = !!(window.electronAPI && window.electronAPI.printSilent);
    if (isDesktopPC) {
      await persistActiveBillToCloud({ cart: cartList });
    }
    renderCartItemsUI();
    syncLiveCustomerDisplay();
  }
}

// 🛡️ CLEAR CURRENT CART (STRICTLY BLOCKS IF GUEST BILL PRINTED UNTIL PAYMENT SETTLED)
export async function clearCurrentCart() {
    const currentBill = getActiveBillData();
    const cartList = currentBill.cart || [];
    if (cartList.length === 0) return;
    
    if (currentBill.guestBillPrinted) {
      showLiveToast(
        "🔒 Cart Clear කළ නොහැක!",
        "Guest ට බිල ලබා දී ඇත. Guest විසින් Cash හෝ Card එවූ පසු Payment Method තෝරා 'Settle Payment' ඔබන තෙක් Cart එක Clear කළ නොහැක!",
        "warning",
        "fa-lock"
      );
      return;
    }

  const hasSentItems = cartList.some(i => (parseInt(i.sentQty) || 0) > 0);
  const isDesktopPrinterHost = !!(window.electronAPI && window.electronAPI.printSilent);

  if (hasSentItems) {
    const confirmMsg = "මෙම බිලේ කුස්සියට/බාර් එකට යැවූ කෑම (Sent KOT/BOT) අඩංගුයි. සියල්ල අවලංගු කිරීමට (Cancel KOT/BOT) අවශ්‍යද?";
    if (!confirm(confirmMsg)) return;

    const reason = await showCustomInputModal(
      "Cancel Entire Order",
      "උදා: Guest Left / Table Cancelled",
      "",
      "මුළු ඇණවුමම අවලංගු කිරීමට හේතුව ඇතුළත් කරන්න",
      "fa-ban"
    );

    if (!reason || !reason.trim()) {
      showLiveToast("ℹ️ Action Cancelled", "හේතුවක් ඇතුළත් නොකළ බැවින් ක්‍රියාවලිය නැවතුණි.", "info", "fa-circle-info");
      return;
    }

    const cancelReason = reason.trim();
    const staffName = currentBill.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
    const kitchenCancelItems = [];
    const kitchen2CancelItems = [];
    const barCancelItems = [];

    for (const item of cartList) {
      const sentQ = parseInt(item.sentQty) || 0;
      if (sentQ > 0) {
        const expandedCancels = expandCartItemToKitchenItems(item, sentQ, { isCancel: true, reason: cancelReason });
        expandedCancels.forEach(pItem => {
          if (pItem.station === "bar") barCancelItems.push(pItem);
          else if (pItem.station === "kitchen2") kitchen2CancelItems.push(pItem);
          else kitchenCancelItems.push(pItem);
        });
      }
    }

    if (!shouldRelayKotToMain()) {
      enqueuePrintJob(async () => {
        const pr = getEffectivePrinters();
        const kitchenPrinter = (pr.p2?.device || pr.p1?.device || "").trim();
        const kitchen2Printer = (pr.p6?.device || kitchenPrinter || pr.p1?.device || "").trim();
        const barPrinter = (pr.p3?.device || kitchenPrinter || pr.p1?.device || "").trim();
        let lastPrintedDev = "";

        const printCancelGroup = async (items, printerDev, ticketType) => {
          if (items.length === 0) return;
          if (lastPrintedDev && printerDev && lastPrintedDev.toLowerCase() === printerDev.toLowerCase()) {
            await new Promise(resolve => setTimeout(resolve, 450));
          }
          const htmlSlip = formatCancellationTicket({
            tableNo: currentBill.tableNo || "N/A",
            orderType: currentBill.orderType || "Dine-in",
            waiterName: staffName,
            timestamp: new Date().toISOString(),
            items
          }, ticketType);
          await sendDirectSilentPrint(printerDev, htmlSlip);
          lastPrintedDev = printerDev;
        };

        await printCancelGroup(kitchenCancelItems, kitchenPrinter, "KOT");
        await printCancelGroup(kitchen2CancelItems, kitchen2Printer, "KOT2");
        await printCancelGroup(barCancelItems, barPrinter, "BOT");
      });
    } else {
      showLiveToast("🖨️ Sending Cancel Slip...", "Main PC #1 එකෙන් Cancel Slip එක Print වෙමින් පවතී...", "info", "fa-spinner fa-spin");
      const allCancelItems = [...kitchenCancelItems, ...kitchen2CancelItems, ...barCancelItems];
      const ackOk = await sendMobileCancelPrintAndWaitAck(allCancelItems, currentBill);
      if (!ackOk) return;
    }

    for (const item of [...kitchenCancelItems, ...kitchen2CancelItems, ...barCancelItems]) {
      await markKDSItemAsCancelled(currentBill.tableNo, item.dishId, item.name, item.qty, cancelReason);
    }

    showLiveToast("❌ Order Cancelled", "සියලුම කෑම අවලංගු කර කුස්සියට හා බාර් එකට දැනුම් දෙන ලදී.", "warning", "fa-ban");
  } else {
    if (!confirm("Cart එක හිස් කිරීමට අවශ්‍යද?")) return;
  }

  currentBill.cart = [];
  currentBill.discountVal = 0;
  currentBill.loyaltyPointsRedeemed = 0;

  renderCartItemsUI();
  recalculateCartTotalsUI();
  renderBillTabsBar();

  await persistActiveBillToCloud({ cart: [], discountVal: 0, loyaltyPointsRedeemed: 0 });
  const discIn = document.getElementById("cartDiscountInput");
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  if (discIn) discIn.value = "";
  if (redeemIn) redeemIn.value = "";
  syncLiveCustomerDisplay();
}

export function renderCartItemsUI() {
  const currentBill = getActiveBillData();
  const cartList = currentBill.cart || [];
  const container = document.getElementById("cartItems");
  const btnKOT = document.getElementById("btnSendKitchen");
  const btnPrintKOT = document.getElementById("btnPrintKOT");
  const btnPrePrint = document.getElementById("btnPrePrintBill");
  const btnPay = document.getElementById("btnCheckout");
const btnWACheckout = document.getElementById("btnWhatsAppCheckout");
const btnGuestPrint = document.getElementById("btnGuestBillPrint");
const btnGuestWA = document.getElementById("btnGuestBillWhatsApp");
const btnSettleTwo = document.getElementById("btnSettleTwoStep");
if (!container) return;

let hasUnsentDelta = false;

if (cartList.length === 0) {
  container.innerHTML = `<p class="text-center text-gray-400 py-3 text-[11px]">Cart එක හිස්ය. කෑම වර්ගයක් තෝරන්න.</p>`;
  if (btnKOT) btnKOT.disabled = true;
  if (btnPrintKOT) btnPrintKOT.disabled = true;
  if (btnPrePrint) btnPrePrint.disabled = true;
  if (btnPay) btnPay.disabled = true;
  if (btnWACheckout) btnWACheckout.disabled = true;
  if (btnGuestPrint) btnGuestPrint.disabled = true;
  if (btnGuestWA) btnGuestWA.disabled = true;
  if (btnSettleTwo) btnSettleTwo.disabled = true;
} else {
    container.innerHTML = "";
    cartList.forEach(item => {
      const q = parseInt(item.qty) || 0;
      const sent = parseInt(item.sentQty) || 0;
      const diff = q - sent;

      if (diff > 0) hasUnsentDelta = true;

      const isPromo = !!(item.isPromo || String(item.dishId || "").startsWith("promo_"));
      const promoComps = isPromo ? getPromoComponentsForCartItem(item) : [];
      const stationBadgesHtml = isPromo
        ? Array.from(new Set(promoComps.map(c => getDishStationTarget(c.dishId)))).map(st => {
            const cls = st === "bar" ? "bg-purple-100 text-purple-700" : st === "kitchen2" ? "bg-orange-100 text-orange-700" : "bg-blue-100 text-blue-700";
            const lbl = st === "bar" ? "BOT" : st === "kitchen2" ? "KOT 2" : "KOT";
            return `<span class="text-[8.5px] px-1 rounded font-extrabold ${cls}">${lbl}</span>`;
          }).join(" ")
        : (() => {
            const station = getDishStationTarget(item.dishId);
            const isBar = station === "bar";
            const isKitchen2 = station === "kitchen2";
            return `<span class="text-[8.5px] px-1 rounded font-extrabold ${isBar ? 'bg-purple-100 text-purple-700' : isKitchen2 ? 'bg-orange-100 text-orange-700' : 'bg-blue-100 text-blue-700'}">${isBar ? 'BOT' : isKitchen2 ? 'KOT 2' : 'KOT'}</span>`;
          })();

      const promoSublineHtml = isPromo && promoComps.length > 0
        ? `<div class="text-[9.5px] font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-1.5 py-0.5 leading-snug">
            ↳ ${promoComps.map(c => {
              const dName = erpState.dishes?.[c.dishId]?.name || c.name || "Dish";
              const totalCompQ = (parseInt(c.qty, 10) || 1) * q;
              return `${totalCompQ}x ${escapeHTML(dName)}${c.isFree ? ' <span class="text-green-700 font-black">[FREE]</span>' : ''}`;
            }).join(" • ")}
          </div>`
        : "";

      const rowElem = document.createElement("div");
      rowElem.className = isPromo
        ? "p-2 rounded-xl bg-amber-50/40 border border-amber-300 space-y-1"
        : "p-2 rounded-xl bg-gray-50 border border-gray-200 space-y-1";
rowElem.innerHTML = `
        <div class="flex items-center justify-between gap-1.5">
          <div class="truncate flex-1 min-w-0 pr-1">
            <p class="font-extrabold text-gray-900 truncate text-xs">${escapeHTML(item.name)}</p>
            <div class="flex flex-wrap items-center gap-1 text-[10px] mt-0.5">
              <span class="text-gray-500 font-semibold">Rs. ${parseFloat(item.price || 0).toFixed(2)}</span>
              ${isPromo ? `<span class="text-[8.5px] px-1 rounded font-black bg-amber-200 text-amber-900">PROMO</span>` : ''}
              ${stationBadgesHtml}
              ${sent > 0 ? `<span class="text-green-700 bg-green-100 px-1 rounded font-bold">Sent: ${sent}</span>` : ''}
              ${diff > 0 ? `<span class="text-yellow-800 bg-yellow-100 px-1 rounded font-bold animate-pulse">+${diff}</span>` : ''}
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button onclick="changeCartQty('${item.dishId}', -1)" title="${sent >= q ? 'Cancel Sent Item' : 'Decrease Qty'}" class="w-7 h-7 rounded-lg bg-white border-2 border-gray-300 ${sent >= q ? 'text-red-600 border-red-300 font-black' : 'text-gray-800'} flex items-center justify-center font-black text-sm cursor-pointer active:scale-95">-</button>
            <span class="font-black text-sm w-5 text-center">${q}</span>
            <button onclick="changeCartQty('${item.dishId}', 1)" class="w-7 h-7 rounded-lg bg-white border-2 border-gray-300 text-gray-800 flex items-center justify-center font-black text-sm cursor-pointer active:scale-95">+</button>
          </div>
          <div class="font-black text-gray-900 text-xs text-right w-16 shrink-0">
            Rs. ${(parseFloat(item.price || 0) * q).toFixed(2)}
          </div>
        </div>
        ${promoSublineHtml}
        <div class="flex items-center justify-between text-[10px] text-gray-500 pt-1 border-t border-gray-200">
          <span class="italic text-purple-700 font-semibold truncate flex-1 pr-2">${item.note ? '📝 ' + escapeHTML(item.note) : 'No notes'}</span>
          <button onclick="updateCartItemNote('${item.dishId}')" class="bg-blue-50 text-blue-700 border border-blue-200 px-2 py-1 rounded-lg font-bold hover:bg-blue-100 cursor-pointer active:scale-95">
            <i class="fa-solid fa-pen-to-square"></i> Note
          </button>
        </div>
      `;
      container.appendChild(rowElem);
    });

    if (btnKOT) btnKOT.disabled = !!currentBill.guestBillPrinted || !hasUnsentDelta;
if (btnPrintKOT) btnPrintKOT.disabled = false;
if (btnPrePrint) btnPrePrint.disabled = false;
if (btnPay) btnPay.disabled = false;
if (btnWACheckout) btnWACheckout.disabled = false;
if (btnGuestPrint) btnGuestPrint.disabled = false;
if (btnGuestWA) btnGuestWA.disabled = false;
if (btnSettleTwo) btnSettleTwo.disabled = false;
}

recalculateCartTotalsUI();
updateCheckoutButtonsVisibility();
updatePreBillButtonVisibility();
}

export function calculateOrderTotals(cartList = [], discType = "fixed", discValue = 0, orderType = "Dine-in", loyaltyPointsRedeemed = 0) {
  const subtotal = cartList.reduce((sum, i) => sum + (i.price * (parseInt(i.qty) || 0)), 0);
  
  let discountAmount = 0;
  if (discType === "percent") {
    discountAmount = subtotal * (parseFloat(discValue || 0) / 100);
  } else {
    discountAmount = parseFloat(discValue || 0);
  }
  discountAmount = Math.min(subtotal, Math.max(0, discountAmount));

  const loyaltyEnabled = erpState.settings?.loyaltyEnabled !== false;
  const rawPtVal = parseFloat(erpState.settings?.loyaltyPointValue ?? 1.0);
  const pointRupeeValue = isNaN(rawPtVal) || rawPtVal < 0 ? 1.0 : rawPtVal;
  const safePtsReq = loyaltyEnabled ? Math.max(0, parseFloat(loyaltyPointsRedeemed || 0)) : 0;
  const requestedLoyaltyRupees = safePtsReq * pointRupeeValue;

  const loyaltyDiscount = (loyaltyEnabled && pointRupeeValue > 0)
    ? Math.min(Math.max(0, subtotal - discountAmount), requestedLoyaltyRupees)
    : 0;
  const actualPointsConsumed = (loyaltyDiscount > 0 && pointRupeeValue > 0)
    ? Math.min(safePtsReq, Math.round((loyaltyDiscount / pointRupeeValue) * 100) / 100)
    : 0;

  const taxableAmount = Math.max(0, subtotal - discountAmount - loyaltyDiscount);

  let scAmount = 0;
  let vatAmount = 0;
  let cslAmount = 0;

  if (erpState.settings?.scEnabled && orderType === "Dine-in") {
    scAmount = taxableAmount * (parseFloat(erpState.settings.scRate || 0) / 100);
  }
  if (erpState.settings?.vatEnabled) {
    vatAmount = taxableAmount * (parseFloat(erpState.settings.vatRate || 0) / 100);
  }
  if (erpState.settings?.cslEnabled) {
    cslAmount = taxableAmount * (parseFloat(erpState.settings.cslRate || 0) / 100);
  }

  const netTotal = Math.round((taxableAmount + scAmount + vatAmount + cslAmount) * 100) / 100;
  return { subtotal, discountAmount, loyaltyDiscount, actualPointsConsumed, pointRupeeValue, scAmount, vatAmount, cslAmount, netTotal };
}

export function recalculateCartTotalsUI() {
  const currentBill = getActiveBillData();
  const discIn = document.getElementById("cartDiscountInput");
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyEnabled = erpState.settings?.loyaltyEnabled !== false;
  
  // Waiters are strictly disallowed from applying discounts
  let discVal = currentUserRole === "waiter"
    ? 0
    : (currentBill.guestBillPrinted
      ? (parseFloat(currentBill.discountVal || 0) || 0)
      : (parseFloat(discIn ? discIn.value : (currentBill.discountVal || 0)) || 0));
  if (currentUserRole === "waiter" && discIn && discIn.value !== "") {
    discIn.value = "";
  }
  const oType = currentBill.guestBillPrinted ?
    (currentBill.orderType || "Dine-in") :
    (document.getElementById("orderType")?.value || currentBill.orderType || "Dine-in");
  let loyaltyRedeemed = !loyaltyEnabled ? 0 : (currentBill.guestBillPrinted ?
    (parseFloat(currentBill.loyaltyPointsRedeemed || 0) || 0) :
    (parseFloat(redeemIn ? redeemIn.value : (currentBill.loyaltyPointsRedeemed || 0)) || 0));
  if (loyaltyRedeemed < 0) loyaltyRedeemed = 0;
  
  if (currentBill.guestBillPrinted) {
    if (discIn) discIn.value = currentBill.discountVal || "";
    if (redeemIn) redeemIn.value = currentBill.loyaltyPointsRedeemed || "";
  } else {
    const attachedCustId = document.getElementById("posAttachedCustomerId")?.value || currentBill.customerId;
    if (attachedCustId && erpState.customers?.[attachedCustId]) {
      const maxAvailable = Math.max(0, parseFloat(erpState.customers[attachedCustId].loyaltyPoints || 0));
      if (loyaltyRedeemed > maxAvailable) {
        loyaltyRedeemed = maxAvailable;
        if (redeemIn && document.activeElement !== redeemIn) {
          redeemIn.value = maxAvailable > 0 ? maxAvailable : "";
        }
      }
    } else {
      loyaltyRedeemed = 0;
      if (redeemIn && document.activeElement !== redeemIn) redeemIn.value = "";
    }
    
    const prevDisc = parseFloat(currentBill.discountVal || 0);
    const prevRedeem = parseFloat(currentBill.loyaltyPointsRedeemed || 0);
    if (Math.abs(prevDisc - discVal) > 0.001 || currentBill.discountType !== currentDiscountType || Math.abs(prevRedeem - loyaltyRedeemed) > 0.001) {
      persistActiveBillToCloud({
        discountVal: discVal,
        discountType: currentDiscountType,
        loyaltyPointsRedeemed: loyaltyRedeemed
      });
    }
  }

  const { subtotal, discountAmount, loyaltyDiscount, actualPointsConsumed, scAmount, vatAmount, cslAmount, netTotal } = calculateOrderTotals(
    currentBill.cart || [],
    currentDiscountType,
    discVal,
    oType,
    loyaltyRedeemed
  );

  const subEl = document.getElementById("cartSubtotal");
  const totEl = document.getElementById("cartTotal");
  const discDisp = document.getElementById("cartDiscountDisplayVal");
  const discRow = document.getElementById("cartDiscountRow");
  const discTotVal = document.getElementById("cartDiscountTotalVal");

  if (subEl) subEl.innerText = `Rs. ${subtotal.toFixed(2)}`;
  if (totEl) totEl.innerText = `Rs. ${netTotal.toFixed(2)}`;
  if (discDisp) discDisp.innerText = `-Rs. ${discountAmount.toFixed(2)}`;

  // Sync mobile sticky bottom cart bar (live item count & net total)
  const mobCountEl = document.getElementById("mobileCartItemCount");
  const mobTotalEl = document.getElementById("mobileCartNetTotal");
  const totalQty = (currentBill.cart || []).reduce((acc, it) => acc + (parseFloat(it?.qty) || 1), 0);
  if (mobCountEl) mobCountEl.innerText = `${totalQty} Item${totalQty === 1 ? "" : "s"}`;
  if (mobTotalEl) mobTotalEl.innerText = `Rs. ${netTotal.toFixed(2)}`;

  if (discountAmount > 0 && discRow) {
    discRow.classList.remove("hidden");
    if (discTotVal) discTotVal.innerText = `-Rs. ${discountAmount.toFixed(2)}`;
  } else if (discRow) {
    discRow.classList.add("hidden");
  }

  const loyaltyRow = document.getElementById("cartLoyaltyRow");
  const loyaltyTotVal = document.getElementById("cartLoyaltyTotalVal");
  const loyaltyDiscSpan = document.getElementById("cartLoyaltyDiscountVal");
  if (loyaltyDiscount > 0) {
    if (loyaltyRow) loyaltyRow.classList.remove("hidden");
    if (loyaltyTotVal) loyaltyTotVal.innerText = `-Rs. ${loyaltyDiscount.toFixed(2)} (${actualPointsConsumed} Pts)`;
    if (loyaltyDiscSpan) loyaltyDiscSpan.innerText = `-Rs. ${loyaltyDiscount.toFixed(2)}`;
  } else {
    if (loyaltyRow) loyaltyRow.classList.add("hidden");
    if (loyaltyDiscSpan) loyaltyDiscSpan.innerText = `-Rs. 0.00`;
  }

  const scRow = document.getElementById("cartServiceChargeRow");
  if (erpState.settings?.scEnabled && oType === "Dine-in" && scRow) {
    scRow.classList.remove("hidden");
    const lbl = document.getElementById("cartServiceChargeLabel");
    const val = document.getElementById("cartServiceChargeVal");
    if (lbl) lbl.innerText = `Service Charge (${erpState.settings.scRate}%):`;
    if (val) val.innerText = `Rs. ${scAmount.toFixed(2)}`;
  } else if (scRow) {
    scRow.classList.add("hidden");
  }

  const vatRow = document.getElementById("cartVatRow");
  if (erpState.settings?.vatEnabled && vatRow) {
    vatRow.classList.remove("hidden");
    const lbl = document.getElementById("cartVatLabel");
    const val = document.getElementById("cartVatVal");
    if (lbl) lbl.innerText = `VAT (${erpState.settings.vatRate}%):`;
    if (val) val.innerText = `Rs. ${vatAmount.toFixed(2)}`;
  } else if (vatRow) {
    vatRow.classList.add("hidden");
  }

  const cslRow = document.getElementById("cartCslRow");
  if (erpState.settings?.cslEnabled && cslRow) {
    cslRow.classList.remove("hidden");
    const lbl = document.getElementById("cartCslLabel");
    const val = document.getElementById("cartCslVal");
    if (lbl) lbl.innerText = `SSCL (${erpState.settings.cslRate}%):`;
    if (val) val.innerText = `Rs. ${cslAmount.toFixed(2)}`;
  } else if (cslRow) {
    cslRow.classList.add("hidden");
  }

  calculateCashChange();
  calculateSplitPaymentBalance();
  syncLiveCustomerDisplay();
  updateCheckoutButtonsVisibility();
}

export function selectPayMethod(method, syncCloud = true) {
  if (syncCloud) {
    persistActiveBillToCloud({ selectedPayMethod: method });
  }

  ["cash", "card", "transfer", "split", "credit"].forEach(m => {
    const tab = document.getElementById(`payTab-${m}`);
    const field = document.getElementById(`payFields-${m}`);
if (tab) {
  if (m === method) {
    tab.className = "pay-method-tab py-2 rounded-lg border-2 border-blue-600 bg-blue-50 text-blue-700 font-extrabold text-[10px] flex flex-col items-center cursor-pointer active:scale-95";
  } else {
    tab.className = "pay-method-tab py-2 rounded-lg border-2 border-gray-200 bg-gray-50 text-gray-600 font-extrabold text-[10px] flex flex-col items-center cursor-pointer active:scale-95";
  }
}
    if (field) {
      if (m === method) field.classList.remove("hidden");
      else field.classList.add("hidden");
    }
  });

  const activeEl = document.activeElement;
  if (method === "credit") {
    const currentBill = getActiveBillData();
    const custId = document.getElementById("posAttachedCustomerId")?.value || currentBill.customerId;
    if (custId && erpState.customers?.[custId]) {
      const cust = erpState.customers[custId];
      const nameIn = document.getElementById("creditCustomerName");
      const phoneIn = document.getElementById("creditCustomerPhone");
      if (nameIn && activeEl !== nameIn && !nameIn.value) nameIn.value = cust.name;
      if (phoneIn && activeEl !== phoneIn && !phoneIn.value) phoneIn.value = cust.phone;
    }
  }

  if (method === "split") {
    calculateSplitPaymentBalance();
  }
}

export function setQuickCashAmount(amt) {
  const currentBill = getActiveBillData();
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || "Dine-in";
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyRedeemed = parseFloat(redeemIn ? redeemIn.value : 0) || 0;

  const { netTotal } = calculateOrderTotals(currentBill.cart || [], currentDiscountType, discVal, oType, loyaltyRedeemed);

  const cashIn = document.getElementById("cashTendered");
  if (!cashIn) return;

  if (amt === "exact") {
    cashIn.value = netTotal.toFixed(2);
  } else {
    cashIn.value = amt;
  }

  calculateCashChange();
}

export function calculateCashChange() {
  const currentBill = getActiveBillData();
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || "Dine-in";
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyRedeemed = parseFloat(redeemIn ? redeemIn.value : 0) || 0;

  const { netTotal } = calculateOrderTotals(currentBill.cart || [], currentDiscountType, discVal, oType, loyaltyRedeemed);
  
  const tendered = parseFloat(document.getElementById("cashTendered")?.value || 0);
  const change = Math.max(0, tendered - netTotal);
  const changeEl = document.getElementById("cashChangeVal");
  if (changeEl) changeEl.innerText = `Rs. ${change.toFixed(2)}`;
}

export function calculateSplitPaymentBalance() {
  const currentBill = getActiveBillData();
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || "Dine-in";
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyRedeemed = parseFloat(redeemIn ? redeemIn.value : 0) || 0;

  const { netTotal } = calculateOrderTotals(currentBill.cart || [], currentDiscountType, discVal, oType, loyaltyRedeemed);

  const splitCash = parseFloat(document.getElementById("splitPayCash")?.value || 0);
  const splitCard = parseFloat(document.getElementById("splitPayCard")?.value || 0);
  const totalPaid = splitCash + splitCard;
  const remaining = Math.max(0, netTotal - totalPaid);

  const remEl = document.getElementById("splitPayRemainingVal");
  if (remEl) {
    remEl.innerText = `Rs. ${remaining.toFixed(2)}`;
    remEl.className = remaining === 0 ? "font-black text-green-600" : "font-black text-red-600";
  }
}

// 🖨️ KOT & BOT SLIP DISPATCHER (HIGH-CONTRAST LARGE READABLE FONT + DATE INCLUDED)
async function dispatchStationPrintSlip(targetPrinter, payload, ticketType) {
  const modalContainer = document.getElementById("kotPrintModal");
  if (!modalContainer) return;
  
  const tableEl = document.getElementById("kotPrintTable");
  const typeEl = document.getElementById("kotPrintType");
  const dateEl = document.getElementById("kotPrintDate");
  const timeEl = document.getElementById("kotPrintTime");
  const itemsContainer = document.getElementById("kotPrintItems");
  const titleHeader = document.getElementById("kotPrintModalHeaderTitle");
  
  if (titleHeader) {
    const st = (ticketType || "").toUpperCase();
    titleHeader.innerText = st === "BOT"
      ? "*** BAR ORDER TICKET (BOT) ***"
      : st === "KOT2"
        ? "*** KITCHEN 2 ORDER TICKET (KOT 2) ***"
        : "*** KITCHEN ORDER TICKET (KOT) ***";
  }
  const staffEl = document.getElementById("kotPrintStaff");
  const activeStaff = payload.cashierName || payload.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
  const orderTimeVal = payload.timestamp || Date.now();
  const orderDateStr = getLocalDateString(orderTimeVal);
  const orderTimeStr = new Date(orderTimeVal).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  
  if (tableEl) tableEl.innerText = `TABLE: ${payload.tableNo || 'N/A'}`;
  if (typeEl) typeEl.innerText = `TYPE: ${(payload.orderType || 'DINE-IN').toUpperCase()}`;
  if (dateEl) dateEl.innerText = `DATE: ${orderDateStr}`;
  if (timeEl) timeEl.innerText = orderTimeStr;
  if (staffEl) staffEl.innerText = `SERVER: ${activeStaff}`;
  
  const is58 = (erpState.settings?.paperWidth === "58mm");
  const itemFontSize = is58 ? "16.5px" : "19px";
  const qtyFontSize = is58 ? "19px" : "22px";
  const addonFontSize = is58 ? "11px" : "12px";
  const noteFontSize = is58 ? "12.5px" : "14px";
  
  if (itemsContainer) {
    itemsContainer.innerHTML = payload.items.map(i => `
      <div style="border-bottom: 1.5px dashed #000000; padding: 5px 0; margin-bottom: 3px; width: 100%; color: #000000;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; width: 100%;">
          <span style="flex: 1; min-width: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-weight: 900; font-size: ${itemFontSize}; line-height: 1.25; color: #000000; overflow-wrap: break-word; word-break: break-word;">
            ${escapeHTML(i.name)}${i.isAddOn ? ` <span style="font-size: ${addonFontSize}; border: 1.5px solid #000000; padding: 0 3px; font-weight: 900; vertical-align: middle;">ADD-ON</span>` : ''}
          </span>
          <span style="flex-shrink: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-weight: 900; font-size: ${qtyFontSize}; line-height: 1.15; text-align: right; padding-left: 8px; color: #000000; white-space: nowrap;">
            x${i.qty}
          </span>
        </div>
        ${i.note ? `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: ${noteFontSize}; font-weight: 800; background: #eeeeee; padding: 2px 5px; margin-top: 4px; border-left: 3px solid #000000; color: #000000; overflow-wrap: break-word; word-break: break-word;">>> NOTE: ${escapeHTML(i.note)}</div>` : ''}
      </div>
    `).join("");
  }
  
  const rawText = formatStationOrderTicket(payload, ticketType);
  return await sendDirectSilentPrint(targetPrinter, rawText, "kotPrintModal");
}

// 🖨️ SMART STATION ORDER SENDER
export async function sendOrderToKitchen(forceReprintAll = false) {
    if (isSendingToKitchen) return;
    const currentBill = getActiveBillData();
    if (currentBill.guestBillPrinted && !forceReprintAll) {
      showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් අලුත් ඇණවුම් යැවිය නොහැක.", "warning", "fa-lock");
      return;
    }
    const cartList = currentBill.cart ? [...currentBill.cart] : [];
    if (cartList.length === 0) return;
    
    isSendingToKitchen = true;
    try {
  const deltaKitchenItems = [];
  const deltaKitchen2Items = [];
  const deltaBarItems = [];
  const cartDeltaItems = [];
  const updatedCart = [];
  
  cartList.forEach(item => {
    const totalQty = parseInt(item.qty) || 0;
    const sentQty = parseInt(item.sentQty) || 0;
    const diff = totalQty - sentQty;
    
    if (diff > 0) {
      cartDeltaItems.push({
        ...item,
        qty: diff
      });
      const expandedPayloads = expandCartItemToKitchenItems(item, diff, { isAddOn: sentQty > 0 });
      expandedPayloads.forEach(orderItemPayload => {
        if (orderItemPayload.station === "bar") {
          deltaBarItems.push(orderItemPayload);
        } else if (orderItemPayload.station === "kitchen2") {
          deltaKitchen2Items.push(orderItemPayload);
        } else {
          deltaKitchenItems.push(orderItemPayload);
        }
      });
    }
    
    updatedCart.push({
      ...item,
      qty: totalQty,
      sentQty: totalQty
    });
  });
  
  const totalDeltaCount = deltaKitchenItems.length + deltaKitchen2Items.length + deltaBarItems.length;
  
  let kitchenItemsToPrint = [];
  let kitchen2ItemsToPrint = [];
  let barItemsToPrint = [];
  
  if (forceReprintAll === true) {
    cartList.forEach(item => {
      const q = parseInt(item.qty) || 0;
      if (q <= 0) return;
      expandCartItemToKitchenItems(item, q, { isAddOn: false }).forEach(pItem => {
        if (pItem.station === "bar") barItemsToPrint.push(pItem);
        else if (pItem.station === "kitchen2") kitchen2ItemsToPrint.push(pItem);
        else kitchenItemsToPrint.push(pItem);
      });
    });
  } else {
    if (totalDeltaCount === 0) {
      showLiveToast("⚠️ Order Info", "කුස්සියට හෝ බාර් එකට යැවීමට අලුත් ඇණවුම් නොමැත.", "info", "fa-circle-info");
      return;
    }
    kitchenItemsToPrint = deltaKitchenItems;
    kitchen2ItemsToPrint = deltaKitchen2Items;
    barItemsToPrint = deltaBarItems;
  }
  
  // 🛡️ Reject ONLY newly added unsent items on failure (keeps earlier sent items safe!)
  function revertOnlyUnsentItems(bill) {
    if (!bill || !Array.isArray(bill.cart)) return;
    const kept = [];
    bill.cart.forEach(it => {
      const sent = parseInt(it.sentQty) || 0;
      if (sent > 0) kept.push({ ...it, qty: sent });
    });
    bill.cart = kept;
    renderCartItemsUI();
    recalculateCartTotalsUI();
    renderBillTabsBar();
  }

  const relayKotToMain = shouldRelayKotToMain();
  const btnKOT = document.getElementById("btnSendKitchen");

  try {
    const activeStaffName = currentBill.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
    const sourceTerminalId = window.getTerminalId ? window.getTerminalId() : "";
    const sourceTerminalLabel = window.getTerminalLabel ? window.getTerminalLabel() : "";

    // ======================================================================
    // 📱 MOBILE / WAITER APK / PC #2 RELAY PATH: MAIN PC INTERNET + 6s ACK OR LAN
    // ======================================================================
    if (relayKotToMain && !forceReprintAll && totalDeltaCount > 0) {
      const tryLanOrderFallback = async () => {
        const lanUrl = (localStorage.getItem("tablet_lan_server_url") || "").trim().replace(/\/+$/, "");
        if (!lanUrl) return false;
        try {
          const ctrl = new AbortController();
          const tId = setTimeout(() => ctrl.abort(), 4500);
          const allLanItems = [...deltaKitchenItems, ...deltaKitchen2Items, ...deltaBarItems];
          const lanOrderUid = `${sourceTerminalId || "TRM"}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const res = await fetch(`${lanUrl}/api/order`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: ctrl.signal,
            body: JSON.stringify({
              tenantId: currentTenant,
              clientOrderUid: lanOrderUid,
              sourceTerminalId,
              sourceTerminalLabel,
              orderType: currentBill.orderType || "Dine-in",
              tableNo: currentBill.tableNo || "N/A",
              waiterName: activeStaffName,
              cashierName: activeStaffName,
              items: allLanItems,
              cartDeltaItems: cartDeltaItems,
              timestamp: new Date().toISOString()
            })
          });
          clearTimeout(tId);
          const lanJson = await res.json();
          if (res.ok && lanJson.success) {
            currentBill.cart = updatedCart;
            renderCartItemsUI();
            renderBillTabsBar();
            showLiveToast("📡 Order Sent via Wi-Fi LAN!", "Main PC #1 එකෙන් KOT/BOT Print විය.", "kitchen", "fa-print");
            return true;
          }
        } catch (lanErr) {
          console.warn("LAN fallback unreachable:", lanErr.message);
        }
        return false;
      };

      if (!(window.isRealCloudReady && window.isRealCloudReady()) || !dbRef || !pushFn || !currentTenant) {
        if (await tryLanOrderFallback()) return;
        revertOnlyUnsentItems(currentBill);
        showLiveToast("❌ Main PC Offline / Internet නැත!", "Order එක Main PC #1 වෙත නොගියේය. කරුණාකර සම්බන්ධතාවය පරීක්ෂා කර නැවත Order දමන්න.", "warning", "fa-wifi");
        return;
      }

      // 1. Fresh Heartbeat Check (Using Firebase Server Clock — immune to wrong phone clocks!)
      let sysStatus = erpState.systemStatus || {};
      try {
        const sSnap = await Promise.race([
          get(dbRef(`tenants/${currentTenant}/systemStatus`)),
          new Promise((_, rej) => setTimeout(() => rej(new Error("Status Timeout")), 3000))
        ]);
        if (sSnap && sSnap.exists()) sysStatus = sSnap.val();
      } catch (e) {}

      const serverNow = window.getServerNowMs ? window.getServerNowMs() : Date.now();
      const pingAgeMs = serverNow - parseFloat(sysStatus.pcLastPing || 0);

      if (!sysStatus.pcOnline || pingAgeMs > 35000) {
        if (await tryLanOrderFallback()) return;
        revertOnlyUnsentItems(currentBill);
        showLiveToast(
          "❌ Main PC එකට Internet නැත!",
          "ප්‍රධාන PC #1 වෙත Internet නොමැත (හෝ PC #1 Off කර ඇත). කරුණාකර Main PC එකට Hotspot / Internet සම්බන්ධ කර නැවත Order එක දමන්න.",
          "warning",
          "fa-triangle-exclamation"
        );
        return;
      }

      // 2. Push PendingPrint KOT & Wait up to 6.5 Seconds for Main PC #1 Print Confirmation!
      const allNewItems = [...deltaKitchenItems, ...deltaKitchen2Items, ...deltaBarItems];
      const pendingKotPayload = {
        billKey: activeBillId,
        sourceTerminalId,
        sourceTerminalLabel,
        orderType: currentBill.orderType || "Dine-in",
        tableNo: currentBill.tableNo || "N/A",
        waiterName: activeStaffName,
        cashierName: activeStaffName,
        items: allNewItems,
        timestamp: new Date().toISOString(),
        createdAtServerMs: serverNow,
        status: "PendingPrint",
        isPrinted: false,
        printError: ""
      };

      if (btnKOT) {
        btnKOT.disabled = true;
        btnKOT.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Printing on Main PC...`;
      }

      let kotRef = null;
      try {
        kotRef = await Promise.race([
          pushFn(dbRef(`tenants/${currentTenant}/kitchenOrders`), pendingKotPayload),
          new Promise((_, rej) => setTimeout(() => rej(new Error("Upload Timeout")), 4000))
        ]);
      } catch (pushErr) {
        revertOnlyUnsentItems(currentBill);
        if (btnKOT) btnKOT.innerHTML = `<i class="fa-solid fa-bell-concierge"></i> Send Kitchen`;
        showLiveToast("❌ Main PC එකට යැවීම අසාර්ථකයි", "Internet සම්බන්ධතාවය දුර්වලයි. නැවත උත්සාහ කරන්න.", "warning", "fa-wifi");
        return;
      }

      const ackResult = await new Promise((resolve) => {
        let finished = false;
        let unsubAck = null;

        const timer = setTimeout(() => {
          if (!finished) {
            finished = true;
            if (unsubAck) try { unsubAck(); } catch (e) {}
            resolve({ ok: false, reason: "timeout" });
          }
        }, 6500);

        unsubAck = onValue(dbRef(`tenants/${currentTenant}/kitchenOrders/${kotRef.key}`), (snap) => {
          const val = snap.val();
          if (!val || finished) return;
          if (val.isPrinted === true) {
            finished = true;
            clearTimeout(timer);
            if (unsubAck) try { unsubAck(); } catch (e) {}
            resolve({ ok: true });
          } else if (val.printError) {
            finished = true;
            clearTimeout(timer);
            if (unsubAck) try { unsubAck(); } catch (e) {}
            resolve({ ok: false, reason: "printer", error: val.printError });
          }
        });
      });

      if (btnKOT) btnKOT.innerHTML = `<i class="fa-solid fa-bell-concierge"></i> Send Kitchen`;

      if (!ackResult.ok) {
        // Abort KOT on Firebase so it NEVER prints late!
        if (kotRef && kotRef.key && updateFn) {
          updateFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${kotRef.key}`), { status: "Aborted" }).catch(() => {});
        }
        revertOnlyUnsentItems(currentBill);
        if (ackResult.reason === "printer") {
          showLiveToast("🖨️ Main PC Printer දෝෂයකි", `Main PC #1 හි Printer එක ක්‍රියාත්මක නැත (${ackResult.error}). Printer පරීක්ෂා කර නැවත Order එක දමන්න.`, "warning", "fa-print");
        } else {
          showLiveToast("❌ Main PC එකට Internet නැත!", "Main PC #1 වෙතින් KOT/BOT Print වීම තහවුරු වුණේ නැත. Main PC එකට Internet / Hotspot සම්බන්ධ කර නැවත Order එක දමන්න.", "warning", "fa-triangle-exclamation");
        }
        return;
      }

    // 3. Print Confirmed! Now ATOMICALLY merge newly sent items into latest activeBill on Firebase (4-Mobile Collision Proof!)
let targetBillKey = activeBillId;
if (currentBill._isLocalDraft && currentBill.tableNo) {
  try {
    const allCloudBillsSnap = await get(dbRef(`tenants/${currentTenant}/activeBills`));
    if (allCloudBillsSnap.exists()) {
      const allCloudBills = allCloudBillsSnap.val();
      const existingTblKey = Object.keys(allCloudBills).find(
        k => !allCloudBills[k]?.guestBillPrinted && window.isSameTable && window.isSameTable(allCloudBills[k]?.tableNo, currentBill.tableNo)
      );
      if (existingTblKey && existingTblKey !== targetBillKey) {
        delete erpState.activeBills[targetBillKey];
        targetBillKey = existingTblKey;
        setActiveBillId(targetBillKey);
      }
    }
  } catch (e) {}
}

      const sourceDeltas = cartDeltaItems.length > 0 ? cartDeltaItems : allNewItems;
      const cleanBaseBill = { ...currentBill };
      delete cleanBaseBill._isLocalDraft;
      delete cleanBaseBill._cloudSynced;

      const buildMergedCart = (existingCart) => {
        const merged = Array.isArray(existingCart) ? existingCart.map(m => ({ ...m })) : [];
        sourceDeltas.forEach(newIt => {
          const found = merged.find(m => m.dishId === newIt.dishId);
          if (found) {
            found.qty = (parseInt(found.qty) || 0) + (parseInt(newIt.qty) || 0);
            found.sentQty = (parseInt(found.sentQty) || 0) + (parseInt(newIt.qty) || 0);
            if (newIt.note) found.note = newIt.note;
          } else {
            const orig = updatedCart.find(u => u.dishId === newIt.dishId);
            merged.push({
              dishId: newIt.dishId,
              ...(newIt.isPromo ? {
                isPromo: true,
                promoId: newIt.promoId || "",
                promoCode: newIt.promoCode || "",
                promoComponents: newIt.promoComponents || []
              } : {}),
              name: newIt.name,
              price: orig ? orig.price : (newIt.price ?? (erpState.dishes?.[newIt.dishId]?.price || 0)),
              qty: parseInt(newIt.qty) || 1,
              sentQty: parseInt(newIt.qty) || 1,
              note: newIt.note || ""
            });
          }
        });
        return merged;
      };

      let finalMergedCart = updatedCart;
      if (transactionFn) {
        const txResult = await transactionFn(dbRef(`tenants/${currentTenant}/activeBills/${targetBillKey}`), (currCloudBill) => {
          if (currCloudBill && Array.isArray(currCloudBill.cart)) {
            return {
              ...currCloudBill,
              cart: buildMergedCart(currCloudBill.cart),
              updatedAt: new Date().toISOString()
            };
          }
          return {
            ...cleanBaseBill,
            cart: updatedCart,
            updatedAt: new Date().toISOString()
          };
        });
        if (txResult && txResult.snapshot && txResult.snapshot.exists()) {
          finalMergedCart = txResult.snapshot.val().cart || updatedCart;
        }
      } else {
        let latestBill = null;
        try {
          const bSnap = await get(dbRef(`tenants/${currentTenant}/activeBills/${targetBillKey}`));
          if (bSnap.exists()) latestBill = bSnap.val();
        } catch (e) {}
        finalMergedCart = (latestBill && Array.isArray(latestBill.cart)) ? buildMergedCart(latestBill.cart) : updatedCart;
        await setFn(dbRef(`tenants/${currentTenant}/activeBills/${targetBillKey}`), {
          ...cleanBaseBill,
          cart: finalMergedCart,
          updatedAt: new Date().toISOString()
        });
      }

      delete currentBill._isLocalDraft;
      currentBill._cloudSynced = true;
      currentBill.cart = finalMergedCart;

      if (currentBill.tableNo && updateFn) {
        const matchedTable = Object.entries(erpState.tables || {}).find(([, t]) => t.tableNo === currentBill.tableNo);
        if (matchedTable) {
          matchedTable[1].status = "Occupied";
          await updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), { status: "Occupied" });
        }
      }

      renderCartItemsUI();
      renderBillTabsBar();
      showLiveToast("🔥 Order Printed & Saved!", "KOT/BOT සාර්ථකව Main PC #1 එකෙන් Print වී Table එකට Save විය.", "kitchen", "fa-check");
      return;
    }

    // ======================================================================
    // 🖥️ MAIN PC (OR PC #2 DIRECT LAN MODE) PATH: WORKS 100% EVEN OFFLINE ON LOCAL PRINTERS
    // ======================================================================
    if (totalDeltaCount > 0) {
      const allNewItems = [...deltaKitchenItems, ...deltaKitchen2Items, ...deltaBarItems];
      const kotTicket = {
        billKey: activeBillId,
        sourceTerminalId,
        sourceTerminalLabel,
        orderType: currentBill.orderType || "Dine-in",
        tableNo: currentBill.tableNo || "N/A",
        waiterName: activeStaffName,
        cashierName: activeStaffName,
        items: allNewItems,
        timestamp: new Date().toISOString(),
        status: "Cooking",
        isPrinted: true
      };

      currentBill.cart = updatedCart;
      renderCartItemsUI();

      if (window.isRealCloudReady && window.isRealCloudReady() && dbRef && currentTenant) {
  if (pushFn) {
    pushFn(dbRef(`tenants/${currentTenant}/kitchenOrders`), kotTicket).catch(() => {});
  }
  if (currentBill.tableNo && updateFn) {
    const matchedTable = Object.entries(erpState.tables || {}).find(([, t]) => t.tableNo === currentBill.tableNo);
    if (matchedTable) {
      matchedTable[1].status = "Occupied";
      updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), { status: "Occupied" }).catch(() => {});
    }
  }
} else {
  // Offline Main PC: show immediately on KDS & mark table Occupied locally
  const localKotId = "local_kot_" + Date.now();
  if (!erpState.kitchenOrders) erpState.kitchenOrders = {};
  erpState.kitchenOrders[localKotId] = kotTicket;
  if (window.renderKDSOrdersGrid) window.renderKDSOrdersGrid();
  if (currentBill.tableNo) {
    const matchedTable = Object.entries(erpState.tables || {}).find(([, t]) => t.tableNo === currentBill.tableNo);
    if (matchedTable) matchedTable[1].status = "Occupied";
  }
}

persistActiveBillToCloud({ cart: updatedCart });
}

if (relayKotToMain && !forceReprintAll) {
  showLiveToast("🔥 Order Sent", "ඇණවුම සාර්ථකව කුස්සියට සහ බාර් එකට යවන ලදී.", "kitchen", "fa-fire-burner");
  return;
}

// 🖥️ DESKTOP LOCAL SILENT PRINT QUEUE (USES EFFECTIVE PER-PC PRINTERS)
enqueuePrintJob(async () => {
  const pr = getEffectivePrinters();
  const kotEnabledExtra = [pr.p1, pr.p4].filter(p => p && p.kot && p.device?.trim());
  const kitchenPrinter = ((pr.p2?.kot !== false ? pr.p2?.device : "") || kotEnabledExtra[0]?.device || pr.p1?.device || "").trim();
  const kitchen2Printer = ((pr.p6?.kot !== false ? pr.p6?.device : "") || kitchenPrinter || pr.p1?.device || "").trim();
  const barPrinter = ((pr.p3?.kot !== false ? pr.p3?.device : "") || kitchenPrinter || pr.p1?.device || "").trim();
  
  let printedSummary = [];
  let lastPrintedDev = "";
  const currentStaffForSlip = currentBill.waiterName || localStorage.getItem("current_cashier_name") || "Staff";
  
  const printStationGroup = async (items, primaryPrinter, ticketType, labelText, includeCounterCopies = false) => {
    if (items.length === 0) return;
    if (lastPrintedDev && primaryPrinter && lastPrintedDev.toLowerCase() === primaryPrinter.toLowerCase()) {
      await new Promise(resolve => setTimeout(resolve, 450));
    }
    const payload = {
      tableNo: currentBill.tableNo || "N/A",
      orderType: currentBill.orderType || "Dine-in",
      waiterName: currentStaffForSlip,
      cashierName: currentStaffForSlip,
      items,
      timestamp: new Date().toISOString()
    };
    await dispatchStationPrintSlip(primaryPrinter, payload, ticketType);
    lastPrintedDev = primaryPrinter;
    if (includeCounterCopies) {
      for (const extraP of kotEnabledExtra) {
        const d = extraP.device.trim();
        if (d && d.toLowerCase() !== primaryPrinter.toLowerCase()) {
          await new Promise(resolve => setTimeout(resolve, 300));
          await dispatchStationPrintSlip(d, payload, ticketType);
          lastPrintedDev = d;
        }
      }
    }
    printedSummary.push(labelText);
  };

  await printStationGroup(kitchenItemsToPrint, kitchenPrinter, "KOT", `KOT (Kitchen 1: ${kitchenItemsToPrint.length})`, true);
  await printStationGroup(kitchen2ItemsToPrint, kitchen2Printer, "KOT2", `KOT 2 (Kitchen 2: ${kitchen2ItemsToPrint.length})`, true);
  await printStationGroup(barItemsToPrint, barPrinter, "BOT", `BOT (Bar: ${barItemsToPrint.length})`, false);
  
  if (printedSummary.length > 0) {
    showLiveToast("🖨️ Orders Printed", `${printedSummary.join(" & ")} සාර්ථකව මුද්‍රණය විය!`, "kitchen", "fa-print");
  }
});
    
  } catch (err) {
  if (btnKOT) btnKOT.innerHTML = `<i class="fa-solid fa-bell-concierge"></i> Send Kitchen`;
  showLiveToast("⚠️ දෝෂයකි", "KOT/BOT මුද්‍රණයේදී දෝෂයක්: " + err.message, "warning", "fa-print");
}
} finally {
  isSendingToKitchen = false;
  renderCartItemsUI();
}
}

// ⚡ AUTO-PRINT INCOMING ORDERS RECEIVED FROM TABLETS (ONLY ON DESIGNATED MAIN PC!)
const recentlyPrintedOrderSignatures = new Set();

export async function handleIncomingCloudPrint(orderId, orderData, forceLanPrint = false) {
  if (!forceLanPrint && (!window.isMainCounterPC || !window.isMainCounterPC())) return;
  if (!orderData || !orderData.items || orderData.isPrinted === true) return;
  if (orderData.status !== "PendingPrint" && orderData.status !== "Cooking" && orderData.status !== "PendingCancelPrint") return;

  const isCancelSlip = (orderData.status === "PendingCancelPrint" || orderData.isCancelSlip === true);

  // Reject stale PendingPrint / PendingCancelPrint older than 20s (Waiter already timed out)
  if ((orderData.status === "PendingPrint" || orderData.status === "PendingCancelPrint") && orderData.createdAtServerMs && window.getServerNowMs) {
    if ((window.getServerNowMs() - orderData.createdAtServerMs) > 20000) return;
  }

  const orderSig = `${orderId}_${orderData.tableNo || 'NA'}_${orderData.timestamp || ''}`;
  if (recentlyPrintedOrderSignatures.has(orderSig)) return;
  recentlyPrintedOrderSignatures.add(orderSig);
  setTimeout(() => recentlyPrintedOrderSignatures.delete(orderSig), 60000);

  // 🛡️ Atomic Cloud Print Claim Lock (Guarantees 0% duplicate KOT/BOT even across 2 PCs!)
  const myTermId = window.getTerminalId ? window.getTerminalId() : "MAIN_PC";
  if (!forceLanPrint && transactionFn && dbRef && currentTenant && window.isRealCloudReady && window.isRealCloudReady()) {
    try {
      const claimRes = await Promise.race([
        transactionFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${orderId}`), (curr) => {
          if (!curr || curr.isPrinted === true || curr.status === "Aborted") return;
          if (curr.printClaimedBy && curr.printClaimedBy !== myTermId && (Date.now() - (curr.printClaimedAt || 0) < 15000)) {
            return;
          }
          return {
            ...curr,
            printClaimedBy: myTermId,
            printClaimedAt: Date.now()
          };
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("Claim Timeout")), 2000))
      ]);
      if (claimRes && !claimRes.committed) {
        return;
      }
    } catch (claimErr) {
      console.warn("Print claim check bypassed:", claimErr.message);
    }
  }

  const getStationForIncoming = (item) => {
    const st = (item.station || "").toLowerCase().trim();
    if (st === "bar" || st === "kitchen2" || st === "kitchen") return st;
    return getDishStationTarget(item.dishId);
  };
  const kitchenItems = (orderData.items || []).filter(i => getStationForIncoming(i) === "kitchen");
  const kitchen2Items = (orderData.items || []).filter(i => getStationForIncoming(i) === "kitchen2");
  const barItems = (orderData.items || []).filter(i => getStationForIncoming(i) === "bar");

  enqueuePrintJob(async () => {
    const pr = getEffectivePrinters();
    const kitchenPrinter = (pr.p2?.device || pr.p1?.device || "").trim();
    const kitchen2Printer = (pr.p6?.device || kitchenPrinter || pr.p1?.device || "").trim();
    const barPrinter = (pr.p3?.device || kitchenPrinter || pr.p1?.device || "").trim();

    let printedSummary = [];
    let allPrintedOk = true;
    let lastPrintedDev = "";

    const dispatchIncomingGroup = async (items, printerDev, ticketType, summaryPrefix) => {
      if (items.length === 0) return;
      if (lastPrintedDev && printerDev && lastPrintedDev.toLowerCase() === printerDev.toLowerCase()) {
        await new Promise(resolve => setTimeout(resolve, 450));
      }
      const payload = {
        tableNo: orderData.tableNo || "N/A",
        orderType: orderData.orderType || "Dine-in",
        waiterName: orderData.waiterName || orderData.cashierName || "",
        cashierName: orderData.cashierName || orderData.waiterName || "",
        items,
        timestamp: orderData.timestamp || new Date().toISOString()
      };
      const ok = isCancelSlip
        ? await sendDirectSilentPrint(printerDev, formatCancellationTicket(payload, ticketType))
        : await dispatchStationPrintSlip(printerDev, payload, ticketType);
      lastPrintedDev = printerDev;
      if (!ok) allPrintedOk = false;
      else printedSummary.push(`${summaryPrefix} (${items.length})`);
    };

    await dispatchIncomingGroup(kitchenItems, kitchenPrinter, "KOT", isCancelSlip ? "VOID KOT" : "KOT");
    await dispatchIncomingGroup(kitchen2Items, kitchen2Printer, "KOT2", isCancelSlip ? "VOID KOT 2" : "KOT 2");
    await dispatchIncomingGroup(barItems, barPrinter, "BOT", isCancelSlip ? "VOID BOT" : "BOT");

    // 🛡️ ONLY confirm isPrinted: true AFTER actual hardware printer succeeds!
    if (dbRef && updateFn && currentTenant && isAuthReady()) {
      if (allPrintedOk) {
        const finalStatus = isCancelSlip ? "CancelPrinted" : "Cooking";
        orderData.isPrinted = true;
        orderData.status = finalStatus;
        await updateFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${orderId}`), {
          isPrinted: true,
          status: finalStatus,
          printError: ""
        }).catch(() => {});
      } else {
        await updateFn(dbRef(`tenants/${currentTenant}/kitchenOrders/${orderId}`), {
          isPrinted: false,
          printClaimedBy: null,
          printError: "Thermal Printer Offline / Error"
        }).catch(() => {});
      }
    }

    if (allPrintedOk && printedSummary.length > 0) {
      showLiveToast(
        isCancelSlip ? "❌ Tablet Cancel Printed" : "🖨️ Tablet Order Printed",
        `Table #${orderData.tableNo || 'N/A'} [${printedSummary.join(" & ")}] Auto-Print විය.`,
        isCancelSlip ? "warning" : "kitchen",
        "fa-print"
      );
    }
  });
}

export async function printPhysicalKOTSlip(kot) {
  await sendOrderToKitchen(false);
}

export async function printPreBillEstimate() {
    if (!erpState.settings?.preBillEnabled) {
      showLiveToast("🚫 Pre-Bill Disabled", "Settings වලින් Pre-Bill පහසුකම Tick කර Save කර නැත.", "warning", "fa-lock");
      return;
    }
    const currentBill = getActiveBillData();
  const cartList = currentBill.cart || [];
  if (cartList.length === 0) return;

  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || "Dine-in";
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  const loyaltyRedeemed = parseFloat(redeemIn ? redeemIn.value : 0) || 0;

  const { subtotal, discountAmount, loyaltyDiscount, actualPointsConsumed, scAmount, vatAmount, cslAmount, netTotal } = calculateOrderTotals(cartList, currentDiscountType, discVal, oType, loyaltyRedeemed);

  const activeCashierName = localStorage.getItem("current_cashier_name") || "Cashier";

const estimateData = {
  invoiceNumber: generateCollisionProofEstimateNumber(),
  orderType: oType,
  tableNo: currentBill.tableNo || "N/A",
  waiterName: currentBill.waiterName || "",
  cashierName: activeCashierName,
  customerId: currentBill.customerId || "",
  customerName: currentBill.customerName || "",
  customerPhone: currentBill.customerPhone || "",
  items: cartList,
  subtotal: subtotal,
  discountAmount: discountAmount,
  loyaltyDiscount: loyaltyDiscount || 0,
  loyaltyPointsRedeemed: actualPointsConsumed || 0,
  scAmount: scAmount,
  vatAmount: vatAmount,
  cslAmount: cslAmount,
  netTotal: netTotal,
  payment: { method: "PRE-BILL (UNPAID)" },
  createdAt: new Date().toISOString()
};

  await printThermalReceipt(estimateData);
  showLiveToast("📄 Pre-Bill Printed", `Table ${currentBill.tableNo || 'N/A'} සඳහා Estimate බිලක් Print කරන ලදී.`, "info", "fa-file-lines");
}

let isPrintingGuestBill = false;

// 🧾 STEP 1 (2-STEP MODE): PRINT GUEST BILL WITHOUT CLEARING CART OR SETTLING PAYMENT
export async function printGuestBillForTable(sendWhatsApp = false) {
    if (isPrintingGuestBill) return;
    const currentBill = getActiveBillData();
    const cartList = currentBill.cart || [];
    if (cartList.length === 0) return;
    
    isPrintingGuestBill = true;
    try {
  
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || currentBill.orderType || "Dine-in";
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  let loyaltyRedeemed = parseFloat(redeemIn ? redeemIn.value : (currentBill.loyaltyPointsRedeemed || 0)) || 0;
  
  const attachedCustomerId = document.getElementById("posAttachedCustomerId")?.value || currentBill.customerId || "";
  if (attachedCustomerId && erpState.customers?.[attachedCustomerId]) {
    const maxPts = Math.max(0, parseFloat(erpState.customers[attachedCustomerId].loyaltyPoints || 0));
    loyaltyRedeemed = Math.min(Math.max(0, loyaltyRedeemed), maxPts);
  } else {
    loyaltyRedeemed = 0;
  }

  const { subtotal, discountAmount, loyaltyDiscount, actualPointsConsumed, pointRupeeValue, scAmount, vatAmount, cslAmount, netTotal } = calculateOrderTotals(
    cartList,
    currentDiscountType,
    discVal,
    oType,
    loyaltyRedeemed
  );
  
  const pendingInvNo = currentBill.pendingInvoiceNumber || generateCollisionProofInvoiceNumber();
  const activeCashierName = localStorage.getItem("current_cashier_name") || "Cashier";
  
  let assignedWaiter = currentBill.waiterName || "";
  if (!assignedWaiter && currentBill.tableNo) {
    const tObj = Object.values(erpState.tables || {}).find(t => t.tableNo === currentBill.tableNo);
    if (tObj && tObj.assignedWaiter) assignedWaiter = tObj.assignedWaiter;
  }
  
  let attachedCustomerName = currentBill.customerName || "";
  let attachedCustomerPhone = currentBill.customerPhone || "";
  if (attachedCustomerId && erpState.customers?.[attachedCustomerId]) {
    attachedCustomerName = erpState.customers[attachedCustomerId].name || attachedCustomerName;
    attachedCustomerPhone = erpState.customers[attachedCustomerId].phone || attachedCustomerPhone;
  }
  
  const guestBillData = {
    invoiceNumber: pendingInvNo,
    orderType: oType,
    tableNo: currentBill.tableNo || "N/A",
    waiterName: assignedWaiter,
    cashierName: activeCashierName,
    customerId: attachedCustomerId,
    customerName: attachedCustomerName,
    customerPhone: attachedCustomerPhone,
    items: cartList,
    subtotal: subtotal,
    discountAmount: discountAmount,
    loyaltyDiscount: loyaltyDiscount || 0,
    loyaltyPointsRedeemed: actualPointsConsumed || 0,
    loyaltyPointValue: pointRupeeValue || 1.0,
    scAmount: scAmount,
    vatAmount: vatAmount,
    cslAmount: cslAmount,
    netTotal: netTotal,
    isUnsettledGuestBill: true,
    payment: { method: "AWAITING PAYMENT" },
    createdAt: new Date().toISOString()
  };
  
  // Persist locked Guest Bill state (NEVER clears cart until Settle Payment!)
  await persistActiveBillToCloud({
    guestBillPrinted: true,
    pendingInvoiceNumber: pendingInvNo
  });
  
  if (sendWhatsApp) {
    const hotelName = currentTenantInfo?.hotelName || "Restaurant ERP";
    await sendInvoiceViaWhatsApp(guestBillData, hotelName);
  } else {
    await printThermalReceipt(guestBillData);
  }
  
  syncActiveBillToFormUI();
  renderBillTabsBar();
  showLiveToast("🧾 Guest Bill Printed", `බිල (${pendingInvNo}) Print විය. Cash/Card ආ පසු 'Settle Payment' ඔබන්න. (Cart එක Lock කර ඇත)`, "info", "fa-lock");
  } finally {
    isPrintingGuestBill = false;
  }
}

// ✅ STEP 2 (2-STEP MODE): SETTLE PAYMENT AFTER GUEST SENDS CASH / CARD
export async function settleTwoStepBill() {
  const shouldPrintPaid = document.getElementById("settlePrintFinalReceiptCb")?.checked ?? true;
  await processOrder(false, { skipPrint: !shouldPrintPaid });
}

// ⚡ OPTIMISTIC ZERO-LAG INSTANT BILL PROCESSOR (SUPPORTS BOTH 1-STEP & 2-STEP MODES)
export async function processOrder(sendWhatsApp = false, options = {}) {
    if (isProcessingOrder) return;
    const currentBill = getActiveBillData();
    const cartList = currentBill.cart || [];
    if (cartList.length === 0) return;
    
    isProcessingOrder = true;
    const _btnPay = document.getElementById("btnCheckout");
    const _btnWA = document.getElementById("btnWhatsAppCheckout");
    const _btnTwo = document.getElementById("btnSettleTwoStep");
    if (_btnPay) _btnPay.disabled = true;
    if (_btnWA) _btnWA.disabled = true;
    if (_btnTwo) _btnTwo.disabled = true;
    
    try {
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = currentBill.guestBillPrinted
    ? (parseFloat(currentBill.discountVal || 0) || 0)
    : (parseFloat(discIn ? discIn.value : 0) || 0);
  const oType = currentBill.guestBillPrinted
    ? (currentBill.orderType || "Dine-in")
    : (document.getElementById("orderType")?.value || currentBill.orderType || "Dine-in");
  
  const redeemIn = document.getElementById("cartLoyaltyRedeemInput");
  let loyaltyRedeemed = currentBill.guestBillPrinted
    ? (parseFloat(currentBill.loyaltyPointsRedeemed || 0) || 0)
    : (parseFloat(redeemIn ? redeemIn.value : (currentBill.loyaltyPointsRedeemed || 0)) || 0);

  const attachedCustomerId = document.getElementById("posAttachedCustomerId")?.value || currentBill.customerId || "";
  const isRegisteredCustomer = !!(attachedCustomerId && erpState.customers?.[attachedCustomerId]);
  if (isRegisteredCustomer) {
    const maxPts = Math.max(0, parseFloat(erpState.customers[attachedCustomerId].loyaltyPoints || 0));
    loyaltyRedeemed = Math.min(Math.max(0, loyaltyRedeemed), maxPts);
  } else {
    loyaltyRedeemed = 0;
  }

  const { subtotal, discountAmount, loyaltyDiscount, actualPointsConsumed, pointRupeeValue, scAmount, vatAmount, cslAmount, netTotal } = calculateOrderTotals(
    cartList,
    currentDiscountType,
    currentUserRole === "waiter" ? 0 : discVal,
    oType,
    loyaltyRedeemed
  );

  // Manager Authorization PIN Gate for large discounts applied by Cashier / Shift Supervisor
  const maxDiscPct = Number.isFinite(parseFloat(erpState.settings?.maxCashierDiscountPercent)) ? parseFloat(erpState.settings.maxCashierDiscountPercent) : 10;
  const maxDiscAmt = Number.isFinite(parseFloat(erpState.settings?.maxCashierDiscountAmount)) ? parseFloat(erpState.settings.maxCashierDiscountAmount) : 500;
  const discPctOfSub = subtotal > 0 ? (discountAmount / subtotal) * 100 : 0;
  const isPrivilegedRole = ["owner", "superAdmin", "superadmin", "manager"].includes(currentUserRole);
  if (!isPrivilegedRole && discountAmount > 0 && (discPctOfSub > maxDiscPct || discountAmount > maxDiscAmt)) {
    if (window.requestManagerPinApproval) {
      const approved = await window.requestManagerPinApproval(
        `විශාල Discount එකක් (Rs. ${discountAmount.toFixed(2)} / ${discPctOfSub.toFixed(1)}%) අනුමත කිරීමට Manager PIN එක ඇතුළත් කරන්න:`
      );
      if (!approved) {
        showLiveToast("🚫 Discount Denied", "Manager අනුමැතිය නොමැතිව මෙම Discount එක යෙදිය නොහැක.", "warning", "fa-shield-halved");
        return;
      }
    }
  }

  const payMethod = currentBill.selectedPayMethod || "cash";
  let payDetails = { method: payMethod };
  
  if (payMethod === "cash") {
    const cashIn = document.getElementById("cashTendered");
    const tendered = parseFloat(cashIn?.value || netTotal);
    if (tendered < netTotal) {
      showLiveToast("⚠️ මුදල් මදි", "දුන් මුදල (Cash) බිල්පතේ මුළු මුදලට වඩා අඩු විය නොහැක.", "warning", "fa-money-bill-wave");
      if (cashIn) {
        cashIn.focus();
        cashIn.select();
      }
      return;
    }
    payDetails.cashTendered = tendered;
    payDetails.change = Math.max(0, tendered - netTotal);
  } else if (payMethod === "card") {
    const cardType = document.getElementById("cardType")?.value || "Visa";
    const cardIn = document.getElementById("cardLast4");
    const cardLast4 = cardIn?.value.trim() || "";
    
    payDetails.cardType = cardType;
    payDetails.last4 = cardLast4;
  } else if (payMethod === "transfer") {
    const transIn = document.getElementById("transferRef");
    const refNo = transIn?.value.trim();
    if (!refNo) {
      showLiveToast("⚠️ Reference ID", "කරුණාකර Transaction ID / Reference අංකය ඇතුළත් කරන්න.", "warning", "fa-mobile-screen-button");
      if (transIn) transIn.focus();
      return;
    }
    payDetails.refNo = refNo;
  } else if (payMethod === "split") {
  const sCash = parseFloat(document.getElementById("splitPayCash")?.value || 0);
  const sCard = parseFloat(document.getElementById("splitPayCard")?.value || 0);
  const sCardType = document.getElementById("splitCardType")?.value || "Visa";
  if (sCash < 0 || sCard < 0 || isNaN(sCash) || isNaN(sCard)) {
    showLiveToast("⚠️ මුදල් අගය වැරදිය", "Split Cash සහ Card අගයන් සෘණ විය නොහැක.", "warning", "fa-layer-group");
    return;
  }
  if (Math.abs((sCash + sCard) - netTotal) > 0.05) {
    showLiveToast("⚠️ Split Balance", `Split Payment මුදල මුළු මුදලට (Rs. ${netTotal.toFixed(2)}) සමාන විය යුතුය.`, "warning", "fa-layer-group");
    return;
  }
  payDetails.splitCash = sCash;
  payDetails.splitCard = sCard;
  payDetails.cardType = sCardType;
  } else if (payMethod === "credit") {
    const nameIn = document.getElementById("creditCustomerName");
    const phoneIn = document.getElementById("creditCustomerPhone");
    const custObj = isRegisteredCustomer ? erpState.customers[attachedCustomerId] : null;
    const custName = nameIn?.value.trim() || custObj?.name || currentBill.customerName || "";
    const custPhone = phoneIn?.value.trim() || custObj?.phone || currentBill.customerPhone || "";
    if (!custName) {
      showLiveToast("⚠️ පාරිභෝගික විස්තර", "කරුණාකර පාරිභෝගිකයාගේ නම ඇතුළත් කරන්න.", "warning", "fa-user-tag");
      if (nameIn) nameIn.focus();
      return;
    }
    payDetails.customerName = custName;
    payDetails.customerPhone = custPhone;
  }
  
  const invoiceNumber = currentBill.pendingInvoiceNumber || generateCollisionProofInvoiceNumber();
  
  let assignedWaiter = currentBill.waiterName || "";
  if (!assignedWaiter && currentBill.tableNo) {
    const tObj = Object.values(erpState.tables || {}).find(t => t.tableNo === currentBill.tableNo);
    if (tObj && tObj.assignedWaiter) {
      assignedWaiter = tObj.assignedWaiter;
    }
  }

// 🛡️ REPAIRED & BULLETPROOF: NO GHOST CUSTOMERS EVER ATTACHED
let attachedCustomerName = "";
let attachedCustomerPhone = "";

const loyaltyEnabled = erpState.settings?.loyaltyEnabled !== false;
const loyaltyEarnRate = parseFloat(erpState.settings?.loyaltyEarnRate || erpState.settings?.loyaltyRate || 100);
const actualLoyaltyRedeemed = loyaltyEnabled ? (actualPointsConsumed || 0) : 0;

// Registered Customer කෙනෙක් Link කර ඇත්නම් පමණක් Points ගණනය කරයි (divide-by-zero guarded!)
const earnedLoyaltyPoints = (isRegisteredCustomer && loyaltyEnabled && loyaltyEarnRate > 0)
  ? Math.floor(netTotal / loyaltyEarnRate)
  : 0;
let customerPointsBalance = 0;

if (isRegisteredCustomer) {
  const cust = erpState.customers[attachedCustomerId];
  attachedCustomerName = cust.name || currentBill.customerName || "";
  attachedCustomerPhone = cust.phone || currentBill.customerPhone || "";
  customerPointsBalance = Math.max(0, Math.round((parseFloat(cust.loyaltyPoints || 0) - actualLoyaltyRedeemed + earnedLoyaltyPoints) * 100) / 100);
} else if (payMethod === "credit" && payDetails.customerName) {
  attachedCustomerName = payDetails.customerName;
  attachedCustomerPhone = payDetails.customerPhone || "";
}

const activeCashierName = localStorage.getItem("current_cashier_name") || "Cashier";
const settleTerminalId = window.getTerminalId ? window.getTerminalId() : "";
const settleTerminalLabel = window.getTerminalLabel ? window.getTerminalLabel() : "";

const invoiceData = {
  invoiceNumber: invoiceNumber,
  orderType: oType,
  tableNo: currentBill.tableNo || "N/A",
  waiterName: assignedWaiter,
  cashierName: activeCashierName,
  terminalId: settleTerminalId,
  terminalLabel: settleTerminalLabel,
  customerId: attachedCustomerId,
  customerName: attachedCustomerName,
  customerPhone: attachedCustomerPhone,
  items: cartList,
  subtotal: subtotal,
  discountAmount: discountAmount,
  loyaltyDiscount: loyaltyDiscount || 0,
  loyaltyPointsRedeemed: actualLoyaltyRedeemed || 0,
  loyaltyPointValue: pointRupeeValue || 1.0,
  loyaltyPointsEarned: earnedLoyaltyPoints || 0,
  loyaltyPointsBalance: isRegisteredCustomer ? customerPointsBalance : null,
  scAmount: scAmount,
  vatAmount: vatAmount,
  cslAmount: cslAmount,
  netTotal: netTotal,
  payment: payDetails,
  date: getLocalDateString(),
  createdAt: new Date().toISOString()
};

const savedActiveBillId = activeBillId;
if (window._settledOfflineBillKeys && window._settledOfflineBillKeys.has(savedActiveBillId)) {
  showLiveToast("⚠️ Already Settled", "මෙම බිල දැනටමත් Settle කර ඇත!", "warning", "fa-lock");
  return;
}

// 🛡️ MULTI-PC ATOMIC DOUBLE-SETTLE GUARD: Prevents PC #1 & PC #2 from settling the same table twice!
if (currentBill._cloudSynced === true && window.isRealCloudReady && window.isRealCloudReady() && transactionFn && dbRef && currentTenant) {
  try {
    const settleClaim = await Promise.race([
      transactionFn(dbRef(`tenants/${currentTenant}/activeBills/${savedActiveBillId}`), (curr) => {
        if (!curr) return;
        if (curr.settlingBy && curr.settlingBy !== settleTerminalId && (Date.now() - (curr.settlingAt || 0) < 12000)) {
          return;
        }
        return {
          ...curr,
          settlingBy: settleTerminalId,
          settlingAt: Date.now()
        };
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Settle Guard Timeout")), 2500))
    ]);
    if (settleClaim && !settleClaim.committed) {
      showLiveToast("⚠️ බිල දැනටමත් Settle වී ඇත!", "මෙම බිල වෙනත් Cashier PC එකකින් දැනටමත් Settle කර හෝ පියවමින් පවතී!", "warning", "fa-lock");
      return;
    }
  } catch (guardErr) {
    console.warn("Multi-PC settle guard fallback offline:", guardErr.message);
  }
}

const releasedTablesList = currentBill.tableNo ? [currentBill.tableNo, ...(currentBill.mergedTables || [])] : [];

// Calculate recipe stock deductions now
const isRecipeMode = (erpState.settings?.inventoryMode || "recipe") === "recipe";
const stockDeductions = {};
if (isRecipeMode) {
  const deductDishRecipe = (dishIdKey, multQty) => {
    const dish = erpState.dishes?.[dishIdKey];
    if (dish && dish.ingredients && Array.isArray(dish.ingredients)) {
      for (const ing of dish.ingredients) {
        const rawItem = erpState.rawItems?.[ing.rawId];
        if (rawItem) {
          const convertedQtyPerPortion = convertRecipeQtyToBaseUnit(rawItem.unit, ing.qty, ing.unit);
          const totalDeduct = convertedQtyPerPortion * multQty;
          stockDeductions[ing.rawId] = (stockDeductions[ing.rawId] || 0) + totalDeduct;
        }
      }
    }
  };

  for (const item of cartList) {
    const itemQty = parseInt(item.qty) || 1;
    if (item.isPromo || String(item.dishId || "").startsWith("promo_")) {
      const comps = getPromoComponentsForCartItem(item);
      for (const comp of comps) {
        deductDishRecipe(comp.dishId, itemQty * (parseInt(comp.qty, 10) || 1));
      }
    } else {
      deductDishRecipe(item.dishId, itemQty);
    }
  }
}

const vaultPayload = {
  tenantId: currentTenant,
  invoiceNumber,
  invoiceData,
  settledBillKey: savedActiveBillId,
  releasedTableNos: releasedTablesList,
  stockDeductions,
  syncedRawIds: [],
  invoiceSynced: false,
  customerSynced: false,
  customerUpdate: isRegisteredCustomer ? {
    customerId: attachedCustomerId,
    netTotal,
    loyaltyRedeemed: actualLoyaltyRedeemed,
    earnedLoyaltyPoints
  } : null,
  creditRecord: payMethod === "credit" ? {
    invoiceNumber,
    customerId: attachedCustomerId,
    customerName: payDetails.customerName,
    customerPhone: payDetails.customerPhone,
    amount: netTotal,
    status: "Unpaid",
    date: getLocalDateString(),
    createdAt: invoiceData.createdAt
  } : null,
  syncError: "",
  createdAt: invoiceData.createdAt
};

// 🛡️ STEP 1: MUST SAVE TO PERMANENT LOCAL DB BEFORE PRINTING!
const useVault = !!(window.electronAPI && window.electronAPI.vaultAddInvoice);
if (useVault) {
  const vaultRes = await window.electronAPI.vaultAddInvoice(vaultPayload);
  if (!vaultRes || !vaultRes.success) {
    showLiveToast("🚫 Local DB Save Failed!", `බිල Hard Disk එකේ Save කිරීමට නොහැකි වූ බැවින් Print නොකරන ලදී. (${vaultRes?.error || 'Disk Error'})`, "warning", "fa-triangle-exclamation");
    return;
  }
} else if (localDBInstance) {
  try {
    vaultPayload.id = await localDBInstance.offlineInvoices.add({ ...vaultPayload, synced: 0 });
  } catch (dexErr) {
    showLiveToast("🚫 Local DB Save Failed!", "Local DB Save දෝෂය නිසා බිල Print නොකරන ලදී.", "warning", "fa-triangle-exclamation");
    return;
  }
}

// 🛡️ STEP 2: LOCAL SAVE CONFIRMED -> NOW PRINT / WHATSAPP & UPDATE LOCAL UI!
if (!window._settledOfflineBillKeys) window._settledOfflineBillKeys = new Set();
window._settledOfflineBillKeys.add(savedActiveBillId);

if (!erpState.invoices) erpState.invoices = {};
erpState.invoices[`inv_${invoiceNumber}`] = { ...invoiceData, _isLocalPending: true };

// Apply stock deduction locally
Object.entries(stockDeductions).forEach(([rawId, deductQty]) => {
  if (erpState.rawItems[rawId]) {
    erpState.rawItems[rawId].stock = Math.max(0, parseFloat(((erpState.rawItems[rawId].stock || 0) - deductQty).toFixed(3)));
  }
});

// Apply customer points locally & persist cache immediately
if (isRegisteredCustomer && erpState.customers?.[attachedCustomerId]) {
  const cust = erpState.customers[attachedCustomerId];
  cust.loyaltyPoints = Math.max(0, Math.round((parseFloat(cust.loyaltyPoints || 0) - actualLoyaltyRedeemed + earnedLoyaltyPoints) * 100) / 100);
  cust.totalSpend = Math.round((parseFloat(cust.totalSpend || 0) + netTotal) * 100) / 100;
  cust.totalVisits = parseInt(cust.totalVisits || 0) + 1;
  cust.lastVisit = invoiceData.createdAt;
  try { localStorage.setItem("cached_erp_customers", JSON.stringify(erpState.customers)); } catch (e) {}
  if (window.electronAPI && window.electronAPI.vaultSaveSnapshot && currentTenant) {
    window.electronAPI.vaultSaveSnapshot({ tenantId: currentTenant, nodeKey: "customers", data: erpState.customers }).catch(() => {});
  }
  if (window.renderCustomersTable) window.renderCustomersTable();
}

// Track Credit Ledger locally immediately (works 100% offline & updates CRM unpaid balances)
if (payMethod === "credit" && vaultPayload.creditRecord) {
  if (!erpState.customerCredits) erpState.customerCredits = {};
  erpState.customerCredits[`credit_${invoiceNumber}`] = {
    ...vaultPayload.creditRecord,
    invoiceId: `inv_${invoiceNumber}`,
    _isLocalPending: true
  };
  try { localStorage.setItem("cached_erp_customerCredits", JSON.stringify(erpState.customerCredits)); } catch (e) {}
  if (window.electronAPI && window.electronAPI.vaultSaveSnapshot && currentTenant) {
    window.electronAPI.vaultSaveSnapshot({ tenantId: currentTenant, nodeKey: "customerCredits", data: erpState.customerCredits }).catch(() => {});
  }
  if (window.renderCustomerCreditsLedger) window.renderCustomerCreditsLedger();
  if (window.renderCustomersTable) window.renderCustomersTable();
}

// Release tables locally
releasedTablesList.forEach(tblNumStr => {
  const tNum = extractTableNum(tblNumStr);
  const hasOtherBillsOnTable = Object.entries(erpState.activeBills || {}).some(
    ([k, b]) => k !== savedActiveBillId && (extractTableNum(b.tableNo) === tNum || (b.mergedTables && b.mergedTables.some(m => extractTableNum(m) === tNum))) && b.cart && b.cart.length > 0
  );
  if (!hasOtherBillsOnTable) {
    const matchedTable = Object.entries(erpState.tables || {}).find(([, t]) => extractTableNum(t.tableNo) === tNum);
    if (matchedTable) {
      matchedTable[1].status = "Available";
      delete matchedTable[1].mergedInto;
      delete matchedTable[1].mergedWith;
    }
  }
});

payDetails.items = cartList;
syncLiveCustomerDisplay(true, payDetails);

if (sendWhatsApp) {
  const hotelName = currentTenantInfo?.hotelName || "Restaurant ERP";
  sendInvoiceViaWhatsApp(invoiceData, hotelName);
} else if (!options?.skipPrint) {
  printThermalReceipt(invoiceData);
}

// Clear inputs immediately
const cashIn = document.getElementById("cashTendered");
const cardIn = document.getElementById("cardLast4");
const cardTypeSel = document.getElementById("cardType");
const transIn = document.getElementById("transferRef");
const splitC = document.getElementById("splitPayCash");
const splitCard = document.getElementById("splitPayCard");
const nameIn = document.getElementById("creditCustomerName");
const phoneIn = document.getElementById("creditCustomerPhone");
if (discIn) discIn.value = "";
if (redeemIn) redeemIn.value = "";
if (cashIn) cashIn.value = "";
if (cardIn) cardIn.value = "";
if (cardTypeSel) cardTypeSel.value = "Visa";
if (transIn) transIn.value = "";
if (splitC) splitC.value = "";
if (splitCard) splitCard.value = "";
if (nameIn) nameIn.value = "";
if (phoneIn) phoneIn.value = "";

const custBadge = document.getElementById("posSelectedCustomerBadge");
const custIdIn = document.getElementById("posAttachedCustomerId");
const custNameLabel = document.getElementById("posSelectedCustomerName");
const custPtsLabel = document.getElementById("posSelectedCustomerPoints");
const redeemBox = document.getElementById("posLoyaltyRedeemBox");

if (custBadge) custBadge.classList.add("hidden");
if (redeemBox) redeemBox.classList.add("hidden");
if (custIdIn) custIdIn.value = "";
if (custNameLabel) custNameLabel.innerText = "";
if (custPtsLabel) custPtsLabel.innerText = "";

delete erpState.activeBills[savedActiveBillId];

const remainingBillKeys = Object.keys(erpState.activeBills || {});
if (remainingBillKeys.length > 0) {
  const myNextKey = remainingBillKeys.find(k => erpState.activeBills[k]?.ownerTerminalId === settleTerminalId) || remainingBillKeys[0];
  setActiveBillId(myNextKey);
} else {
  const termCode = window.getTerminalCode ? window.getTerminalCode() : "C1";
  const newTabKey = `bill_${Date.now()}_${termCode.toLowerCase()}_${Math.floor(10 + Math.random() * 89)}`;
  const freshBill = {
    name: `${termCode} Bill`,
    orderType: "Dine-in",
    tableNo: "",
    waiterName: "",
    customerId: "",
    customerName: "",
    customerPhone: "",
    cart: [],
    discountType: "fixed",
    discountVal: 0,
    loyaltyPointsRedeemed: 0,
    selectedPayMethod: "cash",
    guestBillPrinted: false,
    pendingInvoiceNumber: "",
    ownerTerminalId: settleTerminalId,
    ownerLabel: termCode,
    _isLocalDraft: true,
    updatedAt: new Date().toISOString()
  };
  erpState.activeBills[newTabKey] = freshBill;
  setActiveBillId(newTabKey);
}

renderCartItemsUI();
renderBillTabsBar();
syncActiveBillToFormUI();
try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
try { localStorage.setItem("cached_erp_tables", JSON.stringify(erpState.tables)); } catch (e) {}
if (window.updatePendingSyncBadgeUI) window.updatePendingSyncBadgeUI();

showLiveToast("✅ Bill Settled", `Invoice #${invoiceNumber} (Rs. ${netTotal.toFixed(2)}) නිකුත් විය.`, "success", "fa-circle-check");

// 🛡️ STEP 3: IDEMPOTENT IMMEDIATE CLOUD SYNC (ZERO DOUBLE DEDUCTION)
(async () => {
  const cloudReadyNow = window.isRealCloudReady ? window.isRealCloudReady() : (navigator.onLine && isAuthReady());
  if (cloudReadyNow && dbRef && setFn && currentTenant) {
    await syncSingleOfflineRecordToCloud(vaultPayload, useVault);
    if (window.updatePendingSyncBadgeUI) await window.updatePendingSyncBadgeUI();
    if (window.renderInvoiceReportsList) window.renderInvoiceReportsList();
  }
})();
  } finally {
    isProcessingOrder = false;
    renderCartItemsUI();
  }
}

// 🖨️ THERMAL RECEIPT PRINT ENGINE (EXACT PHOTO REPLICA - DYNAMIC MULTI-RESTAURANT)
export async function printThermalReceipt(inv) {
  const pr = getEffectivePrinters();
  const p1Dev = (pr.p1?.device || "").trim();
  const targetDev = p1Dev || "";
  
  // 1. Fully Dynamic Hotel Details & Tenant Logo (Per-Restaurant Aware)
  const currentHotelName = currentTenantInfo?.hotelName || "RESTAURANT ERP";
  const rHotel = document.getElementById("receiptHotel");
  const rAddr = document.getElementById("receiptAddress");
  const rPhone = document.getElementById("receiptPhone");
  const rTax = document.getElementById("receiptTaxNo");
  const rFoot = document.getElementById("receiptFooterNote");
  
  // Dynamic Logo Switcher:
  // - With logo: Logo left + hotel details right-aligned
  // - Without logo: Hide logo box & center hotel name + address + phone cleanly
  const headerRowEl = document.getElementById("receiptHeaderRow");
  const logoWrapperEl = document.getElementById("receiptLogoWrapper");
  const logoImgEl = document.getElementById("receiptLogoImg");
  const headerInfoEl = document.getElementById("receiptHeaderInfo");
  const hasLogo = !!(currentTenantInfo?.logo && String(currentTenantInfo.logo).trim());

  if (hasLogo) {
    if (headerRowEl) {
      headerRowEl.style.display = "flex";
      headerRowEl.style.justifyContent = "space-between";
      headerRowEl.style.alignItems = "center";
      headerRowEl.style.textAlign = "left";
    }
    if (logoWrapperEl) logoWrapperEl.style.display = "flex";
    if (logoImgEl) {
      logoImgEl.src = currentTenantInfo.logo;
      logoImgEl.style.display = "block";
    }
    if (headerInfoEl) {
      headerInfoEl.style.textAlign = "right";
      headerInfoEl.style.flex = "1";
      headerInfoEl.style.width = "auto";
      headerInfoEl.style.paddingLeft = "4px";
    }
    if (rHotel) rHotel.style.fontSize = "11.5px";
  } else {
    if (headerRowEl) {
      headerRowEl.style.display = "block";
      headerRowEl.style.textAlign = "center";
    }
    if (logoWrapperEl) logoWrapperEl.style.display = "none";
    if (logoImgEl) {
      logoImgEl.src = "";
      logoImgEl.style.display = "none";
    }
    if (headerInfoEl) {
      headerInfoEl.style.textAlign = "center";
      headerInfoEl.style.flex = "none";
      headerInfoEl.style.width = "100%";
      headerInfoEl.style.paddingLeft = "0";
    }
    if (rHotel) rHotel.style.fontSize = "15px";
  }

  if (rHotel) rHotel.innerText = currentHotelName.toUpperCase();

  if (rAddr) {
    const rawAddr = (currentTenantInfo?.address || "").trim();
    if (rawAddr) {
      rAddr.innerHTML = escapeHTML(rawAddr).replace(/,([^\s])/g, ', $1').replace(/,\s*/g, '<br>');
      rAddr.style.display = "block";
    } else {
      rAddr.innerHTML = "";
      rAddr.style.display = "none";
    }
  }

  if (rPhone) {
    const rawPhone = (currentTenantInfo?.phone || "").trim();
    if (rawPhone) {
      rPhone.innerText = `Hotline: ${rawPhone}`;
      rPhone.style.display = "block";
    } else {
      rPhone.innerText = "";
      rPhone.style.display = "none";
    }
  }
  
  if (rTax) {
    if (currentTenantInfo?.taxNo) {
      rTax.innerText = `TIN/VAT: ${currentTenantInfo.taxNo}`;
      rTax.style.display = "block";
    } else {
      rTax.style.display = "none";
    }
  }
  
  if (rFoot) rFoot.innerText = currentTenantInfo?.footerNote || "~~~Thank You~~~";
  
  // 2. Meta: Date, Time, Ticket No, Table, Cashier
  const invDate = new Date(inv.createdAt || Date.now());
  const dateStr = `${invDate.getMonth() + 1}/${invDate.getDate()}/${invDate.getFullYear()}`;
  const timeStr = invDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  
  const dEl = document.getElementById("receiptDate");
  const tmEl = document.getElementById("receiptTime");
  const oId = document.getElementById("receiptOrderId");
  const tbEl = document.getElementById("receiptTable");
  const csEl = document.getElementById("receiptCashier");
  
  if (dEl) dEl.innerText = ` ${dateStr}`;
  if (tmEl) tmEl.innerText = ` ${timeStr}`;
  
  const ticketClean = (inv.invoiceNumber || "").replace(/^INV-/, "");
  if (oId) oId.innerText = ` ${ticketClean}`;
  
  const cleanTableNo = String(inv.tableNo || "N/A").replace(/^Table-?/i, "").trim();
if (tbEl) tbEl.innerText = cleanTableNo !== "N/A" ? `Table-${cleanTableNo}` : `${inv.orderType || 'Takeaway'}`;

const currentCashier = inv.cashierName || localStorage.getItem("current_cashier_name") || "Cashier";
if (csEl) csEl.innerText = ` ${currentCashier}`;
  
  const custRow = document.getElementById("receiptCustomerRow");
  const custNameEl = document.getElementById("receiptCustomer");
  if (inv.customerName && custRow && custNameEl) {
    custNameEl.innerText = inv.customerName;
    custRow.style.display = "block";
  } else if (custRow) {
    custRow.style.display = "none";
  }
  
  // 3. Line Items: Product on line 1, and "- Qty U/Price Net Value" on line 2
  const itemsContainer = document.getElementById("receiptItems");
  if (itemsContainer) {
    itemsContainer.innerHTML = "";
    (inv.items || []).forEach(i => {
      const unitPrice = parseFloat(i.price || 0);
      const itemQty = parseInt(i.qty) || 1;
      const lineTotal = unitPrice * itemQty;
      
      const itemDiv = document.createElement("div");
      itemDiv.style.cssText = "margin-bottom: 3px; line-height: 1.25; color: #000000;";
      itemDiv.innerHTML = `
        <div style="font-weight: 500; font-size: 10.5px; word-break: break-word;">${escapeHTML(i.name)}</div>
        <div style="display: flex; justify-content: space-between; align-items: baseline; font-size: 10.5px; padding-left: 2px;">
          <span style="width: 14px; text-align: left; color: #000000;">-</span>
          <span style="width: 28px; text-align: center; font-weight: 500;">${itemQty}</span>
          <span style="width: 68px; text-align: right; font-weight: 500;">${unitPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          <span style="width: 75px; text-align: right; font-weight: 500;">${lineTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        </div>
      `;
      itemsContainer.appendChild(itemDiv);

      if (i.isPromo && Array.isArray(i.promoComponents) && i.promoComponents.length > 0) {
        const promoSubDiv = document.createElement("div");
        promoSubDiv.style.cssText = "font-size: 9px; padding-left: 10px; color: #000000; line-height: 1.25; margin-bottom: 2px;";
        promoSubDiv.innerHTML = i.promoComponents.map(c => {
          const compQ = (parseInt(c.qty, 10) || 1) * itemQty;
          const compName = erpState.dishes?.[c.dishId]?.name || c.name || "Dish";
          return `+ ${compQ}x ${escapeHTML(compName)}${c.isFree ? " <strong>(FREE)</strong>" : ""}`;
        }).join("<br>");
        itemsContainer.appendChild(promoSubDiv);
      }
      
      if (i.note) {
        const noteDiv = document.createElement("div");
        noteDiv.style.cssText = "font-size: 9px; font-style: italic; padding-left: 12px; color: #000000;";
        noteDiv.innerText = `>> Note: ${i.note}`;
        itemsContainer.appendChild(noteDiv);
      }
    });
  }
  
  // 4. Financial Calculations: Taxes, Discounts & Totals
  const scAmount = parseFloat(inv.scAmount || 0);
  const vatAmount = parseFloat(inv.vatAmount || 0);
  const cslAmount = parseFloat(inv.cslAmount || 0);
  const totalDiscounts = parseFloat(inv.discountAmount || 0) + parseFloat(inv.loyaltyDiscount || 0);
  const netTotalVal = parseFloat(inv.netTotal || 0);
  
  const subRow = document.getElementById("receiptSubtotalRow");
  const subEl = document.getElementById("receiptSubtotal");
  if (subRow && subEl) {
    if (scAmount > 0 || vatAmount > 0 || cslAmount > 0 || totalDiscounts > 0) {
      subRow.style.display = "flex";
      subEl.innerText = parseFloat(inv.subtotal || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else {
      subRow.style.display = "none";
    }
  }
  
  const discRow = document.getElementById("receiptDiscountRow");
  const discVal = document.getElementById("receiptDiscountVal");
  if (discRow && discVal) {
    if (totalDiscounts > 0) {
      discRow.style.display = "flex";
      discVal.innerText = `-${totalDiscounts.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    } else {
      discRow.style.display = "none";
    }
  }
  
  const scRow = document.getElementById("receiptScRow");
  const scLabel = document.getElementById("receiptScLabel");
  const scVal = document.getElementById("receiptScVal");
  if (scRow && scVal) {
    if (scAmount > 0) {
      scRow.style.display = "flex";
      const scRate = erpState.settings?.scRate || 10;
      if (scLabel) scLabel.innerText = `Tax %${scRate}`;
      scVal.innerText = scAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else {
      scRow.style.display = "none";
    }
  }
  
  const vatRow = document.getElementById("receiptVatRow");
  const vatVal = document.getElementById("receiptVatVal");
  if (vatRow && vatVal) {
    if (vatAmount > 0) {
      vatRow.style.display = "flex";
      const vatRate = erpState.settings?.vatRate || 18;
      const vatLabel = document.getElementById("receiptVatLabel");
      if (vatLabel) vatLabel.innerText = `VAT %${vatRate}`;
      vatVal.innerText = vatAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else {
      vatRow.style.display = "none";
    }
  }
  
  const cslRow = document.getElementById("receiptCslRow");
  const cslVal = document.getElementById("receiptCslVal");
  if (cslRow && cslVal) {
    if (cslAmount > 0) {
      cslRow.style.display = "flex";
      const cslRate = erpState.settings?.cslRate || 2.5;
      const cslLabel = document.getElementById("receiptCslLabel");
      if (cslLabel) cslLabel.innerText = `SSCL %${cslRate}`;
      cslVal.innerText = cslAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } else {
      cslRow.style.display = "none";
    }
  }
  
const totEl = document.getElementById("receiptTotal");
if (totEl) totEl.innerText = `Rs.${netTotalVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const p = inv.payment || { method: "cash" };
const cashRow = document.getElementById("receiptCashTenderedRow");
const cashLabel = document.getElementById("receiptCashLabel");
const cashVal = document.getElementById("receiptCashTendered");
const balRow = document.getElementById("receiptBalanceRow");
const balVal = document.getElementById("receiptBalance");
const payDiv = document.getElementById("receiptPayDetails");

if (inv.isUnsettledGuestBill) {
  if (cashRow) cashRow.style.display = "flex";
  if (cashLabel) cashLabel.innerText = "Status";
  if (cashVal) cashVal.innerText = "AWAITING PAYMENT";
  if (balRow) balRow.style.display = "none";
  if (payDiv) payDiv.innerHTML = `<div style="text-align: center; font-size: 9.5px; font-weight: 700; padding-top: 2px;">Guest Bill - Please Settle via Cash or Card</div>`;
} else if (p.method === "cash") {
    const tendered = parseFloat(p.cashTendered || netTotalVal);
    const balance = parseFloat(p.change || 0);
    
    if (cashRow) cashRow.style.display = "flex";
    if (cashLabel) cashLabel.innerText = "Cash";
    if (cashVal) cashVal.innerText = tendered.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    
    if (balRow) balRow.style.display = "flex";
    if (balVal) balVal.innerText = balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    
    if (payDiv) payDiv.innerHTML = "";
  } else if (p.method === "card") {
    if (cashRow) cashRow.style.display = "flex";
    if (cashLabel) cashLabel.innerText = `Card (${p.cardType || 'Visa'})`;
    if (cashVal) cashVal.innerText = netTotalVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    
    if (balRow) balRow.style.display = "flex";
    if (balVal) balVal.innerText = "0.00";
    
    if (payDiv) {
      payDiv.innerHTML = p.last4 ? `<div style="text-align: right; font-size: 9px; color: #333;">Card No: **** **** **** ${p.last4}</div>` : "";
    }
  } else if (p.method === "split") {
    if (cashRow) cashRow.style.display = "flex";
    if (cashLabel) cashLabel.innerText = "Cash Paid";
    if (cashVal) cashVal.innerText = parseFloat(p.splitCash || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    
    if (balRow) balRow.style.display = "flex";
    if (balVal) balVal.innerText = `Card: ${parseFloat(p.splitCard || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    
    if (payDiv) payDiv.innerHTML = "";
  } else {
    if (cashRow) cashRow.style.display = "flex";
    if (cashLabel) cashLabel.innerText = p.method.toUpperCase();
    if (cashVal) cashVal.innerText = netTotalVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    
    if (balRow) balRow.style.display = "flex";
    if (balVal) balVal.innerText = "0.00";
    
    if (payDiv) {
      if (p.method === "credit") {
        payDiv.innerHTML = `<div style="text-align: center; font-size: 9.5px; font-weight: 700; padding-top: 2px;">CREDIT SALE (UNPAID)${p.customerPhone ? ` | Tel: ${escapeHTML(p.customerPhone)}` : ""}</div>`;
      } else {
        payDiv.innerHTML = p.refNo ? `<div style="text-align: right; font-size: 9px;">Ref: ${escapeHTML(p.refNo)}</div>` : "";
      }
    }
  }
  
  if (payDiv && (inv.customerId || inv.loyaltyPointsEarned > 0 || inv.loyaltyPointsRedeemed > 0 || parseFloat(inv.loyaltyDiscount || 0) > 0)) {
  let loyaltyHtml = `<div style="border-top: 1px dashed #000000; padding-top: 3px; margin-top: 3px;">`;
  if (parseFloat(inv.loyaltyDiscount || 0) > 0) {
    loyaltyHtml += `<div style="display: flex; justify-content: space-between;"><span>Loyalty Discount:</span><span>-Rs. ${parseFloat(inv.loyaltyDiscount).toFixed(2)}</span></div>`;
  }
  if (inv.loyaltyPointsRedeemed > 0) {
    loyaltyHtml += `<div style="display: flex; justify-content: space-between;"><span>Points Redeemed:</span><span>-${inv.loyaltyPointsRedeemed} Pts</span></div>`;
  }
  if (inv.loyaltyPointsEarned > 0) {
    loyaltyHtml += `<div style="display: flex; justify-content: space-between;"><span>Points Earned:</span><span>+${inv.loyaltyPointsEarned} Pts</span></div>`;
  }
  if (inv.loyaltyPointsBalance !== undefined && inv.loyaltyPointsBalance !== null) {
    loyaltyHtml += `<div style="display: flex; justify-content: space-between; font-weight: 700;"><span>Total Points Balance:</span><span>${inv.loyaltyPointsBalance} Pts</span></div>`;
  }
  loyaltyHtml += `</div>`;
  payDiv.innerHTML += loyaltyHtml;
}
  
  const rawText = formatReceiptRawText(inv, "Counter");
let installedPrinters = [];
try {
  if (window.electronAPI && window.electronAPI.getPrinters) {
    installedPrinters = await window.electronAPI.getPrinters() || [];
  }
} catch (e) {}

const resolvePhysicalPrinter = (requestedName) => {
  const cleanReq = (requestedName || "").trim().toLowerCase();
  if (cleanReq && installedPrinters.length > 0) {
    const matched = installedPrinters.find(ip => {
      const pName = (ip.name || "").toLowerCase();
      return pName === cleanReq || pName.includes(cleanReq) || cleanReq.includes(pName);
    });
    if (matched) return matched.name;
  }
  if (installedPrinters.length > 0) {
    const def = installedPrinters.find(ip => ip.isDefault) || installedPrinters[0];
    return def.name;
  }
  return (requestedName || "").trim();
};

const billPrinters = [];
const seenDev = new Set();
[pr.p1, pr.p2, pr.p3, pr.p4, pr.p6].forEach(p => {
  if (p && p.bill && p.device && p.device.trim()) {
    const resolvedName = resolvePhysicalPrinter(p.device);
    const dedupKey = (resolvedName || p.device.trim()).toLowerCase();
    if (!seenDev.has(dedupKey)) {
      seenDev.add(dedupKey);
      billPrinters.push(resolvedName || p.device.trim());
    }
  }
});
if (billPrinters.length === 0) {
  billPrinters.push(resolvePhysicalPrinter(targetDev));
}
for (const dev of billPrinters) {
  await sendDirectSilentPrint(dev, rawText, "receiptModal");
}
}

// 1. SPLIT BILL ENGINE
export function openSplitBillModal() {
  const currentBill = getActiveBillData();
  if (currentBill.guestBillPrinted) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Settle කරන තෙක් Split කළ නොහැක.", "warning", "fa-lock");
    return;
  }
  const cartList = currentBill.cart || [];
  
  if (cartList.length === 0) {
    showLiveToast("ℹ️ Empty Cart", "බෙදීමට Cart එකේ කෑම වර්ග නොමැත.", "info", "fa-circle-info");
    return;
  }

  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || "Dine-in";
  const { netTotal } = calculateOrderTotals(cartList, currentDiscountType, discVal, oType);

  const sub = document.getElementById("splitBillSubtitle");
  if (sub) sub.innerText = `${currentBill.tableNo ? 'Table ' + currentBill.tableNo : currentBill.name} - Net Total: Rs. ${netTotal.toFixed(2)}`;

  calculateEqualSplitUI();
  renderSplitItemsListUI(cartList);

  document.getElementById("splitBillModal")?.classList.remove("hidden");
}

export function closeSplitBillModal() {
  document.getElementById("splitBillModal")?.classList.add("hidden");
}

export function calculateEqualSplitUI() {
  const currentBill = getActiveBillData();
  const discIn = document.getElementById("cartDiscountInput");
  const discVal = parseFloat(discIn ? discIn.value : 0) || 0;
  const oType = document.getElementById("orderType")?.value || "Dine-in";
  const { netTotal } = calculateOrderTotals(currentBill.cart || [], currentDiscountType, discVal, oType);

  const count = parseInt(document.getElementById("splitEqualCount")?.value || 2);
  const amountPerPerson = netTotal / count;

  const resEl = document.getElementById("splitEqualAmountPerPerson");
  if (resEl) resEl.innerText = `Rs. ${amountPerPerson.toFixed(2)} x ${count} Persons`;
}

export function renderSplitItemsListUI(cartList) {
  const container = document.getElementById("splitItemsListContainer");
  if (!container) return;
  container.innerHTML = "";

  cartList.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between p-2 rounded-lg bg-white border border-gray-200";
    row.innerHTML = `
      <div class="flex items-center gap-2">
        <input type="checkbox" id="split_item_${index}" data-index="${index}" class="split-item-cb w-4 h-4 text-purple-600 rounded cursor-pointer">
        <div>
          <label for="split_item_${index}" class="font-bold text-gray-800 cursor-pointer">${item.name}</label>
          <span class="text-[10px] text-gray-400 block">Current: ${item.qty} pcs @ Rs. ${item.price.toFixed(2)}</span>
        </div>
      </div>
      <div class="flex items-center gap-1">
        <span class="text-[10px] text-gray-500 font-bold">Qty to Split:</span>
        <input type="number" min="1" max="${item.qty}" value="1" id="split_qty_${index}" class="w-14 p-1 border rounded text-center font-bold text-xs outline-none">
      </div>
    `;
    container.appendChild(row);
  });
}

export async function executeItemSplitToNewBill() {
    const currentBill = getActiveBillData();
    if (currentBill.guestBillPrinted) {
      showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Settle කරන තෙක් Split කළ නොහැක.", "warning", "fa-lock");
      return;
    }
    const currentCart = currentBill.cart ? [...currentBill.cart] : [];
    const splitItems = [];
    const remainingCart = [];
    
    const checkboxes = document.querySelectorAll(".split-item-cb");
    let anySelected = false;
    
    checkboxes.forEach(cb => {
      const idx = parseInt(cb.getAttribute("data-index"));
      const originalItem = currentCart[idx];
      if (!originalItem) return;
      
      if (cb.checked) {
        anySelected = true;
        const rawSplitQty = parseInt(document.getElementById(`split_qty_${idx}`)?.value || 1, 10);
        const splitQty = Math.max(1, Math.min(originalItem.qty, isNaN(rawSplitQty) ? 1 : rawSplitQty));
        const originalSent = parseInt(originalItem.sentQty) || 0;
        
        const splitSentQty = Math.min(originalSent, splitQty);
        const remainSentQty = Math.max(0, originalSent - splitSentQty);
        
        splitItems.push({
          ...originalItem,
          qty: splitQty,
          sentQty: splitSentQty
        });
        
        const remainQty = originalItem.qty - splitQty;
        if (remainQty > 0) {
          remainingCart.push({
            ...originalItem,
            qty: remainQty,
            sentQty: remainSentQty
          });
        }
      } else {
        remainingCart.push(originalItem);
      }
    });
    
    if (!anySelected) {
      showLiveToast("⚠️ Selection Required", "කරුණාකර වෙන් කිරීමට අවම වශයෙන් එක් කෑම වර්ගයක්වත් තෝරන්න.", "warning", "fa-list-check");
      return;
    }
    
    if (remainingCart.length === 0) {
      showLiveToast("⚠️ Split Warning", "සියලුම කෑම නව බිලට ගෙන යා නොහැක. අවම වශයෙන් එක් කෑමක්වත් මුල් බිලේ ඉතිරි කරන්න.", "warning", "fa-scissors");
      return;
    }
    
    // Proportionally split Fixed Discount or carry over Percent Discount cleanly
    const origSubtotal = currentCart.reduce((s, it) => s + (parseFloat(it.price || 0) * (parseInt(it.qty) || 0)), 0);
    const splitSubtotal = splitItems.reduce((s, it) => s + (parseFloat(it.price || 0) * (parseInt(it.qty) || 0)), 0);
    const origDiscType = currentBill.discountType || "fixed";
    const origDiscVal = parseFloat(currentBill.discountVal || 0);
    
    let splitDiscVal = 0;
    let remainDiscVal = origDiscVal;
    if (origDiscVal > 0) {
      if (origDiscType === "percent") {
        splitDiscVal = origDiscVal;
        remainDiscVal = origDiscVal;
      } else if (origSubtotal > 0) {
        splitDiscVal = Math.round((origDiscVal * (splitSubtotal / origSubtotal)) * 100) / 100;
        remainDiscVal = Math.max(0, Math.round((origDiscVal - splitDiscVal) * 100) / 100);
      }
    }
    
    try {
      const newSplitKey = "bill_" + Date.now();
      const newBillName = currentBill.tableNo ? `Table ${currentBill.tableNo} (Split)` : `${currentBill.name} (Split)`;
      
      const newBillPayload = {
        name: newBillName,
        orderType: currentBill.orderType || "Dine-in",
        tableNo: currentBill.tableNo || "",
        isSplitBill: true,
        waiterName: currentBill.waiterName || "",
        customerId: currentBill.customerId || "",
        customerName: currentBill.customerName || "",
        customerPhone: currentBill.customerPhone || "",
        cart: splitItems,
        discountType: origDiscType,
        discountVal: splitDiscVal,
        loyaltyPointsRedeemed: 0,
        selectedPayMethod: "cash",
        guestBillPrinted: false,
        pendingInvoiceNumber: "",
        updatedAt: new Date().toISOString()
      };
      
      const cloudReadySplit = window.isRealCloudReady ? window.isRealCloudReady() : (navigator.onLine && isAuthReady());
      if (dbRef && setFn && currentTenant && cloudReadySplit) {
        setFn(dbRef(`tenants/${currentTenant}/activeBills/${newSplitKey}`), newBillPayload).catch(() => {});
      } else if (window.electronAPI && window.electronAPI.vaultSaveDirtyBill && currentTenant) {
        window.electronAPI.vaultSaveDirtyBill({
          tenantId: currentTenant,
          billKey: newSplitKey,
          billData: newBillPayload,
          tableNo: newBillPayload.tableNo || "",
          updatedAt: newBillPayload.updatedAt
        }).catch(() => {});
      }
      erpState.activeBills[newSplitKey] = newBillPayload;
      try { localStorage.setItem("cached_erp_activeBills", JSON.stringify(erpState.activeBills)); } catch (e) {}
      
      currentBill.cart = remainingCart;
      currentBill.discountVal = remainDiscVal;
      await persistActiveBillToCloud({
        cart: remainingCart,
        discountVal: remainDiscVal
      });

    closeSplitBillModal();
    renderBillTabsBar();
    syncActiveBillToFormUI();

    showLiveToast("✂️ Bill Split Created", `${newBillName} නව Bill Tab එකක් ලෙස සාර්ථකව වෙන් කරන ලදී.`, "success", "fa-scissors");
  } catch (err) {
    showLiveToast("⚠️ Split Error", "Bill Split කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

// 2. MORNING SHIFT OPENING CASH FLOAT ENGINE
export function openShiftFloatModal() {
  document.getElementById("shiftFloatForm")?.reset();
  const amtIn = document.getElementById("shiftOpeningFloatAmount");
  const cName = document.getElementById("shiftCashierName");
  if (amtIn) amtIn.value = "10000";
  if (cName) cName.value = "Cashier (Morning Shift)";
  document.getElementById("shiftFloatModal")?.classList.remove("hidden");
  setTimeout(() => amtIn?.focus(), 50);
}

export function closeShiftFloatModal() {
  document.getElementById("shiftFloatModal")?.classList.add("hidden");
}

async function saveShiftFloatOfflineSafe(floatTransaction) {
  const tempKey = "offline_float_" + Date.now();
  if (window.electronAPI && window.electronAPI.vaultAddPetty) {
    await window.electronAPI.vaultAddPetty({
      id: tempKey,
      tenantId: currentTenant,
      record: floatTransaction
    });
  } else if (localDBInstance) {
    await localDBInstance.offlinePettyCash.add({
      ...floatTransaction,
      tenantId: currentTenant,
      tempKey: tempKey,
      synced: 0
    });
  }
  if (!erpState.pettyCash) erpState.pettyCash = {};
  erpState.pettyCash[tempKey] = floatTransaction;
  if (window.updatePendingSyncBadgeUI) window.updatePendingSyncBadgeUI();
  if (window.renderPendingOfflineBillsTable) window.renderPendingOfflineBillsTable();
}

export async function handleShiftFloatSubmit(e) {
  if (e) e.preventDefault();
  const amtIn = document.getElementById("shiftOpeningFloatAmount");
  const amount = parseFloat(amtIn?.value || 0);
  const cashierName = document.getElementById("shiftCashierName")?.value.trim() || "Cashier";
  
  if (amount <= 0) {
    showLiveToast("⚠️ මුදල වැරදිය", "Opening Float මුදල 0 ට වඩා වැඩි විය යුතුය.", "warning", "fa-vault");
    if (amtIn) {
      amtIn.focus();
      amtIn.select();
    }
    return;
  }
  
  const floatTransaction = {
    type: "in",
    category: "Main Cash Drawer Top-up",
    isDrawerFloat: true,
    amount: Math.round(amount * 100) / 100,
    description: `🌅 Morning Shift Opening Drawer Float (${cashierName})`,
    handledBy: cashierName,
    date: getLocalDateString(),
    timestamp: new Date().toISOString()
  };
  
  try {
    const canCloudWrite = !!((window.isRealCloudReady ? window.isRealCloudReady() : (navigator.onLine && isAuthReady())) && dbRef && pushFn && currentTenant);
    if (canCloudWrite) {
      try {
        const pRef = await Promise.race([
          pushFn(dbRef(`tenants/${currentTenant}/pettyCash`), floatTransaction),
          new Promise((_, rej) => setTimeout(() => rej(new Error("Timeout")), 4000))
        ]);
        if (!erpState.pettyCash) erpState.pettyCash = {};
        erpState.pettyCash[pRef.key] = floatTransaction;
        closeShiftFloatModal();
        showLiveToast("🌅 Shift Float Recorded", `Rs. ${amount.toFixed(2)} ක ආරම්භක මුදල (Opening Float) Cashier Drawer එකට සාර්ථකව එකතු විය.`, "success", "fa-vault");
        return;
      } catch (cloudErr) {
        await saveShiftFloatOfflineSafe(floatTransaction);
      }
    } else {
      await saveShiftFloatOfflineSafe(floatTransaction);
    }
    
    closeShiftFloatModal();
    showLiveToast("⚠️ Shift Float Saved Offline", `Rs. ${amount.toFixed(2)} ක Opening Float මුදල Offline සුරැකිණි.`, "warning", "fa-vault");
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "Shift Float සේව් කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

const activeInvoiceSyncLocks = new Set();

async function persistInvoiceSyncProgress(item, useVault, patch) {
  Object.assign(item, patch);
  if (useVault && window.electronAPI && window.electronAPI.vaultUpdateInvoice) {
    await window.electronAPI.vaultUpdateInvoice({
      tenantId: currentTenant,
      invoiceNumber: item.invoiceNumber,
      patch
    }).catch(() => {});
  } else if (!useVault && localDBInstance && item.id) {
    await localDBInstance.offlineInvoices.update(item.id, patch).catch(() => {});
  }
}

async function syncSingleOfflineRecordToCloud(item, useVault) {
  const inv = item.invoiceData || item;
  const invNum = inv.invoiceNumber;
  const invKey = `inv_${invNum}`;
  
  if (activeInvoiceSyncLocks.has(invNum)) return { skipped: true };
  activeInvoiceSyncLocks.add(invNum);
  
  try {
    const timeoutP = (ms = 5000) => new Promise((_, rej) => setTimeout(() => rej(new Error("Firebase Timeout")), ms));
    const syncedRawIds = Array.isArray(item.syncedRawIds) ? [...item.syncedRawIds] : [];
    const isVoided = inv.status === "Voided";
    
    // 1. Upload Invoice Document (Idempotent)
    if (!item.invoiceSynced) {
      await Promise.race([
        setFn(dbRef(`tenants/${currentTenant}/invoices/${invKey}`), inv),
        timeoutP(5000)
      ]);
      await persistInvoiceSyncProgress(item, useVault, { invoiceSynced: true, syncError: "" });
      if (window.markCloudConnectedTrue) window.markCloudConnectedTrue();
    }
    
    // 2. Customer Loyalty Points Update via Atomic Transaction (Skip if Voided)
    if (item.customerUpdate && !item.customerSynced && !isVoided && transactionFn) {
      const cu = item.customerUpdate;
      await Promise.race([
        transactionFn(dbRef(`tenants/${currentTenant}/customers/${cu.customerId}`), (currCust) => {
          if (!currCust) return currCust;
          const prevPts = parseFloat(currCust.loyaltyPoints || 0);
          const prevSpend = parseFloat(currCust.totalSpend || 0);
          const prevVisits = parseInt(currCust.totalVisits || 0);
          return {
            ...currCust,
            loyaltyPoints: Math.max(0, Math.round((prevPts - parseFloat(cu.loyaltyRedeemed || 0) + parseFloat(cu.earnedLoyaltyPoints || 0)) * 100) / 100),
            totalSpend: Math.round((prevSpend + parseFloat(cu.netTotal || 0)) * 100) / 100,
            totalVisits: prevVisits + 1,
            lastVisit: inv.createdAt
          };
        }),
        timeoutP(5000)
      ]);
      await persistInvoiceSyncProgress(item, useVault, { customerSynced: true });
    }
    
    // 3. Customer Credit Record (Deterministic Key, Skip if Voided)
    if (inv.payment && inv.payment.method === "credit" && !isVoided && setFn) {
      await Promise.race([
        setFn(dbRef(`tenants/${currentTenant}/customerCredits/credit_${invNum}`), {
          invoiceId: invKey,
          invoiceNumber: invNum,
          customerId: inv.customerId || "",
          customerName: inv.payment.customerName,
          customerPhone: inv.payment.customerPhone,
          amount: inv.netTotal,
          status: "Unpaid",
          date: inv.date || getLocalDateString(new Date(inv.createdAt)),
          createdAt: inv.createdAt
        }),
        timeoutP(5000)
      ]);
      if (erpState.customerCredits?.[`credit_${invNum}`]) {
        delete erpState.customerCredits[`credit_${invNum}`]._isLocalPending;
      }
    }
    
    // 4. Atomic Recipe Stock Deduction per Ingredient (Never Double-Deducts!)
    if (item.stockDeductions && !isVoided && transactionFn) {
      for (const [rawId, deductQty] of Object.entries(item.stockDeductions)) {
        if (syncedRawIds.includes(rawId)) continue;
        await Promise.race([
          transactionFn(dbRef(`tenants/${currentTenant}/rawItems/${rawId}/stock`), (curr) => {
            const prev = (curr === null || isNaN(curr)) ? 0 : parseFloat(curr);
            return Math.max(0, parseFloat((prev - deductQty).toFixed(3)));
          }),
          timeoutP(5000)
        ]);
        syncedRawIds.push(rawId);
        await persistInvoiceSyncProgress(item, useVault, { syncedRawIds: [...syncedRawIds] });
      }
    }
    
    // 5. Delete Settled ActiveBill & Release Tables
    if (item.settledBillKey && removeFn) {
      await removeFn(dbRef(`tenants/${currentTenant}/activeBills/${item.settledBillKey}`)).catch(() => {});
    }
    if (Array.isArray(item.releasedTableNos) && updateFn) {
      for (const tblNumStr of item.releasedTableNos) {
        const tNum = extractTableNum(tblNumStr);
        const hasOtherBillsOnTable = Object.entries(erpState.activeBills || {}).some(
          ([k, b]) => k !== item.settledBillKey && (extractTableNum(b.tableNo) === tNum || (b.mergedTables && b.mergedTables.some(m => extractTableNum(m) === tNum))) && b.cart && b.cart.length > 0
        );
        if (!hasOtherBillsOnTable) {
          const matchedTable = Object.entries(erpState.tables || {}).find(([, t]) => extractTableNum(t.tableNo) === tNum);
          if (matchedTable) {
            await updateFn(dbRef(`tenants/${currentTenant}/tables/${matchedTable[0]}`), {
              status: "Available",
              mergedInto: null,
              mergedWith: null
            }).catch(() => {});
          }
        }
      }
    }
    
  if (erpState.invoices?.[invKey]) {
  delete erpState.invoices[invKey]._isLocalPending;
}

// 6. Remove ONLY after ALL Cloud Steps Succeed!
if (useVault && window.electronAPI && window.electronAPI.vaultRemoveInvoice) {
      await window.electronAPI.vaultRemoveInvoice({ tenantId: currentTenant, invoiceNumber: invNum });
      if (item.settledBillKey && window.electronAPI.vaultClearSettledBill) {
        await window.electronAPI.vaultClearSettledBill({ tenantId: currentTenant, billKey: item.settledBillKey });
      }
    } else if (!useVault && localDBInstance && item.id) {
      await localDBInstance.offlineInvoices.delete(item.id);
    }
    
    return { ok: true };
  } catch (singleInvErr) {
    console.warn(`Invoice #${invNum} sync error:`, singleInvErr.message);
    if (useVault && window.electronAPI && window.electronAPI.vaultMarkInvoiceError) {
      await window.electronAPI.vaultMarkInvoiceError({
        tenantId: currentTenant,
        invoiceNumber: invNum,
        errorMsg: singleInvErr.message || "Sync Failed"
      }).catch(() => {});
    }
    return { ok: false, error: singleInvErr.message };
  } finally {
    activeInvoiceSyncLocks.delete(invNum);
  }
}

// 🔄 HARD-DISK VAULT & OFFLINE INVOICES CLOUD SYNC (ZERO DUPLICATES, ZERO DOUBLE-DEDUCTION)
export async function syncOfflineInvoicesToCloud() {
  if (!navigator.onLine || !dbRef || !setFn || !currentTenant) return { synced: 0, failed: 0 };
  if (!isAuthReady()) {
    console.warn("⏳ Offline sync waiting for authenticated Firebase session...");
    return { synced: 0, failed: 0, authMissing: true };
  }
  if (isOfflineSyncInProgress) return { synced: 0, failed: 0 };
  
  let syncedCount = 0;
  let failedCount = 0;
  
  try {
    isOfflineSyncInProgress = true;
    const useVault = !!(window.electronAPI && window.electronAPI.vaultGetInvoices);
let pendingList = useVault ?
  await window.electronAPI.vaultGetInvoices(currentTenant) :
  (localDBInstance ? await localDBInstance.offlineInvoices.where("synced").equals(0).toArray() : []);

if (!useVault && Array.isArray(pendingList)) {
  pendingList = pendingList.filter(r => !r.tenantId || r.tenantId === currentTenant);
}
    
    if (!pendingList || pendingList.length === 0) {
      return { synced: 0, failed: 0 };
    }
    
    showLiveToast("🔄 Syncing Offline Data", `${pendingList.length} Offline බිල්පත් Cloud එකට Sync වෙමින් පවතී...`, "info", "fa-arrows-rotate");
    
    for (const item of pendingList) {
      const res = await syncSingleOfflineRecordToCloud(item, useVault);
      if (res.skipped) continue;
      if (res.ok) syncedCount++;
      else failedCount++;
    }
    
    if (syncedCount > 0) {
      showLiveToast("✅ Sync Completed", `Offline බිල්පත් ${syncedCount} ක් සාර්ථකව Cloud එකට යාවත්කාලීන විය.`, "success", "fa-cloud-arrow-up");
    }
    if (window.updatePendingSyncBadgeUI) await window.updatePendingSyncBadgeUI();
    if (window.renderInvoiceReportsList) window.renderInvoiceReportsList();
    if (window.renderPendingOfflineBillsTable) window.renderPendingOfflineBillsTable();
    
    return { synced: syncedCount, failed: failedCount };
  } catch (err) {
    console.error("Auto-sync master error:", err);
    return { synced: syncedCount, failed: failedCount };
  } finally {
    isOfflineSyncInProgress = false;
  }
}
// 🔢 TOUCH ON-SCREEN NUMPAD CONTROLLER
let activeNumpadTargetId = null;

export function openTouchNumpad(inputId, title = "Enter Amount") {
  const target = document.getElementById(inputId);
  if (target && target.disabled) return;
  const LOCKED_CART_INPUTS = ["orderTable", "cartDiscountInput", "cartLoyaltyRedeemInput"];
  if (LOCKED_CART_INPUTS.includes(inputId) && isCurrentBillLocked()) {
    showLiveToast("🔒 බිල Lock කර ඇත!", "Guest Bill Print කර ඇති බැවින් Settle කරන තෙක් වෙනස් කළ නොහැක.", "warning", "fa-lock");
    return;
  }
  activeNumpadTargetId = inputId;
  const disp = document.getElementById("touchNumpadDisplay");
  const titleEl = document.getElementById("touchNumpadTitle");
  if (titleEl) titleEl.innerText = title;
  if (disp) disp.value = target ? target.value : "";
  document.getElementById("touchNumpadModal")?.classList.remove("hidden");
}

export function closeTouchNumpad() {
  document.getElementById("touchNumpadModal")?.classList.add("hidden");
  activeNumpadTargetId = null;
}

export function touchNumpadPress(val) {
  const disp = document.getElementById("touchNumpadDisplay");
  if (disp) disp.value += val;
}

export function touchNumpadClear() {
  const disp = document.getElementById("touchNumpadDisplay");
  if (disp) disp.value = "";
}

export function touchNumpadBackspace() {
  const disp = document.getElementById("touchNumpadDisplay");
  if (disp) disp.value = disp.value.slice(0, -1);
}

export function confirmTouchNumpad() {
  const disp = document.getElementById("touchNumpadDisplay");
  if (activeNumpadTargetId && disp) {
    const target = document.getElementById(activeNumpadTargetId);
    if (target) {
      target.value = disp.value;
      target.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  closeTouchNumpad();
}

window.openTouchNumpad = openTouchNumpad;
window.closeTouchNumpad = closeTouchNumpad;
window.touchNumpadPress = touchNumpadPress;
window.touchNumpadClear = touchNumpadClear;
window.touchNumpadBackspace = touchNumpadBackspace;
window.confirmTouchNumpad = confirmTouchNumpad;

// Global Window Exports
window.setTableOrderMode = setTableOrderMode;
window.updatePreBillButtonVisibility = updatePreBillButtonVisibility;
window.updateCheckoutButtonsVisibility = updateCheckoutButtonsVisibility;
window.enqueuePrintJob = enqueuePrintJob;
window.handleIncomingCloudPrint = handleIncomingCloudPrint;
window.persistActiveBillToCloud = persistActiveBillToCloud;
window.recalculateCartTotalsUI = recalculateCartTotalsUI;
window.setDiscountType = setDiscountType;
window.printPhysicalKOTSlip = printPhysicalKOTSlip;
window.printPreBillEstimate = printPreBillEstimate;
window.updateCartItemNote = updateCartItemNote;
window.setQuickCashAmount = setQuickCashAmount;
window.calculateSplitPaymentBalance = calculateSplitPaymentBalance;
window.openSplitBillModal = openSplitBillModal;
window.closeSplitBillModal = closeSplitBillModal;
window.calculateEqualSplitUI = calculateEqualSplitUI;
window.executeItemSplitToNewBill = executeItemSplitToNewBill;
window.openShiftFloatModal = openShiftFloatModal;
window.closeShiftFloatModal = closeShiftFloatModal;
window.handleShiftFloatSubmit = handleShiftFloatSubmit;
window.syncOfflineInvoicesToCloud = syncOfflineInvoicesToCloud;
window.addNewBillTab = addNewBillTab;
window.switchBillTab = switchBillTab;
window.closeBillTab = closeBillTab;
window.updateCurrentBillSettings = updateCurrentBillSettings;
window.onPosSearchInput = onPosSearchInput;
window.filterPosByCategory = filterPosByCategory;
window.changeCartQty = changeCartQty;
window.clearCurrentCart = clearCurrentCart;
window.selectPayMethod = selectPayMethod;
window.calculateCashChange = calculateCashChange;
window.sendOrderToKitchen = sendOrderToKitchen;
window.processOrder = processOrder;
window.printGuestBillForTable = printGuestBillForTable;
window.settleTwoStepBill = settleTwoStepBill;
window.printThermalReceipt = printThermalReceipt;
window.syncLiveCustomerDisplay = syncLiveCustomerDisplay;
window.markKDSItemAsCancelled = markKDSItemAsCancelled;
window.applyPromoCodeToCart = applyPromoCodeToCart;
window.openPosPromoQuickPickModal = openPosPromoQuickPickModal;
window.closePosPromoQuickPickModal = closePosPromoQuickPickModal;
window.syncPromoCodesDatalist = syncPromoCodesDatalist;
window.refreshPosAttachedCustomerUI = refreshPosAttachedCustomerUI;
window.addEventListener("online", () => {
  if (window.syncAllOfflineQueuesSafely) {
    window.syncAllOfflineQueuesSafely(false);
  } else {
    syncOfflineInvoicesToCloud();
  }
});