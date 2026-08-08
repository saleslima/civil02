import {
  get,
  onValue,
  ref,
  serverTimestamp,
  set,
  update
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js';
import { database, firebaseConfig } from './firebase-config.js';

'use strict';

// Caminhos no root do RTDB (fáceis de ver no console do Firebase)
const DATABASE_ROOT = 'civiloff/v1';
const USERS_PATH = `${DATABASE_ROOT}/users`;
const EMAIL_INDEX_PATH = `${DATABASE_ROOT}/emailIndex`;
const SHIFTS_PATH = `${DATABASE_ROOT}/shifts`;
const META_PATH = 'civiloff/meta';
const SESSION_KEY = 'civilOffAccessSession:v1';
const PBKDF2_ITERATIONS = 120000;
const INITIAL_ADMIN = Object.freeze({
  name: 'Sales',
  cpf: '22509781820',
  email: 'stqcopomsp@gmail.com',
  password: '101010',
  profile: 'admin',
  shiftId: ''
});

const DEFAULT_SHIFTS = Object.freeze([
  { id: 't-01a', name: 'T-01A', schedule: '05:30 às 11:30', order: 1 },
  { id: 't-01b', name: 'T-01B', schedule: '06:00 ao meio-dia', order: 2 },
  { id: 't-02a', name: 'T-02A', schedule: '11:30 às 05:30', order: 3 },
  { id: 't-02b', name: 'T-02B', schedule: 'meio-dia às 18:00', order: 4 },
  { id: 't-03a', name: 'T-03A', schedule: '17:30 às 23:30', order: 5 },
  { id: 't-03b', name: 'T-03B', schedule: '18:00 às 00:00', order: 6 },
  { id: 't-04a', name: 'T-04A', schedule: '23:30 às 05:30', order: 7 },
  { id: 't-04b', name: 'T-04B', schedule: '00:00 às 06:00', order: 8 }
]);

const encoder = new TextEncoder();

const elements = {
  authScreen: document.querySelector('#authScreen'),
  authLoading: document.querySelector('#authLoading'),
  loginPanel: document.querySelector('#loginPanel'),
  loginForm: document.querySelector('#loginForm'),
  loginCpf: document.querySelector('#loginCpf'),
  loginPassword: document.querySelector('#loginPassword'),
  loginStatus: document.querySelector('#loginStatus'),
  forgotPasswordButton: document.querySelector('#forgotPasswordButton'),
  appShell: document.querySelector('#appShell'),
  sessionBar: document.querySelector('#sessionBar'),
  currentUserName: document.querySelector('#currentUserName'),
  currentUserMeta: document.querySelector('#currentUserMeta'),
  adminButton: document.querySelector('#adminButton'),
  logoutButton: document.querySelector('#logoutButton'),
  forgotPasswordDialog: document.querySelector('#forgotPasswordDialog'),
  forgotPasswordForm: document.querySelector('#forgotPasswordForm'),
  forgotEmail: document.querySelector('#forgotEmail'),
  forgotStatus: document.querySelector('#forgotStatus'),
  cancelForgotPassword: document.querySelector('#cancelForgotPassword'),
  adminDialog: document.querySelector('#adminDialog'),
  closeAdminButton: document.querySelector('#closeAdminButton'),
  adminTabs: Array.from(document.querySelectorAll('[data-admin-tab]')),
  adminPanels: Array.from(document.querySelectorAll('[data-admin-panel]')),
  emailConfigNotice: document.querySelector('#emailConfigNotice'),
  userForm: document.querySelector('#userForm'),
  userName: document.querySelector('#userName'),
  userCpf: document.querySelector('#userCpf'),
  userEmail: document.querySelector('#userEmail'),
  userShift: document.querySelector('#userShift'),
  userProfile: document.querySelector('#userProfile'),
  userFormStatus: document.querySelector('#userFormStatus'),
  userList: document.querySelector('#userList'),
  userCountAdmin: document.querySelector('#userCountAdmin'),
  shiftForm: document.querySelector('#shiftForm'),
  shiftName: document.querySelector('#shiftName'),
  shiftSchedule: document.querySelector('#shiftSchedule'),
  shiftFormStatus: document.querySelector('#shiftFormStatus'),
  shiftList: document.querySelector('#shiftList'),
  shiftCountAdmin: document.querySelector('#shiftCountAdmin')
};

let currentUser = null;
let currentUserKey = '';
let shiftsCache = {};
let usersCache = {};
let unsubscribeUsers = null;
let usersLoaded = false;
let initializing = true;

function normalizeCpf(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 11);
}

function formatCpf(value) {
  const digits = normalizeCpf(value);
  return digits
    .replace(/^(\d{3})(\d)/, '$1.$2')
    .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1-$2');
}

function isValidCpf(value) {
  const cpf = normalizeCpf(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;

  const digits = cpf.split('').map(Number);
  for (let position = 9; position <= 10; position += 1) {
    let sum = 0;
    for (let index = 0; index < position; index += 1) {
      sum += digits[index] * (position + 1 - index);
    }
    let verifier = (sum * 10) % 11;
    if (verifier === 10) verifier = 0;
    if (digits[position] !== verifier) return false;
  }
  return true;
}

function normalizeEmail(value) {
  return String(value || '').trim().toLocaleLowerCase('pt-BR');
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(normalizeEmail(value));
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes) {
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(value)));
  return bytesToHex(new Uint8Array(digest));
}

function createSalt() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes);
}

async function derivePasswordHash(password, saltBase64, iterations = PBKDF2_ITERATIONS) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    hash: 'SHA-256',
    salt: base64ToBytes(saltBase64),
    iterations: Number(iterations) || PBKDF2_ITERATIONS
  }, keyMaterial, 256);
  return bytesToHex(new Uint8Array(bits));
}

