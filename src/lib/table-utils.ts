export interface TableLike {
  number?: number | string | null
  table_number?: string | null
  label?: string | null
}

/**
 * Returns the custom table label if set, otherwise falls back to `T<number>`.
 */
export function getTableDisplayName(table?: TableLike | null): string {
  const custom = table?.label?.trim()
  if (custom) return custom
  const num = table?.number ?? table?.table_number
  return num !== null && num !== undefined && num !== '' ? `T${num}` : 'Table'
}

/**
 * Builds `tableName` and `tableNumber` for ESC/POS `print_jobs` payloads.
 * When a custom label is set, prints only that label without the original number in brackets.
 */
export function getTablePrintPayload(table?: TableLike | null): {
  tableName: string
  tableNumber: string
} {
  const custom = table?.label?.trim()
  const num = table?.number ?? table?.table_number ?? '?'
  if (custom) {
    return {
      tableName: custom,
      tableNumber: '',
    }
  }
  return {
    tableName: 'Table',
    tableNumber: String(num),
  }
}

