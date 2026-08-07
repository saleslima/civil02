import { getApp, getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js';

export const firebaseConfig = Object.freeze({
  apiKey: 'AIzaSyDd3vBArUAfyoNv7PjmSgr-OUl3r9xns',
  authDomain: 'civiloff.firebaseapp.com',
  databaseURL: 'https://civiloff-default-rtdb.firebaseio.com',
  projectId: 'civiloff',
  storageBucket: 'civiloff.firebasestorage.app',
  messagingSenderId: '790025176243',
  appId: '1:790025176243:web:53845941768a7f501f1cc6',
  measurementId: 'G-3G5RG8KK6E'
});

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
