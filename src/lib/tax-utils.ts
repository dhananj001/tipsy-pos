export const DEFAULT_GST_PERCENT = 5
export const DEFAULT_VAT_PERCENT = 10

export interface TaxableLineItem {
  quantity: number
  unitPrice: number
  totalPrice?: number | null
  printerType?: string | null
}

export interface SplitTaxResult {
  gstSubtotal: number
  vatSubtotal: number
  subtotal: number
  discountAmount: number
  gstAmount: number
  vatAmount: number
  totalTax: number
  grandTotal: number
}

/**
 * Splits items into Food/Kitchen (5% GST) and Bar/Liquor (10% VAT)
 * matching the Captain POS and ESC/POS print-server calculation.
 */
export function calculateSplitTaxes(
  items: TaxableLineItem[],
  gstPercent = DEFAULT_GST_PERCENT,
  vatPercent = DEFAULT_VAT_PERCENT,
  discountPercent = 0
): SplitTaxResult {
  let gstSubtotal = 0
  let vatSubtotal = 0

  for (const item of items) {
    const lineTotal =
      item.totalPrice !== undefined && item.totalPrice !== null && Number(item.totalPrice) > 0
        ? Number(item.totalPrice)
        : Number(item.unitPrice) * item.quantity

    if ((item.printerType || '').toLowerCase() === 'bar') {
      vatSubtotal += lineTotal
    } else {
      gstSubtotal += lineTotal
    }
  }

  const subtotal = gstSubtotal + vatSubtotal
  const gstDiscount = gstSubtotal * (discountPercent / 100)
  const vatDiscount = vatSubtotal * (discountPercent / 100)
  const discountAmount = gstDiscount + vatDiscount
  const gstTaxable = Math.max(0, gstSubtotal - gstDiscount)
  const vatTaxable = Math.max(0, vatSubtotal - vatDiscount)
  const gstAmount = gstTaxable * (gstPercent / 100)
  const vatAmount = vatTaxable * (vatPercent / 100)
  const totalTax = gstAmount + vatAmount
  const grandTotal = gstTaxable + vatTaxable + totalTax

  return {
    gstSubtotal,
    vatSubtotal,
    subtotal,
    discountAmount,
    gstAmount,
    vatAmount,
    totalTax,
    grandTotal,
  }
}

