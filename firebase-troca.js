import { database } from './firebase-config.js';
import {
  get,
  onValue,
  push,
  ref,
  remove,
  serverTimestamp,
  set,
  update
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js';

const USERS_PATH = 'civiloff/v1/users';
const SHIFTS_PATH = 'civiloff/v1/shifts';
const SCHEDULES_PATH = 'civiloff/v1/schedules';
const TROCAS_REQUESTS_PATH = 'civiloff/v1/trocas/requests';
const TROCAS_INBOX_PATH = 'civiloff/v1/trocas/inbox';

let currentUserKey = '';
let currentUser = null;
let unsubscribeInbox = null;
let inboxCache = {};

const els = {
  trocaButton: document.querySelector('#trocaButton'),
  inboxButton: document.querySelector('#trocaInboxButton'),
  inboxBadge: document.querySelector('#trocaInboxBadge'),
  requestDialog: document.querySelector('#trocaRequestDialog'),
  requestForm: document.querySelector('#trocaRequestForm'),
  requestDate: document.querySelector('#trocaDateInput'),
  requestShift: document.querySelector('#trocaShiftSelect'),
  requestStatus: document.querySelector('#trocaRequestStatus'),
  cancelRequest: document.querySelector('#cancelTrocaRequest'),
  inboxDialog: document.querySelector('#trocaInboxDialog'),
  inboxList: document.querySelector('#trocaInboxList'),
  inboxEmpty: document.querySelector('#trocaInboxEmpty'),
  closeInbox: document.querySelector('#closeTrocaInbox')
};

function setStatus(element, message = '', type = '') {
  if (!element) return;
  element.textContent = message;
  element.dataset.type = type;
  element.hidden = !message;
}

function formatDateBr(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function isUserOffOnDate(schedule, isoDate) {
  if (!schedule?.months || !isoDate) return false;
  const monthKey = isoDate.slice(0, 7);
  const month = schedule.months[monthKey];
  if (!month) return false;
  const offs = new Set([
    ...(month.offDays || []),
    ...(month.single || []),
    ...(month.double || [])
  ]);
  return offs.has(isoDate);
}

async function loadShifts() {
  const snapshot = await get(ref(database, SHIFTS_PATH));
  const value = snapshot.val() || {};
  return Object.entries(value)
    .map(([id, shift]) => ({ id, ...shift }))
    .sort((a, b) => (Number(a.order) || 9999) - (Number(b.order) || 9999) || String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
}

async function fillShiftSelect() {
  if (!els.requestShift) return;
  const shifts = await loadShifts();
  const selected = els.requestShift.value;
  els.requestShift.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Selecione o turno';
  els.requestShift.appendChild(placeholder);
  shifts.forEach((shift) => {
    const option = document.createElement('option');
    option.value = shift.id;
    option.textContent = `${shift.name} — ${shift.schedule || ''}`.trim();
    els.requestShift.appendChild(option);
  });
  if (selected && shifts.some((shift) => shift.id === selected)) {
    els.requestShift.value = selected;
  }
}

function updateBadge(count) {
  const value = Number(count) || 0;
  if (els.inboxBadge) {
    els.inboxBadge.textContent = String(value);
    els.inboxBadge.hidden = value <= 0;
  }
  if (els.inboxButton) {
    els.inboxButton.setAttribute('aria-label', value
      ? `Mensagens de troca (${value})`
      : 'Mensagens de troca');
  }
}

function pendingMessages() {
  return Object.entries(inboxCache)
    .map(([id, message]) => ({ id, ...message }))
    .filter((message) => !message.status || message.status === 'pending')
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

function renderInboxList() {
  if (!els.inboxList) return;
  const messages = pendingMessages();
  els.inboxList.replaceChildren();
  if (els.inboxEmpty) els.inboxEmpty.hidden = messages.length > 0;

  messages.forEach((message) => {
    const card = document.createElement('article');
    card.className = 'troca-message-card';
    card.dataset.messageId = message.id;

    const title = document.createElement('h3');
    title.textContent = message.kind === 'accepted-notice'
      ? 'Troca aceita'
      : (message.fromName || 'Usuário');
    card.appendChild(title);

    const meta = document.createElement('p');
    meta.className = 'troca-message-meta';
    meta.textContent = message.kind === 'accepted-notice'
      ? (message.noticeText || `${message.fromName} aceitou sua solicitação.`)
      : `Quer trocar em ${formatDateBr(message.date)} • Turno ${message.targetShiftName || message.targetShiftId || ''}`;
    card.appendChild(meta);

    if (message.kind !== 'accepted-notice' && message.fromShiftName) {
      const from = document.createElement('p');
      from.className = 'troca-message-from';
      from.textContent = `Turno de origem: ${message.fromShiftName}`;
      card.appendChild(from);
    }

    const actions = document.createElement('div');
    actions.className = 'troca-message-actions';

    if (message.kind !== 'accepted-notice') {
      const accept = document.createElement('button');
      accept.type = 'button';
      accept.className = 'troca-action accept';
      accept.textContent = 'Aceito';
      accept.addEventListener('click', () => handleAccept(message));
      actions.appendChild(accept);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'troca-action remove';
    removeBtn.textContent = 'Remover';
    removeBtn.addEventListener('click', () => handleRemove(message));

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'troca-action close';
    closeBtn.textContent = 'Fechar';
    closeBtn.addEventListener('click', () => handleClose(message));

    actions.append(removeBtn, closeBtn);
    card.appendChild(actions);
    els.inboxList.appendChild(card);
  });
}

function subscribeInbox() {
  if (unsubscribeInbox) {
    unsubscribeInbox();
    unsubscribeInbox = null;
  }
  inboxCache = {};
  updateBadge(0);
  renderInboxList();
  if (!currentUserKey) return;

  unsubscribeInbox = onValue(ref(database, `${TROCAS_INBOX_PATH}/${currentUserKey}`), (snapshot) => {
    inboxCache = snapshot.val() || {};
    updateBadge(pendingMessages().length);
    if (els.inboxDialog?.open) renderInboxList();
  }, (error) => {
    console.warn('[CivilOff] Inbox de troca:', error);
  });
}

async function findRecipients(targetShiftId, isoDate, requesterKey) {
  const [usersSnap, schedulesSnap] = await Promise.all([
    get(ref(database, USERS_PATH)),
    get(ref(database, SCHEDULES_PATH))
  ]);
  const users = usersSnap.val() || {};
  const schedules = schedulesSnap.val() || {};
  const recipients = [];

  Object.entries(users).forEach(([userKey, user]) => {
    if (!user || user.active === false) return;
    if (userKey === requesterKey) return;
    if (user.shiftId !== targetShiftId) return;
    if (isUserOffOnDate(schedules[userKey], isoDate)) return;
    recipients.push({
      userKey,
      name: user.name || 'Usuário',
      shiftId: user.shiftId
    });
  });

  return recipients;
}

async function createTrocaRequest(isoDate, targetShiftId) {
  if (!currentUserKey || !currentUser) {
    throw new Error('Faça login para solicitar troca.');
  }

  const shifts = await loadShifts();
  const targetShift = shifts.find((shift) => shift.id === targetShiftId);
  if (!targetShift) throw new Error('Selecione um turno válido.');

  const fromShift = shifts.find((shift) => shift.id === currentUser.shiftId);
  const recipients = await findRecipients(targetShiftId, isoDate, currentUserKey);
  if (!recipients.length) {
    throw new Error('Nenhum usuário desse turno está disponível (sem folga) nesse dia.');
  }

  const requestRef = push(ref(database, TROCAS_REQUESTS_PATH));
  const requestId = requestRef.key;
  const request = {
    fromUserKey: currentUserKey,
    fromName: currentUser.name || 'Usuário',
    fromShiftId: currentUser.shiftId || null,
    fromShiftName: fromShift ? `${fromShift.name} — ${fromShift.schedule || ''}`.trim() : 'Sem turno',
    date: isoDate,
    targetShiftId,
    targetShiftName: `${targetShift.name} — ${targetShift.schedule || ''}`.trim(),
    status: 'open',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    recipientCount: recipients.length
  };

  await set(requestRef, request);

  const inboxWrites = {};
  recipients.forEach((recipient) => {
    const messageId = push(ref(database, `${TROCAS_INBOX_PATH}/${recipient.userKey}`)).key;
    inboxWrites[`${TROCAS_INBOX_PATH}/${recipient.userKey}/${messageId}`] = {
      requestId,
      fromUserKey: currentUserKey,
      fromName: currentUser.name || 'Usuário',
      fromShiftName: request.fromShiftName,
      date: isoDate,
      targetShiftId,
      targetShiftName: request.targetShiftName,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };
  });

  // Fan-out das mensagens
  await update(ref(database), inboxWrites);

  return { requestId, recipientCount: recipients.length };
}

async function handleAccept(message) {
  if (!currentUserKey || !message?.id || !message.requestId) return;
  if (!window.confirm(`Aceitar a troca de ${message.fromName} em ${formatDateBr(message.date)}?`)) return;

  try {
    await update(ref(database, `${TROCAS_REQUESTS_PATH}/${message.requestId}`), {
      status: 'accepted',
      acceptedBy: currentUserKey,
      acceptedByName: currentUser?.name || 'Usuário',
      acceptedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    await update(ref(database, `${TROCAS_INBOX_PATH}/${currentUserKey}/${message.id}`), {
      status: 'accepted',
      updatedAt: serverTimestamp()
    });

    if (inboxCache[message.id]) {
      inboxCache[message.id] = { ...inboxCache[message.id], status: 'accepted' };
      updateBadge(pendingMessages().length);
      renderInboxList();
    }

    // Aviso ao solicitante
    const noticeId = push(ref(database, `${TROCAS_INBOX_PATH}/${message.fromUserKey}`)).key;
    await set(ref(database, `${TROCAS_INBOX_PATH}/${message.fromUserKey}/${noticeId}`), {
      requestId: message.requestId,
      fromUserKey: currentUserKey,
      fromName: currentUser?.name || 'Usuário',
      fromShiftName: currentUser?.shiftId || '',
      date: message.date,
      targetShiftId: message.targetShiftId,
      targetShiftName: message.targetShiftName,
      status: 'pending',
      kind: 'accepted-notice',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      noticeText: `${currentUser?.name || 'Um usuário'} aceitou sua solicitação de troca.`
    });
  } catch (error) {
    console.error(error);
    window.alert('Não foi possível aceitar a troca.');
  }
}

async function handleRemove(message) {
  if (!currentUserKey || !message?.id) return;
  try {
    await remove(ref(database, `${TROCAS_INBOX_PATH}/${currentUserKey}/${message.id}`));
    delete inboxCache[message.id];
    updateBadge(pendingMessages().length);
    renderInboxList();
  } catch (error) {
    console.error(error);
    window.alert('Não foi possível remover a mensagem.');
  }
}

async function handleClose(message) {
  if (!currentUserKey || !message?.id) return;
  try {
    await update(ref(database, `${TROCAS_INBOX_PATH}/${currentUserKey}/${message.id}`), {
      status: 'closed',
      updatedAt: serverTimestamp()
    });
    if (inboxCache[message.id]) {
      inboxCache[message.id] = { ...inboxCache[message.id], status: 'closed' };
      updateBadge(pendingMessages().length);
      renderInboxList();
    }
  } catch (error) {
    console.error(error);
    window.alert('Não foi possível fechar a mensagem.');
  }
}

function openRequestDialog() {
  if (!els.requestDialog) return;
  setStatus(els.requestStatus);
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (els.requestDate) els.requestDate.value = iso;
  fillShiftSelect()
    .then(() => els.requestDialog.showModal())
    .catch((error) => {
      console.error(error);
      window.alert('Não foi possível carregar os turnos.');
    });
}

function openInboxDialog() {
  if (!els.inboxDialog) return;
  renderInboxList();
  els.inboxDialog.showModal();
}

function updateVisibility() {
  const isCommon = currentUser?.profile === 'common';
  if (els.trocaButton) els.trocaButton.hidden = !isCommon;
  if (els.inboxButton) els.inboxButton.hidden = !isCommon;
  if (!isCommon) updateBadge(0);
}

async function handleRequestSubmit(event) {
  event.preventDefault();
  setStatus(els.requestStatus);
  const isoDate = els.requestDate?.value || '';
  const shiftId = els.requestShift?.value || '';

  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    setStatus(els.requestStatus, 'Escolha o dia e o mês da troca.', 'error');
    return;
  }
  if (!shiftId) {
    setStatus(els.requestStatus, 'Selecione o turno desejado.', 'error');
    return;
  }

  setStatus(els.requestStatus, 'Enviando solicitação…', 'loading');
  try {
    const result = await createTrocaRequest(isoDate, shiftId);
    setStatus(
      els.requestStatus,
      `Solicitação enviada para ${result.recipientCount} usuário(s) do turno.`,
      'success'
    );
    window.setTimeout(() => {
      els.requestDialog?.close();
      setStatus(els.requestStatus);
    }, 1200);
  } catch (error) {
    console.error(error);
    setStatus(els.requestStatus, error.message || 'Não foi possível enviar a solicitação.', 'error');
  }
}

function bindEvents() {
  els.trocaButton?.addEventListener('click', openRequestDialog);
  els.inboxButton?.addEventListener('click', openInboxDialog);
  els.cancelRequest?.addEventListener('click', () => els.requestDialog?.close());
  els.closeInbox?.addEventListener('click', () => els.inboxDialog?.close());
  els.requestForm?.addEventListener('submit', handleRequestSubmit);
}

document.addEventListener('civiloff:authchange', (event) => {
  const detail = event.detail || {};
  currentUserKey = detail.userKey || '';
  currentUser = detail.user || null;
  updateVisibility();
  subscribeInbox();
});

bindEvents();
updateVisibility();
