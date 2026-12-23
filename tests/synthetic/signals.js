// SPDX-License-Identifier: GPL-3.0-or-later
// Ogni campione è una funzione pura di notte, segnale e indice: file fisici e finestre coincidono.
'use strict';

const DAY = 86400000;
const LAST_NIGHT = Date.UTC(2026, 11, 20);

const SIGNALS = {
  'Flow.40ms': (night, i) => i % 100 < 50 ? 0.5 : -0.5,
  'Press.40ms': night => 6 + night % 5,
  'MaskPress.2s': night => 6 + night % 5,
  'Press.2s': night => 6 + night % 5,
  'EprPress.2s': night => 4 + night % 5,
  'Leak.2s': () => 0.1,
  'RespRate.2s': () => 15,
  'TidVol.2s': () => 0.5,
  'MinVent.2s': () => 7.5,
  'Snore.2s': () => 0,
  'FlowLim.2s': (night, i) => i % 100 < 10 ? 0.2 : 0,
  'Pulse.1s': () => -1,
  'SpO2.1s': () => -1,
  ecg: (night, i) => i % 130 < 5 ? 1000 : i % 7 - 3,
  emg: (night, i) => (i * 37 + night) % 2001 - 1000,
};

const sample = (night, signal, index) => SIGNALS[signal](night, index);

const window = (night, signal, from, count) =>
  Float64Array.from({length: count}, (_, i) => sample(night, signal, from + i));

// Notti consecutive di 8 ore, dalle 22 sull'orologio del dispositivo, l'ultima il 2026-12-20.
const catalog = n => Array.from({length: n}, (_, i) => {
  const day = LAST_NIGHT - (n - 1 - i) * DAY;
  return {key: new Date(day).toISOString().slice(0, 10), segments: [{start: day + 22 * 3600000, seconds: 28800}]};
});

module.exports = {sample, window, catalog};
