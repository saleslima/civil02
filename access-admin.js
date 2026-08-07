import {
  getDatabase,
  get,
  onValue,
  ref,
  runTransaction,
  serverTimestamp,
  update
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js';
import { firebaseApp } from './firebase-config.js';

'use strict';

const ACCESS_REGISTRY_KEY = 'civiloff_access_registry';
const ACCESS_REGISTRY_PATH = `deviceIds/civiloff/${ACCESS_REGISTRY_KEY}`;
const DATABASE_ROOT = `${ACCESS_REGISTRY_PATH}/access/v1`;
const USERS_PATH = `${DATABASE_ROOT}/users`;
const EMAIL_INDEX_PATH = `${DATABASE_ROOT}/emailIndex`;
const SHIFTS_PATH = `${DATABASE_ROOT}/shifts`;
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
const database = getDatabase(firebaseApp);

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

async function derivePasswordHash(password, saltBase64) {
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
    iterations: PBKDF2_ITERATIONS
  }, keyMaterial, 256);
  return bytesToHex(new Uint8Array(bits));
}

async function createPasswordCredential(password) {
  const salt = createSalt();
  return {
    passwordSalt: salt,
    passwordHash: await derivePasswordHash(password, salt),
    passwordIterations: PBKDF2_ITERATIONS
  };
}

async function verifyPassword(password, user) {
  if (!user?.passwordSalt || !user?.passwordHash) return false;
  const calculated = await derivePasswordHash(password, user.passwordSalt);
  return calculated === user.passwordHash;
}

function generateSixDigitPassword() {
  const digits = [];
  while (digits.length < 6) {
    const values = new Uint8Array(12);
    crypto.getRandomValues(values);
    for (const value of values) {
      if (value < 250) digits.push(String(value % 10));
      if (digits.length === 6) break;
    }
  }
  return digits.join('');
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

async function sendPasswordEmail({ user, password, purpose }) {
  const config = getEmailConfig();
  if (!isEmailConfigured()) {
    const error = new Error('O envio de e-mail ainda não foi configurado em email-config.js.');
    error.code = 'EMAIL_NOT_CONFIGURED';
    throw error;
  }

  const shift = shiftsCache[user.shiftId];
  const cpf = user.cpfMasked || formatCpf(user.cpf);
  const profile = user.profile === 'admin' ? 'Admin' : 'Comum';
  const shiftText = shift ? `${shift.name} — ${shift.schedule}` : 'Não informado';
  const senderEmail = config.senderEmail || 'stqcopomsp@gmail.com';
  const subject = `${purpose} — CivilOff`;
  const message = [
    `Olá, ${user.name}.`,
    '',
    `Seu acesso ao CivilOff foi ${purpose === 'Cadastro de usuário' ? 'criado' : 'atualizado'}.`,
    `CPF: ${cpf}`,
    `Senha: ${password}`,
    `Perfil: ${profile}`,
    `Turno: ${shiftText}`,
    '',
    'Use o CPF e a senha acima para entrar no sistema.',
    'Por segurança, não compartilhe esta senha.'
  ].join('\n');

  // Enviamos tanto os nomes específicos do CivilOff quanto os nomes mais
  // comuns dos templates prontos do EmailJS (name/email/message/passcode).
  // Assim, o template funciona mesmo se tiver sido criado a partir de um
  // modelo padrão, desde que o campo "To Email" use {{to_email}} ou {{email}}.
  const templateParams = {
    to_email: user.email,
    email: user.email,
    recipient_email: user.email,
    user_email: user.email,

    to_name: user.name,
    name: user.name,
    user_name: user.name,

    password,
    passcode: password,
    code: password,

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

  const response = await fetch(config.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_id: config.serviceId,
      template_id: config.templateId,
      user_id: config.publicKey,
      template_params: templateParams
    })
  });

  const detail = await response.text().catch(() => '');
  if (!response.ok) {
    const error = new Error(`Falha no envio do e-mail${detail ? `: ${detail}` : '.'}`);
    error.code = 'EMAIL_SEND_FAILED';
    throw error;
  }

  // A API do EmailJS responde 200/OK quando aceita o envio. Isso confirma
  // o processamento da solicitação, não a entrega final na caixa postal.
  return { ok: true, detail: detail || 'OK' };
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

async function ensureAccessRegistry() {
  await runTransaction(ref(database, ACCESS_REGISTRY_PATH), (current) => {
    const base = current && typeof current === 'object' ? current : {};
    return {
      ...base,
      deviceKey: ACCESS_REGISTRY_KEY,
      firstSeenAt: base.firstSeenAt || serverTimestamp(),
      lastSeenAt: serverTimestamp(),
      recordType: 'access_registry',
      access: base.access && typeof base.access === 'object' ? base.access : {}
    };
  }, { applyLocally: false });
}

