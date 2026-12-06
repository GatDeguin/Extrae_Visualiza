const STATES = ['Sin comprobar', 'Con pérdida', 'Disponible'];
const GROUPS = [['pose', 0, 33], ['left', 33, 54], ['right', 54, 75]];
const COUNT = 75;

export function validateWorldTransitions(sequence) {
  for (const [slot, frame] of sequence.frames.entries()) {
    if (!Object.hasOwn(frame, 'world_transition')) continue;
    const states = frame.world_transition;
    if (!Array.isArray(states) || states.length !== COUNT ||
        Array.from(states).some(state => !Number.isInteger(state) || state < 0 || state > 2)) {
      throw Error(`Continuidad WORLD inválida en el cuadro ${frame.index ?? slot}.`);
    }
  }
}

export function countWorldTransitions(states) {
  if (states === undefined) return null;
  return Object.fromEntries(GROUPS.map(([group, start, end]) => {
    const counts = [0, 0, 0];
    for (let i = start; i < end; i++) counts[states[i]]++;
    return [group, counts];
  }));
}

export function worldTransitionAtPoint(states, index) {
  if (!states || !Number.isInteger(index) || index < 0 || index > 552 || (index >= 33 && index < 511)) return null;
  return states[index < 33 ? index : index - 478];
}

export function setupWorldTransition(panel) {
  const byId = suffix => panel.querySelector(`#world-transition-${suffix}`);
  const status = byId('status'), table = byId('table'), point = byId('point'), label = byId('point-state');
  const cells = Object.fromEntries(GROUPS.map(([group]) => [group,
    ['unchecked', 'loss', 'complete'].map(state => byId(`${group}-${state}`))]));
  let sequence = null, slot = null;

  function render() {
    if (!panel.open || !sequence || slot === null) return;
    const frame = sequence.frames[slot];
    const states = frame.world_transition;
    const counts = countWorldTransitions(states);
    table.hidden = !counts;
    point.disabled = !counts;
    status.textContent = counts ? `Intervalo hasta el cuadro ${frame.index}.`
      : 'La secuencia no registra continuidad WORLD para este cuadro.';
    if (!counts) {
      label.textContent = '—';
      return;
    }
    for (const [group, nums] of Object.entries(counts)) {
      cells[group].forEach((cell, index) => {cell.textContent = String(nums[index]);});
    }
    const state = worldTransitionAtPoint(states, point.valueAsNumber);
    label.textContent = state === null ? 'Elegí un índice de pose o manos.' : STATES[state];
  }

  panel.addEventListener('toggle', render);
  point.addEventListener('input', render);
  return {
    setSequence(next) {
      sequence = next;
      slot = null;
      panel.hidden = !sequence;
      table.hidden = true;
      point.disabled = true;
      status.textContent = '';
      label.textContent = '—';
    },
    showFrame(next) {
      if (slot === next) return;
      slot = next;
      render();
    },
  };
}
