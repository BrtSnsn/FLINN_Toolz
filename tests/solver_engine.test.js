const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createDefaultState,
    solvePlant,
    rebalanceShares,
    deriveSharesFromLine,
    simulateLineShares,
    MAX_WEEK_HOURS
} = require('../js/solver_engine.js');

test('default state starts cleanly with 0 targets, L1 all enabled, L2 HTF only, L3 inactive', () => {
    const state = createDefaultState();
    const res = solvePlant(state);

    assert.equal(res.lines.l1.active, true);
    assert.equal(res.lines.l1.days, 5);
    assert.equal(res.lines.l1.au, 100);
    assert.equal(res.lines.l1.oee, 0);
    assert.equal(res.lines.l1.plannedClockHours, 120);
    assert.equal(res.lines.l1.availableRunHours, 0);

    assert.equal(res.lines.l2.products.htf.enabled, true);
    assert.equal(res.lines.l2.products.pregel.enabled, false);
    assert.equal(res.lines.l2.products.grof.enabled, false);

    assert.equal(res.lines.l3.active, false);
    assert.equal(res.plant.totalDeliverableTons, 0);
    assert.equal(res.plant.operatorExtraClockHours, 0);
    assert.equal(res.warnings.length, 0);
});

test('5/7 week with AU planned stop and OEE calculates available and spare clock hours accurately', () => {
    const state = createDefaultState();
    // 5 days * 24h * 80% AU (1 planned maintenance day) = 96 clock hrs
    // At 75% OEE -> 72 effective run hrs
    state.lines.l1.au = 80;
    state.lines.l1.oee = 75;
    state.lines.l1.products.htf.rate = 2;
    state.lines.l1.products.htf.target = 100; // needs 50 run hrs

    const res = solvePlant(state);
    assert.equal(res.lines.l1.plannedClockHours, 96);
    assert.equal(res.lines.l1.availableRunHours, 72);
    assert.equal(res.lines.l1.usedRunHours, 50);
    assert.equal(res.lines.l1.spareRunHours, 22);
    assert.equal(res.lines.l1.producedOnLineTons, 100);
    assert.equal(res.lines.l1.extraClockHours, 0);
    // 22 spare run hrs / 0.75 OEE = 29.3333 clock hrs spare
    assert.ok(Math.abs(res.lines.l1.spareClockHours - 29.3333) < 1e-3);
});

test('Rank order fills highest priority products first and curtails lower priority with overtime', () => {
    const state = createDefaultState();
    // 5 days * 24 * 100% * 80% OEE = 96 run hrs
    state.lines.l1.oee = 80;
    state.lines.l1.products.pregel.rate = 0.5;
    state.lines.l1.products.pregel.target = 25; // 50 run hrs (rank 1)
    state.lines.l1.products.grof.rate = 2.0;
    state.lines.l1.products.grof.target = 80;   // 40 run hrs (rank 2)
    state.lines.l1.products.htf.rate = 2.0;
    state.lines.l1.products.htf.target = 40;    // 20 run hrs (rank 3) -> only 6 run hrs left (12 t)

    const res = solvePlant(state);
    assert.equal(res.lines.l1.products.pregel.homeDeliverableTons, 25);
    assert.equal(res.lines.l1.products.pregel.curtailedTons, 0);
    assert.equal(res.lines.l1.products.grof.homeDeliverableTons, 80);
    assert.equal(res.lines.l1.products.grof.curtailedTons, 0);
    assert.equal(res.lines.l1.products.htf.homeDeliverableTons, 12);
    assert.equal(res.lines.l1.products.htf.curtailedTons, 28);
    assert.equal(res.lines.l1.producedOnLineTons, 117);
    // Shortfall = 28 t / 2 t/h = 14 run hrs; extra clock hrs = 14 / 0.80 = 17.5 h
    assert.equal(res.lines.l1.extraClockHours, 17.5);
    assert.equal(res.plant.operatorExtraClockHours, 17.5);
    assert.deepEqual(res.plant.overtimeDrivers, ['l1']);
});

