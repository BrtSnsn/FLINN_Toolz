// Pure, DOM-free Weekly Production Capacity Solver Engine (v2)
// Parallel multi-line floor model: one operator runs all active lines simultaneously.
// Available run hours = Days * 24 * (AU% / 100) * (OEE% / 100)
// Extra shift clock hours = Shortfall run hours / (OEE% / 100)

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.SolverEngine = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const SCHEMA_VERSION = 2;
    const MAX_WEEK_HOURS = 168;
    const WEEKS_PER_YEAR = 52;
    const EPSILON = 1e-6;

    const LINES = ['l1', 'l2', 'l3'];
    const LINE_LABELS = {
        l1: 'Line 1',
        l2: 'Line 2',
        l3: 'Line 3'
    };

    const PRODUCTS = ['pregel', 'grof', 'htf'];
    const PRODUCT_LABELS = {
        pregel: 'Pregel',
        grof: 'Grof',
        htf: 'HTF'
    };

    function round(val, decimals = 4) {
        if (!Number.isFinite(val)) return 0;
        const factor = Math.pow(10, decimals);
        return Math.round((val + Number.EPSILON) * factor) / factor;
    }

    function createDefaultProductState(enabled, defaultRank) {
        return {
            enabled: Boolean(enabled),
            rate: 0,
            target: 0,
            rank: defaultRank,
            overflowTo: 'overtime'
        };
    }

    function createDefaultState() {
        return {
            version: SCHEMA_VERSION,
            lines: {
                l1: {
                    days: 5,
                    au: 100,
                    oee: 0,
                    products: {
                        pregel: createDefaultProductState(true, 1),
                        grof: createDefaultProductState(true, 2),
                        htf: createDefaultProductState(true, 3)
                    }
                },
                l2: {
                    days: 5,
                    au: 100,
                    oee: 0,
                    products: {
                        pregel: createDefaultProductState(false, 1),
                        grof: createDefaultProductState(false, 2),
                        htf: createDefaultProductState(true, 1)
                    }
                },
                l3: {
                    days: 5,
                    au: 100,
                    oee: 0,
                    products: {
                        pregel: createDefaultProductState(false, 1),
                        grof: createDefaultProductState(false, 2),
                        htf: createDefaultProductState(false, 3)
                    }
                }
            }
        };
    }

    function cloneState(state) {
        return JSON.parse(JSON.stringify(state));
    }

    function readNumber(raw, fallback, warnings, label, min, max) {
        if (raw === '' || raw === null || raw === undefined) return fallback;
        const num = typeof raw === 'number' ? raw : parseFloat(raw);
        if (!Number.isFinite(num)) {
            warnings.push({ severity: 'error', message: `${label} has an invalid number.` });
            return fallback;
        }
        if (min !== undefined && num < min) {
            warnings.push({ severity: 'warning', message: `${label} (${num}) cannot be below ${min}; clamped to ${min}.` });
            return min;
        }
        if (max !== undefined && num > max) {
            warnings.push({ severity: 'warning', message: `${label} (${num}) exceeds ${max}; clamped to ${max}.` });
            return max;
        }
        return num;
    }

    function solvePlant(inputState) {
        const warnings = [];
        const base = createDefaultState();
        const srcLines = (inputState && inputState.lines) ? inputState.lines : {};

        // Normalized working structure
        const lineWork = {};

        // Pass 0: Validate inputs & compute available run hours per line
        LINES.forEach(l => {
            const src = srcLines[l] || base.lines[l];
            const days = readNumber(src.days, base.lines[l].days, warnings, `${LINE_LABELS[l]} Days`, 0, 7);
            const au = readNumber(src.au, base.lines[l].au, warnings, `${LINE_LABELS[l]} AU %`, 0, 100);
            const oee = readNumber(src.oee, base.lines[l].oee, warnings, `${LINE_LABELS[l]} OEE %`, 0, 100);

            const plannedClockHours = round(days * 24 * (au / 100));
            const availableRunHours = round(plannedClockHours * (oee / 100));

            const products = {};
            let enabledCount = 0;

            PRODUCTS.forEach((p, idx) => {
                const defaultP = base.lines[l].products[p];
                const srcP = (src.products && src.products[p]) ? src.products[p] : defaultP;
                const enabled = Boolean(srcP.enabled);
                if (enabled) enabledCount++;

                const rate = readNumber(srcP.rate, 0, warnings, `${LINE_LABELS[l]} ${PRODUCT_LABELS[p]} Run Rate`, 0);
                const target = readNumber(srcP.target, 0, warnings, `${LINE_LABELS[l]} ${PRODUCT_LABELS[p]} Target`, 0);
                const rankRaw = parseInt(srcP.rank, 10);
                const rank = (Number.isInteger(rankRaw) && rankRaw >= 1 && rankRaw <= PRODUCTS.length)
                    ? rankRaw
                    : (idx + 1);
                const overflowTargets = typeof srcP.overflowTo === 'string' && srcP.overflowTo !== 'overtime'
                    ? [...new Set(srcP.overflowTo.split(',').map(s => s.trim()).filter(id => id && id !== l && LINES.includes(id)))]
                    : [];
                const overflowTo = overflowTargets.length > 0 ? overflowTargets.join(',') : 'overtime';

                if (!enabled && target > 0) {
                    warnings.push({
                        severity: 'warning',
                        message: `${LINE_LABELS[l]}: ${PRODUCT_LABELS[p]} has ${round(target, 2)} t target but is not enabled on this line.`
                    });
                }

                products[p] = {
                    product: p,
                    enabled,
                    rate,
                    target: enabled ? target : 0,
                    rank,
                    overflowTo,
                    overflowTargets,
                    requiredRunHours: 0,
                    homeRunHours: 0,
                    homeDeliverableTons: 0,
                    spillOutTons: 0,
                    spillOutTo: null,
                    spills: [],
                    spillBlockedReason: null,
                    curtailedTons: 0,
                    shortfallRunHours: 0,
                    unresolvable: false,
                    status: 'ok' // 'ok' | 'curtailed' | 'spilled' | 'error'
                };
            });

            lineWork[l] = {
                id: l,
                label: LINE_LABELS[l],
                active: enabledCount > 0,
                days,
                au,
                oee,
                plannedClockHours,
                availableRunHours,
                spareRunHours: availableRunHours,
                products,
                spillIn: [],
                spillOut: []
            };
        });

        // Pass 1: Allocate home demand in Rank order on each line
        LINES.forEach(l => {
            const line = lineWork[l];
            const ordered = PRODUCTS
                .map((p, idx) => ({ p, idx, item: line.products[p] }))
                .filter(entry => entry.item.enabled)
                .sort((a, b) => (a.item.rank - b.item.rank) || (a.idx - b.idx));

            let remainingRunHours = line.availableRunHours;

            ordered.forEach(({ p, item }) => {
                if (item.target <= EPSILON) {
                    item.status = 'ok';
                    return;
                }

                if (item.rate <= EPSILON) {
                    item.unresolvable = true;
                    item.curtailedTons = round(item.target);
                    item.status = 'error';
                    warnings.push({
                        severity: 'error',
                        message: `${line.label}: ${PRODUCT_LABELS[p]} has ${round(item.target, 2)} t target, but run rate is 0 t/h.`
                    });
                    return;
                }

                item.requiredRunHours = round(item.target / item.rate);

                if (line.oee <= EPSILON) {
                    item.unresolvable = true;
                    item.curtailedTons = round(item.target);
                    item.status = 'error';
                    warnings.push({
                        severity: 'error',
                        message: `${line.label}: OEE is 0%, so ${PRODUCT_LABELS[p]} (${round(item.target, 2)} t) cannot be scheduled.`
                    });
                    return;
                }

                if (line.plannedClockHours <= EPSILON) {
                    // 0 planned hours (e.g., AU = 0% or Days = 0), but OEE > 0:
                    // Nothing deliverable in 5/7; overflow can spill or become extra shift hours.
                    item.homeRunHours = 0;
                    item.homeDeliverableTons = 0;
                    item.curtailedTons = round(item.target);
                    return;
                }

                const allocRunHours = Math.max(0, Math.min(remainingRunHours, item.requiredRunHours));
                const homeTons = Math.min(item.target, allocRunHours * item.rate);

                item.homeRunHours = round(allocRunHours);
                item.homeDeliverableTons = round(homeTons);
                remainingRunHours = Math.max(0, remainingRunHours - allocRunHours);

                const overflow = Math.max(0, item.target - homeTons);
                item.curtailedTons = overflow > EPSILON ? round(overflow) : 0;
            });

            line.spareRunHours = round(remainingRunHours);
        });

        // Pass 2: Loop-free ordered spill from source line overflow into target line(s) spare run hours
        LINES.forEach(l => {
            const sourceLine = lineWork[l];
            const ordered = PRODUCTS
                .map((p, idx) => ({ p, idx, item: sourceLine.products[p] }))
                .filter(entry => entry.item.enabled && entry.item.curtailedTons > EPSILON && entry.item.overflowTargets.length > 0)
                .sort((a, b) => (a.item.rank - b.item.rank) || (a.idx - b.idx));

            ordered.forEach(({ p, item }) => {
                let totalSpilled = 0;

                for (const targetLineId of item.overflowTargets) {
                    if (item.curtailedTons <= EPSILON) break;

                    const targetLine = lineWork[targetLineId];
                    const targetProd = targetLine ? targetLine.products[p] : null;

                    if (!targetLine || !targetProd || !targetProd.enabled) {
                        item.spillBlockedReason = 'not_eligible';
                        warnings.push({
                            severity: 'warning',
                            message: `${sourceLine.label} → ${LINE_LABELS[targetLineId] || targetLineId}: ${PRODUCT_LABELS[p]} spill blocked (target line cannot run ${PRODUCT_LABELS[p]}).`
                        });
                        continue;
                    }

                    if (targetProd.rate <= EPSILON) {
                        item.spillBlockedReason = 'zero_rate';
                        warnings.push({
                            severity: 'warning',
                            message: `${sourceLine.label} → ${targetLine.label}: ${PRODUCT_LABELS[p]} spill blocked (${targetLine.label} run rate is 0 t/h).`
                        });
                        continue;
                    }

                    if (targetLine.oee <= EPSILON) {
                        item.spillBlockedReason = 'zero_oee';
                        warnings.push({
                            severity: 'warning',
                            message: `${sourceLine.label} → ${targetLine.label}: ${PRODUCT_LABELS[p]} spill blocked (${targetLine.label} OEE is 0%).`
                        });
                        continue;
                    }

                    if (targetLine.spareRunHours <= EPSILON) {
                        item.spillBlockedReason = 'target_full';
                        warnings.push({
                            severity: 'warning',
                            message: `${sourceLine.label} → ${targetLine.label}: ${PRODUCT_LABELS[p]} spill blocked (${targetLine.label} has no spare hours).`
                        });
                        continue;
                    }

                    const overflowTons = item.curtailedTons;
                    const neededTargetRunHours = overflowTons / targetProd.rate;
                    const allocTargetRunHours = Math.min(targetLine.spareRunHours, neededTargetRunHours);
                    const spilledTons = Math.min(overflowTons, allocTargetRunHours * targetProd.rate);

                    if (spilledTons > EPSILON) {
                        targetLine.spareRunHours = round(Math.max(0, targetLine.spareRunHours - allocTargetRunHours));

                        totalSpilled += spilledTons;
                        item.spills.push({ to: targetLineId, tons: round(spilledTons) });
                        if (!item.spillOutTo) item.spillOutTo = targetLineId;

                        const remaining = Math.max(0, overflowTons - spilledTons);
                        item.curtailedTons = remaining > EPSILON ? round(remaining) : 0;

                        sourceLine.spillOut.push({
                            to: targetLineId,
                            toLabel: targetLine.label,
                            product: p,
                            tons: round(spilledTons),
                            targetRunHours: round(allocTargetRunHours)
                        });

                        targetLine.spillIn.push({
                            from: l,
                            fromLabel: sourceLine.label,
                            product: p,
                            tons: round(spilledTons),
                            runHours: round(allocTargetRunHours)
                        });
                    }
                }

                item.spillOutTons = round(totalSpilled);
                if (item.spillOutTons > EPSILON && item.curtailedTons > EPSILON) {
                    item.spillBlockedReason = 'partial_fit';
                    const targetChain = item.overflowTargets.map(id => LINE_LABELS[id] || id).join(' → ');
                    warnings.push({
                        severity: 'warning',
                        message: `${sourceLine.label} → ${targetChain}: Only ${round(item.spillOutTons, 2)} t of ${PRODUCT_LABELS[p]} fit; ${round(item.curtailedTons, 2)} t remains as overtime on ${sourceLine.label}.`
                    });
                }
            });
        });

        // Pass 3: Compute line summaries, overtime clock hours, 168h ceiling, and capacity bar segments
        const lineResults = {};

        LINES.forEach(l => {
            const line = lineWork[l];
            let targetTons = 0;
            let homeDeliverableTons = 0;
            let spillOutTons = 0;
            let curtailedTons = 0;
            let shortfallRunHours = 0;
            let usedHomeRunHours = 0;
            let hasUnresolvable = false;

            PRODUCTS.forEach(p => {
                const item = line.products[p];
                if (!item.enabled) return;

                targetTons += item.target;
                homeDeliverableTons += item.homeDeliverableTons;
                spillOutTons += item.spillOutTons;
                curtailedTons += item.curtailedTons;
                usedHomeRunHours += item.homeRunHours;

                if (item.unresolvable) {
                    hasUnresolvable = true;
                    item.status = 'error';
                } else if (item.curtailedTons > EPSILON) {
                    item.shortfallRunHours = item.rate > EPSILON ? round(item.curtailedTons / item.rate) : 0;
                    shortfallRunHours += item.shortfallRunHours;
                    item.status = 'curtailed';
                } else if (item.spillOutTons > EPSILON) {
                    item.status = 'spilled';
                } else {
                    item.status = 'ok';
                }
            });

            const spillInTons = line.spillIn.reduce((sum, s) => sum + s.tons, 0);
            const spillInRunHours = line.spillIn.reduce((sum, s) => sum + s.runHours, 0);
            const usedRunHours = round(usedHomeRunHours + spillInRunHours);

            const extraClockHours = (shortfallRunHours > EPSILON && line.oee > EPSILON)
                ? round(shortfallRunHours / (line.oee / 100))
                : 0;
            const spareClockHours = (line.spareRunHours > EPSILON && line.oee > EPSILON)
                ? round(line.spareRunHours / (line.oee / 100))
                : 0;
            const usedClockHours = (usedRunHours > EPSILON && line.oee > EPSILON)
                ? round(usedRunHours / (line.oee / 100))
                : 0;

            const totalClockHoursNeeded = extraClockHours > EPSILON
                ? round(line.plannedClockHours + extraClockHours)
                : usedClockHours;

            const impossible = totalClockHoursNeeded > MAX_WEEK_HOURS + EPSILON;
            if (impossible) {
                warnings.push({
                    severity: 'error',
                    message: `${line.label}: Needs ${round(totalClockHoursNeeded, 2)} clock hrs/week, exceeding the ${MAX_WEEK_HOURS} h weekly physical limit.`
                });
            }

            // Capacity bar breakdown (percentages relative to availableRunHours; >100% indicates overtime)
            const denom = line.availableRunHours;
            const barSegments = [];
            if (denom > EPSILON) {
                PRODUCTS.forEach(p => {
                    const item = line.products[p];
                    if (item.enabled && item.homeRunHours > EPSILON) {
                        barSegments.push({
                            type: 'product',
                            product: p,
                            label: PRODUCT_LABELS[p],
                            runHours: item.homeRunHours,
                            pctOfPlanned: round((item.homeRunHours / denom) * 100, 2)
                        });
                    }
                });
                line.spillIn.forEach(s => {
                    if (s.runHours > EPSILON) {
                        barSegments.push({
                            type: 'spill',
                            product: s.product,
                            from: s.from,
                            label: `${PRODUCT_LABELS[s.product]} (from ${s.fromLabel})`,
                            runHours: s.runHours,
                            pctOfPlanned: round((s.runHours / denom) * 100, 2)
                        });
                    }
                });
                if (line.spareRunHours > EPSILON) {
                    barSegments.push({
                        type: 'spare',
                        label: 'Spare',
                        runHours: line.spareRunHours,
                        pctOfPlanned: round((line.spareRunHours / denom) * 100, 2)
                    });
                }
            }

            const overtimePctOfPlanned = (denom > EPSILON && shortfallRunHours > EPSILON)
                ? round((shortfallRunHours / denom) * 100, 2)
                : (shortfallRunHours > EPSILON ? 100 : 0);

            const utilizationPct = denom > EPSILON
                ? round(((usedRunHours + shortfallRunHours) / denom) * 100, 1)
                : (shortfallRunHours > EPSILON ? 100 : 0);

            lineResults[l] = {
                id: l,
                label: line.label,
                active: line.active,
                days: line.days,
                au: line.au,
                oee: line.oee,
                plannedClockHours: line.plannedClockHours,
                availableRunHours: line.availableRunHours,
                usedRunHours,
                spareRunHours: line.spareRunHours,
                shortfallRunHours: round(shortfallRunHours),
                usedClockHours,
                spareClockHours,
                extraClockHours,
                totalClockHoursNeeded,
                impossible,
                hasUnresolvable,
                drivesOvertime: false, // set in plant pass
                targetTons: round(targetTons),
                homeDeliverableTons: round(homeDeliverableTons),
                spillInTons: round(spillInTons),
                spillOutTons: round(spillOutTons),
                producedOnLineTons: round(homeDeliverableTons + spillInTons),
                fulfilledTargetTons: round(homeDeliverableTons + spillOutTons),
                curtailedTons: round(curtailedTons),
                products: line.products,
                spillIn: line.spillIn,
                spillOut: line.spillOut,
                barSegments,
                overtimePctOfPlanned,
                utilizationPct
            };
        });

        // Pass 4: Plant-level summary (Parallel operator rule: max extra shift hours across lines)
        let totalTargetTons = 0;
        let totalDeliverableTons = 0;
        let totalShortfallTons = 0;
        let maxExtraClockHours = 0;
        const impossibleLines = [];
        let hasUnresolvableDemand = false;

        const productTotals = {};
        PRODUCTS.forEach(p => {
            productTotals[p] = {
                weeklyDeliverable: 0,
                monthlyDeliverable: 0,
                yearlyDeliverable: 0,
                weeklyTarget: 0
            };
        });

        LINES.forEach(l => {
            const lr = lineResults[l];
            totalTargetTons += lr.targetTons;
            totalDeliverableTons += lr.producedOnLineTons;
            totalShortfallTons += lr.curtailedTons;
            if (lr.extraClockHours > maxExtraClockHours) {
                maxExtraClockHours = lr.extraClockHours;
            }
            if (lr.impossible) impossibleLines.push(l);
            if (lr.hasUnresolvable) hasUnresolvableDemand = true;

            PRODUCTS.forEach(p => {
                const item = lr.products[p];
                if (!item.enabled) return;
                productTotals[p].weeklyTarget += item.target;
                productTotals[p].weeklyDeliverable += item.homeDeliverableTons;
            });
            lr.spillIn.forEach(s => {
                productTotals[s.product].weeklyDeliverable += s.tons;
            });
        });

        const overtimeDrivers = [];
        if (maxExtraClockHours > EPSILON) {
            LINES.forEach(l => {
                if (Math.abs(lineResults[l].extraClockHours - maxExtraClockHours) <= 1e-3) {
                    lineResults[l].drivesOvertime = true;
                    overtimeDrivers.push(l);
                }
            });
        }

        const weeksPerMonth = WEEKS_PER_YEAR / 12;
        PRODUCTS.forEach(p => {
            productTotals[p].weeklyTarget = round(productTotals[p].weeklyTarget);
            productTotals[p].weeklyDeliverable = round(productTotals[p].weeklyDeliverable);
            productTotals[p].monthlyDeliverable = round(productTotals[p].weeklyDeliverable * weeksPerMonth);
            productTotals[p].yearlyDeliverable = round(productTotals[p].weeklyDeliverable * WEEKS_PER_YEAR);
        });

        return {
            lines: lineResults,
            plant: {
                totalTargetTons: round(totalTargetTons),
                totalDeliverableTons: round(totalDeliverableTons),
                totalShortfallTons: round(totalShortfallTons),
                operatorExtraClockHours: round(maxExtraClockHours),
                overtimeDrivers,
                impossibleLines,
                hasImpossibleLine: impossibleLines.length > 0,
                hasUnresolvableDemand,
                monthlyTotalDeliverable: round(totalDeliverableTons * weeksPerMonth),
                yearlyTotalDeliverable: round(totalDeliverableTons * WEEKS_PER_YEAR),
                productTotals
            },
            warnings
        };
    }

    function rebalanceShares(shares, changedKey, rawNewValue, lockedKeys = []) {
        const keys = Object.keys(shares);
        const result = {};
        if (keys.length === 0) return result;
        if (keys.length === 1) {
            result[keys[0]] = 100;
            return result;
        }

        const lockedSet = new Set((Array.isArray(lockedKeys) ? lockedKeys : []).filter(k => k !== changedKey && keys.includes(k)));
        let lockedSum = 0;
        lockedSet.forEach(k => {
            const val = round(Math.max(0, Math.min(100, Number(shares[k]) || 0)), 1);
            result[k] = val;
            lockedSum += val;
        });

        const maxAllowed = Math.max(0, round(100 - lockedSum, 1));
        const freeKeys = keys.filter(k => k !== changedKey && !lockedSet.has(k));

        if (freeKeys.length === 0) {
            result[changedKey] = maxAllowed;
            return result;
        }

        const clamped = Math.max(0, Math.min(maxAllowed, Number.isFinite(rawNewValue) ? rawNewValue : 0));
        result[changedKey] = round(clamped, 1);

        const remainder = Math.max(0, round(maxAllowed - result[changedKey], 1));
        const freeSum = freeKeys.reduce((sum, k) => sum + Math.max(0, Number(shares[k]) || 0), 0);

        if (freeSum <= EPSILON) {
            const even = remainder / freeKeys.length;
            freeKeys.forEach(k => { result[k] = round(even, 1); });
        } else {
            freeKeys.forEach(k => {
                const weight = Math.max(0, Number(shares[k]) || 0) / freeSum;
                result[k] = round(remainder * weight, 1);
            });
        }

        // Fix any 0.1 rounding drift on the largest unlocked key so locked keys never move
        const currentTotal = keys.reduce((sum, k) => sum + result[k], 0);
        const drift = round(100 - currentTotal, 1);
        if (Math.abs(drift) > 0) {
            let adjustKey = freeKeys[0];
            freeKeys.forEach(k => {
                if (result[k] > result[adjustKey]) adjustKey = k;
            });
            result[adjustKey] = round(Math.max(0, result[adjustKey] + drift), 1);
        }

        return result;
    }

    function deriveSharesFromLine(lineResult, mode) {
        const enabledKeys = PRODUCTS.filter(p => lineResult.products[p] && lineResult.products[p].enabled);
        const shares = {};
        if (enabledKeys.length === 0) return shares;

        const values = enabledKeys.map(p => {
            const item = lineResult.products[p];
            if (mode === 'time') {
                return Math.max(0, item.requiredRunHours || item.homeRunHours || 0);
            }
            return Math.max(0, item.target || 0);
        });

        const total = values.reduce((sum, v) => sum + v, 0);
        if (total <= EPSILON) {
            const even = 100 / enabledKeys.length;
            enabledKeys.forEach(p => { shares[p] = round(even, 1); });
        } else {
            enabledKeys.forEach((p, i) => {
                shares[p] = round((values[i] / total) * 100, 1);
            });
        }

        // Eliminate rounding drift
        const sumNow = enabledKeys.reduce((sum, p) => sum + shares[p], 0);
        const drift = round(100 - sumNow, 1);
        if (Math.abs(drift) > 0) {
            let largest = enabledKeys[0];
            enabledKeys.forEach(p => { if (shares[p] > shares[largest]) largest = p; });
            shares[largest] = round(Math.max(0, shares[largest] + drift), 1);
        }

        return shares;
    }

    function simulateLineShares(baseState, lineId, options) {
        const mode = options && options.mode === 'time' ? 'time' : 'mix';
        const rawShares = (options && options.shares) ? options.shares : {};
        const useMaxFit = Boolean(options && options.useMaxFit);
        const totalTons = Math.max(0, Number(options && options.totalTons) || 0);

        const currentResult = solvePlant(baseState);
        const simState = cloneState(baseState);
        const lineState = simState.lines[lineId];
        const lineCurrent = currentResult.lines[lineId];
        const enabledKeys = PRODUCTS.filter(p => lineState.products[p].enabled);

        const simulatedTargets = {};
        let maxMixTons = 0;
        let simError = null;

        if (mode === 'time') {
            const availHrs = lineCurrent.availableRunHours;
            enabledKeys.forEach(p => {
                const pct = Math.max(0, Number(rawShares[p]) || 0);
                const rate = Math.max(0, Number(lineState.products[p].rate) || 0);
                const tons = availHrs > EPSILON && rate > EPSILON
                    ? round(availHrs * (pct / 100) * rate, 2)
                    : 0;
                simulatedTargets[p] = tons;
                lineState.products[p].target = tons;
            });
            if (availHrs <= EPSILON) {
                simError = 'Set OEE (%) > 0% on this line to simulate by % of time.';
            }
        } else {
            // Compute exact max output tons deliverable in 5/7 for this mix %
            let hoursPerTon = 0;
            let blockedZeroRate = false;
            enabledKeys.forEach(p => {
                const pct = Math.max(0, Number(rawShares[p]) || 0);
                if (pct <= EPSILON) return;
                const rate = Math.max(0, Number(lineState.products[p].rate) || 0);
                if (rate <= EPSILON) {
                    blockedZeroRate = true;
                } else {
                    hoursPerTon += (pct / 100) / rate;
                }
            });

            if (!blockedZeroRate && hoursPerTon > EPSILON && lineCurrent.availableRunHours > EPSILON) {
                maxMixTons = round(lineCurrent.availableRunHours / hoursPerTon, 2);
            }

            const effectiveTotal = useMaxFit ? maxMixTons : totalTons;
            enabledKeys.forEach(p => {
                const pct = Math.max(0, Number(rawShares[p]) || 0);
                const tons = round(effectiveTotal * (pct / 100), 2);
                simulatedTargets[p] = tons;
                lineState.products[p].target = tons;
            });

            if (blockedZeroRate) {
                simError = 'A product with >0% mix has a 0 t/h run rate.';
            } else if (useMaxFit && lineCurrent.availableRunHours <= EPSILON) {
                simError = 'Set OEE (%) > 0% to calculate max output in 5/7.';
            }
        }

        const simResult = solvePlant(simState);
        return {
            simState,
            currentResult,
            simResult,
            simulatedTargets,
            maxMixTons,
            simError
        };
    }

    return {
        SCHEMA_VERSION,
        MAX_WEEK_HOURS,
        WEEKS_PER_YEAR,
        LINES,
        LINE_LABELS,
        PRODUCTS,
        PRODUCT_LABELS,
        createDefaultState,
        cloneState,
        solvePlant,
        rebalanceShares,
        deriveSharesFromLine,
        simulateLineShares
    };
}));
