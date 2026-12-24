// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

// data: pixel RGBA. Un canvas perso o troppo largo torna tutto dello stesso colore.
function isDrawn(data) {
  for (let i = 4; i < data.length; i++) if (data[i] !== data[i % 4]) return true;
  return false;
}

const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(p * values.length) - 1)];

module.exports = {isDrawn, percentile};
