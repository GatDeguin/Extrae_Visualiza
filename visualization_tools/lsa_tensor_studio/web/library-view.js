const collator = new Intl.Collator('es-AR', { numeric: true, sensitivity: 'base' });
const pageSize = 12;
const datasetNames = { lsat: 'LSA-T', lsa64: 'LSA64' };
const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function partitions(ref) {
  const values = [];
  if (ref.official_split) values.push(`Oficial · ${ref.official_split}`);
  else if (ref.split) values.push(`Paquete · ${ref.split}`);
  if (ref.local_role) values.push(`Local · ${ref.local_role}`);
  return values;
}

function person(ref) {
  if (ref.participant == null) return '';
  return `${ref.corpus === 'LSA-T' ? 'Pista de la grabación' : 'Participante'} ${ref.participant}`;
}

export function referenceSummary(ref = {}) {
  const details = [ref.corpus, ...partitions(ref), person(ref)];
  if (ref.class_id != null) details.push(`Clase ${ref.class_id}`);
  if (ref.repetition != null) details.push(`Repetición ${ref.repetition}`);
  return details.filter(Boolean).join(' · ');
}

export function referenceText(ref = {}) {
  if (!ref.text) return '';
  const kind = ref.task === 'isolated_sign' ? 'Etiqueta' : ref.task === 'translation' ? 'Subtítulo' : 'Texto';
  return `${kind} · ${ref.text}`;
}

export function filterLibrary(items, { corpus = '', split = '', participant = '', query = '' }) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  return items.filter(item => {
    const ref = item.library ?? {};
    if (corpus && (ref.corpus || 'local') !== corpus) return false;
    if (split && !partitions(ref).includes(split)) return false;
    if (participant && person(ref) !== participant) return false;
    const words = normalize([item.name, item.id, ref.text, ref.clip_id, ref.reference_id, ref.recording,
      referenceSummary(ref)].join(' '));
    return terms.every(term => words.includes(term));
  });
}

export function createLibrary(byId, openPackage, formatPackage) {
  let packages;
  let current;
  let page = 0;
  const corpus = byId('library-corpus');
  const split = byId('library-split');
  const participant = byId('library-person');
  const query = byId('library-query');
  const initialDataset = new URL(location.href).searchParams.get('dataset')?.toLowerCase();
  corpus.value = datasetNames[initialDataset] || '';

  function options(select, choices, title) {
    const previous = select.value;
    const values = [...new Set(choices.filter(Boolean))].sort(collator.compare);
    select.replaceChildren(new Option(title, ''), ...values.map(value => new Option(value, value)));
    if (values.includes(previous)) select.value = previous;
  }

  function render() {
    const filtered = filterLibrary(packages ?? [], { corpus: corpus.value, split: split.value,
      participant: participant.value, query: query.value });
    const pages = Math.ceil(filtered.length / pageSize);
    page = Math.max(0, Math.min(pages - 1, page));
    const visible = filtered.slice(page * pageSize, (page + 1) * pageSize);
    byId('library-count').textContent = `${filtered.length} de ${packages?.length ?? 0} paquetes guardados`
      + (pages > 1 ? ` · Página ${page + 1} de ${pages}` : '');
    byId('package-empty').hidden = visible.length > 0;
    byId('package-empty').textContent = packages?.length ? 'No hay coincidencias con estos filtros.' : 'Todavía no hay paquetes guardados.';
    byId('library-pages').hidden = pages <= 1;
    byId('library-prev').disabled = page === 0;
    byId('library-next').disabled = page + 1 >= pages;
    byId('packages').replaceChildren(...visible.map(item => {
      const ref = item.library ?? {};
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.packageId = item.id;
      button.setAttribute('aria-current', String(item.id === current));
      const name = document.createElement('span');
      name.textContent = referenceText(ref) || item.name || item.id;
      const info = document.createElement('small');
      info.textContent = [ref.clip_id, referenceSummary(ref), formatPackage(item)].filter(Boolean).join(' · ');
      button.append(name, info);
      if (ref.corpus) button.title = 'Abrir en el visor de avatares';
      button.addEventListener('click', () => openPackage(item.id, { focus: true, view: ref.corpus ? 'model' : undefined }));
      li.append(button);
      return li;
    }));
  }

  function setOptions() {
    const group = filterLibrary(packages ?? [], { corpus: corpus.value }).map(item => item.library ?? {});
    options(split, group.flatMap(partitions), 'Todas');
    options(participant, group.map(person), 'Todos');
  }

  corpus.addEventListener('change', () => {
    const url = new URL(location.href);
    const slug = Object.keys(datasetNames).find(key => datasetNames[key] === corpus.value);
    if (slug) url.searchParams.set('dataset', slug);
    else url.searchParams.delete('dataset');
    history.replaceState(null, '', url);
    setOptions();
    page = 0;
    render();
  });
  for (const field of [split, participant, query]) {
    field.addEventListener(field === query ? 'input' : 'change', () => { page = 0; render(); });
  }
  byId('library-prev').addEventListener('click', () => { page--; render(); });
  byId('library-next').addEventListener('click', () => { page++; render(); });

  return (items, selected) => {
    if (items === packages && selected === current) return;
    const changed = items !== packages;
    packages = items;
    current = selected;
    if (changed) setOptions();
    render();
  };
}