test('One-hop spill uses target line rate and spare hours without pushing target line into overtime', () => {
    const state = createDefaultState();
    // L1: 120 * 0.80 = 96 run hrs
    state.lines.l1.oee = 80;
    state.lines.l1.products.pregel.rate = 1;
    state.lines.l1.products.pregel.target = 80; // 80 run hrs (rank 1)
    state.lines.l1.products.htf.rate = 2;
    state.lines.l1.products.htf.target = 60;    // 30 run hrs -> 16 run hrs fit (32 t), 28 t overflow
    state.lines.l1.products.htf.overflowTo = 'l2';

    // L2: 120 * 0.50 = 60 run hrs; home HTF uses 50 run hrs -> 10 spare run hrs at 2.5 t/h = 25 t max spill
    state.lines.l2.oee = 50;
    state.lines.l2.products.htf.rate = 2.5;
    state.lines.l2.products.htf.target = 125;   // 50 run hrs

    const res = solvePlant(state);
    // 25 t spills to L2 (uses all 10 spare run hrs on L2), 3 t remains curtailed on L1
    assert.equal(res.lines.l1.products.htf.homeDeliverableTons, 32);
    assert.equal(res.lines.l1.products.htf.spillOutTons, 25);
    assert.equal(res.lines.l1.products.htf.curtailedTons, 3);
    assert.equal(res.lines.l2.spillInTons, 25);
    assert.equal(res.lines.l2.spareRunHours, 0);
    assert.equal(res.lines.l2.extraClockHours, 0); // target line NOT pushed into overtime
    assert.equal(res.lines.l2.producedOnLineTons, 150);
    // Remaining 3 t on L1: 3 / 2 = 1.5 run hrs / 0.80 OEE = 1.875 clock hrs
    assert.equal(res.lines.l1.extraClockHours, 1.875);
    assert.equal(res.plant.totalDeliverableTons, 262); // 80 + 32 + 125 + 25
    assert.equal(res.plant.totalShortfallTons, 3);
});

test('Spill blocked by eligibility emits warning and keeps shortfall as overtime on source line', () => {
    const state = createDefaultState();
    state.lines.l1.oee = 50; // 60 run hrs
    state.lines.l1.products.pregel.rate = 1;
    state.lines.l1.products.pregel.target = 80; // 20 t overflow
    state.lines.l1.products.pregel.overflowTo = 'l2'; // L2 cannot run Pregel by default

    state.lines.l2.oee = 80;

    const res = solvePlant(state);
    assert.equal(res.lines.l1.products.pregel.spillBlockedReason, 'not_eligible');
    assert.equal(res.lines.l1.products.pregel.spillOutTons, 0);
    assert.equal(res.lines.l1.products.pregel.curtailedTons, 20);
    assert.equal(res.lines.l1.extraClockHours, 40); // 20 run hrs / 0.50 OEE
    assert.ok(res.warnings.some(w => w.message.includes('spill blocked')));
});

test('Parallel operator extra shift hours equals the longest line, not the sum', () => {
    const state = createDefaultState();
    // L1: 120 * 0.80 = 96 run hrs; needs 104 run hrs -> 8 run hrs shortfall -> 10 clock hrs extra
    state.lines.l1.oee = 80;
    state.lines.l1.products.htf.rate = 1;
    state.lines.l1.products.htf.target = 104;

    // L2: 120 * 0.50 = 60 run hrs; needs 63 run hrs -> 3 run hrs shortfall -> 6 clock hrs extra
    state.lines.l2.oee = 50;
    state.lines.l2.products.htf.rate = 1;
    state.lines.l2.products.htf.target = 63;

    const res = solvePlant(state);
    assert.equal(res.lines.l1.extraClockHours, 10);
    assert.equal(res.lines.l2.extraClockHours, 6);
    assert.equal(res.plant.operatorExtraClockHours, 10); // max(10, 6), NOT 16
    assert.deepEqual(res.plant.overtimeDrivers, ['l1']);
    assert.equal(res.lines.l1.drivesOvertime, true);
    assert.equal(res.lines.l2.drivesOvertime, false);
});

