// ==========================================================================
// MODULE 06: MENU, DISHES, PORTIONS & BOM RECIPES ENGINE (KOT / BOT STATION SAFE)
// 🛡️ XSS & SPECIAL CHARACTER SAFE MENU ENGINE
// ⚡ STRICT INPUT VALIDATION & REALTIME MEMORY SYNC READY
// ==========================================================================

import { erpState, currentTenant } from './state.js';
import { showLiveToast, escapeHTML } from './utils.js';

let dbRef = null;
let pushFn = null;
let updateFn = null;
let removeFn = null;
let renderPosDishesCallback = null;

export function initMenuContext(dbRefInstance, pushMethod, updateMethod, removeMethod, renderPosDishesFn) {
  dbRef = dbRefInstance;
  pushFn = pushMethod;
  updateFn = updateMethod;
  removeFn = removeMethod;
  renderPosDishesCallback = renderPosDishesFn;
}

// 🔒 GET COMPATIBLE UNIT FAMILY
export function getCompatibleUnits(baseUnit) {
  const u = (baseUnit || "").toLowerCase().trim();
  if (u === "kg" || u === "g") return ["kg", "g"];
  if (u === "l" || u === "ml") return ["l", "ml"];
  return ["pcs"];
}

// 🔒 STRICT BOM RECIPE UNIT CONVERSION HELPER (NaN / NEGATIVE / UNIT-MISMATCH SAFE)
export function convertRecipeQtyToBaseUnit(rawItemUnit, recipeQty, recipeUnit, onMismatch = null) {
  const rQty = parseFloat(recipeQty);
  if (!Number.isFinite(rQty) || rQty <= 0) return 0;

  const rUnit = (recipeUnit || rawItemUnit || "").toLowerCase().trim();
  const baseUnit = (rawItemUnit || "").toLowerCase().trim();

  if (!baseUnit) return rQty;
  if (baseUnit === rUnit) return rQty;

  // Weight Family
  if (baseUnit === "kg" && rUnit === "g") return rQty / 1000;
  if (baseUnit === "g" && rUnit === "kg") return rQty * 1000;

  // Volume Family
  if (baseUnit === "l" && rUnit === "ml") return rQty / 1000;
  if (baseUnit === "ml" && rUnit === "l") return rQty * 1000;

  // Cross-family unit mismatch (e.g., kg vs ml, pcs vs g) — safely return 0 instead of inflating cost
  if (typeof onMismatch === "function") {
    onMismatch(baseUnit, rUnit);
  }
  console.warn(`BOM unit mismatch: raw base unit "${baseUnit}" vs recipe unit "${rUnit}" — returning 0.`);
  return 0;
}

// Live BOM Cost helper for any dish object (works for dishes & cocktails)
export function computeLiveDishCost(dish) {
  if (!dish || typeof dish !== "object") return 0;
  const ingredients = Array.isArray(dish.ingredients) ? dish.ingredients : [];
  if (ingredients.length === 0) {
    const stored = parseFloat(dish.foodCost);
    return Number.isFinite(stored) && stored >= 0 ? Math.round(stored * 100) / 100 : 0;
  }
  let total = 0;
  for (const ing of ingredients) {
    if (!ing || !ing.rawId) continue;
    const rawItem = erpState.rawItems?.[ing.rawId];
    if (!rawItem) continue;
    const unitCost = parseFloat(rawItem.cost);
    if (!Number.isFinite(unitCost) || unitCost <= 0) continue;
    const convertedQty = convertRecipeQtyToBaseUnit(rawItem.unit, ing.qty, ing.unit);
    if (!Number.isFinite(convertedQty) || convertedQty <= 0) continue;
    total += unitCost * convertedQty;
  }
  return Number.isFinite(total) && total >= 0 ? Math.round(total * 100) / 100 : 0;
}

// Auto-recalculate stored foodCost for all dishes/cocktails referencing a raw material
export async function recalculateDishesUsingRawItem(rawId) {
  if (!rawId || !erpState.dishes) return 0;
  let updatedCount = 0;
  for (const [dishId, dish] of Object.entries(erpState.dishes)) {
    if (!dish || !Array.isArray(dish.ingredients)) continue;
    if (!dish.ingredients.some(ing => ing && ing.rawId === rawId)) continue;
    const newCost = computeLiveDishCost(dish);
    const oldCost = parseFloat(dish.foodCost);
    if (!Number.isFinite(oldCost) || Math.abs(newCost - oldCost) >= 0.01) {
      dish.foodCost = newCost;
      updatedCount++;
      if (dbRef && updateFn && currentTenant) {
        updateFn(dbRef(`tenants/${currentTenant}/dishes/${dishId}`), {
          foodCost: newCost,
          updatedAt: new Date().toISOString()
        }).catch(() => {});
      }
    }
  }
  if (updatedCount > 0) {
    try { renderMenuDishesTable(); } catch (e) {}
    try { if (typeof renderPromotionsTable === "function") renderPromotionsTable(); } catch (e) {}
  }
  return updatedCount;
}
window.recalculateDishesUsingRawItem = recalculateDishesUsingRawItem;
window.computeLiveDishCost = computeLiveDishCost;

