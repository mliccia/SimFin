/**
 * SIMFIN — Controller applicativo principale
 * Gestisce stato, comparazione multi-fondo, selezione preset / custom, persistenza ed export.
 */

import {
  FUND_CATALOG,
  SCENARIO_COLORS,
  createScenarioFromPreset,
  createCustomScenario,
} from './funds-data.js';
import {
  DEFAULT_PROFILE,
  DEFAULT_EXIT_CONFIG,
  getIrpefRatesForRal,
  computeExitTaxRate,
  simulateFund,
  simulateTfrBenchmark,
  simulateExitOptions,
} from './engine.js';
import {
  formatEur,
  formatPct,
  renderTimelineChart,
  renderBreakdownChart,
  renderIscChart,
  renderExitCashflowChart,
} from './charts.js';

const STORAGE_KEY = 'simfin_state_v1';
const THEME_STORAGE_KEY = 'simfin_theme_v1';
const MAX_SCENARIOS = 4;
const TFR_TABLE_UID = '__tfr_benchmark__';

const state = {
  profile: { ...DEFAULT_PROFILE },
  exitConfig: { ...DEFAULT_EXIT_CONFIG },
  scenarios: [],
  chartMetric: 'netPosition', // 'netPosition' | 'totalWealth' | 'costErosion'
  selectedTableUid: null,
  selectedExitUid: null,
  expandedScenarioUid: null,
  modalTab: 'preset', // 'preset' | 'custom'
  presetSearch: '',
  presetSelectedFundId: FUND_CATALOG[0].id,
  presetSelectedCompId: FUND_CATALOG[0].compartments[0].id,
};

let lastResults = [];
let lastTfrResult = null;
let lastExitSims = [];

// --- Inizializzazione ---
function init() {
  initTheme();
  loadState();
  bindProfileControls();
  bindExitControls();
  bindGlobalActions();
  bindModalControls();
  initSectionScrollSpy();
  syncProfileInputs();
  syncExitInputs();
  renderAll();
}

// --- Scroll-Spy per Barra Navigazione Macro-Sezioni ---
function initSectionScrollSpy() {
  const navLinks = Array.from(document.querySelectorAll('.nav-pill[data-nav-target]'));
  if (!navLinks.length) return;

  const sections = navLinks
    .map((link) => document.getElementById(link.getAttribute('data-nav-target')))
    .filter(Boolean);
  if (!sections.length) return;

  let lockUntil = 0;
  let ticking = false;

  const setActive = (id) => {
    navLinks.forEach((link) => {
      link.classList.toggle('is-active', link.getAttribute('data-nav-target') === id);
    });
  };

  const computeActiveSection = () => {
    if (Date.now() < lockUntil) return;

    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    const viewportH = window.innerHeight || document.documentElement.clientHeight || 800;
    const docH = document.documentElement.scrollHeight;

    // A fondo pagina attiva sempre l'ultima macro-sezione (04 Dettaglio Annuale)
    if (scrollTop + viewportH >= docH - 24) {
      setActive(sections[sections.length - 1].id);
      return;
    }

    // Linea di attivazione sotto topbar + eventuale barra sticky
    const navBar = document.querySelector('.section-nav');
    const navRect = navBar ? navBar.getBoundingClientRect() : null;
    const isSticky = navBar && getComputedStyle(navBar).position === 'sticky';
    const activationLine = isSticky && navRect ? Math.max(150, navRect.bottom + 24) : 110;

    let activeId = sections[0].id;
    for (const sec of sections) {
      const top = sec.getBoundingClientRect().top;
      if (top <= activationLine) {
        activeId = sec.id;
      } else {
        break;
      }
    }
    setActive(activeId);
  };

  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(() => {
      ticking = false;
      computeActiveSection();
    });
  };

  navLinks.forEach((link) => {
    link.addEventListener('click', () => {
      const targetId = link.getAttribute('data-nav-target');
      lockUntil = Date.now() + 700;
      setActive(targetId);
    });
  });

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  computeActiveSection();
}

// --- Tema Chiaro / Scuro ---
function initTheme() {
  let theme = 'light';
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') {
      theme = saved;
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      theme = 'dark';
    }
  } catch {
    theme = 'light';
  }
  applyTheme(theme, false);
}

function applyTheme(theme, persist = true) {
  document.documentElement.setAttribute('data-theme', theme);
  const iconEl = document.getElementById('themeToggleIcon');
  const labelEl = document.getElementById('themeToggleLabel');
  if (iconEl) iconEl.textContent = theme === 'dark' ? '☀' : '☾';
  if (labelEl) labelEl.textContent = theme === 'dark' ? 'Chiaro' : 'Scuro';
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignora se storage bloccato
    }
  }
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(current === 'dark' ? 'light' : 'dark', true);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.profile && Array.isArray(parsed.scenarios) && parsed.scenarios.length > 0) {
        state.profile = { ...DEFAULT_PROFILE, ...parsed.profile };
        state.exitConfig = { ...DEFAULT_EXIT_CONFIG, ...(parsed.exitConfig || {}) };
        state.scenarios = parsed.scenarios.slice(0, MAX_SCENARIOS);
        state.selectedTableUid = state.scenarios[0].uid;
        state.selectedExitUid = state.scenarios[0].uid;
        return;
      }
    }
  } catch (err) {
    console.warn('Impossibile leggere lo stato salvato, caricamento valori predefiniti.', err);
  }
  resetToDefaults(false);
}

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        profile: state.profile,
        exitConfig: state.exitConfig,
        scenarios: state.scenarios,
      })
    );
  } catch (err) {
    console.warn('Salvataggio locale non disponibile:', err);
  }
}

function resetToDefaults(shouldRender = true) {
  state.profile = { ...DEFAULT_PROFILE };
  state.exitConfig = { ...DEFAULT_EXIT_CONFIG };
  state.scenarios = [
    createScenarioFromPreset('cometa', 'crescita', 0),
    createScenarioFromPreset('fpa_media', 'azionario', 1),
  ];
  state.selectedTableUid = state.scenarios[0].uid;
  state.selectedExitUid = state.scenarios[0].uid;
  state.expandedScenarioUid = state.scenarios[0].uid;
  saveState();
  if (shouldRender) {
    syncProfileInputs();
    syncExitInputs();
    renderAll();
  }
}

// --- Binding Controlli Profilo Lavoratore ---
function bindProfileControls() {
  const bindRangePair = (rangeId, numId, key, parseFn = Number) => {
    const rangeEl = document.getElementById(rangeId);
    const numEl = document.getElementById(numId);
    if (!rangeEl || !numEl) return;

    const onUpdate = (val) => {
      const parsed = parseFn(val);
      if (Number.isNaN(parsed)) return;
      state.profile[key] = parsed;
      rangeEl.value = parsed;
      numEl.value = parsed;
      saveState();
      renderAll();
    };

    rangeEl.addEventListener('input', (e) => onUpdate(e.target.value));
    numEl.addEventListener('input', (e) => onUpdate(e.target.value));
  };

  bindRangePair('ralRange', 'ralInput', 'ral', (v) => Math.max(0, Number(v)));
  bindRangePair('yearsRange', 'yearsInput', 'years', (v) => Math.max(1, Math.min(50, Number(v))));
  bindRangePair('inflationRange', 'inflationInput', 'inflation', (v) => Math.max(0, Math.min(12, Number(v))));

  const bindSimpleNumber = (id, key, min = 0, max = 1e9) => {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      if (Number.isNaN(val)) return;
      state.profile[key] = Math.min(max, Math.max(min, val));
      saveState();
      renderAll();
    });
  };

  bindSimpleNumber('priorSeniorityInput', 'priorSeniority', 0, 45);
  bindSimpleNumber('initialCapitalInput', 'initialCapital', 0, 5_000_000);
  bindSimpleNumber('salaryGrowthInput', 'salaryGrowth', -5, 15);
  bindSimpleNumber('deductibilityCapInput', 'deductibilityCap', 0, 20000);
  bindSimpleNumber('manualIrpefInput', 'manualIrpefRate', 0, 60);

  // Modalità IRPEF
  const irpefModeEl = document.getElementById('irpefModeSelect');
  irpefModeEl?.addEventListener('change', (e) => {
    state.profile.irpefMode = e.target.value;
    syncProfileInputs();
    saveState();
    renderAll();
  });

  // Preset rapidi plafond deducibilità
  document.querySelectorAll('[data-cap-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.getAttribute('data-cap-preset'));
      state.profile.deductibilityCap = val;
      document.getElementById('deductibilityCapInput').value = val;
      saveState();
      renderAll();
    });
  });

  // Toggle booleani
  const bindToggle = (id, key) => {
    const el = document.getElementById(id);
    el?.addEventListener('change', (e) => {
      state.profile[key] = e.target.checked;
      saveState();
      renderAll();
    });
  };

  bindToggle('showRealToggle', 'showRealValues');
  bindToggle('reinvestTaxToggle', 'reinvestTaxSaving');
  bindToggle('showTfrToggle', 'includeTfrBenchmark');
}

