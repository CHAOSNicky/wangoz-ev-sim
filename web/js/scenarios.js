/*
 * scenarios.js — rule tests. Each scenario is plain data:
 *   slots   : [["HH:MM","HH:MM"], ...]       the rider's EV slots
 *   rider   : { type: "1to2" | "3plus", discipline: { monthCount, earlyCancels, damageCount } }
 *   grace   : the order situation at slot end (one object, or a list for several grace periods)
 *   events  : what happens, in time order
 *   expect  : values to check — "=..." strings are formulas over the §2 values
 *
 * Formula names are the §2 keys (e.g. in_slot_rate_paise_per_km) plus
 * insurance_excess_paise, cancel_warning_window_minutes, return_deadline_buffer_minutes.
 * Add a scenario by copying one below. The team can export them as JSON from the Tests tab.
 */
(function (root) {
  'use strict';
  const IN = 'in_slot_rate_paise_per_km';
  const OTK = 'overtime_km_rate_paise_per_km';
  const OTT = 'overtime_time_rate_paise_per_min';
  const TB = 'grace_time_buffer_minutes';
  const KB = 'grace_km_buffer';
  const OTP = 'overtime_km_phase_minutes';

  const scenarios = [
    // ---------------- Grace & overtime ----------------
    {
      id: 'grace-return-ok', group: 'Grace & overtime',
      title: '1–2 slot rider returns within grace',
      rules: ['§4.2', '§6.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      grace: { stage: 'none', posToHubKm: 3, posToHubMin: 9 },
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '13:00', km: 18 },
        { type: 'drive', from: '13:00', to: '13:10', km: 3 },
        { t: '13:10', type: 'endRide' },
      ],
      expect: {
        tripCostPaise: `=21*${IN}`, 'seg.IN_SLOT': 18, 'seg.GRACE': 3,
        graceKmAllowance: `=3+${KB}`, graceTimeAllowance: `=9+${TB}`, warningCount: 0, tripPhase: 'CLOSED',
      },
    },
    {
      id: 'grace-km-breach', group: 'Grace & overtime',
      title: 'Grace km limit crossed → overtime km rate + EV warning',
      rules: ['§6.2', '§6.4', '§10.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      grace: { stage: 'none', posToHubKm: 2, posToHubMin: 6 },
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '13:00', km: 15 },
        { type: 'drive', from: '13:00', to: '13:10', km: 16 },
        { t: '13:10', type: 'endRide' },
      ],
      expect: {
        tripCostPaise: `=(15+2+${KB})*${IN} + (16-2-${KB})*${OTK}`,
        'seg.OVERTIME_KM': `=16-2-${KB}`, warnings: ['EV'],
      },
    },
    {
      id: 'grace-time-ladder', group: 'Grace & overtime',
      title: 'Grace time runs out → km overtime, then per-minute until the admin immobilises (only when stationary)',
      rules: ['§6.4', '§17'],
      rider: { type: '1to2' }, slots: [['18:00', '19:00']],
      grace: { stage: 'none', posToHubKm: 4, posToHubMin: 12 },
      events: [
        { t: '17:55', type: 'unlock' },
        { type: 'drive', from: '17:55', to: '19:00', km: 20 },
        { type: 'drive', from: '19:00', to: '19:20', km: 6 },
        { type: 'wait', from: '19:20', to: `=19*60+12+${TB}+5` },
        { type: 'drive', from: `=19*60+12+${TB}+5`, to: `=19*60+12+${TB}+10`, km: 2 },
        { t: `=19*60+12+${TB}+10`, type: 'immobilize', stationary: false },
        { type: 'drive', from: `=19*60+12+${TB}+10`, to: `=19*60+12+${TB}+${OTP}`, km: 3 },
        { type: 'wait', from: `=19*60+12+${TB}+${OTP}`, to: `=19*60+12+${TB}+${OTP}+23` },
        { t: `=19*60+12+${TB}+${OTP}+23`, type: 'immobilize', stationary: true },
      ],
      expect: {
        tripCostPaise: `=26*${IN} + 5*${OTK} + 23*${OTT}`,
        'seg.OVERTIME_KM': 5, 'seg.OVERTIME_TIME_MIN': 23,
        warnings: ['EV'], immobilizeRefused: 1, tripPhase: 'FORCE_ENDED',
      },
    },
    {
      id: 'grace-to-customer', group: 'Grace & overtime',
      title: 'Slot ends with order picked up → grace covers customer route + return',
      rules: ['§6.2'],
      rider: { type: '1to2' }, slots: [['20:00', '21:00']],
      grace: { stage: 'to_customer', toCustKm: 2.5, custToHubKm: 3.5, remainingDeliveryMin: 8, custToHubMin: 10 },
      events: [
        { t: '19:55', type: 'unlock' },
        { type: 'drive', from: '19:55', to: '21:00', km: 12 },
        { type: 'drive', from: '21:00', to: '21:20', km: 6 },
        { t: '21:20', type: 'endRide' },
      ],
      expect: {
        graceKmAllowance: `=2.5+3.5+${KB}`, graceTimeAllowance: `=8+10+${TB}`,
        tripCostPaise: `=18*${IN}`, warningCount: 0,
      },
    },
    {
      id: 'grace-restaurant-delay', group: 'Grace & overtime',
      title: 'Restaurant delay extends the grace time',
      rules: ['§6.2'],
      rider: { type: '1to2' }, slots: [['13:00', '14:00']],
      grace: { stage: 'at_restaurant', toRestaurantKm: 0, restToCustKm: 3, custToHubKm: 3, remainingDeliveryMin: 15, custToHubMin: 9 },
      events: [
        { t: '12:55', type: 'unlock' },
        { type: 'drive', from: '12:55', to: '14:00', km: 14 },
        { type: 'wait', from: '14:00', to: '14:05' },
        { t: '14:05', type: 'restaurantDelay', minutes: 20 },
        { type: 'wait', from: '14:05', to: '14:30' },
        { type: 'drive', from: '14:30', to: '14:50', km: 6 },
        { t: '14:50', type: 'endRide' },
      ],
      expect: {
        graceTimeAllowance: `=15+9+${TB}`, graceExtensionMin: 20, warningCount: 0, tripCostPaise: `=20*${IN}`,
      },
    },
    {
      id: 'three-plus-break', group: 'Grace & overtime',
      title: '3+ rider keeps the scooter through the break; grace only after the last slot',
      rules: ['§4.1', '§6.1'],
      rider: { type: '3plus' }, slots: [['11:00', '12:00'], ['12:00', '13:00'], ['13:00', '14:00'], ['18:00', '19:00']],
      grace: { stage: 'none', posToHubKm: 3, posToHubMin: 9 },
      events: [
        { t: '10:55', type: 'unlock' },
        { type: 'drive', from: '10:55', to: '14:00', km: 40 },
        { type: 'drive', from: '14:00', to: '14:30', km: 5 },
        { type: 'wait', from: '14:30', to: '17:40' },
        { type: 'drive', from: '17:40', to: '18:00', km: 4 },
        { type: 'drive', from: '18:00', to: '19:00', km: 10 },
        { type: 'drive', from: '19:00', to: '19:12', km: 3 },
        { t: '19:12', type: 'endRide' },
      ],
      expect: {
        'seg.IN_SLOT': 50, 'seg.BREAK': 9, 'seg.GRACE': 3, graceCount: 1,
        tripCostPaise: `=62*${IN}`, warningCount: 0,
      },
    },
    {
      id: 'hub-idle-autoend', group: 'Grace & overtime',
      title: 'Forgotten End Ride → auto-end, billed only until the scooter stopped',
      rules: ['§8.3'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      grace: { stage: 'none', posToHubKm: 2, posToHubMin: 6 },
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '13:00', km: 14 },
        { type: 'drive', from: '13:00', to: '13:08', km: 2 },
        { t: '13:08', type: 'park' },
        { type: 'wait', from: '13:08', to: '=13*60+8+hub_idle_autoend_minutes' },
        { t: '=13*60+8+hub_idle_autoend_minutes', type: 'autoEnd' },
      ],
      expect: {
        tripCostPaise: `=16*${IN}`, warningCount: 0, stopReason: 'HUB_IDLE_AUTOEND', billingStop: '13:08', assumptions: ['A3'],
      },
    },

    // ---------------- Unlock ----------------
    {
      id: 'unlock-early-window', group: 'Unlock',
      title: 'Unlock opens exactly at slot start − early unlock minutes',
      rules: ['§3.5', '§5.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [
        { t: '=12*60-early_unlock_minutes-5', type: 'unlock' },
        { t: '=12*60-early_unlock_minutes', type: 'unlock' },
      ],
      expect: { unlockOk: [false, true], unlockFailures: ['WINDOW'] },
    },
    {
      id: 'unlock-unpaid-limit', group: 'Unlock',
      title: 'Unpaid limit = earnings share + deposit; checked at unlock',
      rules: ['§11.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [
        { t: '11:55', type: 'unlock', money: { weeklyUnpaidEarningsPaise: 400000, unsettledEvPaise: '=unpaid_limit_earnings_pct/100*400000+security_deposit_paise+100' } },
        { t: '11:56', type: 'unlock', money: { weeklyUnpaidEarningsPaise: 400000, unsettledEvPaise: '=unpaid_limit_earnings_pct/100*400000+security_deposit_paise-100' } },
      ],
      expect: {
        unlockOk: [false, true], unlockFailures: ['UNPAID_LIMIT'],
        allowedPaise: '=unpaid_limit_earnings_pct/100*400000+security_deposit_paise',
      },
    },
    {
      id: 'unlock-new-rider', group: 'Unlock',
      title: 'New rider with ₹0 earnings can still start (deposit cushion)',
      rules: ['§11.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [{ t: '11:55', type: 'unlock', money: { weeklyUnpaidEarningsPaise: 0, unsettledEvPaise: 0 } }],
      expect: { unlockOk: [true], allowedPaise: '=security_deposit_paise' },
    },
    {
      id: 'fault-swap-valid', group: 'Unlock',
      title: 'Valid fault within the swap window → ₹0, no warning, second scooter',
      rules: ['§5.4'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      grace: { stage: 'none', posToHubKm: 2, posToHubMin: 6 },
      events: [
        { t: '11:52', type: 'unlock' },
        { type: 'drive', from: '11:52', to: '11:58', km: 1 },
        { t: '11:58', type: 'faultSwap', valid: true },
        { t: '12:00', type: 'unlock' },
        { type: 'drive', from: '12:00', to: '13:00', km: 15 },
        { type: 'drive', from: '13:00', to: '13:08', km: 2 },
        { t: '13:08', type: 'endRide' },
      ],
      expect: { trips: 2, tripCosts: [0, `=17*${IN}`], warningCount: 0 },
    },
    {
      id: 'fault-swap-false', group: 'Unlock',
      title: 'False fault report → EV warning, trip continues',
      rules: ['§5.4', '§10.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      grace: { stage: 'none', posToHubKm: 1.5, posToHubMin: 5 },
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '12:00', km: 1 },
        { t: '12:00', type: 'faultSwap', valid: false },
        { type: 'drive', from: '12:00', to: '13:00', km: 14 },
        { type: 'drive', from: '13:00', to: '13:05', km: 1.5 },
        { t: '13:05', type: 'endRide' },
      ],
      expect: { warnings: ['EV'], tripCostPaise: `=16.5*${IN}`, trips: 1 },
    },

    // ---------------- Breakdown, emergency, accident ----------------
    {
      id: 'breakdown-continue', group: 'Breakdown & emergency',
      title: 'Breakdown → continue, back online in time: billing stops, no warning',
      rules: ['§9.1'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '12:20', km: 8 },
        { t: '12:20', type: 'breakdown', choice: 'continue', backOnlineAfterMin: '=breakdown_continue_window_minutes-10' },
      ],
      expect: { tripCostPaise: `=8*${IN}`, warningCount: 0, stopReason: 'BREAKDOWN', tripPhase: 'CLOSED' },
    },
    {
      id: 'breakdown-continue-late', group: 'Breakdown & emergency',
      title: 'Breakdown → continue, but not back online in time: Both warning',
      rules: ['§9.1', '§10.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '12:20', km: 8 },
        { t: '12:20', type: 'breakdown', choice: 'continue', backOnlineAfterMin: '=breakdown_continue_window_minutes+15' },
      ],
      expect: { tripCostPaise: `=8*${IN}`, warnings: ['BOTH'] },
    },
    {
      id: 'breakdown-end', group: 'Breakdown & emergency',
      title: 'Breakdown → end session: Wangoz slot cancelled, Both warning',
      rules: ['§9.1', '§10.2'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '12:20', km: 8 },
        { t: '12:20', type: 'breakdown', choice: 'end' },
      ],
      expect: { tripCostPaise: `=8*${IN}`, warnings: ['BOTH'], slotCancelled: true },
    },
    {
      id: 'emergency-return', group: 'Breakdown & emergency',
      title: 'Personal emergency → billing stops, return is unbilled, Both warning',
      rules: ['§9.2'],
      rider: { type: '1to2' }, slots: [['18:00', '19:00']],
      events: [
        { t: '17:55', type: 'unlock' },
        { type: 'drive', from: '17:55', to: '18:40', km: 10 },
        { t: '18:40', type: 'emergency', canReturn: true },
        { type: 'drive', from: '18:40', to: '18:50', km: 3 },
        { t: '18:50', type: 'arriveHub' },
      ],
      expect: { tripCostPaise: `=10*${IN}`, 'seg.UNBILLED_KM': 3, warnings: ['BOTH'], slotCancelled: true, tripPhase: 'CLOSED' },
    },
    {
      id: 'damage-second', group: 'Breakdown & emergency',
      title: '2nd rider-caused damage → insurance excess, no warning',
      rules: ['§9.3', '§12.1'],
      rider: { type: '1to2', discipline: { damageCount: 1 } }, slots: [['12:00', '13:00']],
      events: [
        { t: '11:55', type: 'unlock' },
        { type: 'drive', from: '11:55', to: '12:20', km: 8 },
        { t: '12:20', type: 'accident', riderCaused: true },
      ],
      expect: { totalPaise: `=8*${IN} + insurance_excess_paise`, warningCount: 0, assumptions: ['A5'] },
    },

    // ---------------- Warnings & cancellations ----------------
    {
      id: 'noshow-crosses-limit', group: 'Warnings & cancellations',
      title: 'EV no-show crosses the monthly limit → penalty + EV ban',
      rules: ['§3.5', '§10.1', '§10.3'],
      rider: { type: '1to2', discipline: { monthCount: '=monthly_warning_limit' } },
      slots: [['12:00', '13:00'], ['18:00', '19:00']],
      events: [
        { t: '=12*60+no_show_minutes+1', type: 'noShow', slot: 0 },
        { t: '17:55', type: 'unlock', slot: 1 },
      ],
      expect: {
        reservationStates: ['EXPIRED_NO_SHOW', 'RESERVED'], warnings: ['EV'],
        penaltyPaise: '=ev_warning_penalty_paise', banDays: '=ev_ban_days', totalPaise: '=ev_warning_penalty_paise',
        unlockOk: [false], unlockFailures: ['EV_BAN'],
      },
    },
    {
      id: 'cancel-both-crosses', group: 'Warnings & cancellations',
      title: 'Late cancellation with EV crosses the limit → penalty + ban + no incentive',
      rules: ['§3.6', '§10.2', '§10.3'],
      rider: { type: '1to2', discipline: { monthCount: '=monthly_warning_limit' } },
      slots: [['12:00', '13:00']],
      events: [{ t: '11:00', type: 'cancel', slots: [0], evReserved: true }],
      expect: {
        warnings: ['BOTH'], penaltyPaise: '=ev_warning_penalty_paise', banDays: '=ev_ban_days',
        noIncentive: true, reservationStates: ['CANCELLED'],
      },
    },
    {
      id: 'cancel-wangoz-crosses', group: 'Warnings & cancellations',
      title: 'Late cancellation without EV crosses the limit → only no incentive',
      rules: ['§10.2', '§10.3'],
      rider: { type: '1to2', discipline: { monthCount: '=monthly_warning_limit' } },
      slots: [['12:00', '13:00']],
      events: [{ t: '11:00', type: 'cancel', slots: [0], evReserved: false }],
      expect: { warnings: ['WANGOZ'], penaltyPaise: 0, banDays: 0, noIncentive: true },
    },
    {
      id: 'cancel-early-free', group: 'Warnings & cancellations',
      title: 'Early cancellations: free up to the monthly allowance, then a warning',
      rules: ['§10.2'],
      rider: { type: '1to2', discipline: { earlyCancels: '=free_early_cancellations_per_month-1' } },
      slots: [['12:00', '13:00'], ['19:00', '20:00']],
      events: [
        { t: '08:00', type: 'cancel', slots: [0], evReserved: true },
        { t: '08:05', type: 'cancel', slots: [1], evReserved: true },
      ],
      expect: { warnings: ['BOTH'], warningCount: 1, assumptions: ['A2'] },
    },
    {
      id: 'cancel-midday-3plus', group: 'Warnings & cancellations',
      title: '3+ rider cancels mid-day → cancellation grace, then overtime km rate',
      rules: ['§4.3', '§3.6'],
      rider: { type: '3plus' }, slots: [['11:00', '12:00'], ['12:00', '13:00'], ['13:00', '14:00'], ['18:00', '19:00']],
      events: [
        { t: '10:55', type: 'unlock' },
        { type: 'drive', from: '10:55', to: '12:30', km: 20 },
        { t: '12:30', type: 'cancel', slots: [2, 3], evReserved: true },
        { type: 'drive', from: '12:30', to: '=12*60+30+cancellation_grace_minutes', km: 4 },
        { type: 'drive', from: '=12*60+30+cancellation_grace_minutes', to: '=12*60+45+cancellation_grace_minutes', km: 3 },
        { t: '=12*60+45+cancellation_grace_minutes', type: 'endRide' },
      ],
      expect: { tripCostPaise: `=24*${IN} + 3*${OTK}`, warnings: ['BOTH'], assumptions: ['A1', 'A9'] },
    },
    {
      id: 'fine-ev-warning', group: 'Warnings & cancellations',
      title: 'Traffic fine → rider pays in full + EV warning',
      rules: ['§12.3'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [{ t: '16:00', type: 'fine', amountPaise: 50000 }],
      expect: { totalPaise: 50000, warnings: ['EV'] },
    },

    // ---------------- Money ----------------
    {
      id: 'settlement-shortfall', group: 'Money',
      title: 'Deductions above earnings → deposit first, rest carried forward, EV blocked',
      rules: ['§11.3', '§11.4'],
      rider: { type: '1to2' }, slots: [['12:00', '13:00']],
      events: [
        { t: '23:59', type: 'settle', deductionsPaise: '=90000+security_deposit_paise+20000', weeklyEarningsPaise: 90000 },
        { t: '11:55', type: 'unlock', money: { carryForwardPaise: 20000 } },
      ],
      expect: {
        'settlement.fromEarningsPaise': 90000, 'settlement.fromDepositPaise': '=security_deposit_paise',
        'settlement.carryForwardPaise': 20000, 'settlement.evBlocked': true,
        'settlement.topUpPaise': '=security_deposit_paise', 'settlement.netPayPaise': 0,
        unlockFailures: ['CARRY_FORWARD'],
      },
    },

    // ---------------- Booking & queue ----------------
    {
      id: 'pool-priority-queue', kind: 'pool', group: 'Booking & queue',
      title: '3+ riders get direct reservations; 1–2 slot riders queue; late 3+ goes to the top',
      rules: ['§3.2', '§3.4'],
      scooters: 2,
      events: [
        { t: '08:00', type: 'book', rider: 'A', slots: ['11:00', '12:00', '13:00', '14:00', '18:00', '19:00', '20:00', '21:00'] },
        { t: '08:05', type: 'book', rider: 'B', slots: ['12:00'] },
        { t: '08:10', type: 'book', rider: 'D', slots: ['12:00', '13:00', '19:00', '20:00'] },
        { t: '=12*60-priority_cutoff_minutes', type: 'assign', slot: '12:00' },
        { t: '=12*60-priority_cutoff_minutes+30', type: 'book', rider: 'C', slots: ['12:00', '13:00', '19:00', '20:00'] },
        { t: '=12*60-priority_cutoff_minutes+40', type: 'release', rider: 'A', hours: 'all' },
        { t: '=12*60-priority_cutoff_minutes+40', type: 'assign', slot: '12:00' },
      ],
      expect: {
        'bookings.A': 'RESERVED', 'bookings.B': 'QUEUED', 'bookings.D': 'RESERVED', 'bookings.C': 'QUEUED',
        'top.C': true, assigned: ['C'], 'queuePos.B': 1,
      },
    },
  ];

  root.WScenarios = scenarios;
  if (typeof module !== 'undefined') module.exports = scenarios;
})(typeof window !== 'undefined' ? window : globalThis);
