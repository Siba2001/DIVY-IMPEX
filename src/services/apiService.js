// API Abstraction Service Layer for DIVY IMPEX
// High-performance Local-First Architecture with Asynchronous Google Sheets Cloud Sync

import { INITIAL_COMPANIES, INITIAL_WORKERS, INITIAL_DIAMONDS, INITIAL_HISTORIES } from '../data/mockData';

// Clear legacy mock data keys from earlier sessions
try {
  ['divy_companies_v1', 'divy_workers_v1', 'divy_diamonds_v1', 'divy_histories_v1'].forEach((k) => {
    localStorage.removeItem(k);
  });
} catch (e) { }

export const STORAGE_KEYS = {
  COMPANIES: 'divy_companies_clean',
  WORKERS: 'divy_workers_clean',
  DIAMONDS: 'divy_diamonds_clean',
  HISTORIES: 'divy_histories_clean',
  DISPATCHES: 'divy_dispatches_clean',
  SYNC_MODE: 'divy_sync_mode',
};

const RAW_SCRIPT_URL = (import.meta.env.VITE_GOOGLE_SCRIPT_URL || '').trim();
const SCRIPT_URL = (!RAW_SCRIPT_URL || RAW_SCRIPT_URL.includes('YOUR_DEPLOYMENT_ID'))
  ? ''
  : RAW_SCRIPT_URL;

const RAW_SECRET = (import.meta.env.VITE_API_SECRET || '').trim();
const API_SECRET = (!RAW_SECRET || RAW_SECRET.includes('YOUR_CUSTOM_SECRET_KEY'))
  ? ''
  : RAW_SECRET;

export const TOKEN_STORAGE_KEY = 'divy_auth_token';
export const PORTAL_TOKEN_KEY = 'divy_admin_portal_token';

const READ_ONLY_ACTIONS = new Set([
  'getInitialData',
  'getCompanies',
  'getWorkers',
  'getDiamonds',
  'getHistory',
  'getUsers',
]);

const ADMIN_PORTAL_ACTIONS = new Set([
  'getUsers',
  'createUser',
  'changeUserPassword',
  'changeUserId',
  'deleteUser',
]);

const UNAUTHENTICATED_ACTIONS = new Set([
  'login',
  'loginUser',
  'verifyAdminAccess',
]);

export const getSessionToken = (action = '') => {
  try {
    if (ADMIN_PORTAL_ACTIONS.has(action)) {
      return sessionStorage.getItem(PORTAL_TOKEN_KEY) || localStorage.getItem(TOKEN_STORAGE_KEY) || '';
    }
    return localStorage.getItem(TOKEN_STORAGE_KEY) || sessionStorage.getItem(PORTAL_TOKEN_KEY) || '';
  } catch {
    return '';
  }
};

export const clearAuthTokens = () => {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(PORTAL_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
};

// Production: always use Google Sheets cloud sync
const currentSyncMode = 'cloud';

const isRemoteApiEnabled = () => {
  return Boolean(SCRIPT_URL && SCRIPT_URL.startsWith('http'));
};

// In-flight mutation cache to absorb rapid multiple clicks/submissions
const activeMutations = new Map();

// Helper: Call Google Apps Script Web App Endpoint
const callGas = async (action, data = null, method = 'POST') => {
  if (!isRemoteApiEnabled()) {
    throw new Error('Google Apps Script URL is not configured (VITE_GOOGLE_SCRIPT_URL).');
  }

  const sessionToken = UNAUTHENTICATED_ACTIONS.has(action) ? '' : getSessionToken(action);

  const handleBackendFailure = (errorMessage) => {
    const msg = errorMessage || 'Google Script request failed';
    if (!UNAUTHENTICATED_ACTIONS.has(action) && /^Unauthorized\b/i.test(msg)) {
      clearAuthTokens();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('divy_auth_expired', { detail: msg }));
      }
    }
    throw new Error(msg);
  };

  const executeEndpoint = async (endpointUrl) => {
    if (method === 'GET') {
      const url = new URL(endpointUrl);
      url.searchParams.set('action', action);
      if (API_SECRET) url.searchParams.set('key', API_SECRET);
      if (sessionToken) url.searchParams.set('token', sessionToken);
      if (data && typeof data === 'object') {
        Object.entries(data).forEach(([k, v]) => {
          if (v !== undefined && v !== null) {
            url.searchParams.set(k, String(v));
          }
        });
      }

      const res = await fetch(url.toString(), { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText || 'Fetch failed'}`);
      }

      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (parseErr) {
        if (text.includes('<!DOCTYPE') || text.includes('<html')) {
          throw new Error('Google Apps Script returned HTML. Ensure "Who has access" is set to "Anyone" in Web App deployment.');
        }
        throw new Error(`Invalid response format from database: ${text.slice(0, 100)}`);
      }

      if (!json.success) handleBackendFailure(json.error);
      return json.data;
    } else {
      // POST Request (Mutations & Authenticated Reads)
      const payload = { action, data };
      if (API_SECRET) payload.key = API_SECRET;
      if (sessionToken) payload.sessionToken = sessionToken;

      const res = await fetch(endpointUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${res.statusText || 'POST failed'}`);
      }

      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (parseErr) {
        throw new Error(`Database response parse error: ${text.slice(0, 100)}`);
      }

      if (!json.success) handleBackendFailure(json.error);
      return json.data;
    }
  };

  if (method === 'GET' || READ_ONLY_ACTIONS.has(action)) {
    return await executeEndpoint(SCRIPT_URL);
  } else {
    // Deduplication key for mutations
    const mutationKey = `${action}:${JSON.stringify(data || {})}`;
    if (activeMutations.has(mutationKey)) {
      return activeMutations.get(mutationKey);
    }

    const postPromise = executeEndpoint(SCRIPT_URL);
    activeMutations.set(mutationKey, postPromise);
    postPromise.then(
      () => {
        setTimeout(() => {
          activeMutations.delete(mutationKey);
        }, 3000);
      },
      () => {
        activeMutations.delete(mutationKey);
      }
    );

    return postPromise;
  }
};

// Helper: Fire-and-forget background push to Google Apps Script
const fireGasBackground = (action, data) => {
  if (!isRemoteApiEnabled()) return Promise.resolve(null);
  return callGas(action, data, 'POST').catch((err) => {
    console.warn(`[DIVY Sync] Background push failed for "${action}":`, err);
    return null;
  });
};

// Helper: Initialize LocalStorage if empty
const initializeStorage = () => {
  if (!localStorage.getItem(STORAGE_KEYS.COMPANIES)) {
    localStorage.setItem(STORAGE_KEYS.COMPANIES, JSON.stringify([]));
  }
  if (!localStorage.getItem(STORAGE_KEYS.WORKERS)) {
    localStorage.setItem(STORAGE_KEYS.WORKERS, JSON.stringify([]));
  }
  if (!localStorage.getItem(STORAGE_KEYS.DIAMONDS)) {
    localStorage.setItem(STORAGE_KEYS.DIAMONDS, JSON.stringify([]));
  }
  if (!localStorage.getItem(STORAGE_KEYS.HISTORIES)) {
    localStorage.setItem(STORAGE_KEYS.HISTORIES, JSON.stringify([]));
  }
  if (!localStorage.getItem(STORAGE_KEYS.DISPATCHES)) {
    localStorage.setItem(STORAGE_KEYS.DISPATCHES, JSON.stringify([]));
  }
};

initializeStorage();

const getItem = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || '[]');
  } catch (e) {
    return [];
  }
};

const setItem = (key, data) => {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (e) { }
};

// Date helper
const getFormattedCurrentTime = () => {
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  const isoDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return { dateStr, timeStr, isoDate };
};

const findDiamondByIdOrBarcode = (diamonds, diamondId, barcode) => {
  if (diamondId) {
    const byId = diamonds.find((d) => String(d.id) === String(diamondId));
    if (byId) return byId;
  }
  const cleanBc = String(barcode || '').trim().toUpperCase();
  if (!cleanBc) return null;
  return diamonds.find((d) => String(d.barcode || '').trim().toUpperCase() === cleanBc) || null;
};

// Parse date string safely into local yyyy-MM-dd without timezone day-shift
const normalizeIsoDate = (val) => {
  if (!val) return '';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  return '';
};

