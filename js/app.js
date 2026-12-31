import { Room, makeCode, CODE_LEN } from './room.js';
import { active, voters, ownOption, normalize, nextOwner, MIN_PLAYERS } from './game.js';
import qrcode from '../vendor/qrcode.mjs';

const $app = document.getElementById('app'), $toast = document.getElementById('toast');
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('enc:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('enc:' + k, JSON.stringify(v)); } catch { /* modo privado */ } },
};
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLORS = ['#23577a', '#8a4b12', '#2f6b45', '#6a3a7d', '#a3283a', '#1f6d70', '#4d4f9c', '#7a6212', '#9b3568', '#3f4d57'];
const color = p => COLORS[Number(p.order) % COLORS.length];
const letter = i => i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const names = list => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' e ' + list.at(-1);

let pid = store.get('pid');
if (!pid) { pid = crypto.randomUUID(); store.set('pid', pid); }

let room = null, wasMember = false, openedAt = 0;
let drafts = {}, picks = new Set(), stageKey = '', editing = false;
const params = new URLSearchParams(location.search);
const cleanCode = c => String(c || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, CODE_LEN);
const urlCode = cleanCode(params.get('sala'));

// ---------- Desenho: cada seção só é trocada quando muda ----------
// Assim quem está digitando não perde o foco quando outra pessoa responde.
function paint(stage, parts) {
  const entering = stage !== $app.dataset.stage;
  if (entering) {
    $app.dataset.stage = stage;
    $app.replaceChildren();
    $app.classList.remove('enter');
    void $app.offsetWidth;
    $app.classList.add('enter');
    scrollTo(0, 0);
  }
  for (const [key, html] of parts) {
    let el = $app.querySelector(`:scope>[data-k="${key}"]`);
    if (!el) { el = document.createElement('div'); el.dataset.k = key; $app.append(el); }
    if (el._html === html) continue;
    const act = el.contains(document.activeElement) ? document.activeElement : null;
    const sel = act?.dataset.focus;
    el._html = html;
    el.innerHTML = html;
    if (!entering) el.classList.add('still');
    el.querySelectorAll('[data-draft]').forEach(f => { if (f.dataset.draft in drafts) f.value = drafts[f.dataset.draft]; });
    if (sel) el.querySelector(`[data-focus="${CSS.escape(sel)}"]`)?.focus({ preventScroll: true });
  }
}

const RULES = `<details><summary>Como se joga</summary><ol class="rules">
<li><b>1</b><span>O dono da rodada lê a pergunta da carta em voz alta e escreve a resposta correta.</span></li>
<li><b>2</b><span>Os outros escrevem a resposta certa ou inventam uma que convença.</span></li>
<li><b>3</b><span>O dono confere. Quem acertou ganha <b>3 pontos</b> e fica fora da votação.</span></li>
<li><b>4</b><span>O resto vota na resposta que acha ser a verdadeira. Acertar vale <b>2 pontos</b>.</span></li>
<li><b>5</b><span>Cada voto na sua resposta inventada vale <b>1 ponto</b> para você.</span></li></ol></details>`;

function home() {
  const invited = !!urlCode;
  const spines = [['#23577a', 74], ['#2f6b45', 74], ['#c98a1b', 74], ['#6a3a7d', 74], ['#1f6d70', 74], ['#23577a', 68]]
    .map(([c, h]) => `<i style="--c:${c};--h:${h}px"></i>`).join('');
  const join = `<form data-form="join">
      <label class="field">Código da sala<input class="code" data-draft="code" name="code" maxlength="${CODE_LEN}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE"></label>
      <button class="btn ${invited ? '' : 'line'}" style="margin-top:14px">Entrar na sala</button></form>`;
  const create = `<button class="btn ${invited ? 'line' : ''}" data-act="create">Criar uma sala</button>`;
  paint('home', [
    ['cover', `<header class="cover"><div class="spines" aria-hidden="true">${spines}</div><h1>Enciclopédia</h1><p>Escreva a resposta certa, ou uma mentira que convença todo mundo.</p></header>`],
    ['form', `<section class="page"><label class="field">Seu nome<input data-draft="name" maxlength="18" autocomplete="nickname"></label>
      ${invited ? join + '<div class="or">ou</div>' + create : create + '<div class="or">ou</div>' + join}${RULES}</section>`],
  ]);
}

