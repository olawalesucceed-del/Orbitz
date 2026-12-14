/**
 * Scoutrix — Main App Router & Shared Utilities
 */

let API = '';
function isLocalNetwork(hostname) {
    if (!hostname) return true;
    return hostname === 'localhost' || 
           hostname === '127.0.0.1' || 
           hostname.endsWith('.local') ||
           /^192\.168\./.test(hostname) ||
           /^10\./.test(hostname) ||
           /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname);
}

if (window.location.protocol === 'file:') {
    API = 'http://localhost:8000';
} else if (isLocalNetwork(window.location.hostname)) {
    if (window.location.port !== '8000') {
        API = window.location.protocol + '//' + window.location.hostname + ':8000';
    }
} else if (window.location.hostname.endsWith('.onrender.com')) {
    // Served directly by the Render FastAPI backend — use same origin
    API = '';
} else {
    // Production (e.g. Vercel frontend talking to Render backend)
    API = 'https://orbitz.onrender.com';
}
function getFullAvatarUrl(path) {
    if (!path) return null;
    if (path.startsWith('http')) return path;
    return API + (path.startsWith('/') ? '' : '/') + path;
}
let ws = null;
let wsReconnectTimer = null;
let currentUser = null;
let currentToken = localStorage.getItem('token');

// Auth states for Step 2
let loginPhoneCodeHash = null;
let loginPhoneNumber = null;

// ─── Router ────────────────────────────────────────────────────────────────
const pages = {
  dashboard: () => window.renderDashboard,
  broadcast: () => window.renderBroadcast,
  settings:  () => window.renderSettings,
};

