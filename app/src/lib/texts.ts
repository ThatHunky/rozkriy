// Ukrainian texts for what the engine reports: why a part is unplaced, why a move was refused.

import { texts, tr } from './i18n.svelte';
import type { EEffort, ELayoutError, EPart, EPlaceError, EStockRow } from './engine-types';
import { size } from './format';
import type { UnplacedReason } from './model';

export const UNPLACED_TEXT = texts<Record<UnplacedReason, string>>(() => ({
  InvalidSize: tr`Розмір не задано або він нульовий`,
  UnknownMaterial: tr`Матеріал не знайдено в завданні`,
  NoStockForMaterial: tr`Для цього матеріалу не задано листів`,
  LargerThanStock: tr`Більша за лист (з урахуванням обрізки й пропилу)`,
  GroupOrientationConflict: tr`Група лягає інакше, а ця деталь поміщається лише повернутою`,
  StockExhausted: tr`Не вистачило заданих листів`,
  LimitReached: tr`Перевищено межу: 20 000 деталей або 400 листів одного матеріалу`,
  Manual: tr`Прибрано з листа вручну`,
  MinStripConflict: tr`Лягає лише так, що лишається смуга, вужча за «Мін. смугу»`,
  GrainBlocksTurn: tr`Лягає лише повернутою, а волокно вздовж не дає повертати`,
}));

/** How a layout was calculated, in the words of the buttons that ask for it: «Швидко»,
 *  «Розрахувати» and «Розрахувати краще». */
export const EFFORT_LABEL = texts<Record<EEffort, string>>(() => ({
  Quick: tr`Швидкий розрахунок`,
  Normal: tr`Звичайний розрахунок`,
  Thorough: tr`Ретельний розрахунок`,
}));

/** The engine's search for the sheet's cuts ran out of its budget: not a judgement on the move. */
export const tooComplexText = () => tr`Цей лист надто складний, щоб перевірити переміщення. Перерахуйте завдання.`;

/** The edited layout did not pass the engine's validator: a bug, and the move is not made. */
export const invalidMoveText = () =>
  tr`Після цього переміщення розкрій не пройшов перевірки, тому переміщення скасовано. Це помилка програми: повідомте розробникам.`;

export function layoutErrorText(e: ELayoutError, name: (id: string) => string): string {
  if (e === 'NotGuillotine') return tr`Таке розміщення не розкроїти наскрізними різами (від краю до краю).`;
  if (e === 'TooComplex') return tooComplexText();
  if ('TooClose' in e) return tr`Деталі ${name(e.TooClose.a)} і ${name(e.TooClose.b)} ближчі одна до одної, ніж ширина пилки.`;
  if ('OutsideWorkArea' in e) return tr`Деталь ${name(e.OutsideWorkArea.part)} виходить за обрізку листа.`;
  if ('RotationLocked' in e) return tr`Деталь ${name(e.RotationLocked.part)} не можна повертати: волокно вздовж.`;
  if ('WrongMaterial' in e) return tr`Деталь ${name(e.WrongMaterial.part)} з іншого матеріалу.`;
  if ('SizeMismatch' in e) return tr`Розмір деталі ${name(e.SizeMismatch.part)} не збігається з таблицею.`;
  if ('UnknownPart' in e) return tr`Деталі вже немає в розрахунку. Перерахуйте завдання.`;
  if ('UnknownStock' in e) return tr`Такого листа вже немає в розрахунку. Перерахуйте завдання.`;
  return tr`Матеріалу вже немає в розрахунку. Перерахуйте завдання.`;
}

export function placeErrorText(e: EPlaceError, name: (id: string) => string): string {
  if (e === 'NoRoom') return tr`Тут немає вільного місця для цієї деталі (з урахуванням пропилу).`;
  if (e === 'NotCuttable') return tr`Деталь поміщається, але тоді лист не розкроїти наскрізними різами.`;
  if (e === 'RotationLocked') return tr`Деталь не можна повертати: волокно вздовж.`;
  if (e === 'WrongMaterial') return tr`Деталь можна класти лише на лист свого матеріалу.`;
  if ('UnknownPart' in e) return tr`Деталі вже немає в розрахунку. Перерахуйте завдання.`;
  if (e.Layout === 'TooComplex') return tooComplexText();
  return tr`Лист і без цієї деталі не розкроюється: ${layoutErrorText(e.Layout, name)}`;
}

/** A part dropped on «Новий лист» that cannot lie on an empty sheet of that row: bigger than its
 *  work area in every orientation it may take, or in the one it was dragged in. Said before the
 *  engine is asked, which would only say there is no room. null: it fits. Sizes in 0.1 mm. */
export function newSheetRefusal(
  part: Pick<EPart, 'width' | 'height'>,
  stock: Pick<EStockRow, 'width' | 'height' | 'trim'>,
  canTurn: boolean,
  rotated: boolean | null,
  name: string,
  kerf = 0,
  trimIncludesKerf = true,
): string | null {
  // As the engine's work area (problem.rs work_area): a trim that does not include the kerf loses
  // the blade's width on top of it.
  const side = (t: number) => (t > 0 && !trimIncludesKerf ? t + kerf : Math.max(0, t));
  const w = stock.width - side(stock.trim.left) - side(stock.trim.right);
  const h = stock.height - side(stock.trim.top) - side(stock.trim.bottom);
  const asIs = part.width <= w && part.height <= h;
  const turned = part.width <= h && part.height <= w;
  const sheet = tr`${size(stock.width, stock.height)} мм`;
  if (!asIs && !(canTurn && turned)) {
    return tr`Деталь ${name} (${size(part.width, part.height)} мм) більша за лист ${sheet}${part.width <= stock.width && part.height <= stock.height ? tr` після обрізки країв` : ''}: на новий лист вона не ляже.`;
  }
  if (rotated === true && !turned) return tr`Повернутою деталь ${name} на лист ${sheet} не вміщується. Перетягніть її ще раз і натисніть R, щоб повернути назад.`;
  if (rotated === false && !asIs) return tr`Так деталь ${name} на лист ${sheet} не вміщується, а повернутою — вміщується. Перетягніть її ще раз і під час перетягування натисніть R.`;
  return null;
}

/** After a part leaves a sheet, the rest must still be cuttable (with a minimum strip it may not). */
export function removalErrorText(e: ELayoutError, name: (id: string) => string): string {
  if (e === 'NotGuillotine') {
    return tr`Без цієї деталі лист не розкроїти: залишилась би смуга, вужча за мінімальну. Деталь повернуто на місце.`;
  }
  if (e === 'TooComplex') return tooComplexText();
  return tr`Без цієї деталі лист не розкроїти: ${layoutErrorText(e, name)}`;
}
