// SPDX-License-Identifier: GPL-3.0-or-later
// ZIP sintetico, scritto senza il lettore sotto test. method: 0 memorizzato, 8 deflate.
'use strict';
const zlib = require('node:zlib');

function zip(files, method = 8) {
  const locals = [], central = [];
  let offset = 0;
  for (const {path, data} of files) {
    const name = Buffer.from(path), raw = Buffer.from(data);
    const packed = method === 8 ? zlib.deflateRawSync(raw) : raw, crc = zlib.crc32(raw);
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    entry.writeUInt32LE(0x02014b50);
    for (const [header, at] of [[local, 8], [entry, 10]]) {
      header.writeUInt16LE(method, at);
      header.writeUInt32LE(crc, at + 6);
      header.writeUInt32LE(packed.length, at + 10);
      header.writeUInt32LE(raw.length, at + 14);
      header.writeUInt16LE(name.length, at + 18);
    }
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    central.push(entry, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

module.exports = {zip};