function navigate(page) {
  if (!currentToken) { showAuth(); return; }

  const hb = document.getElementById('hamburger');
  if (hb) hb.style.display = '';
  const topBar = document.getElementById('top-bar');
  if (topBar) topBar.style.display = '';
  const sidebar = document.getElementById('sidebar');
  if (sidebar) sidebar.style.display = '';

  // Update nav highlight
  document.querySelectorAll('.nav-item').forEach(el =>
    el.classList.toggle('active', el.dataset.page === page)
  );
  
  const topTitle = document.getElementById('top-bar-title');
  if (topTitle) {
      topTitle.textContent = page.charAt(0).toUpperCase() + page.slice(1);
  }

  const container = document.getElementById('page-container');
  if (!container) return;

  // Show loading spinner
  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;height:60vh;flex-direction:column;gap:20px;animation:fadeIn 0.5s ease">
      <div class="spinner" style="width:48px;height:48px;border-width:4px"></div>
      <div style="font-size:14px;font-weight:700;color:var(--accent-primary);letter-spacing:0.1em;text-transform:uppercase">
        Loading ${page}...
      </div>
    </div>
  `;

  window.location.hash = page;

  // Poll until the render function is available (up to 2s)
  let attempts = 0;
  const maxAttempts = 20;

  function tryRender() {
    const renderFn = pages[page] ? pages[page]() : null;

    if (typeof renderFn === 'function') {
      container.innerHTML = '';
      renderFn(container);
      return;
    }

    attempts++;
    if (attempts < maxAttempts) {
      setTimeout(tryRender, 100);
    } else {
      // Give up and show a friendly error
      container.innerHTML = `
        <div class="card" style="margin-top:40px;text-align:center;padding:60px;max-width:500px;margin-left:auto;margin-right:auto;">
          <div style="font-size:48px;margin-bottom:20px;">⚠️</div>
          <h2 style="color:var(--danger);margin-bottom:12px;">Module Load Failure</h2>
          <p style="color:var(--text-secondary);margin-bottom:24px;">
            The <strong>${page}</strong> module could not be initialized.<br>
            Try a hard refresh (<kbd>Ctrl+Shift+R</kbd>) to reload all scripts.
          </p>
          <button class="btn btn-primary" onclick="location.reload(true)">🔄 Reload Page</button>
        </div>`;
    }
  }

  // Start first attempt after small delay to let browser parse remaining scripts
  setTimeout(tryRender, 80);
}


// ─── WebSocket ──────────────────────────────────────────────────────────────
function connectWS() {
  if (ws && ws.readyState === WebSocket.OPEN) return;
  // Derive WS URL from the same API base so it works in all environments
  // (file://, localhost, and production where frontend & backend are on different hosts)
  const wsBase = API
    ? API.replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://')
    : (window.location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + window.location.host;
  ws = new WebSocket(`${wsBase}/ws`);

  ws.onopen = () => {
    const wsInd = document.getElementById('ws-indicator');
    if (wsInd) wsInd.style.opacity = '1';
    const dot = document.getElementById('status-dot');
    const txt = document.getElementById('status-text');
    if (dot) { dot.classList.add('connected'); dot.classList.remove('disconnected'); }
    if (txt) txt.textContent = 'Connected';
    clearTimeout(wsReconnectTimer);
  };

  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      handleWSMessage(msg);
    } catch {}
  };

  ws.onclose = () => {
    const wsInd = document.getElementById('ws-indicator');
    if (wsInd) wsInd.style.opacity = '0.3';
    const dot = document.getElementById('status-dot');
    const txt = document.getElementById('status-text');
    if (dot) { dot.classList.remove('connected'); dot.classList.add('disconnected'); }
    if (txt) txt.textContent = currentToken ? 'Reconnecting...' : 'Disconnected';
    if (currentToken) wsReconnectTimer = setTimeout(connectWS, 5000);
  };

  ws.onerror = () => ws.close();
}

function handleWSMessage(msg) {
  switch (msg.type) {
    case 'new_lead':
      showToast(`📍 Lead Captured: @${msg.username}`, 'success');
      refreshCurrentPage();
      break;
    case 'message_sent':
      showToast(`📨 Outreach sequence deployed: @${msg.username}`, 'info');
      break;
    case 'new_reply':
      showToast(`💬 Inbound comms from @${msg.username}`, 'success');
      addActivityItem({ icon: '💬', text: `Reply from @${msg.username}`, class: 'success' });
      break;
    case 'scan_complete':
      showToast(`✅ Sector scan finished: ${msg.new_leads} identities found.`, 'success');
      addActivityItem({ icon: '✅', text: `Scan complete: ${msg.new_leads} new leads`, class: 'success' });
      refreshCurrentPage();
      break;
    case 'flood_wait':
      showToast(`⚠️ Rate limit hit. Cooling down for ${msg.seconds}s.`, 'warning');
      break;
  }
}

function refreshCurrentPage() {
  const page = window.location.hash.replace('#', '') || 'dashboard';
  if (page === 'dashboard' && window._dashboardRefresh) window._dashboardRefresh();
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
window.escapeHtml = escapeHtml;

function addActivityItem({ icon, text, class: cls }) {
  const feed = document.getElementById('activity-feed');
  if (!feed) return;
  const item = document.createElement('div');
  item.className = `activity-item ${cls || ''}`;
  const now = new Date();
  item.innerHTML = `
    <span class="activity-icon">${icon}</span>
    <div style="flex:1">
        <span class="activity-text">${escapeHtml(text)}</span>
        <div class="activity-time">${now.toLocaleTimeString()}</div>
    </div>
  `;
  feed.prepend(item);
  if (feed.children.length > 25) feed.removeChild(feed.lastChild);
}

// ─── Shared Fetch ───────────────────────────────────────────────────────────
async function apiFetch(path, options = {}) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (currentToken) headers['Authorization'] = `Bearer ${currentToken}`;
    const res = await fetch(`${API}${path}`, { ...options, headers: { ...headers, ...options.headers } });
    if (res.status === 401) { logout(); return { success: false, _status: 401, error: 'Session Expired' }; }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      return {
        success: false,
        _status: res.status,
        error: res.status >= 500
          ? 'Server is starting up. Please retry in a few seconds.'
          : `Unexpected server response (HTTP ${res.status})`
      };
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      data._status = res.status;
    }
    return data;
  } catch (e) {
    console.error("apiFetch error:", e);
    return { success: false, error: `Connection Error: ${e.message}` };
  }
}

// ─── Toast ──────────────────────────────────────────────────────────────────
function showToast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  toast.innerHTML = `<span>${icons[type] || 'ℹ️'}</span><span style="font-weight:600">${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.animation = 'toastIn 0.4s ease reverse forwards';
    setTimeout(() => toast.remove(), 400);
  }, duration);
}