// 🍹 DISH STATION TARGET IDENTIFIER (KOT VS BOT)
export function getDishStationTarget(dishId) {
  const dish = erpState.dishes?.[dishId];
  if (!dish) return "kitchen";

  const catName = (dish.category || "").toLowerCase().trim();

  const matchedCat = Object.values(erpState.dishCategories || {}).find(
    c => (c.name || "").toLowerCase().trim() === catName
  );

  if (matchedCat && matchedCat.station) {
    const st = matchedCat.station.toLowerCase().trim();
    if (st === "bar") return "bar";
    if (st === "kitchen2") return "kitchen2";
    return "kitchen";
  }

  const barKeywords = [
    "bar", "beverage", "beverages", "liquor", "beer", "beers", 
    "wine", "wines", "juice", "juices", "drink", "drinks", 
    "cocktail", "cocktails", "mocktail", "mocktails", "soft drink", 
    "soft drinks", "shots", "whiskey", "vodka", "gin", "rum", 
    "arrack", "brandy", "cider", "alcohol"
  ];
  const isBarItem = barKeywords.some(kw => catName.includes(kw) || (dish.name || "").toLowerCase().includes(kw));

  return isBarItem ? "bar" : "kitchen";
}

// 2. DISH CATEGORIES (WITH KITCHEN / BAR STATION SELECTION)
export function openCategoryModal() {
  document.getElementById("categoryModal")?.classList.remove("hidden");
  setTimeout(() => document.getElementById("newCategoryName")?.focus(), 50);
}

export function closeCategoryModal() {
  document.getElementById("categoryModal")?.classList.add("hidden");
}

export async function handleAddCategorySubmit(e) {
  e.preventDefault();
  const nameInput = document.getElementById("newCategoryName");
  const name = nameInput?.value.trim();
  const station = document.getElementById("newCategoryStation")?.value || "kitchen";
  
  if (!name) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර Category නම ඇතුළත් කරන්න.", "warning", "fa-tags");
    if (nameInput) nameInput.focus();
    return;
  }

  if (!dbRef || !pushFn || !currentTenant) return;
  
  const newCatRef = await pushFn(dbRef(`tenants/${currentTenant}/dishCategories`), { 
    name, 
    station
  });

  if (!erpState.dishCategories) erpState.dishCategories = {};
  erpState.dishCategories[newCatRef.key] = { name, station };
  
  if (nameInput) nameInput.value = "";
  const stLabel = station === 'bar' ? 'Bar BOT' : station === 'kitchen2' ? 'Kitchen 2 KOT 2' : 'Kitchen 1 KOT';
  showLiveToast("🍽️ Category Added", `"${name}" (${stLabel}) කාණ්ඩය සාර්ථකව එකතු විය.`, "success", "fa-tags");
  renderDishCategoryListUI();
}

export async function updateDishCategoryStation(catId, newStation) {
  if (!erpState.dishCategories || !erpState.dishCategories[catId]) return;
  const cleanSt = (newStation || "kitchen").toLowerCase().trim();
  const validSt = cleanSt === "bar" ? "bar" : (cleanSt === "kitchen2" ? "kitchen2" : "kitchen");
  erpState.dishCategories[catId].station = validSt;

  if (dbRef && updateFn && currentTenant) {
    try {
      await updateFn(dbRef(`tenants/${currentTenant}/dishCategories/${catId}`), { station: validSt });
    } catch (e) {}
  }

  renderDishCategoryListUI();
  renderMenuDishesTable();
  if (renderPosDishesCallback) renderPosDishesCallback();
  const stLabel = validSt === 'bar' ? 'Bar (BOT)' : validSt === 'kitchen2' ? 'Kitchen 2 (KOT 2)' : 'Kitchen 1 (KOT)';
  showLiveToast("🔄 Station Updated", `"${erpState.dishCategories[catId].name}" -> ${stLabel}`, "info", "fa-print");
}

export function renderDishCategoryListUI() {
  const container = document.getElementById("categoryListContainer");
  if (!container) return;
  container.innerHTML = "";
  
  Object.entries(erpState.dishCategories || {}).forEach(([id, cat]) => {
    const st = (cat.station || "kitchen").toLowerCase().trim();
    const badgeClass = st === "bar"
      ? 'bg-purple-100 text-purple-800 border-purple-200'
      : st === "kitchen2"
        ? 'bg-orange-100 text-orange-800 border-orange-200'
        : 'bg-yellow-100 text-yellow-800 border-yellow-200';
    const row = document.createElement("div");
    row.className = "flex justify-between items-center gap-2 p-2 rounded-xl bg-gray-50 border border-gray-200 text-xs";
    row.innerHTML = `
      <span class="font-bold text-gray-800 truncate flex-1">${escapeHTML(cat.name)}</span>
      <div class="flex items-center gap-1.5 shrink-0">
        <select onchange="updateDishCategoryStation('${id}', this.value)" class="text-[10px] px-2 py-1 rounded-lg border font-bold outline-none cursor-pointer ${badgeClass}">
          <option value="kitchen" ${st === 'kitchen' ? 'selected' : ''}>👨‍🍳 Kitchen 1 (KOT)</option>
          <option value="kitchen2" ${st === 'kitchen2' ? 'selected' : ''}>🔥 Kitchen 2 (KOT 2)</option>
          <option value="bar" ${st === 'bar' ? 'selected' : ''}>🍹 Bar (BOT)</option>
        </select>
        <button onclick="deleteDishCategory('${id}')" class="text-red-500 hover:text-red-700 p-1 cursor-pointer"><i class="fa-solid fa-trash"></i></button>
      </div>
    `;
    container.appendChild(row);
  });
}

