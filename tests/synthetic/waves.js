// SPDX-License-Identifier: GPL-3.0-or-later
// Le tre onde a 25 Hz dei test Glasgow della v1: 0 sinusoide, 1 cima piatta, 2 respiro rapido.
'use strict';

const wave = (seconds = 300, kind = 0) => Float64Array.from({length: seconds * 25}, (_, i) => {
  const t = i / 25, v = Math.sin(2 * Math.PI * t / (kind === 2 ? 2.6 : 4.2));
  return v >= 0 ? (kind === 1 ? Math.min(.38, .65 * v) : .43 * v * (1 + .12 * Math.sin(t / 9))) : .43 * v;
});

// Respiri tutti diversi (durata, ampiezza, forma, doppio picco, pausa), per avvicinare le soglie.
// Sequenza pseudocasuale fissa: stesso segnale a ogni esecuzione.
function varied(seconds) {
  let seed = 1;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const values = new Float64Array(seconds * 25);
  for (let from = 0; from < values.length;) {
    const length = 40 + Math.floor(random() * 110), amp = .4 + .12 * random(), shape = 10 ** (2.6 * random() - 1);
    const skew = .6 + .8 * random(), dip = random() < .3 ? .6 * random() : 0, inhale = .3 + .4 * random();
    const exhale = random() < .1 ? 0 : amp;
    for (let i = 0; i < length && from + i < values.length; i++) {
      const p = i / length;
      if (p < inhale) {
        const x = (p / inhale) ** skew;
        values[from + i] = amp * Math.sin(Math.PI * x) ** shape * (1 - dip * Math.exp(-(((x - .5) / .08) ** 2)));
      } else values[from + i] = -exhale * Math.sin(Math.PI * Math.min(1, (p - inhale) / (1 - inhale) * (1 + .5 * dip)));
    }
    from += length;
  }
  return values;
}

module.exports = {wave, varied};