// ─── Auth ───────────────────────────────────────────────────────────────────
let qrPollInterval = null;
let currentQrToken = null;
let qrAutoRefreshCount = 0;

function showAuth() {
  const overlay = document.getElementById('auth-overlay');
  if (overlay) {
    overlay.style.display = 'flex';
    document.getElementById('auth-phone-form').style.display = 'none';
    document.getElementById('auth-code-form').style.display = 'none';
    document.getElementById('auth-qr-section').style.display = 'flex';

    const hb = document.getElementById('hamburger');
    if (hb) hb.style.display = 'none';
    const topBar = document.getElementById('top-bar');
    if (topBar) topBar.style.display = 'none';
    const sidebar = document.getElementById('sidebar');
    if (sidebar) sidebar.style.display = 'none';
    

    // Play/replay the ocean ship video — mobile-safe
    const video = overlay.querySelector('video');
    if (video) {
      video.currentTime = 0;
      video.muted = true;
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          // Autoplay blocked (e.g. iOS without gesture) — try on first touch
          const tryPlay = () => { video.play().catch(() => {}); document.removeEventListener('touchstart', tryPlay); };
          document.addEventListener('touchstart', tryPlay, { once: true });
        });
      }
    }

    // Reset Tabs for Light Theme
    const tabQr = document.getElementById('tab-qr');
    const tabPhone = document.getElementById('tab-phone');
    if (tabQr && tabPhone) {
        tabQr.style.background = '#ffffff';
        tabQr.style.color = '#0f172a';
        tabQr.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)';
        tabPhone.style.background = 'transparent';
        tabPhone.style.color = '#64748b';
        tabPhone.style.boxShadow = 'none';
    }
    
    qrAutoRefreshCount = 0;
    startQrFlow();
  }
}

window.logout = function logout() {
  try {
    localStorage.removeItem('token');
    localStorage.removeItem('last_active_account');
    sessionStorage.removeItem('advisory_2027_shown');
  } catch(e) {}

  currentToken = null;
  currentQrToken = null;
  qrAutoRefreshCount = 0;

  if (qrPollInterval) {
    clearInterval(qrPollInterval);
    qrPollInterval = null;
  }
  clearTimeout(wsReconnectTimer);
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch(e) {}
    ws = null;
  }

  const pageContainer = document.getElementById('page-container');
  if (pageContainer) pageContainer.innerHTML = '';
  const modal = document.getElementById('billing-advisory-modal');
  if (modal) modal.style.display = 'none';

  if (window.location.protocol !== 'file:' && window.history && window.history.replaceState) {
    window.history.replaceState(null, '', '/');
  } else {
    window.location.hash = '';
  }

  showAuth();
};

// ─── Dual Auth Tabs ─────────────────────────────────────────────────────────
document.getElementById('tab-qr')?.addEventListener('click', () => {
    document.getElementById('auth-qr-section').style.display = 'flex';
    document.getElementById('auth-phone-form').style.display = 'none';
    document.getElementById('auth-code-form').style.display = 'none';
    
    const tabQr = document.getElementById('tab-qr');
    const tabPhone = document.getElementById('tab-phone');
    tabQr.style.background = '#ffffff';
    tabQr.style.color = '#0f172a';
    tabQr.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)';
    tabPhone.style.background = 'transparent';
    tabPhone.style.color = '#64748b';
    tabPhone.style.boxShadow = 'none';
    
    startQrFlow();
});

document.getElementById('tab-phone')?.addEventListener('click', () => {
    document.getElementById('auth-qr-section').style.display = 'none';
    document.getElementById('auth-phone-form').style.display = 'block';
    document.getElementById('auth-code-form').style.display = 'none';
    
    const tabQr = document.getElementById('tab-qr');
    const tabPhone = document.getElementById('tab-phone');
    tabPhone.style.background = '#ffffff';
    tabPhone.style.color = '#0f172a';
    tabPhone.style.boxShadow = '0 1px 3px rgba(0,0,0,0.1)';
    tabQr.style.background = 'transparent';
    tabQr.style.color = '#64748b';
    tabQr.style.boxShadow = 'none';
    
    if(qrPollInterval) clearInterval(qrPollInterval);
});

