export const formatCurrency = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(n);

export const formatSignedCurrency = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
    signDisplay: "always",
  }).format(n);

export const formatPercent = (n: number, decimals = 2) =>
  `${n >= 0 ? "+" : ""}${(n * 100).toFixed(decimals)}%`;

export const formatScore = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(3)}`;

export const formatWeight = (n: number) => `${(n * 100).toFixed(1)}%`;

const NY_TZ = "America/New_York";
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar dates from DB (`YYYY-MM-DD`) vs full ISO timestamps — always label in US Eastern. */
export const formatDate = (dateLike: string) => {
  const d = DATE_ONLY_RE.test(dateLike)
    ? new Date(`${dateLike}T12:00:00Z`)
    : new Date(dateLike);
  return d.toLocaleDateString("en-US", {
    timeZone: NY_TZ,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};
