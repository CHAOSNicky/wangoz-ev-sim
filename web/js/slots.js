/*
 * slots.js — Wangoz delivery slots (day parts). Simulation input, not a §2 value.
 *
 * Wangoz slots are not hourly: a rider books day parts. These timings follow the
 * pattern food-delivery platforms such as Swiggy use (breakfast/morning, lunch
 * peak, evening/snacks, dinner peak). No midnight slot for now. Change the times
 * here; everything else (booking, queue cutoff, early unlock, no-show, grace,
 * breaks, the map and the tests) reads them from this table.
 *
 * Slots are referred to by index (0 = first slot of the day). Consecutive slots
 * merge into one session; a gap between booked slots is a break.
 */
(function (root) {
  'use strict';
  const LIST = [
    { id: 'morning', name: 'Morning', short: 'Mor', start: 8 * 60, end: 11 * 60 + 30 },
    { id: 'lunch', name: 'Lunch', short: 'Lun', start: 11 * 60 + 30, end: 15 * 60 + 30 },
    { id: 'evening', name: 'Evening', short: 'Eve', start: 15 * 60 + 30, end: 19 * 60 },
    { id: 'night', name: 'Night', short: 'Nig', start: 19 * 60, end: 23 * 60 },
  ];

  const pad = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

  const api = {
    LIST,
    count: LIST.length,
    indices: LIST.map((s, i) => i),
    startOf: (i) => LIST[i].start,
    endOf: (i) => LIST[i].end,
    nameOf: (i) => (LIST[i] ? LIST[i].name : '?'),
    shortOf: (i) => (LIST[i] ? LIST[i].short : '?'),
    /** "Lunch (11:30–15:30)" */
    label: (i) => (LIST[i] ? `${LIST[i].name} (${pad(LIST[i].start)}–${pad(LIST[i].end)})` : '?'),
    times: (i) => `${pad(LIST[i].start)}–${pad(LIST[i].end)}`,
    /** Index from an id ("lunch") or a start time ("11:30"). */
    index(key) {
      if (typeof key === 'number') return key;
      const k = String(key).toLowerCase();
      let i = LIST.findIndex((s) => s.id === k || s.name.toLowerCase() === k);
      if (i < 0) i = LIST.findIndex((s) => pad(s.start) === key);
      if (i < 0) throw new Error('Unknown slot: ' + key);
      return i;
    },
    /** Slot running at minute t, or -1 outside slot hours. */
    at(t) { const m = ((t % 1440) + 1440) % 1440; return LIST.findIndex((s) => m >= s.start && m < s.end); },
    /** First slot that has not ended yet at minute t (N if the day's slots are over). */
    nextOrCurrent(t) { const i = LIST.findIndex((s) => t < s.end); return i < 0 ? LIST.length : i; },
    indexOfStart(start) { return LIST.findIndex((s) => s.start === start); },
    /** Formula names for tests: morning_start, lunch_end, ... */
    scope() { const o = {}; LIST.forEach((s) => { o[s.id + '_start'] = s.start; o[s.id + '_end'] = s.end; }); return o; },
  };
  root.WSlots = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
