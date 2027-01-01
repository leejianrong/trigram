const TABS: [string, string][] = [["/admin/reports", "Reports"], ["/admin/appeals", "Appeals"], ["/admin/log", "Log"], ["/admin/schedule", "Schedule"]];
/** The links between the admin pages; the current one is marked `aria-current`. */
export function adminNav(): HTMLElement {
  const nav = document.createElement("nav");
  nav.className = "row";
  nav.setAttribute("aria-label", "Admin");
  for (const [href, label] of TABS) {
    const a = document.createElement("a");
    a.href = href;
    a.className = "btn secondary";
    a.textContent = label;
    a.dataset.testid = `admin-tab-${label.toLowerCase()}`;
    if (location.pathname.startsWith(href)) a.setAttribute("aria-current", "page");
    nav.append(a);
  }
  return nav;
}
