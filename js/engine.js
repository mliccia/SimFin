/**
 * SIMFIN — Motore di simulazione finanziaria e fiscale (Italia, normativa 2026)
 *
 * Riferimenti fiscali implementati:
 * - Scaglioni IRPEF 2026 (L. 199/2025): 23% <= 28.000 €, 33% 28.001-50.000 €, 43% > 50.000 €
 * - Plafond deducibilità contributi: 5.300,00 €/anno (configurabile; TFR escluso)
 * - Tassazione rendimenti in accumulo: 20% ordinario, 12,5% su quota Titoli di Stato (white list)
 * - Tassazione in uscita (prestazione): 15% ridotta di 0,30% per ogni anno oltre il 15°, minimo 9% (a 35 anni)
 * - Benchmark TFR in azienda (art. 2120 c.c.): rivalutazione 1,5% + 75% inflazione, imposta 17% su rivalutazione,
 *   tassazione separata IRPEF su quota capitale in uscita.
 */

export const DEFAULT_PROFILE = {
  ral: 35000,
  years: 25,
  priorSeniority: 0,
  initialCapital: 0,
  inflation: 2.0,
  salaryGrowth: 1.0,
  irpefMode: 'auto', // 'auto' | 'manual'
  manualIrpefRate: 33,
  deductibilityCap: 5300,
  reinvestTaxSaving: false,
  showRealValues: false,
  includeTfrBenchmark: true,
};

export const TFR_ACCRUAL_RATE = 0.0691; // ~6,91% RAL (al netto 0,50% fondo garanzia INPS)
export const ANNUITY_CONVERSION_RATE = 0.045; // Coefficiente indicativo annuo per stima rendita a 67 anni

export const DEFAULT_EXIT_CONFIG = {
  retirementAge: 67,
  annuityType: 'vitalizia', // 'vitalizia' | 'reversibile' | 'certa10' | 'definita'
  lifeExpectancyYears: 20,
  definiteYears: 15,
  ritaYears: 5,
  ritaSharePct: 100,
  ritaFrequency: 'monthly', // 'monthly' | 'quarterly'
  prudentReturnPct: 2.0,
  socialAllowanceAnnual: 7000, // Assegno sociale annuo indicativo 2026
};

// Scaglioni IRPEF 2026
const IRPEF_BRACKETS_2026 = [
  { upTo: 28000, rate: 0.23 },
  { upTo: 50000, rate: 0.33 },
  { upTo: Infinity, rate: 0.43 },
];

/**
 * Calcola l'IRPEF lorda annua su un imponibile usando gli scaglioni 2026.
 */
export function computeIrpefGross(taxableIncome) {
  const income = Math.max(0, Number(taxableIncome) || 0);
  let tax = 0;
  let prev = 0;
  for (const bracket of IRPEF_BRACKETS_2026) {
    if (income <= prev) break;
    const slice = Math.min(income, bracket.upTo) - prev;
    tax += slice * bracket.rate;
    prev = bracket.upTo;
  }
  return tax;
}

/**
 * Restituisce aliquota marginale e aliquota media IRPEF per una RAL.
 */
export function getIrpefRatesForRal(ral) {
  const income = Math.max(0, Number(ral) || 0);
  let marginal = 0.23;
  for (const bracket of IRPEF_BRACKETS_2026) {
    if (income <= bracket.upTo) {
      marginal = bracket.rate;
      break;
    }
  }
  const gross = computeIrpefGross(income);
  const average = income > 0 ? Math.max(0.23, gross / income) : 0.23;
  return { marginal, average };
}

/**
 * Calcola il risparmio IRPEF annuo esatto ottenuto deducendo `deductibleAmount`.
 */