async function createPasswordCredential(password) {
  const normalized = normalizePassword(password);
  const salt = createSalt();
  const credential = {
    passwordSalt: salt,
    passwordHash: await derivePasswordHash(normalized, salt, PBKDF2_ITERATIONS),
    passwordIterations: PBKDF2_ITERATIONS
  };
  // Garante que a senha gerada realmente valida antes de gravar/enviar.
  if (!(await verifyPassword(normalized, credential))) {
    throw new Error('Falha interna ao gerar credencial de senha.');
  }
  return credential;
}

async function verifyPassword(password, user) {
  if (!user?.passwordSalt || !user?.passwordHash) return false;
  const normalized = normalizePassword(password);
  if (!/^\d{6}$/.test(normalized)) return false;
  const calculated = await derivePasswordHash(
    normalized,
    user.passwordSalt,
    user.passwordIterations || PBKDF2_ITERATIONS
  );
  return calculated === String(user.passwordHash || '').toLowerCase();
}

function normalizePassword(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 6);
}

function generateSixDigitPassword() {
  // Evita zero à esquerda (ex.: 012345), que costuma ser perdido no e-mail/cópia.
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return String(100000 + (values[0] % 900000));
}

/**
 * Gera UMA senha, grava o hash no Firebase e só devolve se a senha
 * conferir com o registro salvo. Essa mesma string vai para e-mail e tela.
 * mode: 'create' | 'replace'
 */
async function issueAccessPassword(userKey, { mode, userRecord, previousCredential } = {}) {
  const password = generateSixDigitPassword();
  const credential = await createPasswordCredential(password);

  if (mode === 'create') {
    const record = {
      ...userRecord,
      passwordSalt: credential.passwordSalt,
      passwordHash: credential.passwordHash,
      passwordIterations: credential.passwordIterations,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    Object.keys(record).forEach((key) => {
      if (record[key] === undefined) delete record[key];
    });
    await set(ref(database, `${USERS_PATH}/${userKey}`), record);
  } else {
    await update(ref(database, `${USERS_PATH}/${userKey}`), {
      passwordSalt: credential.passwordSalt,
      passwordHash: credential.passwordHash,
      passwordIterations: credential.passwordIterations,
      updatedAt: serverTimestamp(),
      passwordChangedAt: serverTimestamp()
    });
  }

  const savedUser = (await get(ref(database, `${USERS_PATH}/${userKey}`))).val();
  if (!savedUser || !(await verifyPassword(password, savedUser))) {
    if (mode === 'replace' && previousCredential) {
      try {
        await update(ref(database, `${USERS_PATH}/${userKey}`), {
          ...previousCredential,
          updatedAt: serverTimestamp()
        });
      } catch (rollbackError) {
        console.error('Falha ao restaurar senha após inconsistência:', rollbackError);
      }
    }
    const error = new Error('A senha gravada no Firebase não confere com a senha gerada.');
    error.code = 'PASSWORD_MISMATCH';
    throw error;
  }

  return { password, savedUser };
}

function setStatus(element, message = '', type = '') {
  if (!element) return;
  element.textContent = message;
  element.dataset.type = type;
  element.hidden = !message;
}

function setBusy(form, busy) {
  if (!form) return;
  Array.from(form.elements).forEach((field) => {
    field.disabled = Boolean(busy);
  });
  form.setAttribute('aria-busy', String(Boolean(busy)));
}

function getEmailConfig() {
  return window.CIVILOFF_EMAIL_CONFIG || {};
}

function isEmailConfigured() {
  const config = getEmailConfig();
  return Boolean(config.publicKey && config.serviceId && config.templateId && config.endpoint);
}

function buildPasswordEmailContent({ user, password, purpose }) {
  const shift = shiftsCache[user.shiftId];
  const cpf = user.cpfMasked || formatCpf(user.cpf);
  const profile = user.profile === 'admin' ? 'Admin' : 'Comum';
  const shiftText = shift ? `${shift.name} — ${shift.schedule}` : 'Não informado';
  const config = getEmailConfig();
  const senderEmail = config.fromAddress || config.senderEmail || 'stqcopomsp@gmail.com';
  const fromName = config.fromName || 'CivilOff';
  const subject = `${purpose} — CivilOff`;
  const message = [
    `Olá, ${user.name}.`,
    '',
    `Seu acesso ao CivilOff foi ${purpose === 'Cadastro de usuário' ? 'criado' : 'atualizado'}.`,
    `CPF: ${cpf}`,
    `SENHA DE ACESSO: ${password}`,
    `Perfil: ${profile}`,
    `Turno: ${shiftText}`,
    '',
    'Use o CPF e a senha acima para entrar no sistema.',
    'Por segurança, não compartilhe esta senha.',
    '',
    `— ${fromName}`
  ].join('\n');

  const templateParams = {
    to_email: user.email,
    email: user.email,
    recipient_email: user.email,
    user_email: user.email,
    to: user.email,

    to_name: user.name,
    name: user.name,
    user_name: user.name,
    from_name: fromName,

    password: String(password),
    passcode: String(password),
    code: String(password),
    senha: String(password),

    cpf,
    user_cpf: cpf,
    profile,
    perfil: profile,
    shift: shiftText,
    turno: shiftText,

    purpose,
    app_name: 'CivilOff',
    from_email: senderEmail,
    reply_to: senderEmail,
    subject,
    title: subject,
    message
  };

  return { subject, message, senderEmail, fromName, cpf, templateParams };
}

async function sendPasswordEmailViaSdk(config, templateParams) {
  const emailjs = window.emailjs;
  if (!emailjs || typeof emailjs.send !== 'function') return null;

  if (typeof emailjs.init === 'function') {
    emailjs.init({
      publicKey: config.publicKey,
      ...(config.privateKey ? { privateKey: config.privateKey } : {})
    });
  }

  const options = { publicKey: config.publicKey };
  if (config.privateKey) options.privateKey = config.privateKey;
  if (config.accessToken) options.privateKey = config.accessToken;

  try {
    const result = await emailjs.send(
      config.serviceId,
      config.templateId,
      templateParams,
      options
    );
    return { ok: true, detail: result?.text || 'OK', via: 'sdk' };
  } catch (error) {
    const normalized = new Error(
      `Falha no envio do e-mail${error?.text ? `: ${error.text}` : error?.message ? `: ${error.message}` : '.'}`
    );
    normalized.code = 'EMAIL_SEND_FAILED';
    normalized.detail = error?.text || error?.message || '';
    normalized.status = error?.status;
    throw normalized;
  }
}

async function sendPasswordEmailViaFetch(config, templateParams) {
  const payload = {
    service_id: config.serviceId,
    template_id: config.templateId,
    user_id: config.publicKey,
    template_params: templateParams
  };
  if (config.privateKey || config.accessToken) {
    payload.accessToken = config.privateKey || config.accessToken;
  }

  const response = await fetch(config.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const detail = await response.text().catch(() => '');
  if (!response.ok) {
    const error = new Error(`Falha no envio do e-mail${detail ? `: ${detail}` : '.'}`);
    error.code = 'EMAIL_SEND_FAILED';
    error.detail = detail;
    throw error;
  }

  return { ok: true, detail: detail || 'OK', via: 'fetch' };
}

async function sendPasswordEmailViaFormSubmit({ to, subject, message, replyTo }) {
  const response = await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(to)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      name: 'CivilOff',
      email: replyTo || 'noreply@civiloff.app',
      _replyto: replyTo || '',
      _subject: subject,
      message,
      _template: 'table',
      _captcha: 'false'
    })
  });

  const raw = await response.text().catch(() => '');
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { message: raw };
  }

  const failed = !response.ok
    || data.success === false
    || data.success === 'false';
  if (failed) {
    const error = new Error(`Falha no FormSubmit${data.message ? `: ${data.message}` : raw ? `: ${raw}` : '.'}`);
    error.code = 'EMAIL_SEND_FAILED';
    error.detail = data.message || raw;
    throw error;
  }

  return { ok: true, detail: data.message || 'OK', via: 'formsubmit' };
}

