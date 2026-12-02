// Категории списаний. Ключ хранится в базе, подпись видят люди.
export const EXPENSE_CATEGORIES = {
  housing: 'Жильё',
  food: 'Еда',
  services: 'Сервисы и подписки',
  hardware: 'Железо',
  other: 'Прочее',
} as const;

export type ExpenseCategory = keyof typeof EXPENSE_CATEGORIES;

export function isExpenseCategory(value: unknown): value is ExpenseCategory {
  return typeof value === 'string' && Object.hasOwn(EXPENSE_CATEGORIES, value);
}

export function categoryLabel(value: string | null): string | null {
  if (value === null) return null;
  return isExpenseCategory(value) ? EXPENSE_CATEGORIES[value] : 'Прочее';
}