// ---------- Telas da sala ----------
function render() {
  if (!room) return home();
  const s = room.view;
  if (!s || !s.players[pid]) return waiting(s);
  if (s.players[pid].left) {
    if (wasMember) exit('Você saiu da sala.');
    else waiting(s);
    return;
  }
  wasMember = true;
  const stage = `${s.phase}:${s.round}`;
  if (stage !== stageKey) {
    stageKey = stage;
    editing = false;
    if (s.phase === 'write') delete drafts.answer;
    if (s.phase === 'judge') picks = new Set(Object.keys(s.answers).filter(id => normalize(s.answers[id]) === normalize(s.truth)));
    if (['write', 'result'].includes(s.phase)) navigator.vibrate?.(60);
  }
  if (room.state && !room.state.players[pid]?.left) store.set('state', room.state);
  const body = { lobby, write, judge, vote, result, end }[s.phase](s);
  paint(stage, [['bar', bar(s)], ['warn', warning(s)], ['tabs', tabs(s)], ...body, ['foot', foot(s)]]);
}

function bar(s) {
  const n = room.online.size;
  return `<div class="bar"><div><strong>${esc(s.code)}</strong><span class="net ${room.connected ? '' : 'off'}">${room.connected ? `${n} de ${active(s).length} na sala` : 'Conectando…'}</span></div>
    <button class="link" data-act="leave">Sair</button></div>`;
}
function warning(s) {
  if (room.connected && !room.isOnline(s.host) && Date.now() - openedAt > 15000) return `<p class="warn">Restabelecendo a sala. Isso leva alguns segundos.</p>`;
  const o = s.players[s.owner];
  if (['write', 'judge', 'vote'].includes(s.phase) && (o.left || !room.isOnline(o.id)) && Date.now() - openedAt > 15000)
    return `<p class="warn">${esc(o.name)}, dono da rodada, ${o.left ? 'saiu da sala' : 'está sem conexão'}. ${room.isHost ? 'Se não voltar, pule a rodada no fim da página.' : `${esc(s.players[s.host].name)} pode pular a rodada.`}</p>`;
  return '';
}
function tabs(s) {
  const i = ['write', 'judge', 'vote', 'result'].indexOf(s.phase);
  if (i < 0) return '';
  return `<ol class="tabs">${['Escrever', 'Conferir', 'Votar', 'Revelar'].map((t, k) => `<li ${k === i ? 'class="on" aria-current="step"' : ''}>${t}</li>`).join('')}</ol>`;
}
function foot(s) {
  const boss = room.isHost || s.owner === pid;
  const b = [];
  if (boss && ['write', 'judge', 'vote'].includes(s.phase)) b.push('<button class="link" data-act="skip">Pular rodada</button>');
  if (room.isHost && !['lobby', 'end'].includes(s.phase)) b.push('<button class="link" data-act="end">Encerrar o jogo</button>');
  if (!['lobby', 'end'].includes(s.phase)) b.push('<button class="link" data-act="share">Convidar mais gente</button>');
  return b.length ? `<div class="row" style="justify-content:center">${b.join('')}</div>` : '';
}

function waiting() {
  const slow = Date.now() - openedAt > 12000;
  const msg = !room.connected ? ['Conectando…', slow ? 'Está demorando. Confira a internet ou troque entre Wi-Fi e dados móveis.' : 'Procurando a sala.']
    : slow ? ['Ninguém respondeu', 'Confira o código e veja se quem criou a sala está com o jogo aberto.'] : ['Entrando na sala…', 'Só um instante.'];
  paint('wait', [['w', `<section class="page"><h2>${msg[0]}</h2><p>${msg[1]}</p><p class="bigcode">${esc(room.code)}</p><button class="btn line" data-act="cancel">Voltar</button></section>`]]);
}

