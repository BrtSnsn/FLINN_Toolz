// Core Registry Configuration
const linesList = ['l1', 'l2', 'l3'];
const productsList = ['pregel', 'grof', 'htf'];
const lineLabels = {
    l1: 'Line 1',
    l2: 'Line 2',
    l3: 'Line 3'
};
const productLabels = {
    pregel: 'Pregel',
    grof: 'Grof',
    htf: 'HTF'
};

let currentEngineMode = 'A'; // Mode A: Cap & Curtail, Mode B: Calc Extra Hrs
let systemHasConflict = false;
let isInitializing = true;

function createEmptyLineDefaults() {
    return {
        gross: 0,
        ooe: 0,
        au: 0,
        rates: { pregel: 0, grof: 0, htf: 0 },
        demand: { pregel: 0, grof: 0, htf: 0 }
    };
}

// Baseline Scorecard Defaults (all initialized to 0 across all 3 lines)
let scorecardDefaults = {
    l1: createEmptyLineDefaults(),
    l2: createEmptyLineDefaults(),
    l3: createEmptyLineDefaults()
};

// Active calculation outputs
let activeRealities = { l1: {}, l2: {}, l3: {}, plant: {} };

// Bootstrapping
window.addEventListener('DOMContentLoaded', () => {
    renderScorecardPanels();
    renderLineColumns();
    syncScorecardInputsFromState();
    syncScorecardUIDisplays();

    // Load saved scenario state before enabling automatic saves
    const loaded = loadScenarioState();
    isInitializing = false;
    if (!loaded) {
        runSolverPipeline();
    }
});

// Safe numeric helpers
function precisionRound(numericValue) {
    if (!Number.isFinite(numericValue)) return 0;
    return Math.round((numericValue + Number.EPSILON) * 10000) / 10000;
}

