// Regras do jogo: funções puras, sem rede nem tela.
export const PTS = { hit: 3, vote: 2, fool: 1 };
export const MIN_PLAYERS = 3;
const MAX_TEXT = 400;

export const normalize = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clean = (t, n) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export function newRoom(code, pid, name) {
  const s = {
    v: 1, code, epoch: 1, seq: 1, host: pid, phase: 'lobby', round: 0, owner: null, next: null,
    players: {}, acks: {}, truth: '', answers: {}, hits: [], options: [], votes: {}, gains: {},
  };
  addPlayer(s, pid, name);
  return s;
}

export const active = s => Object.values(s.players).filter(p => !p.left).sort((a, b) => a.order - b.order);
export const voters = s => active(s).filter(p => p.id !== s.owner && !s.hits.includes(p.id));
export const ownOption = (s, pid) => s.options.find(o => o.authors.includes(pid));

function addPlayer(s, id, name) {
  name = clean(name, 18) || 'Sem nome';
  const taken = new Set(active(s).filter(p => p.id !== id).map(p => p.name.toLowerCase()));
  let unique = name;
  for (let i = 2; taken.has(unique.toLowerCase()); i++) unique = `${name} ${i}`;
  const old = s.players[id];
  if (old) { old.name = unique; old.left = false; return; }
  const order = Object.values(s.players).reduce((m, p) => Math.max(m, p.order + 1), 0);
  s.players[id] = { id, name: unique, order, score: 0, left: false };
}

// Próximo dono: segue a ordem de entrada e dá preferência a quem está conectado.
export function nextOwner(s, online) {
  const list = active(s);
  if (!list.length) return null;
  if (s.next && list.some(p => p.id === s.next)) return s.next;
  const from = s.owner ? s.players[s.owner].order : -1;
  const ring = [...list.filter(p => p.order > from), ...list.filter(p => p.order <= from)];
  return (ring.find(p => !online || online.has(p.id)) || ring[0]).id;
}

function startRound(s, ctx) {
  if (active(s).length < MIN_PLAYERS) return false;
  s.owner = nextOwner(s, ctx.online);
  s.next = null;
  s.round++;
  clearRound(s);
  s.phase = 'write';
}
function clearRound(s) {
  Object.assign(s, { truth: '', answers: {}, hits: [], options: [], votes: {}, gains: {} });
}

function buildOptions(s, rand) {
  // Respostas iguais viram uma só opção, com todos os autores.
  const groups = new Map();
  for (const [pid, text] of Object.entries(s.answers)) {
    if (s.hits.includes(pid)) continue;
    const key = normalize(text) || text;
    if (groups.has(key)) groups.get(key).authors.push(pid);
    else groups.set(key, { text, authors: [pid], truth: false });
  }
  const list = [...groups.values(), { text: s.truth, authors: [], truth: true }];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  s.options = list.map((o, i) => ({ id: i, ...o }));
}

function finishRound(s) {
  const g = {};
  const add = (pid, kind, n) => {
    if (!s.players[pid]) return;
    (g[pid] ||= { hit: 0, vote: 0, fool: 0 })[kind] += n;
    s.players[pid].score += n;
  };
  s.hits.forEach(pid => add(pid, 'hit', PTS.hit));
  for (const [pid, id] of Object.entries(s.votes)) {
    const o = s.options[id];
    if (o.truth) add(pid, 'vote', PTS.vote);
    else o.authors.forEach(a => add(a, 'fool', PTS.fool));
  }
  s.gains = g;
  s.phase = 'result';
}

// Aplica uma ação e altera `s`. Devolve false quando a ação não vale agora.
export function apply(s, pid, a, ctx = {}) {
  const rand = ctx.rand || Math.random;
  if (a.t === 'join') return addPlayer(s, pid, a.name);
  const me = s.players[pid];
  if (!me || me.left) return false;
  // Ação atrasada de outra rodada não pode afetar a rodada atual.
  if (a.r !== undefined && a.r !== s.round) return false;
  const isOwner = pid === s.owner, isHost = pid === s.host, boss = isOwner || isHost;

  switch (a.t) {
    case 'leave': me.left = true; return;
    case 'kick':
      if (!isHost || !s.players[a.id] || a.id === pid) return false;
      s.players[a.id].left = true;
      return;
    case 'setNext':
      if (!boss || !['lobby', 'result'].includes(s.phase) || !s.players[a.id] || s.players[a.id].left) return false;
      s.next = a.id;
      return;
    case 'start':
      if (!isHost || s.phase !== 'lobby') return false;
      return startRound(s, ctx);
    case 'answer': {
      const text = clean(a.text, MAX_TEXT);
      if (s.phase !== 'write' || !text) return false;
      if (isOwner) s.truth = text; else s.answers[pid] = text;
      return;
    }
    case 'close':
      if (!isOwner || s.phase !== 'write' || !s.truth || !Object.keys(s.answers).length) return false;
      s.phase = 'judge';
      return;
    case 'reopen':
      if (!isOwner || s.phase !== 'judge') return false;
      s.phase = 'write';
      return;
    case 'mark': {
      if (!isOwner || s.phase !== 'judge' || !Array.isArray(a.ids)) return false;
      s.hits = [...new Set(a.ids)].filter(id => id in s.answers);
      buildOptions(s, rand);
      // Sem nenhuma escolha de verdade a fazer, a votação só daria pontos de graça.
      const choice = voters(s).some(p => s.options.filter(o => !o.authors.includes(p.id)).length > 1);
      if (choice) s.phase = 'vote'; else finishRound(s);
      return;
    }
    case 'vote': {
      const o = s.options[a.o];
      if (s.phase !== 'vote' || !o || o.authors.includes(pid) || !voters(s).some(p => p.id === pid)) return false;
      s.votes[pid] = o.id;
      return;
    }
    case 'reveal':
      if (!isOwner || s.phase !== 'vote' || !Object.keys(s.votes).length) return false;
      finishRound(s);
      return;
    case 'next':
      if (!boss || s.phase !== 'result') return false;
      return startRound(s, ctx);
    case 'skip':
      if (!boss || !['write', 'judge', 'vote'].includes(s.phase)) return false;
      return startRound(s, ctx);
    case 'end':
      if (!isHost || s.phase === 'lobby' || s.phase === 'end') return false;
      s.phase = 'end';
      return;
    case 'again':
      if (!isHost || s.phase !== 'end') return false;
      Object.values(s.players).forEach(p => { p.score = 0; });
      clearRound(s);
      s.owner = s.next = null;
      s.phase = 'lobby';
      return;
  }
  return false;
}