async function seedInitialData() {
  await ensureAccessRegistry();

  const adminKey = await sha256(INITIAL_ADMIN.cpf);
  const adminEmailKey = await sha256(INITIAL_ADMIN.email);
  const credential = await createPasswordCredential(INITIAL_ADMIN.password);
  const adminRecord = {
    name: INITIAL_ADMIN.name,
    cpf: INITIAL_ADMIN.cpf,
    cpfMasked: formatCpf(INITIAL_ADMIN.cpf),
    email: INITIAL_ADMIN.email,
    emailNormalized: INITIAL_ADMIN.email,
    profile: INITIAL_ADMIN.profile,
    shiftId: INITIAL_ADMIN.shiftId,
    active: true,
    ...credential,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  await runTransaction(ref(database, `${USERS_PATH}/${adminKey}`), (existing) => existing || adminRecord, {
    applyLocally: false
  });
  await runTransaction(ref(database, `${EMAIL_INDEX_PATH}/${adminEmailKey}`), (existing) => existing || adminKey, {
    applyLocally: false
  });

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
  if (Object.keys(changes).length) await update(ref(database), changes);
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
  const password = String(elements.loginPassword.value || '');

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

async function replaceUserPassword(userKey, user, purpose) {
  const password = generateSixDigitPassword();
  const credential = await createPasswordCredential(password);
  const previous = {
    passwordHash: user.passwordHash,
    passwordSalt: user.passwordSalt,
    passwordIterations: user.passwordIterations || PBKDF2_ITERATIONS
  };

  await update(ref(database, `${USERS_PATH}/${userKey}`), {
    ...credential,
    updatedAt: serverTimestamp(),
    passwordChangedAt: serverTimestamp()
  });

  try {
    await sendPasswordEmail({ user, password, purpose });
  } catch (error) {
    try {
      await update(ref(database, `${USERS_PATH}/${userKey}`), {
        ...previous,
        updatedAt: serverTimestamp()
      });
    } catch (rollbackError) {
      console.error('Falha ao restaurar senha anterior:', rollbackError);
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
    await replaceUserPassword(userKey, user, 'Redefinição de senha');
    setStatus(elements.forgotStatus, 'Nova senha enviada ao e-mail cadastrado.', 'success');
    elements.forgotEmail.value = '';
  } catch (error) {
    console.error(error);
    const message = error.code === 'EMAIL_NOT_CONFIGURED'
      ? 'Envio de e-mail não configurado. Contate o administrador.'
      : 'Não foi possível enviar a nova senha. Tente novamente.';
    setStatus(elements.forgotStatus, message, 'error');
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
  elements.emailConfigNotice.hidden = isEmailConfigured();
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
  if (!isEmailConfigured()) {
    setStatus(elements.userFormStatus, 'Configure o EmailJS em email-config.js antes de cadastrar usuários.', 'error');
    return;
  }

  setBusy(elements.userForm, true);
  setStatus(elements.userFormStatus, 'Validando e gerando senha…', 'loading');
  let userKey = '';
  let emailKey = '';
  try {
    [userKey, emailKey] = await Promise.all([sha256(cpf), sha256(email)]);
    const [userSnapshot, emailSnapshot] = await Promise.all([
      get(ref(database, `${USERS_PATH}/${userKey}`)),
      get(ref(database, `${EMAIL_INDEX_PATH}/${emailKey}`))
    ]);
    if (userSnapshot.exists()) {
      setStatus(elements.userFormStatus, 'Este CPF já está cadastrado.', 'error');
      return;
    }
    if (emailSnapshot.exists()) {
      setStatus(elements.userFormStatus, 'Este e-mail já está vinculado a um usuário.', 'error');
      return;
    }

    const password = generateSixDigitPassword();
    const credential = await createPasswordCredential(password);
    const user = {
      name,
      cpf,
      cpfMasked: formatCpf(cpf),
      email,
      emailNormalized: email,
      shiftId,
      profile,
      active: true,
      ...credential,
      createdBy: currentUserKey,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    await update(ref(database), {
      [`${USERS_PATH}/${userKey}`]: user,
      [`${EMAIL_INDEX_PATH}/${emailKey}`]: userKey
    });

    try {
      await sendPasswordEmail({ user, password, purpose: 'Cadastro de usuário' });
    } catch (error) {
      await update(ref(database), {
        [`${USERS_PATH}/${userKey}`]: null,
        [`${EMAIL_INDEX_PATH}/${emailKey}`]: null
      });
      throw error;
    }

    elements.userForm.reset();
    renderShiftSelect();
    elements.userProfile.value = 'common';
    setStatus(elements.userFormStatus, 'Usuário cadastrado e senha enviada por e-mail.', 'success');
  } catch (error) {
    console.error(error);
    const message = error.code === 'EMAIL_NOT_CONFIGURED'
      ? 'Configure o envio de e-mail antes de cadastrar.'
      : 'Não foi possível cadastrar ou enviar a senha.';
    setStatus(elements.userFormStatus, message, 'error');
  } finally {
    setBusy(elements.userForm, false);
  }
}

async function resendUserPassword(user) {
  if (currentUser?.profile !== 'admin') return;
  if (!window.confirm(`Gerar e enviar uma nova senha para ${user.name}?`)) return;
  setStatus(elements.userFormStatus, `Enviando nova senha para ${user.name}…`, 'loading');
  try {
    await replaceUserPassword(user.key, user, 'Nova senha gerada pelo administrador');
    setStatus(elements.userFormStatus, `Nova senha enviada para ${user.email}.`, 'success');
  } catch (error) {
    console.error(error);
    setStatus(elements.userFormStatus, 'Não foi possível enviar a nova senha.', 'error');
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
    elements.authLoading.textContent = 'Este navegador não oferece os recursos de segurança necessários.';
    return;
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
    console.error(error);
    const permissionDenied = error?.code === 'PERMISSION_DENIED' || error?.code === 'permission-denied';
    const detail = permissionDenied
      ? 'O Firebase recusou a gravação. Publique o database.rules.json incluído nesta versão ou confirme se as regras antigas de deviceIds/civiloff continuam ativas.'
      : 'Verifique a internet e a configuração do Firebase. Depois recarregue a página.';
    elements.authLoading.innerHTML = `<strong>Não foi possível iniciar o acesso.</strong><span>${detail}</span>`;
    elements.authLoading.dataset.type = 'error';
  } finally {
    initializing = false;
  }
}

initialize();