function person(s, p, { note = '', done = false, kick = false } = {}) {
  const off = !room.isOnline(p.id);
  const tag = [p.id === pid && 'você', off && 'sem conexão', note].filter(Boolean).join(', ');
  return `<li class="person ${done ? 'done' : ''} ${off ? 'away' : ''}" style="--c:${color(p)}"><span>${esc(p.name)}</span>${tag ? `<small>${tag}</small>` : ''}${kick && p.id !== pid ? `<button data-act="kick" data-id="${esc(p.id)}" aria-label="Remover ${esc(p.name)}">remover</button>` : ''}</li>`;
}

const link = () => `${location.origin}${location.pathname}?sala=${room.code}`;
let qrCache = {};
function qr() {
  const u = link();
  if (!qrCache[u]) { const q = qrcode(0, 'M'); q.addData(u); q.make(); qrCache = { [u]: q.createSvgTag({ cellSize: 4, margin: 8, scalable: true }) }; }
  return qrCache[u];
}

function ownerPicker(s) {
  const chosen = nextOwner(s, room.online);
  return `<div><h3>Quem lê a próxima carta?</h3><div class="people" style="margin-top:10px">${active(s).map(p =>
    `<button class="person" style="--c:${color(p)}" data-act="setNext" data-id="${esc(p.id)}" data-focus="n${esc(p.id)}" aria-pressed="${p.id === chosen}">${esc(p.name)}</button>`).join('')}</div></div>`;
}

function lobby(s) {
  const list = active(s), missing = MIN_PLAYERS - list.length;
  return [
    ['invite', `<section class="page"><h2>Chame os primos</h2><div class="invite">${qr()}<div><p>Aponte a câmera para o código ou digite:</p><p class="bigcode">${esc(s.code)}</p></div></div>
      <button class="btn line" data-act="share">Enviar convite</button></section>`],
    ['people', `<section class="page"><h2>${plural(list.length, 'jogador', 'jogadores')}</h2><ul class="people">${list.map(p => person(s, p, { kick: room.isHost })).join('')}</ul>
      ${room.isHost ? `${ownerPicker(s)}<button class="btn" data-act="start" ${missing > 0 ? 'disabled' : ''}>${missing > 0 ? `Falta${missing > 1 ? 'm' : ''} ${plural(missing, 'jogador', 'jogadores')}` : 'Começar o jogo'}</button>`
        : `<p class="soft">${esc(s.players[s.host].name)} começa o jogo quando todos entrarem.</p>`}${RULES}</section>`],
  ];
}

function write(s) {
  const mine = s.owner === pid, saved = mine ? s.truth : s.answers[pid], owner = s.players[s.owner];
  const show = saved && !editing;
  const others = active(s).filter(p => p.id !== s.owner);
  const done = others.filter(p => s.answers[p.id]).length;
  const form = show
    ? `<div class="truth" ${mine ? '' : 'style="border-color:var(--tinta)"'}>${mine ? '<b>Resposta correta</b>' : ''}${esc(saved)}</div><button class="link" data-act="edit">Mudar resposta</button>`
    : `<form data-form="answer"><label class="field">${mine ? 'Resposta correta' : 'Sua resposta'}<textarea data-draft="answer" data-focus="answer" maxlength="400" required placeholder="${mine ? 'Copie da carta, com suas palavras' : 'Capriche no tom de enciclopédia'}"></textarea></label>
       <button class="btn" style="margin-top:14px">${saved ? 'Salvar mudança' : 'Enviar resposta'}</button></form>`;
  const head = mine
    ? `<h2>Você é o dono da rodada</h2><p>Leia a pergunta da carta em voz alta. Depois escreva a resposta correta sem mostrar a ninguém.</p>`
    : show ? `<h2>Resposta enviada</h2><p>Dá para mudar até ${esc(owner.name)} encerrar.</p>`
      : `<h2>${esc(owner.name)} está com a carta</h2><p>Sabe a resposta? Escreva a certa. Não sabe? Invente uma que engane todo mundo.</p>`;
  const all = done === others.length;
  return [
    ['main', `<section class="page">${head}${form}</section>`],
    ['prog', `<section class="page"><h3>${done} de ${others.length} já responderam</h3><ul class="people">${others.map(p => person(s, p, { note: s.answers[p.id] ? 'pronto' : 'escrevendo', done: !!s.answers[p.id] })).join('')}</ul>
      ${mine ? `<button class="btn ${all ? '' : 'line'}" data-act="close" ${!s.truth || !done ? 'disabled' : ''}>${!s.truth ? 'Envie a resposta correta primeiro' : !done ? 'Esperando as respostas' : all ? 'Conferir respostas' : 'Encerrar sem esperar todos'}</button>` : ''}</section>`],
  ];
}

