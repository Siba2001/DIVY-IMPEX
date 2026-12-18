/**
 * DIVY IMPEX - Diamond Manufacturing Management System
 * Google Apps Script Backend (Web App) + Google Sheets Database
 *
 * HOW TO DEPLOY:
 * 1. Open Google Sheets (create a new blank spreadsheet, e.g. "DIVY IMPEX Database").
 * 2. Click Extensions > Apps Script.
 * 3. Replace all code in Code.gs with this entire file.
 * 4. From the function dropdown, select "setupDatabase" and click "Run".
 *    (Authorize permissions when prompted).
 * 5. Click "Deploy" > "New deployment".
 * 6. Select type: "Web app".
 * 7. Set:
 *    - Description: "DIVY IMPEX Production API"
 *    - Execute as: "Me (your email)"
 *    - Who has access: "Anyone" (allows your frontend to call the API)
 * 8. Click "Deploy" and COPY the Web App URL (ends with /exec).
 * 9. Paste the URL into your project's .env file as VITE_GOOGLE_SCRIPT_URL.
 */

// =========================================================================
// SERVER-SIDE CONFIGURATION (Google Apps Script PropertiesService)
// Zero secrets, spreadsheet URLs, or passwords are stored in source code.
// Set Script Properties in Apps Script: Project Settings > Script Properties
// Required for standalone scripts: SPREADSHEET_URL_OR_ID
// Required for first-time setup: INITIAL_ADMIN_USERNAME, INITIAL_ADMIN_PASSWORD
// Optional: API_SECRET, ADMIN_PORTAL_KEY, INITIAL_ADMIN_NAME, INITIAL_ADMIN_EMAIL
// =========================================================================

var SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours (factory shift duration)

function getScriptConfig_() {
  var props = PropertiesService.getScriptProperties();
  var signingSecret = (props.getProperty('SESSION_SIGNING_SECRET') || '').trim();
  if (!signingSecret) {
    signingSecret = generateRandomHex_(32);
    props.setProperty('SESSION_SIGNING_SECRET', signingSecret);
  }
  return {
    spreadsheetUrlOrId: (props.getProperty('SPREADSHEET_URL_OR_ID') || '').trim(),
    apiSecret: (props.getProperty('API_SECRET') || '').trim(),
    adminPortalKey: (props.getProperty('ADMIN_PORTAL_KEY') || '').trim(),
    signingSecret: signingSecret
  };
}

function constantTimeEquals_(a, b) {
  var strA = String(a || '');
  var strB = String(b || '');
  if (strA.length !== strB.length) return false;
  var diff = 0;
  for (var i = 0; i < strA.length; i++) {
    diff |= (strA.charCodeAt(i) ^ strB.charCodeAt(i));
  }
  return diff === 0;
}

function isApiKeyValid_(e, body, cfg) {
  if (!cfg) cfg = getScriptConfig_();
  if (!cfg.apiSecret) return true; // Optional extra gateway key when configured in Script Properties
  var token = (e && e.parameter && e.parameter.key) || (body && body.key) || '';
  return constantTimeEquals_(String(token).trim(), cfg.apiSecret);
}

function signSessionToken_(userObj) {
  var cfg = getScriptConfig_();
  var now = Date.now();
  var payload = {
    id: userObj.id || '',
    username: String(userObj.username || '').trim(),
    role: String(userObj.role || 'worker').trim().toLowerCase(),
    name: userObj.name || '',
    workerId: userObj.workerId || '',
    isPortalSession: !!userObj.isPortalSession,
    iat: now,
    exp: now + SESSION_TTL_MS
  };
  var payloadJson = JSON.stringify(payload);
  var payloadB64 = Utilities.base64EncodeWebSafe(payloadJson, Utilities.Charset.UTF_8).replace(/=+$/, '');
  var sigBytes = Utilities.computeHmacSha256Signature(payloadB64, cfg.signingSecret);
  var sigB64 = Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, '');
  return payloadB64 + '.' + sigB64;
}

function verifySessionToken_(token) {
  if (!token || typeof token !== 'string') {
    throw new Error('Unauthorized: Missing session token. Please sign in again.');
  }
  var parts = token.split('.');
  if (parts.length !== 2) {
    throw new Error('Unauthorized: Invalid session token format.');
  }
  var payloadB64 = parts[0];
  var sigB64 = parts[1];
  var cfg = getScriptConfig_();

  var expectedSigBytes = Utilities.computeHmacSha256Signature(payloadB64, cfg.signingSecret);
  var expectedSigB64 = Utilities.base64EncodeWebSafe(expectedSigBytes).replace(/=+$/, '');
  if (!constantTimeEquals_(sigB64, expectedSigB64)) {
    throw new Error('Unauthorized: Session signature is invalid or has expired. Please sign in again.');
  }

  var padLen = (4 - (payloadB64.length % 4)) % 4;
  var paddedB64 = payloadB64 + new Array(padLen + 1).join('=');
  var decodedBytes = Utilities.base64DecodeWebSafe(paddedB64, Utilities.Charset.UTF_8);
  var payloadJson = Utilities.newBlob(decodedBytes).getDataAsString('UTF-8');
  var payload = JSON.parse(payloadJson);

  if (!payload || !payload.exp || Date.now() > Number(payload.exp)) {
    throw new Error('Unauthorized: Session has expired. Please sign in again.');
  }

  if (payload.isPortalSession) {
    return {
      id: payload.id || 'usr-admin-portal',
      username: payload.username || 'admin-portal',
      role: 'admin',
      name: payload.name || 'Admin Portal',
      workerId: '',
      isPortalSession: true
    };
  }

  // Confirm user still exists and remains ACTIVE in database
  var users = getTableData(SHEETS.USERS);
  var matchedUser = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].username).trim().toLowerCase() === String(payload.username || '').trim().toLowerCase()) {
      matchedUser = users[i];
      break;
    }
  }
  if (!matchedUser || (matchedUser.status && String(matchedUser.status).toUpperCase() !== 'ACTIVE')) {
    throw new Error('Unauthorized: Account is inactive or no longer exists.');
  }

  return {
    id: matchedUser.id,
    username: matchedUser.username,
    role: String(matchedUser.role || 'worker').trim().toLowerCase(),
    name: matchedUser.name || '',
    workerId: matchedUser.workerId || payload.workerId || ''
  };
}

function requireAuth_(e, body, allowedRoles) {
  var cfg = getScriptConfig_();
  if (!isApiKeyValid_(e, body, cfg)) {
    throw new Error('Unauthorized: Invalid or missing API security key.');
  }
  var token = (body && body.sessionToken) || (e && e.parameter && e.parameter.token) || '';
  var authUser = verifySessionToken_(token);

  if (allowedRoles && allowedRoles.length > 0 && allowedRoles.indexOf(authUser.role) === -1) {
    throw new Error('Forbidden: Role "' + authUser.role + '" is not permitted to perform this operation.');
  }
  return authUser;
}

function sanitizeCell(val, header) {
  if (val === undefined || val === null) return '';
  var s = String(val);
  var h = header ? String(header).toLowerCase() : '';
  // Barcodes, cut numbers, lot/serial numbers must remain exact strings even with leading zeros
  if (h.indexOf('barcode') !== -1 || h.indexOf('rough') !== -1 || h.indexOf('serial') !== -1 || h.indexOf('code') !== -1) {
    if (typeof val === 'string' && val.length > 1 && val.charAt(0) === '0' && /^\d+$/.test(val)) {
      return "'" + val; // Force Google Sheets to treat as literal text preserving leading zeros
    }
  }
  if (typeof val === 'string' && val.length > 0) {
    var c = val.charAt(0);
    if (c === '=' || c === '+' || c === '-' || c === '@') {
      return "'" + val; // Prevent formula injection attacks
    }
  }
  return val;
}

function getSpreadsheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;

  var cfg = getScriptConfig_();
  var raw = cfg.spreadsheetUrlOrId;
  if (raw) {
    // Extract ID if a full URL or any tab URL (with ?gid=...) was pasted
    var match = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    var sheetId = match ? match[1] : raw;
    try {
      return SpreadsheetApp.openById(sheetId);
    } catch (e) {
      if (raw.indexOf('http') === 0) {
        return SpreadsheetApp.openByUrl(raw);
      }
      throw e;
    }
  }

  throw new Error(
    "No linked Google Spreadsheet found! Open Apps Script > Project Settings > Script Properties and add SPREADSHEET_URL_OR_ID."
  );
}

// SHEET NAMES
var SHEETS = {
  COMPANIES: 'Companies',
  WORKERS: 'Workers',
  DIAMONDS: 'Diamonds',
  HISTORIES: 'Histories',
  USERS: 'Users'
};

// COLUMN HEADERS DEFINITIONS
var HEADERS = {
  Companies: ['id', 'name', 'code', 'contactPerson', 'phone', 'email', 'status', 'address'],
  Workers: ['id', 'employeeId', 'name', 'department', 'phone', 'status'],
  Diamonds: [
    'id', 'barcode', 'roughCutNo', 'companyId', 'companyCode', 'companyName',
    'shape', 'size', 'weight', 'scaleWeight', 'targetWeight', 'actualWeight',
    'perotick', 'color', 'receivedDate', 'receivedBy',
    'assignedWorkerId', 'assignedWorkerName', 'assignedDate',
    'status', 'completedDate', 'completedBy', 'depositedDate',
    'verifiedDate', 'verifiedBy', 'dispatchedDate', 'challanNo', 'remarks'
  ],
  Histories: ['id', 'diamondId', 'barcode', 'action', 'performedBy', 'date', 'time', 'remarks'],
  Users: ['id', 'username', 'passwordHash', 'role', 'name', 'email', 'status', 'createdAt']
};

/**
 * Run this function once from Apps Script editor to setup sheets and headers.
 */
function setupDatabase() {
  var ss = getSpreadsheet();

  Object.keys(HEADERS).forEach(function (sheetName) {
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
    }

    // Check if headers already exist
    var headers = HEADERS[sheetName];
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(headers);
      var headerRange = sheet.getRange(1, 1, 1, headers.length);
      headerRange.setBackground('#0A192F');
      headerRange.setFontColor('#D4AF37');
      headerRange.setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
  });

  // Remove default 'Sheet1' if exists and other sheets are present
  var defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) {
    try { ss.deleteSheet(defaultSheet); } catch (e) {}
  }

  // Bootstrap initial admin from Script Properties if configured and no admin exists yet
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('INITIAL_ADMIN_USERNAME') && props.getProperty('INITIAL_ADMIN_PASSWORD')) {
    ensureUsersTable(ss);
    ensureUsersTable(ss);
  }

  Logger.log('DIVY IMPEX database sheets initialized successfully!');
}

