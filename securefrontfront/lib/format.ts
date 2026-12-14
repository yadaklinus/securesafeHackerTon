export function formatNaira(value: number): string {
  return `₦${Number(value).toLocaleString("en-NG")}`;
}

/** Strip spaces, dashes, parentheses and any other formatting from a phone number. */
export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}