async function sendPasswordEmail({ user, password, purpose }) {
  const config = getEmailConfig();
  const recipient = normalizeEmail(user?.email);
  if (!isValidEmail(recipient)) {
    const error = new Error('E-mail do usuário inválido para envio da senha.');
    error.code = 'EMAIL_INVALID';
    throw error;
  }

  const accessPassword = normalizePassword(password);
  if (!/^\d{6}$/.test(accessPassword)) {
    const error = new Error('Senha inválida para envio.');
    error.code = 'EMAIL_INVALID';
    throw error;
  }

  // Confere de novo contra o que está no banco antes de enviar o e-mail.
  const userKey = await sha256(normalizeCpf(user.cpf));
  const savedSnap = await get(ref(database, `${USERS_PATH}/${userKey}`));
  const savedUser = savedSnap.val();
  if (!savedUser || !(await verifyPassword(accessPassword, savedUser))) {
    const error = new Error('A senha não confere com o hash gravado no Firebase. Nada foi enviado por e-mail.');
    error.code = 'PASSWORD_MISMATCH';
    throw error;
  }

  const { subject, message, senderEmail, fromName } = buildPasswordEmailContent({
    user: { ...savedUser, email: recipient },
    password: accessPassword,
    purpose
  });

  // A senha do e-mail é sempre accessPassword (já validada no banco).
  const emailPayload = {
    to_email: recipient,
    email: recipient,
    user_email: recipient,
    to_name: savedUser.name || user.name || '',
    name: savedUser.name || user.name || '',
    from_name: fromName,
    subject,
    title: subject,
    message,
    reply_to: senderEmail,
    from_email: senderEmail,
    app_name: 'CivilOff',
    purpose,
    password: accessPassword,
    passcode: accessPassword,
    senha: accessPassword,
    code: accessPassword
  };

  const successes = [];
  const failures = [];

  // Um único canal por vez evita dois e-mails com conteúdos diferentes.
  try {
    successes.push(await sendPasswordEmailViaFormSubmit({
      to: recipient,
      subject,
      message,
      replyTo: senderEmail
    }));
  } catch (error) {
    console.warn('FormSubmit falhou:', error);
    failures.push(error);
  }

  if (!successes.length && isEmailConfigured()) {
    try {
      const sdkResult = await sendPasswordEmailViaSdk(config, emailPayload);
      if (sdkResult?.ok) {
        successes.push(sdkResult);
      } else {
        successes.push(await sendPasswordEmailViaFetch(config, emailPayload));
      }
    } catch (sdkError) {
      console.warn('EmailJS SDK falhou, tentando API REST…', sdkError);
      try {
        successes.push(await sendPasswordEmailViaFetch(config, emailPayload));
      } catch (fetchError) {
        console.warn('EmailJS REST falhou:', fetchError);
        failures.push(fetchError);
      }
    }
  }

  if (!successes.length) {
    const error = failures[0] || new Error('Não foi possível enviar a senha por e-mail.');
    error.code = error.code || 'EMAIL_SEND_FAILED';
    throw error;
  }

  return { ok: true, via: successes.map((item) => item.via).join('+'), detail: successes[0].detail, password: accessPassword };
}

