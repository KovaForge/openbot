export const PAGE_RAIL_PINNABLE_PAGES = [
  "dashboard",
  "approvals",
  "board",
  "workflows",
  "tasks",
  "schedule",
  "team",
  "computers",
  "usage",
  "library",
  "game-studio",
  "providers",
  "crm",
  "email",
] as const;
export type PageRailPinnablePage = (typeof PAGE_RAIL_PINNABLE_PAGES)[number];

export const PAGE_RAIL_OPEN_SOURCES = ["rail", "more"] as const;
export type PageRailOpenSource = (typeof PAGE_RAIL_OPEN_SOURCES)[number];
