// A blocked preference store must not disable authenticated editing.
const memory = new Map<string, string>();

export function preference(key: string): string | null {
  if (memory.has(key)) return memory.get(key)!;
  try { return localStorage.getItem(key); }
  catch { return null; }
}

export function setPreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    memory.delete(key);
  } catch { memory.set(key, value); }
}
