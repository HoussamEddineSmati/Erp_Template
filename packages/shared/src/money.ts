import Decimal from 'decimal.js';

export const ErpDecimal = Decimal.clone({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
});

export type DecimalValue = Decimal.Value;

export const MONEY_SCALE = 4;
export const QTY_SCALE = 6;
export const RATE_SCALE = 6;

function formatFixed(d: Decimal, scale: number): string {
  const rounded = d.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
  if (rounded.isZero()) {
    return scale === 0 ? '0' : `0.${'0'.repeat(scale)}`;
  }
  return rounded.toFixed(scale);
}

export function toDecimal(value: DecimalValue): Decimal {
  if (typeof value === 'string' && value.trim() === '') {
    throw new Error('Invalid decimal input: empty string');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`Invalid decimal input: non-finite number (${value})`);
  }

  let parsed: Decimal;
  try {
    parsed = new ErpDecimal(value);
  } catch (err) {
    throw new Error(`Invalid decimal input: ${String(value)}`, { cause: err });
  }

  if (!parsed.isFinite()) {
    throw new Error(`Invalid decimal input: non-finite value (${String(value)})`);
  }

  return parsed;
}

export function roundMoney(value: DecimalValue): string {
  return formatFixed(toDecimal(value), MONEY_SCALE);
}

export function roundQty(value: DecimalValue): string {
  return formatFixed(toDecimal(value), QTY_SCALE);
}

export function roundRate(value: DecimalValue): string {
  return formatFixed(toDecimal(value), RATE_SCALE);
}

export function addMoney(a: DecimalValue, b: DecimalValue): string {
  return roundMoney(toDecimal(a).plus(toDecimal(b)));
}

export function subMoney(a: DecimalValue, b: DecimalValue): string {
  return roundMoney(toDecimal(a).minus(toDecimal(b)));
}

export function mulMoney(a: DecimalValue, b: DecimalValue): string {
  return roundMoney(toDecimal(a).mul(toDecimal(b)));
}

export function compareDecimal(a: DecimalValue, b: DecimalValue): -1 | 0 | 1 {
  return toDecimal(a).comparedTo(toDecimal(b)) as -1 | 0 | 1;
}

export interface LineAmountInput {
  qty: DecimalValue;
  unitPrice: DecimalValue;
  discountAmount?: DecimalValue;
  taxRatePercent?: DecimalValue;
}

export interface LineAmountResult {
  lineSubtotal: string;
  discountAmount: string;
  taxableAmount: string;
  taxAmount: string;
  lineTotal: string;
}

export function calculateLineAmounts(input: LineAmountInput): LineAmountResult {
  const dQty = toDecimal(input.qty);
  const dUnitPrice = toDecimal(input.unitPrice);
  const dDiscount = toDecimal(input.discountAmount ?? '0');
  const dTaxRate = toDecimal(input.taxRatePercent ?? '0');

  if (dQty.lt(0)) {
    throw new RangeError('Quantity cannot be negative');
  }
  if (dUnitPrice.lt(0)) {
    throw new RangeError('Unit price cannot be negative');
  }
  if (dDiscount.lt(0)) {
    throw new RangeError('Discount amount cannot be negative');
  }
  if (dTaxRate.lt(0)) {
    throw new RangeError('Tax rate cannot be negative');
  }

  const lineSubtotal = roundMoney(dQty.mul(dUnitPrice));
  const dLineSubtotal = toDecimal(lineSubtotal);

  if (dDiscount.gt(dLineSubtotal)) {
    throw new RangeError('Discount cannot exceed line subtotal');
  }

  const roundedDiscount = roundMoney(dDiscount);
  const dRoundedDiscount = toDecimal(roundedDiscount);

  const taxableAmount = roundMoney(dLineSubtotal.minus(dRoundedDiscount));
  const dTaxable = toDecimal(taxableAmount);
  const taxAmount = roundMoney(dTaxable.mul(dTaxRate).div(100));
  const lineTotal = roundMoney(dTaxable.plus(toDecimal(taxAmount)));

  return {
    lineSubtotal,
    discountAmount: roundedDiscount,
    taxableAmount,
    taxAmount,
    lineTotal,
  };
}

export interface DocumentLineSummaryInput {
  lineSubtotal: DecimalValue;
  discountAmount?: DecimalValue;
  taxableAmount?: DecimalValue;
  taxAmount: DecimalValue;
  lineTotal: DecimalValue;
}

export interface DocumentTotalsResult {
  subtotal: string;
  discountTotal: string;
  taxableTotal: string;
  taxTotal: string;
  grandTotal: string;
}