export async function deleteDishCategory(id) {
  if (window.requireManagerPinOrPermission && !(await window.requireManagerPinOrPermission("menu", "Dish Category මකා දැමීම"))) return;
  if (confirm("මෙම Category එක මකා දැමීමට අවශ්‍යද?")) {
    if (erpState.dishCategories) delete erpState.dishCategories[id];
    renderDishCategoryListUI();

    if (dbRef && removeFn && currentTenant) {
      await removeFn(dbRef(`tenants/${currentTenant}/dishCategories/${id}`));
      showLiveToast("🗑️ Category Removed", "Category එක සාර්ථකව මකා දමන ලදී.", "warning", "fa-trash");
    }
  }
}

export function populateDishCategoryDropdown() {
  const sel = document.getElementById("dishCategory");
  if (!sel) return;
  sel.innerHTML = `<option value="">General</option>`;
  Object.entries(erpState.dishCategories || {}).forEach(([id, cat]) => {
    sel.innerHTML += `<option value="${escapeHTML(cat.name)}">${escapeHTML(cat.name)}</option>`;
  });
}

// 3. DISH & BOM RECIPE FORM
export function openDishModal(mode, dishId = null) {
  const modal = document.getElementById("dishModal");
  const form = document.getElementById("dishForm");
  if (form) form.reset();
  const editIdInput = document.getElementById("editDishId");
  if (editIdInput) editIdInput.value = "";
  const ingContainer = document.getElementById("recipeIngredientsContainer");
  if (ingContainer) ingContainer.innerHTML = "";
  
  populateDishCategoryDropdown();
  
  if (mode === "edit" && dishId && erpState.dishes[dishId]) {
    const d = erpState.dishes[dishId];
    const title = document.getElementById("dishModalTitle");
    if (title) title.innerText = "Edit Dish & Recipe";
    if (editIdInput) editIdInput.value = dishId;
    
    const nameIn = document.getElementById("dishName");
    const catSel = document.getElementById("dishCategory");
    const priceIn = document.getElementById("dishPrice");
    
    if (nameIn) nameIn.value = d.name;
    if (catSel) catSel.value = d.category || "";
    if (priceIn) priceIn.value = d.price;
    
    if (d.ingredients && Array.isArray(d.ingredients)) {
      d.ingredients.forEach(ing => addRecipeIngredientRow(ing.rawId, ing.qty, ing.unit));
    }
  } else {
    const title = document.getElementById("dishModalTitle");
    if (title) title.innerText = "Add Dish & Recipe";
  }
  
  calculateDishCostAndMargin();
  modal?.classList.remove("hidden");
  setTimeout(() => document.getElementById("dishName")?.focus(), 50);
}

export function closeDishModal() {
  document.getElementById("dishModal")?.classList.add("hidden");
}

export function addRecipeIngredientRow(selectedRawId = "", qty = 1, selectedUnit = "") {
  const container = document.getElementById("recipeIngredientsContainer");
  if (!container) return;
  
  const row = document.createElement("div");
  row.className = "flex items-center gap-2 ingredient-row text-xs";
  
  let options = `<option value="">-- අමුද්‍රව්‍ය තෝරන්න --</option>`;
  let baseUnitOfSelected = "kg";

  Object.entries(erpState.rawItems || {}).forEach(([id, raw]) => {
    const isSel = id === selectedRawId;
    if (isSel) baseUnitOfSelected = raw.unit || "kg";
    options += `<option value="${id}" data-baseunit="${raw.unit}" data-cost="${raw.cost}" ${isSel ? 'selected' : ''}>${escapeHTML(raw.name)} (${raw.unit} - Rs. ${raw.cost})</option>`;
  });

  const compatibleUnits = getCompatibleUnits(baseUnitOfSelected);
  let unitOptions = "";
  compatibleUnits.forEach(u => {
    unitOptions += `<option value="${u}" ${selectedUnit === u ? 'selected' : ''}>${u}</option>`;
  });
  
  row.innerHTML = `
    <select class="flex-1 p-2 border rounded-xl text-xs bg-white ing-select outline-none font-bold" onchange="onRecipeIngredientChange(this)">
      ${options}
    </select>
    <input type="number" step="0.001" placeholder="Qty" value="${qty}" class="w-20 p-2 border rounded-xl text-xs bg-white ing-qty font-bold text-center outline-none" oninput="calculateDishCostAndMargin()">
    <select class="w-16 p-2 border rounded-xl text-xs bg-white ing-unit font-bold outline-none" onchange="calculateDishCostAndMargin()">
      ${unitOptions}
    </select>
    <button type="button" onclick="this.parentElement.remove(); calculateDishCostAndMargin();" class="text-red-500 hover:text-red-700 p-2 cursor-pointer"><i class="fa-solid fa-trash"></i></button>
  `;
  container.appendChild(row);
  calculateDishCostAndMargin();
}

export function onRecipeIngredientChange(sel) {
  const selectedOption = sel.options[sel.selectedIndex];
  const baseUnit = selectedOption.getAttribute("data-baseunit") || "pcs";
  const row = sel.closest(".ingredient-row");
  const unitSelect = row ? row.querySelector(".ing-unit") : null;
  
  if (unitSelect) {
    const compatibleUnits = getCompatibleUnits(baseUnit);
    unitSelect.innerHTML = "";
    compatibleUnits.forEach(u => {
      unitSelect.innerHTML += `<option value="${u}">${u}</option>`;
    });
    unitSelect.value = compatibleUnits[0];
  }
  calculateDishCostAndMargin();
}

