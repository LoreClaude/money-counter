// Оверлей «алерты»: всплывающее уведомление о донате (и, по желанию, о списании)
// со звуком. Алерты встают в очередь и показываются по одному.
//
// Параметры адреса:
//   ?token=…       — обязательно, из админки
//   &expenses=0    — не показывать списания (по умолчанию показываются)
//   &sound=0       — без звука
//   &volume=0.5    — громкость от 0 до 1 (по умолчанию 0.7)

import { connect, el, money, params } from './common.js';

const SHOW_EXPENSES = params.get('expenses') !== '0';
const SOUND = params.get('sound') !== '0';
const VOLUME = Math.min(1, Math.max(0, Number(params.get('volume') ?? 0.7) || 0));
const MAX_MESSAGE = 220;

const stage = document.getElementById('stage');
const queue = [];
let busy = false;

// Шуточные подписи к списаниям по категориям.
const EXPENSE_LINES = {
  food: ['Минус на покушать', 'Желудок победил бюджет', 'Шаурма сама себя не съест'],
  housing: ['Крыша над головой', 'Арендодатель доволен'],
  services: ['Подписочки…', 'Нейросети тоже хотят кушать'],
  hardware: ['Железо само себя не купит', 'Апгрейд!'],
  other: ['Деньги ушли в закат', 'Просто минус'],
};
// Подписи к своим пополнениям (видны в повторе операций).
const TOPUP_LINES = ['Из своего кармана', 'Вложился сам', 'Подкинул в копилку'];
const pick =(list) => list[Math.floor(Math.random() * list.length)];

function truncate(text) {
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text;
}

// ── Звук ───────────────────────────────────────────────
// Звуки синтезируются прямо в браузере (Web Audio API): никаких чужих
// аудиофайлов, а значит и проблем с авторскими правами.

let audio;
function tone(ctx, { freq, start, duration, type = 'triangle', gain = 0.3, slideTo }) {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + start + duration);
  amp.gain.setValueAtTime(0.0001, ctx.currentTime + start);
  amp.gain.exponentialRampToValueAtTime(gain * VOLUME, ctx.currentTime + start + 0.02);
  amp.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + duration);
  osc.connect(amp).connect(ctx.destination);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + duration + 0.05);
}

function playSound(kind) {
  if (!SOUND) return;
  audio ??= new AudioContext();
  audio.resume?.();
  if (kind === 'donation') {
    // «Звон монетки»: быстрое восходящее арпеджио.
    [1046.5, 1318.5, 1568, 2093].forEach((freq, i) =>
      tone(audio, { freq, start: i * 0.08, duration: 0.5, type: 'triangle', gain: 0.25 }),
    );
    tone(audio, { freq: 2637, start: 0.34, duration: 0.9, type: 'sine', gain: 0.15 });
  } else {
    // «Грустный тромбон»: три шага вниз и долгий спуск.
    [392, 370, 349].forEach((freq, i) =>
      tone(audio, { freq, start: i * 0.32, duration: 0.3, type: 'sawtooth', gain: 0.08 }),
    );
    tone(audio, { freq: 330, slideTo: 260, start: 0.96, duration: 0.9, type: 'sawtooth', gain: 0.08 });
  }
}

// ── Отрисовка ──────────────────────────────────────────

function buildAlert(event) {
  const isDonation = event.type === 'donation';
  const isPlus = isDonation || event.type === 'topup';
  const box = el('div', `alert alert--${isPlus ? 'donation' : 'expense'}`);
  box.append(el('div', 'alert__rays'));

  if (isDonation) {
    box.append(
      el('div', 'alert__kicker kicker', '◆ новый донат'),
      el('div', 'alert__name', event.name),
      el('div', 'alert__amount mega', `+${money(event.amount)}`),
    );
  } else if (event.type === 'topup') {
    box.append(
      el('div', 'alert__kicker kicker', '◆ свои деньги'),
      el('div', 'alert__name', pick(TOPUP_LINES)),
      el('div', 'alert__amount mega', `+${money(event.amount)}`),
    );
  } else {
    const line = pick(EXPENSE_LINES[event.category] ?? EXPENSE_LINES.other);
    box.append(
      el('div', 'alert__kicker kicker', `◆ ${event.categoryLabel ?? 'списание'}`),
      el('div', 'alert__name', line),
      el('div', 'alert__amount mega mega--minus', `−${money(event.amount)}`),
    );
  }

  if (event.message) box.append(el('div', 'alert__message', truncate(event.message)));
  if (event.test) box.append(el('div', 'alert__test', 'тестовый алерт'));
  if (event.replay && event.at) box.append(el('div', 'alert__test', `повтор · ${replayDate.format(new Date(event.at))}`));
  return box;
}

/** Сколько держать алерт: 7 секунд плюс время прочитать сообщение (до 14 с). */
function durationFor(event) {
  // В повторе операций сервер сам говорит, сколько держать алерт, чтобы успеть к следующей.
  if (event.showMs) return event.showMs;
  const extra = event.message ? Math.min(7000, event.message.length * 45) : 0;
  return 7000 + extra;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runQueue() {
  if (busy) return;
  busy = true;
  while (queue.length > 0) {
    const event = queue.shift();
    const node = buildAlert(event);
    stage.replaceChildren(node);
    playSound(event.type === 'expense' ? 'expense' : 'donation');
    await wait(durationFor(event));
    node.classList.add('alert--out');
    await wait(650);
    node.remove();
    await wait(400);
  }
  busy = false;
}

const replayDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

connect((event) => {
  // Начало или конец повтора: выбрасываем из очереди всё, что не успело показаться.
  if (event.type === 'replay-start' || event.type === 'replay-end') {
    queue.length = 0;
    return;
  }
  // Живые свои пополнения алертом не показываем — они видны только в счётчике.
  // А в повторе показываем: иначе баланс растёт «сам по себе».
  const wanted =
    event.type === 'donation' ||
    (event.type === 'topup' && event.replay) ||
    (event.type === 'expense' && SHOW_EXPENSES);
  if (!wanted) return;
  queue.push(event);
  runQueue();
});