function handleReadAction_(action, params, authUser) {
  switch (action) {
    case 'getInitialData':
      var cache = CacheService.getScriptCache();
      var cached = cache.get('divy_initial_data_v1');
      if (cached) {
        return JSON.parse(cached);
      }
      var ss = getSpreadsheet();
      var dataObj = {
        companies: getTableData(SHEETS.COMPANIES, ss),
        workers: getTableData(SHEETS.WORKERS, ss),
        diamonds: getTableData(SHEETS.DIAMONDS, ss),
        histories: getTableData(SHEETS.HISTORIES, ss)
      };
      try {
        cache.put('divy_initial_data_v1', JSON.stringify(dataObj), 300);
      } catch (ce) {}
      return dataObj;

    case 'getCompanies':
      return getTableData(SHEETS.COMPANIES);

    case 'getWorkers':
      return getTableData(SHEETS.WORKERS);

    case 'getDiamonds':
      return getTableData(SHEETS.DIAMONDS);

    case 'getHistory':
      var query = (params && (params.diamondIdOrBarcode || params.query)) || '';
      return getDiamondHistory(query, params);

    case 'getUsers':
      if (!authUser || authUser.role !== 'admin') {
        throw new Error('Forbidden: Only Admin accounts can access system user accounts.');
      }
      return getUsers();

    default:
      throw new Error('Unknown read action: ' + action);
  }
}

/**
 * Handle HTTP GET Requests (Authenticated + Role-Checked)
 */
function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'getInitialData';
    var allowedRoles = action === 'getUsers' ? ['admin'] : ['admin', 'supervisor', 'worker'];
    var authUser = requireAuth_(e, null, allowedRoles);
    var response = handleReadAction_(action, e && e.parameter ? e.parameter : {}, authUser);
    return createJsonResponse({ success: true, data: response });
  } catch (err) {
    return createJsonResponse({ success: false, error: err.message || err.toString() });
  }
}

/**
 * Handle HTTP POST Requests (Authenticated + Role-Based Authorization)
 */
function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }

    var cfg = getScriptConfig_();
    if (!isApiKeyValid_(e, body, cfg)) {
      return createJsonResponse({ success: false, error: 'Unauthorized: Invalid or missing API security key.' });
    }

    var action = body.action;
    var data = body.data || body;

    // 1. Public Authentication Endpoints (no prior session token required)
    if (action === 'login' || action === 'loginUser') {
      return createJsonResponse({ success: true, data: loginUser(data) });
    }

    if (action === 'verifyAdminAccess') {
      return createJsonResponse({ success: true, data: verifyAdminAccess(data) });
    }

    // 2. Authenticated Read Endpoints (handled over POST so session tokens never sit in URL query strings)
    if (
      action === 'getInitialData' ||
      action === 'getCompanies' ||
      action === 'getWorkers' ||
      action === 'getDiamonds' ||
      action === 'getHistory' ||
      action === 'getUsers'
    ) {
      var readRoles = action === 'getUsers' ? ['admin'] : ['admin', 'supervisor', 'worker'];
      var readUser = requireAuth_(e, body, readRoles);
      var readRes = handleReadAction_(action, data, readUser);
      return createJsonResponse({ success: true, data: readRes });
    }

    // 3. Mutating Endpoints: Require Script Lock + Signed Token + Role Check
    var lock = LockService.getScriptLock();
    var hasLock = lock.tryLock(20000);
    if (!hasLock) {
      return createJsonResponse({ success: false, error: 'Database is busy, please try again.' });
    }

    try {
      var ADMIN_ONLY = ['admin'];
      var OPS_ROLES = ['admin', 'supervisor'];
      var WORK_ROLES = ['admin', 'supervisor', 'worker'];

      var roleMap = {
        createUser: ADMIN_ONLY,
        changeUserPassword: ADMIN_ONLY,
        changeUserId: ADMIN_ONLY,
        deleteUser: ADMIN_ONLY,
        addCompany: OPS_ROLES,
        updateCompany: OPS_ROLES,
        deleteCompany: OPS_ROLES,
        addWorker: OPS_ROLES,
        updateWorker: OPS_ROLES,
        deleteWorker: OPS_ROLES,
        receiveDiamondsBatch: OPS_ROLES,
        updateDiamond: OPS_ROLES,
        assignDiamond: OPS_ROLES,
        assignDiamondsBatch: OPS_ROLES,
        verifyDiamond: OPS_ROLES,
        returnUnworkableDiamond: OPS_ROLES,
        submitDiamondsToCompany: OPS_ROLES,
        startWork: WORK_ROLES,
        markWorkCompleted: WORK_ROLES,
        depositDiamond: WORK_ROLES
      };

      var requiredRoles = roleMap[action];
      if (!requiredRoles) {
        throw new Error('Unsupported POST action: ' + action);
      }

      var authUser = requireAuth_(e, body, requiredRoles);

      // Invalidate initial data cache on any mutation
      try {
        CacheService.getScriptCache().remove('divy_initial_data_v1');
      } catch (ce) {}

      var result;
      switch (action) {
        case 'addCompany':
          result = addCompany(data);
          break;

        case 'updateCompany':
          result = updateCompany(data.id, data);
          break;

        case 'deleteCompany':
          result = deleteCompany(data.id || data);
          break;

        case 'addWorker':
          result = addWorker(data);
          break;

        case 'updateWorker':
          result = updateWorker(data.id, data);
          break;

        case 'deleteWorker':
          result = deleteWorker(data.id || data);
          break;

        case 'receiveDiamondsBatch':
          result = receiveDiamondsBatch(data);
          break;

        case 'updateDiamond':
          result = updateDiamond(data);
          break;

        case 'assignDiamond':
        case 'assignDiamondsBatch':
          result = assignDiamondsBatch(data, true);
          break;

        case 'startWork':
          result = startWork(data, authUser);
          break;

        case 'markWorkCompleted':
          result = markWorkCompleted(data, authUser);
          break;

        case 'createUser':
          result = createUser(data);
          break;

        case 'changeUserPassword':
          result = changeUserPassword(data);
          break;

        case 'changeUserId':
          result = changeUserId(data);
          break;

        case 'deleteUser':
          result = deleteUser(data);
          break;

        case 'depositDiamond':
          result = depositDiamond(data, authUser);
          break;

        case 'verifyDiamond':
          result = verifyDiamond(data);
          break;

        case 'returnUnworkableDiamond':
          result = returnUnworkableDiamond(data);
          break;

        case 'submitDiamondsToCompany':
          result = submitDiamondsToCompany(data);
          break;

        default:
          throw new Error('Unsupported POST action: ' + action);
      }

      return createJsonResponse({ success: true, data: result });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return createJsonResponse({ success: false, error: err.message || err.toString() });
  }
}

// ==========================================
// DATABASE HELPER FUNCTIONS
// ==========================================

function getTableData(sheetName, ss) {
  if (!ss) ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];

  var dataRange = sheet.getDataRange();
  var values = dataRange.getValues();
  if (!values || values.length <= 1) return [];

  var displayValues = dataRange.getDisplayValues();
  var headers = values[0];
  var rows = [];

  for (var i = 1; i < values.length; i++) {
    var rowObj = {};
    for (var j = 0; j < headers.length; j++) {
      var header = headers[j];
      var cellVal = values[i][j];
      var hName = String(header || '').toLowerCase();

      // For identifiers like barcode, roughCutNo, serialNo: prefer displayValues to never drop leading zeros!
      if (hName.indexOf('barcode') !== -1 || hName.indexOf('rough') !== -1 || hName.indexOf('serial') !== -1) {
        var disp = displayValues && displayValues[i] ? displayValues[i][j] : '';
        if (disp && typeof disp === 'string') {
          cellVal = disp.trim();
        }
      }

      // Normalize dates, times, or null values
      if (cellVal instanceof Date) {
        var year = cellVal.getFullYear();
        // Google Sheets stores time-only values as Dec 30 1899. If year is 1899/1900 or header is time, format as time!
        if (year <= 1900 || hName.indexOf('time') !== -1) {
          cellVal = Utilities.formatDate(cellVal, Session.getScriptTimeZone(), 'hh:mm a');
        } else {
          cellVal = Utilities.formatDate(cellVal, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        }
      }
      rowObj[header] = (cellVal === '' || cellVal === undefined) ? null : cellVal;
    }
    rows.push(rowObj);
  }

  return rows;
}

function ensureSheetHeaders_(sheet, sheetName) {
  var lastCol = sheet.getLastColumn();
  var sheetHeaders = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : null;
  var headers = (sheetHeaders && sheetHeaders.length > 0 && sheetHeaders[0])
    ? sheetHeaders.slice()
    : (HEADERS[sheetName] || []).slice();

  // Ensure newer diamond columns exist on older sheets before reading/writing rows
  if (sheetName === SHEETS.DIAMONDS) {
    var requiredCols = [
      'roughCutNo', 'serialNo', 'batchTotalWeight', 'perotick',
      'color', 'targetWeight', 'shape', 'dispatchedDate', 'challanNo'
    ];
    for (var c = 0; c < requiredCols.length; c++) {
      var colName = requiredCols[c];
      if (headers.indexOf(colName) === -1) {
        sheet.getRange(1, headers.length + 1).setValue(colName);
        headers.push(colName);
      }
    }
  }
  return headers;
}

function buildRowForHeaders_(headers, obj) {
  var rowValues = [];
  for (var i = 0; i < headers.length; i++) {
    var val = obj[headers[i]];
    val = sanitizeCell(val, headers[i]);
    rowValues.push(val !== undefined && val !== null ? val : '');
  }
  return rowValues;
}

function appendRowToSheet(sheetName, obj, ss) {
  if (!ss) ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error('Sheet ' + sheetName + ' not found');

  var headers = ensureSheetHeaders_(sheet, sheetName);
  var rowValues = buildRowForHeaders_(headers, obj);
  sheet.appendRow(rowValues);
}