// Helper: Sanitize & normalize diamond records so roughCutNo and shape are always consistent
export const normalizeDiamond = (d) => {
  if (!d) return d;
  const rawRough = d.roughCutNo ?? d.RoughCutNo ?? d['Rough Cut No'] ?? d['Rough.No / Cut.No'] ?? d['Rough No'] ?? d.rough_cut_no ?? d.roughNo ?? d.cutNo ?? '';
  const cleanRough = String(rawRough).trim();

  const rawSerial = d.serialNo ?? d.SerialNo ?? d['Serial No'] ?? d['Sr. No'] ?? d['Sr No'] ?? d['Lot No'] ?? '';
  const cleanSerial = String(rawSerial).trim();

  const rawBatchWeight = d.batchTotalWeight ?? d.BatchTotalWeight ?? d['Batch Total Weight'] ?? null;

  let shapeVal = (d.shape || d.size || '').trim();
  const lowerShape = shapeVal.toLowerCase();
  if (!shapeVal || lowerShape === 'emerald' || lowerShape.includes('ct') || /^\d+(\.\d+)?$/.test(shapeVal)) {
    shapeVal = 'Emeral';
  }

  // Safely clean and preserve exact string value for barcode, rough, and serial numbers (never strip leading zeros)
  let rawBarcode = d.barcode ?? d.Barcode ?? '';
  if (typeof rawBarcode === 'string' && rawBarcode.startsWith("'")) {
    rawBarcode = rawBarcode.substring(1);
  }
  const cleanBarcode = String(rawBarcode ?? '').trim().toUpperCase();

  let formattedRough = cleanRough;
  if (typeof formattedRough === 'string' && formattedRough.startsWith("'")) {
    formattedRough = formattedRough.substring(1);
  }

  let formattedSerial = cleanSerial;
  if (typeof formattedSerial === 'string' && formattedSerial.startsWith("'")) {
    formattedSerial = formattedSerial.substring(1);
  }

  const rawTargetWeight = d.targetWeight ?? d.TargetWeight ?? d['Target Weight'] ?? null;
  const parsedTarget = rawTargetWeight !== null && rawTargetWeight !== '' ? parseFloat(rawTargetWeight) : null;

  const rawDispatchedDate = d.dispatchedDate ?? d.DispatchedDate ?? d.returnDate ?? d.ReturnDate ?? d['Return Date'] ?? d['Dispatched Date'] ?? '';
  const cleanDispatchedDate = normalizeIsoDate(rawDispatchedDate);

  return {
    ...d,
    roughCutNo: formattedRough,
    serialNo: formattedSerial,
    batchTotalWeight: rawBatchWeight ? parseFloat(rawBatchWeight) : null,
    targetWeight: parsedTarget !== null && !isNaN(parsedTarget) && parsedTarget >= 0 ? parsedTarget : (d.targetWeight !== null && d.targetWeight !== undefined && d.targetWeight !== '' ? d.targetWeight : null),
    dispatchedDate: cleanDispatchedDate || d.dispatchedDate || '',
    shape: shapeVal,
    barcode: cleanBarcode
  };
};

