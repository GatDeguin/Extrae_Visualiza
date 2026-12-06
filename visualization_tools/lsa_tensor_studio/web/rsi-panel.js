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

export function statusFromReceipt(data) {
  const count = value => Number.isSafeInteger(value) && value >= 0;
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
      if (current === version) output.textContent = `${result.title}. ${result.detail} ${result.next}`;
    } catch (error) {
      if (current === version) output.textContent = error instanceof SyntaxError
        ? 'El recibo RSI no contiene JSON válido.' : error.message;
    }
  });
}
