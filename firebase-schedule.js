import { database } from './firebase-config.js';
import {
  get,
  ref,
  remove,
  serverTimestamp,
  set
} from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js';

const SCHEDULES_PATH = 'civiloff/v1/schedules';
const CYCLE_DAYS = 12;
const SINGLE_OFFSETS = new Set([0]);
const DOUBLE_OFFSETS = new Set([6, 7]);

let currentUserKey = '';
let currentUserName = '';

function toLocalISO(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function fromLocalISO(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
}

function diffDays(later, earlier) {
  const ms = startOfDay(later).getTime() - startOfDay(earlier).getTime();
  return Math.round(ms / 86400000);
}

function monthKey(year, monthIndex) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

function scheduleTypeFor(date, anchor) {
  const delta = diffDays(date, anchor);
  const position = ((delta % CYCLE_DAYS) + CYCLE_DAYS) % CYCLE_DAYS;
  if (SINGLE_OFFSETS.has(position)) return 'single';
  if (DOUBLE_OFFSETS.has(position)) return 'double';
  return 'work';
}

function buildMonthFolgas(anchor, year, monthIndex) {
  const single = [];
  const double = [];
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();

  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(year, monthIndex, day, 12);
    const type = scheduleTypeFor(date, anchor);
    const iso = toLocalISO(date);
    if (type === 'single') single.push(iso);
    if (type === 'double') double.push(iso);
  }

  return {
    key: monthKey(year, monthIndex),
    year,
    month: monthIndex + 1,
    single,
    double,
    offDays: [...single, ...double].sort()
  };
}

function buildThreeMonthWindow(anchorDate) {
  const anchor = startOfDay(anchorDate instanceof Date ? anchorDate : fromLocalISO(anchorDate));
  if (!anchor) return null;

  const today = startOfDay(new Date());
  const center = new Date(today.getFullYear(), today.getMonth(), 1, 12);
  const previous = new Date(center.getFullYear(), center.getMonth() - 1, 1, 12);
  const next = new Date(center.getFullYear(), center.getMonth() + 1, 1, 12);

  const months = {};
  [previous, center, next].forEach((monthStart) => {
    const built = buildMonthFolgas(anchor, monthStart.getFullYear(), monthStart.getMonth());
    months[built.key] = {
      year: built.year,
      month: built.month,
      single: built.single,
      double: built.double,
      offDays: built.offDays
    };
  });

  return {
    anchorDate: toLocalISO(anchor),
    window: {
      previous: monthKey(previous.getFullYear(), previous.getMonth()),
      current: monthKey(center.getFullYear(), center.getMonth()),
      next: monthKey(next.getFullYear(), next.getMonth())
    },
    months
  };
}

async function persistScale(anchorDate) {
  if (!currentUserKey) {
    console.warn('[CivilOff] Escala não salva no Firebase: usuário não autenticado.');
    return { ok: false, reason: 'unauthenticated' };
  }

  const payload = buildThreeMonthWindow(anchorDate);
  if (!payload) {
    return { ok: false, reason: 'invalid-anchor' };
  }

  const scheduleRef = ref(database, `${SCHEDULES_PATH}/${currentUserKey}`);
  await set(scheduleRef, {
    ...payload,
    userKey: currentUserKey,
    userName: currentUserName || null,
    savedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    version: 1
  });

  console.info('[CivilOff] Escala salva no Firebase:', payload.window, Object.keys(payload.months));
  return { ok: true, ...payload };
}

async function loadScale() {
  if (!currentUserKey) return null;
  const snapshot = await get(ref(database, `${SCHEDULES_PATH}/${currentUserKey}`));
  return snapshot.exists() ? snapshot.val() : null;
}

async function clearScale() {
  if (!currentUserKey) return;
  await remove(ref(database, `${SCHEDULES_PATH}/${currentUserKey}`));
}

document.addEventListener('civiloff:authchange', (event) => {
  const detail = event.detail || {};
  currentUserKey = detail.userKey || '';
  currentUserName = detail.user?.name || '';

  if (!currentUserKey) return;

  // Prioridade: âncora remota; se não houver, sobe a local para o Firebase.
  (async () => {
    try {
      const remote = await loadScale();
      if (remote?.anchorDate) {
        document.dispatchEvent(new CustomEvent('civiloff:scaleloaded', {
          detail: { anchorDate: remote.anchorDate, schedule: remote }
        }));
        await persistScale(remote.anchorDate);
        return;
      }

      const local = JSON.parse(localStorage.getItem('copomCivilFolgaConfig:v1') || 'null');
      if (local?.anchorDate) {
        await persistScale(local.anchorDate);
      }
    } catch (error) {
      console.warn('[CivilOff] Falha ao sincronizar escala:', error);
    }
  })();
});

window.CivilOffSchedule = Object.freeze({
  persistScale,
  loadScale,
  clearScale,
  buildThreeMonthWindow,
  getUserKey: () => currentUserKey
});