function syncProfileInputs() {
  const p = state.profile;
  setVal('ralRange', p.ral);
  setVal('ralInput', p.ral);
  setVal('yearsRange', p.years);
  setVal('yearsInput', p.years);
  setVal('inflationRange', p.inflation);
  setVal('inflationInput', p.inflation);
  setVal('priorSeniorityInput', p.priorSeniority);
  setVal('initialCapitalInput', p.initialCapital);
  setVal('salaryGrowthInput', p.salaryGrowth);
  setVal('deductibilityCapInput', p.deductibilityCap);
  setVal('irpefModeSelect', p.irpefMode);
  setVal('manualIrpefInput', p.manualIrpefRate);

  const manualBox = document.getElementById('manualIrpefWrap');
  if (manualBox) manualBox.hidden = p.irpefMode !== 'manual';

  setChecked('showRealToggle', p.showRealValues);
  setChecked('reinvestTaxToggle', p.reinvestTaxSaving);
  setChecked('showTfrToggle', p.includeTfrBenchmark);
}

// --- Binding Controlli Modalità di Uscita ---
function bindExitControls() {
  const bindNum = (id, key, min, max) => {
    const el = document.getElementById(id);
    el?.addEventListener('input', (e) => {
      const n = Number(e.target.value);
      if (Number.isNaN(n)) return;
      state.exitConfig[key] = Math.min(max, Math.max(min, n));
      saveState();
      renderExitSection();
    });
  };

  bindNum('exitRetirementAgeInput', 'retirementAge', 57, 75);
  bindNum('exitLifeHorizonInput', 'lifeExpectancyYears', 5, 35);
  bindNum('exitDefiniteYearsInput', 'definiteYears', 5, 30);
  bindNum('exitRitaYearsInput', 'ritaYears', 1, 10);
  bindNum('exitRitaShareInput', 'ritaSharePct', 10, 100);
  bindNum('exitPrudentReturnInput', 'prudentReturnPct', 0, 6);

  document.getElementById('exitAnnuityTypeSelect')?.addEventListener('change', (e) => {
    state.exitConfig.annuityType = e.target.value;
    syncExitInputs();
    saveState();
    renderExitSection();
  });

  document.getElementById('exitRitaFreqSelect')?.addEventListener('change', (e) => {
    state.exitConfig.ritaFrequency = e.target.value;
    saveState();
    renderExitSection();
  });

  document.getElementById('exitScenarioSelect')?.addEventListener('change', (e) => {
    state.selectedExitUid = e.target.value;
    renderExitSection();
  });
}

function syncExitInputs() {
  const c = state.exitConfig;
  setVal('exitAnnuityTypeSelect', c.annuityType);
  setVal('exitRetirementAgeInput', c.retirementAge);
  setVal('exitLifeHorizonInput', c.lifeExpectancyYears);
  setVal('exitDefiniteYearsInput', c.definiteYears);
  setVal('exitRitaYearsInput', c.ritaYears);
  setVal('exitRitaShareInput', c.ritaSharePct);
  setVal('exitRitaFreqSelect', c.ritaFrequency);
  setVal('exitPrudentReturnInput', c.prudentReturnPct);

  const isDefinite = c.annuityType === 'definita';
  const defWrap = document.getElementById('exitDefiniteYearsWrap');
  const lifeWrap = document.getElementById('exitLifeHorizonWrap');
  if (defWrap) defWrap.hidden = !isDefinite;
  if (lifeWrap) lifeWrap.hidden = isDefinite;
}

// --- Binding Azioni Globali ---
function bindGlobalActions() {
  document.getElementById('themeToggleBtn')?.addEventListener('click', toggleTheme);
  document.getElementById('addFundBtn')?.addEventListener('click', () => openModal('preset'));
  document.getElementById('addCustomFundBtn')?.addEventListener('click', () => openModal('custom'));
  document.getElementById('resetDefaultsBtn')?.addEventListener('click', () => {
    resetToDefaults(true);
    showToast('Configurazione predefinita ripristinata.');
  });

  // Selettore metrica grafico evoluzione
  document.querySelectorAll('[data-chart-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartMetric = btn.getAttribute('data-chart-metric');
      document.querySelectorAll('[data-chart-metric]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      renderChartsOnly();
    });
  });

  // Selettore scenario tabella annuale
  document.getElementById('tableScenarioSelect')?.addEventListener('change', (e) => {
    state.selectedTableUid = e.target.value;
    renderAnnualTable();
  });

  // Export CSV
  document.getElementById('exportCsvBtn')?.addEventListener('click', exportCurrentTableCsv);

  // Export / Import JSON
  document.getElementById('exportJsonBtn')?.addEventListener('click', exportStateJson);
  const importInput = document.getElementById('importJsonInput');
  document.getElementById('importJsonBtn')?.addEventListener('click', () => importInput?.click());
  importInput?.addEventListener('change', handleImportJson);
}

// --- Modale Aggiungi Fondo (Preset & Personalizzato) ---
function bindModalControls() {
  const modal = document.getElementById('fundModal');
  if (!modal) return;

  modal.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', closeModal);
  });

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) closeModal();
  });

  // Tab switch
  modal.querySelectorAll('[data-modal-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.modalTab = btn.getAttribute('data-modal-tab');
      syncModalTabs();
    });
  });

  // Ricerca nel catalogo
  document.getElementById('presetSearchInput')?.addEventListener('input', (e) => {
    state.presetSearch = e.target.value.trim().toLowerCase();
    renderPresetCatalogList();
  });

  // Conferma aggiunta da preset
  document.getElementById('confirmPresetAddBtn')?.addEventListener('click', () => {
    if (state.scenarios.length >= MAX_SCENARIOS) {
      showToast(`Massimo ${MAX_SCENARIOS} fondi confrontabili contemporaneamente.`);
      return;
    }
    const slot = nextColorSlot();
    const sc = createScenarioFromPreset(state.presetSelectedFundId, state.presetSelectedCompId, slot);
    state.scenarios.push(sc);
    state.expandedScenarioUid = sc.uid;
    state.selectedTableUid = sc.uid;
    saveState();
    closeModal();
    renderAll();
    showToast(`Aggiunto "${sc.name}" al confronto.`);
  });

  // Conferma creazione fondo personalizzato
  document.getElementById('customFundForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.scenarios.length >= MAX_SCENARIOS) {
      showToast(`Massimo ${MAX_SCENARIOS} fondi confrontabili contemporaneamente.`);
      return;
    }
    const fd = new FormData(e.target);
    const slot = nextColorSlot();
    const sc = createCustomScenario(slot, {
      name: String(fd.get('name') || '').trim() || `Fondo Personalizzato ${state.scenarios.length + 1}`,
      entryFee: Number(fd.get('entryFee')) || 0,
      annualFixedFee: Number(fd.get('annualFixedFee')) || 0,
      annualFixedFeePctRal: Number(fd.get('annualFixedFeePctRal')) || 0,
      contributionLoadPct: Number(fd.get('contributionLoadPct')) || 0,
      terPct: Number(fd.get('terPct')) || 0,
      expectedReturnPct: Number(fd.get('expectedReturnPct')) || 0,
      govBondSharePct: Number(fd.get('govBondSharePct')) || 0,
      workerContribType: String(fd.get('workerContribType') || 'pct'),
      workerContribValue: Number(fd.get('workerContribValue')) || 0,
      employerContribType: String(fd.get('employerContribType') || 'pct'),
      employerContribValue: Number(fd.get('employerContribValue')) || 0,
      transferTfr: fd.get('transferTfr') === 'on',
    });
    state.scenarios.push(sc);
    state.expandedScenarioUid = sc.uid;
    state.selectedTableUid = sc.uid;
    saveState();
    closeModal();
    renderAll();
    showToast(`Creato fondo personalizzato "${sc.name}".`);
  });
}