// ─── QR Auth Flow ───────────────────────────────────────────────────────────
async function startQrFlow() {
    if (qrPollInterval) {
        clearInterval(qrPollInterval);
        qrPollInterval = null;
    }
    const container = document.getElementById('qr-code-container');
    const loader = document.getElementById('qr-loader');
    const expiredOverlay = document.getElementById('qr-expired-overlay');
    const form2fa = document.getElementById('qr-2fa-form');
    
    if (expiredOverlay) expiredOverlay.style.display = 'none';
    if (form2fa) form2fa.style.display = 'none';
    if (!container) return;
    
    container.innerHTML = '<div style="display:flex;flex-direction:column;align-items:center;gap:12px;"><div class="spinner" style="width:44px;height:44px;border-width:3px;border-top-color:#0284c7;"></div><span id="qr-loading-hint" style="font-size:12px;color:#64748b;font-weight:600;">Generating QR...</span></div>';
    if (loader) loader.style.display = 'none';

    const slowTimer = setTimeout(() => {
        const hint = document.getElementById('qr-loading-hint');
        if (hint) hint.textContent = 'Connecting to server (may take a moment if waking up)...';
    }, 3000);
    
    try {
        let res = await apiFetch('/auth/qr/start', { method: 'POST' });
        if ((!res || !res.success) && (!res?._status || res._status >= 500)) {
            await new Promise(r => setTimeout(r, 1500));
            res = await apiFetch('/auth/qr/start', { method: 'POST' });
        }
        clearTimeout(slowTimer);
        if (res && res.success) {
            container.innerHTML = '';
            if (typeof QRCode === 'undefined') {
                container.innerHTML = '<div style="color:#ef4444;font-size:14px;padding:12px;font-weight:600;text-align:center;">QR library failed to load.<br>Please refresh the page.</div>';
                return;
            }

            new QRCode(container, {
                text: res.url,
                width: 256,
                height: 256,
                colorDark: "#000000",
                colorLight: "#ffffff",
                correctLevel: QRCode.CorrectLevel.M
            });
            currentQrToken = res.token_id;
            if (loader) loader.style.display = 'inline-flex';
            
            // Start Polling every 2s
            qrPollInterval = setInterval(pollQrStatus, 2000);
        } else {
            const errMsg = escapeHtml(res?.detail || res?.error || 'QR generation failed');
            container.innerHTML = `<div style="color:#ef4444;font-size:14px;padding:16px;text-align:center;font-weight:600;">${errMsg}<br><br><button onclick="startQrFlow()" class="qr-refresh-action-btn" style="margin:0 auto;">Retry</button></div>`;
            showToast(res?.detail || res?.error || 'QR generation failed', 'error');
        }
    } catch (e) {
        clearTimeout(slowTimer);
        container.innerHTML = '<div style="color:#ef4444;font-size:14px;padding:16px;text-align:center;font-weight:600;">Cannot connect to backend server.<br><span style="font-size:12px;font-weight:400;color:#64748b;">Please retry in a few seconds.</span><br><br><button onclick="startQrFlow()" class="qr-refresh-action-btn" style="margin:0 auto;">Retry</button></div>';
    }
}