export function computeIrpefSaving(ral, deductibleAmount, profile) {
  const ded = Math.max(0, Number(deductibleAmount) || 0);
  if (ded <= 0) return 0;

  if (profile.irpefMode === 'manual') {
    const rate = clamp((Number(profile.manualIrpefRate) || 0) / 100, 0, 0.6);
    return ded * rate;
  }

  // Calcolo esatto per scaglioni (differenza IRPEF prima e dopo deduzione)
  const income = Math.max(0, Number(ral) || 0);
  const before = computeIrpefGross(income);
  const after = computeIrpefGross(Math.max(0, income - ded));
  return Math.max(0, before - after);
}

/**
 * Aliquota di tassazione in uscita della previdenza complementare (15% -> 9%).
 */
export function computeExitTaxRate(totalSeniorityYears) {
  const extraYears = Math.max(0, (Number(totalSeniorityYears) || 0) - 15);
  return Math.max(0.09, 0.15 - extraYears * 0.003);
}

/**
 * Aliquota effettiva di tassazione dei rendimenti (pesata 12,5% Titoli di Stato / 20% altro).
 */
export function computeEffectiveYieldTaxRate(govBondSharePct) {
  const govShare = clamp((Number(govBondSharePct) || 0) / 100, 0, 1);
  return govShare * 0.125 + (1 - govShare) * 0.20;
}

/**
 * Calcola l'ISC simulato con metodologia standard COVIP:
 * aderente tipo con versamento annuo 2.500 €, rendimento lordo annuo 4%.
 */
