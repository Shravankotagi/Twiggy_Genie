export interface ApiErrorShape {
  error?: {
    code?: string;
    message?: string;
  };
}

/** Read a backend error message cleanly for client UI components. */
export async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as ApiErrorShape;
    return data.error?.message ?? fallback;
  } catch {
    return fallback;
  }
}

/** Format integer paise into Indian Rupee display string (e.g., ₹245). */
export function formatRupees(paise: number): string {
  const rupees = paise / 100;
  return Number.isInteger(rupees) ? `₹${rupees.toLocaleString('en-IN')}` : `₹${rupees.toFixed(2)}`;
}