function openModal(tab = 'preset') {
  if (state.scenarios.length >= MAX_SCENARIOS) {
    showToast(`Hai già raggiunto il limite di ${MAX_SCENARIOS} scenari. Rimuovine uno per aggiungerne un altro.`);
    return;
  }
  state.modalTab = tab;
  const modal = document.getElementById('fundModal');
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  syncModalTabs();
  renderPresetCatalogList();
  renderPresetCompartments();
}

function closeModal() {
  const modal = document.getElementById('fundModal');
  modal.hidden = true;
  document.body.style.overflow = '';
}

function syncModalTabs() {
  document.querySelectorAll('[data-modal-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-modal-tab') === state.modalTab);
  });
  document.getElementById('modalPresetPane').hidden = state.modalTab !== 'preset';
  document.getElementById('modalCustomPane').hidden = state.modalTab !== 'custom';
}

function renderPresetCatalogList() {
  const listEl = document.getElementById('presetFundList');
  if (!listEl) return;
  const q = state.presetSearch;
  const filtered = FUND_CATALOG.filter(
    (f) =>
      !q ||
      f.name.toLowerCase().includes(q) ||
      f.sector.toLowerCase().includes(q) ||
      f.type.toLowerCase().includes(q)
  );

  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-inline">Nessun fondo trovato. Prova a creare un fondo personalizzato.</div>';
    return;
  }

  if (!filtered.some((f) => f.id === state.presetSelectedFundId)) {
    state.presetSelectedFundId = filtered[0].id;
    state.presetSelectedCompId = filtered[0].compartments[0].id;
    renderPresetCompartments();
  }

  listEl.innerHTML = filtered
    .map(
      (f) => `
      <button type="button" class="preset-fund-item ${f.id === state.presetSelectedFundId ? 'is-selected' : ''}" data-fund-id="${f.id}">
        <div class="preset-fund-top">
          <strong>${escapeHtml(f.name)}</strong>
          <span class="badge badge-${f.type.toLowerCase()}">${escapeHtml(f.type)}</span>
        </div>
        <div class="preset-fund-sector">${escapeHtml(f.sector)}</div>
      </button>`
    )
    .join('');

  listEl.querySelectorAll('[data-fund-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-fund-id');
      const found = FUND_CATALOG.find((f) => f.id === id);
      if (!found) return;
      state.presetSelectedFundId = found.id;
      state.presetSelectedCompId = found.compartments[0].id;
      renderPresetCatalogList();
      renderPresetCompartments();
    });
  });
}

function renderPresetCompartments() {
  const detailEl = document.getElementById('presetFundDetail');
  if (!detailEl) return;
  const fund = FUND_CATALOG.find((f) => f.id === state.presetSelectedFundId) || FUND_CATALOG[0];
  const comp = fund.compartments.find((c) => c.id === state.presetSelectedCompId) || fund.compartments[0];

  const fixedDesc =
    fund.annualFixedFeePctRal > 0
      ? `${formatPct(fund.annualFixedFeePctRal, 2)} RAL`
      : `${formatEur(fund.annualFixedFee)}/anno`;

  detailEl.innerHTML = `
    <div class="preset-detail-head">
      <h4>${escapeHtml(fund.name)}</h4>
      <p>${escapeHtml(fund.sector)}</p>
      <p class="preset-note">${escapeHtml(fund.notes)}</p>
    </div>

    <div class="preset-meta-grid">
      <div class="meta-pill"><span>Adesione</span><strong>${fund.entryFee.toFixed(2).replace('.', ',')} €</strong></div>
      <div class="meta-pill"><span>Quota fissa</span><strong>${fixedDesc}</strong></div>
      <div class="meta-pill"><span>Caricamento</span><strong>${formatPct(fund.contributionLoadPct, 1)}</strong></div>
      <div class="meta-pill"><span>Contrib. base</span><strong>Lav ${formatPct(fund.defaultWorkerPct, 2)} · Dat ${formatPct(fund.defaultEmployerPct, 2)}</strong></div>
    </div>

    <div class="comp-label">Seleziona comparto:</div>
    <div class="comp-list">
      ${fund.compartments
        .map(
          (c) => `
        <button type="button" class="comp-card ${c.id === comp.id ? 'is-selected' : ''}" data-comp-id="${c.id}">
          <div class="comp-card-top">
            <strong>${escapeHtml(c.name)}</strong>
            <span class="risk-pill">${escapeHtml(c.riskLevel)}</span>
          </div>
          <div class="comp-card-metrics">
            <span>TER: <strong>${formatPct(c.terPct, 2)}</strong></span>
            <span>Rend. atteso: <strong>${formatPct(c.expectedReturnPct, 1)}</strong></span>
            <span>Titoli Stato: <strong>${c.govBondSharePct}%</strong></span>
          </div>
        </button>`
        )
        .join('')}
    </div>
  `;

  detailEl.querySelectorAll('[data-comp-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.presetSelectedCompId = btn.getAttribute('data-comp-id');
      renderPresetCompartments();
    });
  });
}

// --- Rendering Principale ---
function renderAll() {
  // Ricalcolo completo
  lastResults = state.scenarios.map((sc) => simulateFund(sc, state.profile));
  lastTfrResult = simulateTfrBenchmark(state.profile);

  if (
    state.selectedTableUid !== TFR_TABLE_UID &&
    !state.scenarios.some((s) => s.uid === state.selectedTableUid)
  ) {
    state.selectedTableUid = state.scenarios[0]?.uid || TFR_TABLE_UID;
  }

  if (!state.scenarios.some((s) => s.uid === state.selectedExitUid)) {
    state.selectedExitUid = state.scenarios[0]?.uid || null;
  }

  renderFiscalSummaryBanner();
  renderScenarioCards();
  renderKpiCards();
  renderComparisonMatrix();
  renderChartsOnly();
  renderExitSection();
  renderAnnualTable();

  const addBtn = document.getElementById('addFundBtn');
  const addCustomBtn = document.getElementById('addCustomFundBtn');
  const atMax = state.scenarios.length >= MAX_SCENARIOS;
  if (addBtn) addBtn.disabled = atMax;
  if (addCustomBtn) addCustomBtn.disabled = atMax;
}

function renderFiscalSummaryBanner() {
  const p = state.profile;
  const irpef = getIrpefRatesForRal(p.ral);
  const effectiveMarginal = p.irpefMode === 'manual' ? p.manualIrpefRate : irpef.marginal * 100;
  const totalSeniority = p.years + p.priorSeniority;
  const exitRate = computeExitTaxRate(totalSeniority) * 100;
  const tfrReval = (0.015 + 0.75 * (p.inflation / 100)) * 100;

  setText('irpefSummaryBadge', `Marginale ${formatPct(effectiveMarginal, 0)} · Media ${formatPct(irpef.average * 100, 1)}`);
  setText('exitTaxSummaryBadge', `${formatPct(exitRate, 1)} (${totalSeniority} anni anzianità)`);
  setText('tfrRateSummaryBadge', `${formatPct(tfrReval, 2)} lordo (${formatPct(tfrReval * 0.83, 2)} netto)`);
}

