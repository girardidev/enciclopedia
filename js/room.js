// Sala em tempo real sem servidor próprio.
//
// Um dos celulares é o "anfitrião": recebe as ações, aplica as regras e publica
// o estado da sala. O estado fica retido nos servidores MQTT públicos, então
// quem recarrega a página volta de onde parou, e se o anfitrião sumir o próximo
// jogador conectado assume sozinho. Tudo trafega cifrado com uma chave derivada
// do código da sala, e por mais de um servidor ao mesmo tempo, caso um caia.
import { apply, active, newRoom } from './game.js';

const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const override = local && new URLSearchParams(location.search).get('broker');
const BROKERS = override ? override.split(',') : [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LEN = 5;
export const makeCode = () => Array.from(crypto.getRandomValues(new Uint32Array(CODE_LEN)), n => LETTERS[n % LETTERS.length]).join('');

const BEAT = 4000, OFFLINE = 14000, STAGGER = 3000, SILENCE = 13000;
const enc = new TextEncoder(), dec = new TextDecoder();

async function derive(code) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('enciclopedia-primos-v1'), iterations: 150000 }, base, 512));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, topic: 'enciclopedia-primos/' + [...bits.slice(32, 48)].map(b => b.toString(16).padStart(2, '0')).join('') };
}

const newer = (a, b) => !b || (a.epoch !== b.epoch ? a.epoch > b.epoch
  : a.host !== b.host ? a.host < b.host : a.seq > b.seq);

export class Room {
  constructor({ code, pid, onChange }) {
    Object.assign(this, { code, pid, onChange, state: null, outbox: [], seen: new Map(), conns: [], lastN: 0, closed: false });
    this.sendChain = Promise.resolve();
  }

  async open({ create, name, saved }) {
    const { key, topic } = await derive(this.code);
    if (this.closed) return;
    this.key = key; this.topic = topic;
    this.wake();
    if (create) { this.state = newRoom(this.code, this.pid, name); this.ready = true; }
    else {
      if (saved) this.state = saved;
      const me = saved?.players[this.pid];
      if (!me || me.left) this.act({ t: 'join', name });
    }
    BROKERS.forEach((url, i) => this.connect(url, i));
    if (create) this.publishState();
    this.timer = setInterval(() => this.tick(), 1000);
    this.onChange();
  }

  connect(url, i) {
    const conn = { url, rx: Date.now(), up: false };
    this.conns[i] = conn;
    const c = conn.client = mqtt.connect(url, {
      clientId: 'enc_' + crypto.randomUUID().replaceAll('-', '').slice(0, 18),
      clean: true, keepalive: 20, reconnectPeriod: 3000, connectTimeout: 10000, queueQoSZero: false,
    });
    c.on('connect', () => {
      conn.rx = Date.now();
      c.subscribe(['state', 'act', 'pres'].map(t => `${this.topic}/${t}`), { qos: 1 }, err => {
        if (err || this.closed) return;
        conn.up = true;
        this.beat();
        this.flush();
        if (this.isHost && this.ready) this.publishState();
        this.onChange();
      });
    });
    c.on('close', () => { if (conn.up) { conn.up = false; this.onChange(); } });
    c.on('error', () => {});
    c.on('message', (t, data) => { conn.rx = Date.now(); this.receive(t.split('/').pop(), data); });
  }

  // Zera os relógios ao abrir ou quando o celular volta de uma pausa.
  wake() {
    this.ready = false;
    this.heardAt = null;
    this.awakeSince = this.lastTick = Date.now();
    this.nextBeat = 0;
  }

  get isHost() { return this.state?.host === this.pid; }
  get connected() { return this.conns.some(c => c.up); }
  isOnline(id) { return id === this.pid || Date.now() - (this.seen.get(id) || 0) < OFFLINE; }
  get online() { return new Set(active(this.state).filter(p => this.isOnline(p.id)).map(p => p.id)); }
  get member() { const p = this.state?.players[this.pid]; return !!p && !p.left; }

  // Estado com as minhas respostas e votos já aplicados, antes de o anfitrião confirmar.
  get view() {
    if (!this.state) return null;
    const mine = this.outbox.filter(a => ['answer', 'vote', 'setNext'].includes(a.t));
    if (!mine.length) return this.state;
    const s = structuredClone(this.state);
    mine.forEach(a => apply(s, this.pid, a));
    return s;
  }

