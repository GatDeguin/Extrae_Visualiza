const labels = new Map(Object.entries({
  waiting_pairs: 'En espera de pares revisados',
  waiting_fit: 'En espera del ensayo de ajuste',
  fit_rejected: 'El ajuste no superó los controles',
  waiting_dev: 'En espera de la evaluación de desarrollo',
  dev_ranking_failed: 'La preferencia visual no se sostuvo en desarrollo',
  dev_text_failed: 'El texto libre no conservó el contraste',
  candidate_review: 'Candidato pendiente de revisión independiente',
  budget_slice_exhausted: 'Punto de reanudación guardado',
  campaign_budget_exhausted: 'Presupuesto de campaña agotado',
}));

const probeLabels = new Map(Object.entries({
  fit_rejected: 'Sonda H553 detenida en ajuste',
  development_rank_failed: 'Sonda H553 detenida en desarrollo',
  development_generation_failed: 'Sonda H553 sin texto completo',
  waiting_output_review: 'Sonda H553 pendiente de lectura',
}));
const count = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function probeStatus(data) {
  const train = data.evidence?.train?.ranking, dev = data.evidence?.dev?.ranking;
  const opensDev = data.status !== 'fit_rejected';
  const rankedDev = ['development_generation_failed', 'waiting_output_review'].includes(data.status);
  if (!probeLabels.has(data.status) || !digest(data.checkpoint_sha256) || !digest(data.recipe_sha256)
      || data.reserve_opened !== false || !count(data.optimizer_steps) || !count(train?.pairs)
      || !Array.isArray(data.history) || !data.history.every(epoch => count(epoch?.batches))
      || data.history.reduce((total, epoch) => total + epoch.batches, 0) !== data.optimizer_steps
      || train.ranked !== opensDev || (opensDev ? !count(dev?.pairs) || dev.ranked !== rankedDev : dev !== undefined)
      || (rankedDev && !digest(data.output_review_sha256))) {
    throw new Error('El recibo de la sonda H553 no coincide con su contrato.');
  }
  const episodes = opensDev ? ` y ${dev.pairs} en desarrollo` : '';
  const energySummary = [];
  for (const [split, label] of [['train', 'ajuste'], ['dev', 'desarrollo']]) {
    const splitEvidence = data.evidence?.[split];
    if (splitEvidence?.energy_timing === undefined) continue;
    const summary = splitEvidence.energy_timing?.summary;
    if (!count(summary?.pairs) || summary.pairs !== splitEvidence.ranking?.pairs
        || !count(summary.evaluable_pairs) || !count(summary.ordered_advantage_pairs)
        || summary.evaluable_pairs > summary.pairs || summary.ordered_advantage_pairs > summary.evaluable_pairs) {
      throw new Error('El control de energía de la sonda H553 no coincide con su contrato.');
    }
    energySummary.push(summary.evaluable_pairs
      ? `Energía desfasada con ${summary.evaluable_pairs} de ${summary.pairs} pares evaluables y ${summary.ordered_advantage_pairs} con ventaja del orden original en ${label}.`
      : `Energía desfasada sin cobertura suficiente en ${label} (${summary.evaluable_pairs} de ${summary.pairs} pares evaluables).`);
  }
  return {title: probeLabels.get(data.status),
    detail: [`${data.optimizer_steps} actualizaciones. ${train.pairs} pares en ajuste${episodes}.`, ...energySummary].join(' '),
    next: data.status === 'waiting_output_review' ? 'Falta la adjudicación de las salidas experimentales.' : ''};
}

export function statusFromReceipt(data) {
  if (data?.schema === 'slt-lsa-controlled-probe-receipt/1') return probeStatus(data);
  if (data?.schema !== 'slt-lsa-rsi-cycle/1' || !labels.has(data.state)
      || typeof data.ledger_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.ledger_sha256)
      || !count(data.steps_used) || !count(data.step_budget) || data.steps_used > data.step_budget
      || data.reserve_opened !== false || data.promotion !== 'none'
      || typeof data.next?.instruction !== 'string' || !data.next.instruction.trim()) {
    throw new Error('Elegí un recibo ultimo.json del bucle RSI local.');
  }
  const census = data.census;
  const coverage = count(census?.train?.candidate_count) && count(census?.dev?.candidate_count)
    ? ` Candidatos por subtítulo: ${census.train.candidate_count} en ajuste y ${census.dev.candidate_count} en desarrollo.` : '';
  const families = data.reviewed_families;
  const admitted = count(families?.train) && count(families?.dev)
    ? ` Hay ${families.train} familias admitidas en ajuste y ${families.dev} en desarrollo.` : '';
  return {
    title: labels.get(data.state),
    detail: `${data.steps_used} de ${data.step_budget} acciones registradas.${coverage}${admitted}`,
    next: data.next.instruction,
  };
}

export function mountRsiPanel(panel) {
  const input = panel.querySelector('input');
  const output = panel.querySelector('[role=status]');
  let version = 0;
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const current = ++version;
    try {
      const result = statusFromReceipt(JSON.parse(await file.text()));
      if (current === version) output.textContent = [`${result.title}.`, result.detail, result.next].filter(Boolean).join(' ');
    } catch (error) {
      if (current === version) output.textContent = error instanceof SyntaxError
        ? 'El recibo RSI no contiene JSON válido.' : error.message;
    }
  });
}
