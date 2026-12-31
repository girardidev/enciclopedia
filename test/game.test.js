import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, apply, voters, ownOption } from '../js/game.js';

function room(n = 5) {
  const s = newRoom('ABCDE', 'p0', 'P0');
  for (let i = 1; i < n; i++) apply(s, 'p' + i, { t: 'join', name: 'P' + i });
  apply(s, 'p0', { t: 'start' });
  return s;
}
const scores = s => Object.values(s.players).map(p => p.score);
const truthId = s => s.options.find(o => o.truth).id;
function write(s, answers) {
  apply(s, s.owner, { t: 'answer', text: 'verdade' });
  for (const [p, text] of Object.entries(answers)) apply(s, p, { t: 'answer', text });
  apply(s, s.owner, { t: 'close' });
}

test('rodada completa: 3 por acertar, 2 por voto certo, 1 por voto recebido', () => {
  const s = room();
  assert.equal(s.owner, 'p0');
  write(s, { p1: 'certa', p2: 'mentira a', p3: 'mentira b', p4: 'mentira c' });
  assert.equal(s.phase, 'judge');
  apply(s, 'p0', { t: 'mark', ids: ['p1'] });
  assert.equal(s.phase, 'vote');
  assert.equal(s.options.length, 4);
  assert.deepEqual(voters(s).map(p => p.id), ['p2', 'p3', 'p4']);
  assert.equal(apply(s, 'p1', { t: 'vote', o: truthId(s) }), false, 'quem acertou está fora');
  assert.equal(apply(s, 'p0', { t: 'vote', o: truthId(s) }), false, 'dono não vota');
  assert.equal(apply(s, 'p2', { t: 'vote', o: ownOption(s, 'p2').id }), false, 'não vota em si');
  apply(s, 'p2', { t: 'vote', o: truthId(s) });
  apply(s, 'p3', { t: 'vote', o: ownOption(s, 'p2').id });
  apply(s, 'p4', { t: 'vote', o: ownOption(s, 'p2').id });
  apply(s, 'p0', { t: 'reveal' });
  assert.deepEqual(scores(s), [0, 3, 4, 0, 0]);
  apply(s, 'p0', { t: 'next' });
  assert.equal(s.owner, 'p1');
  assert.equal(s.round, 2);
});

test('respostas iguais viram uma opção e pontuam para todos os autores', () => {
  const s = room();
  write(s, { p1: 'Um  peixe.', p2: 'um peixe', p3: 'ave' });
  apply(s, 'p0', { t: 'mark', ids: [] });
  assert.equal(s.options.length, 3);
  apply(s, 'p4', { t: 'vote', o: ownOption(s, 'p1').id });
  apply(s, 'p0', { t: 'reveal' });
  assert.deepEqual(scores(s), [0, 1, 1, 0, 0]);
});

test('todos acertaram: pula a votação', () => {
  const s = room(3);
  write(s, { p1: 'x', p2: 'y' });
  apply(s, 'p0', { t: 'mark', ids: ['p1', 'p2'] });
  assert.equal(s.phase, 'result');
  assert.deepEqual(scores(s), [0, 3, 3]);
});

test('permissões, rodada atrasada e mínimo de jogadores', () => {
  const s = room(3);
  assert.equal(apply(s, 'p1', { t: 'close' }), false);
  assert.equal(apply(s, 'p1', { t: 'kick', id: 'p2' }), false);
  assert.equal(apply(s, 'p1', { t: 'answer', text: 'x', r: 9 }), false);
  assert.equal(apply(s, 'zz', { t: 'answer', text: 'x' }), false);
  assert.equal(apply(s, 'p0', { t: 'close' }), false, 'sem resposta correta não fecha');
  apply(s, 'p2', { t: 'leave' });
  assert.equal(apply(s, 'p0', { t: 'skip' }), false);
  apply(s, 'p2', { t: 'join', name: 'P1' });
  assert.equal(s.players.p2.name, 'P1 2');
});

test('escolher próximo dono e jogar de novo', () => {
  const s = room(3);
  write(s, { p1: 'x', p2: 'y' });
  apply(s, 'p0', { t: 'mark', ids: ['p1', 'p2'] });
  apply(s, 'p0', { t: 'setNext', id: 'p2' });
  apply(s, 'p0', { t: 'next' });
  assert.equal(s.owner, 'p2');
  apply(s, 'p0', { t: 'end' });
  apply(s, 'p0', { t: 'again' });
  assert.equal(s.phase, 'lobby');
  assert.deepEqual(scores(s), [0, 0, 0]);
});