function appendRowsBatchToSheet_(sheetName, objList, ss) {
  if (!objList || objList.length === 0) return;
  if (!ss) ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error('Sheet ' + sheetName + ' not found');

  var headers = ensureSheetHeaders_(sheet, sheetName);
  var rowsMatrix = [];
  for (var r = 0; r < objList.length; r++) {
    rowsMatrix.push(buildRowForHeaders_(headers, objList[r]));
  }
  var startRow = Math.max(sheet.getLastRow(), 1) + 1;
  sheet.getRange(startRow, 1, rowsMatrix.length, headers.length).setValues(rowsMatrix);
}

function updateRowInSheet(sheetName, idField, idValue, updateObj) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error('Sheet ' + sheetName + ' not found');

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1) throw new Error('No records to update');

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0];

  if (sheetName === SHEETS.DIAMONDS && updateObj) {
    ['roughCutNo', 'serialNo', 'shape', 'size', 'targetWeight', 'actualWeight', 'perotick', 'color', 'dispatchedDate', 'challanNo'].forEach(function (colName) {
      if (updateObj[colName] !== undefined && headers.indexOf(colName) === -1) {
        sheet.getRange(1, headers.length + 1).setValue(colName);
        headers.push(colName);
      }
    });
  }

  var idColIdx = headers.indexOf(idField);

  if (idColIdx === -1) throw new Error('Column ' + idField + ' not found');

  var targetRowIdx = -1;
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][idColIdx]) === String(idValue)) {
      targetRowIdx = i + 1; // 1-indexed for Sheets API
      break;
    }
  }

  if (targetRowIdx === -1) throw new Error('Record with ' + idField + '=' + idValue + ' not found');

  for (var j = 0; j < headers.length; j++) {
    var key = headers[j];
    if (updateObj[key] !== undefined) {
      sheet.getRange(targetRowIdx, j + 1).setValue(sanitizeCell(updateObj[key], key));
    }
  }

  return true;
}

function deleteRowFromSheet(sheetName, idField, idValue) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error('Sheet ' + sheetName + ' not found');

  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1) return false;

  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0];
  var idColIdx = headers.indexOf(idField);

  if (idColIdx === -1) throw new Error('Column ' + idField + ' not found');

  var targetRowIdx = -1;
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][idColIdx]) === String(idValue)) {
      targetRowIdx = i + 1;
      break;
    }
  }

  if (targetRowIdx === -1) return false;

  sheet.deleteRow(targetRowIdx);
  return true;
}

function getFormattedTime() {
  var now = new Date();
  var tz = Session.getScriptTimeZone();
  var dateStr = Utilities.formatDate(now, tz, 'dd MMM yyyy');
  var timeStr = Utilities.formatDate(now, tz, 'hh:mm a');
  var isoDate = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  return { dateStr: dateStr, timeStr: timeStr, isoDate: isoDate };
}

// ==========================================
// BUSINESS LOGIC CONTROLLERS
// ==========================================

function addCompany(data) {
  var code = String(data.code || '').trim().toUpperCase();
  var name = String(data.name || '').trim();

  // Deduplication check: return existing company if code or name matches
  if (code) {
    var existingCompanies = getTableData(SHEETS.COMPANIES);
    for (var i = 0; i < existingCompanies.length; i++) {
      var c = existingCompanies[i];
      if ((c.code && String(c.code).toUpperCase() === code) || (c.name && String(c.name).toLowerCase() === name.toLowerCase())) {
        Logger.log('Company already exists: ' + code + '. Skipping duplicate insertion.');
        return c;
      }
    }
  }

  var cleanPhone = String(data.phone || '').replace(/\D/g, '').slice(0, 10);

  var newCompany = {
    id: data.id || ('comp-' + Date.now()),
    name: name,
    code: code,
    contactPerson: data.contactPerson ? String(data.contactPerson) : '',
    phone: cleanPhone,
    email: data.email ? String(data.email).trim() : '',
    status: data.status || 'ACTIVE',
    address: data.address ? String(data.address).trim() : ''
  };

  appendRowToSheet(SHEETS.COMPANIES, newCompany);
  return newCompany;
}

function updateCompany(id, data) {
  var updateData = { ...data };
  if (updateData.phone !== undefined) {
    updateData.phone = String(updateData.phone || '').replace(/\D/g, '').slice(0, 10);
  }
  updateRowInSheet(SHEETS.COMPANIES, 'id', id, updateData);
  return updateData;
}

function deleteCompany(id) {
  var deleted = deleteRowFromSheet(SHEETS.COMPANIES, 'id', id);
  return { id: id, deleted: deleted };
}

function addWorker(data) {
  var employeeId = String(data.employeeId || '').trim();
  var name = String(data.name || '').trim();
  var phone = String(data.phone || '').replace(/\D/g, '').slice(0, 10);

  // Deduplication check: return existing worker if employeeId or (phone + name) matches
  var existingWorkers = getTableData(SHEETS.WORKERS);
  for (var i = 0; i < existingWorkers.length; i++) {
    var w = existingWorkers[i];
    if (
      (employeeId && w.employeeId && String(w.employeeId).toUpperCase() === employeeId.toUpperCase()) ||
      (phone && w.phone && String(w.phone) === phone && String(w.name || '').toLowerCase() === name.toLowerCase())
    ) {
      Logger.log('Worker already exists: ' + employeeId + '. Skipping duplicate insertion.');
      return w;
    }
  }

  var newWorker = {
    id: data.id || ('w-' + Date.now()),
    employeeId: employeeId || ('EMP-' + Date.now().toString().slice(-3)),
    name: name,
    department: data.department ? String(data.department) : 'General',
    phone: phone,
    status: data.status || 'ACTIVE'
  };

  appendRowToSheet(SHEETS.WORKERS, newWorker);
  return newWorker;
}

function updateWorker(id, data) {
  var updateData = { ...data };
  if (updateData.phone !== undefined) {
    updateData.phone = String(updateData.phone || '').replace(/\D/g, '').slice(0, 10);
  }
  updateRowInSheet(SHEETS.WORKERS, 'id', id, updateData);
  return updateData;
}

function deleteWorker(id) {
  var deleted = deleteRowFromSheet(SHEETS.WORKERS, 'id', id);
  return { id: id, deleted: deleted };
}

