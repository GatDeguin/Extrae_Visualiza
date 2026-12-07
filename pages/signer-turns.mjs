const draftKey = 'slt-lsa-response-draft/1';
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/u.test(value);
const validDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
const views = new Set(['video','avatar','tensors']);
const engines = new Set(['device','studio']);
const kinds = new Set(['all','phrase','label']);

export function replyUrl(origin, selection, {focus,render} = {}) {
  const url = new URL('/explorar/?entrada=voz&turn=1', origin);
  if (focus && focus !== 'avatar') url.searchParams.set('vista',focus);
  if (render === 'cpu' || render === 'webgl') url.searchParams.set('render',render);
  if (views.has(selection?.view)) url.searchParams.set('turn_view',selection.view);
  if (validId(selection?.id)) {
    url.searchParams.set('turn_package',selection.id);
    for (const field of ['points','tensor']) {
      if (validDigest(selection[field])) url.searchParams.set('turn_'+field,selection[field]);
    }
    if (Number.isSafeInteger(selection.slot) && selection.slot >= 0) url.searchParams.set('turn_slot',String(selection.slot));
  }
  return url;
}

export function returnFrame(params) {
  const points = params.get('turn_points');
  const slot = params.get('turn_slot');
  return {points:validDigest(points) ? points : null, slot:/^\d{1,9}$/u.test(slot ?? '') ? Number(slot) : 0};
}

function sealedTake(params) {
  const id = params.get('turn_package');
  const points = params.get('turn_points');
  const tensor = params.get('turn_tensor');
  if (validId(id) && (points === null || validDigest(points)) && (tensor === null || validDigest(tensor))) {
    return {id,points,tensor};
  }
  return null;
}

export function turnKey(source) {
  const take = sealedTake(source.searchParams);
  return JSON.stringify(take ? [take.id,take.points,take.tensor] : []);
}

export function returnToLsa(source) {
  const url = new URL('/#module-lsa-espanol',source.origin);
  const params = source.searchParams;
  const take = sealedTake(params);
  if (take) {
    url.searchParams.set('package',take.id);
    if (take.points) url.searchParams.set('turn_points',take.points);
    if (take.tensor) url.searchParams.set('tensor_sha256',take.tensor);
    url.searchParams.set('turn_slot',String(returnFrame(params).slot));
  }
  const view = params.get('turn_view');
  url.searchParams.set('view',views.has(view) ? view : 'video');
  const render = params.get('render');
  if (render === 'cpu' || render === 'webgl') url.searchParams.set('render',render);
  const focus = params.get('vista');
  if (focus && /^[a-z-]{1,30}$/u.test(focus)) url.searchParams.set('vista',focus);
  return url;
}

export function parkDraft(storage, {text,kind,engine,awaitingText}, context = '') {
  try {
    storage.setItem(draftKey,JSON.stringify({text,kind,engine,awaitingText,context}));
    return true;
  } catch {
    return false;
  }
}

export function takeDraft(storage, context = '') {
  const raw = storage.getItem(draftKey);
  if (raw === null) return null;
  try {
    const {text,kind,engine,awaitingText,context:savedContext} = JSON.parse(raw);
    if (savedContext !== context) return null;
    storage.removeItem(draftKey);
    if (typeof text === 'string' && kinds.has(kind) && engines.has(engine) && typeof awaitingText === 'boolean') {
      return {text,kind,engine,awaitingText};
    }
  } catch { /* Solo un borrador válido se vuelve a abrir. */ }
  return null;
}