function parseInputNum(value) {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function getEffectiveGross(lineData) {
    return currentEngineMode === 'B' ? lineData.gross_required : lineData.gross;
}

// Dynamic UI Rendering
function renderScorecardPanels() {
    const container = document.getElementById('scorecard_panel');
    if (!container) return;
    container.innerHTML = '';

    linesList.forEach(l => {
        const box = document.createElement('div');
        box.className = 'scorecard-line-box';
        box.innerHTML = `
            <h4 class="scorecard-line-title">${lineLabels[l]} Defaults</h4>
            <div class="scorecard-subgrid">
                <div>
                    <label class="field-label" for="sc_${l}_gross">Gross Hrs</label>
                    <input type="number" step="0.1" min="0" id="sc_${l}_gross" value="0" onchange="updateScorecardBaselines()" autocomplete="off" class="solver-input">
                </div>
                <div>
                    <label class="field-label" for="sc_${l}_ooe">OOE (%)</label>
                    <input type="number" step="0.1" min="0" max="100" id="sc_${l}_ooe" value="0" onchange="updateScorecardBaselines()" autocomplete="off" class="solver-input">
                </div>
                <div>
                    <label class="field-label" for="sc_${l}_au">AU (%)</label>
                    <input type="number" step="0.1" min="0" max="100" id="sc_${l}_au" value="0" onchange="updateScorecardBaselines()" autocomplete="off" class="solver-input">
                </div>
            </div>
            <div>
                <div class="scorecard-group-label">Product Run-Rates (t/h)</div>
                <div class="scorecard-subgrid">
                    ${productsList.map(p => `
                        <div>
                            <label class="field-label" for="sc_${l}_rate_${p}">${productLabels[p]}</label>
                            <input type="number" step="0.1" min="0" id="sc_${l}_rate_${p}" value="0" onchange="updateScorecardBaselines()" autocomplete="off" class="solver-input">
                        </div>
                    `).join('')}
                </div>
            </div>
            <div>
                <div class="scorecard-group-label">Historical Demand (tons)</div>
                <div class="scorecard-subgrid">
                    ${productsList.map(p => `
                        <div>
                            <label class="field-label" for="sc_${l}_demand_${p}">${productLabels[p]}</label>
                            <input type="number" step="0.1" min="0" id="sc_${l}_demand_${p}" value="0" onchange="updateScorecardBaselines()" autocomplete="off" class="solver-input">
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
        container.appendChild(box);
    });
}

function renderLineColumns() {
    const grid = document.getElementById('lines_grid');
    if (!grid) return;
    grid.innerHTML = '';

    linesList.forEach(l => {
        const col = document.createElement('div');
        col.className = 'line-column';
        col.id = `column_${l}`;
        col.innerHTML = `
            <div class="line-header">
                <h2 class="line-title">${lineLabels[l]} Matrix</h2>
                <span class="line-badge">${l === 'l3' ? 'Optional' : 'Active'}</span>
            </div>

            <div class="matrix-block">
                <div class="block-heading">
                    <span class="block-title">Line Capacities</span>
                </div>
                <div class="matrix-col-head">
                    <span>Parameter</span>
                    <span>Override</span>
                    <span>Baseline</span>
                    <span>Reality</span>
                </div>
                <div class="matrix-row">
                    <div class="param-label"><span class="param-name">Gross Hrs</span></div>
                    <input type="number" step="0.1" min="0" id="override_${l}_gross_hrs" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="—">
                    <input type="text" id="baseline_${l}_gross_hrs" disabled readonly class="solver-input is-baseline">
                    <input type="text" id="reality_${l}_gross_hrs" disabled readonly class="solver-input is-reality status-green">
                </div>
                <div class="matrix-row">
                    <div class="param-label"><span class="param-name">OOE (%)</span></div>
                    <input type="number" step="0.1" min="0" max="100" id="override_${l}_ooe" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="—">
                    <input type="text" id="baseline_${l}_ooe" disabled readonly class="solver-input is-baseline">
                    <input type="text" id="reality_${l}_ooe" disabled readonly class="solver-input is-reality status-green">
                </div>
                <div class="matrix-row">
                    <div class="param-label"><span class="param-name">Asset Util (%)</span></div>
                    <input type="number" step="0.1" min="0" max="100" id="override_${l}_au" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="—">
                    <input type="text" id="baseline_${l}_au" disabled readonly class="solver-input is-baseline">
                    <input type="text" id="reality_${l}_au" disabled readonly class="solver-input is-reality status-green">
                </div>
            </div>

            <div id="${l}_products_container" class="products-stack"></div>

            <div class="line-summary-box">
                <span class="card-eyebrow">${lineLabels[l]} Output Summary</span>
                <div class="summary-stats-row">
                    <div class="stat-tile">
                        <span class="stat-label">Baseline</span>
                        <div id="summary_${l}_baseline" class="stat-value">0.00</div>
                    </div>
                    <div class="stat-tile active-tile">
                        <span class="stat-label">Active (t)</span>
                        <div id="summary_${l}_active" class="stat-value">0.00</div>
                    </div>
                    <div id="summary_${l}_delta_box" class="stat-tile status-green">
                        <span class="stat-label">Delta</span>
                        <div id="summary_${l}_delta" class="stat-value">0.00</div>
                    </div>
                </div>
            </div>
        `;
        grid.appendChild(col);
        renderDynamicProductRows(l);
    });
}

function renderDynamicProductRows(lineId) {
    const container = document.getElementById(`${lineId}_products_container`);
    if (!container) return;
    container.innerHTML = '';

    productsList.forEach(prod => {
        const defaultRank = prod === 'pregel' ? 1 : (prod === 'grof' ? 2 : 3);
        const card = document.createElement('div');
        card.className = 'matrix-block';
        card.id = `panel_${lineId}_${prod}`;

        card.innerHTML = `
            <div class="block-heading">
                <span class="block-title">${productLabels[prod]}</span>
                <label class="rank-control">
                    <span>Rank</span>
                    <select id="rank_${lineId}_${prod}" onchange="runSolverPipeline()" class="rank-select">
                        <option value="1" ${defaultRank === 1 ? 'selected' : ''}>1</option>
                        <option value="2" ${defaultRank === 2 ? 'selected' : ''}>2</option>
                        <option value="3" ${defaultRank === 3 ? 'selected' : ''}>3</option>
                    </select>
                </label>
            </div>

            <div class="section-micro-label">Machine Profile</div>
            <div id="row_wrapper_${lineId}_${prod}_speed" class="matrix-row">
                <div class="param-label"><span class="param-name">Speed (t/h)</span></div>
                <input type="number" step="0.1" min="0" id="override_${lineId}_${prod}_speed" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="—">
                <input type="text" id="baseline_${lineId}_${prod}_speed" disabled readonly class="solver-input is-baseline">
                <input type="text" id="reality_${lineId}_${prod}_speed" disabled readonly class="solver-input is-reality status-green">
            </div>

            <div class="section-micro-label">Scenario Restrictors (max 1)</div>
            <div id="row_wrapper_${lineId}_${prod}_time" class="matrix-row">
                <div class="param-label">
                    <span class="param-name">% Time</span>
                    <span id="tag_${lineId}_${prod}_time" class="param-tag hidden">Active</span>
                </div>
                <input type="number" step="0.1" min="0" max="100" id="override_${lineId}_${prod}_time" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="auto">
                <input type="text" id="baseline_${lineId}_${prod}_time" disabled readonly class="solver-input is-baseline">
                <input type="text" id="reality_${lineId}_${prod}_time" disabled readonly class="solver-input is-reality status-green">
            </div>

            <div id="row_wrapper_${lineId}_${prod}_output" class="matrix-row">
                <div class="param-label">
                    <span class="param-name">% Output</span>
                    <span id="tag_${lineId}_${prod}_output" class="param-tag hidden">Active</span>
                </div>
                <input type="number" step="0.1" min="0" max="100" id="override_${lineId}_${prod}_output" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="auto">
                <input type="text" id="baseline_${lineId}_${prod}_output" disabled readonly class="solver-input is-baseline">
                <input type="text" id="reality_${lineId}_${prod}_output" disabled readonly class="solver-input is-reality status-green">
            </div>

            <div id="row_wrapper_${lineId}_${prod}_mass" class="matrix-row row-anchor">
                <div class="param-label">
                    <span class="param-name">Max (t)</span>
                    <span id="tag_${lineId}_${prod}_mass" class="param-tag">Default</span>
                </div>
                <input type="number" step="0.1" min="0" id="override_${lineId}_${prod}_mass" oninput="handleOverrideInput(this)" autocomplete="off" class="solver-input" placeholder="target">
                <input type="text" id="baseline_${lineId}_${prod}_mass" disabled readonly class="solver-input is-baseline">
                <input type="text" id="reality_${lineId}_${prod}_mass" disabled readonly class="solver-input is-reality status-green">
            </div>

            <div class="delta-pill-row">
                <span>Variance vs Baseline</span>
                <span id="badge_${lineId}_${prod}_delta" class="delta-badge status-green">+0.00 t</span>
            </div>
        `;
        container.appendChild(card);
    });
}

// Accordion Toggle
function toggleAccordion(id) {
    const el = document.getElementById(id);
    const icon = document.getElementById(id + '_toggle_icon');
    if (!el) return;
    if (el.classList.contains('hidden')) {
        el.classList.remove('hidden');
        if (icon) icon.style.transform = 'rotate(90deg)';
    } else {
        el.classList.add('hidden');
        if (icon) icon.style.transform = 'rotate(0deg)';
    }
}

// Engine Mode Toggle
function toggleEngineMode() {
    currentEngineMode = currentEngineMode === 'A' ? 'B' : 'A';
    syncModeSwitchUI();
    runSolverPipeline();
}

function syncModeSwitchUI() {
    const labelA = document.getElementById('modeA_label');
    const labelB = document.getElementById('modeB_label');
    if (!labelA || !labelB) return;

    if (currentEngineMode === 'A') {
        labelA.className = 'mode-pill active-a';
        labelB.className = 'mode-pill';
    } else {
        labelA.className = 'mode-pill';
        labelB.className = 'mode-pill active-b';
    }
}

// Scorecard Baselines Sync
function updateScorecardBaselines() {
    linesList.forEach(l => {
        scorecardDefaults[l].gross = Math.max(0, parseInputNum(document.getElementById(`sc_${l}_gross`).value));
        scorecardDefaults[l].ooe = Math.max(0, parseInputNum(document.getElementById(`sc_${l}_ooe`).value));
        scorecardDefaults[l].au = Math.max(0, parseInputNum(document.getElementById(`sc_${l}_au`).value));
        productsList.forEach(p => {
            scorecardDefaults[l].rates[p] = Math.max(0, parseInputNum(document.getElementById(`sc_${l}_rate_${p}`).value));
            scorecardDefaults[l].demand[p] = Math.max(0, parseInputNum(document.getElementById(`sc_${l}_demand_${p}`).value));
        });
    });

    syncScorecardUIDisplays();
    runSolverPipeline();
}

function syncScorecardInputsFromState() {
    linesList.forEach(l => {
        const data = scorecardDefaults[l];
        document.getElementById(`sc_${l}_gross`).value = data.gross;
        document.getElementById(`sc_${l}_ooe`).value = data.ooe;
        document.getElementById(`sc_${l}_au`).value = data.au;
        productsList.forEach(p => {
            document.getElementById(`sc_${l}_rate_${p}`).value = data.rates[p];
            document.getElementById(`sc_${l}_demand_${p}`).value = data.demand[p];
        });
    });
}

function syncScorecardUIDisplays() {
    linesList.forEach(l => {
        const data = scorecardDefaults[l];
        document.getElementById(`baseline_${l}_gross_hrs`).value = data.gross.toFixed(2);
        document.getElementById(`baseline_${l}_ooe`).value = data.ooe.toFixed(1) + '%';
        document.getElementById(`baseline_${l}_au`).value = data.au.toFixed(1) + '%';

        const totDemand = productsList.reduce((acc, p) => acc + data.demand[p], 0);
        const netHrs = data.gross * (data.ooe / 100) * (data.au / 100);

        productsList.forEach(p => {
            document.getElementById(`baseline_${l}_${p}_speed`).value = data.rates[p].toFixed(2);
            const pTime = data.rates[p] > 0 ? data.demand[p] / data.rates[p] : 0;
            const baselineTimePct = netHrs > 0 ? (pTime / netHrs) * 100 : 0;
            const baselineOutputPct = totDemand > 0 ? (data.demand[p] / totDemand) * 100 : 0;

            document.getElementById(`baseline_${l}_${p}_time`).value = baselineTimePct.toFixed(2) + '%';
            document.getElementById(`baseline_${l}_${p}_output`).value = baselineOutputPct.toFixed(2) + '%';
            document.getElementById(`baseline_${l}_${p}_mass`).value = data.demand[p].toFixed(2);
        });
    });
}

// Override input styling and execution
function handleOverrideInput(inputElement) {
    if (inputElement.value !== '') {
        inputElement.classList.add('override-active');
    } else {
        inputElement.classList.remove('override-active');
    }
    runSolverPipeline();
}

function resetAllOverrides() {
    document.querySelectorAll('input[id^="override_"]').forEach(box => {
        box.value = '';
        box.classList.remove('override-active');
    });
    document.getElementById('global_alert_banner').classList.add('hidden');
    systemHasConflict = false;
    runSolverPipeline();
}

// Verify at most one scenario restrictor is active per product
function verifyProductAntiConflictConstraints(line, prod, stateSource) {
    let activeOverridesCount = 0;
    if (stateSource(`override_${line}_${prod}_time`) !== null) activeOverridesCount++;
    if (stateSource(`override_${line}_${prod}_output`) !== null) activeOverridesCount++;
    if (stateSource(`override_${line}_${prod}_mass`) !== null) activeOverridesCount++;
    return activeOverridesCount > 1;
}

// Core Mathematical Solver Cascade (Mode A & Mode B, Lines 1-3)
function executeCapacitySolverLogic() {
    let conflictDetected = false;

    const fetchVal = (elementId) => {
        const el = document.getElementById(elementId);
        if (!el || el.value === '') return null;
        const val = parseFloat(el.value);
        return Number.isFinite(val) ? Math.max(0, val) : null;
    };

    const localOutputs = { l1: {}, l2: {}, l3: {}, plant: {} };

    for (const l of linesList) {
        const sc = scorecardDefaults[l];
        const gross = fetchVal(`override_${l}_gross_hrs`) !== null ? fetchVal(`override_${l}_gross_hrs`) : sc.gross;
        const ooe = fetchVal(`override_${l}_ooe`) !== null ? fetchVal(`override_${l}_ooe`) : sc.ooe;
        const auBase = fetchVal(`override_${l}_au`) !== null ? fetchVal(`override_${l}_au`) : sc.au;

        localOutputs[l].gross = gross;
        localOutputs[l].gross_required = 0;
        localOutputs[l].ooe = ooe;
        localOutputs[l].au_baseline = auBase;
        localOutputs[l].au_active = auBase;
        localOutputs[l].products = {};

        for (const p of productsList) {
            if (verifyProductAntiConflictConstraints(l, p, fetchVal)) {
                conflictDetected = true;
            }
            const rate = fetchVal(`override_${l}_${p}_speed`) !== null ? fetchVal(`override_${l}_${p}_speed`) : sc.rates[p];
            localOutputs[l].products[p] = {
                speed: rate,
                demand: sc.demand[p],
                rank: parseInt(document.getElementById(`rank_${l}_${p}`)?.value || '1', 10),
                overrideTime: fetchVal(`override_${l}_${p}_time`),
                overrideOutput: fetchVal(`override_${l}_${p}_output`),
                overrideMass: fetchVal(`override_${l}_${p}_mass`),
                calculatedMass: 0,
                calculatedTimePct: 0,
                calculatedOutputPct: 0,
                status: 'green'
            };
        }

        const sortedProds = productsList
            .map(key => ({ key, ...localOutputs[l].products[key] }))
            .sort((a, b) => a.rank - b.rank);

        if (currentEngineMode === 'A') {
            // MODE A: Fixed capacity pool, solve for output (cap & curtail)
            const originalNetHoursPool = precisionRound(gross * (ooe / 100) * (auBase / 100));
            let netHoursPool = originalNetHoursPool;
            let consumedHours = 0;
            let fixedMass = 0;

            // Step 1: Allocate explicit Mass / Time overrides in rank order
            sortedProds.forEach(pObj => {
                const item = localOutputs[l].products[pObj.key];
                if (item.overrideMass !== null) {
                    if (item.speed <= 0) {
                        item.calculatedMass = 0;
                        item.calculatedTimePct = 0;
                        if (item.overrideMass > 0) item.status = 'amber';
                        return;
                    }
                    const reqHrs = item.overrideMass / item.speed;
                    const activeHrs = Math.max(0, Math.min(netHoursPool, reqHrs));
                    item.calculatedMass = precisionRound(activeHrs * item.speed);
                    item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((activeHrs / originalNetHoursPool) * 100) : 0;
                    netHoursPool = precisionRound(Math.max(0, netHoursPool - activeHrs));
                    consumedHours += activeHrs;
                    fixedMass += item.calculatedMass;
                    if (precisionRound(activeHrs) < precisionRound(reqHrs)) item.status = 'amber';
                } else if (item.overrideTime !== null) {
                    const targetHrs = originalNetHoursPool * (item.overrideTime / 100);
                    const activeHrs = Math.max(0, Math.min(netHoursPool, targetHrs));
                    item.calculatedMass = precisionRound(activeHrs * item.speed);
                    item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((activeHrs / originalNetHoursPool) * 100) : 0;
                    netHoursPool = precisionRound(Math.max(0, netHoursPool - activeHrs));
                    consumedHours += activeHrs;
                    fixedMass += item.calculatedMass;
                    if (precisionRound(activeHrs) < precisionRound(targetHrs)) item.status = 'amber';
                }
            });

            // Classify remaining products
            const outputProds = sortedProds.filter(
                p => p.overrideMass === null && p.overrideTime === null && p.overrideOutput !== null
            );
            const freeProds = sortedProds.filter(
                p => p.overrideMass === null && p.overrideTime === null && p.overrideOutput === null
            );

            // Step 2: Handle % Tot Output overrides together with free products
            if (outputProds.length > 0) {
                const reqPctSum = outputProds.reduce((sum, p) => sum + localOutputs[l].products[p.key].overrideOutput, 0);
                const freeDemandSum = freeProds.reduce((sum, p) => sum + localOutputs[l].products[p.key].demand, 0);

                if (reqPctSum > 100 || (reqPctSum >= 100 && (fixedMass > 0 || freeDemandSum > 0))) {
                    conflictDetected = true;
                    outputProds.forEach(p => { localOutputs[l].products[p.key].status = 'red'; });
                } else if (reqPctSum > 0) {
                    const denom = 1 - reqPctSum / 100;
                    const outHoursPerTotalTon = outputProds.reduce((sum, p) => {
                        const item = localOutputs[l].products[p.key];
                        return sum + (item.speed > 0 ? (item.overrideOutput / 100) / item.speed : 0);
                    }, 0);

                    const baseFreeMass = freeProds.reduce((sum, p) => {
                        const item = localOutputs[l].products[p.key];
                        return sum + (item.speed > 0 ? item.demand : 0);
                    }, 0);

                    const targetTotalMass = denom > 0 ? (fixedMass + baseFreeMass) / denom : 0;
                    const outHrsNeeded = targetTotalMass * outHoursPerTotalTon;
                    const freeHrsNeeded = freeProds.reduce((sum, p) => {
                        const item = localOutputs[l].products[p.key];
                        return sum + (item.speed > 0 ? item.demand / item.speed : 0);
                    }, 0);

                    if (precisionRound(netHoursPool) >= precisionRound(outHrsNeeded + freeHrsNeeded)) {
                        // Enough capacity to satisfy both % Tot Output shares and full free demand
                        outputProds.forEach(p => {
                            const item = localOutputs[l].products[p.key];
                            const targetMass = targetTotalMass * (item.overrideOutput / 100);
                            if (item.speed <= 0) {
                                item.calculatedMass = 0;
                                item.calculatedTimePct = 0;
                                if (targetMass > 0) item.status = 'amber';
                            } else {
                                const reqHrs = targetMass / item.speed;
                                item.calculatedMass = precisionRound(targetMass);
                                item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((reqHrs / originalNetHoursPool) * 100) : 0;
                                consumedHours += reqHrs;
                            }
                        });
                        freeProds.forEach(p => {
                            const item = localOutputs[l].products[p.key];
                            if (item.speed <= 0) {
                                item.calculatedMass = 0;
                                item.calculatedTimePct = 0;
                                if (item.demand > 0) item.status = 'amber';
                            } else {
                                const reqHrs = item.demand / item.speed;
                                item.calculatedMass = precisionRound(item.demand);
                                item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((reqHrs / originalNetHoursPool) * 100) : 0;
                                consumedHours += reqHrs;
                            }
                        });
                    } else {
                        // Capacity constrained: preserve requested % share relative to fixed anchors first,
                        // then allocate any remaining pool to free products in rank order while scaling % products.
                        const minTotalMass = denom > 0 ? fixedMass / denom : 0;
                        const minOutHrs = minTotalMass * outHoursPerTotalTon;

                        if (netHoursPool <= 0) {
                            outputProds.forEach(p => {
                                const item = localOutputs[l].products[p.key];
                                item.calculatedMass = 0;
                                item.calculatedTimePct = 0;
                                if (item.overrideOutput > 0) item.status = 'amber';
                            });
                            freeProds.forEach(p => {
                                const item = localOutputs[l].products[p.key];
                                item.calculatedMass = 0;
                                item.calculatedTimePct = 0;
                                if (item.demand > 0) item.status = 'amber';
                            });
                        } else if (precisionRound(netHoursPool) <= precisionRound(minOutHrs)) {
                            const scale = minOutHrs > 0 ? netHoursPool / minOutHrs : 0;
                            outputProds.forEach(p => {
                                const item = localOutputs[l].products[p.key];
                                if (item.speed <= 0) {
                                    item.calculatedMass = 0;
                                    item.calculatedTimePct = 0;
                                    item.status = 'amber';
                                } else {
                                    const reqHrs = (minTotalMass * (item.overrideOutput / 100)) / item.speed;
                                    const activeHrs = reqHrs * scale;
                                    item.calculatedMass = precisionRound(activeHrs * item.speed);
                                    item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((activeHrs / originalNetHoursPool) * 100) : 0;
                                    consumedHours += activeHrs;
                                    item.status = 'amber';
                                }
                            });
                            freeProds.forEach(p => {
                                const item = localOutputs[l].products[p.key];
                                item.calculatedMass = 0;
                                item.calculatedTimePct = 0;
                                if (item.demand > 0) item.status = 'amber';
                            });
                        } else {
                            let spareHrs = precisionRound(netHoursPool - minOutHrs);
                            const outHrsPerFreeTon = denom > 0 ? outHoursPerTotalTon / denom : 0;
                            let allocatedFreeMass = 0;

                            freeProds.forEach(p => {
                                const item = localOutputs[l].products[p.key];
                                if (item.speed <= 0 || item.demand <= 0) {
                                    item.calculatedMass = 0;
                                    item.calculatedTimePct = 0;
                                    if (item.demand > 0) item.status = 'amber';
                                    return;
                                }
                                const hrsPerFreeTon = (1 / item.speed) + outHrsPerFreeTon;
                                const maxFreeMass = item.demand;
                                const affordableMass = Math.max(0, Math.min(maxFreeMass, spareHrs / hrsPerFreeTon));
                                const freeHrs = affordableMass / item.speed;

                                item.calculatedMass = precisionRound(affordableMass);
                                item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((freeHrs / originalNetHoursPool) * 100) : 0;
                                consumedHours += freeHrs;
                                allocatedFreeMass += affordableMass;
                                spareHrs = precisionRound(Math.max(0, spareHrs - affordableMass * hrsPerFreeTon));

                                if (precisionRound(affordableMass) < precisionRound(item.demand)) {
                                    item.status = 'amber';
                                }
                            });

                            const finalTotalMass = denom > 0 ? (fixedMass + allocatedFreeMass) / denom : 0;
                            outputProds.forEach(p => {
                                const item = localOutputs[l].products[p.key];
                                const targetMass = finalTotalMass * (item.overrideOutput / 100);
                                if (item.speed <= 0) {
                                    item.calculatedMass = 0;
                                    item.calculatedTimePct = 0;
                                    if (targetMass > 0) item.status = 'amber';
                                } else {
                                    const activeHrs = targetMass / item.speed;
                                    item.calculatedMass = precisionRound(targetMass);
                                    item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((activeHrs / originalNetHoursPool) * 100) : 0;
                                    consumedHours += activeHrs;
                                    if (precisionRound(targetMass) < precisionRound(targetTotalMass * (item.overrideOutput / 100))) {
                                        item.status = 'amber';
                                    }
                                }
                            });
                        }
                    }
                }
            } else {
                // Step 3: Allocate unassigned products by required hours (capped at baseline demand)
                const hoursNeededForRemaining = freeProds.reduce((sum, p) => {
                    const item = localOutputs[l].products[p.key];
                    return sum + (item.speed > 0 ? item.demand / item.speed : 0);
                }, 0);

                if (netHoursPool <= 0) {
                    freeProds.forEach(p => {
                        const item = localOutputs[l].products[p.key];
                        item.calculatedMass = 0;
                        item.calculatedTimePct = 0;
                        if (item.demand > 0) item.status = 'amber';
                    });
                } else if (precisionRound(netHoursPool) >= precisionRound(hoursNeededForRemaining)) {
                    freeProds.forEach(p => {
                        const item = localOutputs[l].products[p.key];
                        if (item.speed <= 0) {
                            item.calculatedMass = 0;
                            item.calculatedTimePct = 0;
                            if (item.demand > 0) item.status = 'amber';
                        } else {
                            const reqHrs = item.demand / item.speed;
                            item.calculatedMass = precisionRound(item.demand);
                            item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((reqHrs / originalNetHoursPool) * 100) : 0;
                            consumedHours += reqHrs;
                        }
                    });
                } else {
                    // Curtail proportionally by required hours so no product overshoots its baseline demand
                    const hourScale = hoursNeededForRemaining > 0 ? netHoursPool / hoursNeededForRemaining : 0;
                    freeProds.forEach(p => {
                        const item = localOutputs[l].products[p.key];
                        if (item.speed <= 0 || item.demand <= 0) {
                            item.calculatedMass = 0;
                            item.calculatedTimePct = 0;
                            if (item.demand > 0) item.status = 'amber';
                            return;
                        }
                        const reqHrs = item.demand / item.speed;
                        const allocatedHrs = Math.min(reqHrs, reqHrs * hourScale);
                        item.calculatedMass = precisionRound(Math.min(item.demand, allocatedHrs * item.speed));
                        item.calculatedTimePct = originalNetHoursPool > 0 ? precisionRound((allocatedHrs / originalNetHoursPool) * 100) : 0;
                        consumedHours += allocatedHrs;
                        if (precisionRound(item.calculatedMass) < precisionRound(item.demand)) {
                            item.status = 'amber';
                        }
                    });
                }
            }

            // Recalculate active AU when idle capacity exists and user hasn't overridden AU
            const totalCapacityHoursPossible = precisionRound(gross * (ooe / 100));
            const recalculateAU = totalCapacityHoursPossible > 0
                ? precisionRound((consumedHours / totalCapacityHoursPossible) * 100)
                : 0;
            if (recalculateAU < auBase && fetchVal(`override_${l}_au`) === null) {
                localOutputs[l].au_active = recalculateAU;
            } else {
                localOutputs[l].au_active = auBase;
            }

            // Totals and output shares
            const lineTotalTons = productsList.reduce((sum, p) => sum + localOutputs[l].products[p].calculatedMass, 0);
            localOutputs[l].total_tonnage = precisionRound(lineTotalTons);
            productsList.forEach(p => {
                const item = localOutputs[l].products[p];
                item.calculatedOutputPct = lineTotalTons > 0 ? precisionRound((item.calculatedMass / lineTotalTons) * 100) : 0;
            });
        } else {
            // MODE B: Fixed demand targets, solve for required gross staffed hours
            let fixedMassSum = 0;
            const outputProds = [];
            const baseNetAvailable = sc.gross * (sc.ooe / 100) * (sc.au / 100);

            productsList.forEach(p => {
                const item = localOutputs[l].products[p];
                if (item.overrideOutput !== null) {
                    outputProds.push(item);
                } else if (item.overrideTime !== null) {
                    // Meltdown loop protection: freeze % time against baseline scorecard net hours
                    const frozenHrs = baseNetAvailable * (item.overrideTime / 100);
                    item.calculatedTimePct = item.overrideTime;
                    item.calculatedMass = precisionRound(frozenHrs * item.speed);
                    fixedMassSum += item.calculatedMass;
                    if (item.speed <= 0 && item.overrideTime > 0) item.status = 'amber';
                } else {
                    const targetMass = item.overrideMass !== null ? item.overrideMass : item.demand;
                    item.calculatedMass = precisionRound(targetMass);
                    fixedMassSum += item.calculatedMass;
                }
            });

            if (outputProds.length > 0) {
                const reqPctSum = outputProds.reduce((sum, item) => sum + item.overrideOutput, 0);
                if (reqPctSum > 100 || (reqPctSum >= 100 && fixedMassSum > 0)) {
                    conflictDetected = true;
                    outputProds.forEach(item => {
                        item.calculatedMass = 0;
                        item.status = 'red';
                    });
                } else if (reqPctSum > 0) {
                    const targetTotalMass = fixedMassSum / (1 - reqPctSum / 100);
                    outputProds.forEach(item => {
                        item.calculatedMass = precisionRound(targetTotalMass * (item.overrideOutput / 100));
                    });
                }
            }

            let totalRequiredNetHours = 0;
            productsList.forEach(p => {
                const item = localOutputs[l].products[p];
                if (item.calculatedMass > 0 && item.speed <= 0) {
                    item.status = 'amber';
                } else if (item.speed > 0) {
                    totalRequiredNetHours += item.calculatedMass / item.speed;
                }
            });

            const reqGross = (ooe > 0 && auBase > 0)
                ? totalRequiredNetHours / ((ooe / 100) * (auBase / 100))
                : 0;
            localOutputs[l].gross_required = precisionRound(reqGross);
            localOutputs[l].au_active = auBase;

            const lineTotalTons = productsList.reduce((sum, p) => sum + localOutputs[l].products[p].calculatedMass, 0);
            localOutputs[l].total_tonnage = precisionRound(lineTotalTons);

            const netPool = reqGross * (ooe / 100) * (auBase / 100);
            productsList.forEach(p => {
                const item = localOutputs[l].products[p];
                const activeHrs = item.speed > 0 ? item.calculatedMass / item.speed : 0;
                if (item.overrideTime === null) {
                    item.calculatedTimePct = netPool > 0 ? precisionRound((activeHrs / netPool) * 100) : 0;
                }
                item.calculatedOutputPct = lineTotalTons > 0 ? precisionRound((item.calculatedMass / lineTotalTons) * 100) : 0;
            });
        }
    }

    // Global Plant Summary across all 3 lines
    const plantBaselineTotal = linesList.reduce(
        (sum, l) => sum + productsList.reduce((pSum, p) => pSum + scorecardDefaults[l].demand[p], 0),
        0
    );
    const plantActiveTotal = linesList.reduce((sum, l) => sum + (localOutputs[l].total_tonnage || 0), 0);

    localOutputs.plant.baseline_total = precisionRound(plantBaselineTotal);
    localOutputs.plant.active_total = precisionRound(plantActiveTotal);
    localOutputs.plant.delta = precisionRound(plantActiveTotal - plantBaselineTotal);
    localOutputs.conflict = conflictDetected;

    return localOutputs;
}

// Execute Solver & Refresh UI
function runSolverPipeline() {
    const outputs = executeCapacitySolverLogic();
    activeRealities = outputs;
    systemHasConflict = outputs.conflict;

    const alertBanner = document.getElementById('global_alert_banner');
    if (systemHasConflict) {
        alertBanner.classList.remove('hidden');
    } else {
        alertBanner.classList.add('hidden');
    }

    linesList.forEach(l => {
        const displayGross = getEffectiveGross(activeRealities[l]);
        const grossStatus = systemHasConflict
            ? 'red'
            : (displayGross > 168 ? 'red' : 'green');
        updateFieldUI(`reality_${l}_gross_hrs`, displayGross, grossStatus);
        updateFieldUI(`reality_${l}_ooe`, activeRealities[l].ooe, systemHasConflict ? 'red' : 'green', '%');
        updateFieldUI(`reality_${l}_au`, activeRealities[l].au_active, systemHasConflict ? 'red' : 'green', '%');

        const sc = scorecardDefaults[l];
        const lineBaselineTotal = productsList.reduce((sum, p) => sum + sc.demand[p], 0);
        document.getElementById(`summary_${l}_baseline`).innerText = lineBaselineTotal.toFixed(2);
        document.getElementById(`summary_${l}_active`).innerText = activeRealities[l].total_tonnage.toFixed(2);

        const lineDelta = activeRealities[l].total_tonnage - lineBaselineTotal;
        const deltaBox = document.getElementById(`summary_${l}_delta_box`);
        const deltaText = document.getElementById(`summary_${l}_delta`);
        deltaText.innerText = (lineDelta >= 0 ? '+' : '') + lineDelta.toFixed(2);
        deltaBox.className = lineDelta < 0 ? 'stat-tile status-amber' : 'stat-tile status-green';

        productsList.forEach(p => {
            const item = activeRealities[l].products[p];
            const statusColor = systemHasConflict ? 'red' : item.status;

            updateFieldUI(`reality_${l}_${p}_speed`, item.speed, statusColor);
            updateFieldUI(`reality_${l}_${p}_time`, item.calculatedTimePct, statusColor, '%');
            updateFieldUI(`reality_${l}_${p}_output`, item.calculatedOutputPct, statusColor, '%');
            updateFieldUI(`reality_${l}_${p}_mass`, item.calculatedMass, statusColor);

            const vBadge = document.getElementById(`badge_${l}_${p}_delta`);
            const variance = item.calculatedMass - item.demand;
            vBadge.innerText = `${variance >= 0 ? '+' : ''}${variance.toFixed(2)} t`;
            vBadge.className = variance < 0 ? 'delta-badge status-amber' : 'delta-badge status-green';
        });
    });

    updateProductUIAnchors();

    // Global Plant Summary
    document.getElementById('global_summary_baseline').innerText = activeRealities.plant.baseline_total.toFixed(2);
    document.getElementById('global_summary_active').innerText = activeRealities.plant.active_total.toFixed(2);

    const gDeltaBox = document.getElementById('global_summary_delta_box');
    const gDeltaText = document.getElementById('global_summary_delta');
    const gDelta = activeRealities.plant.delta;
    gDeltaText.innerText = (gDelta >= 0 ? '+' : '') + gDelta.toFixed(2);
    gDeltaBox.className = gDelta < 0 ? 'stat-tile status-amber' : 'stat-tile status-green';

    refreshMasterHUDCard();
    refreshProjections();
    saveScenarioState();
}

function updateProductUIAnchors() {
    linesList.forEach(l => {
        productsList.forEach(p => {
            const timeOverride = document.getElementById(`override_${l}_${p}_time`)?.value;
            const outputOverride = document.getElementById(`override_${l}_${p}_output`)?.value;
            const massOverrideInput = document.getElementById(`override_${l}_${p}_mass`);

            const timeWrapper = document.getElementById(`row_wrapper_${l}_${p}_time`);
            const outputWrapper = document.getElementById(`row_wrapper_${l}_${p}_output`);
            const massWrapper = document.getElementById(`row_wrapper_${l}_${p}_mass`);

            const timeTag = document.getElementById(`tag_${l}_${p}_time`);
            const outputTag = document.getElementById(`tag_${l}_${p}_output`);
            const massTag = document.getElementById(`tag_${l}_${p}_mass`);

            if (!timeWrapper) return;

            timeWrapper.classList.remove('row-anchor');
            outputWrapper.classList.remove('row-anchor');
            massWrapper.classList.remove('row-anchor');
            timeTag.classList.add('hidden');
            outputTag.classList.add('hidden');
            massTag.classList.add('hidden');

            if (timeOverride !== '' && timeOverride !== undefined) {
                timeWrapper.classList.add('row-anchor');
                timeTag.classList.remove('hidden');
                massOverrideInput.placeholder = 'derived';
            } else if (outputOverride !== '' && outputOverride !== undefined) {
                outputWrapper.classList.add('row-anchor');
                outputTag.classList.remove('hidden');
                massOverrideInput.placeholder = 'derived';
            } else {
                massWrapper.classList.add('row-anchor');
                massTag.classList.remove('hidden');
                massOverrideInput.placeholder = 'target';
            }
        });
    });
}

function refreshProjections() {
    const weeksInYear = 52;
    const weeksInMonth = 52 / 12;

    const getCombinedMass = (prod) =>
        linesList.reduce((sum, l) => sum + (activeRealities[l].products?.[prod]?.calculatedMass || 0), 0);

    const pregelWk = getCombinedMass('pregel');
    const grofWk = getCombinedMass('grof');
    const htfWk = getCombinedMass('htf');
    const totalWk = activeRealities.plant.active_total || 0;

    document.getElementById('proj_mo_pregel').innerText = (pregelWk * weeksInMonth).toFixed(2);
    document.getElementById('proj_yr_pregel').innerText = (pregelWk * weeksInYear).toFixed(2);

    document.getElementById('proj_mo_grof').innerText = (grofWk * weeksInMonth).toFixed(2);
    document.getElementById('proj_yr_grof').innerText = (grofWk * weeksInYear).toFixed(2);

    document.getElementById('proj_mo_htf').innerText = (htfWk * weeksInMonth).toFixed(2);
    document.getElementById('proj_yr_htf').innerText = (htfWk * weeksInYear).toFixed(2);

    document.getElementById('proj_mo_total').innerText = (totalWk * weeksInMonth).toFixed(2);
    document.getElementById('proj_yr_total').innerText = (totalWk * weeksInYear).toFixed(2);
}

function updateFieldUI(id, val, colorStatus, suffix = '') {
    const el = document.getElementById(id);
    if (!el) return;
    const safeVal = Number.isFinite(val) ? val : 0;
    el.value = safeVal.toFixed(2) + suffix;
    el.className = `solver-input is-reality status-${colorStatus}`;
}

function refreshMasterHUDCard() {
    const card = document.getElementById('master_feedback_card');
    const title = document.getElementById('feedback_title');
    const metric = document.getElementById('feedback_metric');
    const desc = document.getElementById('feedback_desc');

    const sharedOperatorActive = document.getElementById('shared_operator_toggle').checked;

    // 168-hour physical ceiling checks in BOTH Mode A and Mode B across all 3 lines
    const lineHours = linesList.map(l => ({
        label: lineLabels[l],
        hrs: getEffectiveGross(activeRealities[l]) || 0
    }));
    const combinedHours = lineHours.reduce((sum, item) => sum + item.hrs, 0);
    const offendingLines = lineHours.filter(item => item.hrs > 168);

    if (sharedOperatorActive && combinedHours > 168) {
        card.className = 'hud-card status-red';
        title.innerText = 'Critical Resource Fault';
        metric.innerText = `${combinedHours.toFixed(2)} HR DEMAND`;
        desc.innerText = 'Shared solo operator pool exceeds the 168-hour weekly physical ceiling across Lines 1–3.';
        return;
    }

    if (!sharedOperatorActive && offendingLines.length > 0) {
        const names = offendingLines.map(o => o.label).join(', ');
        const maxHrs = Math.max(...offendingLines.map(o => o.hrs));
        card.className = 'hud-card status-red';
        title.innerText = 'Critical Work Week Fault';
        metric.innerText = `${maxHrs.toFixed(2)} HRS MAX`;
        desc.innerText = `${names} exceeds the 168-hour weekly physical limit.`;
        return;
    }

    if (currentEngineMode === 'A') {
        title.innerText = 'Operational Variance';
        const deltaVal = activeRealities.plant.delta || 0;
        metric.innerText = `${deltaVal >= 0 ? '+' : ''}${deltaVal.toFixed(2)} TONS`;

        if (deltaVal < 0) {
            card.className = 'hud-card status-amber';
            desc.innerText = 'Output curtailed below baseline targets due to capacity limits.';
        } else {
            card.className = 'hud-card status-green';
            desc.innerText = 'All active targets satisfied within the scheduled weekly capacity.';
        }
    } else {
        title.innerText = 'Extra Schedule Capacity Gap';
        const availableGross = linesList.reduce((sum, l) => {
            const ov = document.getElementById(`override_${l}_gross_hrs`);
            const val = ov && ov.value !== '' ? parseInputNum(ov.value) : scorecardDefaults[l].gross;
            return sum + val;
        }, 0);
        const requiredGross = linesList.reduce((sum, l) => sum + (activeRealities[l].gross_required || 0), 0);
        const gap = requiredGross - availableGross;

        if (gap > 0) {
            card.className = 'hud-card status-amber';
            metric.innerText = `+${gap.toFixed(2)} GROSS HRS`;
            desc.innerText = 'Additional staffed hours needed across Lines 1–3 to meet target demand.';
        } else {
            card.className = 'hud-card status-green';
            metric.innerText = '0.00 EXTRA HRS';
            desc.innerText = 'Scheduled staffed hours satisfy all target demands.';
        }
    }
}

// Scenario State Persistence (mode, sharedOp, scorecardDefaults, ranks, overrides)
function captureCurrentState() {
    const state = {
        mode: currentEngineMode,
        sharedOp: document.getElementById('shared_operator_toggle').checked,
        scorecardDefaults,
        ranks: {},
        overrides: {}
    };

    document.querySelectorAll('select[id^="rank_"]').forEach(sel => {
        state.ranks[sel.id] = sel.value;
    });

    document.querySelectorAll('input[id^="override_"]').forEach(box => {
        if (box.value !== '') state.overrides[box.id] = parseInputNum(box.value);
    });

    return state;
}

function saveScenarioState() {
    if (isInitializing) return;
    try {
        const state = captureCurrentState();
        const encodedState = btoa(JSON.stringify(state));
        localStorage.setItem('ultrawide_sop_state', encodedState);

        const newUrl = window.location.protocol + '//' + window.location.host + window.location.pathname + '?scenario=' + encodedState;
        window.history.replaceState({ path: newUrl }, '', newUrl);
    } catch (e) {
        console.error('Failed to save scenario state.', e);
    }
}

function loadScenarioState() {
    let encodedState = null;

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('scenario')) {
        encodedState = urlParams.get('scenario');
    } else {
        encodedState = localStorage.getItem('ultrawide_sop_state');
    }

    if (!encodedState) return false;

    try {
        const state = JSON.parse(atob(encodedState));

        if (state.mode === 'A' || state.mode === 'B') {
            currentEngineMode = state.mode;
            syncModeSwitchUI();
        }

        if (typeof state.sharedOp === 'boolean') {
            document.getElementById('shared_operator_toggle').checked = state.sharedOp;
        }

        // Restore scorecard baselines cleanly (backward-compatible with 2-line states)
        if (state.scorecardDefaults && typeof state.scorecardDefaults === 'object') {
            linesList.forEach(l => {
                const src = state.scorecardDefaults[l];
                if (!src) return;
                scorecardDefaults[l] = {
                    gross: Math.max(0, parseInputNum(src.gross)),
                    ooe: Math.max(0, parseInputNum(src.ooe)),
                    au: Math.max(0, parseInputNum(src.au)),
                    rates: {
                        pregel: Math.max(0, parseInputNum(src.rates?.pregel)),
                        grof: Math.max(0, parseInputNum(src.rates?.grof)),
                        htf: Math.max(0, parseInputNum(src.rates?.htf))
                    },
                    demand: {
                        pregel: Math.max(0, parseInputNum(src.demand?.pregel)),
                        grof: Math.max(0, parseInputNum(src.demand?.grof)),
                        htf: Math.max(0, parseInputNum(src.demand?.htf))
                    }
                };
            });
            syncScorecardInputsFromState();
            syncScorecardUIDisplays();
        }

        // Restore product priority ranks
        if (state.ranks && typeof state.ranks === 'object') {
            for (const [id, val] of Object.entries(state.ranks)) {
                const sel = document.getElementById(id);
                if (sel) sel.value = String(val);
            }
        }

        // Restore overrides
        if (state.overrides && typeof state.overrides === 'object') {
            for (const [id, val] of Object.entries(state.overrides)) {
                const el = document.getElementById(id);
                if (el) {
                    el.value = val;
                    el.classList.add('override-active');
                }
            }
        }

        runSolverPipeline();
        return true;
    } catch (e) {
        console.error('Failed to parse scenario state.', e);
        return false;
    }
}