function renderScenarioCards() {
  const host = document.getElementById('scenarioCardsContainer');
  if (!host) return;

  const counterEl = document.getElementById('scenarioCountBadge');
  if (counterEl) counterEl.textContent = `${state.scenarios.length} / ${MAX_SCENARIOS}`;

  host.innerHTML = state.scenarios
    .map((sc, idx) => {
      const res = lastResults[idx];
      const isExpanded = state.expandedScenarioUid === sc.uid;
      const netVal = state.profile.showRealValues ? res.summary.realNetPosition : res.summary.netPosition;
      const catalogOptions = FUND_CATALOG.map(
        (f) => `<option value="${f.id}" ${sc.catalogId === f.id ? 'selected' : ''}>${escapeHtml(f.name)} (${f.type})</option>`
      ).join('');
      const currentCatalog = FUND_CATALOG.find((f) => f.id === sc.catalogId);
      const compOptions = currentCatalog
        ? currentCatalog.compartments
            .map(
              (c) => `<option value="${c.id}" ${sc.compartmentId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
            )
            .join('')
        : '';

      return `
      <article class="scenario-card ${isExpanded ? 'is-expanded' : ''}" data-uid="${sc.uid}" style="--sc-color:${sc.color}">
        <div class="scenario-card-head">
          <div class="scenario-title-wrap">
            <span class="scenario-dot" style="background:${sc.color}"></span>
            <div>
              <div class="scenario-name-row">
                <h3 class="scenario-name">${escapeHtml(sc.name)}</h3>
                <span class="badge badge-${sc.fundType.toLowerCase()}">${escapeHtml(sc.fundType)}</span>
              </div>
              <div class="scenario-quick-meta">
                <span>TER <strong>${formatPct(sc.terPct, 2)}</strong></span>
                <span>Rend. <strong>${formatPct(sc.expectedReturnPct, 1)}</strong></span>
                <span>ISC 10a <strong>${formatPct(res.isc[10], 2)}</strong></span>
                <span>Netto: <strong>${formatEur(netVal)}</strong></span>
              </div>
            </div>
          </div>
          <div class="scenario-actions">
            <button type="button" class="btn-icon" data-action="toggle" title="${isExpanded ? 'Comprimi' : 'Modifica parametri'}">
              ${isExpanded ? 'Chiudi' : 'Modifica'}
            </button>
            <button type="button" class="btn-icon" data-action="duplicate" title="Duplica scenario" ${state.scenarios.length >= MAX_SCENARIOS ? 'disabled' : ''}>
              Duplica
            </button>
            <button type="button" class="btn-icon btn-danger" data-action="remove" title="Rimuovi scenario" ${state.scenarios.length <= 1 ? 'disabled' : ''}>
              ✕
            </button>
          </div>
        </div>

        <div class="scenario-editor" ${isExpanded ? '' : 'hidden'}>
          <div class="editor-grid">
            <label class="field">
              <span>Nome scenario</span>
              <input type="text" data-field="name" value="${escapeHtml(sc.name)}" maxlength="60" />
            </label>

            <label class="field">
              <span>Carica preset rapido</span>
              <select data-action="switch-preset">
                <option value="custom" ${sc.isCustom ? 'selected' : ''}>Modalità Personalizzata</option>
                ${catalogOptions}
              </select>
            </label>

            ${
              currentCatalog
                ? `<label class="field">
                    <span>Comparto del fondo</span>
                    <select data-action="switch-compartment">${compOptions}</select>
                  </label>`
                : ''
            }
          </div>

          <div class="editor-section-title">Costi del fondo</div>
          <div class="editor-grid editor-grid-4">
            <label class="field">
              <span>Costo una tantum (€)</span>
              <input type="number" step="0.5" min="0" max="5000" data-field="entryFee" value="${sc.entryFee}" />
            </label>
            <label class="field">
              <span>Costo fisso annuo (€/a)</span>
              <input type="number" step="1" min="0" max="2000" data-field="annualFixedFee" value="${sc.annualFixedFee}" />
            </label>
            <label class="field">
              <span>Quota fissa (% RAL)</span>
              <input type="number" step="0.01" min="0" max="5" data-field="annualFixedFeePctRal" value="${sc.annualFixedFeePctRal}" />
            </label>
            <label class="field">
              <span>Caricamento versam. (%)</span>
              <input type="number" step="0.1" min="0" max="15" data-field="contributionLoadPct" value="${sc.contributionLoadPct}" />
            </label>
            <label class="field">
              <span>Costo variabile TER (%/a)</span>
              <input type="number" step="0.01" min="0" max="6" data-field="terPct" value="${sc.terPct}" />
            </label>
            <label class="field">
              <span>Rendimento atteso lordo (%)</span>
              <input type="number" step="0.1" min="-5" max="15" data-field="expectedReturnPct" value="${sc.expectedReturnPct}" />
            </label>
            <label class="field">
              <span>Quota Titoli di Stato (%)</span>
              <input type="number" step="5" min="0" max="100" data-field="govBondSharePct" value="${sc.govBondSharePct}" />
            </label>
            <div class="field field-readonly">
              <span>Tassa rendimenti effettiva</span>
              <div class="readonly-val">${formatPct(res.yieldTaxRate * 100, 2)}</div>
            </div>
          </div>

          <div class="editor-section-title">Contribuzione e TFR</div>
          <div class="editor-grid editor-grid-3">
            <div class="field">
              <span>Contributo lavoratore</span>
              <div class="input-combo">
                <input type="number" step="0.1" min="0" max="100000" data-field="workerContribValue" value="${sc.workerContribValue}" />
                <select data-field="workerContribType">
                  <option value="pct" ${sc.workerContribType === 'pct' ? 'selected' : ''}>% RAL</option>
                  <option value="eur" ${sc.workerContribType === 'eur' ? 'selected' : ''}>€/anno</option>
                </select>
              </div>
            </div>

            <div class="field">
              <span>Contributo datore di lavoro</span>
              <div class="input-combo">
                <input type="number" step="0.1" min="0" max="100000" data-field="employerContribValue" value="${sc.employerContribValue}" />
                <select data-field="employerContribType">
                  <option value="pct" ${sc.employerContribType === 'pct' ? 'selected' : ''}>% RAL</option>
                  <option value="eur" ${sc.employerContribType === 'eur' ? 'selected' : ''}>€/anno</option>
                </select>
              </div>
            </div>

            <label class="field field-checkbox-inline">
              <input type="checkbox" data-field="transferTfr" ${sc.transferTfr ? 'checked' : ''} />
              <span>Conferisci TFR (6,91% RAL)</span>
            </label>
          </div>

          <div class="editor-footnote">
            Versamento 1° anno: <strong>${formatEur(res.summary.annualFirstYearFlow)}</strong> ·
            Risparmio IRPEF 1° anno: <strong>${formatEur(res.summary.annualFirstYearTaxSaving)}</strong> ·
            Plafond deducibile residuo: <strong>${formatEur(res.summary.annualFirstYearDeductibleUnused)}</strong>
          </div>
        </div>
      </article>`;
    })
    .join('');

  // Event listeners per ogni card
  host.querySelectorAll('.scenario-card').forEach((card) => {
    const uid = card.getAttribute('data-uid');
    const sc = state.scenarios.find((s) => s.uid === uid);
    if (!sc) return;

    card.querySelector('[data-action="toggle"]')?.addEventListener('click', () => {
      state.expandedScenarioUid = state.expandedScenarioUid === uid ? null : uid;
      renderScenarioCards();
    });

    card.querySelector('[data-action="duplicate"]')?.addEventListener('click', () => {
      if (state.scenarios.length >= MAX_SCENARIOS) return;
      const clone = {
        ...sc,
        uid: `sc_dup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `${sc.name} (copia)`,
        color: SCENARIO_COLORS[nextColorSlot() % SCENARIO_COLORS.length],
      };
      state.scenarios.push(clone);
      state.expandedScenarioUid = clone.uid;
      saveState();
      renderAll();
    });

    card.querySelector('[data-action="remove"]')?.addEventListener('click', () => {
      if (state.scenarios.length <= 1) return;
      state.scenarios = state.scenarios.filter((s) => s.uid !== uid);
      if (state.expandedScenarioUid === uid) state.expandedScenarioUid = state.scenarios[0]?.uid || null;
      saveState();
      renderAll();
    });

    card.querySelector('[data-action="switch-preset"]')?.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === 'custom') {
        sc.isCustom = true;
        sc.catalogId = 'custom';
        sc.compartmentId = 'custom';
        sc.fundType = 'Personalizzato';
      } else {
        const fresh = createScenarioFromPreset(val, null, 0);
        Object.assign(sc, {
          ...fresh,
          uid: sc.uid,
          color: sc.color,
        });
      }
      saveState();
      renderAll();
    });

    card.querySelector('[data-action="switch-compartment"]')?.addEventListener('change', (e) => {
      const fund = FUND_CATALOG.find((f) => f.id === sc.catalogId);
      const comp = fund?.compartments.find((c) => c.id === e.target.value);
      if (!fund || !comp) return;
      sc.compartmentId = comp.id;
      sc.name = `${fund.name} — ${comp.name.split(' (')[0]}`;
      sc.terPct = comp.terPct;
      sc.expectedReturnPct = comp.expectedReturnPct;
      sc.govBondSharePct = comp.govBondSharePct;
      saveState();
      renderAll();
    });

    // Campi editabili
    card.querySelectorAll('[data-field]').forEach((input) => {
      const field = input.getAttribute('data-field');
      const evt = input.type === 'checkbox' || input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(evt, () => {
        if (input.type === 'checkbox') {
          sc[field] = input.checked;
        } else if (input.type === 'number') {
          const n = Number(input.value);
          if (Number.isNaN(n)) return;
          sc[field] = n;
        } else {
          sc[field] = input.value;
        }
        saveState();
        // Aggiorna calcoli e grafici senza distruggere il focus dell'input attivo
        updateDerivedViewsWithoutCardRebuild(card, sc);
      });
    });
  });
}