// Na conferência as respostas aparecem sem nome, para o dono julgar só o texto.
const judgeList = s => Object.entries(s.answers).sort((a, b) => a[1].localeCompare(b[1], 'pt') || (a[0] < b[0] ? -1 : 1));
function judge(s) {
  if (s.owner !== pid) return [['main', `<section class="page"><h2>${esc(s.players[s.owner].name)} está conferindo</h2><p>Quem acertou a resposta ganha 3 pontos e fica fora da votação.</p>${s.answers[pid] ? `<div class="truth" style="border-color:var(--tinta)">${esc(s.answers[pid])}</div>` : ''}</section>`]];
  const n = [...picks].filter(id => id in s.answers).length;
  return [['main', `<section class="page"><h2>Alguém acertou?</h2><div class="truth"><b>Resposta correta</b>${esc(s.truth)}</div>
    <p>Toque nas respostas que estão certas. Os nomes ficam escondidos até o fim.</p>
    <div class="entries">${judgeList(s).map(([id, t], i) => `<button class="entry" data-act="pick" data-id="${esc(id)}" data-focus="j${esc(id)}" aria-pressed="${picks.has(id)}"><span class="l">${letter(i)}</span><span class="t">${esc(t)}</span>${picks.has(id) ? '<span class="m">Acertou, ganha 3 pontos</span>' : ''}</button>`).join('')}</div>
    <button class="btn" data-act="mark">${n ? `Confirmar ${plural(n, 'acerto', 'acertos')}` : 'Ninguém acertou, abrir votação'}</button>
    <button class="link" data-act="reopen">Voltar para as respostas</button></section>`]];
}

function vote(s) {
  const list = voters(s), can = list.some(p => p.id === pid), hit = s.hits.includes(pid), mine = s.owner === pid;
  const voted = list.filter(p => p.id in s.votes).length, own = ownOption(s, pid);
  const hits = s.hits.filter(id => id !== pid).map(id => esc(s.players[id].name));
  const head = hit ? `<div class="big3">+3</div><h2>Você acertou!</h2><p>Você fica fora da votação. Agora é só assistir, sem dar dica.</p>`
    : mine ? `<h2>Leia as respostas em voz alta</h2><p>Leia todas no mesmo tom, para não entregar a certa.</p>` : `<h2>Qual é a verdadeira?</h2><p>Dá para trocar o voto até ${esc(s.players[s.owner].name)} revelar.</p>`;
  return [
    ['main', `<section class="page">${head}${hits.length ? `<p><b>${names(hits)}</b> ${hits.length > 1 ? 'acertaram e estão' : 'acertou e está'} fora da votação.</p>` : ''}
      <div class="entries">${s.options.map((o, i) => {
        const inner = `<span class="l">${letter(i)}</span><span class="t">${esc(o.text)}</span>`;
        if (!can) return `<div class="entry ${mine && o.truth ? 'ok' : ''}">${inner}</div>`;
        const chosen = s.votes[pid] === o.id;
        return `<button class="entry" data-act="vote" data-o="${Number(o.id)}" data-focus="v${Number(o.id)}" aria-pressed="${chosen}" ${o === own ? 'disabled' : ''}>${inner}${o === own ? '<span class="m">Esta é a sua</span>' : chosen ? '<span class="m">Seu voto</span>' : ''}</button>`;
      }).join('')}</div></section>`],
    ['prog', `<section class="page"><h3>${voted} de ${list.length} já votaram</h3><ul class="people">${list.map(p => person(s, p, { note: p.id in s.votes ? 'votou' : 'pensando', done: p.id in s.votes })).join('')}</ul>
      ${mine ? `<button class="btn ${voted === list.length ? '' : 'line'}" data-act="reveal" ${voted ? '' : 'disabled'}>${!voted ? 'Esperando os votos' : voted === list.length ? 'Revelar a verdade' : 'Revelar sem esperar todos'}</button>` : ''}</section>`],
  ];
}