// Helper: Recover roughCutNo, targetWeight/perotick/color, and dispatchedDate (Return Date) from histories/dispatches
export const backfillRoughFromHistories = (diamonds, histories) => {
  if (!Array.isArray(diamonds)) return diamonds;
  const historyList = Array.isArray(histories) ? histories : [];
  const roughMap = {};
  const targetMap = {};
  const perotickMap = {};
  const colorMap = {};
  const dispatchDateMap = {};

  // First check saved local dispatch challans for exact return dates
  const savedDispatches = getItem(STORAGE_KEYS.DISPATCHES);
  if (Array.isArray(savedDispatches)) {
    savedDispatches.forEach((dp) => {
      const dpDate = normalizeIsoDate(dp?.dispatchDate);
      if (!dpDate) return;
      (dp.diamondIds || []).forEach((dId) => {
        if (dId && !dispatchDateMap[String(dId)]) {
          dispatchDateMap[String(dId)] = dpDate;
        }
      });
      (dp.barcodes || []).forEach((b) => {
        const bc = String(b || '').trim().toUpperCase();
        if (bc && !dispatchDateMap[bc]) {
          dispatchDateMap[bc] = dpDate;
        }
      });
    });
  }

  historyList.forEach((h) => {
    const bc = String(h.barcode || '').trim().toUpperCase();
    const dKey = h.diamondId ? `${h.diamondId}` : bc;

    if (String(h.action || '').trim().toLowerCase() === 'submitted to company' && h.date) {
      const parsedReturnDate = normalizeIsoDate(h.date);
      if (parsedReturnDate) {
        if (h.diamondId && !dispatchDateMap[String(h.diamondId)]) {
          dispatchDateMap[String(h.diamondId)] = parsedReturnDate;
        }
        if (bc && !dispatchDateMap[bc]) {
          dispatchDateMap[bc] = parsedReturnDate;
        }
      }
    }

    if (h.barcode && h.remarks && typeof h.remarks === 'string') {

      const roughMatch = h.remarks.match(/Rough(?:\s*No|\.No|\/Cut\.No)?[:#\s]+([A-Za-z0-9_-]+)/i);
      if (roughMatch && roughMatch[1]) {
        const val = roughMatch[1].trim();
        if (val && val !== 'null' && val !== 'undefined') {
          roughMap[dKey] = val;
          if (!roughMap[bc]) roughMap[bc] = val;
        }
      }

      const targetMatch = h.remarks.match(/(?:Teyar|Target)\s*Wt[:\s]+([0-9]+(?:\.[0-9]+)?)/i);
      if (targetMatch && targetMatch[1]) {
        const tw = parseFloat(targetMatch[1]);
        if (!isNaN(tw) && tw > 0) {
          targetMap[dKey] = tw;
          if (!targetMap[bc]) targetMap[bc] = tw;
        }
      }

      const peroMatch = h.remarks.match(/Perotick[:\s]+([A-Za-z0-9_-]+)/i);
      if (peroMatch && peroMatch[1]) {
        const pv = peroMatch[1].trim().toUpperCase();
        if (pv) {
          perotickMap[dKey] = pv;
          if (!perotickMap[bc]) perotickMap[bc] = pv;
        }
      }

      const colorMatch = h.remarks.match(/Colou?r[:\s]+([A-Za-z0-9 _-]+?)(?:,|$|\s+\[)/i);
      if (colorMatch && colorMatch[1]) {
        const cv = colorMatch[1].trim().toUpperCase();
        if (cv) {
          colorMap[dKey] = cv;
          if (!colorMap[bc]) colorMap[bc] = cv;
        }
      }
    }
  });

  return diamonds.map((d) => {
    const bc = String(d.barcode || '').trim().toUpperCase();
    const dKey = d.id ? `${d.id}` : bc;
    const recoveredRough = d.roughCutNo || roughMap[dKey] || roughMap[bc];
    const recoveredTarget = d.targetWeight || targetMap[dKey] || targetMap[bc] || null;
    const recoveredPerotick = d.perotick || perotickMap[dKey] || perotickMap[bc] || '';
    const recoveredColor = d.color || d.diamondColor || colorMap[dKey] || colorMap[bc] || '';
    const existingDispatchDate = normalizeIsoDate(d.dispatchedDate || d.returnDate);
    const recoveredDispatchDate = existingDispatchDate || (d.status === 'RETURNED' ? (dispatchDateMap[dKey] || dispatchDateMap[bc] || '') : '');

    if (
      recoveredRough !== d.roughCutNo ||
      recoveredTarget !== d.targetWeight ||
      recoveredPerotick !== (d.perotick || '') ||
      recoveredColor !== (d.color || d.diamondColor || '') ||
      recoveredDispatchDate !== (d.dispatchedDate || '')
    ) {
      return {
        ...d,
        roughCutNo: recoveredRough,
        targetWeight: recoveredTarget,
        perotick: recoveredPerotick,
        color: recoveredColor,
        dispatchedDate: recoveredDispatchDate
      };
    }
    return d;
  });
};

let cachedInitialData = null;
let lastInitialDataFetchTime = 0;
const INITIAL_DATA_TTL = 60000; // 60 seconds memory cache

export const apiService = {
  isRemote: () => isRemoteApiEnabled(),

  getSyncMode: () => currentSyncMode,

  setSyncMode: (_mode) => {
    // No-op in production — always cloud
  },

  clearCache: () => {
    cachedInitialData = null;
    lastInitialDataFetchTime = 0;
  },

  // Instant 0ms boot using Stale-While-Revalidate pattern
  getInitialData: async (forceRefresh = false) => {
    const now = Date.now();
    if (!forceRefresh && cachedInitialData && (now - lastInitialDataFetchTime < INITIAL_DATA_TTL)) {
      return cachedInitialData;
    }

    const rawHistories = getItem(STORAGE_KEYS.HISTORIES);
    const rawDiamonds = getItem(STORAGE_KEYS.DIAMONDS).map(normalizeDiamond);
    const localData = {
      companies: getItem(STORAGE_KEYS.COMPANIES),
      workers: getItem(STORAGE_KEYS.WORKERS),
      diamonds: backfillRoughFromHistories(rawDiamonds, rawHistories),
      histories: rawHistories,
    };

    const hasLocal = localData.companies.length > 0 || localData.workers.length > 0 || localData.diamonds.length > 0;

    if (hasLocal && !cachedInitialData) {
      cachedInitialData = localData;
    }

    // If local mode is forced or remote is disabled, return local immediately
    if (!isRemoteApiEnabled()) {
      return localData;
    }

    // If forceRefresh, await remote call
    if (forceRefresh || !hasLocal) {
      try {
        const remoteData = await callGas('getInitialData', null, 'POST');
        if (remoteData) {
          if (Array.isArray(remoteData.diamonds)) {
            const clean = remoteData.diamonds.map(normalizeDiamond);
            remoteData.diamonds = backfillRoughFromHistories(clean, remoteData.histories || []);
          }
          cachedInitialData = remoteData;
          lastInitialDataFetchTime = Date.now();
          if (remoteData.companies) setItem(STORAGE_KEYS.COMPANIES, remoteData.companies);
          if (remoteData.workers) setItem(STORAGE_KEYS.WORKERS, remoteData.workers);
          if (remoteData.diamonds) setItem(STORAGE_KEYS.DIAMONDS, remoteData.diamonds);
          if (remoteData.histories) setItem(STORAGE_KEYS.HISTORIES, remoteData.histories);
          return { ...remoteData, _syncError: null };
        }
      } catch (err) {
        console.warn('[DIVY Sync] Initial data remote fetch failed, falling back to local cache:', err);
        return { ...localData, _syncError: err.message };
      }
      return { ...localData, _syncError: null };
    }

    // Return instant local data in 0ms, revalidate in background silently!
    callGas('getInitialData', null, 'POST')
      .then((remoteData) => {
        if (remoteData) {
          if (Array.isArray(remoteData.diamonds)) {
            const clean = remoteData.diamonds.map(normalizeDiamond);
            remoteData.diamonds = backfillRoughFromHistories(clean, remoteData.histories || []);
          }
          cachedInitialData = remoteData;
          lastInitialDataFetchTime = Date.now();
          if (remoteData.companies) setItem(STORAGE_KEYS.COMPANIES, remoteData.companies);
          if (remoteData.workers) setItem(STORAGE_KEYS.WORKERS, remoteData.workers);
          if (remoteData.diamonds) setItem(STORAGE_KEYS.DIAMONDS, remoteData.diamonds);
          if (remoteData.histories) setItem(STORAGE_KEYS.HISTORIES, remoteData.histories);
          try {
            window.dispatchEvent(new CustomEvent('divy_remote_sync', { detail: remoteData }));
          } catch (e) { }
        }
      })
      .catch((e) => {
        console.warn('[DIVY Sync] Silent background revalidation error:', e);
      });

    return { ...localData, _syncError: null };
  },

  // Reset demo data to clean empty state or default
  resetDataToDefault: async () => {
    localStorage.setItem(STORAGE_KEYS.COMPANIES, JSON.stringify(INITIAL_COMPANIES));
    localStorage.setItem(STORAGE_KEYS.WORKERS, JSON.stringify(INITIAL_WORKERS));
    localStorage.setItem(STORAGE_KEYS.DIAMONDS, JSON.stringify(INITIAL_DIAMONDS));
    localStorage.setItem(STORAGE_KEYS.HISTORIES, JSON.stringify(INITIAL_HISTORIES));
    cachedInitialData = null;
    lastInitialDataFetchTime = 0;
    return true;
  },

  // ==================== COMPANIES API ====================
  getCompanies: async () => {
    return getItem(STORAGE_KEYS.COMPANIES);
  },

  getCompanyById: async (id) => {
    const companies = getItem(STORAGE_KEYS.COMPANIES);
    return companies.find((c) => c.id === id) || null;
  },

  addCompany: async (companyData) => {
    const companies = getItem(STORAGE_KEYS.COMPANIES);
    const existing = companies.find(
      (c) => c.code && String(c.code).toUpperCase() === String(companyData.code || '').toUpperCase()
    );
    if (existing) return existing;

    const newCompany = {
      id: `comp-${Date.now()}`,
      status: 'ACTIVE',
      ...companyData,
    };

    let savedCompany = newCompany;
    if (isRemoteApiEnabled()) {
      const remoteCompany = await callGas('addCompany', newCompany, 'POST');
      if (remoteCompany && remoteCompany.id) {
        savedCompany = remoteCompany;
      }
    }

    const updatedCompanies = [
      savedCompany,
      ...companies.filter((c) => String(c.id) !== String(savedCompany.id))
    ];
    setItem(STORAGE_KEYS.COMPANIES, updatedCompanies);

    if (cachedInitialData) {
      cachedInitialData.companies = updatedCompanies;
    }

    return savedCompany;
  },

  updateCompany: async (id, companyData) => {
    const companies = getItem(STORAGE_KEYS.COMPANIES);
    const index = companies.findIndex((c) => String(c.id) === String(id));
    if (index === -1) throw new Error('Company not found');

    if (isRemoteApiEnabled()) {
      await callGas('updateCompany', { id, ...companyData }, 'POST');
    }

    companies[index] = { ...companies[index], ...companyData };
    setItem(STORAGE_KEYS.COMPANIES, companies);
    if (cachedInitialData) {
      cachedInitialData.companies = companies;
    }
    return companies[index];
  },

  deleteCompany: async (id) => {
    if (isRemoteApiEnabled()) {
      await callGas('deleteCompany', { id }, 'POST');
    }

    const companies = getItem(STORAGE_KEYS.COMPANIES);
    const updated = companies.filter((c) => String(c.id) !== String(id));
    setItem(STORAGE_KEYS.COMPANIES, updated);
    if (cachedInitialData) {
      cachedInitialData.companies = updated;
    }
    return { id, deleted: true };
  },

  // ==================== WORKERS API ====================
  getWorkers: async () => {
    return getItem(STORAGE_KEYS.WORKERS);
  },

  getWorkerById: async (id) => {
    const workers = getItem(STORAGE_KEYS.WORKERS);
    return workers.find((w) => w.id === id) || null;
  },

  addWorker: async (workerData) => {
    const workers = getItem(STORAGE_KEYS.WORKERS);
    const existing = workers.find(
      (w) => w.employeeId && String(w.employeeId).toUpperCase() === String(workerData.employeeId || '').toUpperCase()
    );
    if (existing) return existing;

    const newWorker = {
      id: `w-${Date.now()}`,
      status: 'ACTIVE',
      ...workerData,
    };

    let savedWorker = newWorker;
    if (isRemoteApiEnabled()) {
      const remoteWorker = await callGas('addWorker', newWorker, 'POST');
      if (remoteWorker && remoteWorker.id) {
        savedWorker = remoteWorker;
      }
    }

    const updatedWorkers = [
      savedWorker,
      ...workers.filter((w) => String(w.id) !== String(savedWorker.id))
    ];
    setItem(STORAGE_KEYS.WORKERS, updatedWorkers);

    if (cachedInitialData) {
      cachedInitialData.workers = updatedWorkers;
    }

    return savedWorker;
  },

  updateWorker: async (id, workerData) => {
    const workers = getItem(STORAGE_KEYS.WORKERS);
    const index = workers.findIndex((w) => String(w.id) === String(id));
    if (index === -1) throw new Error('Worker not found');

    if (isRemoteApiEnabled()) {
      await callGas('updateWorker', { id, ...workerData }, 'POST');
    }

    workers[index] = { ...workers[index], ...workerData };
    setItem(STORAGE_KEYS.WORKERS, workers);
    if (cachedInitialData) {
      cachedInitialData.workers = workers;
    }
    return workers[index];
  },

  deleteWorker: async (id) => {
    if (isRemoteApiEnabled()) {
      await callGas('deleteWorker', { id }, 'POST');
    }

    const workers = getItem(STORAGE_KEYS.WORKERS);
    const updated = workers.filter((w) => String(w.id) !== String(id));
    setItem(STORAGE_KEYS.WORKERS, updated);
    if (cachedInitialData) {
      cachedInitialData.workers = updated;
    }
    return { id, deleted: true };
  },

  // ==================== DIAMONDS API ====================
  getDiamonds: async () => {
    return getItem(STORAGE_KEYS.DIAMONDS);
  },

  getDiamondByBarcode: async (barcode) => {
    const cleanBarcode = barcode.trim().toLowerCase();
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    return diamonds.find((d) => (d.barcode || '').toLowerCase() === cleanBarcode) || null;
  },

  receiveDiamondsBatch: async ({ companyId, receivedDate, receivedBy, remarks, diamondsList, serialNo, batchTotalWeight }) => {
    if (!Array.isArray(diamondsList) || diamondsList.length === 0) {
      throw new Error('At least one diamond entry is required.');
    }

    const companies = getItem(STORAGE_KEYS.COMPANIES);
    const company = companies.find((c) => String(c.id) === String(companyId));
    if (!company) throw new Error('Invalid Company selected');

    const existingDiamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);
    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    const cleanSerial = serialNo ? String(serialNo).trim() : '';
    const cleanBatchWeight = batchTotalWeight ? parseFloat(batchTotalWeight) : null;
    const createdDiamonds = [];
    const createdHistories = [];
    const syncDiamondsList = [];

    const existingComboSet = new Set(
      existingDiamonds.map((d) =>
        `${String(d.barcode || '').trim().toUpperCase()}___${String(d.roughCutNo || '').trim().toUpperCase()}___${String(d.serialNo || '').trim().toUpperCase()}`
      )
    );

    const hasNumeric = (val) => val !== '' && val !== null && val !== undefined && !isNaN(parseFloat(val));

    for (let idx = 0; idx < diamondsList.length; idx++) {
      const item = diamondsList[idx];
      const barcodeClean = String(item.barcode || '').trim().toUpperCase();
      if (!barcodeClean) throw new Error(`Barcode is required for item #${idx + 1}`);

      const weightNum = parseFloat(item.weight);
      if (isNaN(weightNum) || weightNum <= 0) {
        throw new Error(`Valid positive Rough Weight is required for barcode ${barcodeClean}`);
      }

      const roughCutVal = item.roughCutNo ? String(item.roughCutNo).trim() : '';
      const roughCutClean = roughCutVal.toUpperCase();
      const itemSerial = item.serialNo !== undefined && item.serialNo !== null && String(item.serialNo).trim() !== ''
        ? String(item.serialNo).trim()
        : cleanSerial;
      const itemSerialClean = itemSerial.toUpperCase();
      const comboKey = `${barcodeClean}___${roughCutClean}___${itemSerialClean}`;

      if (existingComboSet.has(comboKey)) {
        throw new Error(
          `Diamond with Barcode "${barcodeClean}"${roughCutVal ? `, Rough/Cut #${roughCutVal}` : ''}${itemSerial ? `, Sr #${itemSerial}` : ''} already exists in the system!`
        );
      }
      existingComboSet.add(comboKey);

      const shapeVal = item.shape ? String(item.shape).trim() : '';
      const generatedId = item.id ? String(item.id).trim() : `dia-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`;
      const parsedTW = hasNumeric(item.targetWeight) ? parseFloat(item.targetWeight) : null;
      const parsedAW = hasNumeric(item.actualWeight) ? parseFloat(item.actualWeight) : null;
      const cleanColor = (item.color || item.diamondColor) ? String(item.color || item.diamondColor).trim().toUpperCase() : '';

      const newDiamond = {
        id: generatedId,
        serialNo: itemSerial,
        batchTotalWeight: cleanBatchWeight,
        barcode: barcodeClean,
        roughCutNo: roughCutVal,
        companyId: company.id,
        companyCode: company.code,
        companyName: company.name,
        shape: shapeVal,
        size: shapeVal || item.size || '-',
        weight: weightNum,
        scaleWeight: item.scaleWeight ? parseFloat(item.scaleWeight) : weightNum,
        targetWeight: parsedTW,
        actualWeight: parsedAW,
        perotick: item.perotick ? String(item.perotick).trim().toUpperCase() : '',
        color: cleanColor,
        diamondColor: cleanColor,
        receivedDate: receivedDate || isoDate,
        receivedBy: receivedBy || 'Supervisor',
        assignedWorkerId: null,
        assignedWorkerName: null,
        assignedDate: null,
        status: 'RECEIVED',
        completedDate: null,
        completedBy: null,
        depositedDate: null,
        verifiedDate: null,
        verifiedBy: null,
        remarks: item.remarks || remarks || 'Received in batch'
      };

      createdDiamonds.push(newDiamond);
      syncDiamondsList.push({
        id: generatedId,
        barcode: barcodeClean,
        roughCutNo: roughCutVal,
        serialNo: itemSerial,
        shape: shapeVal,
        size: shapeVal || item.size || '-',
        weight: weightNum,
        scaleWeight: newDiamond.scaleWeight,
        targetWeight: parsedTW !== null ? parsedTW : '',
        actualWeight: parsedAW !== null ? parsedAW : '',
        perotick: newDiamond.perotick,
        color: cleanColor,
        remarks: item.remarks || ''
      });

      const serialLog = itemSerial ? `Sr: #${itemSerial}, ` : '';
      const batchLog = cleanBatchWeight ? `Batch Wt: ${cleanBatchWeight} ct, ` : '';
      const weightLog = `${serialLog}${batchLog}Kacha Wt: ${newDiamond.weight} ct` +
        (newDiamond.targetWeight !== null ? `, Target Wt: ${newDiamond.targetWeight} ct` : '') +
        (newDiamond.perotick ? `, Perotick: ${newDiamond.perotick}` : '') +
        (newDiamond.color ? `, Colour: ${newDiamond.color}` : '') +
        (roughCutVal ? `, Rough No: ${roughCutVal}` : '') +
        (shapeVal ? `, Shape: ${shapeVal}` : '');

      createdHistories.push({
        id: `hist-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
        diamondId: newDiamond.id,
        barcode: newDiamond.barcode,
        action: 'Diamond Received',
        performedBy: receivedBy || 'Supervisor',
        date: dateStr,
        time: timeStr,
        remarks: `Received from ${company.name}. ${weightLog}${item.remarks ? ` [${item.remarks}]` : ''}`
      });
    }

    if (isRemoteApiEnabled()) {
      await callGas('receiveDiamondsBatch', {
        companyId,
        receivedDate: receivedDate || isoDate,
        receivedBy,
        remarks,
        diamondsList: syncDiamondsList,
        serialNo: cleanSerial,
        batchTotalWeight: cleanBatchWeight
      }, 'POST');
    }

    const updatedDiamonds = [...createdDiamonds.slice().reverse(), ...existingDiamonds];
    const updatedHistories = [...createdHistories.slice().reverse(), ...histories];

    setItem(STORAGE_KEYS.DIAMONDS, updatedDiamonds);
    setItem(STORAGE_KEYS.HISTORIES, updatedHistories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = updatedDiamonds;
      cachedInitialData.histories = updatedHistories;
    }

    return createdDiamonds;
  },

  updateDiamond: async (diamondData) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);
    const companies = getItem(STORAGE_KEYS.COMPANIES);
    const { dateStr, timeStr } = getFormattedCurrentTime();

    const id = diamondData.id;
    const originalBarcode = diamondData.originalBarcode
      ? String(diamondData.originalBarcode).trim().toUpperCase()
      : (diamondData.barcode ? String(diamondData.barcode).trim().toUpperCase() : '');
    const newBarcode = diamondData.barcode ? String(diamondData.barcode).trim().toUpperCase() : originalBarcode;

    let index = -1;
    if (id) {
      index = diamonds.findIndex((d) => String(d.id) === String(id));
    } else if (originalBarcode) {
      index = diamonds.findIndex((d) => String(d.barcode).toUpperCase() === originalBarcode);
    }
    if (index === -1) throw new Error('Diamond record not found');

    const target = diamonds[index];

    const nextRoughCut = diamondData.roughCutNo !== undefined
      ? String(diamondData.roughCutNo).trim().toUpperCase()
      : String(target.roughCutNo || '').trim().toUpperCase();
    const nextSerial = diamondData.serialNo !== undefined
      ? String(diamondData.serialNo).trim().toUpperCase()
      : String(target.serialNo || '').trim().toUpperCase();

    const duplicate = diamonds.some(
      (d) =>
        String(d.id) !== String(target.id) &&
        String(d.barcode || '').trim().toUpperCase() === newBarcode &&
        String(d.roughCutNo || '').trim().toUpperCase() === nextRoughCut &&
        String(d.serialNo || '').trim().toUpperCase() === nextSerial
    );
    if (duplicate) {
      throw new Error(
        `Diamond with Barcode "${newBarcode}"${nextRoughCut ? `, Rough/Cut #${nextRoughCut}` : ''}${nextSerial ? `, Sr #${nextSerial}` : ''} already exists! Edit prevented.`
      );
    }

    const hasNumericValue = (val) => val !== '' && val !== null && val !== undefined && !isNaN(parseFloat(val));

    let compDetails = {};
    if (diamondData.companyId && diamondData.companyId !== target.companyId) {
      const comp = companies.find((c) => c.id === diamondData.companyId);
      if (comp) {
        compDetails = {
          companyId: comp.id,
          companyCode: comp.code,
          companyName: comp.name
        };
      }
    }

    const updated = {
      ...target,
      ...compDetails,
      ...(newBarcode ? { barcode: newBarcode } : {}),
      ...(diamondData.roughCutNo !== undefined ? { roughCutNo: String(diamondData.roughCutNo).trim() } : {}),
      ...(diamondData.serialNo !== undefined ? { serialNo: String(diamondData.serialNo).trim() } : {}),
      ...(diamondData.shape !== undefined ? { shape: String(diamondData.shape).trim(), size: String(diamondData.shape).trim() } : {}),
      ...(diamondData.weight !== undefined ? { weight: parseFloat(diamondData.weight) || 0 } : {}),
      ...(diamondData.targetWeight !== undefined ? { targetWeight: hasNumericValue(diamondData.targetWeight) ? parseFloat(diamondData.targetWeight) : null } : {}),
      ...(diamondData.actualWeight !== undefined ? { actualWeight: hasNumericValue(diamondData.actualWeight) ? parseFloat(diamondData.actualWeight) : null } : {}),
      ...(diamondData.perotick !== undefined ? { perotick: String(diamondData.perotick).trim().toUpperCase() } : {}),
      ...(diamondData.color !== undefined ? { color: String(diamondData.color).trim().toUpperCase(), diamondColor: String(diamondData.color).trim().toUpperCase() } : {}),
      ...(diamondData.diamondColor !== undefined && diamondData.color === undefined ? { color: String(diamondData.diamondColor).trim().toUpperCase(), diamondColor: String(diamondData.diamondColor).trim().toUpperCase() } : {}),
      ...(diamondData.remarks !== undefined ? { remarks: diamondData.remarks } : {}),
      ...(diamondData.status !== undefined ? { status: diamondData.status } : {})
    };

    if (isRemoteApiEnabled()) {
      await callGas('updateDiamond', { ...diamondData, originalBarcode, barcode: newBarcode }, 'POST');
    }

    const sameBarcodeCountBeforeEdit = originalBarcode
      ? diamonds.filter((d) => String(d.barcode || '').trim().toUpperCase() === originalBarcode).length
      : 0;

    diamonds[index] = updated;

    // If barcode was changed, update barcode reference ONLY in past histories belonging to this diamond (no copying)
    if (originalBarcode && newBarcode && originalBarcode !== newBarcode) {
      histories.forEach((h) => {
        const hDId = h.diamondId ? String(h.diamondId) : '';
        if (hDId) {
          if (hDId === String(target.id)) {
            h.barcode = newBarcode;
          }
        } else if (sameBarcodeCountBeforeEdit <= 1 && h.barcode && String(h.barcode).toUpperCase() === originalBarcode) {
          h.barcode = newBarcode;
        }
      });
    }

    const barcodeNote =
      originalBarcode && newBarcode && originalBarcode !== newBarcode
        ? `Barcode corrected: ${originalBarcode} -> ${newBarcode}. `
        : '';

    const companyNote =
      compDetails.companyName && compDetails.companyName !== target.companyName
        ? `Company changed: ${target.companyName || '-'} -> ${compDetails.companyName}. `
        : '';

    histories.unshift({
      id: `hist-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      diamondId: target.id,
      barcode: updated.barcode,
      action: 'Record Details Updated',
      performedBy: diamondData.updatedBy || 'Admin Manager',
      date: dateStr,
      time: timeStr,
      remarks: `${barcodeNote}${companyNote}Diamond specs corrected: ${diamondData.editReason || 'Typo correction'}`
    });

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);
    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return updated;
  },

  assignDiamond: async ({ diamondId, barcode, workerId, assignedBy }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const workers = getItem(STORAGE_KEYS.WORKERS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const diamond = findDiamondByIdOrBarcode(diamonds, diamondId, barcode);
    if (!diamond) throw new Error('Diamond not found');

    const worker = workers.find((w) => String(w.id) === String(workerId));
    if (!worker) throw new Error('Worker not found');

    const curStatus = String(diamond.status || '').trim().toUpperCase();
    if (curStatus !== 'RECEIVED' && curStatus !== 'REWORK') {
      throw new Error(`Diamond ${diamond.barcode} is already ${curStatus || 'PROCESSED'} and cannot be assigned again.`);
    }

    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    if (isRemoteApiEnabled()) {
      await callGas('assignDiamond', {
        diamondId: diamond.id,
        barcode: diamond.barcode,
        roughCutNo: diamond.roughCutNo,
        serialNo: diamond.serialNo,
        workerId: worker.id,
        assignedBy
      }, 'POST');
    }

    diamond.assignedWorkerId = worker.id;
    diamond.assignedWorkerName = worker.name;
    diamond.assignedDate = isoDate;
    diamond.status = 'ASSIGNED';

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);

    histories.unshift({
      id: `hist-${Date.now()}`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: `Assigned to ${worker.name}`,
      performedBy: assignedBy || 'Supervisor',
      date: dateStr,
      time: timeStr,
      remarks: `Assigned for ${worker.department} work`
    });

    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return diamond;
  },

  assignDiamondsBatch: async ({ diamondIds, barcodes, workerId, assignedBy }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const workers = getItem(STORAGE_KEYS.WORKERS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const worker = workers.find((w) => String(w.id) === String(workerId));
    if (!worker) throw new Error('Worker not found');

    const idSet = new Set((diamondIds || []).map(String));
    const cleanBarcodes = (barcodes || []).map((b) => String(b).trim().toUpperCase());
    const barcodeSet = new Set(cleanBarcodes);

    if (idSet.size === 0 && cleanBarcodes.length === 0) {
      throw new Error('No diamonds selected for assignment');
    }

    const targetDiamonds = diamonds.filter((diamond) =>
      idSet.size > 0
        ? idSet.has(String(diamond.id))
        : barcodeSet.has(String(diamond.barcode || '').trim().toUpperCase())
    );

    if (targetDiamonds.length === 0) {
      throw new Error('Selected diamonds were not found');
    }

    const nonAssignable = targetDiamonds.find((d) => {
      const st = String(d.status || '').trim().toUpperCase();
      return st !== 'RECEIVED' && st !== 'REWORK';
    });
    if (nonAssignable) {
      const st = String(nonAssignable.status || '').trim().toUpperCase();
      throw new Error(`Diamond ${nonAssignable.barcode} is already ${st || 'PROCESSED'} and cannot be assigned again.`);
    }

    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    if (isRemoteApiEnabled()) {
      await callGas('assignDiamondsBatch', {
        diamondIds: targetDiamonds.map((d) => d.id),
        barcodes: targetDiamonds.map((d) => d.barcode),
        diamondItems: targetDiamonds.map((d) => ({
          id: d.id,
          barcode: d.barcode,
          roughCutNo: d.roughCutNo || '',
          serialNo: d.serialNo || ''
        })),
        workerId: worker.id,
        assignedBy
      }, 'POST');
    }

    const assignedList = [];
    targetDiamonds.forEach((diamond, idx) => {
      diamond.assignedWorkerId = worker.id;
      diamond.assignedWorkerName = worker.name;
      diamond.assignedDate = isoDate;
      diamond.status = 'ASSIGNED';
      assignedList.push(diamond);

      histories.unshift({
        id: `hist-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
        diamondId: diamond.id,
        barcode: diamond.barcode,
        action: `Assigned to ${worker.name}`,
        performedBy: assignedBy || 'Supervisor',
        date: dateStr,
        time: timeStr,
        remarks: `Assigned for ${worker.department} work`
      });
    });

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);
    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return {
      assignedCount: assignedList.length,
      workerName: worker.name,
      diamonds: assignedList
    };
  },

  startWork: async ({ diamondId, barcode, workerId }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const diamond = findDiamondByIdOrBarcode(diamonds, diamondId, barcode);
    if (!diamond) throw new Error('Diamond not found');

    if (isRemoteApiEnabled()) {
      await callGas('startWork', {
        diamondId: diamond.id,
        barcode: diamond.barcode,
        roughCutNo: diamond.roughCutNo,
        serialNo: diamond.serialNo,
        workerId
      }, 'POST');
    }

    const { dateStr, timeStr } = getFormattedCurrentTime();

    diamond.status = 'IN PROGRESS';
    setItem(STORAGE_KEYS.DIAMONDS, diamonds);

    histories.unshift({
      id: `hist-${Date.now()}`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: 'Work Started',
      performedBy: diamond.assignedWorkerName || 'Worker',
      date: dateStr,
      time: timeStr,
      remarks: 'Production work in progress'
    });

    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return diamond;
  },

  markWorkCompleted: async ({ diamondId, barcode, workerName }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const diamond = findDiamondByIdOrBarcode(diamonds, diamondId, barcode);
    if (!diamond) throw new Error('Diamond not found');

    if (isRemoteApiEnabled()) {
      await callGas('markWorkCompleted', {
        diamondId: diamond.id,
        barcode: diamond.barcode,
        roughCutNo: diamond.roughCutNo,
        serialNo: diamond.serialNo,
        workerName
      }, 'POST');
    }

    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    diamond.status = 'WORK COMPLETED';
    diamond.completedDate = isoDate;
    diamond.completedBy = workerName || diamond.assignedWorkerName || 'Worker';

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);

    histories.unshift({
      id: `hist-${Date.now()}`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: 'Work Completed',
      performedBy: diamond.completedBy,
      date: dateStr,
      time: timeStr,
      remarks: 'Artisan finished processing, ready for deposit'
    });

    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return diamond;
  },

  depositDiamond: async ({ diamondId, barcode, workerName }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const diamond = findDiamondByIdOrBarcode(diamonds, diamondId, barcode);
    if (!diamond) throw new Error('Diamond not found');

    if (isRemoteApiEnabled()) {
      await callGas('depositDiamond', {
        diamondId: diamond.id,
        barcode: diamond.barcode,
        roughCutNo: diamond.roughCutNo,
        serialNo: diamond.serialNo,
        workerName
      }, 'POST');
    }

    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    diamond.status = 'DEPOSITED';
    diamond.depositedDate = isoDate;

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);

    histories.unshift({
      id: `hist-${Date.now()}`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: 'Diamond Deposited',
      performedBy: workerName || diamond.assignedWorkerName || 'Worker',
      date: dateStr,
      time: timeStr,
      remarks: 'Returned to safe for barcode & weight verification'
    });

    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return diamond;
  },

  verifyDiamond: async ({ diamondId, barcode, targetWeight, actualWeight, isApproved, verifiedBy, remarks }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const diamond = findDiamondByIdOrBarcode(diamonds, diamondId, barcode);
    if (!diamond) throw new Error('Diamond not found');

    const parsedActual = parseFloat(actualWeight);
    if (isNaN(parsedActual) || parsedActual <= 0) {
      throw new Error('Valid positive Actual Weight is required for verification.');
    }

    let resolvedTargetWeight = diamond.targetWeight;
    if (targetWeight !== undefined && targetWeight !== null && targetWeight !== '') {
      const parsedTarget = parseFloat(targetWeight);
      if (!isNaN(parsedTarget) && parsedTarget > 0) {
        resolvedTargetWeight = parsedTarget;
      }
    }

    if (isRemoteApiEnabled()) {
      await callGas('verifyDiamond', {
        diamondId: diamond.id,
        barcode: diamond.barcode,
        roughCutNo: diamond.roughCutNo,
        serialNo: diamond.serialNo,
        targetWeight: resolvedTargetWeight,
        actualWeight: parsedActual,
        isApproved,
        verifiedBy,
        remarks
      }, 'POST');
    }

    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    if (resolvedTargetWeight !== diamond.targetWeight) {
      diamond.targetWeight = resolvedTargetWeight;
    }
    diamond.actualWeight = parsedActual;
    diamond.verifiedDate = isoDate;
    diamond.verifiedBy = verifiedBy || 'QC Supervisor';
    diamond.status = isApproved ? 'COMPLETED' : 'REWORK';

    if (remarks) {
      diamond.remarks = remarks;
    }

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);

    histories.unshift({
      id: `hist-${Date.now()}-v1`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: isApproved ? 'Barcode & Weight Verified' : 'QC Verification Failed (Rework)',
      performedBy: verifiedBy || 'QC Supervisor',
      date: dateStr,
      time: timeStr,
      remarks: `Orig Weight: ${diamond.weight} ct${diamond.targetWeight !== null && diamond.targetWeight !== undefined ? `, Target: ${diamond.targetWeight} ct` : ''}, Actual: ${parsedActual} ct. Diff: ${(diamond.weight - parsedActual).toFixed(3)} ct.`
    });

    histories.unshift({
      id: `hist-${Date.now()}-v2`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: `Status changed to ${diamond.status}`,
      performedBy: verifiedBy || 'QC Supervisor',
      date: dateStr,
      time: timeStr,
      remarks: isApproved ? 'Approved & marked COMPLETED' : 'Flagged for REWORK'
    });

    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return diamond;
  },

  returnUnworkableDiamond: async ({ diamondId, barcode, returnedBy, remarks }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const histories = getItem(STORAGE_KEYS.HISTORIES);

    const diamond = findDiamondByIdOrBarcode(diamonds, diamondId, barcode);
    if (!diamond) throw new Error('Diamond not found');

    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();
    const effectiveRemarks = (remarks || '').trim() || 'Returned unworked (Worker unable to work)';

    if (isRemoteApiEnabled()) {
      await callGas('returnUnworkableDiamond', {
        diamondId: diamond.id,
        barcode: diamond.barcode,
        roughCutNo: diamond.roughCutNo,
        serialNo: diamond.serialNo,
        returnedBy: returnedBy || 'QC Supervisor',
        remarks: effectiveRemarks
      }, 'POST');
    }

    diamond.actualWeight = null;
    diamond.verifiedDate = isoDate;
    diamond.verifiedBy = returnedBy || 'QC Supervisor';
    diamond.status = 'WORKER RETURN';
    diamond.remarks = effectiveRemarks;

    setItem(STORAGE_KEYS.DIAMONDS, diamonds);

    histories.unshift({
      id: `hist-${Date.now()}-wret`,
      diamondId: diamond.id,
      barcode: diamond.barcode,
      action: 'Returned (Unable to Work)',
      performedBy: returnedBy || 'QC Supervisor',
      date: dateStr,
      time: timeStr,
      remarks: effectiveRemarks
    });

    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
    }

    return diamond;
  },

  generateSynthesizedHistory: (diamond) => {
    if (!diamond) return [];
    const events = [];

    if (diamond.receivedDate) {
      events.push({
        id: `synth-rec-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Diamond Received',
        performedBy: diamond.receivedBy || 'Admin Supervisor',
        date: diamond.receivedDate,
        time: '09:00 AM',
        remarks: `Received from ${diamond.companyName || 'Client Company'}. Weight: ${diamond.weight} ct`
      });
    }

    if (diamond.assignedWorkerName || diamond.assignedDate) {
      events.push({
        id: `synth-asg-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: `Assigned to ${diamond.assignedWorkerName || 'Worker'}`,
        performedBy: 'Supervisor',
        date: diamond.assignedDate || diamond.receivedDate,
        time: '10:00 AM',
        remarks: 'Assigned for diamond processing work'
      });
    }

    if (['IN PROGRESS', 'WORK COMPLETED', 'DEPOSITED', 'VERIFIED', 'COMPLETED', 'RETURNED'].includes(diamond.status)) {
      events.push({
        id: `synth-prog-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Work Started',
        performedBy: diamond.assignedWorkerName || 'Worker',
        date: diamond.assignedDate || diamond.receivedDate,
        time: '11:00 AM',
        remarks: 'Artisan processing work started'
      });
    }

    if (['WORK COMPLETED', 'DEPOSITED', 'VERIFIED', 'COMPLETED', 'RETURNED'].includes(diamond.status)) {
      events.push({
        id: `synth-comp-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Work Completed',
        performedBy: diamond.completedBy || diamond.assignedWorkerName || 'Worker',
        date: diamond.completedDate || diamond.assignedDate || diamond.receivedDate,
        time: '04:00 PM',
        remarks: 'Artisan finished processing, diamond ready for safe deposit'
      });
    }

    if (['DEPOSITED', 'VERIFIED', 'COMPLETED', 'RETURNED'].includes(diamond.status)) {
      events.push({
        id: `synth-dep-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Diamond Deposited',
        performedBy: diamond.assignedWorkerName || 'Worker',
        date: diamond.depositedDate || diamond.completedDate || diamond.receivedDate,
        time: '05:00 PM',
        remarks: 'Returned to safe vault for verification'
      });
    }

    if (['VERIFIED', 'COMPLETED', 'RETURNED'].includes(diamond.status)) {
      events.push({
        id: `synth-ver-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Barcode & Weight Verified',
        performedBy: diamond.verifiedBy || 'QC Supervisor',
        date: diamond.verifiedDate || diamond.completedDate || diamond.receivedDate,
        time: '05:30 PM',
        remarks: `Weight verified: ${diamond.actualWeight || diamond.weight} ct`
      });
    }

    if (diamond.status === 'RETURNED') {
      events.push({
        id: `synth-ret-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Submitted to Company',
        performedBy: diamond.receiverName || 'Dispatch Supervisor',
        date: diamond.dispatchedDate || diamond.verifiedDate || diamond.receivedDate,
        time: '06:00 PM',
        remarks: `Returned to ${diamond.companyName || 'Company'}${diamond.challanNo ? ` under Challan #${diamond.challanNo}` : ''}`
      });
    }

    if (diamond.status === 'WORKER RETURN') {
      events.push({
        id: `synth-wret-${diamond.id || diamond.barcode}`,
        diamondId: diamond.id || '',
        barcode: diamond.barcode,
        action: 'Returned (Unable to Work)',
        performedBy: diamond.verifiedBy || 'QC Supervisor',
        date: diamond.verifiedDate || diamond.receivedDate,
        time: '06:00 PM',
        remarks: diamond.remarks || 'Returned unworked (Worker unable to work)'
      });
    }

    return events;
  },

  getLocalHistory: (diamondIdOrBarcode, diamondObj = null) => {
    const sanitizeHistoryItem = (h) => {
      if (!h) return h;
      let cleanTime = h.time;
      if (!cleanTime || String(cleanTime).includes('1899') || String(cleanTime).includes('1900')) {
        const match = String(h.id || '').match(/\d{12,13}/);
        if (match) {
          try {
            const dt = new Date(parseInt(match[0], 10));
            if (!isNaN(dt.getTime())) {
              cleanTime = dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
            }
          } catch (e) { }
        }
      }
      return { ...h, time: cleanTime };
    };

    const toUtcDayMs = (dateVal) => {
      if (!dateVal) return null;
      const s = String(dateVal).trim();
      const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (isoMatch) {
        return Date.UTC(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10) - 1, parseInt(isoMatch[3], 10));
      }
      const dt = new Date(s);
      return !isNaN(dt.getTime()) ? Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) : null;
    };

    const filterHistoriesForDiamond = (historiesList, diamondsList, targetDiamond, cleanQueryStr) => {
      const targetId = String(targetDiamond?.id || '').trim().toLowerCase();
      const targetBarcode = String(targetDiamond?.barcode || '').trim().toLowerCase();

      let windowStartMs = null;
      let windowEndMs = null;
      let hasDuplicateBarcode = false;

      if (targetDiamond && targetBarcode) {
        const sameBarcodeStones = diamondsList
          .filter((d) => String(d.barcode || '').trim().toLowerCase() === targetBarcode)
          .sort((a, b) => {
            const da = toUtcDayMs(a.receivedDate) || 0;
            const db = toUtcDayMs(b.receivedDate) || 0;
            if (da !== db) return da - db;
            return String(a.id || '').localeCompare(String(b.id || ''));
          });

        if (sameBarcodeStones.length > 1) {
          hasDuplicateBarcode = true;
          windowStartMs = toUtcDayMs(targetDiamond.receivedDate);
          const idx = sameBarcodeStones.findIndex((d) => String(d.id || '').trim().toLowerCase() === targetId);
          if (idx !== -1 && idx + 1 < sameBarcodeStones.length) {
            windowEndMs = toUtcDayMs(sameBarcodeStones[idx + 1].receivedDate);
          }
        }
      }

      return historiesList
        .filter((h) => {
          const hDiamondId = String(h.diamondId || '').trim().toLowerCase();
          const hBarcode = String(h.barcode || '').trim().toLowerCase();

          // If target diamond ID is known and history row specifies a diamondId, require strict ID match
          if (targetId && hDiamondId) {
            return hDiamondId === targetId;
          }

          if (targetId && targetBarcode) {
            if (hBarcode !== targetBarcode) return false;
            // Legacy history row with blank diamondId: scope by this diamond's lifecycle date window when duplicates exist
            if (hasDuplicateBarcode) {
              const hDayMs = toUtcDayMs(h.date);
              if (hDayMs !== null) {
                if (windowStartMs !== null && hDayMs < windowStartMs) return false;
                if (windowEndMs !== null && windowEndMs > (windowStartMs || 0) && hDayMs >= windowEndMs) return false;
              }
            }
            return true;
          }

          return Boolean(cleanQueryStr && (hDiamondId === cleanQueryStr || hBarcode === cleanQueryStr));
        })
        .map(sanitizeHistoryItem)
        .sort((a, b) => new Date(a.date + ' ' + (a.time || '')) - new Date(b.date + ' ' + (b.time || '')));
    };

    const histories = getItem(STORAGE_KEYS.HISTORIES);
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const cleanQuery = String(diamondIdOrBarcode || '').trim().toLowerCase();

    const diamond = diamondObj || diamonds.find((d) => String(d.id || '').toLowerCase() === cleanQuery)
      || diamonds.find((d) => String(d.barcode || '').trim().toLowerCase() === cleanQuery);

    const localMatches = filterHistoriesForDiamond(histories, diamonds, diamond, cleanQuery);

    if (localMatches.length > 0) {
      return localMatches;
    }

    if (diamond) {
      return apiService.generateSynthesizedHistory(diamond);
    }

    return [];
  },

  getDiamondHistory: async (diamondIdOrBarcode, diamondObj = null) => {
    // 1. Immediately get local or synthesized history (0ms)
    const immediate = apiService.getLocalHistory(diamondIdOrBarcode, diamondObj);

    // 2. If remote API is not configured or disabled, return immediate
    if (!isRemoteApiEnabled()) {
      return immediate;
    }

    // 3. Quick bounded remote fetch (never hangs)
    try {
      const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
      const cleanQuery = String(diamondIdOrBarcode || '').trim().toLowerCase();
      const targetDiamond = diamondObj || diamonds.find((d) => String(d.id || '').toLowerCase() === cleanQuery)
        || diamonds.find((d) => String(d.barcode || '').trim().toLowerCase() === cleanQuery);

      const remotePayload = targetDiamond
        ? {
            diamondIdOrBarcode: targetDiamond.id || diamondIdOrBarcode,
            diamondId: targetDiamond.id || '',
            barcode: targetDiamond.barcode || '',
            receivedDate: targetDiamond.receivedDate || ''
          }
        : { diamondIdOrBarcode };

      const remoteData = await callGas('getHistory', remotePayload, 'POST');
      if (Array.isArray(remoteData) && remoteData.length > 0) {
        const sanitizeHistoryItem = (h) => {
          if (!h) return h;
          let cleanTime = h.time;
          if (!cleanTime || String(cleanTime).includes('1899') || String(cleanTime).includes('1900')) {
            const match = String(h.id || '').match(/\d{12,13}/);
            if (match) {
              try {
                const dt = new Date(parseInt(match[0], 10));
                if (!isNaN(dt.getTime())) {
                  cleanTime = dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
                }
              } catch (e) { }
            }
          }
          return { ...h, time: cleanTime };
        };

        const sanitizedRemote = remoteData.map(sanitizeHistoryItem);
        const existing = getItem(STORAGE_KEYS.HISTORIES);
        const existingIds = new Set(existing.map((h) => h.id));
        sanitizedRemote.forEach((rh) => {
          if (!existingIds.has(rh.id)) existing.push(rh);
        });
        setItem(STORAGE_KEYS.HISTORIES, existing);

        // Re-run per-diamond isolation filter against the updated local store
        return apiService.getLocalHistory(targetDiamond?.id || diamondIdOrBarcode, targetDiamond);
      }
    } catch (e) {
      console.warn('[DIVY Sync] Remote history quick-fetch notice:', e.message);
    }

    return immediate;
  },

  // ==================== COMPANY SUBMISSION & DISPATCH API ====================
  getDispatches: async () => {
    return getItem(STORAGE_KEYS.DISPATCHES) || [];
  },

  submitDiamondsToCompany: async ({ companyId, diamondIds, barcodes, challanNo, dispatchDate, receiverName, remarks, dispatchedBy }) => {
    const diamonds = getItem(STORAGE_KEYS.DIAMONDS);
    const companies = getItem(STORAGE_KEYS.COMPANIES);
    const histories = getItem(STORAGE_KEYS.HISTORIES);
    const dispatches = getItem(STORAGE_KEYS.DISPATCHES) || [];
    const { dateStr, timeStr, isoDate } = getFormattedCurrentTime();

    const idSet = new Set((diamondIds || []).map(String));
    const barcodeSet = new Set((barcodes || []).map((b) => String(b).trim().toUpperCase()));
    const targetDiamonds = diamonds.filter((d) =>
      idSet.size > 0 ? idSet.has(String(d.id)) : barcodeSet.has(String(d.barcode || '').trim().toUpperCase())
    );

    if (targetDiamonds.length === 0) {
      throw new Error('No valid diamonds selected for company submission');
    }

    const companyIds = new Set(targetDiamonds.map((d) => String(d.companyId || '')));
    if (companyIds.size > 1) {
      throw new Error('Please select diamonds from only one company per Delivery Challan.');
    }

    const invalidStatus = targetDiamonds.find((d) => ['RETURNED', 'WORKER RETURN'].includes(d.status));
    if (invalidStatus) {
      throw new Error(`Diamond ${invalidStatus.barcode} is already ${invalidStatus.status} and cannot be submitted again.`);
    }

    const resolvedCompanyId = companyId || targetDiamonds[0]?.companyId;
    const company = companies.find((c) => String(c.id) === String(resolvedCompanyId));
    const effectiveDispatchDate = dispatchDate || isoDate;
    const effectiveChallanNo = (challanNo || '').trim() || `DC-${company?.code || 'DIVY'}-${Date.now().toString().slice(-6)}`;
    const effectiveDispatchedBy = dispatchedBy || 'Dispatch Supervisor';
    const effectiveReceiver = (receiverName || '').trim() || (company?.contactPerson || 'Authorized Representative');

    let totalOrigWeight = 0;
    let totalActWeight = 0;
    const snapshots = [];

    targetDiamonds.forEach((d) => {
      const origW = parseFloat(d.weight) || 0;
      const actW = d.actualWeight !== null && d.actualWeight !== undefined && d.actualWeight !== ''
        ? (parseFloat(d.actualWeight) || 0)
        : origW;
      totalOrigWeight += origW;
      totalActWeight += actW;

      snapshots.push({
        id: d.id,
        barcode: d.barcode,
        serialNo: d.serialNo || '',
        roughCutNo: d.roughCutNo || '',
        shape: d.shape || d.size || '-',
        size: d.size,
        weight: origW,
        actualWeight: actW,
        workerName: d.assignedWorkerName || '-'
      });
    });

    const newDispatch = {
      id: `disp-${Date.now()}`,
      challanNo: effectiveChallanNo,
      companyId: company?.id || targetDiamonds[0]?.companyId,
      companyCode: company?.code || targetDiamonds[0]?.companyCode,
      companyName: company?.name || targetDiamonds[0]?.companyName,
      dispatchDate: effectiveDispatchDate,
      dispatchTime: timeStr,
      diamondsCount: targetDiamonds.length,
      totalOriginalWeight: parseFloat(totalOrigWeight.toFixed(3)),
      totalActualWeight: parseFloat(totalActWeight.toFixed(3)),
      receiverName: effectiveReceiver,
      dispatchedBy: effectiveDispatchedBy,
      remarks: remarks || '',
      barcodes: targetDiamonds.map((d) => d.barcode),
      diamondIds: targetDiamonds.map((d) => d.id),
      diamondItems: targetDiamonds.map((d) => ({
        id: d.id,
        barcode: d.barcode,
        roughCutNo: d.roughCutNo || '',
        serialNo: d.serialNo || ''
      })),
      diamonds: snapshots
    };

    if (isRemoteApiEnabled()) {
      await callGas('submitDiamondsToCompany', newDispatch, 'POST');
    }

    targetDiamonds.forEach((d, idx) => {
      d.status = 'RETURNED';
      d.dispatchedDate = effectiveDispatchDate;
      d.challanNo = effectiveChallanNo;
      d.receiverName = effectiveReceiver;
      d.dispatchRemarks = remarks || '';

      histories.unshift({
        id: `hist-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
        diamondId: d.id,
        barcode: d.barcode,
        action: 'Submitted to Company',
        performedBy: effectiveDispatchedBy,
        date: dateStr,
        time: timeStr,
        remarks: `Returned to ${company?.name || d.companyName || 'Company'} under Challan #${effectiveChallanNo}. Receiver: ${effectiveReceiver}`
      });
    });

    dispatches.unshift(newDispatch);
    setItem(STORAGE_KEYS.DISPATCHES, dispatches);
    setItem(STORAGE_KEYS.DIAMONDS, diamonds);
    setItem(STORAGE_KEYS.HISTORIES, histories);

    if (cachedInitialData) {
      cachedInitialData.diamonds = diamonds;
      cachedInitialData.histories = histories;
      cachedInitialData.dispatches = dispatches;
    }

    return newDispatch;
  },

  // ==================== USER MANAGEMENT & AUTH ====================
  clearAuthTokens: () => {
    clearAuthTokens();
  },

  loginUser: async (username, password) => {
    if (isRemoteApiEnabled()) {
      try {
        const res = await callGas('loginUser', { username, password }, 'POST');
        if (res && res.success && res.sessionToken) {
          try {
            localStorage.setItem(TOKEN_STORAGE_KEY, res.sessionToken);
          } catch {
            // Ignore storage errors
          }
        }
        return res;
      } catch (err) {
        throw new Error(err.message || 'Login failed');
      }
    }
    return { success: false, message: 'Database connection required for authentication.' };
  },

  getUsers: async () => {
    if (isRemoteApiEnabled()) {
      try {
        const users = await callGas('getUsers', null, 'POST');
        return Array.isArray(users) ? users : [];
      } catch (err) {
        console.warn('[DIVY Auth] Failed to fetch users from database:', err);
      }
    }
    return [];
  },

  createUser: async (userData) => {
    if (isRemoteApiEnabled()) {
      return await callGas('createUser', userData, 'POST');
    }
    throw new Error('Database connection required to create users.');
  },

  changeUserPassword: async (username, newPassword) => {
    if (isRemoteApiEnabled()) {
      return await callGas('changeUserPassword', { username, newPassword }, 'POST');
    }
    throw new Error('Database connection required to change password.');
  },

  changeUserId: async (oldUsername, newUsername) => {
    if (isRemoteApiEnabled()) {
      return await callGas('changeUserId', { oldUsername, newUsername }, 'POST');
    }
    throw new Error('Database connection required to change user ID.');
  },

  deleteUser: async (username) => {
    if (isRemoteApiEnabled()) {
      return await callGas('deleteUser', { username }, 'POST');
    }
    throw new Error('Database connection required to delete user.');
  },

  verifyAdminAccess: async (key) => {
    if (isRemoteApiEnabled()) {
      try {
        const res = await callGas('verifyAdminAccess', { key }, 'POST');
        if (res && res.success && res.sessionToken) {
          try {
            sessionStorage.setItem(PORTAL_TOKEN_KEY, res.sessionToken);
          } catch {
            // Ignore storage errors
          }
        }
        return Boolean(res && res.success);
      } catch {
        return false;
      }
    }
    return false;
  }
};