  async send(kind, obj, opts) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, enc.encode(JSON.stringify(obj))));
    const msg = new Uint8Array(12 + body.length);
    msg.set(iv); msg.set(body, 12);
    for (const c of this.conns) if (c.up) c.client.publish(`${this.topic}/${kind}`, mqtt.Buffer ? mqtt.Buffer.from(msg) : msg, opts);
  }

  publishState() {
    this.lastPub = Date.now();
    const snap = structuredClone(this.state);
    // Em fila, para a última versão publicada ser sempre a que fica retida.
    this.sendChain = this.sendChain.then(() => this.send('state', snap, { qos: 1, retain: true })).catch(() => {});
    return this.sendChain;
  }

  beat() {
    this.nextBeat = Date.now() + BEAT;
    const s = this.state;
    this.send('pres', { p: this.pid, e: s?.epoch || 0, q: s?.seq || 0 }, { qos: 0 });
  }

  act(a) {
    this.lastN = Math.max(Date.now(), this.lastN + 1, (this.state?.acks[this.pid] || 0) + 1);
    this.outbox.push({ ...a, n: this.lastN });
    this.flush();
    this.onChange();
  }

  flush() {
    if (!this.outbox.length || !this.key) return;
    this.lastFlush = Date.now();
    if (this.isHost) { if (this.ready) this.process(this.pid, [...this.outbox]); }
    else this.send('act', { p: this.pid, list: this.outbox }, { qos: 1 });
  }

  process(pid, list) {
    let changed = false;
    for (const a of list) {
      if (a.n <= (this.state.acks[pid] || 0)) continue;
      const next = structuredClone(this.state);
      if (apply(next, pid, a, { online: this.online }) !== false) this.state = next;
      this.state.acks[pid] = a.n;
      changed = true;
    }
    // Repetição já confirmada: o remetente perdeu a resposta, então reenvia.
    if (!changed) { if (Date.now() - (this.lastPub || 0) > 1500) this.publishState(); return; }
    this.state.seq++;
    this.publishState();
    this.adopted();
  }

  adopted() {
    const ack = this.state.acks[this.pid] || 0;
    this.outbox = this.outbox.filter(a => a.n > ack);
    this.onChange();
  }

  async receive(kind, data) {
    let m;
    try {
      const u = new Uint8Array(data);
      m = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, this.key, u.slice(12))));
    } catch { return; }
    if (this.closed) return;
    this.heardAt ??= Date.now();

    if (kind === 'state') {
      if (m.v !== 1 || m.code !== this.code) return;
      if (newer(m, this.state)) {
        const wasHost = this.isHost;
        // Alguém assumiu no meu lugar: dou o tempo normal para ele aparecer.
        if (m.host !== this.state?.host) this.seen.set(m.host, Date.now());
        this.state = m;
        this.ready = true;
        this.adopted();
        if (wasHost && !this.isHost) this.flush();
      } else {
        if (this.isHost && newer(this.state, m) && Date.now() - (this.lastPub || 0) > 1500) this.publishState();
        this.ready = true;
      }
      if (this.isHost && this.outbox.length) this.flush();
    } else if (kind === 'pres') {
      const known = this.seen.has(m.p) && this.isOnline(m.p);
      this.seen.set(m.p, Date.now());
      const s = this.state;
      if (this.isHost && this.ready && m.p !== this.pid && (m.e < s.epoch || (m.e === s.epoch && m.q < s.seq))
        && Date.now() - (this.lastPub || 0) > 1500) this.publishState();
      if (!known) this.onChange();
    } else if (kind === 'act') {
      this.seen.set(m.p, Date.now());
      if (this.isHost && this.ready && m.p !== this.pid) this.process(m.p, m.list);
    }
  }

  tick() {
    const now = Date.now();
    if (now - this.lastTick > 9000) this.wake();
    this.lastTick = now;
    this.conns.forEach((c, i) => {
      // Recebo de volta meus próprios sinais; silêncio significa conexão morta.
      if (c.up && now - c.rx > SILENCE) { c.up = false; c.client.end(true); this.connect(c.url, i); }
    });
    if (!this.ready && this.heardAt && now - this.heardAt > 4000 && this.state) this.ready = true;
    if (now >= this.nextBeat) this.beat();
    if (this.outbox.length && now - (this.lastFlush || 0) > 2500) this.flush();
    if (this.ready && this.connected && this.member && !this.isHost) this.maybeTakeOver(now);
    this.onChange();
  }

  maybeTakeOver(now) {
    const s = this.state;
    const gone = now - Math.max(this.seen.get(s.host) || 0, this.awakeSince);
    const rank = active(s).filter(p => p.id !== s.host && this.isOnline(p.id)).findIndex(p => p.id === this.pid);
    if (gone > OFFLINE + rank * STAGGER) this.crown(this.pid);
  }

  crown(id) {
    this.state = { ...structuredClone(this.state), host: id, epoch: this.state.epoch + 1, seq: this.state.seq + 1 };
    this.publishState();
    if (id === this.pid) this.flush();
    this.onChange();
  }

  async leave() {
    if (this.member) {
      this.act({ t: 'leave' });
      if (this.isHost) {
        const rest = active(this.state).filter(p => p.id !== this.pid);
        const heir = rest.find(p => this.isOnline(p.id)) || rest[0];
        if (heir) this.crown(heir.id);
      }
      await this.sendChain;
      await new Promise(r => setTimeout(r, 500));
    }
    this.close();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.conns.forEach(c => c.client.end(true));
  }
}