function shelf(s) {
  const list = active(s), max = Math.max(1, ...list.map(p => p.score));
  return `<div class="shelf" aria-hidden="true">${list.map(p => `<div class="book" style="--c:${color(p)};--h:${Math.round(104 + 96 * p.score / max)}px"><span class="n">${esc(p.name)}</span><span class="p">${Number(p.score)}</span></div>`).join('')}</div>`;
}
function ranking(s, gains) {
  const list = active(s).sort((a, b) => b.score - a.score || a.order - b.order);
  return `<ol class="rank">${list.map(p => {
    const g = gains && s.gains[p.id], total = g ? g.hit + g.vote + g.fool : 0;
    const why = total ? [g.hit && 'acertou a resposta', g.vote && 'votou na certa', g.fool && `enganou ${plural(g.fool, 'pessoa', 'pessoas')}`].filter(Boolean).join(', ') : '';
    return `<li><span class="pos">${1 + list.filter(q => q.score > p.score).length}º</span><b>${esc(p.name)}</b><span class="gain">${total ? '+' + total : ''}</span><span class="pts">${Number(p.score)}</span>${why ? `<span class="why">${why}</span>` : ''}</li>`;
  }).join('')}</ol>`;
}

function result(s) {
  const nm = id => esc(s.players[id].name);
  const order = [...s.options].sort((a, b) => a.truth - b.truth);
  const hits = s.hits.map(nm), boss = room.isHost || s.owner === pid;
  const next = s.players[nextOwner(s, room.online)];
  return [
    ['main', `<section class="page"><h2>A verdade é…</h2>
      <div class="entries reveal">${order.map((o, i) => {
        const v = Object.keys(s.votes).filter(id => s.votes[id] === o.id).map(nm);
        const vt = v.length ? `Voto de <b>${names(v)}</b>` : 'Nenhum voto';
        return `<div class="entry ${o.truth ? 'ok' : ''}" style="--i:${i}"><span class="l">${letter(s.options.indexOf(o))}</span><div class="t">${o.truth ? '<span class="stamp">Correta</span><br>' : ''}${esc(o.text)}</div>
          <span class="m">${o.truth ? vt : `Inventada por <b>${names(o.authors.map(nm))}</b>. ${vt}`}</span></div>`;
      }).join('')}</div>${hits.length ? `<p><b>${names(hits)}</b> ${hits.length > 1 ? 'sabiam' : 'sabia'} a resposta e ${hits.length > 1 ? 'ganharam' : 'ganhou'} 3 pontos.</p>` : ''}</section>`],
    ['score', `<section class="page"><h2>Placar</h2>${shelf(s)}${ranking(s, true)}</section>`],
    ['next', `<section class="page">${boss ? `${ownerPicker(s)}<button class="btn" data-act="next" ${active(s).length < MIN_PLAYERS ? 'disabled' : ''}>${active(s).length < MIN_PLAYERS ? `O jogo precisa de ${MIN_PLAYERS} jogadores` : 'Próxima rodada'}</button>` : `<p><b>${esc(next.name)}</b> lê a próxima carta.</p>`}</section>`],
  ];
}

function end(s) {
  const list = active(s), top = Math.max(...list.map(p => p.score));
  const win = list.filter(p => p.score === top).map(p => esc(p.name));
  return [['main', `<section class="page"><h2>${top === 0 ? 'Fim de jogo' : `${names(win)} ${win.length > 1 ? 'venceram' : 'venceu'}!`}</h2><p>${top === 0 ? 'Ninguém pontuou desta vez.' : `Com ${plural(top, 'ponto', 'pontos')} em ${plural(s.round, 'rodada', 'rodadas')}.`}</p>${shelf(s)}${ranking(s)}
    ${room.isHost ? '<button class="btn" data-act="again">Jogar de novo</button>' : `<p class="soft">${esc(s.players[s.host].name)} pode começar outro jogo.</p>`}</section>`]];
}

