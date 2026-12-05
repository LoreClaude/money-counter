// Оверлей «баланс»: показывает, сколько осталось, и плавно перекручивает цифры
// при каждом изменении.
//
// Параметры адреса: ?token=… (обязательно), &label=Текст (подпись сверху).

import { connect, money, params } from './common.js';

const balanceEl = document.getElementById('balance');
const deltaEl = document.getElementById('delta');
const counterEl = document.getElementById('counter');
const labelEl = document.getElementById('label');
if (params.get('label')) labelEl.textContent = params.get('label');
const normalLabel = labelEl.textContent;

let shown = null; // что сейчас на экране (в копейках)
let animation = 0;

function render(kopecks) {
  balanceEl.textContent = money(Math.round(kopecks));
  balanceEl.classList.toggle('mega--minus', kopecks < 0);
}

/** Плавно «докручивает» число от текущего к новому за ~1,5 с. */
function animateTo(target) {
  if (shown === null) {
    shown = target;
    render(target);
    return;
  }
  const from = shown;
  const diff = target - from;
  if (diff === 0) return;

  deltaEl.textContent = `${diff > 0 ? '+' : '−'}${money(Math.abs(diff))}`;
  deltaEl.className = `counter__delta counter__delta--${diff > 0 ? 'plus' : 'minus'}`;
  void deltaEl.offsetWidth; // перезапуск CSS-анимации
  deltaEl.classList.add('counter__delta--show');
  counterEl.classList.add('counter--bump');
  setTimeout(() => counterEl.classList.remove('counter--bump'), 300);

  const start = performance.now();
  const duration = 1500;
  cancelAnimationFrame(animation);
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - t) ** 3;
    shown = from + diff * eased;
    // Пока крутится — только целые рубли, чтобы цифры не мельтешили копейками.
    render(t < 1 ? Math.round(shown / 100) * 100 : target);
    if (t < 1) animation = requestAnimationFrame(step);
    else shown = target;
  };
  animation = requestAnimationFrame(step);
}

connect((event) => {
  if (event.type === 'summary') animateTo(event.summary.balance);
  // Повтор операций за период: подпись меняется, чтобы зрители понимали, что это запись.
  if (event.type === 'replay-start') labelEl.textContent = event.label ? `повтор · ${event.label}` : 'повтор';
  if (event.type === 'replay-end') labelEl.textContent = normalLabel;
});