function describeEmailError(error) {
  if (!error) return 'Não foi possível enviar a senha por e-mail.';
  if (error.code === 'EMAIL_NOT_CONFIGURED') {
    return 'Configure o EmailJS em email-config.js.';
  }
  if (error.code === 'EMAIL_INVALID') {
    return 'Informe um e-mail válido para receber a senha.';
  }
  if (error.code === 'PASSWORD_MISMATCH') {
    return 'Inconsistência entre senha e banco. Gere uma nova senha pelo admin.';
  }
  const detail = String(error.detail || error.text || error.message || '').toLowerCase();
  if (detail.includes('recipient') || detail.includes('address is empty')) {
    return 'Falha no EmailJS: no template, o campo "To Email" deve ser {{to_email}} (ou {{email}}).';
  }
  if (detail.includes('rate') || detail.includes('too many')) {
    return 'Limite de envio atingido. Aguarde alguns segundos e tente novamente.';
  }
  if (detail.includes('template')) {
    return 'Template do EmailJS inválido ou não encontrado. Verifique templateId.';
  }
  if (detail.includes('service')) {
    return 'Serviço do EmailJS inválido. Verifique serviceId e a conexão do Gmail.';
  }
  if (detail.includes('confirm') || detail.includes('activate') || detail.includes('activation')) {
    return 'O destinatário precisa confirmar o primeiro e-mail (FormSubmit). Depois use "Nova senha".';
  }
  return 'Não foi possível enviar a senha por e-mail. Verifique a conexão e tente novamente.';
}

function profileLabel(profile) {
  return profile === 'admin' ? 'Admin' : 'Comum';
}

function shiftLabel(shiftId) {
  const shift = shiftsCache[shiftId];
  return shift ? `${shift.name} — ${shift.schedule}` : 'Sem turno';
}

function updateSessionBar() {
  if (!currentUser) return;
  elements.currentUserName.textContent = currentUser.name;
  elements.currentUserMeta.textContent = `${profileLabel(currentUser.profile)} • ${shiftLabel(currentUser.shiftId)}`;
  elements.adminButton.hidden = currentUser.profile !== 'admin';
}

function showLogin() {
  currentUser = null;
  currentUserKey = '';
  sessionStorage.removeItem(SESSION_KEY);
  elements.appShell.hidden = true;
  elements.authScreen.hidden = false;
  elements.authLoading.hidden = true;
  elements.loginPanel.hidden = false;
  elements.loginForm.reset();
  setStatus(elements.loginStatus);
  elements.loginCpf.focus();
  if (unsubscribeUsers) {
    unsubscribeUsers();
    unsubscribeUsers = null;
    usersLoaded = false;
  }
  document.dispatchEvent(new CustomEvent('civiloff:authchange', {
    detail: { userKey: '', user: null }
  }));
}

function showApp(userKey, user) {
  currentUserKey = userKey;
  currentUser = user;
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ userKey }));
  elements.authScreen.hidden = true;
  elements.appShell.hidden = false;
  elements.sessionBar.hidden = false;
  updateSessionBar();
  document.dispatchEvent(new CustomEvent('civiloff:authchange', {
    detail: { userKey, user: { ...user } }
  }));
}

async function restoreSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    if (!saved?.userKey || !/^[a-f0-9]{64}$/.test(saved.userKey)) return false;
    const snapshot = await get(ref(database, `${USERS_PATH}/${saved.userKey}`));
    const user = snapshot.val();
    if (!user || user.active === false) return false;
    showApp(saved.userKey, user);
    return true;
  } catch {
    return false;
  }
}

