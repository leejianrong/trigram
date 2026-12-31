/** Headers for same-origin API calls: the CSRF marker, plus the dev-only identity stub when one is stored. */
export const apiHeaders = (): Record<string, string> => {
  const dev = localStorage.getItem("trigram.devUser");
  return { "x-trigram-csrf": "1", ...(dev ? { "x-dev-user": dev } : {}) };
};