function receiveDiamondsBatch(data) {
  var companyId = data.companyId;
  var diamondsList = data.diamondsList || [];
  var receivedBy = data.receivedBy || 'Supervisor';
  var remarks = data.remarks || 'Received in batch';

  if (!diamondsList || diamondsList.length === 0) {
    throw new Error('No diamonds provided in receiving batch');
  }

  var companies = getTableData(SHEETS.COMPANIES);
  var company = null;
  for (var i = 0; i < companies.length; i++) {
    if (String(companies[i].id) === String(companyId)) {
      company = companies[i];
      break;
    }
  }

  if (!company) throw new Error('Invalid Company ID: ' + companyId);

  var serialNo = data.serialNo ? String(data.serialNo).trim() : '';
  var serialClean = serialNo.toUpperCase();
  var batchTotalWeight = data.batchTotalWeight || data.totalWeight || '';

  var existingDiamonds = getTableData(SHEETS.DIAMONDS);
  var existingCombos = {};
  for (var b = 0; b < existingDiamonds.length; b++) {
    var exB = String(existingDiamonds[b].barcode || '').replace(/^'/, '').trim().toUpperCase();
    var exR = String(existingDiamonds[b].roughCutNo || '').replace(/^'/, '').trim().toUpperCase();
    var exS = String(existingDiamonds[b].serialNo || '').replace(/^'/, '').trim().toUpperCase();
    existingCombos[exB + '___' + exR + '___' + exS] = true;
  }

  var created = [];
  var historyEntries = [];
  var timeInfo = getFormattedTime();
  var baseTs = Date.now();

  // Phase 1: Validate every row before touching Google Sheets so failed batches write 0 partial rows
  for (var k = 0; k < diamondsList.length; k++) {
    var item = diamondsList[k];
    var barcode = item.barcode ? String(item.barcode).trim().toUpperCase() : '';
    if (!barcode) throw new Error('Barcode is required for item #' + (k + 1));

    var weightNum = parseFloat(item.weight);
    if (isNaN(weightNum) || weightNum <= 0) {
      throw new Error('Valid positive Rough Weight is required for barcode ' + barcode);
    }

    var shapeVal = item.shape ? String(item.shape).trim() : '';
    var roughCutVal = item.roughCutNo ? String(item.roughCutNo).trim() : '';
    var roughCutClean = roughCutVal.toUpperCase();
    var itemSerial = item.serialNo !== undefined && item.serialNo !== null && String(item.serialNo).trim() !== ''
      ? String(item.serialNo).trim()
      : serialNo;
    var itemSerialClean = itemSerial.toUpperCase();
    var comboKey = barcode + '___' + roughCutClean + '___' + itemSerialClean;

    if (existingCombos[comboKey]) {
      throw new Error(
        'Diamond with Barcode "' + barcode + '"' +
        (roughCutVal ? ', Rough/Cut #' + roughCutVal : '') +
        (itemSerial ? ', Sr #' + itemSerial : '') +
        ' already exists!'
      );
    }
    existingCombos[comboKey] = true;

    var resolvedId = (item.id && String(item.id).trim() !== '')
      ? String(item.id).trim()
      : ('dia-' + baseTs + '-' + k + '-' + Math.floor(Math.random() * 1000));

    var parsedTW = parseFloat(item.targetWeight);
    var parsedAW = parseFloat(item.actualWeight);

    var newDiamond = {
      id: resolvedId,
      serialNo: itemSerial,
      batchTotalWeight: batchTotalWeight ? parseFloat(batchTotalWeight) : '',
      barcode: barcode,
      roughCutNo: roughCutVal,
      companyId: company.id,
      companyCode: company.code,
      companyName: company.name,
      shape: shapeVal,
      size: shapeVal || item.size || '-',
      weight: weightNum,
      scaleWeight: item.scaleWeight ? (parseFloat(item.scaleWeight) || weightNum) : weightNum,
      targetWeight: (item.targetWeight !== undefined && item.targetWeight !== null && item.targetWeight !== '' && !isNaN(parsedTW)) ? parsedTW : '',
      actualWeight: (item.actualWeight !== undefined && item.actualWeight !== null && item.actualWeight !== '' && !isNaN(parsedAW)) ? parsedAW : '',
      perotick: item.perotick ? String(item.perotick).trim().toUpperCase() : '',
      color: (item.color || item.diamondColor) ? String(item.color || item.diamondColor).trim().toUpperCase() : '',
      receivedDate: data.receivedDate || timeInfo.isoDate,
      receivedBy: receivedBy,
      assignedWorkerId: '',
      assignedWorkerName: '',
      assignedDate: '',
      status: 'RECEIVED',
      completedDate: '',
      completedBy: '',
      depositedDate: '',
      verifiedDate: '',
      verifiedBy: '',
      remarks: item.remarks || remarks
    };

    created.push(newDiamond);

    // Prepare History entry
    var serialLog = itemSerial ? 'Sr: #' + itemSerial + ', ' : '';
    var batchLog = batchTotalWeight ? 'Batch Wt: ' + batchTotalWeight + ' ct, ' : '';
    var weightDetail = serialLog + batchLog + 'Kacha Wt: ' + newDiamond.weight + ' ct';
    if (newDiamond.targetWeight) weightDetail += ', Teyar Wt: ' + newDiamond.targetWeight + ' ct';
    if (newDiamond.perotick) weightDetail += ', Perotick: ' + newDiamond.perotick;
    if (newDiamond.color) weightDetail += ', Colour: ' + newDiamond.color;
    if (roughCutVal) weightDetail += ', Rough No: ' + roughCutVal;
    if (shapeVal) weightDetail += ', Shape: ' + shapeVal;

    historyEntries.push({
      id: 'hist-' + baseTs + '-' + k + '-' + Math.floor(Math.random() * 1000),
      diamondId: newDiamond.id,
      barcode: newDiamond.barcode,
      action: 'Diamond Received',
      performedBy: receivedBy,
      date: timeInfo.dateStr,
      time: timeInfo.timeStr,
      remarks: 'Received from ' + company.name + '. ' + weightDetail + (item.remarks ? ' [' + item.remarks + ']' : '')
    });
  }

  // Phase 2: Flush all validated diamonds and history rows in 2 batch Sheet writes
  var ss = getSpreadsheet();
  appendRowsBatchToSheet_(SHEETS.DIAMONDS, created, ss);
  appendRowsBatchToSheet_(SHEETS.HISTORIES, historyEntries, ss);

  return created;
}

function updateDiamond(data) {
  if (!data) throw new Error('No diamond data provided');
  var id = data.id;
  var barcode = data.barcode ? String(data.barcode).trim().toUpperCase() : '';
  if (!id && !barcode) throw new Error('Diamond ID or Barcode is required');

  var originalBarcode = data.originalBarcode ? String(data.originalBarcode).trim().toUpperCase() : barcode;
  var newBarcode = data.barcode ? String(data.barcode).trim().toUpperCase() : originalBarcode;

  var existingDiamonds = getTableData(SHEETS.DIAMONDS);
  var target = null;
  if (id) {
    for (var i = 0; i < existingDiamonds.length; i++) {
      if (String(existingDiamonds[i].id) === String(id)) {
        target = existingDiamonds[i];
        break;
      }
    }
  } else if (originalBarcode) {
    for (var j = 0; j < existingDiamonds.length; j++) {
      if (String(existingDiamonds[j].barcode || '').trim().toUpperCase() === originalBarcode) {
        target = existingDiamonds[j];
        break;
      }
    }
  }

  if (!target) throw new Error('Diamond record not found');

  var nextRoughCut = (data.roughCutNo !== undefined
    ? String(data.roughCutNo)
    : String(target.roughCutNo || '')).trim().toUpperCase();
  var nextSerial = (data.serialNo !== undefined
    ? String(data.serialNo)
    : String(target.serialNo || '')).trim().toUpperCase();

  for (var dIdx = 0; dIdx < existingDiamonds.length; dIdx++) {
    var ex = existingDiamonds[dIdx];
    if (String(ex.id) === String(target.id)) continue;
    var exBc = String(ex.barcode || '').replace(/^'/, '').trim().toUpperCase();
    var exRc = String(ex.roughCutNo || '').replace(/^'/, '').trim().toUpperCase();
    var exSr = String(ex.serialNo || '').replace(/^'/, '').trim().toUpperCase();
    if (exBc === newBarcode && exRc === nextRoughCut && exSr === nextSerial) {
      throw new Error(
        'Diamond with Barcode "' + newBarcode + '"' +
        (nextRoughCut ? ', Rough/Cut #' + nextRoughCut : '') +
        (nextSerial ? ', Sr #' + nextSerial : '') +
        ' already exists! Edit prevented.'
      );
    }
  }

  var updateObj = {};
  var targetCleanBarcode = String(target.barcode || '').replace(/^'/, '').trim().toUpperCase();
  if (newBarcode && newBarcode !== targetCleanBarcode) {
    updateObj.barcode = "'" + newBarcode;
  }
  if (data.roughCutNo !== undefined) updateObj.roughCutNo = String(data.roughCutNo).trim();
  if (data.serialNo !== undefined) updateObj.serialNo = String(data.serialNo).trim();
  if (data.shape !== undefined) {
    updateObj.shape = String(data.shape).trim();
    updateObj.size = updateObj.shape;
  }
  if (data.weight !== undefined) updateObj.weight = parseFloat(data.weight) || 0;
  if (data.targetWeight !== undefined) {
    var parsedTW = parseFloat(data.targetWeight);
    updateObj.targetWeight = (data.targetWeight !== '' && data.targetWeight !== null && !isNaN(parsedTW)) ? parsedTW : '';
  }
  if (data.actualWeight !== undefined) {
    var parsedAW = parseFloat(data.actualWeight);
    updateObj.actualWeight = (data.actualWeight !== '' && data.actualWeight !== null && !isNaN(parsedAW)) ? parsedAW : '';
  }
  if (data.perotick !== undefined) updateObj.perotick = String(data.perotick).trim().toUpperCase();
  if (data.color !== undefined) updateObj.color = String(data.color).trim().toUpperCase();
  if (data.diamondColor !== undefined && updateObj.color === undefined) updateObj.color = String(data.diamondColor).trim().toUpperCase();
  if (data.companyId !== undefined && data.companyId !== target.companyId) {
    var companies = getTableData(SHEETS.COMPANIES);
    var comp = null;
    for (var c = 0; c < companies.length; c++) {
      if (companies[c].id === data.companyId) {
        comp = companies[c];
        break;
      }
    }
    if (comp) {
      updateObj.companyId = comp.id;
      updateObj.companyCode = comp.code;
      updateObj.companyName = comp.name;
    }
  }
  if (data.remarks !== undefined) updateObj.remarks = data.remarks;
  if (data.status !== undefined) updateObj.status = data.status;

  updateRowInSheet(SHEETS.DIAMONDS, 'id', target.id, updateObj);

  // If barcode changed, cascade to existing history rows in SHEETS.HISTORIES
  if (newBarcode && originalBarcode && newBarcode !== originalBarcode) {
    try {
      var ss = getSpreadsheet();
      var histSheet = ss.getSheetByName(SHEETS.HISTORIES);
      if (histSheet && histSheet.getLastRow() > 1) {
        var histValues = histSheet.getDataRange().getValues();
        var histHeaders = histValues[0];
        var bColIdx = histHeaders.indexOf('barcode');
        var dIdColIdx = histHeaders.indexOf('diamondId');
        if (bColIdx !== -1) {
          var duplicateBarcodeCount = 0;
          for (var dc = 0; dc < existingDiamonds.length; dc++) {
            if (String(existingDiamonds[dc].barcode || '').trim().toUpperCase() === originalBarcode) {
              duplicateBarcodeCount++;
            }
          }
          for (var h = 1; h < histValues.length; h++) {
            var rowBarcode = String(histValues[h][bColIdx]).replace(/^'/, '').toUpperCase();
            var rowDId = dIdColIdx !== -1 ? String(histValues[h][dIdColIdx] || '').trim() : '';
            if (rowDId) {
              if (rowDId === String(target.id)) {
                histSheet.getRange(h + 1, bColIdx + 1).setValue("'" + newBarcode);
              }
            } else if (duplicateBarcodeCount <= 1 && rowBarcode === originalBarcode) {
              histSheet.getRange(h + 1, bColIdx + 1).setValue("'" + newBarcode);
            }
          }
        }
      }
    } catch (he) {}
  }

  // Log edit in history
  var timeInfo = getFormattedTime();
  var barcodeNote = (newBarcode && originalBarcode && newBarcode !== originalBarcode)
    ? 'Barcode corrected: ' + originalBarcode + ' -> ' + newBarcode + '. '
    : '';
  var companyNote = (updateObj.companyName && updateObj.companyName !== target.companyName)
    ? 'Company changed: ' + (target.companyName || '-') + ' -> ' + updateObj.companyName + '. '
    : '';

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now(),
    diamondId: target.id,
    barcode: newBarcode || target.barcode,
    action: 'Record Details Updated',
    performedBy: data.updatedBy || 'Admin Manager',
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: barcodeNote + companyNote + 'Diamond specs updated: ' + (data.editReason || 'Correction of entry typo')
  });

  var result = Object.assign({}, target, updateObj);
  result.barcode = newBarcode || String(target.barcode || '').replace(/^'/, '');
  return result;
}

function resolveDiamondTarget_(diamonds, diamondId, barcode, roughCutNo, serialNo) {
  var list = diamonds || getTableData(SHEETS.DIAMONDS);
  var cleanId = diamondId ? String(diamondId).trim() : '';
  if (cleanId) {
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === cleanId) {
        return list[i];
      }
    }
  }

  var cleanBc = barcode ? String(barcode).replace(/^'/, '').trim().toUpperCase() : '';
  if (!cleanBc) return null;

  var bcMatches = [];
  for (var j = 0; j < list.length; j++) {
    var rowBc = String(list[j].barcode || '').replace(/^'/, '').trim().toUpperCase();
    if (rowBc === cleanBc) bcMatches.push(list[j]);
  }
  if (bcMatches.length === 0) return null;
  if (bcMatches.length === 1) return bcMatches[0];

  var hasRc = roughCutNo !== undefined && roughCutNo !== null && String(roughCutNo).trim() !== '';
  var hasSr = serialNo !== undefined && serialNo !== null && String(serialNo).trim() !== '';
  if (hasRc || hasSr) {
    var cleanRc = hasRc ? String(roughCutNo).replace(/^'/, '').trim().toUpperCase() : null;
    var cleanSr = hasSr ? String(serialNo).replace(/^'/, '').trim().toUpperCase() : null;
    var narrowed = bcMatches.filter(function (row) {
      var rRc = String(row.roughCutNo || '').replace(/^'/, '').trim().toUpperCase();
      var rSr = String(row.serialNo || '').replace(/^'/, '').trim().toUpperCase();
      if (cleanRc !== null && rRc !== cleanRc) return false;
      if (cleanSr !== null && rSr !== cleanSr) return false;
      return true;
    });
    if (narrowed.length === 1) return narrowed[0];
  }

  throw new Error('Multiple diamonds found with barcode "' + cleanBc + '". Please refresh the page and select the exact diamond.');
}

function assignDiamond(data) {
  return assignDiamondsBatch(data, false);
}

function assertDiamondAssignable_(target) {
  var curStatus = String(target.status || '').trim().toUpperCase();
  if (curStatus !== 'RECEIVED' && curStatus !== 'REWORK') {
    throw new Error(
      'Diamond ' + target.barcode + ' is already ' + (curStatus || 'PROCESSED') + ' and cannot be assigned again.'
    );
  }
}

function assignDiamondsBatch(data, lockAlreadyHeld) {
  var lock = null;
  if (!lockAlreadyHeld) {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) {
      throw new Error('Database is busy, please try again.');
    }
  }

  try {
    var diamondIds = (data.diamondIds || []).slice();
    if (data.diamondId && diamondIds.indexOf(data.diamondId) === -1) {
      diamondIds.push(data.diamondId);
    }
    var barcodes = (data.barcodes || []).slice();
    if (data.barcode && barcodes.indexOf(data.barcode) === -1) {
      barcodes.push(data.barcode);
    }
    var diamondItems = data.diamondItems || [];
    var workerId = data.workerId;
    var assignedBy = data.assignedBy || 'Supervisor';

    var workers = getTableData(SHEETS.WORKERS);
    var worker = null;
    for (var i = 0; i < workers.length; i++) {
      if (String(workers[i].id) === String(workerId)) {
        worker = workers[i];
        break;
      }
    }

    if (!worker) throw new Error('Worker not found');
    if (diamondIds.length === 0 && barcodes.length === 0) throw new Error('No barcodes or diamond IDs provided for assignment');

    var existingDiamonds = getTableData(SHEETS.DIAMONDS);
    var timeInfo = getFormattedTime();
    var updateData = {
      assignedWorkerId: worker.id,
      assignedWorkerName: worker.name,
      assignedDate: timeInfo.isoDate,
      status: 'ASSIGNED'
    };

    var resolvedTargets = [];
    var seenTargetIds = {};
    if (diamondIds.length > 0) {
      for (var d = 0; d < diamondIds.length; d++) {
        var dId = String(diamondIds[d]);
        var meta = diamondItems[d] || {};
        var target = resolveDiamondTarget_(
          existingDiamonds,
          dId,
          meta.barcode || barcodes[d] || data.barcode || '',
          meta.roughCutNo !== undefined ? meta.roughCutNo : data.roughCutNo,
          meta.serialNo !== undefined ? meta.serialNo : data.serialNo
        );
        if (!target) throw new Error('Diamond not found for assignment (ID: ' + dId + ')');
        assertDiamondAssignable_(target);
        if (!seenTargetIds[String(target.id)]) {
          seenTargetIds[String(target.id)] = true;
          resolvedTargets.push({ target: target, fallbackBc: barcodes[d] || '' });
        }
      }
    } else {
      for (var b = 0; b < barcodes.length; b++) {
        var bc = String(barcodes[b]).trim().toUpperCase();
        var bTarget = resolveDiamondTarget_(existingDiamonds, '', bc, undefined, undefined);
        if (!bTarget) throw new Error('Diamond not found with barcode: ' + bc);
        assertDiamondAssignable_(bTarget);
        if (!seenTargetIds[String(bTarget.id)]) {
          seenTargetIds[String(bTarget.id)] = true;
          resolvedTargets.push({ target: bTarget, fallbackBc: bc });
        }
      }
    }

    var ss = getSpreadsheet();
    var assignHistories = [];
    var baseTs = Date.now();
    for (var rIdx = 0; rIdx < resolvedTargets.length; rIdx++) {
      var entry = resolvedTargets[rIdx];
      updateRowInSheet(SHEETS.DIAMONDS, 'id', entry.target.id, updateData);
      var resolvedBc = String(entry.target.barcode || '').replace(/^'/, '').trim().toUpperCase() || entry.fallbackBc;
      assignHistories.push({
        id: 'hist-' + baseTs + '-' + rIdx,
        diamondId: String(entry.target.id),
        barcode: resolvedBc,
        action: 'Assigned to ' + worker.name,
        performedBy: assignedBy,
        date: timeInfo.dateStr,
        time: timeInfo.timeStr,
        remarks: 'Assigned for ' + worker.department + ' work'
      });
    }
    appendRowsBatchToSheet_(SHEETS.HISTORIES, assignHistories, ss);

    return { success: true, count: resolvedTargets.length, workerName: worker.name, assignedWorkerId: worker.id };
  } finally {
    if (lock) {
      lock.releaseLock();
    }
  }
}

function assertWorkerDiamondAccess_(diamondId, barcode, authUser, roughCutNo, serialNo) {
  var diamonds = getTableData(SHEETS.DIAMONDS);
  var target = resolveDiamondTarget_(diamonds, diamondId, barcode, roughCutNo, serialNo);
  if (!target) {
    throw new Error('Diamond not found.');
  }
  if (!authUser || authUser.role !== 'worker') return target;

  var assignedName = String(target.assignedWorkerName || '').trim().toLowerCase();
  var workerName = String(authUser.name || '').trim().toLowerCase();
  var assignedId = String(target.assignedWorkerId || '').trim();
  var userWorkerId = String(authUser.workerId || '').trim();
  if ((!userWorkerId || assignedId !== userWorkerId) && (!workerName || assignedName !== workerName)) {
    throw new Error('Forbidden: You can only update diamonds assigned to your workbench.');
  }
  return target;
}

function startWork(data, authUser) {
  var rawBarcode = data.barcode ? String(data.barcode).trim().toUpperCase() : '';
  var target = assertWorkerDiamondAccess_(data.diamondId, rawBarcode, authUser, data.roughCutNo, data.serialNo);
  var resolvedBarcode = String(target.barcode || '').replace(/^'/, '').trim().toUpperCase() || rawBarcode;
  var timeInfo = getFormattedTime();

  var updateData = { status: 'IN PROGRESS' };
  updateRowInSheet(SHEETS.DIAMONDS, 'id', target.id, updateData);

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now(),
    diamondId: String(target.id),
    barcode: resolvedBarcode,
    action: 'Work Started',
    performedBy: (authUser && authUser.name) || data.workerName || 'Worker',
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: 'Production work in progress'
  });

  return updateData;
}

function markWorkCompleted(data, authUser) {
  var rawBarcode = data.barcode ? String(data.barcode).trim().toUpperCase() : '';
  var target = assertWorkerDiamondAccess_(data.diamondId, rawBarcode, authUser, data.roughCutNo, data.serialNo);
  var resolvedBarcode = String(target.barcode || '').replace(/^'/, '').trim().toUpperCase() || rawBarcode;
  var timeInfo = getFormattedTime();

  var updateData = {
    status: 'WORK COMPLETED',
    completedDate: timeInfo.isoDate,
    completedBy: (authUser && authUser.name) || data.workerName || 'Worker'
  };

  updateRowInSheet(SHEETS.DIAMONDS, 'id', target.id, updateData);

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now(),
    diamondId: String(target.id),
    barcode: resolvedBarcode,
    action: 'Work Completed',
    performedBy: updateData.completedBy,
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: 'Worker marked diamond production completed'
  });

  return updateData;
}

function depositDiamond(data, authUser) {
  var rawBarcode = data.barcode ? String(data.barcode).trim().toUpperCase() : '';
  var target = assertWorkerDiamondAccess_(data.diamondId, rawBarcode, authUser, data.roughCutNo, data.serialNo);
  var resolvedBarcode = String(target.barcode || '').replace(/^'/, '').trim().toUpperCase() || rawBarcode;
  var timeInfo = getFormattedTime();

  var updateData = {
    status: 'DEPOSITED',
    depositedDate: timeInfo.isoDate
  };

  updateRowInSheet(SHEETS.DIAMONDS, 'id', target.id, updateData);

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now(),
    diamondId: String(target.id),
    barcode: resolvedBarcode,
    action: 'Diamond Deposited',
    performedBy: (authUser && authUser.name) || data.workerName || 'Worker',
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: 'Returned to safe for barcode & weight verification'
  });

  return updateData;
}

function verifyDiamond(data) {
  var rawBarcode = data.barcode ? String(data.barcode).trim().toUpperCase() : '';
  var actualWeight = parseFloat(data.actualWeight);
  if (isNaN(actualWeight) || actualWeight <= 0) {
    throw new Error('Valid positive Actual Weight is required for verification.');
  }
  var isApproved = !!data.isApproved;
  var verifiedBy = data.verifiedBy || 'QC Supervisor';
  var remarks = data.remarks || '';

  var diamonds = getTableData(SHEETS.DIAMONDS);
  var target = resolveDiamondTarget_(diamonds, data.diamondId, rawBarcode, data.roughCutNo, data.serialNo);
  if (!target) {
    throw new Error('Diamond record not found for QC verification.');
  }
  if (target.status === 'RETURNED' || target.status === 'WORKER RETURN') {
    throw new Error('Diamond ' + target.barcode + ' is already ' + target.status + ' and cannot be verified.');
  }
  var resolvedBarcode = String(target.barcode || '').replace(/^'/, '').trim().toUpperCase() || rawBarcode;

  var timeInfo = getFormattedTime();
  var newStatus = isApproved ? 'COMPLETED' : 'REWORK';

  var updateData = {
    actualWeight: actualWeight,
    verifiedDate: timeInfo.isoDate,
    verifiedBy: verifiedBy,
    status: newStatus
  };
  if (data.targetWeight !== undefined && data.targetWeight !== null && data.targetWeight !== '') {
    var parsedTarget = parseFloat(data.targetWeight);
    if (!isNaN(parsedTarget) && parsedTarget > 0) {
      updateData.targetWeight = parsedTarget;
    }
  }
  if (remarks) updateData.remarks = remarks;

  updateRowInSheet(SHEETS.DIAMONDS, 'id', target.id, updateData);

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now() + '-1',
    diamondId: String(target.id),
    barcode: resolvedBarcode,
    action: isApproved ? 'Barcode & Weight Verified' : 'QC Verification Failed (Rework)',
    performedBy: verifiedBy,
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: 'Actual Weight: ' + actualWeight + ' ct. ' + (remarks || '')
  });

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now() + '-2',
    diamondId: String(target.id),
    barcode: resolvedBarcode,
    action: 'Status changed to ' + newStatus,
    performedBy: verifiedBy,
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: isApproved ? 'Approved & marked COMPLETED' : 'Flagged for REWORK'
  });

  return updateData;
}

function returnUnworkableDiamond(data) {
  var rawBarcode = data.barcode ? String(data.barcode).trim().toUpperCase() : '';
  var returnedBy = data.returnedBy || 'QC Supervisor';
  var remarks = data.remarks ? String(data.remarks).trim() : 'Returned unworked (Worker unable to work)';

  var diamonds = getTableData(SHEETS.DIAMONDS);
  var target = resolveDiamondTarget_(diamonds, data.diamondId, rawBarcode, data.roughCutNo, data.serialNo);
  if (!target) {
    throw new Error('Diamond record not found for worker return.');
  }
  if (target.status === 'RETURNED' || target.status === 'WORKER RETURN') {
    throw new Error('Diamond ' + target.barcode + ' is already ' + target.status + '.');
  }
  var resolvedBarcode = String(target.barcode || '').replace(/^'/, '').trim().toUpperCase() || rawBarcode;
  var timeInfo = getFormattedTime();

  var updateData = {
    actualWeight: '',
    verifiedDate: timeInfo.isoDate,
    verifiedBy: returnedBy,
    status: 'WORKER RETURN',
    remarks: remarks
  };

  updateRowInSheet(SHEETS.DIAMONDS, 'id', target.id, updateData);

  appendRowToSheet(SHEETS.HISTORIES, {
    id: 'hist-' + Date.now() + '-ret',
    diamondId: String(target.id),
    barcode: resolvedBarcode,
    action: 'Returned (Unable to Work)',
    performedBy: returnedBy,
    date: timeInfo.dateStr,
    time: timeInfo.timeStr,
    remarks: remarks
  });

  return updateData;
}

function submitDiamondsToCompany(data) {
  var diamondIds = (data.diamondIds || []).slice();
  var barcodes = (data.barcodes || []).map(function (b) { return String(b).trim().toUpperCase(); });
  var diamondItems = data.diamondItems || [];
  if (diamondIds.length === 0 && barcodes.length === 0) {
    throw new Error('No diamonds selected for company submission');
  }

  var existingDiamonds = getTableData(SHEETS.DIAMONDS);
  var timeInfo = getFormattedTime();
  var challanNo = data.challanNo || ('DC-' + Date.now());
  var receiver = data.receiverName || 'Company Representative';
  var company = data.companyName || 'Client Company';

  var dispatchDate = data.dispatchDate || timeInfo.isoDate;

  var updateData = {
    status: 'RETURNED',
    dispatchedDate: dispatchDate,
    challanNo: challanNo,
    remarks: 'Returned to ' + company + ' under Challan #' + challanNo
  };

  var resolvedTargets = [];
  var seenIds = {};
  if (diamondIds.length > 0) {
    for (var idx = 0; idx < diamondIds.length; idx++) {
      var dId = diamondIds[idx];
      var meta = diamondItems[idx] || {};
      var target = resolveDiamondTarget_(
        existingDiamonds,
        String(dId),
        meta.barcode || barcodes[idx] || '',
        meta.roughCutNo,
        meta.serialNo
      );
      if (!target) throw new Error('Diamond not found for company submission (ID: ' + dId + ')');
      if (target.status === 'RETURNED' || target.status === 'WORKER RETURN') {
        throw new Error('Diamond ' + target.barcode + ' is already ' + target.status + ' and cannot be submitted again.');
      }
      if (!seenIds[String(target.id)]) {
        seenIds[String(target.id)] = true;
        resolvedTargets.push({ target: target, fallbackBc: barcodes[idx] || '' });
      }
    }
  } else {
    for (var bIdx = 0; bIdx < barcodes.length; bIdx++) {
      var bc = barcodes[bIdx];
      var bTarget = resolveDiamondTarget_(existingDiamonds, '', bc, undefined, undefined);
      if (!bTarget) throw new Error('Diamond not found with barcode: ' + bc);
      if (bTarget.status === 'RETURNED' || bTarget.status === 'WORKER RETURN') {
        throw new Error('Diamond ' + bc + ' is already ' + bTarget.status + ' and cannot be submitted again.');
      }
      if (!seenIds[String(bTarget.id)]) {
        seenIds[String(bTarget.id)] = true;
        resolvedTargets.push({ target: bTarget, fallbackBc: bc });
      }
    }
  }

  var ss = getSpreadsheet();
  var submitHistories = [];
  var baseTs = Date.now();
  for (var sIdx = 0; sIdx < resolvedTargets.length; sIdx++) {
    var entry = resolvedTargets[sIdx];
    updateRowInSheet(SHEETS.DIAMONDS, 'id', entry.target.id, updateData);
    var resolvedBc = String(entry.target.barcode || '').replace(/^'/, '').trim().toUpperCase() || entry.fallbackBc;
    submitHistories.push({
      id: 'hist-' + baseTs + '-' + sIdx + '-' + Math.floor(Math.random() * 1000),
      diamondId: String(entry.target.id),
      barcode: resolvedBc,
      action: 'Submitted to Company',
      performedBy: data.dispatchedBy || 'Dispatch Supervisor',
      date: timeInfo.dateStr,
      time: timeInfo.timeStr,
      remarks: 'Returned under Challan #' + challanNo + '. Handed over to: ' + receiver
    });
  }
  appendRowsBatchToSheet_(SHEETS.HISTORIES, submitHistories, ss);

  return { success: true, count: resolvedTargets.length, challanNo: challanNo };
}

function parseDayMs_(val) {
  if (!val) return null;
  var s = String(val).trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  }
  var dt = new Date(s);
  return isNaN(dt.getTime()) ? null : Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function getDiamondHistory(query, params) {
  var ss = getSpreadsheet();
  var allHistories = getTableData(SHEETS.HISTORIES, ss);
  var allDiamonds = getTableData(SHEETS.DIAMONDS, ss);
  var cleanQuery = String(query || '').trim().toLowerCase();
  var reqId = params && params.diamondId ? String(params.diamondId).trim().toLowerCase() : '';
  var reqBarcode = params && params.barcode ? String(params.barcode).trim().toLowerCase() : '';

  var targetDiamond = null;
  var lookupId = reqId || cleanQuery;
  for (var i = 0; i < allDiamonds.length; i++) {
    if (String(allDiamonds[i].id || '').trim().toLowerCase() === lookupId) {
      targetDiamond = allDiamonds[i];
      break;
    }
  }
  if (!targetDiamond && (reqBarcode || cleanQuery)) {
    var lookupBc = reqBarcode || cleanQuery;
    for (var j = 0; j < allDiamonds.length; j++) {
      if (String(allDiamonds[j].barcode || '').trim().toLowerCase() === lookupBc) {
        targetDiamond = allDiamonds[j];
        break;
      }
    }
  }

  var targetId = targetDiamond ? String(targetDiamond.id || '').trim().toLowerCase() : reqId;
  var targetBarcode = targetDiamond ? String(targetDiamond.barcode || '').trim().toLowerCase() : reqBarcode;

  var windowStartMs = null;
  var windowEndMs = null;
  var hasDuplicateBarcode = false;

  if (targetId && targetBarcode) {
    var sameBarcode = allDiamonds.filter(function (d) {
      return String(d.barcode || '').trim().toLowerCase() === targetBarcode;
    }).sort(function (a, b) {
      var da = parseDayMs_(a.receivedDate) || 0;
      var db = parseDayMs_(b.receivedDate) || 0;
      if (da !== db) return da - db;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });

    if (sameBarcode.length > 1) {
      hasDuplicateBarcode = true;
      windowStartMs = parseDayMs_(targetDiamond.receivedDate);
      for (var k = 0; k < sameBarcode.length; k++) {
        if (String(sameBarcode[k].id || '').trim().toLowerCase() === targetId && k + 1 < sameBarcode.length) {
          windowEndMs = parseDayMs_(sameBarcode[k + 1].receivedDate);
          break;
        }
      }
    }
  }

  return allHistories.filter(function (h) {
    var hDiamondId = String(h.diamondId || '').trim().toLowerCase();
    var hBarcode = String(h.barcode || '').trim().toLowerCase();

    if (targetId && hDiamondId) {
      return hDiamondId === targetId;
    }

    if (targetId && targetBarcode) {
      if (hBarcode !== targetBarcode) return false;
      if (hasDuplicateBarcode) {
        var hDayMs = parseDayMs_(h.date);
        if (hDayMs !== null) {
          if (windowStartMs !== null && hDayMs < windowStartMs) return false;
          if (windowEndMs !== null && windowEndMs > (windowStartMs || 0) && hDayMs >= windowEndMs) return false;
        }
      }
      return true;
    }

    return Boolean(cleanQuery && (hBarcode === cleanQuery || hDiamondId === cleanQuery));
  });
}

function createJsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

// =========================================================================
// SECURE USER & PASSWORD MANAGEMENT (SALTED PBKDF2-HMAC-SHA256)
// =========================================================================

var PBKDF2_ITERATIONS = 10000;

function toByteArray_(bytesLike) {
  var out = [];
  for (var i = 0; i < bytesLike.length; i++) {
    var b = bytesLike[i] & 0xff;
    out.push(b > 127 ? b - 256 : b);
  }
  return out;
}

function bytesToHex_(bytes) {
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var byteVal = bytes[i];
    if (byteVal < 0) byteVal += 256;
    var byteHex = byteVal.toString(16);
    if (byteHex.length === 1) hex += '0';
    hex += byteHex;
  }
  return hex;
}

function generateRandomHex_(byteLength) {
  var seed = Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Date.now() + '|' + Math.random();
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
  var fullHex = bytesToHex_(digest);
  var targetLen = (byteLength || 16) * 2;
  while (fullHex.length < targetLen) {
    var extraSeed = fullHex + '|' + Utilities.getUuid() + '|' + Math.random();
    fullHex += bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, extraSeed, Utilities.Charset.UTF_8));
  }
  return fullHex.substring(0, targetLen);
}

function legacySha256_(plainPassword) {
  var raw = String(plainPassword || '').trim();
  if (!raw) return '';
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  return bytesToHex_(digest);
}

function stringToUtf8Bytes_(str) {
  var utf8 = unescape(encodeURIComponent(String(str || '')));
  var bytes = new Array(utf8.length);
  for (var i = 0; i < utf8.length; i++) {
    bytes[i] = utf8.charCodeAt(i) & 0xff;
  }
  return bytes;
}

var SHA256_K_ = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

var SHA256_H0_ = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

function sha256Compress_(H, W) {
  for (var i = 16; i < 64; i++) {
    var w15 = W[i - 15];
    var w2 = W[i - 2];
    var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }

  var a = H[0], b = H[1], c = H[2], d = H[3];
  var e = H[4], f = H[5], g = H[6], h = H[7];

  for (var j = 0; j < 64; j++) {
    var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    var ch = (e & f) ^ ((~e) & g);
    var temp1 = (h + S1 + ch + SHA256_K_[j] + W[j]) | 0;
    var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    var maj = (a & b) ^ (a & c) ^ (b & c);
    var temp2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) | 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) | 0;
  }

  H[0] = (H[0] + a) | 0;
  H[1] = (H[1] + b) | 0;
  H[2] = (H[2] + c) | 0;
  H[3] = (H[3] + d) | 0;
  H[4] = (H[4] + e) | 0;
  H[5] = (H[5] + f) | 0;
  H[6] = (H[6] + g) | 0;
  H[7] = (H[7] + h) | 0;
}

function sha256Continue_(initH, prefixByteLen, dataBytes, outH, W) {
  for (var i = 0; i < 8; i++) outH[i] = initH[i];
  var totalLen = prefixByteLen + dataBytes.length;
  var paddedLen = ((dataBytes.length + 9 + 63) >> 6) << 6;
  for (var offset = 0; offset < paddedLen; offset += 64) {
    for (var w = 0; w < 16; w++) {
      var word = 0;
      for (var b = 0; b < 4; b++) {
        var idx = offset + w * 4 + b;
        var byteVal = idx < dataBytes.length ? (dataBytes[idx] & 0xff) : (idx === dataBytes.length ? 0x80 : 0);
        word = (word << 8) | byteVal;
      }
      W[w] = word | 0;
    }
    if (offset + 64 === paddedLen) {
      var totalBitsHi = Math.floor((totalLen * 8) / 4294967296);
      var totalBitsLo = (totalLen * 8) >>> 0;
      W[14] = totalBitsHi | 0;
      W[15] = totalBitsLo | 0;
    }
    sha256Compress_(outH, W);
  }
}

function pbkdf2HmacSha256_(plainPassword, saltHex, iterations) {
  var pwdBytes = stringToUtf8Bytes_(plainPassword);
  var saltBytes = stringToUtf8Bytes_(saltHex);
  var W = new Int32Array(64);

  if (pwdBytes.length > 64) {
    var keyH = new Int32Array(8);
    sha256Continue_(SHA256_H0_, 0, pwdBytes, keyH, W);
    pwdBytes = [];
    for (var kh = 0; kh < 8; kh++) {
      var kw = keyH[kh];
      pwdBytes.push((kw >>> 24) & 0xff, (kw >>> 16) & 0xff, (kw >>> 8) & 0xff, kw & 0xff);
    }
  }

  var innerState = new Int32Array(SHA256_H0_);
  for (var wi = 0; wi < 16; wi++) {
    var wInner = 0;
    for (var bi = 0; bi < 4; bi++) {
      var ki = wi * 4 + bi;
      var kb = ki < pwdBytes.length ? (pwdBytes[ki] & 0xff) : 0;
      wInner = (wInner << 8) | (kb ^ 0x36);
    }
    W[wi] = wInner | 0;
  }
  sha256Compress_(innerState, W);

  var outerState = new Int32Array(SHA256_H0_);
  for (var wo = 0; wo < 16; wo++) {
    var wOuter = 0;
    for (var bo = 0; bo < 4; bo++) {
      var ko = wo * 4 + bo;
      var kbo = ko < pwdBytes.length ? (pwdBytes[ko] & 0xff) : 0;
      wOuter = (wOuter << 8) | (kbo ^ 0x5c);
    }
    W[wo] = wOuter | 0;
  }
  sha256Compress_(outerState, W);

  // U_1 = PRF(password, salt || INT_32_BE(1))
  var blockInput = saltBytes.concat([0, 0, 0, 1]);
  var uH = new Int32Array(8);
  var tmpH = new Int32Array(8);
  sha256Continue_(innerState, 64, blockInput, tmpH, W);

  // Outer finalize for 32-byte digest (64 + 32 = 96 bytes = 768 bits)
  for (var oi = 0; oi < 8; oi++) {
    uH[oi] = outerState[oi];
    W[oi] = tmpH[oi];
  }
  W[8] = 0x80000000 | 0;
  W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0;
  W[15] = 768;
  sha256Compress_(uH, W);

  var T = new Int32Array(uH);
  var iH = new Int32Array(8);

  // U_2 .. U_iterations: input is always 32 bytes (96 bytes total = 768 bits)
  for (var iter = 2; iter <= iterations; iter++) {
    for (var ii = 0; ii < 8; ii++) {
      iH[ii] = innerState[ii];
      W[ii] = uH[ii];
    }
    W[8] = 0x80000000 | 0;
    W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0;
    W[15] = 768;
    sha256Compress_(iH, W);

    for (var o2 = 0; o2 < 8; o2++) {
      uH[o2] = outerState[o2];
      W[o2] = iH[o2];
    }
    W[8] = 0x80000000 | 0;
    W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0;
    W[15] = 768;
    sha256Compress_(uH, W);

    for (var tIdx = 0; tIdx < 8; tIdx++) {
      T[tIdx] = T[tIdx] ^ uH[tIdx];
    }
  }

  var hex = '';
  for (var hIdx = 0; hIdx < 8; hIdx++) {
    var hWord = T[hIdx] >>> 0;
    var wordHex = hWord.toString(16);
    while (wordHex.length < 8) wordHex = '0' + wordHex;
    hex += wordHex;
  }
  return hex;
}

function hashPassword(plainPassword, existingSalt, iterations) {
  var raw = String(plainPassword || '').trim();
  if (!raw) return '';
  var salt = existingSalt || generateRandomHex_(16); // Unique 128-bit random salt
  var iters = iterations || PBKDF2_ITERATIONS;
  var derivedHex = pbkdf2HmacSha256_(raw, salt, iters);
  return 'pbkdf2_sha256$' + iters + '$' + salt + '$' + derivedHex;
}

function verifyPassword_(plainPassword, storedHash) {
  var raw = String(plainPassword || '').trim();
  var stored = String(storedHash || '').trim();
  if (!raw || !stored) return { valid: false, needsRehash: false };

  if (stored.indexOf('pbkdf2_sha256$') === 0) {
    var parts = stored.split('$');
    if (parts.length !== 4) return { valid: false, needsRehash: false };
    var iters = parseInt(parts[1], 10);
    var salt = parts[2];
    var expected = parts[3];
    if (!iters || iters < 1000 || !salt || !expected) return { valid: false, needsRehash: false };
    var actual = pbkdf2HmacSha256_(raw, salt, iters);
    return {
      valid: constantTimeEquals_(actual, expected),
      needsRehash: iters < PBKDF2_ITERATIONS
    };
  }

  // Backward-compatible verification for existing legacy 64-char SHA-256 records in Sheets,
  // flagged for immediate transparent upgrade to salted PBKDF2 on successful login.
  if (/^[a-f0-9]{64}$/i.test(stored)) {
    var legacyActual = legacySha256_(raw);
    return {
      valid: constantTimeEquals_(legacyActual.toLowerCase(), stored.toLowerCase()),
      needsRehash: true
    };
  }

  return { valid: false, needsRehash: false };
}

function bootstrapInitialAdminFromProps_(sheet) {
  var props = PropertiesService.getScriptProperties();
  var username = (props.getProperty('INITIAL_ADMIN_USERNAME') || '').trim();
  var password = (props.getProperty('INITIAL_ADMIN_PASSWORD') || '').trim();
  var name = (props.getProperty('INITIAL_ADMIN_NAME') || 'Admin Manager').trim();
  var email = (props.getProperty('INITIAL_ADMIN_EMAIL') || '').trim();

  if (!username || !password) {
    throw new Error(
      'Initial Admin account not configured. Set INITIAL_ADMIN_USERNAME and INITIAL_ADMIN_PASSWORD in Apps Script > Project Settings > Script Properties, then run bootstrapInitialAdmin().'
    );
  }
  if (password.length < 8) {
    throw new Error('INITIAL_ADMIN_PASSWORD must be at least 8 characters long.');
  }

  var timeInfo = getFormattedTime();
  sheet.appendRow([
    'usr-admin-' + Date.now(),
    username,
    hashPassword(password),
    'admin',
    name,
    email,
    'ACTIVE',
    timeInfo.dateStr
  ]);

  // Immediately delete the plaintext initial password from Script Properties after creation
  props.deleteProperty('INITIAL_ADMIN_PASSWORD');
  Logger.log('Initial admin "' + username + '" created securely. INITIAL_ADMIN_PASSWORD has been removed from Script Properties.');
}

function ensureUsersTable(ss) {
  if (!ss) ss = getSpreadsheet();
  var sheet = ss.getSheetByName(SHEETS.USERS);
  if (!sheet) {
    sheet = ss.insertSheet(SHEETS.USERS);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS.Users);
    var headerRange = sheet.getRange(1, 1, 1, HEADERS.Users.length);
    headerRange.setBackground('#0A192F');
    headerRange.setFontColor('#D4AF37');
    headerRange.setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  // Only bootstrap from Script Properties if NO active admin account exists in the sheet
  var existingUsers = getTableData(SHEETS.USERS, ss);
  var hasAdmin = existingUsers.some(function (u) {
    return String(u.role || '').trim().toLowerCase() === 'admin';
  });

  if (!hasAdmin) {
    bootstrapInitialAdminFromProps_(sheet);
  }

  return sheet;
}

/**
 * Run manually from the Apps Script Editor after setting INITIAL_ADMIN_USERNAME
 * and INITIAL_ADMIN_PASSWORD in Script Properties (if no admin exists yet).
 */
function bootstrapInitialAdmin() {
  var ss = getSpreadsheet();
  ensureUsersTable(ss);
}

/**
 * SECURE ADMIN PASSWORD RESET (Run directly from Google Apps Script Editor)
 * 1. Go to Project Settings > Script Properties and add:
 *    - RESET_ADMIN_NEW_PASSWORD = <strong new password, min 8 chars>
 *    - (Optional) RESET_ADMIN_USERNAME = <admin username to reset; defaults to first admin account>
 * 2. Run resetAdminPasswordFromProperties() from the Apps Script toolbar.
 * 3. Temporary reset properties are deleted immediately and all active sessions are rotated.
 */
function resetAdminPasswordFromProperties() {
  var props = PropertiesService.getScriptProperties();
  var targetUsername = (props.getProperty('RESET_ADMIN_USERNAME') || '').trim().toLowerCase();
  var newPassword = (props.getProperty('RESET_ADMIN_NEW_PASSWORD') || '').trim();

  if (!newPassword || newPassword.length < 8) {
    throw new Error('Set RESET_ADMIN_NEW_PASSWORD (minimum 8 characters) in Script Properties before running this function.');
  }

  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(SHEETS.USERS);
  if (!sheet || sheet.getLastRow() <= 1) {
    throw new Error('Users sheet has no existing accounts. Run bootstrapInitialAdmin() instead.');
  }

  var users = getTableData(SHEETS.USERS, ss);
  var target = null;
  for (var i = 0; i < users.length; i++) {
    var isRoleAdmin = String(users[i].role || '').trim().toLowerCase() === 'admin';
    if (targetUsername) {
      if (String(users[i].username || '').trim().toLowerCase() === targetUsername) {
        target = users[i];
        break;
      }
    } else if (isRoleAdmin) {
      target = users[i];
      break;
    }
  }

  if (!target) {
    throw new Error('Target admin account not found in Users sheet.');
  }

  updateRowInSheet(SHEETS.USERS, 'id', target.id, {
    passwordHash: hashPassword(newPassword)
  });

  // Rotate signing secret so all existing tokens issued with old credentials are revoked
  props.setProperty('SESSION_SIGNING_SECRET', generateRandomHex_(32));

  // Immediately delete temporary reset properties
  props.deleteProperty('RESET_ADMIN_NEW_PASSWORD');
  props.deleteProperty('RESET_ADMIN_USERNAME');
  props.deleteProperty('INITIAL_ADMIN_PASSWORD');

  Logger.log('Password rotated securely with salted PBKDF2-HMAC-SHA256 for admin "' + target.username + '". Temporary reset properties removed.');
}

function getUsers() {
  ensureUsersTable();
  var users = getTableData(SHEETS.USERS);
  return users.map(function (u) {
    return {
      id: u.id,
      username: u.username,
      name: u.name,
      role: u.role || 'worker',
      email: u.email || '',
      status: u.status || 'ACTIVE',
      createdAt: u.createdAt || ''
    };
  });
}

function loginUser(data) {
  ensureUsersTable();
  var username = String(data.username || '').trim().toLowerCase();
  var password = String(data.password || '').trim();

  if (!username || !password) {
    return { success: false, message: 'Username and password are required.' };
  }

  var users = getTableData(SHEETS.USERS);
  var found = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].username).trim().toLowerCase() === username) {
      found = users[i];
      break;
    }
  }

  if (!found) {
    return { success: false, message: 'Invalid username or password!' };
  }

  if (found.status && String(found.status).trim().toUpperCase() !== 'ACTIVE') {
    return { success: false, message: 'This account has been deactivated. Contact Admin.' };
  }

  var check = verifyPassword_(password, found.passwordHash);
  if (!check.valid) {
    return { success: false, message: 'Invalid username or password!' };
  }

  // Upgrade legacy unsalted or lower-iteration hashes seamlessly on login
  if (check.needsRehash) {
    try {
      updateRowInSheet(SHEETS.USERS, 'id', found.id, {
        passwordHash: hashPassword(password)
      });
    } catch (rehashErr) {}
  }

  var userPayload = {
    id: found.id,
    username: found.username,
    name: found.name,
    role: String(found.role || 'worker').trim().toLowerCase(),
    email: found.email || '',
    workerId: found.workerId || '',
    status: found.status || 'ACTIVE'
  };

  return {
    success: true,
    user: userPayload,
    sessionToken: signSessionToken_(userPayload)
  };
}

