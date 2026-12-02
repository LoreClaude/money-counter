// Автомодерация сообщений и имён донатеров перед показом на сайте и на стриме.
//
// В базе хранится оригинал (его видите вы в админке), а зрителям показывается
// очищенный текст: ссылки → «[ссылка]», мат → «***».
//
// Режимы (переменная MODERATION):
//   filter — чистить и сразу показывать (по умолчанию);
//   hold   — подозрительные сообщения прятать, пока вы не нажмёте «Показать» в админке;
//   off    — ничего не трогать.

export type ModerationMode = 'filter' | 'hold' | 'off';

export function parseModerationMode(value: string | undefined): ModerationMode {
  const mode = (value ?? 'filter').trim().toLowerCase();
  if (mode === 'filter' || mode === 'hold' || mode === 'off') return mode;
  throw new Error(`MODERATION должен быть filter, hold или off, а не "${value}"`);
}

// ── Ссылки ─────────────────────────────────────────────

const TLD =
  'ru|рф|su|com|net|org|info|biz|pro|io|me|tv|gg|xyz|online|site|top|club|shop|store|app|dev|link|live|fun|ly|cc|co|ua|kz|by|uz|de|us|uk|eu|space|website|tech|win|bet|vip|casino';
const LINK = new RegExp(
  [
    String.raw`(?:https?:\/\/|www\.)\S+`, // http://… и www.…
    String.raw`\b(?:t\.me|telegram\.me|vk\.cc|bit\.ly|clck\.ru)\/\S*`, // короткие ссылки и телеграм
    String.raw`[\p{L}\p{N}][\p{L}\p{N}-]*(?:\.[\p{L}\p{N}-]+)*\.(?:${TLD})(?![\p{L}\p{N}])(?:\/\S*)?`, // домены
  ].join('|'),
  'giu',
);

// ── Мат ────────────────────────────────────────────────
// Слово сначала «нормализуем»: латиница и цифры, похожие на русские буквы,
// становятся русскими буквами, ё → е, повторы схлопываются (хууууй → хуй),
// а точки, звёздочки и дефисы внутри слова убираются (х.у.й → хуй).
// Потом смотрим, начинается ли слово (возможно, после приставки) с матерного корня.
// Корни сверяются с НАЧАЛА слова, чтобы не цеплять обычные слова:
// «себя», «небу», «застрахуй», «команда», «мудрый» остаются нетронутыми.

const LOOKALIKE: Record<string, string> = {
  a: 'а', b: 'б', c: 'с', e: 'е', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', u: 'и',
  h: 'н', z: 'з', '0': 'о', '3': 'з', '6': 'б', '@': 'а', ё: 'е',
};

const PREFIXES = [
  '', 'за', 'на', 'по', 'при', 'от', 'отъ', 'у', 'вы', 'до', 'про', 'раз', 'разъ', 'рас', 'съ', 'об', 'объ',
  'обо', 'недо', 'пере', 'под', 'подъ', 'вз', 'взъ', 'из', 'изъ', 'ис', 'без', 'бес', 'о', 'долбо', 'с',
];
const ROOTS = [
  'хуй', 'хуе', 'хуя', 'хуи', 'хую', 'пизд', 'еб', 'бляд', 'блят', 'пидор', 'пидар', 'пидр', 'педик',
  'гандон', 'гондон', 'мудак', 'мудил', 'мудо', 'залуп', 'шлюх', 'дроч', 'мандав',
];
// Слова, которые ловим только целиком (как корни они дают ложные срабатывания).
const EXACT = new Set(['бля', 'сука', 'суки', 'суку', 'сукой', 'суке', 'сучка', 'сучара', 'сучий', 'манда']);
// Слова, которые начинаются «подозрительно», но матом не являются.
const ALLOWED = new Set(['оеб']);

// Мат транслитом (слово целиком латиницей).
const LATIN =
  /^(?:bl[iy]a(?:t|d)?|suka|pizd\w*|na?h[uy][iy]a?|h[uy][iy]|huy\w*|eba(?:t|l|n)\w*|zaeb\w*|pidor\w*|mudak\w*)$/;

function normalizeWord(word: string): string {
  const lower = word.toLowerCase();
  // Похожие латинские буквы и цифры заменяем, только если в слове есть кириллица
  // («xyй», «п1здец»). Иначе «ebook» превратился бы в «ебок».
  const mixed = /[а-яё]/.test(lower);
  let out = '';
  for (const ch of lower) {
    const mapped = mixed ? (LOOKALIKE[ch] ?? ch) : ch === 'ё' ? 'е' : ch;
    if (/\p{L}/u.test(mapped)) out += mapped;
  }
  return out.replace(/(\p{L})\1+/gu, '$1');
}

export function isProfane(word: string): boolean {
  const w = normalizeWord(word);
  if (/^[a-z]+$/.test(w)) return LATIN.test(w);
  if (w.length < 3 || ALLOWED.has(w)) return false;
  if (EXACT.has(w)) return true;
  for (const prefix of PREFIXES) {
    if (!w.startsWith(prefix)) continue;
    const rest = w.slice(prefix.length);
    for (const root of ROOTS) {
      if (!rest.startsWith(root)) continue;
      // «с» + «еб» — это «себя/себе», а не мат. Для остальных корней «с» — приставка (спиздил).
      if (prefix === 'с' && root === 'еб') continue;
      return true;
    }
  }
  return false;
}

// Слово = буквы/цифры, внутри могут быть . * - _ (чтобы ловить «х.у.й» и «б*ять»).
const WORD = /[\p{L}\p{N}@]+(?:[.*\-_][\p{L}\p{N}@]+)*/gu;

export interface ModerationResult {
  text: string;
  changed: boolean;
}

export function cleanText(input: string): ModerationResult {
  let changed = false;
  const withoutLinks = input.replace(LINK, () => {
    changed = true;
    return '[ссылка]';
  });
  const text = withoutLinks.replace(WORD, (word) => {
    if (!isProfane(word)) return word;
    changed = true;
    return '***';
  });
  return { text, changed };
}

export class Moderator {
  readonly mode: ModerationMode;

  constructor(mode: ModerationMode) {
    this.mode = mode;
  }

  /** Текст для показа зрителям. */
  show(text: string | null): string | null {
    if (text === null || this.mode === 'off') return text;
    return cleanText(text).text;
  }

  /** Нужно ли спрятать сообщение до ручной проверки (режим hold). */
  shouldHold(...texts: (string | null | undefined)[]): boolean {
    if (this.mode !== 'hold') return false;
    return texts.some((t) => t && cleanText(t).changed);
  }
}