async function ensureDatabaseReady() {
  const bootRef = ref(database, `${META_PATH}/lastBoot`);
  const marker = `boot_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await set(bootRef, {
    marker,
    projectId: firebaseConfig.projectId,
    databaseURL: firebaseConfig.databaseURL,
    at: serverTimestamp()
  });

  const verify = await get(bootRef);
  const saved = verify.val();
  if (!verify.exists() || saved?.marker !== marker) {
    const error = new Error(
      `Firebase não gravou dados em ${firebaseConfig.projectId}. Publique as regras do Realtime Database e confira a databaseURL.`
    );
    error.code = 'WRITE_NOT_CONFIRMED';
    throw error;
  }
}

async function seedInitialData() {
  await ensureDatabaseReady();

  const adminKey = await sha256(INITIAL_ADMIN.cpf);
  const adminEmailKey = await sha256(INITIAL_ADMIN.email);
  const adminRef = ref(database, `${USERS_PATH}/${adminKey}`);
  const adminSnap = await get(adminRef);

  if (!adminSnap.exists()) {
    const credential = await createPasswordCredential(INITIAL_ADMIN.password);
    const adminRecord = {
      name: INITIAL_ADMIN.name,
      cpf: INITIAL_ADMIN.cpf,
      cpfMasked: formatCpf(INITIAL_ADMIN.cpf),
      email: INITIAL_ADMIN.email,
      emailNormalized: INITIAL_ADMIN.email,
      profile: INITIAL_ADMIN.profile,
      shiftId: INITIAL_ADMIN.shiftId || null,
      active: true,
      ...credential,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
    await set(adminRef, adminRecord);

    const confirmAdmin = await get(adminRef);
    if (!confirmAdmin.exists()) {
      const error = new Error('Falha ao gravar o administrador inicial no Firebase.');
      error.code = 'WRITE_NOT_CONFIRMED';
      throw error;
    }
  }

  const emailIndexRef = ref(database, `${EMAIL_INDEX_PATH}/${adminEmailKey}`);
  const emailIndexSnap = await get(emailIndexRef);
  if (!emailIndexSnap.exists()) {
    await set(emailIndexRef, adminKey);
  }

  const snapshot = await get(ref(database, SHIFTS_PATH));
  const existingShifts = snapshot.val() || {};
  const changes = {};
  DEFAULT_SHIFTS.forEach((shift) => {
    if (!existingShifts[shift.id]) {
      changes[`${SHIFTS_PATH}/${shift.id}`] = {
        name: shift.name,
        schedule: shift.schedule,
        order: shift.order,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };
    }
  });
  if (Object.keys(changes).length) {
    await update(ref(database), changes);
  }

  await update(ref(database), {
    [`${META_PATH}/seededAt`]: serverTimestamp(),
    [`${META_PATH}/projectId`]: firebaseConfig.projectId
  });
}

function bindCpfMask(input) {
  if (!input) return;
  input.addEventListener('input', () => {
    const formatted = formatCpf(input.value);
    if (input.value !== formatted) input.value = formatted;
  });
  input.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text') || '';
    if (!text) return;
    event.preventDefault();
    input.value = formatCpf(text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function handleLogin(event) {
  event.preventDefault();
  setStatus(elements.loginStatus);
  const cpf = normalizeCpf(elements.loginCpf.value);
  const password = normalizePassword(elements.loginPassword.value);

  if (!isValidCpf(cpf)) {
    setStatus(elements.loginStatus, 'Informe um CPF válido.', 'error');
    elements.loginCpf.focus();
    return;
  }
  if (!/^\d{6}$/.test(password)) {
    setStatus(elements.loginStatus, 'A senha deve conter exatamente 6 números.', 'error');
    elements.loginPassword.focus();
    return;
  }

  // Mantém só dígitos no campo (evita espaço/quebra ao colar do e-mail).
  elements.loginPassword.value = password;

  setBusy(elements.loginForm, true);
  setStatus(elements.loginStatus, 'Validando acesso…', 'loading');
  try {
    const userKey = await sha256(cpf);
    const snapshot = await get(ref(database, `${USERS_PATH}/${userKey}`));
    const user = snapshot.val();
    if (!user || user.active === false || !(await verifyPassword(password, user))) {
      setStatus(elements.loginStatus, 'CPF ou senha inválidos.', 'error');
      return;
    }
    showApp(userKey, user);
  } catch (error) {
    console.error(error);
    setStatus(elements.loginStatus, 'Não foi possível entrar. Verifique a conexão.', 'error');
  } finally {
    setBusy(elements.loginForm, false);
  }
}

function openForgotPassword() {
  elements.forgotPasswordForm.reset();
  setStatus(elements.forgotStatus);
  elements.forgotPasswordDialog.showModal();
  window.setTimeout(() => elements.forgotEmail.focus(), 50);
}

async function replaceUserPassword(userKey, user, purpose, options = {}) {
  const keepOnEmailFailure = options.keepOnEmailFailure !== false;
  const previousCredential = {
    passwordHash: user.passwordHash,
    passwordSalt: user.passwordSalt,
    passwordIterations: user.passwordIterations || PBKDF2_ITERATIONS
  };

  const { password, savedUser } = await issueAccessPassword(userKey, {
    mode: 'replace',
    previousCredential
  });

  try {
    const sent = await sendPasswordEmail({
      user: { ...user, ...savedUser },
      password,
      purpose
    });
    // Sempre devolve a senha que foi validada no banco e usada no e-mail.
    return { password: sent.password || password, emailed: true };
  } catch (error) {
    error.password = password;
    error.emailed = false;

    if (!keepOnEmailFailure) {
      try {
        await update(ref(database, `${USERS_PATH}/${userKey}`), {
          ...previousCredential,
          updatedAt: serverTimestamp()
        });
        delete error.password;
      } catch (rollbackError) {
        console.error('Falha ao restaurar senha anterior:', rollbackError);
      }
    }

    throw error;
  }
}

async function handleForgotPassword(event) {
  event.preventDefault();
  setStatus(elements.forgotStatus);
  const email = normalizeEmail(elements.forgotEmail.value);
  if (!isValidEmail(email)) {
    setStatus(elements.forgotStatus, 'Informe um e-mail válido.', 'error');
    return;
  }

  setBusy(elements.forgotPasswordForm, true);
  setStatus(elements.forgotStatus, 'Verificando cadastro…', 'loading');
  try {
    const emailKey = await sha256(email);
    const indexSnapshot = await get(ref(database, `${EMAIL_INDEX_PATH}/${emailKey}`));
    const userKey = indexSnapshot.val();
    if (!userKey) {
      setStatus(elements.forgotStatus, 'E-mail não possui cadastro.', 'error');
      return;
    }

    const userSnapshot = await get(ref(database, `${USERS_PATH}/${userKey}`));
    const user = userSnapshot.val();
    if (!user || normalizeEmail(user.email) !== email) {
      setStatus(elements.forgotStatus, 'E-mail não possui cadastro.', 'error');
      return;
    }

    setStatus(elements.forgotStatus, 'Gerando e enviando nova senha…', 'loading');
    await replaceUserPassword(userKey, user, 'Redefinição de senha', {
      keepOnEmailFailure: false
    });
    setStatus(elements.forgotStatus, 'Nova senha enviada ao e-mail cadastrado.', 'success');
    elements.forgotEmail.value = '';
  } catch (error) {
    console.error(error);
    setStatus(elements.forgotStatus, describeEmailError(error), 'error');
  } finally {
    setBusy(elements.forgotPasswordForm, false);
  }
}

function orderedShifts() {
  return Object.entries(shiftsCache)
    .map(([id, shift]) => ({ id, ...shift }))
    .sort((a, b) => (Number(a.order) || 9999) - (Number(b.order) || 9999) || a.name.localeCompare(b.name, 'pt-BR'));
}

function renderShiftSelect() {
  const selected = elements.userShift.value;
  const fragment = document.createDocumentFragment();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Selecione um turno';
  fragment.appendChild(placeholder);

  orderedShifts().forEach((shift) => {
    const option = document.createElement('option');
    option.value = shift.id;
    option.textContent = `${shift.name} — ${shift.schedule}`;
    fragment.appendChild(option);
  });
  elements.userShift.replaceChildren(fragment);
  if (selected && shiftsCache[selected]) elements.userShift.value = selected;
}

function renderShiftList() {
  const shifts = orderedShifts();
  elements.shiftCountAdmin.textContent = String(shifts.length);
  const fragment = document.createDocumentFragment();

  shifts.forEach((shift) => {
    const item = document.createElement('article');
    item.className = 'admin-list-card';

    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = shift.name;
    const detail = document.createElement('span');
    detail.textContent = shift.schedule;
    info.append(title, detail);

    const actions = document.createElement('div');
    actions.className = 'admin-list-actions';
    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'admin-action danger';
    removeButton.textContent = 'Excluir';
    removeButton.addEventListener('click', () => deleteShift(shift));
    actions.append(removeButton);

    item.append(info, actions);
    fragment.appendChild(item);
  });

  elements.shiftList.replaceChildren(fragment);
}

function renderUserList() {
  const users = Object.entries(usersCache)
    .map(([key, user]) => ({ key, ...user }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  elements.userCountAdmin.textContent = String(users.length);
  const fragment = document.createDocumentFragment();

  users.forEach((user) => {
    const item = document.createElement('article');
    item.className = 'admin-list-card user-card';

    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = user.name;
    const detail = document.createElement('span');
    detail.textContent = `${user.cpfMasked || formatCpf(user.cpf)} • ${user.email}`;
    const tags = document.createElement('div');
    tags.className = 'admin-tags';
    const profileTag = document.createElement('small');
    profileTag.textContent = profileLabel(user.profile);
    profileTag.dataset.profile = user.profile;
    const shiftTag = document.createElement('small');
    shiftTag.textContent = shiftLabel(user.shiftId);
    tags.append(profileTag, shiftTag);
    info.append(title, detail, tags);

    const actions = document.createElement('div');
    actions.className = 'admin-list-actions';
    const resendButton = document.createElement('button');
    resendButton.type = 'button';
    resendButton.className = 'admin-action';
    resendButton.textContent = 'Nova senha';
    resendButton.addEventListener('click', () => resendUserPassword(user));
    actions.append(resendButton);

    if (user.cpf !== INITIAL_ADMIN.cpf && user.key !== currentUserKey) {
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'admin-action danger';
      removeButton.textContent = 'Excluir';
      removeButton.addEventListener('click', () => deleteUser(user));
      actions.append(removeButton);
    }

    item.append(info, actions);
    fragment.appendChild(item);
  });
  elements.userList.replaceChildren(fragment);
}

function subscribeUsersForAdmin() {
  if (unsubscribeUsers || currentUser?.profile !== 'admin') return;
  unsubscribeUsers = onValue(ref(database, USERS_PATH), (snapshot) => {
    usersCache = snapshot.val() || {};
    usersLoaded = true;
    renderUserList();
  }, (error) => {
    console.error(error);
    setStatus(elements.userFormStatus, 'Não foi possível carregar os usuários.', 'error');
  });
}

function selectAdminTab(tabName) {
  elements.adminTabs.forEach((button) => {
    const active = button.dataset.adminTab === tabName;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  elements.adminPanels.forEach((panel) => {
    panel.hidden = panel.dataset.adminPanel !== tabName;
  });
}

function openAdmin() {
  if (currentUser?.profile !== 'admin') return;
  subscribeUsersForAdmin();
  selectAdminTab('users');
  setStatus(elements.userFormStatus);
  setStatus(elements.shiftFormStatus);
  const hint = document.querySelector('#firebaseProjectHint');
  if (hint) {
    hint.textContent = `Firebase: ${firebaseConfig.projectId}`;
  }
  elements.adminDialog.showModal();
}

async function handleCreateUser(event) {
  event.preventDefault();
  if (currentUser?.profile !== 'admin') return;
  setStatus(elements.userFormStatus);

  const name = elements.userName.value.trim().replace(/\s+/g, ' ');
  const cpf = normalizeCpf(elements.userCpf.value);
  const email = normalizeEmail(elements.userEmail.value);
  const shiftId = elements.userShift.value;
  const profile = elements.userProfile.value === 'admin' ? 'admin' : 'common';

  if (name.length < 2) {
    setStatus(elements.userFormStatus, 'Informe o nome do usuário.', 'error');
    return;
  }
  if (!isValidCpf(cpf)) {
    setStatus(elements.userFormStatus, 'Informe um CPF válido.', 'error');
    return;
  }
  if (!isValidEmail(email)) {
    setStatus(elements.userFormStatus, 'Informe um e-mail válido.', 'error');
    return;
  }
  if (!shiftsCache[shiftId]) {
    setStatus(elements.userFormStatus, 'Selecione um turno da lista.', 'error');
    return;
  }

  setBusy(elements.userForm, true);
  setStatus(elements.userFormStatus, 'Validando cadastro…', 'loading');
  let userKey = '';
  let emailKey = '';
  try {
    [userKey, emailKey] = await Promise.all([sha256(cpf), sha256(email)]);
    const [userSnapshot, emailSnapshot] = await Promise.all([
      get(ref(database, `${USERS_PATH}/${userKey}`)),
      get(ref(database, `${EMAIL_INDEX_PATH}/${emailKey}`))
    ]);

    const cpfJaCadastrado = userSnapshot.exists()
      || Object.values(usersCache).some((item) => normalizeCpf(item.cpf) === cpf);
    const emailJaCadastrado = emailSnapshot.exists()
      || Object.values(usersCache).some((item) => normalizeEmail(item.email) === email);

    if (cpfJaCadastrado && emailJaCadastrado) {
      setStatus(elements.userFormStatus, 'CPF e e-mail já cadastrados.', 'error');
      return;
    }
    if (cpfJaCadastrado) {
      setStatus(elements.userFormStatus, 'Este CPF já está cadastrado.', 'error');
      return;
    }
    if (emailJaCadastrado) {
      setStatus(elements.userFormStatus, 'Este e-mail já está cadastrado.', 'error');
      return;
    }

    setStatus(elements.userFormStatus, 'Gerando senha…', 'loading');

    const { password, savedUser } = await issueAccessPassword(userKey, {
      mode: 'create',
      userRecord: {
        name,
        cpf,
        cpfMasked: formatCpf(cpf),
        email,
        emailNormalized: email,
        shiftId,
        profile,
        active: true,
        createdBy: currentUserKey
      }
    });

    await set(ref(database, `${EMAIL_INDEX_PATH}/${emailKey}`), userKey);

    setStatus(elements.userFormStatus, 'Enviando senha por e-mail…', 'loading');
    let emailed = false;
    let issuedPassword = password;
    try {
      const sent = await sendPasswordEmail({
        user: savedUser,
        password,
        purpose: 'Cadastro de usuário'
      });
      issuedPassword = sent.password || password;
      emailed = true;
    } catch (emailError) {
      console.error(emailError);
      elements.userForm.reset();
      renderShiftSelect();
      elements.userProfile.value = 'common';
      showIssuedPassword({
        target: elements.userFormStatus,
        email,
        password: issuedPassword,
        emailed: false,
        cpf: formatCpf(cpf),
        prefix: `Usuário cadastrado. Use esta senha (o e-mail falhou): ${describeEmailError(emailError)}`
      });
      return;
    }

    elements.userForm.reset();
    renderShiftSelect();
    elements.userProfile.value = 'common';
    showIssuedPassword({
      target: elements.userFormStatus,
      email,
      password: issuedPassword,
      emailed,
      cpf: formatCpf(cpf),
      prefix: 'Usuário cadastrado e senha enviada por e-mail.'
    });
  } catch (error) {
    console.error(error);
    setStatus(elements.userFormStatus, describeEmailError(error), 'error');
  } finally {
    setBusy(elements.userForm, false);
  }
}

function showIssuedPassword({ target, email, password, emailed, prefix, cpf = '' }) {
  if (!target) return;
  const accessPassword = normalizePassword(password);
  target.hidden = false;
  target.dataset.type = emailed ? 'success' : 'error';
  target.replaceChildren();

  const title = document.createElement('div');
  title.className = 'password-issue-title';
  title.textContent = prefix;
  target.appendChild(title);

  const meta = document.createElement('div');
  meta.className = 'password-issue-meta';
  meta.textContent = `Destinatário: ${email}`;
  target.appendChild(meta);

  const secret = document.createElement('div');
  secret.className = 'password-issue-secret';
  secret.textContent = `Senha: ${accessPassword}`;
  target.appendChild(secret);

  const hint = document.createElement('div');
  hint.className = 'password-issue-hint';
  hint.textContent = emailed
    ? 'A senha do e-mail é a mesma desta tela e a que está no banco (hash).'
    : 'Copie a senha abaixo e informe ao usuário. Depois use "Nova senha" para reenviar o e-mail.';
  target.appendChild(hint);

  const actions = document.createElement('div');
  actions.className = 'password-actions';

  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.className = 'password-action-btn';
  copyButton.textContent = 'Copiar senha';
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(accessPassword);
      copyButton.textContent = 'Senha copiada';
      window.setTimeout(() => {
        copyButton.textContent = 'Copiar senha';
      }, 1800);
    } catch {
      copyButton.textContent = 'Falha ao copiar';
    }
  });
  actions.appendChild(copyButton);

  const shareText = [
    'Acesso CivilOff',
    cpf ? `CPF: ${cpf}` : '',
    `E-mail: ${email}`,
    `Senha: ${accessPassword}`
  ].filter(Boolean).join('\n');

  const whatsapp = document.createElement('a');
  whatsapp.className = 'password-action-btn password-action-link';
  whatsapp.href = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  whatsapp.target = '_blank';
  whatsapp.rel = 'noopener noreferrer';
  whatsapp.textContent = 'Enviar no WhatsApp';
  actions.appendChild(whatsapp);

  target.appendChild(actions);
}

async function resendUserPassword(user) {
  if (currentUser?.profile !== 'admin') return;
  if (!window.confirm(`Gerar e enviar uma nova senha para ${user.name}?`)) return;
  setStatus(elements.userFormStatus, `Enviando nova senha para ${user.name}…`, 'loading');
  try {
    const result = await replaceUserPassword(user.key, user, 'Nova senha gerada pelo administrador');
    showIssuedPassword({
      target: elements.userFormStatus,
      email: user.email,
      password: result.password,
      emailed: true,
      cpf: user.cpfMasked || formatCpf(user.cpf),
      prefix: `Nova senha enviada para ${user.email}.`
    });
  } catch (error) {
    console.error(error);
    if (error.password) {
      showIssuedPassword({
        target: elements.userFormStatus,
        email: user.email,
        password: error.password,
        emailed: false,
        cpf: user.cpfMasked || formatCpf(user.cpf),
        prefix: `Senha atualizada, mas o e-mail falhou. ${describeEmailError(error)}`
      });
      return;
    }
    setStatus(elements.userFormStatus, describeEmailError(error), 'error');
  }
}

async function deleteUser(user) {
  if (currentUser?.profile !== 'admin' || user.cpf === INITIAL_ADMIN.cpf || user.key === currentUserKey) return;
  if (!window.confirm(`Excluir o usuário ${user.name}?`)) return;
  try {
    const emailKey = await sha256(normalizeEmail(user.email));
    await update(ref(database), {
      [`${USERS_PATH}/${user.key}`]: null,
      [`${EMAIL_INDEX_PATH}/${emailKey}`]: null
    });
    setStatus(elements.userFormStatus, 'Usuário excluído.', 'success');
  } catch (error) {
    console.error(error);
    setStatus(elements.userFormStatus, 'Não foi possível excluir o usuário.', 'error');
  }
}

function createShiftId(name) {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30) || 'turno';
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return `${slug}-${random[0].toString(36).slice(0, 6)}`;
}

async function handleCreateShift(event) {
  event.preventDefault();
  if (currentUser?.profile !== 'admin') return;
  const name = elements.shiftName.value.trim().replace(/\s+/g, ' ').toLocaleUpperCase('pt-BR');
  const schedule = elements.shiftSchedule.value.trim().replace(/\s+/g, ' ');
  setStatus(elements.shiftFormStatus);

  if (name.length < 2) {
    setStatus(elements.shiftFormStatus, 'Informe o nome do turno.', 'error');
    return;
  }
  if (schedule.length < 3) {
    setStatus(elements.shiftFormStatus, 'Informe o horário do turno.', 'error');
    return;
  }
  const duplicate = orderedShifts().some((shift) => shift.name.toLocaleUpperCase('pt-BR') === name);
  if (duplicate) {
    setStatus(elements.shiftFormStatus, 'Já existe um turno com este nome.', 'error');
    return;
  }

  setBusy(elements.shiftForm, true);
  try {
    const id = createShiftId(name);
    const maxOrder = orderedShifts().reduce((max, shift) => Math.max(max, Number(shift.order) || 0), 0);
    await update(ref(database, `${SHIFTS_PATH}/${id}`), {
      name,
      schedule,
      order: maxOrder + 1,
      createdBy: currentUserKey,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    elements.shiftForm.reset();
    setStatus(elements.shiftFormStatus, 'Turno cadastrado.', 'success');
  } catch (error) {
    console.error(error);
    setStatus(elements.shiftFormStatus, 'Não foi possível cadastrar o turno.', 'error');
  } finally {
    setBusy(elements.shiftForm, false);
  }
}

async function deleteShift(shift) {
  if (currentUser?.profile !== 'admin') return;
  if (!usersLoaded) {
    setStatus(elements.shiftFormStatus, 'Aguarde o carregamento dos usuários.', 'loading');
    return;
  }
  const assigned = Object.values(usersCache).some((user) => user.shiftId === shift.id);
  if (assigned) {
    setStatus(elements.shiftFormStatus, 'Este turno está atribuído a um ou mais usuários.', 'error');
    return;
  }
  if (!window.confirm(`Excluir o turno ${shift.name}?`)) return;
  try {
    await update(ref(database), { [`${SHIFTS_PATH}/${shift.id}`]: null });
    setStatus(elements.shiftFormStatus, 'Turno excluído.', 'success');
  } catch (error) {
    console.error(error);
    setStatus(elements.shiftFormStatus, 'Não foi possível excluir o turno.', 'error');
  }
}

function bindEvents() {
  bindCpfMask(elements.loginCpf);
  bindCpfMask(elements.userCpf);
  elements.loginPassword.addEventListener('input', () => {
    elements.loginPassword.value = elements.loginPassword.value.replace(/\D/g, '').slice(0, 6);
  });
  elements.loginForm.addEventListener('submit', handleLogin);
  elements.forgotPasswordButton.addEventListener('click', openForgotPassword);
  elements.forgotPasswordForm.addEventListener('submit', handleForgotPassword);
  elements.cancelForgotPassword.addEventListener('click', () => elements.forgotPasswordDialog.close());
  elements.logoutButton.addEventListener('click', showLogin);
  elements.adminButton.addEventListener('click', openAdmin);
  elements.closeAdminButton.addEventListener('click', () => elements.adminDialog.close());
  elements.adminTabs.forEach((button) => {
    button.addEventListener('click', () => selectAdminTab(button.dataset.adminTab));
  });
  elements.userForm.addEventListener('submit', handleCreateUser);
  elements.shiftForm.addEventListener('submit', handleCreateShift);
}

async function initialize() {
  bindEvents();
  if (!window.crypto?.subtle || !window.crypto?.getRandomValues) {
    elements.authLoading.textContent = 'Este navegador não oferece os recursos de segurança necessários. Use HTTPS (GitHub Pages) ou localhost.';
    return;
  }

  if (elements.authLoading) {
    elements.authLoading.textContent = `Conectando ao Firebase (${firebaseConfig.projectId})…`;
  }

  try {
    await seedInitialData();
    onValue(ref(database, SHIFTS_PATH), (snapshot) => {
      shiftsCache = snapshot.val() || {};
      renderShiftSelect();
      renderShiftList();
      updateSessionBar();
    });

    const restored = await restoreSession();
    if (!restored) showLogin();
  } catch (error) {
    console.error('CivilOff Firebase error:', error);
    const permissionDenied = error?.code === 'PERMISSION_DENIED' || error?.code === 'permission-denied';
    const writeFailed = error?.code === 'WRITE_NOT_CONFIRMED';
    let detail = 'Verifique a internet e a configuração do Firebase. Depois recarregue a página.';
    if (permissionDenied) {
      detail = 'Permissão negada no Realtime Database. No Firebase (civilcop-ec5b1) → Realtime Database → Regras, cole as regras de database.rules.json e clique em Publicar (não basta salvar o rascunho).';
    } else if (writeFailed) {
      detail = error.message;
    } else if (error?.message) {
      detail = error.message;
    }
    elements.authLoading.innerHTML = `<strong>Não foi possível iniciar o acesso.</strong><span>${detail}</span>`;
    elements.authLoading.dataset.type = 'error';
  } finally {
    initializing = false;
  }
}

initialize();
