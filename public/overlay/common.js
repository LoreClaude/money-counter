// Общее для оверлеев: настройки из адреса, подключение к потоку событий, форматирование.

export const params = new URLSearchParams(location.search);

const rub = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
export const money = (kopecks) => rub.format(kopecks / 100);

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text; // только текст — защита от XSS
  return node;
}

/** Показывает в углу подсказку, если что-то не так (видно только при настройке в OBS). */
export function showProblem(text) {
  let box = document.getElementById('problem');
  if (!box) {
    box = el('div', 'problem');
    box.id = 'problem';
    document.body.append(box);
  }
  box.textContent = text;
  box.hidden = !text;
}

/**
 * Подключается к потоку событий оверлея и вызывает onEvent для каждого события.
 * Браузер сам переподключается при обрыве; если сервер отказал (неверный токен),
 * пробуем снова раз в 15 секунд.
 */
export function connect(onEvent) {
  const token = params.get('token');
  if (!token) {
    showProblem('В адресе нет ?token=… — скопируйте ссылку из админки');
    return;
  }
  const url = `/api/overlay/live?token=${encodeURIComponent(token)}`;

  const open = () => {
    const source = new EventSource(url);
    source.onopen = () => showProblem('');
    source.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(msg.data));
      } catch (err) {
        console.error(err);
      }
    };
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        showProblem('Нет связи или токен устарел — скопируйте ссылку из админки заново');
        source.close();
        setTimeout(open, 15_000);
      }
    };
  };
  open();
}
