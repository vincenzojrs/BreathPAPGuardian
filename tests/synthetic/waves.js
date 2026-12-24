// SPDX-License-Identifier: GPL-3.0-or-later
// Le tre onde a 25 Hz dei test Glasgow della v1: 0 sinusoide, 1 cima piatta, 2 respiro rapido.
'use strict';

const wave = (seconds = 300, kind = 0) => Float64Array.from({length: seconds * 25}, (_, i) => {
  const t = i / 25, v = Math.sin(2 * Math.PI * t / (kind === 2 ? 2.6 : 4.2));
  return v >= 0 ? (kind === 1 ? Math.min(.38, .65 * v) : .43 * v * (1 + .12 * Math.sin(t / 9))) : .43 * v;
});

module.exports = {wave};