test('Line exceeding 168 total weekly clock hours is flagged impossible', () => {
    const state = createDefaultState();
    // 5 days = 120 clock hrs, OEE = 50% -> 60 run hrs available
    // Target = 90 t at 1 t/h -> 30 run hrs shortfall -> 60 extra clock hrs -> 180 total > 168
    state.lines.l1.oee = 50;
    state.lines.l1.products.htf.rate = 1;
    state.lines.l1.products.htf.target = 90;

    const res = solvePlant(state);
    assert.equal(res.lines.l1.totalClockHoursNeeded, 180);
    assert.ok(res.lines.l1.totalClockHoursNeeded > MAX_WEEK_HOURS);
    assert.equal(res.lines.l1.impossible, true);
    assert.equal(res.plant.hasImpossibleLine, true);
    assert.deepEqual(res.plant.impossibleLines, ['l1']);
    assert.ok(res.warnings.some(w => w.severity === 'error' && w.message.includes('168')));
});

test('Zero run rate or zero OEE with positive target produces explicit error diagnostics', () => {
    const state = createDefaultState();
    state.lines.l1.oee = 80;
    state.lines.l1.products.pregel.rate = 0;
    state.lines.l1.products.pregel.target = 10;

    state.lines.l2.oee = 0;
    state.lines.l2.products.htf.rate = 2;
    state.lines.l2.products.htf.target = 20;

    const res = solvePlant(state);
    assert.equal(res.lines.l1.products.pregel.unresolvable, true);
    assert.equal(res.lines.l2.products.htf.unresolvable, true);
    assert.equal(res.plant.hasUnresolvableDemand, true);
    assert.ok(res.warnings.some(w => w.message.includes('run rate is 0 t/h')));
    assert.ok(res.warnings.some(w => w.message.includes('OEE is 0%')));
});

test('Multi-line overflow spills to Line 2 then Line 3 before leaving remainder as overtime on Line 1', () => {
    const state = createDefaultState();
    // L1: 120 * 0.80 = 96 run hrs; Pregel 80 h (rank 1), HTF 60 t @ 2 t/h = 30 h -> 16 h fit (32 t), 28 t overflow
    state.lines.l1.oee = 80;
    state.lines.l1.products.pregel.rate = 1;
    state.lines.l1.products.pregel.target = 80;
    state.lines.l1.products.pregel.rank = 1;
    state.lines.l1.products.htf.rate = 2;
    state.lines.l1.products.htf.target = 60;
    state.lines.l1.products.htf.rank = 3;
    state.lines.l1.products.htf.overflowTo = 'l2,l3';

    // L2: 120 * 0.50 = 60 run hrs; home HTF = 135 t @ 2.5 t/h = 54 h -> 6 h spare = 15 t fit
    state.lines.l2.oee = 50;
    state.lines.l2.products.htf.rate = 2.5;
    state.lines.l2.products.htf.target = 135;

    // L3: enabled HTF @ 2 t/h, 120 * 0.50 = 60 run hrs; home HTF = 110 t = 55 h -> 5 h spare = 10 t fit
    state.lines.l3.oee = 50;
    state.lines.l3.products.htf.enabled = true;
    state.lines.l3.products.htf.rate = 2;
    state.lines.l3.products.htf.target = 110;

    // 28 t overflow -> 15 t to L2, 10 t to L3, 3 t left as OT on L1 (1.5 run h / 0.80 OEE = 1.875 clock h)
    const res = solvePlant(state);
    assert.equal(res.lines.l1.products.htf.homeDeliverableTons, 32);
    assert.equal(res.lines.l1.products.htf.spillOutTons, 25);
    assert.deepEqual(res.lines.l1.products.htf.spills, [
        { to: 'l2', tons: 15 },
        { to: 'l3', tons: 10 }
    ]);
    assert.equal(res.lines.l1.products.htf.curtailedTons, 3);
    assert.equal(res.lines.l2.spillInTons, 15);
    assert.equal(res.lines.l3.spillInTons, 10);
    assert.equal(res.lines.l2.extraClockHours, 0);
    assert.equal(res.lines.l3.extraClockHours, 0);
    assert.equal(res.lines.l1.extraClockHours, 1.875);
    assert.equal(res.plant.totalDeliverableTons, 382); // 80 + 32 + 135 + 15 + 110 + 10
    assert.equal(res.plant.totalShortfallTons, 3);
});

