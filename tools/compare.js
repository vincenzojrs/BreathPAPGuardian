// SPDX-License-Identifier: GPL-3.0-or-later
// Elenca le differenze tra il risultato del motore nuovo (actual) e quello della v1 (expected), con il percorso.
'use strict';
const {inspect} = require('node:util');

const show = value => inspect(value, {depth: 0, breakLength: Infinity});
const type = value => Object.getPrototypeOf(value)?.constructor.name ?? 'oggetto';
const isList = value => Array.isArray(value) || ArrayBuffer.isView(value);
const isNumbers = list => ArrayBuffer.isView(list) || list.every(v => typeof v === 'number');
// Le notti si riconoscono dalla data, non dalla posizione.
const keyed = list => Array.isArray(list) && list.every(v => typeof v?.key === 'string') && new Set(list.map(v => v.key)).size === list.length;

function differences(actual, expected, path = '', found = []) {
  if (Object.is(actual, expected)) return found;
  if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') {
    found.push(`${path}: v1 ${show(expected)}, motore ${show(actual)}`);
  } else if (type(actual) !== type(expected)) {
    found.push(`${path}: tipo v1 ${type(expected)}, motore ${type(actual)}`);
  } else if (isList(expected) && isNumbers(expected) && isNumbers(actual)) {
    if (actual.length !== expected.length) found.push(`${path}: lunghezza v1 ${expected.length}, motore ${actual.length}`);
    else {
      let first = -1, count = 0;
      for (let i = 0; i < expected.length; i++) if (!Object.is(actual[i], expected[i])) { if (!count++) first = i; }
      if (count) found.push(`${path}[${first}]: v1 ${show(expected[first])}, motore ${show(actual[first])} (${count} ${count === 1 ? 'valore diverso' : 'valori diversi'} su ${expected.length})`);
    }
  } else if (keyed(actual) && keyed(expected)) {
    const byKey = list => Object.fromEntries(list.map(v => [v.key, v]));
    const before = found.length;
    fields(byKey(actual), byKey(expected), key => `${path}[${key}]`, found);
    if (found.length === before && actual.some((v, i) => v.key !== expected[i].key)) found.push(`${path}: stesse voci in ordine diverso`);
  } else if (Array.isArray(expected)) {
    if (actual.length !== expected.length) found.push(`${path}: lunghezza v1 ${expected.length}, motore ${actual.length}`);
    else expected.forEach((value, i) => differences(actual[i], value, `${path}[${i}]`, found));
  } else fields(actual, expected, key => path ? `${path}.${key}` : key, found);
  return found;
}

function fields(actual, expected, pathOf, found) {
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!Object.hasOwn(actual, key)) found.push(`${pathOf(key)}: manca nel motore`);
    else if (!Object.hasOwn(expected, key)) found.push(`${pathOf(key)}: manca nella v1`);
    else differences(actual[key], expected[key], pathOf(key), found);
  }
}

module.exports = {differences};