async function pollQrStatus() {
    if (!currentQrToken) return;
    try {
        const res = await apiFetch(`/auth/qr/status/${currentQrToken}`);
        if (res && res.status === 'success') {
            clearInterval(qrPollInterval);
            qrPollInterval = null;
            qrAutoRefreshCount = 0;
            localStorage.setItem('token', res.access_token);
            currentToken = res.access_token;
            document.getElementById('auth-overlay').style.display = 'none';
            showToast('Login successful! Welcome to Scoutrix.', 'success');
            connectWS();
            navigate('dashboard');
            setTimeout(show2027AdvisoryModal, 400);
        } else if (res && res.status === 'password_needed') {
            // Two-Factor Authentication required for this Telegram account
            clearInterval(qrPollInterval);
            qrPollInterval = null;
            const loader = document.getElementById('qr-loader');
            if (loader) loader.style.display = 'none';
            const form2fa = document.getElementById('qr-2fa-form');
            if (form2fa) {
                form2fa.style.display = 'block';
                const passInput = document.getElementById('qr-2fa-password');
                if (passInput) passInput.focus();
            }
            showToast('Two-factor authentication required. Enter your password below.', 'info');
        } else if (res && (res.status === 'timeout' || res.status === 'failed' || res._status === 404)) {
            clearInterval(qrPollInterval);
            qrPollInterval = null;
            if (res.status === 'timeout' && qrAutoRefreshCount < 2) {
                qrAutoRefreshCount++;
                startQrFlow();
                return;
            }
            const expiredOverlay = document.getElementById('qr-expired-overlay');
            if (expiredOverlay) {
                expiredOverlay.style.display = 'flex';
            } else {
                showToast('QR code expired. Refreshing...', 'warning');
                startQrFlow();
            }
        }
    } catch (e) {
        // Ignore minor network hiccups during polling
    }
}

// Handle QR 2FA submission
document.getElementById('qr-2fa-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const passInput = document.getElementById('qr-2fa-password');
    const btn = document.getElementById('qr-2fa-submit');
    const password = passInput ? passInput.value.trim() : '';

    if (!password) {
        showToast('Please enter your 2FA password', 'warning');
        return;
    }

    btn.disabled = true;
    btn.innerHTML = '<div class="spinner" style="width:18px;height:18px;margin-right:10px"></div> VERIFYING...';

    try {
        const res = await apiFetch('/auth/qr/2fa', {
            method: 'POST',
            body: JSON.stringify({
                token_id: currentQrToken,
                password: password
            })
        });

        if (res && res.access_token) {
            localStorage.setItem('token', res.access_token);
            currentToken = res.access_token;
            document.getElementById('auth-overlay').style.display = 'none';
            showToast('Login successful! Welcome to Scoutrix.', 'success');
            connectWS();
            navigate('dashboard');
            setTimeout(show2027AdvisoryModal, 400);
        } else {
            showToast(res?.detail || res?.error || 'Invalid 2FA password', 'error');
        }
    } catch (err) {
        showToast('Network error during 2FA verification.', 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Complete Verification & Login →';
    }
});

// Refresh button on QR expired overlay
document.getElementById('qr-reload-btn')?.addEventListener('click', () => {
    qrAutoRefreshCount = 0;
    startQrFlow();
});