test('rebalanceShares scales other products proportionally and always sums to exact 100.0', () => {
    const out = rebalanceShares({ pregel: 20, grof: 50, htf: 30 }, 'pregel', 45);
    assert.equal(out.pregel, 45);
    // Remaining 55 split 50:30 -> 34.4 and 20.6
    assert.ok(Math.abs(out.grof - 34.4) < 0.05);
    assert.ok(Math.abs(out.htf - 20.6) < 0.05);
    assert.equal(Math.round((out.pregel + out.grof + out.htf) * 10) / 10, 100);

    // Zero others case splits remainder evenly
    const even = rebalanceShares({ pregel: 100, grof: 0, htf: 0 }, 'pregel', 40);
    assert.equal(even.pregel, 40);
    assert.equal(even.grof, 30);
    assert.equal(even.htf, 30);

    // Locked slider stays exact while only the remaining unlocked slider moves
    const locked = rebalanceShares({ pregel: 20, grof: 50, htf: 30 }, 'pregel', 45, ['htf']);
    assert.equal(locked.htf, 30);
    assert.equal(locked.pregel, 45);
    assert.equal(locked.grof, 25);

    // Clamps changed slider so locked slider never moves
    const clamped = rebalanceShares({ pregel: 20, grof: 50, htf: 30 }, 'pregel', 85, ['htf']);
    assert.equal(clamped.htf, 30);
    assert.equal(clamped.pregel, 70);
    assert.equal(clamped.grof, 0);
});

test('simulateLineShares by % of time converts hours accurately without mutating base state', () => {
    const state = createDefaultState();
    // 5 days * 24 * 100% * 80% OEE = 96 run hrs
    state.lines.l1.oee = 80;
    state.lines.l1.products.pregel.rate = 0.5;
    state.lines.l1.products.grof.rate = 2;
    state.lines.l1.products.htf.rate = 2;
    state.lines.l1.products.pregel.target = 10;

    const sim = simulateLineShares(state, 'l1', {
        mode: 'time',
        shares: { pregel: 25, grof: 25, htf: 50 }
    });

    // 25% of 96 = 24 h @ 0.5 = 12 t; 25% = 24 h @ 2 = 48 t; 50% = 48 h @ 2 = 96 t
    assert.equal(sim.simError, null);
    assert.equal(sim.simulatedTargets.pregel, 12);
    assert.equal(sim.simulatedTargets.grof, 48);
    assert.equal(sim.simulatedTargets.htf, 96);
    assert.equal(sim.simResult.lines.l1.extraClockHours, 0);
    assert.equal(state.lines.l1.products.pregel.target, 10); // base state untouched
});

test('simulateLineShares by % of output mix calculates exact T_max and overtime cost', () => {
    const state = createDefaultState();
    // 5 days * 24 * 100% * 80% OEE = 96 run hrs
    state.lines.l1.oee = 80;
    state.lines.l1.products.pregel.rate = 0.5; // slow product
    state.lines.l1.products.grof.rate = 2;
    state.lines.l1.products.htf.rate = 2;

    // Mix: 40% pregel, 30% grof, 30% htf
    // hoursPerTon = 0.40/0.5 + 0.30/2 + 0.30/2 = 0.80 + 0.15 + 0.15 = 1.10 h/t
    // T_max = 96 / 1.10 = 87.2727... t
    const simMax = simulateLineShares(state, 'l1', {
        mode: 'mix',
        shares: { pregel: 40, grof: 30, htf: 30 },
        useMaxFit: true
    });
    assert.equal(simMax.simError, null);
    assert.ok(Math.abs(simMax.maxMixTons - 87.27) < 0.02);
    assert.equal(simMax.simResult.lines.l1.extraClockHours, 0);

    // Fixed total = 110 t -> needs 121 run hrs -> 25 run hrs short / 0.80 = 31.25 extra clock hrs
    const simFixed = simulateLineShares(state, 'l1', {
        mode: 'mix',
        shares: { pregel: 40, grof: 30, htf: 30 },
        totalTons: 110,
        useMaxFit: false
    });
    assert.equal(simFixed.simulatedTargets.pregel, 44);
    assert.equal(simFixed.simulatedTargets.grof, 33);
    assert.equal(simFixed.simulatedTargets.htf, 33);
    assert.equal(simFixed.simResult.lines.l1.extraClockHours, 31.25);

    const derived = deriveSharesFromLine(simFixed.simResult.lines.l1, 'mix');
    assert.equal(derived.pregel, 40);
    assert.equal(derived.grof, 30);
    assert.equal(derived.htf, 30);
});
