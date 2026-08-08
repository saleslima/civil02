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
const TROCAS_DOCS_PATH = 'civiloff/v1/trocas/documents';

let currentUserKey = '';
let currentUser = null;
let unsubscribeInbox = null;
let unsubscribeAdminRequests = null;
let inboxCache = {};
let adminRequestsCache = {};
let openDocumentId = '';
let openDocumentData = null;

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
  closeInbox: document.querySelector('#closeTrocaInbox'),
  adminList: document.querySelector('#trocaAdminList'),
  adminEmpty: document.querySelector('#trocaAdminEmpty'),
  adminCount: document.querySelector('#trocaAdminCount'),
  adminBadge: document.querySelector('#adminTrocasBadge'),
  docDialog: document.querySelector('#trocaDocDialog'),
  docMeta: document.querySelector('#trocaDocMeta'),
  docSignAreas: document.querySelector('#trocaDocSignAreas'),
  docStatus: document.querySelector('#trocaDocStatus'),
  closeDoc: document.querySelector('#closeTrocaDoc')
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

function pendingAdminRequests() {
  return Object.entries(adminRequestsCache)
    .map(([id, request]) => ({ id, ...request }))
    .filter((request) => request.status === 'accepted' && request.adminStatus !== 'acknowledged')
    .sort((a, b) => (Number(b.acceptedAt) || Number(b.updatedAt) || 0) - (Number(a.acceptedAt) || Number(a.updatedAt) || 0));
}