function createUser(data) {
  ensureUsersTable();
  var username = String(data.username || '').trim();
  var password = String(data.password || '').trim();
  var name = String(data.name || '').trim();
  var role = String(data.role || 'worker').trim().toLowerCase();
  var email = String(data.email || '').trim();

  if (!username) return { success: false, message: 'User ID is required.' };
  if (!password || password.length < 4) return { success: false, message: 'Password must be at least 4 characters.' };
  if (!name) return { success: false, message: 'Full Name is required.' };
  if (['admin', 'supervisor', 'worker'].indexOf(role) === -1) {
    return { success: false, message: 'Invalid role specified.' };
  }

  var users = getTableData(SHEETS.USERS);
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].username).trim().toLowerCase() === username.toLowerCase()) {
      return { success: false, message: 'User ID "' + username + '" already exists in database!' };
    }
  }

  var timeInfo = getFormattedTime();
  var newUser = {
    id: 'usr-' + Date.now(),
    username: username,
    passwordHash: hashPassword(password),
    role: role,
    name: name,
    email: email,
    status: 'ACTIVE',
    createdAt: timeInfo.dateStr
  };

  appendRowToSheet(SHEETS.USERS, newUser);
  return {
    success: true,
    message: 'User account "' + username + '" created securely in database!',
    user: {
      id: newUser.id,
      username: newUser.username,
      role: newUser.role,
      name: newUser.name,
      email: newUser.email,
      createdAt: newUser.createdAt
    }
  };
}