export function calculateDocumentTotals(
  lines: ReadonlyArray<DocumentLineSummaryInput>,
): DocumentTotalsResult {
  let subtotal = new ErpDecimal(0);
  let discountTotal = new ErpDecimal(0);
  let taxableTotal = new ErpDecimal(0);
  let taxTotal = new ErpDecimal(0);
  let grandTotal = new ErpDecimal(0);

  for (const line of lines) {
    const dLineSubtotal = toDecimal(line.lineSubtotal);
    const dLineDiscount = toDecimal(line.discountAmount ?? '0');
    const dLineTaxable =
      line.taxableAmount !== undefined
        ? toDecimal(line.taxableAmount)
        : dLineSubtotal.minus(dLineDiscount);
    const dLineTax = toDecimal(line.taxAmount);
    const dLineTotal = toDecimal(line.lineTotal);

    subtotal = subtotal.plus(dLineSubtotal);
    discountTotal = discountTotal.plus(dLineDiscount);
    taxableTotal = taxableTotal.plus(dLineTaxable);
    taxTotal = taxTotal.plus(dLineTax);
    grandTotal = grandTotal.plus(dLineTotal);
  }

  return {
    subtotal: roundMoney(subtotal),
    discountTotal: roundMoney(discountTotal),
    taxableTotal: roundMoney(taxableTotal),
    taxTotal: roundMoney(taxTotal),
    grandTotal: roundMoney(grandTotal),
  };
}

export function convertCurrency(input: {
  amount: DecimalValue;
  exchangeRate: DecimalValue;
}): string {
  const dAmount = toDecimal(input.amount);
  const dRate = toDecimal(input.exchangeRate);
  if (dRate.lte(0)) {
    throw new RangeError('Exchange rate must be greater than zero');
  }
  return roundMoney(dAmount.mul(dRate));
}

export interface JournalBalanceLineInput {
  baseDebit: DecimalValue;
  baseCredit: DecimalValue;
}

export interface JournalBalanceCheckResult {
  totalDebit: string;
  totalCredit: string;
  difference: string;
  isBalanced: boolean;
}

export function assertBalanced(
  lines: ReadonlyArray<JournalBalanceLineInput>,
): JournalBalanceCheckResult {
  let sumDebit = new ErpDecimal(0);
  let sumCredit = new ErpDecimal(0);

  for (const line of lines) {
    const dDebit = toDecimal(line.baseDebit);
    const dCredit = toDecimal(line.baseCredit);
    if (dDebit.lt(0) || dCredit.lt(0)) {
      throw new RangeError('Journal line debit and credit must be non-negative');
    }
    sumDebit = sumDebit.plus(dDebit);
    sumCredit = sumCredit.plus(dCredit);
  }

  const rawDifference = sumDebit.minus(sumCredit);
  const roundedDifference = roundMoney(rawDifference);
  const difference =
    !rawDifference.isZero() && toDecimal(roundedDifference).isZero()
      ? rawDifference.toFixed()
      : roundedDifference;

  return {
    totalDebit: roundMoney(sumDebit),
    totalCredit: roundMoney(sumCredit),
    difference,
    isBalanced: lines.length >= 2 && sumDebit.equals(sumCredit),
  };
}

export interface MovingWeightedAverageInput {
  currentQty: DecimalValue;
  currentTotalValue: DecimalValue;
  incomingQty: DecimalValue;
  incomingUnitCost: DecimalValue;
}

export interface MovingWeightedAverageResult {
  newQty: string;
  newTotalValue: string;
  newAvgUnitCost: string;
}

export function calculateMovingWeightedAverage(
  input: MovingWeightedAverageInput,
): MovingWeightedAverageResult {
  const dCurrentQty = toDecimal(input.currentQty);
  const dCurrentValue = toDecimal(input.currentTotalValue);
  const dIncomingQty = toDecimal(input.incomingQty);
  const dIncomingCost = toDecimal(input.incomingUnitCost);

  if (dCurrentQty.lt(0)) {
    throw new RangeError('Current stock quantity cannot be negative');
  }
  if (dCurrentValue.lt(0)) {
    throw new RangeError('Current stock value cannot be negative');
  }
  if (dIncomingQty.lte(0)) {
    throw new RangeError('Incoming quantity must be greater than zero');
  }
  if (dIncomingCost.lt(0)) {
    throw new RangeError('Incoming unit cost cannot be negative');
  }

  const newQty = dCurrentQty.plus(dIncomingQty);
  const incomingValue = dIncomingQty.mul(dIncomingCost);
  const newTotalValue = dCurrentValue.plus(incomingValue);
  const newAvgUnitCost = newQty.gt(0)
    ? newTotalValue.div(newQty)
    : new ErpDecimal(0);

  return {
    newQty: roundQty(newQty),
    newTotalValue: roundMoney(newTotalValue),
    newAvgUnitCost: roundMoney(newAvgUnitCost),
  };
}