function updateDerivedViewsWithoutCardRebuild(activeCard, sc) {
  lastResults = state.scenarios.map((s) => simulateFund(s, state.profile));
  lastTfrResult = simulateTfrBenchmark(state.profile);

  const idx = state.scenarios.findIndex((s) => s.uid === sc.uid);
  const res = lastResults[idx];
  if (res && activeCard) {
    const netVal = state.profile.showRealValues ? res.summary.realNetPosition : res.summary.netPosition;
    const nameEl = activeCard.querySelector('.scenario-name');
    if (nameEl) nameEl.textContent = sc.name;

    const quickMeta = activeCard.querySelector('.scenario-quick-meta');
    if (quickMeta) {
      quickMeta.innerHTML = `
        <span>TER <strong>${formatPct(sc.terPct, 2)}</strong></span>
        <span>Rend. <strong>${formatPct(sc.expectedReturnPct, 1)}</strong></span>
        <span>ISC 10a <strong>${formatPct(res.isc[10], 2)}</strong></span>
        <span>Netto: <strong>${formatEur(netVal)}</strong></span>
      `;
    }
    const ro = activeCard.querySelector('.readonly-val');
    if (ro) ro.textContent = formatPct(res.yieldTaxRate * 100, 2);

    const fn = activeCard.querySelector('.editor-footnote');
    if (fn) {
      fn.innerHTML = `
        Versamento 1° anno: <strong>${formatEur(res.summary.annualFirstYearFlow)}</strong> ·
        Risparmio IRPEF 1° anno: <strong>${formatEur(res.summary.annualFirstYearTaxSaving)}</strong> ·
        Plafond deducibile residuo: <strong>${formatEur(res.summary.annualFirstYearDeductibleUnused)}</strong>
      `;
    }
  }

  renderKpiCards();
  renderComparisonMatrix();
  renderChartsOnly();
  renderExitSection();
  renderAnnualTable();
}

function renderKpiCards() {
  const host = document.getElementById('kpiGrid');
  if (!host || !lastResults.length) return;

  const isReal = state.profile.showRealValues;
  const valModeLabel = isReal ? 'valore reale (oggi)' : 'valore nominale';

  const sortedByTotal = [...lastResults].sort((a, b) => {
    const va = isReal ? a.summary.realTotalWealth : a.summary.totalWealthWithTaxSaving;
    const vb = isReal ? b.summary.realTotalWealth : b.summary.totalWealthWithTaxSaving;
    return vb - va;
  });

  const best = sortedByTotal[0];
  const worst = sortedByTotal[sortedByTotal.length - 1];
  const bestNet = isReal ? best.summary.realNetPosition : best.summary.netPosition;
  const bestTotal = isReal ? best.summary.realTotalWealth : best.summary.totalWealthWithTaxSaving;
  const tfrNet = isReal ? lastTfrResult.summary.realNetPosition : lastTfrResult.summary.netPosition;
  const deltaVsTfr = bestTotal - tfrNet;
  const deltaVsWorst =
    sortedByTotal.length > 1
      ? bestTotal - (isReal ? worst.summary.realTotalWealth : worst.summary.totalWealthWithTaxSaving)
      : 0;

  const lowestCost = [...lastResults].sort((a, b) => a.summary.totalCostErosion - b.summary.totalCostErosion)[0];
  const annuity = isReal ? best.summary.estimatedRealMonthlyAnnuity : best.summary.estimatedMonthlyAnnuity;

  host.innerHTML = `
    <div class="kpi-card kpi-primary">
      <div class="kpi-label">Miglior scenario (${valModeLabel})</div>
      <div class="kpi-value">${formatEur(bestTotal)}</div>
      <div class="kpi-sub">
        <span class="kpi-dot" style="background:${best.fund.color}"></span>
        <strong>${escapeHtml(best.fund.name)}</strong> · Montante netto: ${formatEur(bestNet)}
      </div>
    </div>

    <div class="kpi-card">
      <div class="kpi-label">Vantaggio rispetto a TFR in Azienda</div>
      <div class="kpi-value ${deltaVsTfr >= 0 ? 'text-pos' : 'text-neg'}">${deltaVsTfr >= 0 ? '+' : ''}${formatEur(deltaVsTfr)}</div>
      <div class="kpi-sub">TFR netto stimato: ${formatEur(tfrNet)} (tass. sep. ${formatPct(lastTfrResult.summary.exitTaxRate * 100, 1)})</div>
    </div>

    <div class="kpi-card">
      <div class="kpi-label">Risparmio fiscale IRPEF cumulato</div>
      <div class="kpi-value text-accent">${formatEur(best.summary.taxBenefitValue)}</div>
      <div class="kpi-sub">
        ${state.profile.reinvestTaxSaving ? 'Include reinvestimento del risparmio fiscale' : `Tassazione finale fondo: ${formatPct(best.summary.exitTaxRate * 100, 1)}`}
      </div>
    </div>

    <div class="kpi-card">
      <div class="kpi-label">${sortedByTotal.length > 1 ? 'Differenza Migliore vs Peggiore' : 'Rendita mensile indicativa'}</div>
      <div class="kpi-value">${sortedByTotal.length > 1 ? `+${formatEur(deltaVsWorst)}` : `${formatEur(annuity)}/mese`}</div>
      <div class="kpi-sub">
        ${
          sortedByTotal.length > 1
            ? `Minore erosione costi: ${escapeHtml(lowestCost.fund.name)} (−${formatEur(lowestCost.summary.totalCostErosion)})`
            : 'Stima indicativa a 67 anni (coeff. 4,5%/anno)'
        }
      </div>
    </div>
  `;
}