// ---------- Entrar e sair ----------
function enter(code, create, saved) {
  if (!globalThis.crypto?.subtle) return toast('Abra o jogo pelo endereço https para conectar.');
  const name = (drafts.name || '').trim();
  if (!name && !saved) { toast('Escreva seu nome primeiro.'); $app.querySelector('[data-draft=name]')?.focus(); return; }
  store.set('name', name);
  store.set('room', code);
  const u = new URL(location.href);
  u.searchParams.set('sala', code);
  history.replaceState(null, '', u);
  wasMember = false; stageKey = ''; openedAt = Date.now();
  room = new Room({ code, pid, onChange: render });
  render();
  room.open({ create, name, saved });
  keepAwake();
}
function exit(msg) {
  room?.close();
  room = null;
  store.set('room', null); store.set('state', null);
  const u = new URL(location.href);
  u.searchParams.delete('sala');
  history.replaceState(null, '', u);
  drafts = { name: store.get('name') || '' };
  home();
  if (msg) toast(msg);
}

let toastTimer;
function toast(t) {
  $toast.textContent = t;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 3500);
}
async function share() {
  const text = `Entre na minha sala de Enciclopédia. Código: ${room.code}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Enciclopédia', text, url: link() });
    else { await navigator.clipboard.writeText(`${text}\n${link()}`); toast('Convite copiado. É só colar no grupo.'); }
  } catch (e) { if (e.name !== 'AbortError') toast(`Mande o código ${room.code} para o grupo.`); }
}
let lock;
async function keepAwake() {
  try { if (room && document.visibilityState === 'visible' && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen'); } catch { /* sem suporte */ }
}
document.addEventListener('visibilitychange', keepAwake);

const send = a => room.act({ ...a, r: room.state.round });
const actions = {
  create: () => enter(makeCode(), true),
  cancel: () => exit(),
  share,
  async leave() { if (confirm('Sair da sala?')) { const r = room; room = null; await r.leave(); exit(); } },
  kick(d) { if (confirm(`Remover ${room.state.players[d.id].name} da sala?`)) send({ t: 'kick', id: d.id }); },
  setNext: d => send({ t: 'setNext', id: d.id }),
  edit() { editing = true; const s = room.view; drafts.answer = s.owner === pid ? s.truth : s.answers[pid]; render(); $app.querySelector('textarea')?.focus(); },
  pick(d) { picks.has(d.id) ? picks.delete(d.id) : picks.add(d.id); render(); },
  mark: () => send({ t: 'mark', ids: [...picks] }),
  vote: d => send({ t: 'vote', o: Number(d.o) }),
  skip() { if (confirm('Pular esta rodada? Ninguém ganha pontos nela.')) send({ t: 'skip' }); },
  end() { if (confirm('Encerrar o jogo e ver o resultado final?')) send({ t: 'end' }); },
};
for (const t of ['start', 'close', 'reopen', 'reveal', 'next', 'again']) actions[t] = () => send({ t });

let lastTap = '', lastTapAt = 0;
$app.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  // Toque duplo não pode avançar duas etapas.
  if (['start', 'close', 'mark', 'reveal', 'next', 'create'].includes(act)) {
    if (act === lastTap && Date.now() - lastTapAt < 800) return;
    lastTap = act; lastTapAt = Date.now();
  }
  actions[act](b.dataset);
});
$app.addEventListener('input', e => {
  const k = e.target.dataset.draft;
  if (!k) return;
  if (k === 'code') e.target.value = cleanCode(e.target.value);
  drafts[k] = e.target.value;
});
$app.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.dataset.form === 'join') {
    const code = cleanCode(drafts.code);
    if (code.length < CODE_LEN) return toast(`O código tem ${CODE_LEN} letras.`);
    const saved = store.get('state');
    return enter(code, false, saved?.code === code && !saved.players[pid]?.left ? saved : undefined);
  }
  const text = (drafts.answer || '').trim();
  if (!text) return toast('Escreva uma resposta.');
  editing = false;
  send({ t: 'answer', text });
});

drafts = { name: store.get('name') || '', code: urlCode };
const saved = store.get('state');
if (urlCode && store.get('room') === urlCode && saved?.code === urlCode && saved.v === 1) enter(urlCode, false, saved);
else home();