function updateAdminBadge(count) {
  const value = Number(count) || 0;
  if (els.adminBadge) {
    els.adminBadge.textContent = String(value);
    els.adminBadge.hidden = value <= 0;
  }
  if (els.adminCount) els.adminCount.textContent = String(value);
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
    if (message.kind === 'accepted-notice') title.textContent = 'Troca aceita';
    else if (message.kind === 'supervision-ack') title.textContent = 'Supervisão ciente';
    else title.textContent = message.fromName || 'Usuário';
    card.appendChild(title);

    const meta = document.createElement('p');
    meta.className = 'troca-message-meta';
    if (message.kind === 'accepted-notice') {
      meta.textContent = message.noticeText || `${message.fromName} aceitou sua solicitação.`;
    } else if (message.kind === 'supervision-ack') {
      meta.textContent = message.noticeText
        || `Supervisão ciente da troca em ${formatDateBr(message.date)}. Abra o documento e assine.`;
    } else {
      meta.textContent = `Quer trocar em ${formatDateBr(message.date)} • Turno ${message.targetShiftName || message.targetShiftId || ''}`;
    }
    card.appendChild(meta);

    if (message.kind !== 'accepted-notice' && message.kind !== 'supervision-ack' && message.fromShiftName) {
      const from = document.createElement('p');
      from.className = 'troca-message-from';
      from.textContent = `Turno de origem: ${message.fromShiftName}`;
      card.appendChild(from);
    }

    const actions = document.createElement('div');
    actions.className = 'troca-message-actions';

    if (message.kind === 'supervision-ack' && message.documentId) {
      const openDoc = document.createElement('button');
      openDoc.type = 'button';
      openDoc.className = 'troca-action accept';
      openDoc.textContent = 'Abrir documento';
      openDoc.addEventListener('click', () => openDocument(message.documentId));
      actions.appendChild(openDoc);
    }

    if (!message.kind || message.kind === 'request') {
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

function renderAdminList() {
  if (!els.adminList) return;
  const requests = pendingAdminRequests();
  els.adminList.replaceChildren();
  if (els.adminEmpty) els.adminEmpty.hidden = requests.length > 0;
  updateAdminBadge(requests.length);

  requests.forEach((request) => {
    const card = document.createElement('article');
    card.className = 'admin-list-card';

    const info = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = `${request.fromName || 'Solicitante'} ↔ ${request.acceptedByName || 'Aceitante'}`;
    const span = document.createElement('span');
    span.textContent = `${formatDateBr(request.date)} • ${request.targetShiftName || request.targetShiftId || ''}`;
    const tags = document.createElement('div');
    tags.className = 'admin-tags';
    const tagA = document.createElement('small');
    tagA.textContent = `De: ${request.fromShiftName || '—'}`;
    const tagB = document.createElement('small');
    tagB.textContent = `Para: ${request.targetShiftName || '—'}`;
    tags.append(tagA, tagB);
    info.append(strong, span, tags);

    const actions = document.createElement('div');
    actions.className = 'admin-list-actions';
    const ciente = document.createElement('button');
    ciente.type = 'button';
    ciente.className = 'admin-action';
    ciente.textContent = 'Ciente';
    ciente.addEventListener('click', () => handleAdminCiente(request));
    actions.appendChild(ciente);

    card.append(info, actions);
    els.adminList.appendChild(card);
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

function subscribeAdminRequests() {
  if (unsubscribeAdminRequests) {
    unsubscribeAdminRequests();
    unsubscribeAdminRequests = null;
  }
  adminRequestsCache = {};
  updateAdminBadge(0);
  renderAdminList();

  if (currentUser?.profile !== 'admin') return;

  unsubscribeAdminRequests = onValue(ref(database, TROCAS_REQUESTS_PATH), (snapshot) => {
    adminRequestsCache = snapshot.val() || {};
    renderAdminList();
  }, (error) => {
    console.warn('[CivilOff] Trocas admin:', error);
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
    adminStatus: 'none',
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
      kind: 'request',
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

  await update(ref(database), inboxWrites);

  return { requestId, recipientCount: recipients.length };
}

async function handleAccept(message) {
  if (!currentUserKey || !message?.id || !message.requestId) return;
  if (!window.confirm(`Aceitar a troca de ${message.fromName} em ${formatDateBr(message.date)}?`)) return;

  try {
    await update(ref(database, `${TROCAS_REQUESTS_PATH}/${message.requestId}`), {
      status: 'accepted',
      adminStatus: 'pending',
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
      noticeText: `${currentUser?.name || 'Um usuário'} aceitou sua solicitação de troca. Aguardando ciente da supervisão.`
    });
  } catch (error) {
    console.error(error);
    window.alert('Não foi possível aceitar a troca.');
  }
}

async function handleAdminCiente(request) {
  if (currentUser?.profile !== 'admin' || !request?.id) return;
  if (!request.fromUserKey || !request.acceptedBy) {
    window.alert('Troca incompleta: faltam os dois interessados.');
    return;
  }
  if (!window.confirm('Confirmar ciente da supervisão e enviar o documento aos dois interessados?')) return;

  try {
    const documentId = request.id;
    const documentPayload = {
      requestId: request.id,
      date: request.date,
      fromShiftName: request.fromShiftName || '',
      targetShiftName: request.targetShiftName || '',
      targetShiftId: request.targetShiftId || '',
      adminAckBy: currentUserKey,
      adminAckByName: currentUser?.name || 'Admin',
      adminAckAt: serverTimestamp(),
      status: 'awaiting-signatures',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      partyA: {
        userKey: request.fromUserKey,
        name: request.fromName || 'Solicitante',
        role: 'requester',
        signature: null,
        signedAt: null
      },
      partyB: {
        userKey: request.acceptedBy,
        name: request.acceptedByName || 'Aceitante',
        role: 'accepter',
        signature: null,
        signedAt: null
      }
    };

    await set(ref(database, `${TROCAS_DOCS_PATH}/${documentId}`), documentPayload);

    await update(ref(database, `${TROCAS_REQUESTS_PATH}/${request.id}`), {
      adminStatus: 'acknowledged',
      adminAckBy: currentUserKey,
      adminAckByName: currentUser?.name || 'Admin',
      adminAckAt: serverTimestamp(),
      documentId,
      updatedAt: serverTimestamp()
    });

    const noticeText = `Supervisão ciente da troca em ${formatDateBr(request.date)}. Abra o documento anexo e assine na tela.`;
    const inboxWrites = {};
    [request.fromUserKey, request.acceptedBy].forEach((userKey) => {
      const messageId = push(ref(database, `${TROCAS_INBOX_PATH}/${userKey}`)).key;
      inboxWrites[`${TROCAS_INBOX_PATH}/${userKey}/${messageId}`] = {
        requestId: request.id,
        documentId,
        kind: 'supervision-ack',
        fromUserKey: currentUserKey,
        fromName: currentUser?.name || 'Supervisão',
        date: request.date,
        targetShiftId: request.targetShiftId,
        targetShiftName: request.targetShiftName,
        status: 'pending',
        noticeText,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };
    });
    await update(ref(database), inboxWrites);

    window.alert('Ciente registrado. Documento enviado aos dois interessados.');
  } catch (error) {
    console.error(error);
    window.alert('Não foi possível registrar o ciente.');
  }
}

function isCanvasBlank(canvas) {
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return false;
  }
  return true;
}

function exportSignature(canvas) {
  const out = document.createElement('canvas');
  out.width = 420;
  out.height = 160;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.55);
}

function bindSignaturePad(canvas) {
  const ctx = canvas.getContext('2d');
  const ratio = Math.max(window.devicePixelRatio || 1, 1);
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#102033';

  let drawing = false;
  let lastX = 0;
  let lastY = 0;

  const point = (event) => {
    const bounds = canvas.getBoundingClientRect();
    const source = event.touches?.[0] || event;
    return {
      x: source.clientX - bounds.left,
      y: source.clientY - bounds.top
    };
  };

  const start = (event) => {
    event.preventDefault();
    drawing = true;
    const p = point(event);
    lastX = p.x;
    lastY = p.y;
  };

  const move = (event) => {
    if (!drawing) return;
    event.preventDefault();
    const p = point(event);
    ctx.beginPath();
    ctx.moveTo(lastX, lastY);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    lastX = p.x;
    lastY = p.y;
  };

  const end = () => {
    drawing = false;
  };

  canvas.addEventListener('pointerdown', start);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointerleave', end);
  canvas.addEventListener('pointercancel', end);
}

function renderDocument(doc) {
  if (!els.docMeta || !els.docSignAreas) return;
  setStatus(els.docStatus);
  els.docMeta.replaceChildren();
  els.docSignAreas.replaceChildren();

  const rows = [
    ['Data da troca', formatDateBr(doc.date)],
    ['Turno de origem', doc.fromShiftName || '—'],
    ['Turno desejado', doc.targetShiftName || '—'],
    ['Supervisão', doc.adminAckByName || '—'],
    ['Status', doc.status === 'completed' ? 'Assinado pelos dois' : 'Aguardando assinaturas']
  ];

  rows.forEach(([label, value]) => {
    const item = document.createElement('div');
    item.className = 'troca-doc-row';
    const dt = document.createElement('span');
    dt.textContent = label;
    const dd = document.createElement('strong');
    dd.textContent = value;
    item.append(dt, dd);
    els.docMeta.appendChild(item);
  });

  ['partyA', 'partyB'].forEach((partyKey) => {
    const party = doc[partyKey];
    if (!party) return;
    const block = document.createElement('section');
    block.className = 'troca-sign-block';

    const heading = document.createElement('h3');
    heading.textContent = `Assinatura — ${party.name}`;
    block.appendChild(heading);

    const role = document.createElement('p');
    role.className = 'troca-message-from';
    role.textContent = party.role === 'requester' ? 'Solicitante' : 'Aceitante';
    block.appendChild(role);

    if (party.signature) {
      const img = document.createElement('img');
      img.className = 'troca-signature-image';
      img.alt = `Assinatura de ${party.name}`;
      img.src = party.signature;
      block.appendChild(img);
      const done = document.createElement('p');
      done.className = 'troca-sign-done';
      done.textContent = 'Assinatura registrada';
      block.appendChild(done);
    } else if (party.userKey === currentUserKey) {
      const canvas = document.createElement('canvas');
      canvas.className = 'troca-signature-canvas';
      canvas.setAttribute('aria-label', `Assine aqui, ${party.name}`);
      block.appendChild(canvas);

      const actions = document.createElement('div');
      actions.className = 'troca-message-actions';

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'troca-action close';
      clearBtn.textContent = 'Limpar';
      clearBtn.addEventListener('click', () => {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'troca-action accept';
      saveBtn.textContent = 'Confirmar assinatura';
      saveBtn.addEventListener('click', () => savePartySignature(partyKey, canvas));

      actions.append(clearBtn, saveBtn);
      block.appendChild(actions);

      requestAnimationFrame(() => bindSignaturePad(canvas));
    } else {
      const waiting = document.createElement('p');
      waiting.className = 'troca-inbox-empty';
      waiting.textContent = 'Aguardando assinatura deste interessado.';
      block.appendChild(waiting);
    }

    els.docSignAreas.appendChild(block);
  });
}

async function openDocument(documentId) {
  if (!documentId || !els.docDialog) return;
  openDocumentId = documentId;
  setStatus(els.docStatus, 'Carregando documento…', 'loading');
  try {
    const snapshot = await get(ref(database, `${TROCAS_DOCS_PATH}/${documentId}`));
    const doc = snapshot.val();
    if (!doc) throw new Error('Documento não encontrado.');
    openDocumentData = doc;
    renderDocument(doc);
    els.docDialog.showModal();
  } catch (error) {
    console.error(error);
    setStatus(els.docStatus);
    window.alert(error.message || 'Não foi possível abrir o documento.');
  }
}

async function savePartySignature(partyKey, canvas) {
  if (!openDocumentId || !currentUserKey) return;
  if (isCanvasBlank(canvas)) {
    setStatus(els.docStatus, 'Desenhe sua assinatura antes de confirmar.', 'error');
    return;
  }

  setStatus(els.docStatus, 'Salvando assinatura…', 'loading');
  try {
    const signature = exportSignature(canvas);
    const snap = await get(ref(database, `${TROCAS_DOCS_PATH}/${openDocumentId}`));
    const doc = snap.val();
    if (!doc?.[partyKey] || doc[partyKey].userKey !== currentUserKey) {
      throw new Error('Você não pode assinar este campo.');
    }
    if (doc[partyKey].signature) {
      throw new Error('Sua assinatura já foi registrada.');
    }

    const otherKey = partyKey === 'partyA' ? 'partyB' : 'partyA';
    const bothDone = Boolean(doc[otherKey]?.signature);
    const patch = {
      [`${partyKey}/signature`]: signature,
      [`${partyKey}/signedAt`]: serverTimestamp(),
      updatedAt: serverTimestamp(),
      status: bothDone ? 'completed' : 'awaiting-signatures'
    };
    await update(ref(database, `${TROCAS_DOCS_PATH}/${openDocumentId}`), patch);

    const refreshed = await get(ref(database, `${TROCAS_DOCS_PATH}/${openDocumentId}`));
    openDocumentData = refreshed.val();
    renderDocument(openDocumentData);
    setStatus(els.docStatus, 'Assinatura salva.', 'success');
  } catch (error) {
    console.error(error);
    setStatus(els.docStatus, error.message || 'Não foi possível salvar a assinatura.', 'error');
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
  els.closeDoc?.addEventListener('click', () => els.docDialog?.close());
  els.requestForm?.addEventListener('submit', handleRequestSubmit);
}

document.addEventListener('civiloff:authchange', (event) => {
  const detail = event.detail || {};
  currentUserKey = detail.userKey || '';
  currentUser = detail.user || null;
  updateVisibility();
  subscribeInbox();
  subscribeAdminRequests();
});

bindEvents();
updateVisibility();