function changeUserPassword(data) {
  ensureUsersTable();
  var username = String(data.username || '').trim().toLowerCase();
  var newPassword = String(data.newPassword || '').trim();

  if (!username) return { success: false, message: 'User ID is required.' };
  if (!newPassword || newPassword.length < 4) return { success: false, message: 'New password must be at least 4 characters.' };

  var users = getTableData(SHEETS.USERS);
  var target = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].username || '').trim().toLowerCase() === username) {
      target = users[i];
      break;
    }
  }
  if (!target) return { success: false, message: 'User "' + username + '" not found in database.' };

  var newHash = hashPassword(newPassword);
  updateRowInSheet(SHEETS.USERS, 'id', target.id, {
    passwordHash: newHash
  });

  return { success: true, message: 'Password for "' + target.username + '" successfully updated in database!' };
}

function changeUserId(data) {
  ensureUsersTable();
  var oldUsername = String(data.oldUsername || '').trim().toLowerCase();
  var newUsername = String(data.newUsername || '').trim();

  if (!newUsername) return { success: false, message: 'New User ID cannot be empty.' };

  var users = getTableData(SHEETS.USERS);
  var target = null;
  var conflict = false;
  for (var i = 0; i < users.length; i++) {
    var uname = String(users[i].username || '').trim().toLowerCase();
    if (uname === oldUsername) target = users[i];
    if (uname === newUsername.toLowerCase()) conflict = true;
  }
  if (!target) return { success: false, message: 'Original User ID not found in database.' };
  if (conflict) {
    return { success: false, message: 'User ID "' + newUsername + '" is already taken in database!' };
  }

  updateRowInSheet(SHEETS.USERS, 'id', target.id, {
    username: newUsername
  });

  return { success: true, message: 'User ID changed to "' + newUsername + '" in database!' };
}