export function computeCovipIsc(fund, horizons = [2, 5, 10, 35], referenceRal = 35000) {
  const annualContrib = 2500;
  const grossReturn = 0.04;
  const maxYear = Math.max(...horizons);

  const simulateWithCosts = (years) => {
    let bal = 0;
    const ter = clamp((Number(fund.terPct) || 0) / 100, 0, 0.2);
    const load = clamp((Number(fund.contributionLoadPct) || 0) / 100, 0, 0.5);
    const entry = Math.max(0, Number(fund.entryFee) || 0);
    const fixed =
      Math.max(0, Number(fund.annualFixedFee) || 0) +
      Math.max(0, referenceRal * ((Number(fund.annualFixedFeePctRal) || 0) / 100));

    for (let y = 1; y <= years; y++) {
      const directCost = (y === 1 ? entry : 0) + fixed + annualContrib * load;
      const netFlow = Math.max(0, annualContrib - directCost);
      const avgBase = bal + netFlow * 0.5;
      bal = bal + netFlow + avgBase * (grossReturn - ter);
    }
    return Math.max(0, bal);
  };

  const simulateZeroCostAtRate = (years, rate) => {
    let bal = 0;
    for (let y = 1; y <= years; y++) {
      const avgBase = bal + annualContrib * 0.5;
      bal = bal + annualContrib + avgBase * rate;
    }
    return bal;
  };

  const result = {};
  for (const h of horizons) {
    if (h > maxYear) continue;
    const target = simulateWithCosts(h);
    const zeroCost = simulateZeroCostAtRate(h, grossReturn);
    if (target >= zeroCost - 1e-6) {
      result[h] = 0;
      continue;
    }
    // Bisezione su tasso effettivo r_eff in [-0.50, 0.04]
    let lo = -0.5;
    let hi = grossReturn;
    for (let iter = 0; iter < 50; iter++) {
      const mid = (lo + hi) / 2;
      if (simulateZeroCostAtRate(h, mid) > target) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    const effectiveRate = (lo + hi) / 2;
    result[h] = Math.max(0, (grossReturn - effectiveRate) * 100);
  }
  return result;
}

/**
 * Simula l'evoluzione di un singolo fondo pensione per il profilo lavoratore dato.
 */
export function simulateFund(fund, profile) {
  const years = Math.max(1, Math.min(50, Math.round(Number(profile.years) || 25)));
  const baseRal = Math.max(0, Number(profile.ral) || 0);
  const inflation = (Number(profile.inflation) || 0) / 100;
  const salaryGrowth = (Number(profile.salaryGrowth) || 0) / 100;
  const priorSeniority = Math.max(0, Number(profile.priorSeniority) || 0);
  const initialCapital = Math.max(0, Number(profile.initialCapital) || 0);
  const deductibilityCap = Math.max(0, Number(profile.deductibilityCap) || 5300);

  const entryFee = Math.max(0, Number(fund.entryFee) || 0);
  const annualFixedFee = Math.max(0, Number(fund.annualFixedFee) || 0);
  const annualFixedFeePctRal = Math.max(0, Number(fund.annualFixedFeePctRal) || 0) / 100;
  const loadPct = clamp((Number(fund.contributionLoadPct) || 0) / 100, 0, 0.5);
  const terPct = clamp((Number(fund.terPct) || 0) / 100, 0, 0.25);
  const expectedReturn = (Number(fund.expectedReturnPct) || 0) / 100;
  const yieldTaxRate = computeEffectiveYieldTaxRate(fund.govBondSharePct);

  let balance = initialCapital;
  let zeroCostBalance = initialCapital;
  let lossCarryforward = 0;
  let zeroCostLossCarryforward = 0;

  // Per eventuale capitale iniziale già nel fondo, stimiamo 80% base imponibile in uscita (20% rendimenti già tassati)
  const initialTaxableBase = initialCapital * 0.8;

  let cumWorker = 0;
  let cumEmployer = 0;
  let cumTfr = 0;
  let cumDeductible = 0;
  let cumNonDeducted = 0;
  let cumTaxSaving = 0;
  let cumDirectCosts = 0;
  let cumTerCosts = 0;
  let cumYieldTax = 0;
  let cumNetReturns = 0;
  let reinvestedSavingBalance = 0;

  const timeline = [];

  for (let y = 1; y <= years; y++) {
    const ralY = baseRal * Math.pow(1 + salaryGrowth, y - 1);
    const tfrY = fund.transferTfr ? ralY * TFR_ACCRUAL_RATE : 0;

    const workerY =
      fund.workerContribType === 'eur'
        ? Math.max(0, Number(fund.workerContribValue) || 0)
        : ralY * (Math.max(0, Number(fund.workerContribValue) || 0) / 100);

    const employerY =
      fund.employerContribType === 'eur'
        ? Math.max(0, Number(fund.employerContribValue) || 0)
        : ralY * (Math.max(0, Number(fund.employerContribValue) || 0) / 100);

    const grossContribNoTfr = workerY + employerY;
    const deductibleY = Math.min(grossContribNoTfr, deductibilityCap);
    const nonDeductedY = Math.max(0, grossContribNoTfr - deductibilityCap);
    const taxSavingY = computeIrpefSaving(ralY, deductibleY, profile);

    const totalFlowGrossY = workerY + employerY + tfrY;

    // Costi diretti
    const entryY = y === 1 ? entryFee : 0;
    const fixedY = annualFixedFee + ralY * annualFixedFeePctRal;
    const loadY = totalFlowGrossY * loadPct;
    const directCostY = entryY + fixedY + loadY;
    const netFlowY = Math.max(0, totalFlowGrossY - directCostY);

    // Gestione finanziaria del fondo
    const avgBase = balance + netFlowY * 0.5;
    const grossReturnY = avgBase * expectedReturn;
    const terCostY = avgBase * terPct;
    const netOfTerReturnY = grossReturnY - terCostY;

    let yieldTaxY = 0;
    if (netOfTerReturnY >= 0) {
      const taxableGain = Math.max(0, netOfTerReturnY - lossCarryforward);
      lossCarryforward = Math.max(0, lossCarryforward - netOfTerReturnY);
      yieldTaxY = taxableGain * yieldTaxRate;
    } else {
      lossCarryforward += Math.abs(netOfTerReturnY);
    }

    const netReturnY = netOfTerReturnY - yieldTaxY;
    balance = Math.max(0, balance + netFlowY + netReturnY);

    // Simulazione parallela a zero costi (per misurare l'erosione composta reale dei costi)
    const zeroAvgBase = zeroCostBalance + totalFlowGrossY * 0.5;
    const zeroGrossReturnY = zeroAvgBase * expectedReturn;
    let zeroYieldTaxY = 0;
    if (zeroGrossReturnY >= 0) {
      const zTaxable = Math.max(0, zeroGrossReturnY - zeroCostLossCarryforward);
      zeroCostLossCarryforward = Math.max(0, zeroCostLossCarryforward - zeroGrossReturnY);
      zeroYieldTaxY = zTaxable * yieldTaxRate;
    } else {
      zeroCostLossCarryforward += Math.abs(zeroGrossReturnY);
    }
    zeroCostBalance = Math.max(0, zeroCostBalance + totalFlowGrossY + zeroGrossReturnY - zeroYieldTaxY);

    // Eventuale reinvestimento del risparmio fiscale IRPEF (al rendimento netto del comparto)
    if (profile.reinvestTaxSaving) {
      const netRateApprox = (expectedReturn - terPct) * (1 - yieldTaxRate);
      reinvestedSavingBalance = (reinvestedSavingBalance + taxSavingY * 0.5) * (1 + netRateApprox) + taxSavingY * 0.5;
    }

    cumWorker += workerY;
    cumEmployer += employerY;
    cumTfr += tfrY;
    cumDeductible += deductibleY;
    cumNonDeducted += nonDeductedY;
    cumTaxSaving += taxSavingY;
    cumDirectCosts += directCostY;
    cumTerCosts += terCostY;
    cumYieldTax += yieldTaxY;
    cumNetReturns += netReturnY;

    // Tassazione in uscita se si liquidasse all'anno y
    const seniorityY = priorSeniority + y;
    const exitTaxRateY = computeExitTaxRate(seniorityY);
    const taxableExitBaseY = initialTaxableBase + cumDeductible + cumTfr;
    const exitTaxY = Math.min(balance, taxableExitBaseY) * exitTaxRateY;
    const netPositionY = Math.max(0, balance - exitTaxY);

    // Valore reale (deflazionato)
    const deflator = Math.pow(1 + inflation, y);
    const realNetPositionY = netPositionY / deflator;

    // Beneficio totale (posizione netta + risparmio fiscale cumulato o reinvestito)
    const taxBenefitValueY = profile.reinvestTaxSaving ? reinvestedSavingBalance : cumTaxSaving;
    const totalWealthWithTaxSavingY = netPositionY + taxBenefitValueY;
    const realTotalWealthY = totalWealthWithTaxSavingY / deflator;

    // Erosione da costi (differenza rispetto a scenario a costi zero)
    const totalCostErosionY = Math.max(0, zeroCostBalance - balance);

    timeline.push({
      year: y,
      ral: ralY,
      workerContrib: workerY,
      employerContrib: employerY,
      tfrContrib: tfrY,
      totalFlowGross: totalFlowGrossY,
      directCost: directCostY,
      terCost: terCostY,
      totalCostYear: directCostY + terCostY,
      netReturn: netReturnY,
      yieldTax: yieldTaxY,
      taxSaving: taxSavingY,
      grossBalance: balance,
      taxableExitBase: taxableExitBaseY,
      exitTaxRate: exitTaxRateY,
      exitTax: exitTaxY,
      netPosition: netPositionY,
      realNetPosition: realNetPositionY,
      totalWealthWithTaxSaving: totalWealthWithTaxSavingY,
      realTotalWealth: realTotalWealthY,
      cumWorker,
      cumEmployer,
      cumTfr,
      cumDeductible,
      cumNonDeducted,
      cumTaxSaving,
      taxBenefitValue: taxBenefitValueY,
      cumDirectCosts,
      cumTerCosts,
      cumExplicitCosts: cumDirectCosts + cumTerCosts,
      cumYieldTax,
      cumNetReturns,
      totalCostErosion: totalCostErosionY,
    });
  }

  const last = timeline[timeline.length - 1];
  const isc = computeCovipIsc(fund, [2, 5, 10, 35], baseRal);
  const netWorkerOutlay = Math.max(0, last.cumWorker - last.cumTaxSaving);
  const estimatedMonthlyAnnuity = (last.netPosition * ANNUITY_CONVERSION_RATE) / 12;
  const estimatedRealMonthlyAnnuity = (last.realNetPosition * ANNUITY_CONVERSION_RATE) / 12;

  return {
    fund,
    timeline,
    isc,
    yieldTaxRate,
    summary: {
      grossBalance: last.grossBalance,
      netPosition: last.netPosition,
      realNetPosition: last.realNetPosition,
      totalWealthWithTaxSaving: last.totalWealthWithTaxSaving,
      realTotalWealth: last.realTotalWealth,
      exitTaxRate: last.exitTaxRate,
      exitTax: last.exitTax,
      cumWorker: last.cumWorker,
      cumEmployer: last.cumEmployer,
      cumTfr: last.cumTfr,
      cumTotalContributed: initialCapital + last.cumWorker + last.cumEmployer + last.cumTfr,
      cumTaxSaving: last.cumTaxSaving,
      taxBenefitValue: last.taxBenefitValue,
      cumNonDeducted: last.cumNonDeducted,
      cumExplicitCosts: last.cumExplicitCosts,
      cumDirectCosts: last.cumDirectCosts,
      cumTerCosts: last.cumTerCosts,
      totalCostErosion: last.totalCostErosion,
      cumNetReturns: last.cumNetReturns,
      cumYieldTax: last.cumYieldTax,
      netWorkerOutlay,
      estimatedMonthlyAnnuity,
      estimatedRealMonthlyAnnuity,
      annualFirstYearFlow: timeline[0].totalFlowGross,
      annualFirstYearTaxSaving: timeline[0].taxSaving,
      annualFirstYearDeductibleUnused: Math.max(0, deductibilityCap - (timeline[0].workerContrib + timeline[0].employerContrib)),
    },
  };
}

/**
 * Simula il benchmark TFR lasciato in azienda (art. 2120 c.c.).
 */
export function simulateTfrBenchmark(profile) {
  const years = Math.max(1, Math.min(50, Math.round(Number(profile.years) || 25)));
  const baseRal = Math.max(0, Number(profile.ral) || 0);
  const inflation = (Number(profile.inflation) || 0) / 100;
  const salaryGrowth = (Number(profile.salaryGrowth) || 0) / 100;
  const initialCapital = Math.max(0, Number(profile.initialCapital) || 0);

  const revalRateGross = 0.015 + 0.75 * inflation;
  const revalTaxRate = 0.17;

  let balance = initialCapital;
  let cumTfrFlow = initialCapital;
  let cumRevalNet = 0;
  let cumRevalTax = 0;
  const timeline = [];

  for (let y = 1; y <= years; y++) {
    const ralY = baseRal * Math.pow(1 + salaryGrowth, y - 1);
    const tfrFlowY = ralY * TFR_ACCRUAL_RATE;

    // Rivalutazione sul montante esistente a inizio anno
    const revalGrossY = balance * revalRateGross;
    const revalTaxY = revalGrossY * revalTaxRate;
    const revalNetY = revalGrossY - revalTaxY;

    balance = balance + revalNetY + tfrFlowY;
    cumTfrFlow += tfrFlowY;
    cumRevalNet += revalNetY;
    cumRevalTax += revalTaxY;

    // Aliquota tassazione separata IRPEF (aliquota media, minimo 23%)
    const irpefRates = getIrpefRatesForRal(ralY);
    const sepTaxRate =
      profile.irpefMode === 'manual'
        ? Math.max(0.23, clamp((Number(profile.manualIrpefRate) || 23) / 100, 0.23, 0.43))
        : irpefRates.average;

    const exitTaxY = cumTfrFlow * sepTaxRate;
    const netPositionY = Math.max(0, balance - exitTaxY);
    const deflator = Math.pow(1 + inflation, y);
    const realNetPositionY = netPositionY / deflator;

    timeline.push({
      year: y,
      ral: ralY,
      tfrContrib: tfrFlowY,
      revalGross: revalGrossY,
      revalTax: revalTaxY,
      revalNet: revalNetY,
      grossBalance: balance,
      exitTaxRate: sepTaxRate,
      exitTax: exitTaxY,
      netPosition: netPositionY,
      realNetPosition: realNetPositionY,
      totalWealthWithTaxSaving: netPositionY,
      realTotalWealth: realNetPositionY,
      cumTfr: cumTfrFlow,
      cumRevalNet,
      cumRevalTax,
    });
  }

  const last = timeline[timeline.length - 1];
  return {
    name: 'TFR in Azienda',
    timeline,
    revalRateGross,
    summary: {
      grossBalance: last.grossBalance,
      netPosition: last.netPosition,
      realNetPosition: last.realNetPosition,
      exitTaxRate: last.exitTaxRate,
      exitTax: last.exitTax,
      cumTfr: last.cumTfr,
      cumRevalNet: last.cumRevalNet,
      cumRevalTax: last.cumRevalTax,
      estimatedMonthlyAnnuity: (last.netPosition * ANNUITY_CONVERSION_RATE) / 12,
      estimatedRealMonthlyAnnuity: (last.realNetPosition * ANNUITY_CONVERSION_RATE) / 12,
    },
  };
}

/**
 * Coefficiente indicativo di conversione in rendita vitalizia in base a età e tipologia.
 */
export function getAnnuityConversionRate(retirementAge = 67, annuityType = 'vitalizia') {
  const age = clamp(Number(retirementAge) || 67, 57, 75);
  const delta = age - 67;
  const baseRate = clamp(0.045 + (delta >= 0 ? delta * 0.0018 : delta * 0.0014), 0.028, 0.075);

  if (annuityType === 'reversibile') return baseRate * 0.86;
  if (annuityType === 'certa10') return baseRate * 0.93;
  return baseRate;
}

/**
 * Simula le modalità di uscita dal fondo pensione:
 * 1) Capitale 100% (con verifica soglia normativa 2026 e opzione ordinaria 60% + 40%)
 * 2) Rendita (vitalizia semplice, reversibile, certa 10a, o a durata definita 2026)
 * 3) RITA (Rendita Integrativa Temporanea Anticipata, totale o parziale)
 */
export function simulateExitOptions(fundResult, profile, exitConfig = DEFAULT_EXIT_CONFIG) {
  const cfg = { ...DEFAULT_EXIT_CONFIG, ...exitConfig };
  const s = fundResult.summary;
  const lastRow = fundResult.timeline[fundResult.timeline.length - 1];

  const years = Math.max(1, Math.round(Number(profile.years) || 25));
  const inflation = (Number(profile.inflation) || 0) / 100;
  const deflator = profile.showRealValues ? Math.pow(1 + inflation, years) : 1;
  const toDisplay = (v) => v / deflator;

  const grossBalance = s.grossBalance;
  const netPosition = s.netPosition;
  const exitTax = s.exitTax;
  const exitTaxRate = s.exitTaxRate;
  const taxableExitBase = lastRow ? lastRow.taxableExitBase : Math.min(grossBalance, s.cumTotalContributed);
  const totalSeniority = years + Math.max(0, Number(profile.priorSeniority) || 0);

  // Coefficiente vitalizia semplice (usato anche per verifica soglia 100% capitale)
  const vitaliziaSimpleRate = getAnnuityConversionRate(cfg.retirementAge, 'vitalizia');
  const selectedAnnuityRate = getAnnuityConversionRate(cfg.retirementAge, cfg.annuityType);

  // --- 1. CAPITALE 100% vs LIMITE ORDINARIO 2026 (60% capitale + 40% rendita) ---
  const socialThresholdAnnual = Math.max(0, Number(cfg.socialAllowanceAnnual) || 7000) * 0.5;
  const annuityFrom70Gross = grossBalance * 0.7 * vitaliziaSimpleRate;
  const canTake100Capital = annuityFrom70Gross < socialThresholdAnnual;
  const maxGrossFor100Capital = vitaliziaSimpleRate > 0 ? socialThresholdAnnual / (0.7 * vitaliziaSimpleRate) : Infinity;

  const capital60Net = netPosition * 0.6;
  const residual40MonthlyNet = (netPosition * 0.4 * vitaliziaSimpleRate) / 12;

  // --- 2. RENDITA (Vitalizia / Reversibile / Certa 10a / Durata Definita) ---
  const prudentGrossRate = Math.max(0, Number(cfg.prudentReturnPct) || 0) / 100;
  // Comparto prudente/garantito (~80% titoli di Stato -> aliquota effettiva ~14%)
  const prudentNetRate = prudentGrossRate * (1 - 0.14);
  const lifeHorizon = Math.max(5, Math.min(35, Math.round(Number(cfg.lifeExpectancyYears) || 20)));
  const definiteYears = Math.max(5, Math.min(30, Math.round(Number(cfg.definiteYears) || 15)));

  let annuityAnnualNet = 0;
  let annuityMonthlyNet = 0;
  let annuityDurationLabel = 'Vitalizia';
  let annuityPayoutYears = lifeHorizon;

  if (cfg.annuityType === 'definita') {
    const annualGross =
      prudentNetRate > 1e-6
        ? (grossBalance * prudentNetRate) / (1 - Math.pow(1 + prudentNetRate, -definiteYears))
        : grossBalance / definiteYears;
    annuityAnnualNet = Math.max(0, annualGross - exitTax / definiteYears);
    annuityMonthlyNet = annuityAnnualNet / 12;
    annuityDurationLabel = `Durata definita (${definiteYears} anni)`;
    annuityPayoutYears = definiteYears;
  } else {
    annuityAnnualNet = netPosition * selectedAnnuityRate;
    annuityMonthlyNet = annuityAnnualNet / 12;
    if (cfg.annuityType === 'reversibile') annuityDurationLabel = 'Vitalizia reversibile';
    else if (cfg.annuityType === 'certa10') annuityDurationLabel = 'Certa 10 anni + vitalizia';
    else annuityDurationLabel = 'Vitalizia semplice';
  }

  const annuityTotalOverHorizon = annuityAnnualNet * annuityPayoutYears;
  const annuityBreakEvenYears = annuityAnnualNet > 0 ? netPosition / annuityAnnualNet : Infinity;

  // --- 3. RITA (Rendita Integrativa Temporanea Anticipata) ---
  const ritaYears = Math.max(1, Math.min(10, Math.round(Number(cfg.ritaYears) || 5)));
  const ritaShare = clamp(Number(cfg.ritaSharePct) || 100, 10, 100) / 100;
  const periodsPerYear = cfg.ritaFrequency === 'quarterly' ? 4 : 12;
  const totalPeriods = ritaYears * periodsPerYear;
  const periodNetRate = Math.pow(1 + prudentNetRate, 1 / periodsPerYear) - 1;

  const ritaGrossCapital = grossBalance * ritaShare;
  const ritaTaxableBase = Math.min(ritaGrossCapital, taxableExitBase * ritaShare);
  const ritaTotalTax = ritaTaxableBase * exitTaxRate;
  const ritaPeriodGross =
    periodNetRate > 1e-7
      ? (ritaGrossCapital * periodNetRate) / (1 - Math.pow(1 + periodNetRate, -totalPeriods))
      : ritaGrossCapital / totalPeriods;
  const ritaPeriodNet = Math.max(0, ritaPeriodGross - ritaTotalTax / totalPeriods);
  const ritaMonthlyEqNet = cfg.ritaFrequency === 'quarterly' ? ritaPeriodNet / 3 : ritaPeriodNet;
  const ritaAnnualNet = ritaPeriodNet * periodsPerYear;
  const ritaTotalNet = ritaPeriodNet * totalPeriods;
  const ritaResidualNet = netPosition * (1 - ritaShare);

  const meetsSeniority = totalSeniority >= 5;
  const ritaMode = ritaYears <= 5 ? 'ordinaria' : 'inoccupazione24m';
  let ritaEligibilityNote = '';
  if (!meetsSeniority) {
    ritaEligibilityNote = `Servono almeno 5 anni di partecipazione al fondo (attuali: ${totalSeniority}).`;
  } else if (ritaMode === 'ordinaria') {
    ritaEligibilityNote = `Accesso ordinario (≤ 5 anni alla vecchiaia): richiede cessazione lavoro e ≥ 20 anni di contributi pubblici.`;
  } else {
    ritaEligibilityNote = `Accesso esteso (6–10 anni alla vecchiaia): richiede inoccupazione continuativa da oltre 24 mesi.`;
  }

  // --- Serie temporale cumulata per grafico flussi di uscita ---
  const chartHorizon = Math.max(
    20,
    lifeHorizon,
    ritaYears,
    cfg.annuityType === 'definita' ? definiteYears : 20
  );
  const cashflowTimeline = [];
  for (let y = 0; y <= chartHorizon; y++) {
    const capCum = toDisplay(netPosition);
    const annYearsPaid = cfg.annuityType === 'definita' ? Math.min(y, definiteYears) : y;
    const annCum = toDisplay(annuityAnnualNet * annYearsPaid);
    const ritaYearsPaid = Math.min(y, ritaYears);
    const ritaCum = toDisplay(ritaAnnualNet * ritaYearsPaid + (y >= ritaYears ? ritaResidualNet : 0));

    cashflowTimeline.push({
      year: y,
      capitalCum: capCum,
      annuityCum: annCum,
      ritaCum: ritaCum,
    });
  }

  return {
    fund: fundResult.fund,
    exitTaxRate,
    capital: {
      grossBalance: toDisplay(grossBalance),
      net100: toDisplay(netPosition),
      exitTax: toDisplay(exitTax),
      canTake100Capital,
      annuityFrom70Gross: toDisplay(annuityFrom70Gross),
      socialThresholdAnnual,
      maxGrossFor100Capital,
      capital60Net: toDisplay(capital60Net),
      residual40MonthlyNet: toDisplay(residual40MonthlyNet),
    },
    annuity: {
      type: cfg.annuityType,
      label: annuityDurationLabel,
      conversionRate: selectedAnnuityRate,
      monthlyNet: toDisplay(annuityMonthlyNet),
      annualNet: toDisplay(annuityAnnualNet),
      payoutYears: annuityPayoutYears,
      totalOverHorizon: toDisplay(annuityTotalOverHorizon),
      breakEvenYears: annuityBreakEvenYears,
    },
    rita: {
      years: ritaYears,
      sharePct: ritaShare * 100,
      frequency: cfg.ritaFrequency,
      periodNet: toDisplay(ritaPeriodNet),
      monthlyEqNet: toDisplay(ritaMonthlyEqNet),
      annualNet: toDisplay(ritaAnnualNet),
      totalNet: toDisplay(ritaTotalNet),
      totalTax: toDisplay(ritaTotalTax),
      residualNet: toDisplay(ritaResidualNet),
      meetsSeniority,
      mode: ritaMode,
      eligibilityNote: ritaEligibilityNote,
    },
    cashflowTimeline,
  };
}

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}