// Step 1: Request Code (Phone Flow)
document.getElementById('auth-phone-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const rawPhone = document.getElementById('auth-phone').value.trim().replace(/[\s\-()]/g, '');
  const countryCode = (typeof selectedCountryCode !== 'undefined' && selectedCountryCode) ? selectedCountryCode : '+1';
  
  // Build full phone: country code + local number (strip leading zeros)
  const fullPhone = countryCode + rawPhone.replace(/^0+/, '');
  const btn = document.getElementById('auth-phone-submit');
  
  if (!rawPhone) {
    showToast('Please enter your phone number', 'warning');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<div class="spinner" style="width:18px;height:18px;margin-right:10px"></div> SENDING...';

  try {
    const res = await apiFetch('/auth/request-login', {
      method: 'POST',
      body: JSON.stringify({ phone: fullPhone })
    });

    if (res && res.success) {
      loginPhoneCodeHash = res.phone_code_hash;
      loginPhoneNumber = fullPhone;
      
      document.getElementById('auth-phone-form').style.display = 'none';
      document.getElementById('auth-code-form').style.display = 'block';
      showToast('Code sent to your Telegram app!', 'success');
    } else {
      showToast(res?.detail || res?.error || 'Failed to send code.', 'error');
    }
  } catch (err) {
    showToast('Network error while requesting code.', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send Code →';
  }
});

// Step 2: Verify Code
document.getElementById('auth-code-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = document.getElementById('auth-code').value.trim();
  const password = document.getElementById('auth-password').value.trim();
  const btn = document.getElementById('auth-code-submit');

  if (!code) {
    showToast('Please enter the verification code', 'warning');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<div class="spinner" style="width:18px;height:18px;margin-right:10px"></div> VERIFYING...';

  try {
    const res = await apiFetch('/auth/verify-login', {
      method: 'POST',
      body: JSON.stringify({
        phone: loginPhoneNumber,
        code: code,
        phone_code_hash: loginPhoneCodeHash,
        password: password || undefined
      })
    });

    if (res && res.access_token) {
      localStorage.setItem('token', res.access_token);
      currentToken = res.access_token;
      document.getElementById('auth-overlay').style.display = 'none';
      showToast('Login successful! Welcome to Scoutrix.', 'success');
      connectWS();
      navigate('dashboard');
      setTimeout(show2027AdvisoryModal, 400);
    } else {
      const errorMsg = (res?.detail || res?.error || '').toLowerCase();
      if (errorMsg.includes('2fa') || errorMsg.includes('two-step') || errorMsg.includes('password is required')) {
        document.getElementById('auth-password-group').style.display = 'block';
        showToast('Two-factor authentication required. Please enter your password below.', 'info');
      } else {
        showToast(res?.detail || res?.error || 'Login verification failed.', 'error');
      }
    }
  } catch (err) {
    showToast('Network error during verification.', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirm & Login →';
  }
});

document.getElementById('auth-back-btn')?.addEventListener('click', () => {
    document.getElementById('auth-code-form').style.display = 'none';
    document.getElementById('auth-phone-form').style.display = 'block';
    document.getElementById('auth-password-group').style.display = 'none';
});

// ─── 2027 Commercial Advisory Modal ──────────────────────────────────────────
window.show2027AdvisoryModal = function() {
  const modal = document.getElementById('billing-advisory-modal');
  if (!modal) return;
  modal.style.display = 'flex';

  const btn = document.getElementById('btn-ack-advisory');
  if (btn) {
    btn.onclick = () => {
      modal.style.display = 'none';
      sessionStorage.setItem('advisory_2027_shown', 'true');
    };
  }
};

// ─── Init ───────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(el.dataset.page);
      document.getElementById('sidebar').classList.remove('open');
    });
  });

  document.getElementById('hamburger').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  // Global helper for other modules
  window.getActiveAccountId = () => {
    const list = document.getElementById('settings-account-list');
    if (list && list.value) return parseInt(list.value);
    const last = localStorage.getItem('last_active_account');
    if (last) return parseInt(last);
    return null;
  };


  if (currentToken) {
    connectWS();
    navigate(window.location.hash.replace('#', '') || 'dashboard');
    if (sessionStorage.getItem('advisory_2027_shown') !== 'true') {
      setTimeout(show2027AdvisoryModal, 500);
    }
  } else {
    showAuth();
  }

  initParticleAnimation(); 
});

// Re-implementing simplified particle animation (Same as before but cleaned up)
function initParticleAnimation() {
    const canvas = document.getElementById('auth-particles');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let particles = [];
    const resize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    window.addEventListener('resize', resize);
    resize();
    for(let i=0; i<40; i++) particles.push({ x: Math.random()*canvas.width, y: Math.random()*canvas.height, vx: (Math.random()-0.5)*0.5, vy: (Math.random()-0.5)*0.5, r: 2 });
    function animate() {
        ctx.clearRect(0,0,canvas.width,canvas.height);
        particles.forEach(p => {
            p.x += p.vx; p.y += p.vy;
            if(p.x<0||p.x>canvas.width) p.vx*=-1;
            if(p.y<0||p.y>canvas.height) p.vy*=-1;
            ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI*2); ctx.fillStyle = 'rgba(59,130,246,0.2)'; ctx.fill();
        });
        requestAnimationFrame(animate);
    }
    animate();
}

function timeAgo(iso) {
    if (!iso) return '—';
    const diff = Date.now() - new Date(iso + (iso.endsWith('Z') ? '' : 'Z'));
    const m = Math.floor(diff/60000);
    if(m<1) return 'now';
    if(m<60) return m+'m';
    const h = Math.floor(m/60);
    if(h<24) return h+'h';
    return Math.floor(h/24)+'d';
}

function scoreClass(s) { return s>=50?'score-high':(s>=20?'score-med':'score-low'); }