function deleteUser(data) {
  ensureUsersTable();
  var username = String(data.username || '').trim().toLowerCase();
  var users = getTableData(SHEETS.USERS);

  var adminCount = 0;
  var target = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].role || '').trim().toLowerCase() === 'admin') adminCount++;
    if (String(users[i].username).trim().toLowerCase() === username) {
      target = users[i];
    }
  }

  if (!target) return { success: false, message: 'User not found in database.' };
  if (String(target.role || '').trim().toLowerCase() === 'admin' && adminCount <= 1) {
    return { success: false, message: 'Cannot delete the only remaining Admin account in database!' };
  }

  deleteRowFromSheet(SHEETS.USERS, 'id', target.id);
  return { success: true, message: 'User "' + target.username + '" deleted from database.' };
}

function verifyAdminAccess(data) {
  var inputKey = String((data && data.key) || '').trim();
  if (!inputKey) return { success: false, message: 'Security key or admin password is required.' };

  // Check 1: Matches optional ADMIN_PORTAL_KEY stored solely in Script Properties
  var cfg = getScriptConfig_();
  if (cfg.adminPortalKey && constantTimeEquals_(inputKey, cfg.adminPortalKey)) {
    var portalSessionUser = {
      id: 'usr-admin-portal',
      username: 'admin-portal',
      role: 'admin',
      name: 'Admin Portal',
      isPortalSession: true
    };
    return {
      success: true,
      sessionToken: signSessionToken_(portalSessionUser)
    };
  }

  // Check 2: Matches any active Admin account's salted PBKDF2 hash in Users table
  ensureUsersTable();
  var users = getTableData(SHEETS.USERS);
  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if (
      String(u.role || '').trim().toLowerCase() === 'admin' &&
      (!u.status || String(u.status).trim().toUpperCase() === 'ACTIVE')
    ) {
      var check = verifyPassword_(inputKey, u.passwordHash);
      if (check.valid) {
        if (check.needsRehash) {
          try {
            updateRowInSheet(SHEETS.USERS, 'id', u.id, { passwordHash: hashPassword(inputKey) });
          } catch (rehashErr) {}
        }
        return {
          success: true,
          sessionToken: signSessionToken_(u)
        };
      }
    }
  }

  return { success: false, message: 'Invalid security key or admin password!' };
}