export function calculateDishCostAndMargin() {
  let totalCost = 0;
  let mismatchFound = null;
  const rows = document.querySelectorAll(".ingredient-row");
  rows.forEach(r => {
    const sel = r.querySelector(".ing-select");
    const qtyInput = r.querySelector(".ing-qty");
    const unitSelect = r.querySelector(".ing-unit");

    const rawId = sel ? sel.value : null;
    const qty = parseFloat(qtyInput ? qtyInput.value : 0);
    const unit = unitSelect ? unitSelect.value : "";

    if (rawId && erpState.rawItems?.[rawId] && Number.isFinite(qty) && qty > 0) {
      const rawItem = erpState.rawItems[rawId];
      const convertedQty = convertRecipeQtyToBaseUnit(rawItem.unit, qty, unit, (baseU, recU) => {
        mismatchFound = `${rawItem.name || "Ingredient"} (${baseU} vs ${recU})`;
      });
      const unitCost = parseFloat(rawItem.cost);
      if (Number.isFinite(unitCost) && unitCost > 0 && Number.isFinite(convertedQty) && convertedQty > 0) {
        totalCost += (unitCost * convertedQty);
      }
    }
  });

  if (mismatchFound) {
    showLiveToast("⚠️ Unit Mismatch", `${mismatchFound}: නොගැළපෙන මිනුම් ඒකකයකි (Cost 0 ලෙස සලකා ඇත).`, "warning", "fa-scale-balanced");
  }

  totalCost = Number.isFinite(totalCost) && totalCost >= 0 ? Math.round(totalCost * 100) / 100 : 0;
  const rawPrice = parseFloat(document.getElementById("dishPrice")?.value);
  const price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
  const marginVal = price > 0 ? (((price - totalCost) / price) * 100) : 0;
  const margin = Number.isFinite(marginVal) ? marginVal.toFixed(1) : "0.0";

  const costEl = document.getElementById("summaryFoodCost");
  const marginEl = document.getElementById("summaryProfitMargin");
  if (costEl) costEl.innerText = `Rs. ${totalCost.toFixed(2)}`;
  if (marginEl) {
    marginEl.innerText = `${margin}%`;
    marginEl.classList.toggle("text-red-600", parseFloat(margin) < 0);
  }

  return totalCost;
}

