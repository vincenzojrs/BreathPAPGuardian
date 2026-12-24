// SPDX-License-Identifier: GPL-3.0-or-later
// Test della busta cifrata Philips DreamStation 2, portati da tests/dreamstation2.test.js della v1.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const D = require('../engine/dreamstation2.js');
const P = require('../engine/philips.js');
const {buildNights} = require('../engine/nights.js');
const {envelope} = require('./synthetic/dreamstation2.js');
const F = require('./synthetic/philips.js');

const props = F.props.replace('500X150', '520X150C');

test('DS2 decifra buste OpenSSL indipendenti con chiavi multiple e riutilizzo della cache', async () => {
  const d = D.createDecoder();
  for (const seed of [1, 2, 1]) {
    const plain = Buffer.from('Synthetic patient-owned data ' + seed);
    assert.deepEqual(Buffer.from(await d.decrypt(envelope(plain, seed))), plain);
  }
});

test('DS2 rifiuta troncamenti, intestazioni non supportate, byte alterati e tag azzerati', async () => {
  const d = D.createDecoder(), b = envelope(F.summary());
  for (const length of [0, 5, 30, 201, 202])
    await assert.rejects(() => d.decrypt(b.subarray(0, length)), /DreamStation 2/);
  for (const offset of [0, 50, 70, 150, 190, b.length - 1]) {
    const bad = Buffer.from(b);
    bad[offset] ^= 1;
    await assert.rejects(() => d.decrypt(bad), /DreamStation 2/);
  }
  const zeroPayloadTag = Buffer.from(b);
  zeroPayloadTag.fill(0, 186, 202);
  await assert.rejects(() => d.decrypt(zeroPayloadTag), /authentication failed/);
  const zeroExportTag = Buffer.from(b);
  zeroExportTag.fill(0, 168, 184);
  await assert.rejects(() => d.decrypt(zeroExportTag), /export-key authentication failed/);
});

test('DS2 decifra PROP.BIN e i file terapia .B01/.B02/.B05 per il lettore Philips', async () => {
  const d = D.createDecoder();
  const propText = new TextDecoder().decode(await d.decrypt(envelope(props)));
  const device = P.properties(propText);
  assert.equal(device.model, '520X150C');
  const s = P.parse(await d.decrypt(envelope(F.summary({on: 0, use: 120}))), '0000002A.B01');
  const e = P.parse(await d.decrypt(envelope(F.eventFile())), '0000002A.B02');
  const w = P.parse(await d.decrypt(envelope(F.chunk(5))), '0000002A.B05');
  assert.equal(s.sessions[0].settings.Mode, 'CPAP');
  assert.equal(e.events.length, 4);
  assert(w.signals[0].values instanceof Int8Array);
  assert.equal(w.signals[0].dt, 0.2);
});

test('DS2 decifrato costruisce la notte completa con impostazioni, copertura e flusso', async () => {
  const d = D.createDecoder();
  const device = P.properties(new TextDecoder().decode(await d.decrypt(envelope(props))));
  const records = [
    {tags: device.tags, imported: 0},
    {parsed: P.parse(await d.decrypt(envelope(F.summary({on: 0, use: 120}))), '0000002A.B01'), imported: 0},
    {parsed: P.parse(await d.decrypt(envelope(F.eventFile())), '0000002A.B02'), imported: 0},
    {parsed: P.parse(await d.decrypt(envelope(F.chunk(5))), '0000002A.B05'), imported: 0},
  ];
  const result = buildNights(records), n = result.nights[0];
  assert.match(result.device, /Philips DreamStation 520X150C/);
  assert.equal(n.settings.Mode, 'CPAP');
  assert.equal(n.eventsComplete, true);
  assert.equal(n.usage, 120 / 3600);
  assert.equal(n.channels['PRS1.Flow'].segments[0].dt, 0.2);
});
