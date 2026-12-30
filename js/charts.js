/**
 * SIMFIN — Grafici SVG nativi interattivi (zero dipendenze esterne)
 * Supporta interazione mouse e touch su PC, tablet e smartphone.
 */

import { TFR_BENCHMARK_COLOR } from './funds-data.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function formatEur(value, compact = false) {
  const num = Number(value) || 0;
  if (compact) {
    const abs = Math.abs(num);
    if (abs >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace('.', ',')} M€`;
    if (abs >= 1_000) return `${Math.round(num / 1_000)}k €`;
    return `${Math.round(num)} €`;
  }
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(num);
}

export function formatPct(value, decimals = 2) {
  const num = Number(value) || 0;
  return `${num.toFixed(decimals).replace('.', ',')}%`;
}

function el(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function niceStep(maxVal, ticks = 5) {
  if (maxVal <= 0) return 1000;
  const raw = maxVal / ticks;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / pow;
  let step;
  if (norm <= 1) step = 1;
  else if (norm <= 2) step = 2;
  else if (norm <= 2.5) step = 2.5;
  else if (norm <= 5) step = 5;
  else step = 10;
  return step * pow;
}

/**
 * 1. Grafico lineare evoluzione nel tempo (Montante Netto / Totale con IRPEF / Erosione Costi)
 */
export function renderTimelineChart(container, tooltipEl, results, tfrResult, options = {}) {
  container.innerHTML = '';
  if (!results.length) {
    container.innerHTML = '<div class="chart-empty">Aggiungi almeno un fondo per visualizzare l’andamento.</div>';
    return;
  }

  const {
    metric = 'netPosition', // 'netPosition' | 'totalWealth' | 'costErosion'
    showReal = false,
    showTfr = true,
  } = options;

  const years = results[0].timeline.length;
  const series = results.map((res) => ({
    id: res.fund.uid,
    name: res.fund.name,
    color: res.fund.color,
    dashed: false,
    values: res.timeline.map((pt) => {
      if (metric === 'costErosion') return pt.totalCostErosion;
      if (metric === 'totalWealth') return showReal ? pt.realTotalWealth : pt.totalWealthWithTaxSaving;
      return showReal ? pt.realNetPosition : pt.netPosition;
    }),
  }));

  if (showTfr && tfrResult && metric !== 'costErosion') {
    series.push({
      id: 'tfr_benchmark',
      name: 'TFR in Azienda',
      color: TFR_BENCHMARK_COLOR,
      dashed: true,
      values: tfrResult.timeline.map((pt) => (showReal ? pt.realNetPosition : pt.netPosition)),
    });
  }

  const width = 760;
  const height = 330;
  const pad = { top: 20, right: 24, bottom: 42, left: 68 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxRaw = Math.max(100, ...series.flatMap((s) => s.values));
  const yStep = niceStep(maxRaw, 5);
  const yMax = Math.ceil(maxRaw / yStep) * yStep;

  const xScale = (idx) => pad.left + (years === 1 ? plotW / 2 : (idx / (years - 1)) * plotW);
  const yScale = (val) => pad.top + plotH - (val / yMax) * plotH;

  const svg = el('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': 'Grafico evoluzione temporale del capitale',
  });

  // Defs per leggero gradiente area sul primo fondo
  const defs = el('defs');
  const grad = el('linearGradient', { id: 'leadAreaGrad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.appendChild(el('stop', { offset: '0%', 'stop-color': series[0].color, 'stop-opacity': '0.16' }));
  grad.appendChild(el('stop', { offset: '100%', 'stop-color': series[0].color, 'stop-opacity': '0.01' }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  // Griglia orizzontale e asse Y
  const gridGroup = el('g', { class: 'chart-grid' });
  for (let v = 0; v <= yMax + 1e-6; v += yStep) {
    const y = yScale(v);
    gridGroup.appendChild(el('line', { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: 'grid-line' }));
    gridGroup.appendChild(
      el('text', { x: pad.left - 10, y: y + 4, 'text-anchor': 'end', class: 'axis-label' }, formatEur(v, true))
    );
  }
  svg.appendChild(gridGroup);

  // Asse X (anni) — evita sovrapposizioni vicino all'ultimo anno
  const xTicksCount = Math.min(years, 6);
  const xStep = Math.max(1, Math.ceil((years - 1) / Math.max(1, xTicksCount - 1)));
  const minGapToLast = Math.max(2, Math.ceil(xStep * 0.55));
  const xGroup = el('g', { class: 'chart-x-axis' });
  for (let i = 0; i < years; i++) {
    const yearNum = i + 1;
    const isLast = i === years - 1;
    const isRegular = i === 0 || (yearNum % xStep === 0 && years - yearNum >= minGapToLast);
    if (isLast || isRegular) {
      const x = xScale(i);
      xGroup.appendChild(el('line', { x1: x, y1: pad.top + plotH, x2: x, y2: pad.top + plotH + 5, class: 'axis-tick' }));
      xGroup.appendChild(
        el('text', { x, y: height - 12, 'text-anchor': 'middle', class: 'axis-label' }, `Anno ${yearNum}`)
      );
    }
  }
  svg.appendChild(xGroup);

  // Area sotto la prima serie
  const firstPts = series[0].values.map((v, i) => `${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`).join(' ');
  const areaPath = `M ${xScale(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${firstPts.replace(/ /g, ' L ')} L ${xScale(years - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;
  svg.appendChild(el('path', { d: areaPath, fill: 'url(#leadAreaGrad)' }));

  // Linee delle serie
  series.forEach((s) => {
    const d = s.values
      .map((v, i) => `${i === 0 ? 'M' : 'L'} ${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`)
      .join(' ');
    svg.appendChild(
      el('path', {
        d,
        fill: 'none',
        stroke: s.color,
        'stroke-width': s.dashed ? '2.2' : '2.8',
        'stroke-dasharray': s.dashed ? '6 5' : 'none',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      })
    );
    // Punto finale evidenziato
    const lastIdx = s.values.length - 1;
    svg.appendChild(
      el('circle', {
        cx: xScale(lastIdx),
        cy: yScale(s.values[lastIdx]),
        r: 4,
        fill: s.color,
        stroke: '#ffffff',
        'stroke-width': 1.5,
      })
    );
  });

  // Elementi interattivi crosshair
  const crosshairLine = el('line', {
    x1: pad.left,
    y1: pad.top,
    x2: pad.left,
    y2: pad.top + plotH,
    class: 'crosshair-line',
    opacity: '0',
  });
  svg.appendChild(crosshairLine);

  const dotsGroup = el('g', { opacity: '0' });
  const dots = series.map((s) => {
    const c = el('circle', { cx: 0, cy: 0, r: 5, fill: s.color, stroke: '#ffffff', 'stroke-width': 2 });
    dotsGroup.appendChild(c);
    return c;
  });
  svg.appendChild(dotsGroup);

  // Overlay trasparente per hover/touch
  const overlay = el('rect', {
    x: pad.left,
    y: pad.top,
    width: plotW,
    height: plotH,
    fill: 'transparent',
    style: 'cursor: crosshair; touch-action: pan-y;',
  });
  svg.appendChild(overlay);

  const updateInteraction = (clientX, clientY) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const relX = ((clientX - rect.left) / rect.width) * width;
    const ratio = clamp((relX - pad.left) / plotW, 0, 1);
    const idx = years === 1 ? 0 : Math.round(ratio * (years - 1));
    const cx = xScale(idx);

    crosshairLine.setAttribute('x1', cx);
    crosshairLine.setAttribute('x2', cx);
    crosshairLine.setAttribute('opacity', '1');
    dotsGroup.setAttribute('opacity', '1');

    series.forEach((s, sIdx) => {
      dots[sIdx].setAttribute('cx', cx);
      dots[sIdx].setAttribute('cy', yScale(s.values[idx]));
    });

    const rowsHtml = series
      .slice()
      .sort((a, b) => b.values[idx] - a.values[idx])
      .map(
        (s) => `
        <div class="tt-row">
          <span class="tt-dot" style="background:${s.color}"></span>
          <span class="tt-name">${escapeHtml(s.name)}</span>
          <strong class="tt-val">${formatEur(s.values[idx])}</strong>
        </div>`
      )
      .join('');

    tooltipEl.innerHTML = `<div class="tt-title">Anno ${idx + 1}</div>${rowsHtml}`;
    tooltipEl.hidden = false;
    positionTooltip(tooltipEl, container, clientX, clientY);
  };

  const hideInteraction = () => {
    crosshairLine.setAttribute('opacity', '0');
    dotsGroup.setAttribute('opacity', '0');
    tooltipEl.hidden = true;
  };

  overlay.addEventListener('pointermove', (e) => updateInteraction(e.clientX, e.clientY));
  overlay.addEventListener('pointerdown', (e) => updateInteraction(e.clientX, e.clientY));
  overlay.addEventListener('pointerleave', hideInteraction);

  container.appendChild(svg);

  // Legenda compatta serie temporali
  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  legend.innerHTML = series
    .map(
      (s) => `
      <span class="legend-item">
        <span class="legend-line ${s.dashed ? 'legend-line-dashed' : ''}" style="border-color:${s.color}"></span>
        ${escapeHtml(s.name)}
      </span>`
    )
    .join('');
  container.appendChild(legend);
}

/**
 * 2. Grafico a barre orizzontali impilate: Scomposizione del valore finale
 */
export function renderBreakdownChart(container, tooltipEl, results, tfrResult, options = {}) {
  container.innerHTML = '';
  if (!results.length) {
    container.innerHTML = '<div class="chart-empty">Nessuno scenario da scomporre.</div>';
    return;
  }

  const { showTfr = true } = options;

  const segmentsMeta = [
    { key: 'workerNet', label: 'Esborso netto lavoratore', color: '#2563eb' },
    { key: 'taxSaving', label: 'Risparmio IRPEF', color: '#0ea5e9' },
    { key: 'employer', label: 'Contributo datore', color: '#10b981' },
    { key: 'tfr', label: 'TFR conferito', color: '#6366f1' },
    { key: 'returns', label: 'Rendimenti netti (al netto tasse uscita)', color: '#f59e0b' },
  ];

  const rows = results.map((res) => {
    const s = res.summary;
    // Scomposizione del patrimonio complessivo (montante netto + beneficio IRPEF):
    // Usiamo base positiva coerente con il totale finale
    const workerOutlay = Math.max(0, s.cumWorker - s.cumTaxSaving);
    const taxBenefit = Math.max(0, s.taxBenefitValue);
    const employer = Math.max(0, s.cumEmployer);
    const tfr = Math.max(0, s.cumTfr);
    const totalTarget = Math.max(0, s.totalWealthWithTaxSaving);
    const returnsNetAfterExit = Math.max(0, totalTarget - workerOutlay - taxBenefit - employer - tfr);

    return {
      name: res.fund.name,
      total: totalTarget,
      costErosion: s.totalCostErosion,
      values: {
        workerNet: workerOutlay,
        taxSaving: taxBenefit,
        employer,
        tfr,
        returns: returnsNetAfterExit,
      },
    };
  });

  if (showTfr && tfrResult) {
    const ts = tfrResult.summary;
    const tfrCapNet = Math.max(0, ts.cumTfr - ts.exitTax);
    const revalNet = Math.max(0, ts.netPosition - tfrCapNet);
    rows.push({
      name: 'TFR in Azienda',
      total: ts.netPosition,
      costErosion: 0,
      values: {
        workerNet: 0,
        taxSaving: 0,
        employer: 0,
        tfr: tfrCapNet,
        returns: revalNet,
      },
    });
  }

  const maxTotal = Math.max(100, ...rows.map((r) => r.total));

  const wrapper = document.createElement('div');
  wrapper.className = 'breakdown-bars';

  rows.forEach((row) => {
    const item = document.createElement('div');
    item.className = 'breakdown-row';

    const header = document.createElement('div');
    header.className = 'breakdown-header';
    header.innerHTML = `
      <span class="breakdown-name">${escapeHtml(row.name)}</span>
      <span class="breakdown-total">
        <strong>${formatEur(row.total)}</strong>
        ${row.costErosion > 0 ? `<small class="cost-tag">Costi composti: −${formatEur(row.costErosion)}</small>` : ''}
      </span>
    `;

    const track = document.createElement('div');
    track.className = 'breakdown-track';

    segmentsMeta.forEach((seg) => {
      const val = row.values[seg.key];
      if (val <= 0) return;
      const pctOfMax = (val / maxTotal) * 100;
      const pctOfRow = row.total > 0 ? (val / row.total) * 100 : 0;

      const bar = document.createElement('div');
      bar.className = 'breakdown-seg';
      bar.style.width = `${pctOfMax.toFixed(2)}%`;
      bar.style.background = seg.color;
      bar.setAttribute('tabindex', '0');
      bar.setAttribute('aria-label', `${row.name} - ${seg.label}: ${formatEur(val)}`);

      const showTip = (e) => {
        tooltipEl.innerHTML = `
          <div class="tt-title">${escapeHtml(row.name)}</div>
          <div class="tt-row">
            <span class="tt-dot" style="background:${seg.color}"></span>
            <span class="tt-name">${seg.label}</span>
            <strong class="tt-val">${formatEur(val)} (${formatPct(pctOfRow, 1)})</strong>
          </div>
          ${row.costErosion > 0 ? `<div class="tt-sub">Impatto cumulato costi: −${formatEur(row.costErosion)}</div>` : ''}
        `;
        tooltipEl.hidden = false;
        const clientX = e.clientX || bar.getBoundingClientRect().left + 20;
        const clientY = e.clientY || bar.getBoundingClientRect().top;
        positionTooltip(tooltipEl, container, clientX, clientY);
      };

      bar.addEventListener('pointermove', showTip);
      bar.addEventListener('pointerdown', showTip);
      bar.addEventListener('pointerleave', () => {
        tooltipEl.hidden = true;
      });

      track.appendChild(bar);
    });

    item.appendChild(header);
    item.appendChild(track);
    wrapper.appendChild(item);
  });

  // Legenda compatta
  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  legend.innerHTML = segmentsMeta
    .map(
      (s) => `
      <span class="legend-item">
        <span class="legend-swatch" style="background:${s.color}"></span>
        ${s.label}
      </span>`
    )
    .join('');

  container.appendChild(wrapper);
  container.appendChild(legend);
}

/**
 * 3. Grafico ISC COVIP simulato (2, 5, 10, 35 anni)
 */
export function renderIscChart(container, tooltipEl, results) {
  container.innerHTML = '';
  if (!results.length) {
    container.innerHTML = '<div class="chart-empty">Nessun fondo selezionato.</div>';
    return;
  }

  const horizons = [2, 5, 10, 35];
  const width = 760;
  const height = 280;
  const pad = { top: 24, right: 20, bottom: 42, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const allVals = results.flatMap((r) => horizons.map((h) => r.isc[h] || 0));
  const maxVal = Math.max(1.0, ...allVals);
  const yStep = niceStep(maxVal, 4);
  const yMax = Math.ceil(maxVal / yStep) * yStep;

  const yScale = (val) => pad.top + plotH - (val / yMax) * plotH;

  const svg = el('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': 'Confronto ISC COVIP simulato a 2, 5, 10 e 35 anni',
  });

  // Griglia Y
  for (let v = 0; v <= yMax + 1e-6; v += yStep) {
    const y = yScale(v);
    svg.appendChild(el('line', { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: 'grid-line' }));
    svg.appendChild(
      el('text', { x: pad.left - 8, y: y + 4, 'text-anchor': 'end', class: 'axis-label' }, formatPct(v, 1))
    );
  }

  // Linea riferimento media negoziali (0.45%) se nel range
  const hasRefLine = yMax >= 0.6;
  if (hasRefLine) {
    const refY = yScale(0.45);
    svg.appendChild(
      el('line', {
        x1: pad.left,
        y1: refY,
        x2: width - pad.right,
        y2: refY,
        stroke: '#0e9f6e',
        'stroke-width': '1.4',
        'stroke-dasharray': '5 4',
        opacity: '0.75',
      })
    );
  }

  const groupW = plotW / horizons.length;
  const nFunds = results.length;
  const maxBarW = 36;
  const barGap = 6;
  const barW = Math.min(maxBarW, (groupW * 0.72 - barGap * (nFunds - 1)) / nFunds);
  const totalBarsW = nFunds * barW + (nFunds - 1) * barGap;

  horizons.forEach((h, gIdx) => {
    const groupStart = pad.left + gIdx * groupW + (groupW - totalBarsW) / 2;
    const centerX = pad.left + gIdx * groupW + groupW / 2;

    svg.appendChild(
      el('text', { x: centerX, y: height - 14, 'text-anchor': 'middle', class: 'axis-label' }, `${h} anni`)
    );

    results.forEach((res, fIdx) => {
      const val = res.isc[h] || 0;
      const x = groupStart + fIdx * (barW + barGap);
      const y = yScale(val);
      const barH = Math.max(2, pad.top + plotH - y);

      const rect = el('rect', {
        x,
        y,
        width: barW,
        height: barH,
        rx: 4,
        fill: res.fund.color,
        class: 'isc-bar',
      });

      const showTip = (e) => {
        tooltipEl.innerHTML = `
          <div class="tt-title">ISC COVIP a ${h} anni</div>
          <div class="tt-row">
            <span class="tt-dot" style="background:${res.fund.color}"></span>
            <span class="tt-name">${escapeHtml(res.fund.name)}</span>
            <strong class="tt-val">${formatPct(val, 2)}</strong>
          </div>
          <div class="tt-sub">TER: ${formatPct(res.fund.terPct, 2)} · Quota fissa: ${formatEur(res.fund.annualFixedFee)}/a</div>
        `;
        tooltipEl.hidden = false;
        positionTooltip(tooltipEl, container, e.clientX, e.clientY);
      };

      rect.addEventListener('pointermove', showTip);
      rect.addEventListener('pointerdown', showTip);
      rect.addEventListener('pointerleave', () => {
        tooltipEl.hidden = true;
      });

      svg.appendChild(rect);

      // Etichetta numerica sopra barra se c'è spazio
      if (barW >= 22) {
        svg.appendChild(
          el(
            'text',
            { x: x + barW / 2, y: y - 5, 'text-anchor': 'middle', class: 'bar-value-label' },
            formatPct(val, 2)
          )
        );
      }
    });
  });

  container.appendChild(svg);

  // Legenda ISC con linea riferimento
  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  legend.innerHTML =
    results
      .map(
        (res) => `
      <span class="legend-item">
        <span class="legend-swatch" style="background:${res.fund.color}"></span>
        ${escapeHtml(res.fund.name)}
      </span>`
      )
      .join('') +
    (hasRefLine
      ? `<span class="legend-item">
          <span class="legend-line legend-line-dashed" style="border-color:#0e9f6e"></span>
          Rif. media negoziali (~0,45%)
        </span>`
      : '');
  container.appendChild(legend);
}

/**
 * 4. Grafico comparativo flussi cumulati in fase di uscita (Capitale 100% vs Rendita vs RITA)
 */
export function renderExitCashflowChart(container, tooltipEl, exitSim) {
  container.innerHTML = '';
  if (!exitSim || !exitSim.cashflowTimeline?.length) {
    container.innerHTML = '<div class="chart-empty">Nessun dato di uscita disponibile.</div>';
    return;
  }

  const timeline = exitSim.cashflowTimeline;
  const maxYear = timeline[timeline.length - 1].year;

  const series = [
    {
      name: 'Capitale 100% (immediato)',
      color: '#0f62fe',
      dashed: true,
      values: timeline.map((p) => p.capitalCum),
    },
    {
      name: `Rendita (${exitSim.annuity.label})`,
      color: '#0e9f6e',
      dashed: false,
      values: timeline.map((p) => p.annuityCum),
    },
    {
      name: `RITA (${exitSim.rita.years} anni, ${Math.round(exitSim.rita.sharePct)}%)`,
      color: '#d97706',
      dashed: false,
      values: timeline.map((p) => p.ritaCum),
    },
  ];

  const width = 760;
  const height = 270;
  const pad = { top: 20, right: 24, bottom: 40, left: 68 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxRaw = Math.max(100, ...series.flatMap((s) => s.values));
  const yStep = niceStep(maxRaw, 4);
  const yMax = Math.ceil(maxRaw / yStep) * yStep;

  const xScale = (yr) => pad.left + (maxYear === 0 ? 0 : (yr / maxYear) * plotW);
  const yScale = (val) => pad.top + plotH - (val / yMax) * plotH;

  const svg = el('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'chart-svg',
    role: 'img',
    'aria-label': 'Confronto incasso cumulato tra Capitale, Rendita e RITA',
  });

  // Griglia Y
  for (let v = 0; v <= yMax + 1e-6; v += yStep) {
    const y = yScale(v);
    svg.appendChild(el('line', { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: 'grid-line' }));
    svg.appendChild(
      el('text', { x: pad.left - 10, y: y + 4, 'text-anchor': 'end', class: 'axis-label' }, formatEur(v, true))
    );
  }

  // Asse X (anni dall'uscita)
  const xStep = Math.max(1, Math.ceil(maxYear / 5));
  for (let yr = 0; yr <= maxYear; yr++) {
    const isLast = yr === maxYear;
    const isReg = yr === 0 || (yr % xStep === 0 && maxYear - yr >= Math.max(2, Math.ceil(xStep * 0.55)));
    if (isLast || isReg) {
      const x = xScale(yr);
      svg.appendChild(el('line', { x1: x, y1: pad.top + plotH, x2: x, y2: pad.top + plotH + 5, class: 'axis-tick' }));
      svg.appendChild(
        el('text', { x, y: height - 12, 'text-anchor': 'middle', class: 'axis-label' }, yr === 0 ? 'Uscita' : `+${yr}a`)
      );
    }
  }

  // Linee
  series.forEach((s) => {
    const d = s.values
      .map((v, i) => `${i === 0 ? 'M' : 'L'} ${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`)
      .join(' ');
    svg.appendChild(
      el('path', {
        d,
        fill: 'none',
        stroke: s.color,
        'stroke-width': s.dashed ? '2.2' : '2.8',
        'stroke-dasharray': s.dashed ? '6 5' : 'none',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      })
    );
  });

  // Evidenzia punto di pareggio (break-even) rendita vs capitale se dentro l'orizzonte
  const be = exitSim.annuity.breakEvenYears;
  if (Number.isFinite(be) && be > 0 && be <= maxYear) {
    const bx = xScale(be);
    const by = yScale(exitSim.capital.net100);
    svg.appendChild(
      el('line', {
        x1: bx,
        y1: by,
        x2: bx,
        y2: pad.top + plotH,
        stroke: '#0e9f6e',
        'stroke-width': '1.2',
        'stroke-dasharray': '3 3',
        opacity: '0.75',
      })
    );
    svg.appendChild(
      el('circle', {
        cx: bx,
        cy: by,
        r: 5,
        fill: '#0e9f6e',
        stroke: '#ffffff',
        'stroke-width': 2,
      })
    );
  }

  // Crosshair interattivo
  const crosshairLine = el('line', {
    x1: pad.left,
    y1: pad.top,
    x2: pad.left,
    y2: pad.top + plotH,
    class: 'crosshair-line',
    opacity: '0',
  });
  svg.appendChild(crosshairLine);

  const dotsGroup = el('g', { opacity: '0' });
  const dots = series.map((s) => {
    const c = el('circle', { cx: 0, cy: 0, r: 4.5, fill: s.color, stroke: '#ffffff', 'stroke-width': 1.8 });
    dotsGroup.appendChild(c);
    return c;
  });
  svg.appendChild(dotsGroup);

  const overlay = el('rect', {
    x: pad.left,
    y: pad.top,
    width: plotW,
    height: plotH,
    fill: 'transparent',
    style: 'cursor: crosshair; touch-action: pan-y;',
  });
  svg.appendChild(overlay);

  const updateInteraction = (clientX, clientY) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const relX = ((clientX - rect.left) / rect.width) * width;
    const ratio = clamp((relX - pad.left) / plotW, 0, 1);
    const yr = Math.round(ratio * maxYear);
    const cx = xScale(yr);

    crosshairLine.setAttribute('x1', cx);
    crosshairLine.setAttribute('x2', cx);
    crosshairLine.setAttribute('opacity', '1');
    dotsGroup.setAttribute('opacity', '1');

    series.forEach((s, idx) => {
      dots[idx].setAttribute('cx', cx);
      dots[idx].setAttribute('cy', yScale(s.values[yr]));
    });

    const rowsHtml = series
      .map(
        (s) => `
        <div class="tt-row">
          <span class="tt-dot" style="background:${s.color}"></span>
          <span class="tt-name">${escapeHtml(s.name)}</span>
          <strong class="tt-val">${formatEur(s.values[yr])}</strong>
        </div>`
      )
      .join('');

    tooltipEl.innerHTML = `<div class="tt-title">${yr === 0 ? 'Momento uscita (Anno 0)' : `Dopo ${yr} ${yr === 1 ? 'anno' : 'anni'} dall’uscita`}</div>${rowsHtml}`;
    tooltipEl.hidden = false;
    positionTooltip(tooltipEl, container, clientX, clientY);
  };

  const hideInteraction = () => {
    crosshairLine.setAttribute('opacity', '0');
    dotsGroup.setAttribute('opacity', '0');
    tooltipEl.hidden = true;
  };

  overlay.addEventListener('pointermove', (e) => updateInteraction(e.clientX, e.clientY));
  overlay.addEventListener('pointerdown', (e) => updateInteraction(e.clientX, e.clientY));
  overlay.addEventListener('pointerleave', hideInteraction);

  container.appendChild(svg);

  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  legend.innerHTML =
    series
      .map(
        (s) => `
      <span class="legend-item">
        <span class="legend-line ${s.dashed ? 'legend-line-dashed' : ''}" style="border-color:${s.color}"></span>
        ${escapeHtml(s.name)}
      </span>`
      )
      .join('') +
    (Number.isFinite(be)
      ? `<span class="legend-item">
          <span class="legend-swatch" style="background:#0e9f6e;border-radius:999px;"></span>
          Pareggio Rendita vs Capitale: ~${be.toFixed(1).replace('.', ',')} anni
        </span>`
      : '');
  container.appendChild(legend);
}

function positionTooltip(tooltipEl, container, clientX, clientY) {
  const cRect = container.getBoundingClientRect();
  const tRect = tooltipEl.getBoundingClientRect();
  let left = clientX - cRect.left + 14;
  let top = clientY - cRect.top - tRect.height - 10;

  if (left + tRect.width > cRect.width - 8) {
    left = clientX - cRect.left - tRect.width - 14;
  }
  if (left < 8) left = 8;
  if (top < 8) top = clientY - cRect.top + 16;

  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${top}px`;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}
