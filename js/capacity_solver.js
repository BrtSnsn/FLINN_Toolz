// Thin UI Controller for Weekly Capacity Planner (v2)
// All calculation logic lives in js/solver_engine.js (window.SolverEngine).

(function () {
    'use strict';

    const {
        SCHEMA_VERSION,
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
    } = window.SolverEngine;

    const STORAGE_KEY = 'flinn_capacity_planner_v2';

    let appState = createDefaultState();
    let undoSnapshot = null;
    // Ephemeral per-line What-If simulator state (never saved until user clicks Apply)
    const simUiState = {
        l1: null,
        l2: null,
        l3: null
    };

    // UTF-8 safe Base64 helpers
    function encodeState(obj) {
        const json = JSON.stringify(obj);
        const bytes = new TextEncoder().encode(json);
        let binary = '';
        bytes.forEach(b => { binary += String.fromCharCode(b); });
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function decodeState(encoded) {
        const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
        const binary = atob(padded);
        const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
        const json = new TextDecoder().decode(bytes);
        return JSON.parse(json);
    }

    function escapeHtml(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function showNotice(message) {
        const banner = document.getElementById('notice_banner');
        const msg = document.getElementById('notice_message');
        if (!banner || !msg) return;
        msg.textContent = message;
        banner.classList.remove('hidden');
    }

    window.dismissNotice = function () {
        const banner = document.getElementById('notice_banner');
        if (banner) banner.classList.add('hidden');
    };

    window.toggleAccordion = function (id) {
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
    };

    // State persistence (versioned v2)
    function saveState() {
        try {
            const encoded = encodeState(appState);
            localStorage.setItem(STORAGE_KEY, encoded);
            const newUrl = window.location.protocol + '//' + window.location.host + window.location.pathname + '?scenario=' + encoded;
            window.history.replaceState({ path: newUrl }, '', newUrl);
        } catch (err) {
            console.error('Failed to save planner state:', err);
        }
    }

    function normalizeLoadedState(raw) {
        if (!raw || typeof raw !== 'object' || raw.version !== SCHEMA_VERSION || !raw.lines) {
            return null;
        }
        const fresh = createDefaultState();
        LINES.forEach(l => {
            const src = raw.lines[l];
            if (!src || typeof src !== 'object') return;
            fresh.lines[l].days = src.days ?? fresh.lines[l].days;
            fresh.lines[l].au = src.au ?? fresh.lines[l].au;
            fresh.lines[l].oee = src.oee ?? fresh.lines[l].oee;
            PRODUCTS.forEach(p => {
                const srcP = src.products && src.products[p];
                if (!srcP || typeof srcP !== 'object') return;
                fresh.lines[l].products[p] = {
                    enabled: Boolean(srcP.enabled),
                    rate: srcP.rate ?? 0,
                    target: srcP.target ?? 0,
                    rank: parseInt(srcP.rank, 10) || fresh.lines[l].products[p].rank,
                    overflowTo: typeof srcP.overflowTo === 'string' ? srcP.overflowTo : 'overtime'
                };
            });
        });
        return fresh;
    }

    function loadInitialState() {
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.has('scenario')) {
            const rawParam = urlParams.get('scenario');
            try {
                const parsed = decodeState(rawParam);
                const normalized = normalizeLoadedState(parsed);
                if (normalized) {
                    appState = normalized;
                    return;
                }
                showNotice('The shared link used an older or incompatible format and was ignored. Starting with defaults.');
            } catch (err) {
                showNotice('The shared scenario link could not be read and was ignored. Starting with defaults.');
            }
            // Clear invalid query param without wiping localStorage
            const cleanUrl = window.location.protocol + '//' + window.location.host + window.location.pathname;
            window.history.replaceState({ path: cleanUrl }, '', cleanUrl);
            return;
        }

        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
            try {
                const parsed = decodeState(stored);
                const normalized = normalizeLoadedState(parsed);
                if (normalized) {
                    appState = normalized;
                }
            } catch (err) {
                localStorage.removeItem(STORAGE_KEY);
            }
        }
    }

    // Reset with confirmation + 1-step Undo
    window.resetPlanner = function () {
        if (!window.confirm('Reset all lines, targets, rates, and eligibility back to defaults?')) {
            return;
        }
        undoSnapshot = cloneState(appState);
        appState = createDefaultState();
        document.getElementById('btn_undo_reset').classList.remove('hidden');
        renderStructure();
        recomputeAndPatch();
    };

    window.undoReset = function () {
        if (!undoSnapshot) return;
        appState = cloneState(undoSnapshot);
        undoSnapshot = null;
        document.getElementById('btn_undo_reset').classList.add('hidden');
        renderStructure();
        recomputeAndPatch();
    };

    // Structural Render: Eligibility Grid + Line Cards (only re-run when structure changes)
    function renderEligibilityGrid() {
        const container = document.getElementById('eligibility_panel');
        if (!container) return;

        const headerCells = PRODUCTS.map(p => `<th>${PRODUCT_LABELS[p]} (t/h)</th>`).join('');
        const rows = LINES.map(l => {
            const cells = PRODUCTS.map(p => {
                const prod = appState.lines[l].products[p];
                return `
                    <td>
                        <div class="elig-cell">
                            <input type="checkbox" class="elig-check" id="elig_${l}_${p}" ${prod.enabled ? 'checked' : ''}
                                onchange="onEligibilityToggle('${l}', '${p}', this.checked)" title="Enable ${PRODUCT_LABELS[p]} on ${LINE_LABELS[l]}">
                            <div class="elig-rate-wrap">
                                <input type="number" step="0.1" min="0" id="rate_${l}_${p}" value="${prod.rate}"
                                    ${prod.enabled ? '' : 'disabled'}
                                    oninput="onRateChange('${l}', '${p}', this.value)"
                                    autocomplete="off" class="solver-input" aria-label="${LINE_LABELS[l]} ${PRODUCT_LABELS[p]} rate">
                                <span class="elig-unit">t/h</span>
                            </div>
                        </div>
                    </td>
                `;
            }).join('');

            return `
                <tr>
                    <td class="elig-line-name">${LINE_LABELS[l]}</td>
                    ${cells}
                </tr>
            `;
        }).join('');

        container.innerHTML = `
            <table class="eligibility-table">
                <thead>
                    <tr>
                        <th>Line</th>
                        ${headerCells}
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        `;
    }

    function getEligibleOverflowTargets(sourceLineId, product) {
        return LINES.filter(l => l !== sourceLineId && appState.lines[l].products[product].enabled);
    }

    function renderLinesGrid() {
        const grid = document.getElementById('lines_grid');
        if (!grid) return;

        grid.innerHTML = LINES.map(l => {
            const line = appState.lines[l];
            const enabledProducts = PRODUCTS.filter(p => line.products[p].enabled);

            const productCardsHtml = enabledProducts.length === 0
                ? `<div class="empty-line-note">No products enabled on ${LINE_LABELS[l]}.<br>Tick products in <strong>Line Capabilities &amp; Run Rates</strong> above to activate this line.</div>`
                : enabledProducts.map(p => {
                    const prod = line.products[p];
                    const overflowTargets = getEligibleOverflowTargets(l, p);
                    const optionEntries = [
                        { value: 'overtime', label: `Overtime (stay on ${LINE_LABELS[l]})` },
                        ...overflowTargets.map(tl => ({ value: tl, label: `Spill → ${LINE_LABELS[tl]}` }))
                    ];
                    if (overflowTargets.length >= 2) {
                        for (let i = 0; i < overflowTargets.length; i++) {
                            for (let j = 0; j < overflowTargets.length; j++) {
                                if (i === j) continue;
                                const first = overflowTargets[i];
                                const second = overflowTargets[j];
                                optionEntries.push({
                                    value: `${first},${second}`,
                                    label: `Spill → ${LINE_LABELS[first]}, then ${LINE_LABELS[second]}`
                                });
                            }
                        }
                    }
                    const hasSelectedTarget = optionEntries.some(opt => opt.value === prod.overflowTo);
                    const overflowOptions = optionEntries.map(
                        opt => `<option value="${opt.value}" ${prod.overflowTo === opt.value ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
                    );
                    if (!hasSelectedTarget) {
                        const badLabels = prod.overflowTo.split(',').map(id => LINE_LABELS[id] || id).join(' → ');
                        overflowOptions.push(`<option value="${escapeHtml(prod.overflowTo)}" selected>Spill → ${escapeHtml(badLabels)} (ineligible)</option>`);
                    }

                    return `
                        <div class="product-card prod-${p}" id="prod_card_${l}_${p}">
                            <div class="product-top">
                                <div class="product-name-wrap">
                                    <span class="product-name">${PRODUCT_LABELS[p]}</span>
                                    <span class="product-rate-pill" id="rate_pill_${l}_${p}">${Number(prod.rate || 0).toFixed(1)} t/h</span>
                                </div>
                                <label class="rank-wrap" title="Priority: 1 is protected longest, 3 is cut first when short on capacity">
                                    <span>Priority</span>
                                    <select id="rank_${l}_${p}" class="solver-select rank-select" onchange="onRankChange('${l}', '${p}', this.value)">
                                        <option value="1" ${prod.rank === 1 ? 'selected' : ''}>1</option>
                                        <option value="2" ${prod.rank === 2 ? 'selected' : ''}>2</option>
                                        <option value="3" ${prod.rank === 3 ? 'selected' : ''}>3</option>
                                    </select>
                                </label>
                            </div>

                            <div class="product-inputs">
                                <div class="input-field">
                                    <label for="target_${l}_${p}">Target (tons)</label>
                                    <input type="number" step="0.1" min="0" id="target_${l}_${p}" value="${prod.target}"
                                        oninput="onTargetChange('${l}', '${p}', this.value)"
                                        autocomplete="off" class="solver-input">
                                </div>
                                <div class="input-field">
                                    <label for="overflow_${l}_${p}">Overflow →</label>
                                    <select id="overflow_${l}_${p}" class="solver-select" onchange="onOverflowChange('${l}', '${p}', this.value)">
                                        ${overflowOptions.join('')}
                                    </select>
                                </div>
                            </div>

                            <div class="product-results" id="prod_res_${l}_${p}">
                                <span>Deliverable: <strong>0.00 t</strong></span>
                                <span>0.0 h</span>
                            </div>
                        </div>
                    `;
                }).join('');

            return `
                <article class="line-column ${enabledProducts.length === 0 ? 'is-inactive' : ''}" id="col_${l}">
                    <div class="line-header">
                        <h2 class="line-title">${LINE_LABELS[l]}</h2>
                        <span class="line-badge" id="badge_${l}">${enabledProducts.length === 0 ? 'Inactive' : 'Active'}</span>
                    </div>

                    <div class="line-settings-grid">
                        <div class="input-field">
                            <label for="days_${l}">Days / wk</label>
                            <input type="number" step="0.5" min="0" max="7" id="days_${l}" value="${line.days}"
                                oninput="onLineSettingChange('${l}', 'days', this.value)" autocomplete="off" class="solver-input">
                        </div>
                        <div class="input-field">
                            <label for="au_${l}">AU (%)</label>
                            <input type="number" step="1" min="0" max="100" id="au_${l}" value="${line.au}"
                                oninput="onLineSettingChange('${l}', 'au', this.value)" autocomplete="off" class="solver-input">
                        </div>
                        <div class="input-field">
                            <label for="oee_${l}">OEE (%)</label>
                            <input type="number" step="0.5" min="0" max="100" id="oee_${l}" value="${line.oee}"
                                oninput="onLineSettingChange('${l}', 'oee', this.value)" autocomplete="off" class="solver-input">
                        </div>
                    </div>

                    <div class="line-meta-strip" id="meta_${l}">
                        <span>Planned: 0.0 h</span>
                        <span>Run pool: 0.0 h</span>
                    </div>

                    <div class="capacity-bar-section">
                        <div class="capacity-bar-header">
                            <span>Weekly Capacity</span>
                            <span id="util_${l}">0.0%</span>
                        </div>
                        <div class="capacity-bar-track" id="bar_${l}"></div>
                        <div class="bar-legend" id="legend_${l}"></div>
                    </div>

                    <div class="spill-badges hidden" id="spills_${l}"></div>

                    <div class="line-headline" id="headline_${l}">
                        <div class="headline-output">Deliverable: <strong>0.00 t</strong> within 5/7</div>
                        <div class="headline-shift shift-spare">0.0 h spare</div>
                    </div>

                    ${enabledProducts.length > 0 ? `
                        <button type="button" class="sim-toggle-btn ${simUiState[l] && simUiState[l].open ? 'is-open' : ''}" id="sim_btn_${l}" onclick="toggleLineSimulator('${l}')">
                            <span>⚡ What-If Simulator (% Time / % Mix)</span>
                            <span id="sim_arrow_${l}">${simUiState[l] && simUiState[l].open ? '▾' : '▸'}</span>
                        </button>
                        <div class="sim-drawer ${simUiState[l] && simUiState[l].open ? '' : 'hidden'}" id="sim_drawer_${l}"></div>
                    ` : ''}

                    <div class="products-stack">
                        ${productCardsHtml}
                    </div>
                </article>
            `;
        }).join('');
    }

    function renderStructure() {
        renderEligibilityGrid();
        renderLinesGrid();
    }

    // Input Event Handlers (mutate state, patch outputs without destroying focus)
    window.onEligibilityToggle = function (lineId, product, checked) {
        appState.lines[lineId].products[product].enabled = Boolean(checked);
        if (!checked) {
            appState.lines[lineId].products[product].target = 0;
            appState.lines[lineId].products[product].overflowTo = 'overtime';
            // Remove lineId from any other line's overflow target chain for this product
            LINES.forEach(other => {
                const cur = appState.lines[other].products[product].overflowTo;
                if (typeof cur === 'string' && cur !== 'overtime') {
                    const remaining = cur.split(',').filter(id => id && id !== lineId);
                    appState.lines[other].products[product].overflowTo = remaining.length > 0 ? remaining.join(',') : 'overtime';
                }
            });
        }
        renderStructure();
        recomputeAndPatch();
    };

    window.onRateChange = function (lineId, product, value) {
        appState.lines[lineId].products[product].rate = value === '' ? 0 : parseFloat(value);
        const pill = document.getElementById(`rate_pill_${lineId}_${product}`);
        if (pill) {
            const num = parseFloat(value);
            pill.textContent = `${Number.isFinite(num) ? num.toFixed(1) : '0.0'} t/h`;
        }
        recomputeAndPatch();
    };

    window.onLineSettingChange = function (lineId, field, value) {
        appState.lines[lineId][field] = value === '' ? 0 : parseFloat(value);
        recomputeAndPatch();
    };

    window.onTargetChange = function (lineId, product, value) {
        appState.lines[lineId].products[product].target = value === '' ? 0 : parseFloat(value);
        recomputeAndPatch();
    };

    window.onRankChange = function (lineId, product, value) {
        appState.lines[lineId].products[product].rank = parseInt(value, 10) || 1;
        recomputeAndPatch();
    };

    window.onOverflowChange = function (lineId, product, value) {
        appState.lines[lineId].products[product].overflowTo = value;
        recomputeAndPatch();
    };

    // Pure calculation + DOM patching
    function recomputeAndPatch() {
        const result = solvePlant(appState);

        patchWarnings(result.warnings);
        patchPlantSummary(result.plant, result.lines);
        LINES.forEach(l => {
            patchLineCard(result.lines[l]);
            if (simUiState[l] && simUiState[l].open) {
                patchSimulatorPreview(l);
            }
        });
        saveState();
    }

    function patchWarnings(warnings) {
        const panel = document.getElementById('warnings_panel');
        if (!panel) return;
        if (!warnings || warnings.length === 0) {
            panel.classList.add('hidden');
            panel.innerHTML = '';
            return;
        }
        const hasError = warnings.some(w => w.severity === 'error');
        panel.className = hasError ? 'warnings-panel' : 'warnings-panel warnings-only';
        panel.innerHTML = warnings.map(w => `
            <div class="warning-item ${w.severity === 'warning' ? 'is-warning' : ''}">
                <span>${w.severity === 'error' ? '⛔' : '⚠️'}</span>
                <span>${escapeHtml(w.message)}</span>
            </div>
        `).join('');
    }

    function patchPlantSummary(plant, lines) {
        const hud = document.getElementById('operator_hud_card');
        const title = document.getElementById('operator_hud_title');
        const metric = document.getElementById('operator_hud_metric');
        const desc = document.getElementById('operator_hud_desc');

        if (plant.hasImpossibleLine) {
            const names = plant.impossibleLines.map(id => LINE_LABELS[id]).join(', ');
            const worst = Math.max(...plant.impossibleLines.map(id => lines[id].totalClockHoursNeeded));
            hud.className = 'hud-card status-red';
            title.textContent = 'Impossible Schedule (>168 h)';
            metric.textContent = `${worst.toFixed(1)} h / 168 h`;
            desc.textContent = `${names} exceeds the 168-hour weekly limit. Spill volume or reduce target.`;
        } else if (plant.hasUnresolvableDemand) {
            hud.className = 'hud-card status-red';
            title.textContent = 'Missing Rate or OEE';
            metric.textContent = 'Check Warnings';
            desc.textContent = 'One or more targets have 0 t/h run rate or 0% OEE and cannot be calculated.';
        } else if (plant.operatorExtraClockHours > 0) {
            const driverNames = plant.overtimeDrivers.map(id => LINE_LABELS[id]).join(' & ');
            hud.className = 'hud-card status-amber';
            title.textContent = 'Operator Extra Shift Time';
            metric.textContent = `+${plant.operatorExtraClockHours.toFixed(1)} h`;
            desc.textContent = `Driven by ${driverNames}. Moving tons off ${driverNames} cuts operator overtime directly.`;
        } else {
            hud.className = 'hud-card status-green';
            title.textContent = 'Operator Extra Shift Time';
            metric.textContent = '0.0 h';
            desc.textContent = plant.totalTargetTons > 0
                ? 'Full weekly target fits within the planned 5/7 schedule across all lines.'
                : 'Enter OEE, run rates, and target tons to simulate the week.';
        }

        document.getElementById('plant_deliverable').textContent = plant.totalDeliverableTons.toFixed(2);
        document.getElementById('plant_target').textContent = plant.totalTargetTons.toFixed(2);
        document.getElementById('plant_shortfall').textContent = plant.totalShortfallTons.toFixed(2);

        const sfBox = document.getElementById('plant_shortfall_box');
        if (plant.hasImpossibleLine || plant.hasUnresolvableDemand) {
            sfBox.className = 'stat-tile status-red';
        } else if (plant.totalShortfallTons > 0) {
            sfBox.className = 'stat-tile status-amber';
        } else {
            sfBox.className = 'stat-tile status-green';
        }

        // Projections
        PRODUCTS.forEach(p => {
            document.getElementById(`proj_mo_${p}`).textContent = plant.productTotals[p].monthlyDeliverable.toFixed(1);
            document.getElementById(`proj_yr_${p}`).textContent = plant.productTotals[p].yearlyDeliverable.toFixed(1);
        });
        document.getElementById('proj_mo_total').textContent = plant.monthlyTotalDeliverable.toFixed(1);
        document.getElementById('proj_yr_total').textContent = plant.yearlyTotalDeliverable.toFixed(1);
    }

    function patchLineCard(lr) {
        const col = document.getElementById(`col_${lr.id}`);
        const badge = document.getElementById(`badge_${lr.id}`);
        if (!col || !badge) return;

        col.classList.toggle('is-inactive', !lr.active);
        col.classList.toggle('is-driver', lr.drivesOvertime && !lr.impossible);
        col.classList.toggle('is-impossible', lr.impossible);

        if (!lr.active) {
            badge.className = 'line-badge';
            badge.textContent = 'Inactive';
        } else if (lr.impossible) {
            badge.className = 'line-badge badge-impossible';
            badge.textContent = `Impossible (${lr.totalClockHoursNeeded.toFixed(1)} h)`;
        } else if (lr.drivesOvertime) {
            badge.className = 'line-badge badge-driver';
            badge.textContent = 'Drives Overtime';
        } else if (lr.extraClockHours > 0) {
            badge.className = 'line-badge badge-driver';
            badge.textContent = `+${lr.extraClockHours.toFixed(1)} h OT`;
        } else {
            badge.className = 'line-badge badge-ok';
            badge.textContent = 'Within 5/7';
        }

        const meta = document.getElementById(`meta_${lr.id}`);
        meta.innerHTML = `
            <span>Planned: ${lr.plannedClockHours.toFixed(1)} h</span>
            <span>Run pool: ${lr.availableRunHours.toFixed(1)} h</span>
        `;

        // Capacity Bar
        document.getElementById(`util_${lr.id}`).textContent = `${lr.utilizationPct.toFixed(1)}%`;
        const bar = document.getElementById(`bar_${lr.id}`);
        const legend = document.getElementById(`legend_${lr.id}`);

        const totalScalePct = 100 + Math.min(lr.overtimePctOfPlanned, 100);
        const plannedWidthPct = (100 / totalScalePct) * 100;
        const otWidthPct = (Math.min(lr.overtimePctOfPlanned, 100) / totalScalePct) * 100;

        const plannedSegsHtml = lr.barSegments.map(seg => {
            const cls = seg.type === 'product'
                ? `seg-${seg.product}`
                : (seg.type === 'spill' ? 'seg-spill' : 'seg-spare');
            return `<div class="bar-seg ${cls}" style="width: ${seg.pctOfPlanned}%;" title="${escapeHtml(seg.label)}: ${seg.runHours.toFixed(1)} run h (${seg.pctOfPlanned.toFixed(1)}%)"></div>`;
        }).join('');

        bar.innerHTML = `
            <div class="capacity-bar-planned" style="width: ${plannedWidthPct}%;">
                ${plannedSegsHtml}
            </div>
            ${lr.overtimePctOfPlanned > 0 ? `<div class="bar-100-marker" style="left: ${plannedWidthPct}%;" title="100% of 5/7 planned capacity"></div>` : ''}
            ${lr.overtimePctOfPlanned > 0 ? `<div class="capacity-bar-ot" style="width: ${otWidthPct}%;" title="Overtime: +${lr.extraClockHours.toFixed(1)} clock h"></div>` : ''}
        `;

        const legendItems = [];
        lr.barSegments.forEach(seg => {
            if (seg.type === 'spare') return;
            const cls = seg.type === 'product' ? `seg-${seg.product}` : 'seg-spill';
            legendItems.push(`<span class="legend-item"><span class="legend-dot ${cls}"></span>${escapeHtml(seg.label)}</span>`);
        });
        if (lr.spareRunHours > 0) {
            legendItems.push(`<span class="legend-item"><span class="legend-dot seg-spare"></span>Spare</span>`);
        }
        if (lr.extraClockHours > 0) {
            legendItems.push(`<span class="legend-item"><span class="legend-dot" style="background:#ef4444;"></span>Overtime</span>`);
        }
        legend.innerHTML = legendItems.join('');

        // Spill Badges
        const spillsEl = document.getElementById(`spills_${lr.id}`);
        const spillBadges = [
            ...lr.spillOut.map(s => `<span class="spill-badge spill-out">↳ ${s.tons.toFixed(1)} t ${PRODUCT_LABELS[s.product]} → ${escapeHtml(s.toLabel)}</span>`),
            ...lr.spillIn.map(s => `<span class="spill-badge spill-in">↙ ${s.tons.toFixed(1)} t ${PRODUCT_LABELS[s.product]} from ${escapeHtml(s.fromLabel)}</span>`)
        ];
        if (spillBadges.length > 0) {
            spillsEl.innerHTML = spillBadges.join('');
            spillsEl.classList.remove('hidden');
        } else {
            spillsEl.innerHTML = '';
            spillsEl.classList.add('hidden');
        }

        // Headline ("no bullshit" readout)
        const headline = document.getElementById(`headline_${lr.id}`);
        let shiftClass = 'shift-spare';
        let shiftText = `${lr.spareClockHours.toFixed(1)} h spare`;
        if (lr.impossible) {
            shiftClass = 'shift-impossible';
            shiftText = `+${lr.extraClockHours.toFixed(1)} h (>168 h!)`;
        } else if (lr.extraClockHours > 0) {
            shiftClass = 'shift-ot';
            shiftText = `+${lr.extraClockHours.toFixed(1)} h extra shift`;
        }
        headline.innerHTML = `
            <div class="headline-output">Deliverable: <strong>${lr.producedOnLineTons.toFixed(2)} t</strong> within 5/7</div>
            <div class="headline-shift ${shiftClass}">${shiftText}</div>
        `;

        // Individual product cards
        PRODUCTS.forEach(p => {
            const item = lr.products[p];
            if (!item.enabled) return;
            const card = document.getElementById(`prod_card_${lr.id}_${p}`);
            const resEl = document.getElementById(`prod_res_${lr.id}_${p}`);
            if (!card || !resEl) return;

            card.classList.remove('status-curtailed', 'status-error');
            if (item.status === 'curtailed') card.classList.add('status-curtailed');
            if (item.status === 'error') card.classList.add('status-error');

            const tags = [];
            if (Array.isArray(item.spills) && item.spills.length > 0) {
                item.spills.forEach(s => {
                    tags.push(`<span class="result-tag tag-spilled">↳ ${s.tons.toFixed(1)} t → ${escapeHtml(LINE_LABELS[s.to])}</span>`);
                });
            }
            if (item.curtailedTons > 0) {
                const tagCls = item.status === 'error' ? 'tag-error' : 'tag-curtailed';
                tags.push(`<span class="result-tag ${tagCls}">-${item.curtailedTons.toFixed(2)} t short</span>`);
            } else if (item.target > 0) {
                tags.push(`<span class="result-tag tag-ok">Full</span>`);
            }

            resEl.innerHTML = `
                <span>Home: <strong>${item.homeDeliverableTons.toFixed(2)} t</strong> (${item.homeRunHours.toFixed(1)} h)</span>
                <span>${tags.join(' ')}</span>
            `;
        });
    }

    // ---- Per-Line What-If Simulator (% Time / % Output Mix) ----
    function ensureSimState(lineId, forceReset = false) {
        const res = solvePlant(appState);
        const lr = res.lines[lineId];
        const enabledKeys = PRODUCTS.filter(p => lr.products[p].enabled);

        if (!simUiState[lineId] || forceReset) {
            simUiState[lineId] = {
                open: simUiState[lineId] ? simUiState[lineId].open : false,
                mode: 'mix',
                shares: deriveSharesFromLine(lr, 'mix'),
                locked: {},
                totalTons: lr.targetTons,
                useMaxFit: false
            };
        } else {
            // Re-sync share keys if eligibility changed
            const curKeys = Object.keys(simUiState[lineId].shares);
            const sameKeys = curKeys.length === enabledKeys.length && enabledKeys.every(k => curKeys.includes(k));
            if (!sameKeys) {
                simUiState[lineId].shares = deriveSharesFromLine(lr, simUiState[lineId].mode);
                simUiState[lineId].locked = {};
            }
        }
        return simUiState[lineId];
    }

    function getLockedKeys(st) {
        return Object.keys(st.locked || {}).filter(k => st.locked[k] && st.shares.hasOwnProperty(k));
    }

    window.toggleSimLock = function (lineId, product) {
        const st = ensureSimState(lineId);
        const enabledKeys = Object.keys(st.shares);
        if (enabledKeys.length < 2) return;

        if (!st.locked) st.locked = {};
        if (st.locked[product]) {
            st.locked[product] = false;
        } else {
            const lockedCount = getLockedKeys(st).length;
            if (lockedCount >= enabledKeys.length - 2) return;
            st.locked[product] = true;
        }
        renderSimulatorDrawer(lineId);
    };

    window.toggleLineSimulator = function (lineId) {
        const st = ensureSimState(lineId);
        st.open = !st.open;
        if (st.open) {
            // Seed from latest live plan each time the drawer opens
            const res = solvePlant(appState);
            st.shares = deriveSharesFromLine(res.lines[lineId], st.mode);
            st.locked = {};
            st.totalTons = res.lines[lineId].targetTons;
            st.useMaxFit = false;
        }
        const btn = document.getElementById(`sim_btn_${lineId}`);
        const arrow = document.getElementById(`sim_arrow_${lineId}`);
        const drawer = document.getElementById(`sim_drawer_${lineId}`);
        if (btn) btn.classList.toggle('is-open', st.open);
        if (arrow) arrow.textContent = st.open ? '▾' : '▸';
        if (drawer) drawer.classList.toggle('hidden', !st.open);
        if (st.open) renderSimulatorDrawer(lineId);
    };

    window.setSimMode = function (lineId, mode) {
        const st = ensureSimState(lineId);
        if (st.mode === mode) return;
        st.mode = mode;
        const res = solvePlant(appState);
        st.shares = deriveSharesFromLine(res.lines[lineId], mode);
        st.locked = {};
        st.totalTons = res.lines[lineId].targetTons;
        st.useMaxFit = false;
        renderSimulatorDrawer(lineId);
    };

    window.onSimTotalChange = function (lineId, value) {
        const st = ensureSimState(lineId);
        st.useMaxFit = false;
        st.totalTons = value === '' ? 0 : Math.max(0, parseFloat(value) || 0);
        const chip = document.getElementById(`sim_maxfit_${lineId}`);
        if (chip) chip.classList.remove('active');
        patchSimulatorPreview(lineId);
    };

    window.toggleSimMaxFit = function (lineId) {
        const st = ensureSimState(lineId);
        st.useMaxFit = !st.useMaxFit;
        const chip = document.getElementById(`sim_maxfit_${lineId}`);
        if (chip) chip.classList.toggle('active', st.useMaxFit);
        patchSimulatorPreview(lineId);
    };

    window.onSimSliderInput = function (lineId, product, value) {
        const st = ensureSimState(lineId);
        const lockedKeys = getLockedKeys(st);
        if (lockedKeys.includes(product)) return;

        const num = parseFloat(value);
        st.shares = rebalanceShares(st.shares, product, Number.isFinite(num) ? num : 0, lockedKeys);

        // Update slider positions in-place (including clamping the dragged slider when a lock caps it)
        Object.keys(st.shares).forEach(k => {
            const slider = document.getElementById(`sim_range_${lineId}_${k}`);
            if (slider) {
                slider.value = st.shares[k];
            }
        });
        patchSimulatorPreview(lineId);
    };

    window.applySimulatorToLine = function (lineId) {
        const st = ensureSimState(lineId);
        const sim = simulateLineShares(appState, lineId, st);
        if (sim.simError) return;

        undoSnapshot = cloneState(appState);
        document.getElementById('btn_undo_reset').classList.remove('hidden');

        Object.entries(sim.simulatedTargets).forEach(([p, tons]) => {
            appState.lines[lineId].products[p].target = tons;
        });

        st.open = false;
        renderStructure();
        recomputeAndPatch();
    };

    function renderSimulatorDrawer(lineId) {
        const drawer = document.getElementById(`sim_drawer_${lineId}`);
        if (!drawer) return;
        const st = ensureSimState(lineId);
        const enabledKeys = PRODUCTS.filter(p => appState.lines[lineId].products[p].enabled);

        const totalControlHtml = st.mode === 'mix' ? `
            <div class="sim-total-row">
                <div class="input-field">
                    <label for="sim_total_${lineId}">Total Target (t)</label>
                    <input type="number" step="1" min="0" id="sim_total_${lineId}" value="${Number(st.totalTons || 0).toFixed(1)}"
                        oninput="onSimTotalChange('${lineId}', this.value)" autocomplete="off" class="solver-input">
                </div>
                <button type="button" id="sim_maxfit_${lineId}" class="sim-chip-btn ${st.useMaxFit ? 'active' : ''}"
                    onclick="toggleSimMaxFit('${lineId}')" title="Fill exact maximum tons inside the 5/7 window with 0 h overtime">
                    Max in 5/7
                </button>
            </div>
        ` : '';

        const lockedKeys = getLockedKeys(st);
        const maxLockable = Math.max(0, enabledKeys.length - 2);

        const slidersHtml = enabledKeys.map(p => {
            const isLocked = lockedKeys.includes(p);
            const canLockMore = isLocked || lockedKeys.length < maxLockable;
            const lockBtnHtml = enabledKeys.length >= 3 ? `
                <button type="button"
                    class="sim-lock-btn ${isLocked ? 'is-locked' : ''}"
                    id="sim_lock_${lineId}_${p}"
                    ${canLockMore ? '' : 'disabled'}
                    onclick="toggleSimLock('${lineId}', '${p}')"
                    title="${isLocked ? 'Unlock this slider' : (canLockMore ? 'Lock this slider so only the others move' : 'At least 2 sliders must stay unlocked')}">
                    ${isLocked ? '🔒' : '🔓'}
                </button>
            ` : '';

            return `
                <div class="sim-slider-row ${isLocked ? 'is-locked' : ''}">
                    <div class="sim-slider-head">
                        <span class="sim-prod-label">
                            <span class="legend-dot seg-${p}"></span>
                            ${PRODUCT_LABELS[p]}
                            ${lockBtnHtml}
                        </span>
                        <span class="sim-val-readout" id="sim_lbl_${lineId}_${p}">0.0% → 0.0 t</span>
                    </div>
                    <input type="range" min="0" max="100" step="0.5" value="${st.shares[p] ?? 0}"
                        id="sim_range_${lineId}_${p}"
                        class="sim-range range-${p}"
                        ${isLocked ? 'disabled' : ''}
                        oninput="onSimSliderInput('${lineId}', '${p}', this.value)">
                </div>
            `;
        }).join('');

        drawer.innerHTML = `
            <div class="sim-mode-bar">
                <button type="button" class="sim-mode-btn ${st.mode === 'time' ? 'active' : ''}" onclick="setSimMode('${lineId}', 'time')">% of Time</button>
                <button type="button" class="sim-mode-btn ${st.mode === 'mix' ? 'active' : ''}" onclick="setSimMode('${lineId}', 'mix')">% of Output Mix</button>
            </div>
            ${totalControlHtml}
            <div class="sim-sliders-list">${slidersHtml}</div>
            <div id="sim_error_${lineId}" class="sim-error-msg hidden"></div>
            <div id="sim_compare_${lineId}" class="sim-compare-box"></div>
            <div class="sim-actions">
                <button type="button" id="sim_apply_${lineId}" class="sim-apply-btn" onclick="applySimulatorToLine('${lineId}')">Apply to ${LINE_LABELS[lineId]}</button>
                <button type="button" class="sim-cancel-btn" onclick="toggleLineSimulator('${lineId}')">Close</button>
            </div>
        `;

        patchSimulatorPreview(lineId);
    }

    function patchSimulatorPreview(lineId) {
        const st = simUiState[lineId];
        if (!st || !st.open) return;

        const sim = simulateLineShares(appState, lineId, st);
        const curLine = sim.currentResult.lines[lineId];
        const simLine = sim.simResult.lines[lineId];
        const curOpOt = sim.currentResult.plant.operatorExtraClockHours;
        const simOpOt = sim.simResult.plant.operatorExtraClockHours;

        if (st.mode === 'mix' && st.useMaxFit) {
            const totalInput = document.getElementById(`sim_total_${lineId}`);
            if (totalInput) totalInput.value = sim.maxMixTons.toFixed(1);
        }

        Object.keys(st.shares).forEach(p => {
            const lbl = document.getElementById(`sim_lbl_${lineId}_${p}`);
            const tons = sim.simulatedTargets[p] ?? 0;
            if (lbl) lbl.textContent = `${st.shares[p].toFixed(1)}% → ${tons.toFixed(1)} t`;
        });

        const errEl = document.getElementById(`sim_error_${lineId}`);
        const applyBtn = document.getElementById(`sim_apply_${lineId}`);
        if (errEl) {
            if (sim.simError) {
                errEl.textContent = sim.simError;
                errEl.classList.remove('hidden');
            } else {
                errEl.textContent = '';
                errEl.classList.add('hidden');
            }
        }
        if (applyBtn) {
            applyBtn.disabled = Boolean(sim.simError);
            applyBtn.style.opacity = sim.simError ? '0.5' : '1';
        }

        const compareEl = document.getElementById(`sim_compare_${lineId}`);
        if (!compareEl) return;

        const delDelta = simLine.producedOnLineTons - curLine.producedOnLineTons;
        const delCls = delDelta > 0.05 ? 'sim-delta-good' : (delDelta < -0.05 ? 'sim-delta-warn' : '');
        const delSign = delDelta > 0.05 ? '+' : '';

        const otDelta = simLine.extraClockHours - curLine.extraClockHours;
        const otCls = simLine.impossible ? 'sim-delta-bad' : (otDelta > 0.05 ? 'sim-delta-warn' : (otDelta < -0.05 ? 'sim-delta-good' : ''));
        const opDelta = simOpOt - curOpOt;
        const opCls = sim.simResult.plant.hasImpossibleLine ? 'sim-delta-bad' : (opDelta > 0.05 ? 'sim-delta-warn' : (opDelta < -0.05 ? 'sim-delta-good' : ''));

        compareEl.innerHTML = `
            <div class="sim-compare-row">
                <span class="sim-compare-label">Deliverable (5/7)</span>
                <span class="sim-compare-vals">${curLine.producedOnLineTons.toFixed(1)} → <span class="${delCls}">${simLine.producedOnLineTons.toFixed(1)} t (${delSign}${delDelta.toFixed(1)})</span></span>
            </div>
            <div class="sim-compare-row">
                <span class="sim-compare-label">Line Extra Shift</span>
                <span class="sim-compare-vals">${curLine.extraClockHours.toFixed(1)} → <span class="${otCls}">+${simLine.extraClockHours.toFixed(1)} h${simLine.impossible ? ' (>168!)' : ''}</span></span>
            </div>
            <div class="sim-compare-row">
                <span class="sim-compare-label">Operator OT (Plant)</span>
                <span class="sim-compare-vals">${curOpOt.toFixed(1)} → <span class="${opCls}">+${simOpOt.toFixed(1)} h</span></span>
            </div>
        `;
    }

    window.addEventListener('DOMContentLoaded', () => {
        loadInitialState();
        renderStructure();
        recomputeAndPatch();
    });
})();