function renderComparisonMatrix() {
  const tbody = document.getElementById('comparisonTableBody');
  if (!tbody) return;

  const isReal = state.profile.showRealValues;
  const bestUid = [...lastResults].sort((a, b) => {
    const va = isReal ? a.summary.realTotalWealth : a.summary.totalWealthWithTaxSaving;
    const vb = isReal ? b.summary.realTotalWealth : b.summary.totalWealthWithTaxSaving;
    return vb - va;
  })[0]?.fund.uid;

  let html = lastResults
    .map((res) => {
      const s = res.summary;
      const net = isReal ? s.realNetPosition : s.netPosition;
      const total = isReal ? s.realTotalWealth : s.totalWealthWithTaxSaving;
      const annuity = isReal ? s.estimatedRealMonthlyAnnuity : s.estimatedMonthlyAnnuity;
      const isWinner = res.fund.uid === bestUid && lastResults.length > 1;

      return `
      <tr class="${isWinner ? 'row-winner' : ''}">
        <td>
          <div class="cell-fund">
            <span class="scenario-dot" style="background:${res.fund.color}"></span>
            <div>
              <strong>${escapeHtml(res.fund.name)}</strong>
              ${isWinner ? '<span class="winner-pill">Migliore</span>' : ''}
              <div class="cell-sub">TER ${formatPct(res.fund.terPct, 2)} · Rend. ${formatPct(res.fund.expectedReturnPct, 1)}</div>
            </div>
          </div>
        </td>
        <td class="num"><strong>${formatEur(net)}</strong></td>
        <td class="num text-accent">${formatEur(s.taxBenefitValue)}</td>
        <td class="num"><strong>${formatEur(total)}</strong></td>
        <td class="num text-neg">−${formatEur(s.totalCostErosion)}</td>
        <td class="num">${formatPct(res.isc[10], 2)} / ${formatPct(res.isc[35], 2)}</td>
        <td class="num">${formatPct(s.exitTaxRate * 100, 1)}</td>
        <td class="num">${formatEur(annuity)}/m</td>
      </tr>`;
    })
    .join('');

  if (state.profile.includeTfrBenchmark && lastTfrResult) {
    const ts = lastTfrResult.summary;
    const tfrNet = isReal ? ts.realNetPosition : ts.netPosition;
    const tfrAnn = isReal ? ts.estimatedRealMonthlyAnnuity : ts.estimatedMonthlyAnnuity;
    html += `
      <tr class="row-benchmark">
        <td>
          <div class="cell-fund">
            <span class="scenario-dot" style="background:#64748b"></span>
            <div>
              <strong>TFR in Azienda</strong>
              <div class="cell-sub">Rivalutazione ${formatPct(lastTfrResult.revalRateGross * 100, 2)} lordo</div>
            </div>
          </div>
        </td>
        <td class="num"><strong>${formatEur(tfrNet)}</strong></td>
        <td class="num">0 €</td>
        <td class="num"><strong>${formatEur(tfrNet)}</strong></td>
        <td class="num">0 €</td>
        <td class="num">—</td>
        <td class="num">${formatPct(ts.exitTaxRate * 100, 1)}</td>
        <td class="num">${formatEur(tfrAnn)}/m</td>
      </tr>`;
  }

  tbody.innerHTML = html;
}

function renderChartsOnly() {
  updateTimelineMetricHint();

  renderTimelineChart(
    document.getElementById('timelineChartHost'),
    document.getElementById('timelineTooltip'),
    lastResults,
    lastTfrResult,
    {
      metric: state.chartMetric,
      showReal: state.profile.showRealValues,
      showTfr: state.profile.includeTfrBenchmark,
    }
  );

  renderBreakdownChart(
    document.getElementById('breakdownChartHost'),
    document.getElementById('breakdownTooltip'),
    lastResults,
    lastTfrResult,
    {
      showTfr: state.profile.includeTfrBenchmark,
    }
  );

  renderIscChart(
    document.getElementById('iscChartHost'),
    document.getElementById('iscTooltip'),
    lastResults
  );
}

function updateTimelineMetricHint() {
  const hintEl = document.getElementById('timelineMetricHint');
  if (!hintEl) return;

  const isReal = state.profile.showRealValues;
  const valNote = isReal ? ' (valori reali a potere d’acquisto odierno)' : '';

  if (state.chartMetric === 'netPosition') {
    hintEl.innerHTML = `<strong>Montante netto${valNote}:</strong> somma liquidabile dal fondo dopo costi, imposta annuale sui rendimenti e tassazione finale agevolata (15% → 9%), applicata per legge <em>solo</em> a TFR conferito e contributi dedotti (non sui rendimenti già tassati).`;
  } else if (state.chartMetric === 'totalWealth') {
    const reinvestTxt = state.profile.reinvestTaxSaving
      ? 'risparmio IRPEF cumulato e reinvestito'
      : 'risparmio IRPEF cumulato in busta paga / 730';
    hintEl.innerHTML = `<strong>Totale + IRPEF${valNote}:</strong> patrimonio complessivo generato dalla scelta, pari a <em>Montante netto del fondo + ${reinvestTxt}</em>. Per il TFR in azienda coincide col montante netto (nessuna deduzione IRPEF).`;
  } else {
    hintEl.innerHTML = `<strong>Erosione costi:</strong> differenza cumulata rispetto allo stesso fondo con costi pari a zero (somma dei costi diretti, del TER e del mancato rendimento composto perso nel tempo).`;
  }
}