// 🛡️ REPAIRED (BUG #19 FIXED): STRICT INPUT VALIDATION & OPTIMISTIC SAVE
export async function handleDishSubmit(e) {
  e.preventDefault();
  const dishId = document.getElementById("editDishId")?.value;
  const nameInput = document.getElementById("dishName");
  const priceInput = document.getElementById("dishPrice");

  const name = nameInput?.value.trim() || "";
  const price = parseFloat(priceInput?.value || 0);

  if (!name) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර කෑම වර්ගයේ නම ඇතුළත් කරන්න.", "warning", "fa-bowl-food");
    if (nameInput) nameInput.focus();
    return;
  }

  if (isNaN(price) || price <= 0) {
    showLiveToast("⚠️ අඩුපාඩුවක්", "කරුණාකර වලංගු විකුණුම් මිලක් (Selling Price) ඇතුළත් කරන්න.", "warning", "fa-tag");
    if (priceInput) {
      priceInput.focus();
      priceInput.select();
    }
    return;
  }

  const ingredients = [];
  document.querySelectorAll(".ingredient-row").forEach(r => {
    const rawId = r.querySelector(".ing-select")?.value;
    const qty = parseFloat(r.querySelector(".ing-qty")?.value || 0);
    const unit = r.querySelector(".ing-unit")?.value;
    if (rawId && qty > 0) {
      ingredients.push({ rawId, qty, unit });
    }
  });
  
  const foodCost = calculateDishCostAndMargin();
  const dishData = {
    name: name,
    category: document.getElementById("dishCategory")?.value || "General",
    price: price,
    foodCost: foodCost,
    ingredients: ingredients,
    updatedAt: new Date().toISOString()
  };
  
  try {
    if (dbRef && currentTenant) {
      if (dishId && updateFn) {
        await updateFn(dbRef(`tenants/${currentTenant}/dishes/${dishId}`), dishData);
        if (erpState.dishes && erpState.dishes[dishId]) {
          Object.assign(erpState.dishes[dishId], dishData);
        }
        showLiveToast("🍽️ Dish Updated", `${dishData.name} සාර්ථකව යාවත්කාලීන විය.`, "success", "fa-bowl-food");
      } else if (pushFn) {
        const newRef = await pushFn(dbRef(`tenants/${currentTenant}/dishes`), dishData);
        if (!erpState.dishes) erpState.dishes = {};
        erpState.dishes[newRef.key] = dishData;
        showLiveToast("🍽️ Dish Saved", `${dishData.name} සහ Recipe එක සාර්ථකව සේව් විය.`, "success", "fa-bowl-food");
      }
    }
    closeDishModal();
    renderMenuDishesTable();
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "Dish සේව් කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

// 🔍 SEARCHABLE MENU DISHES TABLE ENGINE
export function onMenuSearchInput() {
  renderMenuDishesTable();
}

export function renderMenuDishesTable() {
  const tbody = document.getElementById("dishTableBody");
  const badge = document.getElementById("menuItemCountBadge");
  const searchInput = document.getElementById("menuSearchInput");
  const query = (searchInput?.value || "").toLowerCase().trim();
  if (!tbody) return;
  
  let list = Object.entries(erpState.dishes || {});
  
  if (query) {
    list = list.filter(([id, dish]) => {
      const name = (dish.name || "").toLowerCase();
      const cat = (dish.category || "").toLowerCase();
      return name.includes(query) || cat.includes(query);
    });
  }

  if (badge) badge.innerText = `${list.length} Dishes`;
  
  if (list.length === 0) {
    if (query) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-10 text-gray-400">"${escapeHTML(query)}" නමින් කෑම වර්ග හමු නොවීය...</td></tr>`;
    } else {
      tbody.innerHTML = `<tr><td colspan="7" class="text-center py-10 text-gray-400">කෑම වර්ග තවම ඇතුළත් කර නැත... (+ Add Dish & Recipe ඔබන්න)</td></tr>`;
    }
    return;
  }
  
  tbody.innerHTML = "";
  list.forEach(([id, dish]) => {
    const cost = computeLiveDishCost(dish);
    const rawPrice = parseFloat(dish.price);
    const price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
    const marginVal = price > 0 ? (((price - cost) / price) * 100) : 0;
    const margin = Number.isFinite(marginVal) ? marginVal.toFixed(1) : "0.0";
    const marginCls = parseFloat(margin) < 0 ? "text-red-600" : (parseFloat(margin) < 30 ? "text-amber-600" : "text-green-600");
    const station = getDishStationTarget(id);
    const isBar = station === "bar";
    const isK2 = station === "kitchen2";
    
    const tr = document.createElement("tr");
    tr.className = "hover:bg-gray-50 border-b border-gray-100";
    tr.innerHTML = `
      <td class="p-3.5 min-w-[160px]">
        <span class="font-bold text-gray-800 block">${escapeHTML(dish.name)}</span>
        <span class="text-[9px] font-extrabold ${isBar ? 'text-purple-700' : isK2 ? 'text-orange-600' : 'text-yellow-700'} uppercase">
          ${isBar ? '🍹 Bar Ticket (BOT)' : isK2 ? '🔥 Kitchen 2 Ticket (KOT 2)' : '👨‍🍳 Kitchen Ticket (KOT)'}
        </span>
      </td>
      <td class="p-3.5 whitespace-nowrap"><span class="bg-gray-100 text-gray-700 px-2 py-0.5 rounded-md text-[10px] font-bold">${escapeHTML(dish.category || 'General')}</span></td>
      <td class="p-3.5 font-bold text-blue-600 whitespace-nowrap">Rs. ${price.toFixed(2)}</td>
      <td class="p-3.5 font-semibold text-gray-600 whitespace-nowrap">Rs. ${cost.toFixed(2)}</td>
      <td class="p-3.5 whitespace-nowrap"><span class="${marginCls} font-black">${margin}%</span></td>
      <td class="p-3.5 whitespace-nowrap"><span class="bg-green-50 text-green-700 px-2 py-0.5 rounded-full text-[10px] font-bold">Active</span></td>
      <td class="p-3.5 text-right space-x-2 whitespace-nowrap">
        <button onclick="openDishModal('edit', '${id}')" class="text-blue-600 hover:text-blue-800 cursor-pointer"><i class="fa-solid fa-pen"></i></button>
        <button onclick="deleteDish('${id}')" class="text-red-500 hover:text-red-700 cursor-pointer"><i class="fa-solid fa-trash"></i></button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

export async function deleteDish(id) {
  if (window.requireManagerPinOrPermission && !(await window.requireManagerPinOrPermission("menu", "Dish / Recipe එක මකා දැමීම"))) return;
  if (confirm("මෙම Dish එක මකා දැමීමට අවශ්‍යද?")) {
    if (erpState.dishes) delete erpState.dishes[id];
    renderMenuDishesTable();

    if (dbRef && removeFn && currentTenant) {
      await removeFn(dbRef(`tenants/${currentTenant}/dishes/${id}`));
      showLiveToast("🗑️ Dish Deleted", "කෑම වර්ගය සාර්ථකව ඉවත් කරන ලදී.", "warning", "fa-trash");
    }
  }
}

// ==========================================================================
// 4. PROMOTIONS & COMBO BUNDLES ENGINE (PROMO CODES + MULTI-DISH KOT EXPANSION)
// ==========================================================================
let promoPriceManuallyEdited = false;

function syncPromotionsLocalCache() {
  try {
    localStorage.setItem("cached_erp_promotions", JSON.stringify(erpState.promotions || {}));
  } catch (e) {}
  if (window.electronAPI && window.electronAPI.vaultSaveSnapshot && currentTenant) {
    window.electronAPI.vaultSaveSnapshot({
      tenantId: currentTenant,
      nodeKey: "promotions",
      data: erpState.promotions || {}
    }).catch(() => {});
  }
  if (window.syncPromoCodesDatalist) window.syncPromoCodesDatalist();
}

export function openPromoModal(mode = "add", promoId = null) {
  const modal = document.getElementById("promoModal");
  const form = document.getElementById("promoForm");
  if (form) form.reset();

  const editIdIn = document.getElementById("editPromoId");
  const titleEl = document.getElementById("promoModalTitle");
  const container = document.getElementById("promoComponentsContainer");
  const activeCb = document.getElementById("promoActiveCheckbox");
  const saveBtn = document.getElementById("savePromoBtn");

  if (editIdIn) editIdIn.value = "";
  if (container) container.innerHTML = "";
  if (activeCb) activeCb.checked = true;
  promoPriceManuallyEdited = false;

  if (mode === "edit" && promoId && erpState.promotions?.[promoId]) {
    const p = erpState.promotions[promoId];
    if (titleEl) titleEl.innerText = `Edit Promotion: ${p.code || ""}`;
    if (editIdIn) editIdIn.value = promoId;
    if (saveBtn) saveBtn.innerText = "Update Promotion";

    const codeIn = document.getElementById("promoCodeInput");
    const nameIn = document.getElementById("promoNameInput");
    const priceIn = document.getElementById("promoPriceInput");

    if (codeIn) codeIn.value = p.code || "";
    if (nameIn) nameIn.value = p.name || "";
    if (priceIn) priceIn.value = parseFloat(p.price || 0);
    if (activeCb) activeCb.checked = p.active !== false;
    promoPriceManuallyEdited = true;

    (p.components || []).forEach(c => {
      addPromoComponentRow(c.dishId, c.qty || 1, !!c.isFree);
    });
  } else {
    if (titleEl) titleEl.innerText = "Promotions & Combo Deals";
    if (saveBtn) saveBtn.innerText = "Save Promotion";
    addPromoComponentRow("", 1, false);
    addPromoComponentRow("", 1, true);
  }

  recalculatePromoSummary(true);
  renderPromotionsListUI();
  modal?.classList.remove("hidden");
  setTimeout(() => document.getElementById("promoCodeInput")?.focus(), 50);
}

export function closePromoModal() {
  document.getElementById("promoModal")?.classList.add("hidden");
}

export function addPromoComponentRow(selectedDishId = "", qty = 1, isFree = false) {
  const container = document.getElementById("promoComponentsContainer");
  if (!container) return;

  const row = document.createElement("div");
  row.className = "flex flex-wrap sm:flex-nowrap items-center gap-1.5 promo-comp-row bg-white p-1.5 rounded-xl border border-gray-200 text-xs";

  let dishOpts = `<option value="">-- කෑම වර්ගයක් තෝරන්න (Select Dish) --</option>`;
  Object.entries(erpState.dishes || {}).forEach(([id, dish]) => {
    const isSel = id === selectedDishId;
    const st = getDishStationTarget(id);
    const stTag = st === "bar" ? "BOT" : st === "kitchen2" ? "KOT 2" : "KOT";
    dishOpts += `<option value="${id}" data-price="${parseFloat(dish.price || 0)}" data-cost="${parseFloat(dish.foodCost || 0)}" ${isSel ? "selected" : ""}>${escapeHTML(dish.name)} (${stTag} - Rs. ${parseFloat(dish.price || 0).toFixed(0)})</option>`;
  });

  row.innerHTML = `
    <select class="flex-1 min-w-[160px] p-1.5 border border-gray-200 rounded-lg text-xs font-bold bg-gray-50 promo-comp-dish outline-none" onchange="recalculatePromoSummary(false)">
      ${dishOpts}
    </select>
    <input type="number" min="1" step="1" value="${Math.max(1, parseInt(qty, 10) || 1)}" class="w-14 p-1.5 border border-gray-200 rounded-lg text-xs font-black text-center bg-gray-50 promo-comp-qty outline-none" oninput="recalculatePromoSummary(false)">
    <select class="w-24 p-1.5 border rounded-lg text-xs font-black outline-none promo-comp-free ${isFree ? 'bg-green-100 text-green-800 border-green-300' : 'bg-blue-50 text-blue-800 border-blue-200'}" onchange="this.className = 'w-24 p-1.5 border rounded-lg text-xs font-black outline-none promo-comp-free ' + (this.value === 'free' ? 'bg-green-100 text-green-800 border-green-300' : 'bg-blue-50 text-blue-800 border-blue-200'); recalculatePromoSummary(false);">
      <option value="paid" ${!isFree ? "selected" : ""}>💰 Paid</option>
      <option value="free" ${isFree ? "selected" : ""}>🎁 FREE</option>
    </select>
    <button type="button" onclick="this.closest('.promo-comp-row').remove(); recalculatePromoSummary(false);" class="text-red-500 hover:text-red-700 p-1.5 cursor-pointer"><i class="fa-solid fa-trash"></i></button>
  `;
  container.appendChild(row);
  recalculatePromoSummary(false);
}

export function onPromoPriceManualInput() {
  promoPriceManuallyEdited = true;
  recalculatePromoSummary(true);
}

export function recalculatePromoSummary(skipAutoPrice = false) {
  let totalFoodCost = 0;
  let paidItemsSum = 0;
  let fullMenuValue = 0;

  document.querySelectorAll(".promo-comp-row").forEach(row => {
    const dishId = row.querySelector(".promo-comp-dish")?.value || "";
    const qty = Math.max(1, parseInt(row.querySelector(".promo-comp-qty")?.value || 1, 10) || 1);
    const isFree = row.querySelector(".promo-comp-free")?.value === "free";

    const dish = erpState.dishes?.[dishId];
    if (dish) {
      const unitPrice = parseFloat(dish.price || 0);
      let unitCost = parseFloat(dish.foodCost || 0);
      if (!unitCost && Array.isArray(dish.ingredients)) {
        dish.ingredients.forEach(ing => {
          const raw = erpState.rawItems?.[ing.rawId];
          if (raw) {
            unitCost += parseFloat(raw.cost || 0) * convertRecipeQtyToBaseUnit(raw.unit, ing.qty, ing.unit);
          }
        });
      }
      totalFoodCost += unitCost * qty;
      fullMenuValue += unitPrice * qty;
      if (!isFree) paidItemsSum += unitPrice * qty;
    }
  });

  const priceIn = document.getElementById("promoPriceInput");
  if (!skipAutoPrice && !promoPriceManuallyEdited && priceIn) {
    priceIn.value = paidItemsSum > 0 ? paidItemsSum.toFixed(2) : "";
  }

  const sellingPrice = parseFloat(priceIn?.value || 0) || 0;
  const margin = sellingPrice > 0 ? (((sellingPrice - totalFoodCost) / sellingPrice) * 100).toFixed(1) : 0;

  const costEl = document.getElementById("promoFoodCostSummary");
  const valEl = document.getElementById("promoRegularValueSummary");
  const marginEl = document.getElementById("promoProfitMarginSummary");
  if (costEl) costEl.innerText = `Rs. ${totalFoodCost.toFixed(2)}`;
  if (valEl) valEl.innerText = `Rs. ${fullMenuValue.toFixed(2)}`;
  if (marginEl) marginEl.innerText = `${margin}%`;
}

export async function handlePromoSubmit(e) {
  if (e) e.preventDefault();
  const editId = document.getElementById("editPromoId")?.value || "";
  const codeIn = document.getElementById("promoCodeInput");
  const nameIn = document.getElementById("promoNameInput");
  const priceIn = document.getElementById("promoPriceInput");
  const activeCb = document.getElementById("promoActiveCheckbox");

  const code = (codeIn?.value || "").trim().toUpperCase().replace(/\s+/g, "");
  const name = (nameIn?.value || "").trim();
  const price = parseFloat(priceIn?.value ?? NaN);
  const active = activeCb ? activeCb.checked : true;

  if (!code) {
    showLiveToast("⚠️ Promo Code", "කරුණාකර Promo Code එකක් ඇතුළත් කරන්න (උදා: RICEFREE2).", "warning", "fa-ticket");
    codeIn?.focus();
    return;
  }

  if (!name) {
    showLiveToast("⚠️ Promo Name", "කරුණාකර Promotion නම ඇතුළත් කරන්න.", "warning", "fa-ticket");
    nameIn?.focus();
    return;
  }

  if (isNaN(price) || price < 0) {
    showLiveToast("⚠️ Promo Price", "කරුණාකර වලංගු මිලක් ඇතුළත් කරන්න.", "warning", "fa-tag");
    priceIn?.focus();
    return;
  }

  const dupEntry = Object.entries(erpState.promotions || {}).find(
    ([id, p]) => id !== editId && (p.code || "").trim().toUpperCase() === code
  );
  if (dupEntry) {
    showLiveToast("⚠️ Duplicate Code", `"${code}" Promo Code එක දැනටමත් පවතී. වෙනත් Code එකක් භාවිතා කරන්න.`, "warning", "fa-ticket");
    codeIn?.focus();
    return;
  }

  const components = [];
  document.querySelectorAll(".promo-comp-row").forEach(row => {
    const dishId = row.querySelector(".promo-comp-dish")?.value || "";
    const qty = Math.max(1, parseInt(row.querySelector(".promo-comp-qty")?.value || 1, 10) || 1);
    const isFree = row.querySelector(".promo-comp-free")?.value === "free";
    if (dishId && erpState.dishes?.[dishId]) {
      components.push({
        dishId,
        name: erpState.dishes[dishId].name || "Dish",
        qty,
        isFree
      });
    }
  });

  if (components.length === 0) {
    showLiveToast("⚠️ කෑම වර්ග නැත", "මෙම Promotion එක යටතේ කුස්සියේ පිළියෙළ කළ යුතු කෑම වර්ග අවම වශයෙන් 1ක්වත් තෝරන්න.", "warning", "fa-utensils");
    return;
  }

  const promoData = {
    code,
    name,
    price: Math.round(price * 100) / 100,
    active,
    components,
    updatedAt: new Date().toISOString()
  };

  try {
    if (!erpState.promotions) erpState.promotions = {};
    if (editId) {
      erpState.promotions[editId] = promoData;
      if (dbRef && updateFn && currentTenant) {
        updateFn(dbRef(`tenants/${currentTenant}/promotions/${editId}`), promoData).catch(() => {});
      }
      showLiveToast("🎟️ Promotion Updated", `[${code}] ${name} යාවත්කාලීන විය.`, "success", "fa-ticket");
    } else if (dbRef && pushFn && currentTenant) {
      const newRef = pushFn(dbRef(`tenants/${currentTenant}/promotions`), promoData);
      const newKey = newRef?.key || `promo_${Date.now()}`;
      erpState.promotions[newKey] = promoData;
      showLiveToast("🎟️ Promotion Created", `[${code}] ${name} සාර්ථකව සේව් විය!`, "success", "fa-ticket");
    } else {
      erpState.promotions[`promo_${Date.now()}`] = promoData;
    }

    syncPromotionsLocalCache();
    openPromoModal("add");
  } catch (err) {
    showLiveToast("⚠️ දෝෂයකි", "Promotion සේව් කිරීමේදී දෝෂයක්: " + err.message, "warning", "fa-triangle-exclamation");
  }
}

export async function togglePromoActive(promoId) {
  const p = erpState.promotions?.[promoId];
  if (!p) return;
  const nextActive = p.active === false;
  p.active = nextActive;
  if (dbRef && updateFn && currentTenant) {
    updateFn(dbRef(`tenants/${currentTenant}/promotions/${promoId}`), { active: nextActive }).catch(() => {});
  }
  syncPromotionsLocalCache();
  renderPromotionsListUI();
  showLiveToast(
    nextActive ? "✅ Promo Activated" : "⏸️ Promo Paused",
    `[${p.code}] ${nextActive ? "සක්‍රීය කරන ලදී." : "තාවකාලිකව නවතා දමන ලදී."}`,
    "info",
    "fa-ticket"
  );
}

export async function deletePromo(promoId) {
  if (window.requireManagerPinOrPermission && !(await window.requireManagerPinOrPermission("menu", "Promotion එක මකා දැමීම"))) return;
  const p = erpState.promotions?.[promoId];
  if (!p) return;
  if (!confirm(`"${p.code} - ${p.name}" Promotion එක මකා දැමීමට අවශ්‍යද?`)) return;
  delete erpState.promotions[promoId];
  if (dbRef && removeFn && currentTenant) {
    removeFn(dbRef(`tenants/${currentTenant}/promotions/${promoId}`)).catch(() => {});
  }
  syncPromotionsLocalCache();
  renderPromotionsListUI();
  showLiveToast("🗑️ Promotion Deleted", `[${p.code}] ඉවත් කරන ලදී.`, "warning", "fa-trash");
}

export function renderPromotionsListUI() {
  const container = document.getElementById("promoListContainer");
  if (!container) return;

  const entries = Object.entries(erpState.promotions || {});
  if (entries.length === 0) {
    container.innerHTML = `<p class="text-center text-gray-400 py-6 text-xs bg-gray-50 rounded-xl border border-dashed border-gray-200">තවම Promotions / Promo Codes ඇතුළත් කර නැත...</p>`;
    return;
  }

  container.innerHTML = "";
  entries.forEach(([id, p]) => {
    const isActive = p.active !== false;
    const chipsHtml = (p.components || []).map(c => {
      const liveDish = erpState.dishes?.[c.dishId];
      const dName = liveDish?.name || c.name || "Dish";
      const st = getDishStationTarget(c.dishId);
      const stBadge = st === "bar" ? "BOT" : st === "kitchen2" ? "KOT 2" : "KOT";
      return `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${c.isFree ? 'bg-green-50 text-green-800 border-green-300' : 'bg-blue-50 text-blue-800 border-blue-200'}">
        ${c.isFree ? '🎁 FREE' : '💰'} ${c.qty || 1}x ${escapeHTML(dName)} <span class="opacity-65 text-[8.5px]">(${stBadge})</span>
      </span>`;
    }).join(" ");

    const card = document.createElement("div");
    card.className = `p-2.5 rounded-xl border space-y-1.5 ${isActive ? 'bg-white border-gray-200' : 'bg-gray-50 border-gray-200 opacity-65'}`;
    card.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 font-mono font-black text-[11px] shrink-0">${escapeHTML(p.code || '')}</span>
          <span class="font-bold text-gray-800 text-xs truncate">${escapeHTML(p.name || '')}</span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="font-black text-blue-700 text-xs mr-1">Rs. ${parseFloat(p.price || 0).toFixed(2)}</span>
          <button type="button" onclick="togglePromoActive('${id}')" class="px-2 py-0.5 rounded-lg text-[10px] font-bold border cursor-pointer ${isActive ? 'bg-green-50 text-green-700 border-green-200' : 'bg-gray-200 text-gray-600 border-gray-300'}">${isActive ? 'Active' : 'Paused'}</button>
          <button type="button" onclick="openPromoModal('edit', '${id}')" class="text-blue-600 hover:text-blue-800 p-1 cursor-pointer" title="Edit"><i class="fa-solid fa-pen"></i></button>
          <button type="button" onclick="deletePromo('${id}')" class="text-red-500 hover:text-red-700 p-1 cursor-pointer" title="Delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
      <div class="flex flex-wrap gap-1">${chipsHtml}</div>
    `;
    container.appendChild(card);
  });
}

// Global Window Exports
window.getDishStationTarget = getDishStationTarget;
window.openCategoryModal = openCategoryModal;
window.closeCategoryModal = closeCategoryModal;
window.handleAddCategorySubmit = handleAddCategorySubmit;
window.updateDishCategoryStation = updateDishCategoryStation;
window.deleteDishCategory = deleteDishCategory;
window.openDishModal = openDishModal;
window.closeDishModal = closeDishModal;
window.addRecipeIngredientRow = addRecipeIngredientRow;
window.onRecipeIngredientChange = onRecipeIngredientChange;
window.calculateDishCostAndMargin = calculateDishCostAndMargin;
window.handleDishSubmit = handleDishSubmit;
window.deleteDish = deleteDish;
window.onMenuSearchInput = onMenuSearchInput;
window.openPromoModal = openPromoModal;
window.closePromoModal = closePromoModal;
window.addPromoComponentRow = addPromoComponentRow;
window.onPromoPriceManualInput = onPromoPriceManualInput;
window.recalculatePromoSummary = recalculatePromoSummary;
window.handlePromoSubmit = handlePromoSubmit;
window.togglePromoActive = togglePromoActive;
window.deletePromo = deletePromo;
window.renderPromotionsListUI = renderPromotionsListUI;