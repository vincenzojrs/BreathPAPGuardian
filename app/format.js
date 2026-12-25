// SPDX-License-Identifier: GPL-3.0-or-later
// Numeri e durate come li mostra la pagina.
export const number=v=>v===null?'-':v.toLocaleString('it-IT',{maximumFractionDigits:2});
export function duration(hours){const minutes=Math.round(hours*60);return `${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;}