function renderExitSection() {
  const selectEl = document.getElementById('exitScenarioSelect');
  const cardsEl = document.getElementById('exitCardsGrid');
  const tbodyEl = document.getElementById('exitComparisonTableBody');
  const chartHost = document.getElementById('exitCashflowChartHost');
  const chartTip = document.getElementById('exitCashflowTooltip');
  if (!selectEl || !cardsEl || !tbodyEl) return;

  lastExitSims = lastResults.map((res) => simulateExitOptions(res, state.profile, state.exitConfig));

  selectEl.innerHTML = state.scenarios
    .map(
      (sc) => `<option value="${sc.uid}" ${sc.uid === state.selectedExitUid ? 'selected' : ''}>${escapeHtml(sc.name)}</option>`
    )
    .join('');

  const activeSim = lastExitSims.find((e) => e.fund.uid === state.selectedExitUid) || lastExitSims[0];
  if (!activeSim) {
    cardsEl.innerHTML = '';
    tbodyEl.innerHTML = '';
    return;
  }

  const cap = activeSim.capital;
  const ann = activeSim.annuity;
  const rita = activeSim.rita;
  const isReal = state.profile.showRealValues;
  const realTag = isReal ? ' (reale)' : '';

  const capStatusHtml = cap.canTake100Capital
    ? `<div class="exit-status-note status-ok"><strong>Ammesso 100% in capitale:</strong> la rendita dal 70% (${formatEur(cap.annuityFrom70Gross)}/a) è sotto il 50% dell'assegno sociale (~${formatEur(cap.socialThresholdAnnual)}/a).</div>`
    : `<div class="exit-status-note status-warn"><strong>Limite ordinario 2026 (60% + 40%):</strong> superata la soglia del 100%. Prelievo max ordinario: <strong>${formatEur(cap.capital60Net)}</strong> subito + <strong>${formatEur(cap.residual40MonthlyNet)}/mese</strong> di rendita.</div>`;

  const ritaStatusClass = !rita.meetsSeniority ? 'status-err' : rita.mode === 'ordinaria' ? 'status-ok' : 'status-warn';
  const freqLabel = rita.frequency === 'quarterly' ? 'trimestre' : 'mese';

  cardsEl.innerHTML = `
    <article class="exit-card" style="--exit-accent:#0f62fe">
      <div class="exit-card-head">
        <div>
          <h3 class="exit-card-title">Prelievo 100% Capitale</h3>
          <p class="exit-card-subtitle">Liquidazione in unica soluzione${realTag}</p>
        </div>
        <span class="chip ${cap.canTake100Capital ? 'badge-negoziale' : 'badge-aperto'}">${cap.canTake100Capital ? 'Idoneo 100%' : 'Max 60% ord.'}</span>
      </div>

      <div>
        <div class="exit-main-value">${formatEur(cap.net100)}</div>
        <div class="exit-main-unit">Netto incassabile subito (100% teorico)</div>
      </div>

      <div class="exit-metrics">
        <div class="exit-metric-row"><span>Montante lordo</span><strong>${formatEur(cap.grossBalance)}</strong></div>
        <div class="exit-metric-row"><span>Tassa uscita (${formatPct(activeSim.exitTaxRate * 100, 1)})</span><strong class="text-neg">−${formatEur(cap.exitTax)}</strong></div>
        <div class="exit-metric-row"><span>Opzione 60% capitale</span><strong>${formatEur(cap.capital60Net)}</strong></div>
        <div class="exit-metric-row"><span>+ 40% rendita residua</span><strong>${formatEur(cap.residual40MonthlyNet)}/mese</strong></div>
      </div>

      ${capStatusHtml}
    </article>

    <article class="exit-card" style="--exit-accent:#0e9f6e">
      <div class="exit-card-head">
        <div>
          <h3 class="exit-card-title">Uscita tramite Rendita</h3>
          <p class="exit-card-subtitle">${escapeHtml(ann.label)}${realTag}</p>
        </div>
        <span class="chip chip-neutral">${ann.type === 'definita' ? `${ann.payoutYears} anni` : `Coeff. ${formatPct(ann.conversionRate * 100, 2)}`}</span>
      </div>

      <div>
        <div class="exit-main-value">${formatEur(ann.monthlyNet)}<span class="exit-main-unit"> /mese</span></div>
        <div class="exit-main-unit">${formatEur(ann.annualNet)} netti all'anno</div>
      </div>

      <div class="exit-metrics">
        <div class="exit-metric-row"><span>Incasso su ${ann.payoutYears} anni</span><strong>${formatEur(ann.totalOverHorizon)}</strong></div>
        <div class="exit-metric-row"><span>Pareggio vs Capitale 100%</span><strong>${Number.isFinite(ann.breakEvenYears) ? `~${ann.breakEvenYears.toFixed(1).replace('.', ',')} anni` : '—'}</strong></div>
        <div class="exit-metric-row"><span>Tassazione applicata</span><strong>${formatPct(activeSim.exitTaxRate * 100, 1)}</strong></div>
        <div class="exit-metric-row"><span>Età di riferimento</span><strong>${state.exitConfig.retirementAge} anni</strong></div>
      </div>

      <div class="exit-status-note status-ok">
        ${
          ann.type === 'definita'
            ? `Erogazione frazionata (introdotta 2026): esaurisce il montante in ${ann.payoutYears} anni con rivalutazione prudente del residuo.`
            : `Superato il punto di pareggio (~${ann.breakEvenYears.toFixed(1).replace('.', ',')} anni), la rendita vitalizia supera il valore del capitale iniziale.`
        }
      </div>
    </article>

    <article class="exit-card" style="--exit-accent:#d97706">
      <div class="exit-card-head">
        <div>
          <h3 class="exit-card-title">RITA (Anticipo Pensione)</h3>
          <p class="exit-card-subtitle">${rita.years} ${rita.years === 1 ? 'anno' : 'anni'} · Quota ${Math.round(rita.sharePct)}%${realTag}</p>
        </div>
        <span class="chip ${!rita.meetsSeniority ? 'badge-pip' : rita.mode === 'ordinaria' ? 'badge-negoziale' : 'badge-aperto'}">${!rita.meetsSeniority ? 'Non idoneo' : rita.mode === 'ordinaria' ? '≤ 5a Ord.' : '6–10a Inocc.'}</span>
      </div>

      <div>
        <div class="exit-main-value">${formatEur(rita.periodNet)}<span class="exit-main-unit"> /${freqLabel}</span></div>
        <div class="exit-main-unit">${rita.frequency === 'quarterly' ? `Equivalente: ${formatEur(rita.monthlyEqNet)}/mese netti` : `${formatEur(rita.annualNet)} netti all'anno`}</div>
      </div>

      <div class="exit-metrics">
        <div class="exit-metric-row"><span>Totale netto RITA</span><strong>${formatEur(rita.totalNet)}</strong></div>
        <div class="exit-metric-row"><span>Tassa RITA (${formatPct(activeSim.exitTaxRate * 100, 1)})</span><strong class="text-neg">−${formatEur(rita.totalTax)}</strong></div>
        <div class="exit-metric-row"><span>Capitale residuo nel fondo</span><strong>${formatEur(rita.residualNet)}</strong></div>
        <div class="exit-metric-row"><span>Rend. prudente applicato</span><strong>${formatPct(state.exitConfig.prudentReturnPct, 1)} lordo</strong></div>
      </div>

      <div class="exit-status-note ${ritaStatusClass}">${escapeHtml(rita.eligibilityNote)}</div>
    </article>
  `;

  if (chartHost && chartTip) {
    renderExitCashflowChart(chartHost, chartTip, activeSim);
  }

  tbodyEl.innerHTML = lastExitSims
    .map((sim) => {
      const isSelected = sim.fund.uid === activeSim.fund.uid;
      return `
      <tr class="${isSelected ? 'row-winner' : ''}">
        <td>
          <div class="cell-fund">
            <span class="scenario-dot" style="background:${sim.fund.color}"></span>
            <strong>${escapeHtml(sim.fund.name)}</strong>
          </div>
        </td>
        <td class="num"><strong>${formatEur(sim.capital.net100)}</strong></td>
        <td class="num">${sim.capital.canTake100Capital ? '<span class="text-pos">Ammesso</span>' : '<span class="text-neg">Max 60%</span>'}</td>
        <td class="num">${formatEur(sim.capital.capital60Net)} + ${formatEur(sim.capital.residual40MonthlyNet)}/m</td>
        <td class="num"><strong>${formatEur(sim.annuity.monthlyNet)}/m</strong></td>
        <td class="num">${Number.isFinite(sim.annuity.breakEvenYears) ? `${sim.annuity.breakEvenYears.toFixed(1).replace('.', ',')}a` : '—'}</td>
        <td class="num"><strong>${formatEur(sim.rita.monthlyEqNet)}/m</strong></td>
        <td class="num">${formatEur(sim.rita.totalNet)}</td>
      </tr>`;
    })
    .join('');
}

function renderAnnualTable() {
  const selectEl = document.getElementById('tableScenarioSelect');
  const thead = document.getElementById('annualTableHead');
  const tbody = document.getElementById('annualTableBody');
  if (!selectEl || !thead || !tbody) return;

  const scenarioOptions = state.scenarios
    .map(
      (sc) => `<option value="${sc.uid}" ${sc.uid === state.selectedTableUid ? 'selected' : ''}>${escapeHtml(sc.name)}</option>`
    )
    .join('');

  selectEl.innerHTML = `${scenarioOptions}<option value="${TFR_TABLE_UID}" ${state.selectedTableUid === TFR_TABLE_UID ? 'selected' : ''}>TFR in Azienda (Benchmark)</option>`;

  const isReal = state.profile.showRealValues;

  if (state.selectedTableUid === TFR_TABLE_UID && lastTfrResult) {
    thead.innerHTML = `
      <tr>
        <th class="num">Anno</th>
        <th class="num">RAL</th>
        <th class="num">Quota TFR</th>
        <th class="num">Rivalut. Lorda</th>
        <th class="num">Imp. 17%</th>
        <th class="num">Rivalut. Netta</th>
        <th class="num">Lordo TFR</th>
        <th class="num">Aliq. Sep.</th>
        <th class="num">Tassa Usc.</th>
        <th class="num">Netto${isReal ? ' (Reale)' : ''}</th>
      </tr>`;

    tbody.innerHTML = lastTfrResult.timeline
      .map(
        (row) => `
        <tr>
          <td class="num"><strong>${row.year}</strong></td>
          <td class="num">${formatEur(row.ral)}</td>
          <td class="num">${formatEur(row.tfrContrib)}</td>
          <td class="num">${formatEur(row.revalGross)}</td>
          <td class="num text-neg">−${formatEur(row.revalTax)}</td>
          <td class="num">${formatEur(row.revalNet)}</td>
          <td class="num">${formatEur(row.grossBalance)}</td>
          <td class="num">${formatPct(row.exitTaxRate * 100, 1)}</td>
          <td class="num text-neg">−${formatEur(row.exitTax)}</td>
          <td class="num"><strong>${formatEur(isReal ? row.realNetPosition : row.netPosition)}</strong></td>
        </tr>`
      )
      .join('');
    return;
  }

  thead.innerHTML = `
    <tr>
      <th class="num">Anno</th>
      <th class="num">RAL</th>
      <th class="num">Vers. Lav.</th>
      <th class="num">Contrib. Dat.</th>
      <th class="num">TFR</th>
      <th class="num">Costi Anno</th>
      <th class="num">Risp. IRPEF</th>
      <th class="num">Rend. Netto</th>
      <th class="num">Lordo</th>
      <th class="num">Aliq. Usc.</th>
      <th class="num">Tassa Usc.</th>
      <th class="num">Netto${isReal ? ' (Reale)' : ''}</th>
    </tr>`;

  const res = lastResults.find((r) => r.fund.uid === state.selectedTableUid) || lastResults[0];
  if (!res) {
    tbody.innerHTML = '';
    return;
  }

  tbody.innerHTML = res.timeline
    .map(
      (row) => `
      <tr>
        <td class="num"><strong>${row.year}</strong></td>
        <td class="num">${formatEur(row.ral)}</td>
        <td class="num">${formatEur(row.workerContrib)}</td>
        <td class="num">${formatEur(row.employerContrib)}</td>
        <td class="num">${formatEur(row.tfrContrib)}</td>
        <td class="num text-neg">−${formatEur(row.totalCostYear)}</td>
        <td class="num text-accent">${formatEur(row.taxSaving)}</td>
        <td class="num">${formatEur(row.netReturn)}</td>
        <td class="num">${formatEur(row.grossBalance)}</td>
        <td class="num">${formatPct(row.exitTaxRate * 100, 1)}</td>
        <td class="num text-neg" title="Calcolata su base imponibile ${formatEur(row.taxableExitBase)}">−${formatEur(row.exitTax)}</td>
        <td class="num"><strong>${formatEur(isReal ? row.realNetPosition : row.netPosition)}</strong></td>
      </tr>`
    )
    .join('');
}

// --- Export / Import ---
function exportCurrentTableCsv() {
  if (state.selectedTableUid === TFR_TABLE_UID && lastTfrResult) {
    const headers = [
      'Anno',
      'RAL_EUR',
      'Quota_TFR_EUR',
      'Rivalutazione_Lorda_EUR',
      'Imposta_Rivalutazione_17pct_EUR',
      'Rivalutazione_Netta_EUR',
      'Montante_Lordo_TFR_EUR',
      'Base_Imponibile_Uscita_EUR',
      'Aliquota_Tassazione_Separata_Pct',
      'Tassa_Uscita_EUR',
      'TFR_Netto_Nominale_EUR',
      'TFR_Netto_Reale_EUR',
    ];

    const lines = [
      headers.join(';'),
      ...lastTfrResult.timeline.map((r) =>
        [
          r.year,
          r.ral.toFixed(2),
          r.tfrContrib.toFixed(2),
          r.revalGross.toFixed(2),
          r.revalTax.toFixed(2),
          r.revalNet.toFixed(2),
          r.grossBalance.toFixed(2),
          r.cumTfr.toFixed(2),
          (r.exitTaxRate * 100).toFixed(2),
          r.exitTax.toFixed(2),
          r.netPosition.toFixed(2),
          r.realNetPosition.toFixed(2),
        ].join(';')
      ),
    ];

    downloadBlob(lines.join('\n'), 'simfin_tfr_in_azienda.csv', 'text/csv;charset=utf-8;');
    showToast('Tabella annuale TFR in Azienda esportata in CSV.');
    return;
  }

  const res = lastResults.find((r) => r.fund.uid === state.selectedTableUid) || lastResults[0];
  if (!res) return;

  const headers = [
    'Anno',
    'RAL_EUR',
    'Versamento_Lavoratore_EUR',
    'Contributo_Datore_EUR',
    'TFR_EUR',
    'Costi_Anno_EUR',
    'Risparmio_IRPEF_EUR',
    'Rendimento_Netto_EUR',
    'Montante_Lordo_EUR',
    'Base_Imponibile_Uscita_EUR',
    'Aliquota_Uscita_Pct',
    'Tassa_Uscita_EUR',
    'Montante_Netto_Nominale_EUR',
    'Montante_Netto_Reale_EUR',
    'Totale_Con_IRPEF_Nominale_EUR',
    'Erosione_Costi_Cumulata_EUR',
  ];

  const lines = [
    headers.join(';'),
    ...res.timeline.map((r) =>
      [
        r.year,
        r.ral.toFixed(2),
        r.workerContrib.toFixed(2),
        r.employerContrib.toFixed(2),
        r.tfrContrib.toFixed(2),
        r.totalCostYear.toFixed(2),
        r.taxSaving.toFixed(2),
        r.netReturn.toFixed(2),
        r.grossBalance.toFixed(2),
        r.taxableExitBase.toFixed(2),
        (r.exitTaxRate * 100).toFixed(2),
        r.exitTax.toFixed(2),
        r.netPosition.toFixed(2),
        r.realNetPosition.toFixed(2),
        r.totalWealthWithTaxSaving.toFixed(2),
        r.totalCostErosion.toFixed(2),
      ].join(';')
    ),
  ];

  const slug = res.fund.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  downloadBlob(lines.join('\n'), `simfin_${slug}.csv`, 'text/csv;charset=utf-8;');
  showToast('Tabella annuale esportata in CSV.');
}

function exportStateJson() {
  const payload = JSON.stringify(
    {
      version: 2,
      exportedAt: new Date().toISOString(),
      profile: state.profile,
      exitConfig: state.exitConfig,
      scenarios: state.scenarios,
    },
    null,
    2
  );
  downloadBlob(payload, 'simfin_configurazione.json', 'application/json');
  showToast('Configurazione esportata in JSON.');
}

function handleImportJson(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      if (!parsed.profile || !Array.isArray(parsed.scenarios) || !parsed.scenarios.length) {
        throw new Error('Formato non valido');
      }
      state.profile = { ...DEFAULT_PROFILE, ...parsed.profile };
      state.exitConfig = { ...DEFAULT_EXIT_CONFIG, ...(parsed.exitConfig || {}) };
      state.scenarios = parsed.scenarios.slice(0, MAX_SCENARIOS);
      state.selectedTableUid = state.scenarios[0].uid;
      state.selectedExitUid = state.scenarios[0].uid;
      state.expandedScenarioUid = state.scenarios[0].uid;
      saveState();
      syncProfileInputs();
      syncExitInputs();
      renderAll();
      showToast('Configurazione importata con successo.');
    } catch (err) {
      console.error('Errore importazione JSON:', err);
      showToast('File JSON non valido.');
    } finally {
      e.target.value = '';
    }
  };
  reader.readAsText(file);
}

// --- Utilità DOM ---
function nextColorSlot() {
  const used = new Set(state.scenarios.map((s) => s.color));
  const freeIdx = SCENARIO_COLORS.findIndex((c) => !used.has(c));
  return freeIdx >= 0 ? freeIdx : state.scenarios.length % SCENARIO_COLORS.length;
}

function downloadBlob(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toastEl');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2800);
}

function setVal(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = val;
}

function setChecked(id, checked) {
  const el = document.getElementById(id);
  if (el) el.checked = Boolean(checked);
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

document.addEventListener('DOMContentLoaded', init);
