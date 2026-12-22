// Puente entre Armario y Firebase: guarda tu ropa en Firestore, usa Gemini (Firebase AI Logic)
// y te da una cuenta (invitado o Google). Reemplaza lo que en Claude hacía la plataforma.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInAnonymously, GoogleAuthProvider,
  linkWithPopup, linkWithRedirect, signInWithCredential, getRedirectResult, signOut
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, deleteDoc, onSnapshot
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { getAI, getGenerativeModel, GoogleAIBackend } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-ai.js';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app-check.js';
import { firebaseConfig } from './firebase-config.js';

const MODELO = 'gemini-3.8-flash';

const app = initializeApp(firebaseConfig);
// App Check: prueba que los pedidos a la IA vienen de esta app (reCAPTCHA, invisible).
const RECAPTCHA_SITE_KEY = '6LfRm04uAAAAANOOs0CqNFA0QRTymc8UTGahhOe6';
try {
  initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY), isTokenAutoRefreshEnabled: true });
} catch (e) { console.error('App Check no se pudo iniciar', e); }
const auth = getAuth(app);
let fs;
try {
  fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch {
  fs = initializeFirestore(app, {});
}

/* ---------- cuenta ---------- */
let userNow = null;
const listo = new Promise(res => {
  onAuthStateChanged(auth, u => {
    userNow = u;
    if (u) res(u);
    else signInAnonymously(auth).catch(e => console.error('No pude entrar como invitado', e));
  });
});

async function cambiarACuentaExistente(err) {
  const cred = GoogleAuthProvider.credentialFromError(err);
  if (!cred) throw err;
  if (!confirmar('Esa cuenta de Google ya tiene un armario guardado. Vas a ver ese armario y lo que cargaste como invitado en este celu queda acá. ¿Seguir?')) return;
  await signInWithCredential(auth, cred);
  location.reload();
}
function confirmar(t) { try { return window.confirm(t); } catch { return true; } }

getRedirectResult(auth).catch(e => {
  if (e?.code === 'auth/credential-already-in-use') cambiarACuentaExistente(e).catch(() => {});
});

async function conectarGoogle() {
  const prov = new GoogleAuthProvider();
  const u = auth.currentUser || await listo;
  try {
    await linkWithPopup(u, prov);
  } catch (e) {
    if (e?.code === 'auth/credential-already-in-use') return cambiarACuentaExistente(e);
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e?.code)) return linkWithRedirect(u, prov);
    if (e?.code === 'auth/popup-closed-by-user') return;
    throw e;
  }
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
window.armarioCuenta = {
  render(el) {
    if (!el) return;
    const u = auth.currentUser;
    const google = u && !u.isAnonymous;
    const mail = google ? (u.email || u.displayName || 'tu cuenta de Google') : '';
    el.innerHTML = `<p class="lab">Tu cuenta</p>
      <div class="perm" style="border:0;padding:0">
        <div><b>${google ? 'Conectado con Google' : 'Invitado'}</b><span>${google ? esc(mail) + '. Tu armario se guarda en tu cuenta y lo ves en cualquier celu.' : 'Tu armario se guarda en este celu. Conectá Google para no perderlo si cambiás de celu.'}</span></div>
        ${google ? '<button type="button" class="btn sm" id="cu-salir">Cerrar sesión</button>' : '<button type="button" class="btn sm pri" id="cu-google">Conectar con Google</button>'}
      </div><div class="status" id="cu-st"></div>`;
    const st = el.querySelector('#cu-st');
    el.querySelector('#cu-google')?.addEventListener('click', async () => {
      st.textContent = 'Abriendo Google…';
      try { await conectarGoogle(); st.textContent = ''; this.render(el); }
      catch (e) { st.textContent = 'No se pudo conectar con Google.'; console.error(e); }
    });
    el.querySelector('#cu-salir')?.addEventListener('click', async () => {
      if (!confirmar('¿Cerrar sesión? Vas a entrar como invitado con un armario vacío hasta que vuelvas a conectar Google.')) return;
      await signOut(auth); location.reload();
    });
  }
};

/* ---------- base de datos ---------- */
const limpio = o => JSON.parse(JSON.stringify(o));
const conTiempo = p => Promise.race([p, new Promise(r => setTimeout(r, 4000))]);
const db = {
  collection: path => ({
    onSnapshot: (cb, err) => onSnapshot(collection(fs, path),
      s => cb({ docs: s.docs.map(d => ({ id: d.id, data: () => d.data() })), metadata: { fromCache: s.metadata.fromCache } }),
      e => { console.error(e); err && err(e); })
  }),
  doc: path => ({
    set: o => conTiempo(setDoc(doc(fs, path), limpio(o))),
    delete: () => conTiempo(deleteDoc(doc(fs, path)))
  })
};

/* ---------- fotos: se guardan comprimidas dentro de cada prenda ---------- */
function achicar(blob, max, q) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const r = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(img.src);
      res(c.toDataURL('image/jpeg', q));
    };
    img.onerror = rej; img.src = URL.createObjectURL(blob);
  });
}
const assets = {
  async upload(blob) {
    let url = await achicar(blob, 720, .8);
    if (url.length > 600000) url = await achicar(blob, 520, .7);
    return { id: url, url, sizeBytes: url.length, contentType: 'image/jpeg' };
  }
};

/* ---------- IA (Gemini con Firebase AI Logic) ---------- */
const ai = getAI(app, { backend: new GoogleAIBackend() });
const mBase = getGenerativeModel(ai, { model: MODELO });
const mJson = getGenerativeModel(ai, { model: MODELO, generationConfig: { responseMimeType: 'application/json' } });
const mWeb = getGenerativeModel(ai, { model: MODELO, tools: [{ googleSearch: {} }] });
const b64 = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1]); f.onerror = rej; f.readAsDataURL(blob); });
function error(e) {
  const m = String(e?.message || e);
  return { code: /\b429\b|quota|RESOURCE_EXHAUSTED|rate limit/i.test(m) ? 'rate_limited' : 'error', message: m };
}
async function correr(input, opts = {}) {
  const texto = typeof input === 'string' ? input : input.map(m => m.content).join('\n\n');
  const parts = [{ text: texto }];
  for (const img of opts.images || []) parts.push({ inlineData: { mimeType: img.type || 'image/jpeg', data: await b64(img) } });
  const m = opts.webSearch ? mWeb : opts.json ? mJson : mBase;
  try {
    const r = await m.generateContent({ contents: [{ role: 'user', parts }] });
    return { text: r.response.text(), truncated: false };
  } catch (e) { console.error(e); throw error(e); }
}
function leerJSON(t) {
  let s = String(t || '').replace(/```json|```/g, '').trim();
  try { return JSON.parse(s); } catch {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw { code: 'error', message: 'Respuesta sin JSON' };
}
const sample = (input, opts) => correr(input, opts);
sample.json = async (input, opts = {}) => leerJSON((await correr(input, { ...opts, json: !opts.webSearch })).text);
sample.limits = async () => ({ images: true, webSearch: true });

/* ---------- descargas ---------- */
const downloads = {
  async save({ filename, data }) {
    const u = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
    const a = document.createElement('a'); a.href = u; a.download = filename || 'archivo';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
  }
};

const user = { id: async () => (await listo).uid, isOwner: async () => true, canEdit: async () => true };

window.__fbResolve({
  async use(n) {
    if (n === 'db') { await listo; return db; }
    if (n === 'user') { await listo; return user; }
    if (n === 'assets') return assets;
    if (n === 'sample') return sample;
    if (n === 'downloads') return downloads;
    return null;
  }
});
